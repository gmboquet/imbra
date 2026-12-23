import { readProject, readStored, removeStored, writeStored, type Project, type Task } from "./project-store.js";

/**
 * The project's revision log: every change, who or what made it, and a way back to any of them.
 *
 * Undo, redo and restoring an older revision are all the same operation — take a past snapshot and
 * save it through the panel's normal save path (`panel-project.ts`'s `save()`, which already handles
 * multi-tab/multi-editor reconciliation via `PROJECT_SAVED` and `storage`). This file never writes a
 * project record itself; it only keeps the log that makes going back possible, and computes the one
 * thing a log of timestamped snapshots is worth having beyond that: a burndown series, with no field
 * tracked anywhere else for it.
 *
 * Reading is as defensive as `readProject`: a malformed entry is dropped, never thrown.
 */

export type RevisionActor =
  | { kind: "person"; id: string }
  | { kind: "chat-command"; text: string }
  | { kind: "chat-draft"; field: string; model: string | null }
  | { kind: "undo" | "redo" | "restore"; of: string };

export interface Revision {
  revisionID: string;
  at: string;
  actor: RevisionActor;
  /** Human-readable, and the *only* copy of that text — the same string a `say()` line already used. */
  summary: string;
  /** Full snapshot after this change. Simplest thing that is still robust: every past state, verbatim. */
  project: Project;
}

/** Capped so a long-lived project's log does not grow without bound. Oldest entries drop first. */
const MAX_REVISIONS = 200;

const PREFIX = "imbra.app:project-history";
export const historyKey = (workspace: string, projectID: string): string => `${PREFIX}:${workspace}:${projectID}`;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);

function readActor(raw: unknown): RevisionActor | null {
  if (!isObject(raw)) return null;
  if (raw["kind"] === "person" && typeof raw["id"] === "string") return { kind: "person", id: raw["id"] };
  if (raw["kind"] === "chat-command" && typeof raw["text"] === "string") {
    return { kind: "chat-command", text: raw["text"] };
  }
  if (raw["kind"] === "chat-draft" && typeof raw["field"] === "string") {
    return {
      kind: "chat-draft",
      field: raw["field"],
      model: typeof raw["model"] === "string" ? raw["model"] : null,
    };
  }
  if (
    (raw["kind"] === "undo" || raw["kind"] === "redo" || raw["kind"] === "restore") &&
    typeof raw["of"] === "string"
  ) {
    return { kind: raw["kind"], of: raw["of"] };
  }
  return null;
}

function safeParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Read the log back from storage or an already-parsed value. Never throws. */
export function readHistory(raw: unknown): Revision[] {
  const parsed = typeof raw === "string" ? safeParse(raw) : raw;
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((entry) => {
    if (!isObject(entry)) return [];
    const revisionID = str(entry["revisionID"]);
    const at = str(entry["at"]);
    const actor = readActor(entry["actor"]);
    const project = readProject(entry["project"]);
    if (revisionID === "" || at === "" || actor === null || project === null) return [];
    return [{ revisionID, at, actor, summary: str(entry["summary"]), project }];
  });
}

export function newRevisionID(): string {
  return `rev-${Math.random().toString(36).slice(2, 10)}`;
}

/** Append one entry and cap the log — oldest first, so undo/redo of *recent* work is never the casualty. */
export function appendRevision(
  history: readonly Revision[],
  project: Project,
  actor: RevisionActor,
  summary: string,
  at: string,
): Revision[] {
  const entry: Revision = { revisionID: newRevisionID(), at, actor, summary, project };
  const next = [...history, entry];
  return next.length > MAX_REVISIONS ? next.slice(next.length - MAX_REVISIONS) : next;
}

export function readProjectHistory(workspace: string, projectID: string): Revision[] {
  return readHistory(readStored(historyKey(workspace, projectID)));
}

/**
 * Save the log. If it does not fit, drop the oldest half and retry once — a burndown chart wants a long
 * history more than any single change from months ago, but the point of a safety net is that it never
 * itself becomes the reason a save fails. Failure past that is survivable, same posture as every other
 * write in this panel: the current project is never at risk, only the log of how it got there.
 */
export function writeProjectHistory(
  workspace: string,
  projectID: string,
  history: readonly Revision[],
): boolean {
  const tryWrite = (entries: readonly Revision[]): boolean =>
    writeStored(historyKey(workspace, projectID), JSON.stringify(entries));
  if (tryWrite(history)) return true;
  if (history.length <= 1) return false;
  return tryWrite(history.slice(Math.ceil(history.length / 2)));
}

/** What Undo restores: the entry immediately before the current (last) one, if there is one. */
export function previousRevision(history: readonly Revision[]): Revision | null {
  return history.length >= 2 ? history[history.length - 2]! : null;
}

/* ------------------------------------------------------------------------------ pending gaps */

/**
 * What the most recent `propose_plan` had to assume, pinned until a person dismisses it.
 *
 * A small parallel key, the same shape of decision as the history log itself: not part of the `Project`
 * record (nothing here is data the platform or an export needs to carry), but state the panel needs to
 * survive a reload so a flagged gap does not silently disappear the moment the tab closes.
 */
const GAPS_PREFIX = "imbra.app:project-gaps";
export const gapsKey = (workspace: string, projectID: string): string => `${GAPS_PREFIX}:${workspace}:${projectID}`;

export function readPendingGaps(workspace: string, projectID: string): string[] {
  const raw = readStored(gapsKey(workspace, projectID));
  const parsed = raw === null ? null : safeParse(raw);
  return Array.isArray(parsed) ? parsed.filter((g): g is string => typeof g === "string") : [];
}

export function writePendingGaps(workspace: string, projectID: string, gaps: readonly string[]): void {
  if (gaps.length === 0) {
    removeStored(gapsKey(workspace, projectID));
    return;
  }
  writeStored(gapsKey(workspace, projectID), JSON.stringify(gaps));
}

/* ---------------------------------------------------------------------------------- burndown */

export interface BurndownPoint {
  at: string;
  total: number;
  remaining: number;
}

const unfinished = (tasks: readonly Task[]): number =>
  tasks.filter((task) => task.state !== "done" && task.state !== "abandoned").length;

/**
 * Remaining vs. total tasks at each point the log already has a snapshot for.
 *
 * No new tracked field: this replays the same count `rollUp` would give at each revision's timestamp,
 * out of a log kept for undo. That is the whole payoff of logging every change with a time in it.
 */
export function burndownSeries(history: readonly Revision[]): BurndownPoint[] {
  return history.map((revision) => ({
    at: revision.at,
    total: revision.project.tasks.length,
    remaining: unfinished(revision.project.tasks),
  }));
}
