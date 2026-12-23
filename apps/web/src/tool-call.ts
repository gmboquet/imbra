import type { EventEnvelope, JsonValue } from "@imbra/client-contracts";
import { t } from "./i18n.js";

/**
 * The call, rather than commentary about the call.
 *
 * `ExecutionTimelineEntry` carries `status`, `progress` and `diagnostic` — three fields that describe
 * a step from outside it. None of them says which tool ran, what it was given, or what came back, so a
 * reader who doubts a number in an answer has nowhere to go: the timeline can say a step succeeded and
 * still not name the thing that succeeded. Every panel in the research workbench is decoration without
 * this, because every one of them is ultimately a way of reaching a call.
 *
 * Two constraints, both taken from the reference run this was designed against:
 *
 *   - **The full record, beside a readable summary — never instead of it.** A trace whose arguments are
 *     elided cannot be replayed, and a result that cannot be replayed is not evidence. `args` and
 *     `result` are kept whole; `summariseCall` exists for the row that has 200 pixels.
 *   - **Timing is recorded, not inferred.** Every optional field here is `null` when the runtime did
 *     not say, and the panels render that as absent. Subtracting one event's timestamp from the next
 *     would produce a plausible duration for a call that was never timed, which is the same class of
 *     mistake as a claim with no call behind it: a number that reads as measured and was not.
 */
export interface ToolCallEntry {
  /** Stable, and referenceable from a claim. This is the whole point of the type. */
  callID: string;
  /** Execution order within the run, one-based, as the runtime numbered it. */
  sequence: number;
  tool: string;
  /** The actual arguments, untruncated. */
  args: Record<string, unknown>;
  /** The actual result, untruncated. `null` is a result; a call that returned nothing has `undefined`. */
  result: unknown;
  ok: boolean;
  /**
   * Offset from execution start, or `null` when the run did not time its calls.
   *
   * The reference run predates its own timing wrapper and carries none: 137 calls, no durations. That
   * is why this is nullable rather than defaulted to zero — a chain of 137 bars all the same length is
   * a picture of timing that was never measured.
   */
  startedAtSeconds: number | null;
  durationSeconds: number | null;
  /**
   * Where the duration went, when the runtime can tell.
   *
   * Duration on its own is ambiguous, and the ambiguity is expensive: a ninety-second call may have
   * computed something or may have sat on a socket that never opened. In the reference run's timed
   * repeat, four weather fetches took 75.01 seconds each — the platform's default connect timeout —
   * and returned nothing, which is 300 seconds of wall clock that every existing view renders
   * identically to 300 seconds of work.
   *
   * `null` when the runtime does not split it, and each phase is separately nullable, because a
   * runtime that times the connect and not the transfer has said one true thing rather than two.
   */
  phases: CallPhases | null;
  /**
   * Which modality this call touched, as the runtime declared it.
   *
   * On the call rather than derived in the view: the chain panel lays out a row per modality, and a
   * view guessing from tool names would be inventing the very structure it claims to be showing.
   * `null` when the runtime did not say, which the chain renders as a stated-unknown row.
   */
  modality: string | null;
  /**
   * Which earlier calls produced values appearing in this call's arguments.
   *
   * `null` — not `[]` — when the runtime does not record dataflow, and the two must not be conflated:
   * an empty array says "this call depended on nothing before it", which is a real and different
   * claim. Everything downstream keys off the difference, because it decides whether the chain panel
   * is drawing dependency or merely execution order.
   */
  derivedFromCallIDs: string[] | null;
  /**
   * Whether this result has been independently recomputed, when anybody has checked.
   *
   * `null` means nothing has been checked, and it is the honest default. Marking an unchecked result
   * as unverified is as wrong as marking it verified: both are verdicts, and no verdict was reached.
   */
  replay: ReplayState;
}

export type ReplayState = "recomputed" | "differed" | "failed" | null;

/** Waiting, moving bytes, and working — three different things a second can be spent on. */
export interface CallPhases {
  connect: number | null;
  transfer: number | null;
  compute: number | null;
}

/** A step the model planned, and what became of it. Not a call; deliberately not the same type. */
export interface PlannedStep {
  /** Where it sat in the model's own numbering. */
  ordinal: number;
  text: string;
  /** Calls that carried this step out. */
  callIDs: string[];
  /** `ran` when calls exist for it, `not_run` when it named work nothing did, `unlinked` otherwise. */
  state: "ran" | "not_run" | "unlinked";
  /**
   * Why this step shows as it does, in words.
   *
   * Silence reads as "done" to every reader, so a step that did not happen carries the sentence that
   * says how that was determined — and so does a step nobody could tell either way about.
   */
  reason: string | null;
}

