import { count } from "../plural.js";
import type { KnowledgeDelta, KnowledgeItem } from "../knowledge.js";
import type { ModelClass } from "./tiers.js";

export type Origin =

  | { kind: "produced"; producedBy: string; modelClass?: ModelClass; modelVersion?: string }

  | { kind: "imported"; sources: string[] }

  | { kind: "unknown" };

export interface LineageNode {
  id: string;
  kind: KnowledgeItem["kind"];
  modality: KnowledgeItem["modality"];
  revision: number;
  origin: Origin;

  supersedes: string[];

  supersededBy: string[];

  relations: Array<{ predicate: string; targetId: string }>;

  sources: string[];

  current: boolean;
}

export interface LineageView {
  nodes: LineageNode[];

  dangling: string[];
  totals: {
    items: number;
    current: number;
    superseded: number;

    byProducer: Record<string, number>;
  };
}

function classOf(producedBy: string): ModelClass | undefined {
  const found = ["frontier", "mid", "small"].find((c) => producedBy.split(/[:/ ]/).includes(c));
  return found as ModelClass | undefined;
}

export function buildLineageView(items: KnowledgeItem[], deltas: KnowledgeDelta[] = []): LineageView {
  const producerOf = new Map<string, KnowledgeDelta>();
  for (const delta of deltas) {
    for (const added of delta.add_items ?? []) producerOf.set(added.id, delta);
  }

  const supersededBy = new Map<string, string[]>();
  for (const item of items) {
    for (const old of item.supersedes ?? []) {
      supersededBy.set(old, [...(supersededBy.get(old) ?? []), item.id]);
    }
  }

  for (const delta of deltas) {
    const addedHere = new Set((delta.add_items ?? []).map((i) => i.id));
    for (const old of delta.supersede_item_ids ?? []) {
      const alreadyNamed = (supersededBy.get(old) ?? []).some((id) => addedHere.has(id));
      if (alreadyNamed) continue;
      const by = delta.produced_by;
      if (!(supersededBy.get(old) ?? []).includes(by)) {
        supersededBy.set(old, [...(supersededBy.get(old) ?? []), by]);
      }
    }
  }

  const known = new Set(items.map((i) => i.id));
  const dangling = new Set<string>();
  const nodes: LineageNode[] = items.map((item) => {
    const delta = producerOf.get(item.id);
    const sources = (item.provenance ?? []).map((p) => p.uri);
    const origin: Origin = delta
      ? {
          kind: "produced",
          producedBy: delta.produced_by,
          ...(classOf(delta.produced_by) ? { modelClass: classOf(delta.produced_by) as ModelClass } : {}),
          ...(delta.model_version ? { modelVersion: delta.model_version } : {}),
        }
      : sources.length > 0
        ? { kind: "imported", sources }
        : { kind: "unknown" };

    const supersedes = item.supersedes ?? [];
    const relations = (item.relations ?? []).map((r) => ({ predicate: r.predicate, targetId: r.target_id }));
    for (const id of [...supersedes, ...relations.map((r) => r.targetId)]) {
      if (!known.has(id)) dangling.add(id);
    }
    const replacedBy = supersededBy.get(item.id) ?? [];
    return {
      id: item.id,
      kind: item.kind,
      modality: item.modality,
      revision: item.revision ?? 1,
      origin,
      supersedes,
      supersededBy: replacedBy,
      relations,
      sources,
      current: replacedBy.length === 0,
    };
  });

  const byProducer: Record<string, number> = {};
  for (const node of nodes) {
    if (!node.current) continue;
    const key =
      node.origin.kind === "produced"
        ? node.origin.producedBy
        : node.origin.kind === "imported"
          ? "(imported)"
          : "(unknown)";
    byProducer[key] = (byProducer[key] ?? 0) + 1;
  }

  return {
    nodes,
    dangling: [...dangling].sort(),
    totals: {
      items: nodes.length,
      current: nodes.filter((n) => n.current).length,
      superseded: nodes.filter((n) => !n.current).length,
      byProducer,
    },
  };
}

