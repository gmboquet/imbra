/**
 * What the agent is doing, while it does it.
 *
 * The conversation showed a person's message, then "Sending…", then an answer. Everything between —
 * the searches, the files read, the commands run, the ones that failed and were retried — was emitted
 * by the daemon and dropped by the client, because `tool_call` and `tool_result` were not in the set
 * of things considered conversational. Timed against a real question, that is twenty-five seconds of
 * a spinner and no way to tell a slow answer from a stuck one.
 *
 * Being able to watch is most of what makes a harness usable. It is how you notice it is grepping the
 * wrong directory, or has read the same file four times, or is about to answer from nothing — and it
 * is the difference between trusting an answer and having to take it on faith.
 *
 * **A call and its result are one thing to a reader.** The daemon emits them as two events because
 * they happen at two times, and pairing them here is what turns "tool_call grep" followed later by
 * "tool_result grep" into "grep — 74 lines". Unpaired is not an error state: a call with no result yet
 * is a call still running, which is exactly the thing somebody watching wants to see.
 *
 * **Output is folded away, not thrown away.** A single `read` can return four thousand lines, and a
 * transcript that inlines them is one nobody can scroll. The first line and the size are shown, the
 * rest opens on request — the same bargain the knowledge panel makes with a long claim.
 */

import { t } from "./i18n.js";
export type Outcome = "running" | "ok" | "failed";

/**
 * A file edit, as the two sides of it.
 *
 * The `edit` tool takes the exact text it is replacing and the exact text replacing it, so both sides
 * of the change are in the call itself — no before-state has to be fetched or remembered, and the
 * diff is exactly as true as the call was.
 *
 * Absent for every other tool, including `write`. A write carries the new content and nothing about
 * what was there, and showing the whole new file marked as added would claim the file did not exist.
 */
export interface Change {
  path: string;
  before: string;
  after: string;
  /** Whether the tool was asked to change every occurrence rather than the one. */
  everywhere: boolean;
}

export interface Activity {
  /** The tool call's own id, which is what pairs it with its result. */
  id: string;
  tool: string;
  /** The arguments, as one readable line. */
  detail: string;
  outcome: Outcome;
  /** What came back, in full. Rendered folded. */
  output: string;
  /** Saved gateway excerpts may be shorter than the original live result. */
  outputExcerpt?: boolean;
  /** Bytes kept as an artifact, when the runtime kept one. */
  bytes?: number;
  /** What this call changed in a file, when it changed one. */
  change?: Change;
  /**
   * The delegate that made this call, when it was not the agent you are talking to.
   *
   * Absent for the lead's own calls, which are the common case and need no attribution. Present for
   * work done inside a delegation, because "grep -rn ..." means something different depending on
   * whether the model you asked ran it or a runner three tiers down did.
   */
  by?: string;
  /** Actual dispatch identity recorded by the runtime, never inferred from a role. */
  model?: string;
  occurredAt: string;
}

interface RawEvent {
  eventType: string;
  payload: Record<string, unknown>;
  occurredAt: string;
}

function text(payload: Record<string, unknown>, key: string): string {
  const value = payload[key];
  return typeof value === "string" ? value : "";
}

/**
 * The arguments of a call, as the one line somebody scanning a transcript can read.
 *
 * Which argument matters depends on the tool, and guessing wrong is worse than saying nothing: a row
 * reading `bash` tells a reader less than no row at all, because it looks like information. The
 * well-known argument names come first, then any single short string argument, then the count.
 */
