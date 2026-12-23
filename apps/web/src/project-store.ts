/**
 * The portfolio: projects, as this client's own records.
 *
 * These are the existing device-local draft records. The platform now owns durable projects and
 * versioned plans through the workspace API. `plan-migration.ts` copies reviewed editorial intent
 * into that contract while retaining the original local record; local completion and spending
 * entries do not become runtime receipts.
 *
 * Everything in this file is pure. Reading is defensive to the point of paranoia because two of its
 * three inputs are untrusted: browser storage, which any extension may have written to, and an import
 * file, which somebody dragged in. Neither may throw, and neither may quietly overwrite a plan.
 */

export type AuthoredBy = { kind: "person"; id: string } | { kind: "model"; name: string };

/**
 * A field, and who wrote what is in it.
 *
 * Not bookkeeping. A specification half-written by a model and presented as the author's own is the
 * same failure the knowledge panel exists to expose: a value the machine produced, stored, and then
 * read back as though the store were its source. `by: null` means nobody recorded it, which is a
 * different thing from a person having written it.
 */
export interface Authored {
  text: string;
  by: AuthoredBy | null;
  at: string | null;
  /** The draft this text was accepted from, when it came from one. */
  fromDraftID: string | null;
}

export interface Criterion {
  id: string;
  text: Authored;
  /** Whether anybody could check it. Marked, never enforced: an unmeasurable criterion still counts. */
  measurable: boolean;
}

/** A key/value setting the runtime checks. The only part of acceptance that travels. */
export interface AcceptancePair {
  key: string;
  value: string | number | boolean;
}

export interface Spec {
  objective: Authored;
  outputSchema: Authored;
  /** Prose, for the people reading the spec. Travels nowhere. */
  criteria: Criterion[];
  acceptance: AcceptancePair[];
  evidenceRequired: boolean;
  confidenceTarget: number | null;
  nonGoals: Authored;
}

/**
 * An assignment keeps the name it was made under.
 *
 * The team roster is live — a model is uninstalled, a provider key is removed — and the ids in it are
 * the members' own names. An assignment holding only an id points at nothing the moment the roster
 * changes, and the task then reads as unassigned. Keeping the name lets the panel say "assigned to
 * base3.8:27b — no longer reachable", which is a fact somebody can act on.
 */
export interface Assignment {
  memberID: string;
  nameAtAssignment: string;
  at: string;
}

export type TaskState = "planned" | "running" | "done" | "abandoned";

export interface Task {
  taskID: string;
  title: string;
  dependsOn: string[];
  assignedTo: Assignment[];
  /** Duration and tokens. No money: nothing here can price a task that has not run. */
  estimate: { hours: number | null; tokens: number | null };
  milestoneID: string | null;
  state: TaskState;
  /** Problems that carried this out. Set by a person; never inferred from timing or naming. */
  carriedOutBy: string[];
  note: string | null;
}

export interface DataInput {
  inputID: string;
  name: string;
  modality: string;
  format: string;
  where: string;
  approximateBytes: number | null;
  note: string | null;
}

export type ResourceKind = "cluster" | "gpu" | "api" | "storage" | "other";

export interface ExternalResource {
  resourceID: string;
  name: string;
  kind: ResourceKind;
  /** Units the provider bills in, in their words: "GPU-hours", "requests", "TB-months". */
  units: string;
  allowance: number | null;
  /** Consumed, when somebody recorded it. `null` renders as not measured, never as zero. */
  used: number | null;
  usedFrom: "entered" | "measured" | null;
  note: string | null;
}

export interface SpendIntent {
  tokens: number | null;
  wallSeconds: number | null;
  acceleratorSeconds: number | null;
  external: ExternalResource[];
}

export type MilestoneState = "open" | "met" | "blocked";

export interface Milestone {
  milestoneID: string;
  name: string;
  dueISO: string | null;
  state: MilestoneState;
  note: string | null;
}

/**
 * What kind of thing a region of the output is.
 *
 * Exactly the renderer kinds of the run workbench, plus `none`. One vocabulary, not two: a mockup
 * naming a kind nothing can render is a requirement nothing can satisfy, and the whole value of
 * putting a kind on a box is that it is checkable against what the run produced.
 */