function originLabel(origin: Origin): string {
  if (origin.kind === "produced") {

    const alreadyNamed =
      origin.modelClass != null && origin.producedBy.split(/[:/ ]/).includes(origin.modelClass);
    const cls = origin.modelClass && !alreadyNamed ? `/${origin.modelClass}` : "";
    const ver = origin.modelVersion ? ` @${origin.modelVersion}` : "";
    return `${origin.producedBy}${cls}${ver}`;
  }
  if (origin.kind === "imported") return `imported from ${origin.sources.join(", ")}`;
  return "origin unrecorded";
}

export function renderLineageText(view: LineageView): string {
  if (view.nodes.length === 0) return "(no knowledge items)";
  const lines: string[] = [];
  const order = [...view.nodes].sort((a, b) => Number(b.current) - Number(a.current) || a.id.localeCompare(b.id));
  for (const n of order) {
    const mark = n.current ? "●" : "○";
    lines.push(`${mark} ${n.id} (${n.kind}/${n.modality}, rev ${n.revision}) — ${originLabel(n.origin)}`);
    if (n.supersedes.length > 0) lines.push(`    replaces ${n.supersedes.join(", ")}`);
    if (n.supersededBy.length > 0) lines.push(`    replaced by ${n.supersededBy.join(", ")}`);
    for (const r of n.relations) lines.push(`    ${r.predicate} → ${r.targetId}`);
  }
  const t = view.totals;
  const producers = Object.entries(t.byProducer)
    .sort((a, b) => b[1] - a[1])
    .map(([who, count]) => `${who}: ${count}`)
    .join(", ");
  lines.push(`${count(t.items, "item")} · ${t.current} current · ${t.superseded} superseded`);
  if (producers) lines.push(`current items by producer — ${producers}`);
  if (view.dangling.length > 0) lines.push(`referenced but absent: ${view.dangling.join(", ")}`);
  return lines.join("\n");
}

function mermaidLabel(text: string): string {
  return text.replace(/["\[\]{}()]/g, "").replace(/\n/g, " ");
}

function nodeId(id: string): string {
  return `n_${id.replace(/[^A-Za-z0-9_]/g, "_")}`;
}

export function renderLineageMermaid(view: LineageView): string {
  const lines = ["flowchart LR"];
  for (const n of view.nodes) {
    const cls =
      n.origin.kind === "produced"
        ? (n.origin.modelClass ?? "produced")
        : n.origin.kind === "imported"
          ? "imported"
          : "unknown";
    const label = `${mermaidLabel(n.id)}<br/>${mermaidLabel(originLabel(n.origin))}`;
    lines.push(`  ${nodeId(n.id)}["${label}"]:::${n.current ? cls : "superseded"}`);
  }
  const known = new Set(view.nodes.map((n) => n.id));
  for (const n of view.nodes) {
    for (const old of n.supersedes) {
      if (known.has(old)) lines.push(`  ${nodeId(old)} -->|superseded by| ${nodeId(n.id)}`);
    }
    for (const r of n.relations) {
      if (known.has(r.targetId)) {
        lines.push(`  ${nodeId(n.id)} -.->|${mermaidLabel(r.predicate)}| ${nodeId(r.targetId)}`);
      }
    }
  }
  lines.push(
    "  classDef frontier fill:#dbeafe,stroke:#2563eb,color:#1e3a8a;",
    "  classDef mid fill:#e0e7ff,stroke:#6366f1,color:#312e81;",
    "  classDef small fill:#fef9c3,stroke:#ca8a04,color:#713f12;",
    "  classDef produced fill:#dcfce7,stroke:#16a34a,color:#14532d;",
    "  classDef imported fill:#f1f5f9,stroke:#94a3b8,color:#334155;",
    "  classDef unknown fill:#fee2e2,stroke:#dc2626,color:#7f1d1d;",
    "  classDef superseded fill:#f3f4f6,stroke:#d1d5db,color:#9ca3af;",
  );
  return lines.join("\n");
}
