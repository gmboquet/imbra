import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";

import { REASK_SIMILARITY, similarity } from "./feedback.js";
import { asksForPicture } from "./picture-intent.js";
import { repeatStopped } from "./repeated-calls.js";
import { taskFeatures, type RouterExample } from "./router-train.js";
import type { ModelClass } from "./tiers.js";

export interface RoutingAsk {

  model?: string;
  route?: "cheap" | "fast";
  mustStayLocal: boolean;
  operation?: "image_generation";
  agent: boolean;
  skills: number;

  comparison: boolean;
  attachments: number;
}

export interface RoutingChoice {
  provider: string;
  model: string;
  modelClass?: ModelClass;
  local: boolean;
  because: string;

  passedOver?: ModelClass[];

  trial?: boolean;
}

export interface RoutingRun {
  status: string;
  toolCalls: number;
  artifacts: number;
  replyChars: number;
  ms: number;

  failure?: string;

  corrected?: "not_an_answer" | "echoed_note";
}

export function requestFailed(message: string): boolean {
  return /configured model request failed|model request failed|fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|socket hang up|network error|insufficient balance|rate limit|too many requests|overloaded|service unavailable|bad gateway|gateway timeout|invalid api key|unauthori[sz]ed|\b(?:401|402|403|408|429|500|502|503|504)\b/i.test(
    message,
  );
}

export type UnlabelledReason =
  | "never_finished"
  | "request_failed"
  | "partial"
  | "next_message_elsewhere"
  | "awaiting_next_message"
  | "set_aside";

export interface RoutingRecord {
  kind: "run";
  runId: string;
  at: string;
  objective: string;
  asked: RoutingAsk;
  chose: RoutingChoice | null;
  did: RoutingRun;

  delivered: boolean | null;

  because: string;

  unlabelled?: UnlabelledReason;

  labelledBy?: "app" | "api" | "next_message";
}

export interface RoutingLabel {
  kind: "label";
  runId: string;
  delivered: boolean;
  because: string;
  at: string;

  source?: "person" | "next_message";

  note?: string;

  next_run_id?: string;

  similarity?: number;

  origin?: string;
}

export interface RoutingUnlabelled {
  kind: "unlabelled";
  runId: string;
  reason: Extract<UnlabelledReason, "partial" | "next_message_elsewhere">;
  because: string;
  at: string;

  next_run_id: string;
  similarity?: number;
}

export interface RoutingSetAside {
  kind: "set_aside";
  runId: string;
  because: string;
  at: string;

  origin?: string;
}

export type RoutingLine = RoutingRecord | RoutingLabel | RoutingUnlabelled | RoutingSetAside;

export function outcomeOfRun(did: RoutingRun): {
  delivered: boolean | null;
  because: string;
  awaitsVerdict: boolean;

  unlabelled?: UnlabelledReason;
} {

  const repeated = did.failure === undefined ? null : repeatStopped(did.failure);
  if ((did.status === "failed" || did.status === "error") && repeated !== null) {
    return {
      delivered: false,
      because: repeated === "error"
        ? "the model repeated a call that kept failing the same way, until the run was stopped"
        : "the model repeated a call that kept returning the same result, until the run was stopped",
      awaitsVerdict: false,
    };
  }
  if ((did.status === "failed" || did.status === "error") && did.failure !== undefined && requestFailed(did.failure)) {
    return {
      delivered: null,
      because: `the request to the model failed before it could answer (${did.failure.slice(0, 120)}), which says nothing about the model`,
      awaitsVerdict: false,
      unlabelled: "request_failed",
    };
  }
  if (did.status === "failed" || did.status === "error") {
    return { delivered: false, because: `the run ended ${did.status}`, awaitsVerdict: false };
  }
  if (did.status === "insufficient" || did.status === "unsupported") {
    return { delivered: false, because: `the run ended ${did.status}, with nothing to show for it`, awaitsVerdict: false };
  }

  if (did.corrected === "not_an_answer" || did.corrected === "echoed_note") {
    return {
      delivered: false,
      because: did.corrected === "not_an_answer"
        ? "the model's first reply was a tool call written as text, not an answer"
        : "the model's first reply was a stored passage's note said back, not an answer",
      awaitsVerdict: false,
    };
  }
  if (did.status === "satisfied" && did.replyChars === 0 && did.artifacts === 0) {
    return { delivered: false, because: "the run ended without an answer or an artifact", awaitsVerdict: false };
  }
  if (did.status === "budget_exhausted" || did.status === "stopped" || did.status === "cancelled" || did.status === "aborted") {

    return { delivered: null, because: "the run never finished, so nothing here judges the model", awaitsVerdict: false, unlabelled: "never_finished" };
  }
  return {
    delivered: null,
    because: "answered; whether it landed is for what the person does next",
    awaitsVerdict: true,
    unlabelled: "awaiting_next_message",
  };
}

function plainly(text: string): string {
  return text.replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim().toLowerCase();
}