export const BOX_KINDS = ["none", "waveform", "raster", "table", "series", "vector", "document"] as const;
export type BoxKind = (typeof BOX_KINDS)[number];

export interface MockupBox {
  boxID: string;
  /**
   * A fixed 1000 × 1000 logical space, letterboxed into whatever the panel is.
   *
   * Square and constant rather than "1000 on the long edge", which would make the coordinate system
   * depend on the pane's aspect — so a sketch drawn in a wide panel would be a different sketch when
   * the panel is narrow.
   */
  x: number;
  y: number;
  w: number;
  h: number;
  label: string;
  kind: BoxKind;
  note: string | null;
}

export interface Mockup {
  mockupID: string;
  name: string;
  boxes: MockupBox[];
}

export interface Submission {
  /**
   * `null` until an event carrying this submission's marker names one.
   *
   * A submission the panel cannot correlate is not a submission that failed, and must not render as
   * one. The receipt carries no problem id and the daemon leaves `causation_id` null, so the marker is
   * the only route from a command to the run it produced.
   */
  problemID: string | null;
  runID: string | null;
  submittedAt: string;
  marker: string;
  objective: string;
}

export type DraftState = "asking" | "running" | "ready" | "failed" | "accepted" | "discarded";

export interface Draft {
  draftID: string;
  /** Which part of the project this drafts: "objective", "criteria", "tasks", … */
  field: string;
  requestedAt: string;
  marker: string;
  problemID: string | null;
  runID: string | null;
  state: DraftState;
  text: string | null;
  failure: string | null;
  model: string | null;
  /** What was actually sent, so a person can see why a draft came back the way it did. */
  request: string;
}

export interface Project {
  projectID: string;
  name: string;
  createdAt: string;
  spec: Spec;
  tasks: Task[];
  inputs: DataInput[];
  intent: SpendIntent;
  milestones: Milestone[];
  mockups: Mockup[];
  submissions: Submission[];
  drafts: Draft[];
  archivedAt: string | null;
}

/** What the index holds, so a portfolio of thirty projects lists without parsing thirty of them. */
export interface ProjectSummary {
  projectID: string;
  name: string;
  createdAt: string;
  archivedAt: string | null;
}

/* ------------------------------------------------------------------------------------- building */

let counter = 0;

