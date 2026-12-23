import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { DispatchRecord, Usage } from "../types.js";
import type { AgentEvent } from "./events.js";
import { buildDecompositionView, type NodeStatus } from "./decomposition-view.js";
import type { AgentTier, ModelClass } from "./tiers.js";

export interface DelegationTrace {

  task: string;

  output?: string;
  persona: string;
  tier: AgentTier;
  modelClass: ModelClass;
  model?: string;

  dispatch?: DispatchRecord;

  notTried?: ModelClass;
  steps?: number;
  maxSteps?: number;
  usage?: Usage;

  ms?: number;

  outcome: "verified" | "unverified" | "completed" | "failed" | "skipped";
  artifacts?: Array<{ path: string; state: string }>;

  check?: { command: string; passed: boolean };

  context?: { needs: number; files: number; knowledge: number };
  recordedAt: string;
}

export interface TraceSink {
  record(trace: DelegationTrace): Promise<void>;
}

export function createFileTraceSink(path: string): TraceSink {
  return {
    async record(trace: DelegationTrace): Promise<void> {
      await mkdir(dirname(path), { recursive: true });
      await appendFile(path, `${JSON.stringify(trace)}\n`, "utf8");
    },
  };
}

export async function readTraces(path: string): Promise<DelegationTrace[]> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  const out: DelegationTrace[] = [];
  for (const line of raw.split("\n")) {
    const text = line.trim();
    if (!text) continue;
    try {
      out.push(JSON.parse(text) as DelegationTrace);
    } catch {

    }
  }
  return out;
}

const OUTCOME_OF: Partial<Record<NodeStatus, DelegationTrace["outcome"]>> = {
  done: "completed",
  unverified: "unverified",
  failed: "failed",
  skipped: "skipped",
};

export function tracesFromEvents(
  events: AgentEvent[],
  now: () => Date = () => new Date(),
): DelegationTrace[] {
  const view = buildDecompositionView(events);
  const recordedAt = now().toISOString();

  return view.nodes.map((node) => {

    const declared = (node.artifacts?.length ?? 0) > 0 || node.check !== undefined;
    const outcome: DelegationTrace["outcome"] =
      node.status === "done" && declared ? "verified" : (OUTCOME_OF[node.status] ?? "completed");
    return {
      task: node.task,
      ...(node.output ? { output: node.output } : {}),
      persona: node.persona,
      tier: node.tier,
      modelClass: node.modelClass,
      ...(node.model ? { model: node.model } : {}),
      ...(node.dispatch ? { dispatch: node.dispatch } : {}),
      ...(node.notTried ? { notTried: node.notTried } : {}),
      ...(node.steps != null ? { steps: node.steps } : {}),
      ...(node.maxSteps != null ? { maxSteps: node.maxSteps } : {}),
      ...(node.usage ? { usage: node.usage } : {}),
      ...(node.ms != null ? { ms: node.ms } : {}),
      outcome,
      ...(node.artifacts ? { artifacts: node.artifacts } : {}),

      ...(node.check ? { check: node.check } : {}),
      context: { needs: node.needs.length, files: node.context.files, knowledge: node.context.knowledge },
      recordedAt,
    };
  });
}

export interface ClassReliability {
  modelClass: ModelClass;

  checked: number;
  verified: number;
  unverified: number;
  failed: number;

  verifiedRate: number | null;

  skipped: number;
}

export interface TraceSummary {
  total: number;
  byClass: ClassReliability[];
  byPersona: Array<{ persona: string; checked: number; verified: number; verifiedRate: number | null }>;

  unlabelled: number;
}

