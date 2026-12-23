import type { DispatchRecord, Usage } from "../types.js";
import type { AgentEvent } from "./events.js";
import type { AgentTier, ModelClass } from "./tiers.js";

export type NodeStatus =
  | "planned"
  | "running"
  | "done"

  | "unverified"
  | "failed"

  | "skipped";

export interface DecompositionNode {
  taskId: string;
  persona: string;
  tier: AgentTier;
  modelClass: ModelClass;
  needs: string[];
  wave: number;
  status: NodeStatus;

  model?: string;

  dispatch?: DispatchRecord;

  notTried?: ModelClass;
  steps?: number;

  ms?: number;
  maxSteps?: number;
  usage?: Usage;

  error?: string;
  blockedBy?: string[];
  artifacts?: Array<{ path: string; state: string }>;

  check?: { command: string; passed: boolean };

  context: { files: number; knowledge: number };

  task: string;

  output?: string;
}

export interface DecompositionView {
  nodes: DecompositionNode[];

  waves: DecompositionNode[][];
  totals: { nodes: number; done: number; failed: number; skipped: number; unverified: number; usage: Usage };
}

export function buildDecompositionView(events: AgentEvent[]): DecompositionView {
  const nodes = new Map<string, DecompositionNode>();

  for (const ev of events) {
    if (ev.type === "delegation_plan") {
      for (const n of ev.nodes) {
        nodes.set(n.taskId, {
          taskId: n.taskId,
          persona: n.persona,
          tier: n.tier,
          modelClass: n.modelClass,
          needs: n.needs,
          wave: n.wave,
          status: "planned",
          context: { files: n.contextFiles ?? 0, knowledge: n.contextKnowledge ?? 0 },
          task: n.task ?? "",
        });
      }
    } else if (ev.type === "delegation_start" && ev.taskId) {
      const node = nodes.get(ev.taskId);
      if (node) {
        node.status = "running";

        node.modelClass = ev.modelClass;
        node.model = ev.model;
        if (ev.dispatch) node.dispatch = ev.dispatch;
        node.maxSteps = ev.maxSteps;
      }
    } else if (ev.type === "delegation_end" && ev.taskId) {
      const node = nodes.get(ev.taskId);
      if (node) {

        if (node.status !== "unverified") node.status = ev.isError ? "failed" : "done";
        node.steps = ev.steps;
        node.usage = ev.usage;
        if (typeof ev.ms === "number") node.ms = ev.ms;
        if (ev.error) node.error = ev.error;
        if (ev.text) node.output = ev.text;

        if (ev.dispatch) node.dispatch = ev.dispatch;
      }
    } else if (ev.type === "router_precheck" && ev.escalatedTo) {

      const node = nodes.get(ev.taskId);
      if (node) node.notTried = ev.fromClass;
    } else if (ev.type === "delegation_verified") {
      const node = nodes.get(ev.taskId);
      if (node) {
        node.artifacts = ev.states;
        if (ev.check) node.check = ev.check;
        if (!ev.ok) node.status = "unverified";
      }
    } else if (ev.type === "delegation_skipped") {
      const node = nodes.get(ev.taskId);
      if (node) {
        node.status = "skipped";
        node.blockedBy = ev.blockedBy;
      }
    }
  }

  const all = [...nodes.values()];
  const waveCount = all.reduce((max, n) => Math.max(max, n.wave + 1), 0);
  const waves = Array.from({ length: waveCount }, (_, i) => all.filter((n) => n.wave === i));
  const usage: Usage = {};
  for (const n of all) {
    if (n.usage?.inputTokens != null) usage.inputTokens = (usage.inputTokens ?? 0) + n.usage.inputTokens;
    if (n.usage?.outputTokens != null) usage.outputTokens = (usage.outputTokens ?? 0) + n.usage.outputTokens;
  }
  return {
    nodes: all,
    waves,
    totals: {
      nodes: all.length,
      done: all.filter((n) => n.status === "done").length,
      failed: all.filter((n) => n.status === "failed").length,
      skipped: all.filter((n) => n.status === "skipped").length,
      unverified: all.filter((n) => n.status === "unverified").length,
      usage,
    },
  };
}