export function detailOf(tool: string, input: Record<string, unknown>): string {
  if (tool === "delegate_to_agent") {
    const tasks = Array.isArray(input.tasks) ? input.tasks : [input];
    return tasks.filter((task): task is Record<string, unknown> => !!task && typeof task === "object").map(task => {
      const who = typeof task.persona === "string" ? task.persona : "specialist";
      const model = typeof task.model === "string" ? ` · ${task.model}` : "";
      return `${who}${model}: ${typeof task.task === "string" ? firstLine(task.task) : "delegated task"}`;
    }).join("; ");
  }
  for (const key of ["command", "pattern", "query", "path", "file_path", "url", "objective", "prompt", "text"]) {
    const value = input[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  const strings = Object.entries(input).filter(
    ([, v]) => typeof v === "string" && v.trim() !== "" && v.length < 120,
  );
  if (strings.length === 1) return String(strings[0]![1]).trim();
  const keys = Object.keys(input);
  // Named rather than counted where there is room: "path, pattern" says more than "2 arguments" and
  // is exactly as honest.
  if (keys.length > 0 && keys.join(", ").length <= 60) return keys.join(", ");
  return keys.length === 0 ? "" : `${keys.length} arguments`;
}

/**
 * How much of a result to show before folding.
 *
 * One line. A tool's first line is nearly always its answer — a count, a path, an error — and the
 * rest is the working.
 */
export function firstLine(output: string): string {
  const line = output.split("\n").find((l) => l.trim() !== "") ?? "";
  return line.length > 160 ? `${line.slice(0, 159).trimEnd()}…` : line;
}

/** How big a result is, in the words somebody reads. */
export function sizeOf(output: string): string {
  const lines = output === "" ? 0 : output.split("\n").length;
  if (lines <= 1) return (output.length === 1 ? t("app.character", { length: output.length }) : t("app.characters", { length: output.length }));
  return t("app.lines", { lines });
}

/**
 * Whether a run did any tool work at all, by anyone.
 *
 * Lives here rather than at the call site because it is the gate on `activityFrom`, and the two have
 * to agree about what counts: a caller that looked only for top-level tool events never handed a run
 * to the projection unless the lead itself ran something. A lead that decomposed cleanly and made no
 * calls of its own -- the behaviour the whole fleet exists to produce -- got an empty Activity
 * however much its delegates did.
 *
 * That was invisible because the projection had tests and its gate did not.
 */
const TOOL_EVENTS = new Set(["tool_call", "tool_result", "tool_artifact"]);

export function hasToolActivity(event: { event_type: string; payload?: unknown }): boolean {
  if (TOOL_EVENTS.has(event.event_type)) return true;
  if (event.event_type !== "delegation_event") return false;
  const inner = (event.payload as { event?: { type?: unknown } } | undefined)?.event;
  return typeof inner?.type === "string" && TOOL_EVENTS.has(inner.type);
}

/**
 * Pair each call with its result.
 *
 * By id, not by position: tools can be called in parallel, and a transcript that assumed the next
 * result belongs to the last call would attribute one tool's output to another the first time two
 * ran at once — which is the failure mode that makes a transcript worse than no transcript.
 */
export function activityFrom(events: readonly RawEvent[]): Activity[] {
  const byId = new Map<string, Activity>();
  const models = new Map<string, string>();
  for (const event of events) {
    if (event.eventType === "delegation_start" && typeof event.payload.model === "string") models.set(text(event.payload, "id"), event.payload.model);
  }
  const order: string[] = [];
  for (const raw of events) {
    /* Unwrap delegated events before pairing calls with results. The wrapper ID belongs to the delegation. */
    const wrapped = raw.eventType === "delegation_event"
      ? (raw.payload["event"] as { type?: unknown } | undefined)
      : undefined;
    const by = wrapped && typeof raw.payload["persona"] === "string"
      ? (raw.payload["persona"] as string)
      : undefined;
    const event: RawEvent = wrapped && typeof wrapped.type === "string"
      ? { eventType: wrapped.type, payload: wrapped as Record<string, unknown>, occurredAt: raw.occurredAt }
      : raw;

    const payload = event.payload;
    /*
     * Call ids are unique within a session, not across them.
     *
     * Each delegate runs its own session and numbers its calls from the start, so two delegates
     * working at once both emit a first call -- and pairing by the bare id would fold one runner's
     * result onto another runner's call. This file's own reason for pairing by id rather than by
     * position applies with more force here: parallel pieces are the normal case in a decomposition,
     * not the rare one.
     *
     * The delegation's id namespaces them. It is the wrapper's, so it is the same for every event of
     * one piece and different for every piece.
     */
    const within = wrapped ? `${text(raw.payload, "id")}/` : "";
    const bare = text(payload, "id");
    const id = bare === "" ? "" : `${within}${bare}`;
    if (event.eventType === "tool_call") {
      if (id === "") continue;
      const input = (payload["input"] ?? {}) as Record<string, unknown>;
      const tool = text(payload, "name");
      if (!byId.has(id)) order.push(id);
      const args = typeof input === "object" && input !== null ? input : {};
      byId.set(id, {
        id,
        tool,
        detail: detailOf(tool, args),
        outcome: "running",
        output: "",
        occurredAt: event.occurredAt,
        ...(changeIn(tool, args) ? { change: changeIn(tool, args)! } : {}),
        ...(by ? { by } : {}),
        ...(wrapped && models.has(text(raw.payload, "id")) ? { model: models.get(text(raw.payload, "id"))! } : {}),
      });
      continue;
    }
    if (event.eventType === "tool_result") {
      const held = byId.get(id);
      // A result whose call was never seen. Happens at a page boundary, and dropping it would leave a
      // reader looking at a gap; kept as a row that says what came back without pretending to know
      // what was asked.
      const tool = text(payload, "name");
      const base: Activity = held ?? {
        id: id || `result-${order.length}`,
        tool,
        detail: "",
        outcome: "running",
        output: "",
        occurredAt: event.occurredAt,
        ...(by ? { by } : {}),
        ...(wrapped && models.has(text(raw.payload, "id")) ? { model: models.get(text(raw.payload, "id"))! } : {}),
      };
      if (!held) order.push(base.id);
      byId.set(base.id, {
        ...base,
        tool: base.tool || tool,
        outcome: payload["isError"] === true ? "failed" : "ok",
        output: text(payload, "output"),
      });
      continue;
    }
    if (event.eventType === "tool_artifact") {
      const held = byId.get(id);
      const bytes = payload["bytes"];
      if (held && typeof bytes === "number") byId.set(id, { ...held, bytes });
    }
  }
  return order.flatMap((id) => {
    const held = byId.get(id);
    return held ? [held] : [];
  });
}

/** One line about a whole run, for a reader who does not want the detail. */
export function activitySummary(activity: readonly Activity[]): string {
  if (activity.length === 0) return "";
  const running = activity.filter((a) => a.outcome === "running").length;
  const failed = activity.filter((a) => a.outcome === "failed").length;
  const tools = [...new Set(activity.map((a) => a.tool))].filter(Boolean);
  const parts = [(activity.length === 1 ? t("app.step", { length: activity.length }) : t("app.steps", { length: activity.length }))];
  if (tools.length > 0) parts.push(tools.slice(0, 4).join(", ") + (tools.length > 4 ? ", …" : ""));
  // Both counted, because "one of these failed" and "one is still going" are the two things a reader
  // scanning a collapsed run actually needs to know.
  if (failed > 0) parts.push(`${failed} failed`);
  if (running > 0) parts.push(`${running} still running`);
  return parts.join(" · ");
}


/**
 * The change a call describes, when it describes one.
 *
 * Only `edit`, and only because `edit` is the one tool whose arguments contain both sides. Guessing
 * for the others would mean either fetching the file — which is a different thing from what the agent
 * did, and may have changed since — or presenting a whole new file as added, which claims it did not
 * exist before.
 */
export function changeIn(tool: string, input: Record<string, unknown>): Change | null {
  if (tool.toLowerCase() !== "edit") return null;
  const path = input["path"] ?? input["file_path"];
  const before = input["old_string"];
  const after = input["new_string"];
  if (typeof before !== "string" || typeof after !== "string") return null;
  if (before === after) return null;
  return {
    path: typeof path === "string" ? path : "",
    before,
    after,
    everywhere: input["replace_all"] === true,
  };
}
