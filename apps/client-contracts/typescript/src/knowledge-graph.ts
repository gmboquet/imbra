import { canonicalJsonValue } from "./canonical.js";
import { ContractDecodeError } from "./decode.js";
import type { ArtifactRef, Extensions } from "./models.js";
import { validate } from "./schema-validation.js";
import { KNOWLEDGE_GRAPH_SCHEMA } from "./knowledge-graph-schema.js";

export interface WorkspaceGraphNode {
  id: string; kind: "artifact" | "part" | "gap" | "knowledge" | "meeting" | "segment" | "person" | "activity";
  label: string; modality: string; availability: "recorded" | "missing" | "unknown";
  reading: "indexed" | "native_only" | "partial" | "failed" | "unread" | "unknown";
  detail: string; artifact: ArtifactRef | null;
  locator: { work: string | null; upload: string | null; path: string | null; ordinal: number | null; location: Record<string, unknown> };
  provenance: { schema_id: string | null; schema_version: string | null; producer: string | null; model: string | null; transform: string | null; fidelity: string | null };
}
export interface WorkspaceGraphEdge {
  id: string; source: string; target: string;
  kind: "contains" | "derived_from" | "has_gap" | "references" | "spoken_by" | "participated_in" | "evidenced_by" | "assigned_to";
  predicate: string | null; basis: string; target_status: "in_scope" | "unavailable";
}
export interface WorkspaceGraphPage {
  schema_version: "1.0.0";
  scope: { kind: "workspace"; account: string; sources: string[]; excluded: string[] };
  revision: string; nodes: WorkspaceGraphNode[]; edges: WorkspaceGraphEdge[];
  counts: { nodes: number; edges: number; files: number; parts: number; unread: number; issues: number };
  next_cursor: string | null; complete: boolean; extensions: Extensions;
}
export function decodeKnowledgeGraph(value: unknown): WorkspaceGraphPage {
  const normalized = canonicalJsonValue(value, "workspace knowledge graph");
  const errors = validate(normalized, { schemaFile: "knowledge-graph.schema.json", pointer: "#/$defs/graph_page", store: {
    load(filename) {
      if (filename !== "knowledge-graph.schema.json") throw new ContractDecodeError("Unsupported graph schema reference");
      return KNOWLEDGE_GRAPH_SCHEMA;
    },
  } });
  if (errors.length) throw new ContractDecodeError(errors.slice(0, 10).join("; "));
  return normalized as unknown as WorkspaceGraphPage;
}