export function summarizeTraces(traces: DelegationTrace[]): TraceSummary {
  const classes: ModelClass[] = ["frontier", "mid", "small"];
  const labelled = (t: DelegationTrace) => t.outcome === "verified" || t.outcome === "unverified";

  const byClass = classes.map((modelClass) => {
    const mine = traces.filter((t) => t.modelClass === modelClass);
    const checked = mine.filter(labelled).length;
    const verified = mine.filter((t) => t.outcome === "verified").length;
    return {
      modelClass,
      checked,
      verified,
      unverified: mine.filter((t) => t.outcome === "unverified").length,
      failed: mine.filter((t) => t.outcome === "failed").length,
      verifiedRate: checked === 0 ? null : verified / checked,
      skipped: traces.filter((t) => t.notTried === modelClass).length,
    };
  });

  const personas = [...new Set(traces.map((t) => t.persona))].sort();
  const byPersona = personas.map((persona) => {
    const mine = traces.filter((t) => t.persona === persona);
    const checked = mine.filter(labelled).length;
    const verified = mine.filter((t) => t.outcome === "verified").length;
    return { persona, checked, verified, verifiedRate: checked === 0 ? null : verified / checked };
  });

  return {
    total: traces.length,
    byClass,
    byPersona,
    unlabelled: traces.filter((t) => !labelled(t)).length,
  };
}

export function renderTraceSummary(summary: TraceSummary): string {
  if (summary.total === 0) return "(no delegation traces recorded)";
  const pct = (r: number | null, n: number) => (r === null ? "not measured" : `${(r * 100).toFixed(0)}% of ${n}`);
  const lines = [`${summary.total} trace(s) · ${summary.unlabelled} carry no artifact check`];
  lines.push("verified rate by cost class:");
  for (const c of summary.byClass) {
    lines.push(
      `  ${c.modelClass.padEnd(8)} ${pct(c.verifiedRate, c.checked)}` +
        (c.failed > 0 ? ` · ${c.failed} failed outright` : "") +

        (c.skipped > 0 ? ` · escalated away from ${c.skipped} more without being tried` : ""),
    );
  }
  const measured = summary.byPersona.filter((p) => p.checked > 0);
  if (measured.length > 0) {
    lines.push("by persona:");
    for (const p of measured) lines.push(`  ${p.persona.padEnd(14)} ${pct(p.verifiedRate, p.checked)}`);
  }
  return lines.join("\n");
}

export function observedLatency(
  traces: readonly DelegationTrace[],
): Map<string, { medianMs: number; runs: number }> {
  const byModel = new Map<string, number[]>();
  for (const trace of traces) {
    if (trace.outcome === "skipped") continue;
    if (typeof trace.ms !== "number" || !Number.isFinite(trace.ms) || trace.ms < 0) continue;
    const model = trace.model ?? trace.dispatch?.model;
    if (!model) continue;
    if (trace.outcome === "failed") continue;
    byModel.set(model, [...(byModel.get(model) ?? []), trace.ms]);
  }
  const out = new Map<string, { medianMs: number; runs: number }>();
  for (const [model, times] of byModel) {
    const sorted = [...times].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);

    const medianMs = sorted.length % 2 === 1 ? sorted[mid]! : sorted[mid - 1]!;
    out.set(model, { medianMs, runs: sorted.length });
  }
  return out;
}

export interface RunTiming {
  model: string;
  ms: number;
  at: string;

  ok: boolean;
}

export async function appendTiming(path: string, timing: RunTiming): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, `${JSON.stringify(timing)}\n`, "utf8");
}

export async function readTimings(path: string): Promise<RunTiming[]> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const rows: RunTiming[] = [];
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const row = JSON.parse(line) as Partial<RunTiming>;
      if (typeof row.model !== "string" || row.model === "") continue;
      if (typeof row.ms !== "number" || !Number.isFinite(row.ms) || row.ms < 0) continue;
      rows.push({ model: row.model, ms: row.ms, at: typeof row.at === "string" ? row.at : "", ok: row.ok !== false });
    } catch {

    }
  }
  return rows;
}

export function latencyAcross(
  traces: readonly DelegationTrace[],
  timings: readonly RunTiming[],
): Map<string, { medianMs: number; runs: number }> {
  return observedLatency([
    ...traces,
    ...timings.map(
      (t): DelegationTrace => ({
        task: "",
        persona: "(direct)",
        tier: "worker" as DelegationTrace["tier"],
        modelClass: "small" as DelegationTrace["modelClass"],
        model: t.model,
        ms: t.ms,
        outcome: t.ok ? "completed" : "failed",
        recordedAt: t.at,
      }),
    ),
  ]);
}