const MAX_SUMMARY = 160;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Trimmed, with control characters replaced rather than passed through into the DOM. */
const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== ""
    ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "\ufffd").trim()
    : null;

const finite = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const stringList = (value: unknown): string[] | null =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : null;

const REPLAY_STATES: readonly string[] = ["recomputed", "differed", "failed"];

const replayOf = (value: unknown): ReplayState =>
  typeof value === "string" && REPLAY_STATES.includes(value) ? (value as ReplayState) : null;

/**
 * Where a call rides on an event.
 *
 * The upstream client schema is pinned by digest and this repository does not own it, so a tool call
 * arrives in the namespaced extension bag the contract reserves for exactly this. Reading it here — one
 * place, defensively — is what keeps `imbra.app:` string literals out of nine panels.
 */
export const TOOL_CALL_EXTENSION = "imbra.app:tool_call";

/**
 * Read one call off an event, or say there is not one.
 *
 * Returns `null` rather than a half-built entry when the tool is not named. An entry that cannot say
 * what ran is worse than no entry: it occupies a row in the chain that a reader can click and get
 * nowhere from.
 */
export function projectToolCall(event: EventEnvelope): ToolCallEntry | null {
  const raw = (event.extensions as Record<string, JsonValue | undefined>)[TOOL_CALL_EXTENSION];
  if (!isObject(raw)) return null;
  return readToolCall(raw, event.sequence);
}

/**
 * Read one call out of wire JSON, wherever it came from.
 *
 * Shared by the event projection and by the run document the research workbench loads, so both routes
 * produce the same type and the panels never learn which one they are looking at.
 */
export function readToolCall(raw: unknown, fallbackSequence = 0): ToolCallEntry | null {
  if (!isObject(raw)) return null;
  const tool = text(raw["tool"]);
  if (tool === null) return null;
  const sequence = finite(raw["sequence"]) ?? finite(raw["n"]) ?? fallbackSequence;
  const callID = text(raw["call_id"]) ?? text(raw["callID"]) ?? `call-${sequence}`;
  return {
    callID,
    sequence,
    tool,
    args: isObject(raw["args"]) ? (raw["args"] as Record<string, unknown>) : {},
    result: raw["result"],
    // Only an explicit `false` is a failure. A runtime that does not say has not reported one, and
    // rendering every unlabelled call as failed would put hatching across a whole run.
    ok: raw["ok"] !== false,
    startedAtSeconds: finite(raw["started_at_s"]) ?? finite(raw["startedAtSeconds"]),
    durationSeconds: finite(raw["duration_s"]) ?? finite(raw["durationSeconds"]),
    phases: readPhases(raw["phases"]),
    modality: text(raw["modality"]),
    derivedFromCallIDs: stringList(raw["derived_from_call_ids"]),
    replay: replayOf(raw["replay"]),
  };
}

/**
 * The split, when there is one.
 *
 * A phase bag with no usable numbers in it is `null`, not an object of three nulls: the chain panel
 * asks "is this call split" and an empty object answering yes would draw three segments of nothing.
 */
function readPhases(raw: unknown): CallPhases | null {
  if (!isObject(raw)) return null;
  const phases: CallPhases = {
    connect: finite(raw["connect"]) ?? finite(raw["connect_s"]),
    transfer: finite(raw["transfer"]) ?? finite(raw["transfer_s"]),
    compute: finite(raw["compute"]) ?? finite(raw["compute_s"]),
  };
  return phases.connect === null && phases.transfer === null && phases.compute === null ? null : phases;
}

/**
 * Calls in execution order, from a page of events. An event carrying no call is simply not a call.
 *
 * Read the extension when present and support runtimes that publish `tool_call` and `tool_result`
 * events instead. Include delegated calls and retain only the fields each event supplies.
 *
 * `runID` scopes the calls to one run. A workbench's event page is the daemon's most recent hundred
 * events across every run, so without it a run's workbench would show the calls of the run before.
 */
export function toolCalls(events: readonly EventEnvelope[], runID?: string): ToolCallEntry[] {
  const own = runID ? events.filter((event) => event.subject_id === runID) : events;
  const carried = own
    .map(projectToolCall)
    .filter((entry): entry is ToolCallEntry => entry !== null);
  const seen = new Set(carried.map((entry) => entry.callID));
  return [...carried, ...pairedToolCalls(own).filter((entry) => !seen.has(entry.callID))]
    .sort((left, right) => left.sequence - right.sequence);
}