const OPENS_A_CORRECTION =
  /^(?:i\s+said\b|i\s+meant\b|no(?:\s*[,.!;:]|\s*$)|nope\b|wrong\b|that(?:'s|s|\s+is)\s+(?:not|wrong)\b|that\s+isn't\b|not\s+what\s+i\b)/;

function quotedSpans(text: string): string[] {
  const spans: string[] = [];
  const marks = /(?:^|[\s(\[{:,;])(?:"([^"\n]+)"|“([^”\n]+)”|'([^'\n]+)'|«([^»\n]+)»)(?=$|[\s)\]}.,;:!?])/g;
  const normalised = text.replace(/[‘’]/g, "'");
  for (const found of normalised.matchAll(marks)) {
    const span = found[1] ?? found[2] ?? found[3] ?? found[4];
    if (span) spans.push(span);
  }
  for (const found of normalised.matchAll(/^\s*>\s?(.+)$/gm)) spans.push(found[1]!);
  return spans;
}

export function correctionOf(next: string, previous: string): string | undefined {
  const said = plainly(next).replace(/^[\s"'“”«»(\[*_]+/, "");
  if (OPENS_A_CORRECTION.test(said)) return `it opened “${next.trim().slice(0, 60)}”`;
  const earlier = plainly(previous);
  for (const span of quotedSpans(next)) {
    const quoted = plainly(span).replace(/^[\s.,;:!?]+|[\s.,;:!?]+$/g, "");
    if (quoted.length < 3 || !/\p{L}/u.test(quoted) || !earlier.includes(quoted)) continue;
    if (quoted === earlier.replace(/[\s.,;:!?]+$/g, "") || quoted.split(" ").length >= 2) return `it quoted it back: “${span.trim().slice(0, 60)}”`;
  }
  return undefined;
}

export type FollowUpVerdict =
  | { delivered: boolean; because: string; similarity: number }
  | { delivered: null; reason: Extract<UnlabelledReason, "partial">; because: string; similarity: number };

const PARTIAL_BECAUSE = "the run ended partial, and asking something else after part of an answer is not approval of it";

export function judgedByFollowUp(earlier: Pick<RoutingRecord, "objective" | "did">, next: string): FollowUpVerdict {
  const alike = plainly(earlier.objective) === plainly(next) ? 1 : similarity(earlier.objective, next);
  const rounded = Number(alike.toFixed(2));
  if (alike >= REASK_SIMILARITY) {
    return {
      delivered: false,
      because: rounded === 1 ? "the same question came back straight after" : "the question came back rephrased straight after",
      similarity: rounded,
    };
  }
  const correction = correctionOf(next, earlier.objective);
  if (correction !== undefined) return { delivered: false, because: `the next message corrected it: ${correction}`, similarity: rounded };
  if (earlier.did.status === "partial") return { delivered: null, reason: "partial", because: PARTIAL_BECAUSE, similarity: rounded };
  return { delivered: true, because: "the next message asked something else", similarity: rounded };
}

export function awaitsFollowUp(record: RoutingRecord): boolean {
  return record.delivered === null && (record.unlabelled === undefined
    ? outcomeOfRun(record.did).awaitsVerdict
    : record.unlabelled === "awaiting_next_message" || record.unlabelled === "next_message_elsewhere");
}

export async function appendRouting(path: string, line: RoutingLine): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, `${JSON.stringify(line)}\n`, "utf8");
}

export async function readRouting(path: string): Promise<RoutingRecord[]> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const runs = new Map<string, RoutingRecord>();
  const notes: Array<RoutingLabel | RoutingUnlabelled | RoutingSetAside> = [];
  for (const line of raw.split("\n")) {
    const text = line.trim();
    if (!text) continue;
    let held: RoutingLine;
    try {
      held = JSON.parse(text) as RoutingLine;
    } catch {
      continue;
    }
    if (held.kind === "run" && typeof held.runId === "string") runs.set(held.runId, held);
    else if ((held.kind === "label" || held.kind === "unlabelled" || held.kind === "set_aside") && typeof held.runId === "string") notes.push(held);
  }

  const byClock = new Map<string, RoutingRecord[]>();
  for (const run of runs.values()) byClock.set(run.at, [...(byClock.get(run.at) ?? []), run]);
  const nextOf = (note: RoutingLabel | RoutingUnlabelled): RoutingRecord | undefined => {
    if (note.next_run_id !== undefined) return runs.get(note.next_run_id);
    const same = (byClock.get(note.at) ?? []).filter((run) => run.runId !== note.runId);
    return same.length === 1 ? same[0] : undefined;
  };

  const judged = new Set<string>();
  const elsewhere = new Map<string, string>();

  const aside = new Set<string>();
  for (const note of notes) {
    const run = runs.get(note.runId);
    if (!run) continue;
    if (note.kind === "set_aside") {
      aside.add(run.runId);
      run.delivered = null;
      delete run.labelledBy;
      run.because = note.because;
      continue;
    }
    if (note.kind === "label" && note.source === "person") {
      aside.delete(run.runId);
      run.delivered = note.delivered;
      run.because = note.because;
      run.labelledBy = note.origin ? "app" : "api";
      continue;
    }
    if (aside.has(run.runId)) continue;
    if (note.kind === "unlabelled" && note.reason === "next_message_elsewhere") {
      if (!elsewhere.has(run.runId)) elsewhere.set(run.runId, note.because);
      continue;
    }
    if (run.delivered !== null || judged.has(run.runId) || !outcomeOfRun(run.did).awaitsVerdict) continue;
    judged.add(run.runId);
    const next = nextOf(note);
    const verdict: { delivered: boolean | null; because: string } = next
      ? judgedByFollowUp(run, next.objective)
      : note.kind === "unlabelled"
        ? { delivered: null, because: note.because }
        : note.delivered && run.did.status === "partial"
          ? { delivered: null, because: PARTIAL_BECAUSE }
          : { delivered: note.delivered, because: note.because };
    run.because = verdict.because;
    if (verdict.delivered === null) run.unlabelled = "partial";
    else { run.delivered = verdict.delivered; run.labelledBy = "next_message"; }
  }

  for (const run of runs.values()) {
    if (aside.has(run.runId)) {
      run.delivered = null;
      delete run.labelledBy;
      run.unlabelled = "set_aside";
      continue;
    }
    if (run.delivered !== null) {
      delete run.unlabelled;
      continue;
    }
    if (run.unlabelled !== undefined) continue;
    const own = outcomeOfRun(run.did);
    const moved = own.awaitsVerdict ? elsewhere.get(run.runId) : undefined;
    run.unlabelled = moved !== undefined ? "next_message_elsewhere" : own.unlabelled ?? "awaiting_next_message";
    if (moved !== undefined) run.because = moved;
  }
  return [...runs.values()];
}

export type ChosenBy = "person" | "router" | "default";

export function chosenBy(record: RoutingRecord): ChosenBy {

  if (record.asked.model !== undefined || record.asked.comparison) return "person";
  if (record.asked.route !== undefined || record.asked.mustStayLocal) return "router";
  return "default";
}

export function routingFeatures(objective: string, asked: Pick<RoutingAsk, "attachments" | "operation">): number[] {
  return taskFeatures(objective, {
    needs: 0,
    files: asked.attachments,
    knowledge: 0,
    produces: asked.operation === "image_generation" || asksForPicture(objective) ? 1 : 0,
  });
}

export function routerExamplesFrom(
  records: readonly RoutingRecord[],
  forClass?: ModelClass,
  classNow?: (provider: string, model: string) => ModelClass | undefined,
): RouterExample[] {
  const classOf = (record: RoutingRecord): ModelClass | undefined =>
    classNow && record.chose ? classNow(record.chose.provider, record.chose.model) : record.chose?.modelClass;
  return records
    .filter((record) => record.delivered !== null && record.chose !== null &&

      (!record.asked.comparison || record.labelledBy !== "next_message") &&
      (forClass === undefined || classOf(record) === forClass))
    .map((record) => ({
      task: record.objective,
      modelClass: classOf(record) ?? "small",
      delivered: record.delivered === true,
      features: routingFeatures(record.objective, record.asked),
      chosenBy: chosenBy(record),
      ...(record.chose?.model ? { model: record.chose.model } : {}),
      attachments: record.asked.attachments,
      ...(record.labelledBy === "next_message" ? { inferred: true } : {}),
    }));
}

export function routingCorpus(records: readonly RoutingRecord[]): {
  runs: number;
  labelled: number;
  delivered: number;
  notDelivered: number;

  chosenByPerson: number;

  saidByPerson: number;

  recordedThroughApi: number;

  readOffNextMessage: number;

  fromRunEnding: number;
  byModel: Record<string, { delivered: number; notDelivered: number }>;

  unlabelledByReason: Partial<Record<UnlabelledReason, number>>;
} {
  const byModel: Record<string, { delivered: number; notDelivered: number }> = {};
  const unlabelledByReason: Partial<Record<UnlabelledReason, number>> = {};
  let delivered = 0;
  let notDelivered = 0;
  let chosenByPerson = 0;
  let saidByPerson = 0;
  let recordedThroughApi = 0;
  let readOffNextMessage = 0;
  let fromRunEnding = 0;
  for (const record of records) {
    if (chosenBy(record) === "person") chosenByPerson += 1;
    if (record.delivered === null) {
      const reason = record.unlabelled ?? outcomeOfRun(record.did).unlabelled ?? "awaiting_next_message";
      unlabelledByReason[reason] = (unlabelledByReason[reason] ?? 0) + 1;
      continue;
    }
    const name = record.chose?.model ?? "(nothing chosen)";
    byModel[name] ??= { delivered: 0, notDelivered: 0 };
    if (record.delivered) { delivered += 1; byModel[name].delivered += 1; }
    else { notDelivered += 1; byModel[name].notDelivered += 1; }

    if (record.labelledBy === "app") saidByPerson += 1;
    else if (record.labelledBy === "api") recordedThroughApi += 1;
    else if (record.labelledBy === "next_message") readOffNextMessage += 1;
    else fromRunEnding += 1;
  }
  return {
    runs: records.length, labelled: delivered + notDelivered, delivered, notDelivered, chosenByPerson, saidByPerson, recordedThroughApi,
    readOffNextMessage, fromRunEnding, byModel, unlabelledByReason,
  };
}