export function projectID(prefix: string): string {
  counter += 1;
  const random = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${random}${counter.toString(36)}`;
}

export const authored = (text = ""): Authored => ({ text, by: null, at: null, fromDraftID: null });

/** A field written by a person, now. Stamped so a later draft cannot claim it. */
export const authoredBy = (text: string, by: AuthoredBy, at: string, fromDraftID: string | null = null): Authored => ({
  text,
  by,
  at,
  fromDraftID,
});

export function emptyProject(name: string, at: string): Project {
  return {
    projectID: projectID("project"),
    name,
    createdAt: at,
    spec: {
      objective: authored(),
      outputSchema: authored(),
      criteria: [],
      acceptance: [],
      evidenceRequired: true,
      confidenceTarget: null,
      nonGoals: authored(),
    },
    tasks: [],
    inputs: [],
    intent: { tokens: null, wallSeconds: null, acceleratorSeconds: null, external: [] },
    milestones: [],
    mockups: [],
    submissions: [],
    drafts: [],
    archivedAt: null,
  };
}

export const summarise = (project: Project): ProjectSummary => ({
  projectID: project.projectID,
  name: project.name,
  createdAt: project.createdAt,
  archivedAt: project.archivedAt,
});

/* -------------------------------------------------------------------------------------- reading */

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;

const strOrNull = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;

const numOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const clamp = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(high, value));

function readAuthoredBy(raw: unknown): AuthoredBy | null {
  if (!isObject(raw)) return null;
  if (raw["kind"] === "person" && typeof raw["id"] === "string") return { kind: "person", id: raw["id"] };
  if (raw["kind"] === "model" && typeof raw["name"] === "string") return { kind: "model", name: raw["name"] };
  return null;
}

function readAuthored(raw: unknown): Authored {
  if (typeof raw === "string") return authored(raw);
  if (!isObject(raw)) return authored();
  return {
    text: str(raw["text"]),
    by: readAuthoredBy(raw["by"]),
    at: strOrNull(raw["at"]),
    fromDraftID: strOrNull(raw["fromDraftID"]),
  };
}

const STATES: readonly TaskState[] = ["planned", "running", "done", "abandoned"];
const MILESTONE_STATES: readonly MilestoneState[] = ["open", "met", "blocked"];
const RESOURCE_KINDS: readonly ResourceKind[] = ["cluster", "gpu", "api", "storage", "other"];
const DRAFT_STATES: readonly DraftState[] = [
  "asking",
  "running",
  "ready",
  "failed",
  "accepted",
  "discarded",
];

const oneOf = <T extends string>(raw: unknown, allowed: readonly T[], fallback: T): T =>
  typeof raw === "string" && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;

/**
 * Read a project back from storage or an import file.
 *
 * Never throws and never returns a half-built record: a field that cannot be read takes its empty
 * value, and a project with no id or name is not a project. This is the posture `deserialiseLayout`
 * takes about a stored dock layout, for the same reason — the alternative is an application that fails
 * to open because something once wrote a bad byte into local storage.
 */
export function readProject(raw: unknown): Project | null {
  if (!isObject(raw)) return null;
  const id = strOrNull(raw["projectID"]);
  const name = str(raw["name"]).trim();
  if (id === null || name === "") return null;
  const spec = isObject(raw["spec"]) ? raw["spec"] : {};
  const intent = isObject(raw["intent"]) ? raw["intent"] : {};

  return {
    projectID: id,
    name,
    createdAt: str(raw["createdAt"]),
    spec: {
      objective: readAuthored(spec["objective"]),
      outputSchema: readAuthored(spec["outputSchema"]),
      criteria: list(spec["criteria"]).flatMap((entry) => {
        if (!isObject(entry)) return [];
        const text = readAuthored(entry["text"]);
        if (text.text.trim() === "") return [];
        return [
          {
            id: str(entry["id"], projectID("criterion")),
            text,
            measurable: entry["measurable"] === true,
          },
        ];
      }),
      acceptance: list(spec["acceptance"]).flatMap((entry) => {
        if (!isObject(entry)) return [];
        const key = str(entry["key"]).trim();
        const value = entry["value"];
        if (key === "") return [];
        if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
          return [];
        }
        return [{ key, value }];
      }),
      // Absent means required. The stricter reading of a missing flag is the safe one: a spec that
      // silently stopped requiring evidence is the failure the whole workbench exists to catch.
      evidenceRequired: spec["evidenceRequired"] !== false,
      confidenceTarget: numOrNull(spec["confidenceTarget"]),
      nonGoals: readAuthored(spec["nonGoals"]),
    },
    tasks: list(raw["tasks"]).flatMap((entry) => {
      if (!isObject(entry)) return [];
      const title = str(entry["title"]).trim();
      if (title === "") return [];
      const estimate = isObject(entry["estimate"]) ? entry["estimate"] : {};
      return [
        {
          taskID: str(entry["taskID"], projectID("task")),
          title,
          dependsOn: list(entry["dependsOn"]).filter((d): d is string => typeof d === "string"),
          assignedTo: list(entry["assignedTo"]).flatMap((a) => {
            if (!isObject(a)) return [];
            const memberID = strOrNull(a["memberID"]);
            if (memberID === null) return [];
            return [
              {
                memberID,
                nameAtAssignment: str(a["nameAtAssignment"], memberID),
                at: str(a["at"]),
              },
            ];
          }),
          estimate: { hours: numOrNull(estimate["hours"]), tokens: numOrNull(estimate["tokens"]) },
          milestoneID: strOrNull(entry["milestoneID"]),
          state: oneOf(entry["state"], STATES, "planned"),
          carriedOutBy: list(entry["carriedOutBy"]).filter((c): c is string => typeof c === "string"),
          note: strOrNull(entry["note"]),
        },
      ];
    }),
    inputs: list(raw["inputs"]).flatMap((entry) => {
      if (!isObject(entry)) return [];
      const name_ = str(entry["name"]).trim();
      if (name_ === "") return [];
      return [
        {
          inputID: str(entry["inputID"], projectID("input")),
          name: name_,
          modality: str(entry["modality"]),
          format: str(entry["format"]),
          where: str(entry["where"]),
          approximateBytes: numOrNull(entry["approximateBytes"]),
          note: strOrNull(entry["note"]),
        },
      ];
    }),
    intent: {
      tokens: numOrNull(intent["tokens"]),
      wallSeconds: numOrNull(intent["wallSeconds"]),
      acceleratorSeconds: numOrNull(intent["acceleratorSeconds"]),
      external: list(intent["external"]).flatMap((entry) => {
        if (!isObject(entry)) return [];
        const name_ = str(entry["name"]).trim();
        if (name_ === "") return [];
        const used = numOrNull(entry["used"]);
        return [
          {
            resourceID: str(entry["resourceID"], projectID("resource")),
            name: name_,
            kind: oneOf(entry["kind"], RESOURCE_KINDS, "other"),
            units: str(entry["units"]),
            allowance: numOrNull(entry["allowance"]),
            used,
            // A recorded number with no recorded source is still unattributed. `null` here renders as
            // "not measured", which is the honest reading of a figure nobody stands behind.
            usedFrom:
              used === null ? null : entry["usedFrom"] === "measured" ? "measured" : "entered",
            note: strOrNull(entry["note"]),
          },
        ];
      }),
    },
    milestones: list(raw["milestones"]).flatMap((entry) => {
      if (!isObject(entry)) return [];
      const name_ = str(entry["name"]).trim();
      if (name_ === "") return [];
      return [
        {
          milestoneID: str(entry["milestoneID"], projectID("milestone")),
          name: name_,
          dueISO: strOrNull(entry["dueISO"]),
          state: oneOf(entry["state"], MILESTONE_STATES, "open"),
          note: strOrNull(entry["note"]),
        },
      ];
    }),
    mockups: list(raw["mockups"]).flatMap((entry) => {
      if (!isObject(entry)) return [];
      return [
        {
          mockupID: str(entry["mockupID"], projectID("mockup")),
          name: str(entry["name"], "Sketch"),
          boxes: list(entry["boxes"]).flatMap((box) => {
            if (!isObject(box)) return [];
            const x = numOrNull(box["x"]);
            const y = numOrNull(box["y"]);
            const w = numOrNull(box["w"]);
            const h = numOrNull(box["h"]);
            if (x === null || y === null || w === null || h === null) return [];
            // Clamped into the logical space rather than dropped: a box nudged off the edge by a bad
            // write is recoverable, and losing somebody's sketch is not.
            return [
              {
                boxID: str(box["boxID"], projectID("box")),
                x: clamp(x, 0, 1000),
                y: clamp(y, 0, 1000),
                w: clamp(w, 8, 1000),
                h: clamp(h, 8, 1000),
                label: str(box["label"]),
                kind: oneOf(box["kind"], BOX_KINDS, "none"),
                note: strOrNull(box["note"]),
              },
            ];
          }),
        },
      ];
    }),
    submissions: list(raw["submissions"]).flatMap((entry) => {
      if (!isObject(entry)) return [];
      const marker = strOrNull(entry["marker"]);
      if (marker === null) return [];
      return [
        {
          problemID: strOrNull(entry["problemID"]),
          runID: strOrNull(entry["runID"]),
          submittedAt: str(entry["submittedAt"]),
          marker,
          objective: str(entry["objective"]),
        },
      ];
    }),
    drafts: list(raw["drafts"]).flatMap((entry) => {
      if (!isObject(entry)) return [];
      const marker = strOrNull(entry["marker"]);
      if (marker === null) return [];
      return [
        {
          draftID: str(entry["draftID"], projectID("draft")),
          field: str(entry["field"]),
          requestedAt: str(entry["requestedAt"]),
          marker,
          problemID: strOrNull(entry["problemID"]),
          runID: strOrNull(entry["runID"]),
          state: oneOf(entry["state"], DRAFT_STATES, "asking"),
          text: strOrNull(entry["text"]),
          failure: strOrNull(entry["failure"]),
          model: strOrNull(entry["model"]),
          request: str(entry["request"]),
        },
      ];
    }),
    archivedAt: strOrNull(raw["archivedAt"]),
  };
}

export function readIndex(raw: unknown): ProjectSummary[] {
  const parsed = typeof raw === "string" ? safeParse(raw) : raw;
  return list(parsed).flatMap((entry) => {
    if (!isObject(entry)) return [];
    const id = strOrNull(entry["projectID"]);
    const name = str(entry["name"]).trim();
    if (id === null || name === "") return [];
    return [
      {
        projectID: id,
        name,
        createdAt: str(entry["createdAt"]),
        archivedAt: strOrNull(entry["archivedAt"]),
      },
    ];
  });
}

function safeParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Read an imported project, giving it a new id if one already holds its old one.
 *
 * Silently overwriting somebody's plan with a file they dragged in is unrecoverable, and a browser has
 * no wastebasket. So a collision renames rather than replaces, and says which it did — the caller
 * shows that, because an import that quietly duplicated a project is one nobody will trust again.
 */
export function importProject(
  raw: string,
  held: ReadonlySet<string>,
): { project: Project; renamedFrom: string | null } | null {
  const project = readProject(safeParse(raw));
  if (project === null) return null;
  if (!held.has(project.projectID)) return { project, renamedFrom: null };
  const was = project.projectID;
  return {
    project: { ...project, projectID: projectID("project"), name: `${project.name} (imported)` },
    renamedFrom: was,
  };
}

export const exportProject = (project: Project): string => JSON.stringify(project, null, 1);

/* ------------------------------------------------------------------------------------- storage */

const PREFIX = "imbra.app:project";

export const indexKey = (workspace: string): string => `${PREFIX}s:${workspace}`;
export const projectKey = (workspace: string, id: string): string => `${PREFIX}:${workspace}:${id}`;

/**
 * The scope a project's storage keys are actually read under: this daemon, and this conversation.
 *
 * A project is attached to one conversation (see `Conversation.attachedProjectIds`) and invisible from
 * any other — the workspace half keeps daemon/workspace isolation exactly as before, the conversation
 * half is what makes a project created in one chat unreachable from a different one.
 */
export const conversationScope = (workspace: string, conversationId: string): string =>
  `${workspace}::${conversationId}`;

/**
 * Which project is open, shared by the panel and the chat.
 *
 * Both edit the same record and each has to know which one the other means, so "open" is a fact about
 * the workspace rather than a parameter of one panel. One key, read by both, changed by either.
 */
export const openKey = (workspace: string): string => `${PREFIX}-open:${workspace}`;

/**
 * How the two are told the record changed.
 *
 * A same-document event rather than a storage listener: `storage` events fire in *other* tabs and not
 * in the one that wrote, which is exactly backwards for a panel and a composer sitting in one page.
 * Anything holding a project listens for this and re-reads.
 */
export const PROJECT_CHANGED = "imbra.app:project-changed";

export function announceProjectChange(projectID: string | null): void {
  if (typeof CustomEvent !== "function" || typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(PROJECT_CHANGED, { detail: { projectID } }));
}

/**
 * A project record or the project list was written, by whichever editor.
 *
 * Separate from `PROJECT_CHANGED`, which means "a different project is open" and is deliberately not
 * sent when nothing about that changed, to break a re-announcement loop. A write is a different fact:
 * the same project can be open in two editors — the Projects view and a Project panel in the dock —
 * and each held its own copy read once at mount. Each `save` wrote that copy back, so a project made
 * in one editor was dropped from the list by the next save in the other, and a rename in one was
 * undone by an objective typed in the other. Both editors run in one page, so telling the other to
 * re-read on every write means it can never edit a copy older than the last save.
 *
 * `from` names the editor that wrote, so it does not re-read its own write.
 */
export const PROJECT_SAVED = "imbra.app:project-saved";

export function announceProjectSaved(projectID: string | null, from: string): void {
  if (typeof CustomEvent !== "function" || typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(PROJECT_SAVED, { detail: { projectID, from } }));
}

/**
 * Storage that survives a browser refusing it.
 *
 * A private window throws on `localStorage` rather than returning null, and a workspace that cannot
 * remember a plan must still let somebody write one. Every failure costs the record, never the panel.
 */
export function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStored(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function removeStored(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* Nothing to do: the record stays, and the panel keeps working. */
  }
}