/** A delegate's call is namespaced by its delegation, as Activity names it, so two delegates' `t1` stay two calls. */
function pairedToolCalls(events: readonly EventEnvelope[]): ToolCallEntry[] {
  const calls = new Map<string, ToolCallEntry>();
  for (const event of events) {
    const payload = isObject(event.payload) ? event.payload : {};
    const wrapped = event.event_type === "delegation_event" && isObject(payload["event"]) ? payload["event"] : null;
    const inner = wrapped ?? payload;
    const type = wrapped ? text(wrapped["type"]) : event.event_type;
    const bare = text(inner["id"]);
    if (bare === null || (type !== "tool_call" && type !== "tool_result")) continue;
    const callID = wrapped ? `${text(payload["id"]) ?? ""}/${bare}` : bare;
    const held = calls.get(callID);
    if (type === "tool_call") {
      const tool = text(inner["name"]);
      if (tool === null) continue;
      calls.set(callID, {
        callID, sequence: event.sequence, tool,
        args: isObject(inner["input"]) ? inner["input"] : {},
        result: held?.result, ok: held?.ok ?? true,
        startedAtSeconds: null, durationSeconds: null, phases: null, modality: null, derivedFromCallIDs: null, replay: null,
      });
    } else if (held) {
      calls.set(callID, { ...held, result: inner["output"], ok: inner["isError"] !== true });
    }
  }
  return [...calls.values()];
}

const trim = (value: number): string =>
  Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(6)));

/**
 * One line about a call, for a 20-pixel row.
 *
 * A summary *beside* the record, never in place of it: `args` and `result` on the entry stay whole, and
 * this exists so a table row does not have to render four kilobytes of JSON to say what happened.
 * Numbers come before prose because the reader scanning this column is looking for the value they are
 * about to click through to.
 */
export function summariseCall(call: ToolCallEntry): string {
  const parts: string[] = [];
  const source = isObject(call.result) ? call.result : call.args;
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === "number" && Number.isFinite(value)) parts.push(`${key} ${trim(value)}`);
    else if (typeof value === "boolean") parts.push(`${key} ${value}`);
    else if (typeof value === "string" && value.length <= 32) parts.push(`${key} ${value}`);
    else if (Array.isArray(value)) parts.push(`${key} ×${value.length}`);
    if (parts.join(" · ").length > MAX_SUMMARY) break;
  }
  if (parts.length === 0) return call.ok ? t("chat.returned") : t("chat.failed2");
  return parts.join(" · ").slice(0, MAX_SUMMARY);
}

/** One spelling per value, so `758.90`, `758.9` and `758.900` compare equal. */
export function canonicalNumber(value: number): string {
  if (!Number.isFinite(value)) return "";
  return Math.abs(value) < 1e15 ? String(Number(value.toFixed(6))) : value.toExponential(6);
}

/**
 * Every number a call's result actually contains, as the literal strings a reader would recognise.
 *
 * This is the machinery behind binding a figure in an answer back to the call that produced it. It
 * walks the whole result — nested objects, arrays, the lot — because a number a model quotes is
 * routinely three levels down inside the thing a tool returned.
 *
 * Rounded renderings are emitted alongside the full precision, because a model writes `758.92` for a
 * tool that returned `758.9217`. Rounding is a presentation choice, not a new claim, and treating the
 * two as different numbers would mark a correctly sourced figure as unsupported — the false accusation
 * that makes an honesty marker stop being believed.
 */
export function numbersIn(value: unknown, into = new Set<string>(), depth = 0): Set<string> {
  if (depth > 8 || into.size > 8_000) return into;
  if (typeof value === "number" && Number.isFinite(value)) {
    into.add(canonicalNumber(value));
    for (const places of [0, 1, 2, 3]) into.add(canonicalNumber(Number(value.toFixed(places))));
    return into;
  }
  if (Array.isArray(value)) {
    for (const item of value) numbersIn(item, into, depth + 1);
    return into;
  }
  if (isObject(value)) {
    for (const item of Object.values(value)) numbersIn(item, into, depth + 1);
    return into;
  }
  // A number a tool returned as text is still a number the model can quote back.
  if (typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value.trim())) {
    numbersIn(Number(value.trim()), into, depth + 1);
  }
  return into;
}
