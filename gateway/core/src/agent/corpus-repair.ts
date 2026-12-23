import { readFile } from "node:fs/promises";
import type { AgentEvent } from "./events.js";
import { toolCallsFromEvents, type ToolCallExample } from "./tool-trace.js";
import { redactDeep, type RedactionRule } from "./sharing.js";
import type { ModelClass } from "./tiers.js";

export type RecoveredCall = ToolCallExample & { runId: string | null };

export async function toolCallsFromEventLog(
  path: string,
  rootDispatch: { modelClass: ModelClass; model: string },
): Promise<RecoveredCall[]> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return [];
  }

  const runs = new Map<string, { objective: string; events: AgentEvent[]; times: string[] }>();
  const order: string[] = [];
  for (const line of raw.split("\n")) {
    const text = line.trim();
    if (!text) continue;
    let row: { event_type?: unknown; payload?: unknown; subject_id?: unknown; occurred_at?: unknown };
    try {
      row = JSON.parse(text) as typeof row;
    } catch {
      continue;
    }
    const payload = row.payload;
    if (payload === null || typeof payload !== "object") continue;
    const runId = typeof row.subject_id === "string" ? row.subject_id : "(unattributed)";
    if (!runs.has(runId)) {
      runs.set(runId, { objective: "(unknown objective)", events: [], times: [] });
      order.push(runId);
    }
    const run = runs.get(runId)!;
    if (row.event_type === "problem.submitted") {
      const stated = (payload as { objective?: unknown }).objective;
      if (typeof stated === "string" && stated.trim() !== "") run.objective = stated;
      continue;
    }
    if (typeof (payload as { type?: unknown }).type !== "string") continue;
    const event = payload as AgentEvent;
    run.events.push(event);
    const at = row.occurred_at;

    for (let i = 0; i < toolCallsWithin(event); i += 1) {
      run.times.push(typeof at === "string" ? at : "");
    }
  }

  const recovered: RecoveredCall[] = [];
  for (const runId of order) {
    const run = runs.get(runId)!;
    if (run.events.length === 0) continue;

    let next = 0;
    const at = (): string => {
      const stamped = run.times[next];
      next += 1;
      return stamped && stamped !== "" ? stamped : new Date().toISOString();
    };
    for (const call of toolCallsFromEvents(run.events, run.objective, rootDispatch, at)) {
      recovered.push({ ...call, runId: runId === "(unattributed)" ? null : runId });
    }
  }
  return recovered;
}

function toolCallsWithin(event: AgentEvent): number {
  if (event.type === "tool_call") return 1;
  if (event.type === "delegation_event") return toolCallsWithin(event.event);
  return 0;
}

export function exampleKey(example: ToolCallExample): string {
  const args = example.arguments ?? {};
  const canonical = Object.keys(args)
    .sort()
    .map((k) => k + "=" + JSON.stringify((args as Record<string, unknown>)[k]))
    .join("&");
  return [
    example.model,
    example.modelClass,
    example.tool,
    example.task,
    canonical,
    String(example.wellFormed),
    String(example.succeeded),
    String(example.approved),
  ].join(" ");
}

export interface RebuildReport {

  derived: number;

  alreadyHeld: number;

  added: number;

  summary: string;
}

export async function rebuildCorpus(
  eventLogPath: string,
  corpusPath: string,
  rootDispatch: { modelClass: ModelClass; model: string },
  io: {
    readCorpus: (path: string) => Promise<ToolCallExample[]>;
    append: (path: string, examples: readonly ToolCallExample[]) => Promise<void>;
  },
): Promise<RebuildReport> {
  const derived = await toolCallsFromEventLog(eventLogPath, rootDispatch);
  const held = new Set((await io.readCorpus(corpusPath)).map(exampleKey));
  const missing: ToolCallExample[] = [];
  const seen = new Set<string>();
  for (const example of derived) {
    const key = exampleKey(example);

    if (held.has(key) || seen.has(key)) continue;
    seen.add(key);
    missing.push(example);
  }
  if (missing.length > 0) await io.append(corpusPath, missing);
  return {
    derived: derived.length,
    alreadyHeld: derived.length - missing.length,
    added: missing.length,
    summary:
      missing.length === 0
        ? "The corpus already holds every tool call in the event log. Nothing was added."
        : "Recovered " + missing.length + " tool " + (missing.length === 1 ? "call" : "calls") +
          " the corpus was missing, from " + derived.length + " in the event log.",
  };
}

export interface EnrichReport {

  rows: number;

  filled: number;

  alreadyHad: number;

  unmatched: number;
  summary: string;
}

export async function enrichWithReasoning(
  corpusPath: string,
  reasons: ReadonlyMap<string, string>,
  io: {
    readCorpus: (path: string) => Promise<ToolCallExample[]>;
    writeCorpus: (path: string, examples: readonly ToolCallExample[]) => Promise<void>;
  },
): Promise<EnrichReport> {
  const held = await io.readCorpus(corpusPath);
  let filled = 0;
  let alreadyHad = 0;
  const matched = new Set<string>();

  const next = held.map((row) => {
    const key = exampleKey(row);
    if (typeof row.reasoning === "string" && row.reasoning !== "") {
      alreadyHad += 1;
      matched.add(key);
      return row;
    }
    const reasoning = reasons.get(key);
    if (reasoning === undefined || reasoning === "") return row;
    matched.add(key);
    filled += 1;
    return { ...row, reasoning };
  });

  if (filled > 0) await io.writeCorpus(corpusPath, next);

  const unmatched = [...reasons.keys()].filter((key) => !matched.has(key)).length;
  return {
    rows: held.length,
    filled,
    alreadyHad,
    unmatched,
    summary:
      filled === 0
        ? alreadyHad === 0
          ? `No reasoning could be matched to the ${held.length.toLocaleString("en")} calls already held.`
          : `All ${alreadyHad.toLocaleString("en")} calls that have a recorded reason already carry it.`
        : `${filled.toLocaleString("en")} of ${held.length.toLocaleString("en")} held calls now carry the ` +
          `reasoning that chose them.` +
          (unmatched > 0
            ? ` ${unmatched.toLocaleString("en")} reasons matched no held call — those calls were to tools this runtime does not have, or were never imported.`
            : ""),
  };
}

export interface RedactReport {

  read: number;

  changed: number;

  removed: number;
}

export async function redactCorpus(
  corpusPath: string,
  rules: readonly RedactionRule[],
  io: {
    readCorpus: (path: string) => Promise<ToolCallExample[]>;
    writeCorpus: (path: string, examples: readonly ToolCallExample[]) => Promise<void>;
  },
): Promise<RedactReport> {
  const held = await io.readCorpus(corpusPath);
  let changed = 0;
  let removed = 0;
  const out = held.map((example) => {
    const { value, hits } = redactDeep(example, rules);
    if (hits === 0) return example;
    changed += 1;
    removed += hits;
    return value as ToolCallExample;
  });

  if (removed > 0) await io.writeCorpus(corpusPath, out);
  return { read: held.length, changed, removed };
}