const GLYPH: Record<NodeStatus, string> = {
  planned: "·",
  running: "▶",
  done: "✓",
  unverified: "?",
  failed: "✗",
  skipped: "⊘",
};

function renderUsage(usage: Usage): string {
  const parts: string[] = [];
  if (usage.inputTokens != null) parts.push(`${usage.inputTokens} in`);
  if (usage.outputTokens != null) parts.push(`${usage.outputTokens} out`);
  return parts.join(" / ");
}

export function renderDecompositionText(view: DecompositionView): string {
  if (view.nodes.length === 0) return "(no decomposition)";
  const lines: string[] = [];
  for (const [i, wave] of view.waves.entries()) {
    lines.push(`wave ${i + 1}${wave.length > 1 ? ` (${wave.length} in parallel)` : ""}`);
    for (const n of wave) {
      const needs = n.needs.length > 0 ? ` ← ${n.needs.join(", ")}` : "";
      const cost = n.usage && renderUsage(n.usage) ? ` · ${renderUsage(n.usage)}` : "";
      const steps = n.steps != null ? ` · ${n.steps}/${n.maxSteps ?? "?"} steps` : "";

      const served = n.dispatch?.servedModel ? ` → ${n.dispatch.servedModel}` : "";
      const model = n.model ? `${n.modelClass}:${n.model}${served}` : n.modelClass;
      lines.push(`  ${GLYPH[n.status]} ${n.taskId} [${n.persona} · ${n.tier} · ${model}]${needs}${steps}${cost}`);
      if (n.status === "skipped" && n.blockedBy?.length) {
        lines.push(`      blocked by ${n.blockedBy.join(", ")}`);
      }
      for (const a of n.artifacts ?? []) lines.push(`      ${a.path}: ${a.state}`);
    }
  }
  const t = view.totals;
  const spend = renderUsage(t.usage);
  lines.push(
    `${t.nodes} pieces · ${t.done} done · ${t.unverified} unverified · ${t.failed} failed · ` +
      `${t.skipped} skipped${spend ? ` · ${spend}` : ""}`,
  );
  return lines.join("\n");
}

const MERMAID_CLASS: Record<NodeStatus, string> = {
  planned: "planned",
  running: "running",
  done: "done",
  unverified: "unverified",
  failed: "failed",
  skipped: "skipped",
};

function mermaidLabel(text: string): string {
  return text.replace(/["\[\]{}()]/g, "").replace(/\n/g, " ");
}

export function renderDecompositionMermaid(view: DecompositionView): string {
  const lines = ["flowchart TD"];
  for (const [i, wave] of view.waves.entries()) {
    lines.push(`  subgraph wave${i}["wave ${i + 1}"]`);
    for (const n of wave) {
      const label = `${mermaidLabel(n.taskId)}<br/>${mermaidLabel(n.persona)} · ${n.modelClass}`;
      lines.push(`    ${n.taskId}["${label}"]:::${MERMAID_CLASS[n.status]}`);
    }
    lines.push("  end");
  }
  for (const n of view.nodes) {
    for (const need of n.needs) lines.push(`  ${need} --> ${n.taskId}`);
  }
  lines.push(
    "  classDef done fill:#dcfce7,stroke:#16a34a,color:#14532d;",
    "  classDef running fill:#dbeafe,stroke:#2563eb,color:#1e3a8a;",
    "  classDef planned fill:#f1f5f9,stroke:#94a3b8,color:#334155;",
    "  classDef unverified fill:#fef9c3,stroke:#ca8a04,color:#713f12;",
    "  classDef failed fill:#fee2e2,stroke:#dc2626,color:#7f1d1d;",
    "  classDef skipped fill:#e5e7eb,stroke:#9ca3af,color:#4b5563;",
  );
  return lines.join("\n");
}
