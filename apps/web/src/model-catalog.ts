/** Read-only projection owned by the runtime; actions carry exact server selections. */
export type CatalogOrigin = "managed_connection" | "configured_provider" | "local_runtime" | "model_roster" | "registered_artifact";
export type ModelSelection = { model: string } | { model_connection_id: string; model_connection_revision: number };
export interface CatalogAction { operation: "chat" | "image_generation" | "embedding"; selection: Record<string, string | number>; }
export interface CatalogModel {
  catalog_id: string; label: string; model: string | null; origin: CatalogOrigin;
  source: { kind: CatalogOrigin; id: string; revision: string | number | null; path: string | null };
  protocol: string | null; local: boolean | null; roles: string[];
  capabilities: { input_modalities: string[]; output_modalities: string[]; tools: boolean | null; embeddings: boolean | null; context_window: number | null; basis: "declared" | "runtime_reported" | "role" | "unknown" };
  readiness: { state: "available" | "unavailable" | "unknown"; basis: string; summary: string };
  available_actions: CatalogAction[]; editable_connection: { connection_id: string; revision: number } | null; related_catalog_ids: string[];
}
export interface ModelCatalog { schema_version: "1.0.0"; models: CatalogModel[]; sources: { kind: CatalogOrigin; state: "ok" | "missing" | "unavailable" | "not_yet_observed" | "partial"; count: number; summary: string }[]; }
const record = (v: unknown): Record<string, unknown> => { if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("Invalid model directory."); return v as Record<string, unknown>; };
const text = (v: unknown): string => { if (typeof v !== "string") throw new Error("Invalid model directory text."); return v; };
const texts = (v: unknown): string[] => { if (!Array.isArray(v)) throw new Error("Invalid model directory list."); return v.map(text); };
const positive = (v: unknown): number => { if (!Number.isSafeInteger(v) || Number(v) < 1) throw new Error("Invalid model revision."); return Number(v); };
const choice = <T extends string>(v: unknown, choices: readonly T[]): T => { if (!choices.includes(v as T)) throw new Error("Unsupported model directory value."); return v as T; };
const origins: CatalogOrigin[] = ["managed_connection", "configured_provider", "local_runtime", "model_roster", "registered_artifact"];
const nullableText = (v: unknown) => v === null ? null : text(v);
const nullableBool = (v: unknown): boolean | null => { if (v !== null && typeof v !== "boolean") throw new Error("Invalid model availability."); return v as boolean | null; };
export function readModelSelection(value: unknown): ModelSelection {
  const row = record(value), keys = Object.keys(row);
  if (keys.length === 1 && typeof row["model"] === "string" && row["model"].trim()) return { model: row["model"] };
  if (keys.length === 2 && typeof row["model_connection_id"] === "string" && row["model_connection_id"].trim() && keys.includes("model_connection_revision")) return { model_connection_id: row["model_connection_id"], model_connection_revision: positive(row["model_connection_revision"]) };
  throw new Error("Choose a current text model. Invalid model selection.");
}
export function selectionKey(value: ModelSelection): string { return "model" in value ? value.model : `connection/${value.model_connection_id}/${value.model_connection_revision}`; }
export function readModelCatalog(value: unknown): ModelCatalog {
  const row = record(value);
  if (row["schema_version"] !== "1.0.0" || !Array.isArray(row["models"]) || !Array.isArray(row["sources"])) throw new Error("The unified model directory needs an updated runtime.");
  const models = row["models"].map(raw => {
    const m = record(raw), s = record(m["source"]), c = record(m["capabilities"]), r = record(m["readiness"]);
    if (!Array.isArray(m["available_actions"])) throw new Error("Invalid model actions.");
    const available_actions = m["available_actions"].map(raw => {
      const a = record(raw), operation = choice(a["operation"], ["chat", "image_generation", "embedding"] as const);
      let selection: Record<string, string | number>;
      if (operation === "embedding") { const v = record(a["selection"]); if (Object.keys(v).length !== 2 || !text(v["embedding_connection_id"])) throw new Error("Invalid embedding selection."); selection = { embedding_connection_id: text(v["embedding_connection_id"]), embedding_connection_revision: positive(v["embedding_connection_revision"]) }; }
      else if (operation === "image_generation") { const v = record(a["selection"]); if (Object.keys(v).length !== 2 || v["model_operation"] !== "image_generation" || !text(v["model"]).trim()) throw new Error("Invalid image generation selection."); selection = { model: text(v["model"]), model_operation: "image_generation" }; }
      else selection = { ...readModelSelection(a["selection"]) };
      return { operation, selection };
    });
    const editable = m["editable_connection"] === null ? null : record(m["editable_connection"]);
    const revision = s["revision"]; if (revision !== null && typeof revision !== "string" && !Number.isSafeInteger(revision)) throw new Error("Invalid catalog revision.");
    return { catalog_id: text(m["catalog_id"]), label: text(m["label"]), model: nullableText(m["model"]), origin: choice(m["origin"], origins),
      source: { kind: choice(s["kind"], origins), id: text(s["id"]), revision: revision as string | number | null, path: nullableText(s["path"]) },
      protocol: nullableText(m["protocol"]), local: nullableBool(m["local"]), roles: texts(m["roles"]),
      capabilities: { input_modalities: texts(c["input_modalities"]), output_modalities: texts(c["output_modalities"]), tools: nullableBool(c["tools"]), embeddings: nullableBool(c["embeddings"]), context_window: c["context_window"] === null ? null : positive(c["context_window"]), basis: choice(c["basis"], ["declared", "runtime_reported", "role", "unknown"] as const) },
      readiness: { state: choice(r["state"], ["available", "unavailable", "unknown"] as const), basis: text(r["basis"]), summary: text(r["summary"]) },
      available_actions, editable_connection: editable ? { connection_id: text(editable["connection_id"]), revision: positive(editable["revision"]) } : null, related_catalog_ids: texts(m["related_catalog_ids"]) };
  });
  if (new Set(models.map(m => m.catalog_id)).size !== models.length) throw new Error("Duplicate model identities in directory.");
  const sources = row["sources"].map(raw => { const s = record(raw); if (!Number.isSafeInteger(s["count"]) || Number(s["count"]) < 0) throw new Error("Invalid model count."); return { kind: choice(s["kind"], origins), state: choice(s["state"], ["ok", "missing", "unavailable", "not_yet_observed", "partial"] as const), count: Number(s["count"]), summary: text(s["summary"]) }; });
  return { schema_version: "1.0.0", models, sources };
}
export function catalogPurpose(m: CatalogModel): "chat" | "images" | "embeddings" | "research" | "other" {
  if (m.roles.some(role => /map|digitiz|seismic|scientific/.test(role))) return "research";
  if (m.available_actions.some(a => a.operation === "image_generation") || m.roles.includes("image_generation")) return "images";
  if (m.available_actions.some(a => a.operation === "chat")) return "chat";
  if (m.available_actions.some(a => a.operation === "embedding") || m.roles.some(role => role.includes("embedding"))) return "embeddings";
  // A text model offered nowhere (listed by a provider, did not answer its check) is still a chat model.
  if (m.roles.includes("text")) return "chat";
  return "other";
}

export function actionSelection(action: CatalogAction): ModelSelection { return readModelSelection(action.operation === "image_generation" ? { model: action.selection["model"] } : action.selection); }

/**
 * One model as a person sees it: every record that runs the same thing, as one row.
 *
 * The directory is assembled from sources, and a source reports what it saw: the configuration names
 * base3.6:27b, the local runtime lists it, an installed role serves it. Drawn record by record, Resources
 * showed base3.6:27b twice — "Status unknown" from the configuration beside "Available" from the runtime —
 * and three other models twice, which reads as two models that disagree. Records whose actions select the
 * same target, or that the runtime relates to each other, are one model; its row shows the best-known
 * readiness and names every source that reported it.
 */
export interface CatalogRow { model: CatalogModel; members: CatalogModel[] }

const READINESS_RANK = { available: 0, unknown: 1, unavailable: 2 } as const;
const ORIGIN_RANK: Record<CatalogOrigin, number> = { managed_connection: 0, local_runtime: 1, model_roster: 2, configured_provider: 3, registered_artifact: 4 };
const actionKey = (action: CatalogAction): string =>
  `${action.operation}:${JSON.stringify(Object.keys(action.selection).sort().map((key) => [key, action.selection[key]]))}`;

export function catalogRows(models: readonly CatalogModel[]): CatalogRow[] {
  const parent = models.map((_, i) => i);
  const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]!]!; i = parent[i]!; } return i; };
  const join = (a: number, b: number): void => { const ra = find(a), rb = find(b); if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb); };
  const byKey = new Map<string, number>();
  const byId = new Map(models.map((m, i) => [m.catalog_id, i]));
  models.forEach((model, i) => {
    for (const action of model.available_actions) {
      const key = actionKey(action);
      const seen = byKey.get(key);
      if (seen === undefined) byKey.set(key, i); else join(seen, i);
    }
    // Merge related entries only when their model IDs match. A specialist may also link to its component models.
    for (const related of model.related_catalog_ids ?? []) {
      const j = byId.get(related);
      if (j !== undefined && model.model !== null && models[j]!.model === model.model) join(i, j);
    }
  });
  const groups = new Map<number, CatalogModel[]>();
  models.forEach((model, i) => { const root = find(i); groups.set(root, [...(groups.get(root) ?? []), model]); });
  return [...groups.values()].map((members) => {
    // Read defensively: a model built by hand, as a test or an older daemon builds it, may carry neither.
    const readiness = (m: CatalogModel): number => READINESS_RANK[m.readiness?.state] ?? READINESS_RANK.unknown;
    const origin = (m: CatalogModel): number => ORIGIN_RANK[m.origin] ?? Object.keys(ORIGIN_RANK).length;
    const best = [...members].sort((a, b) => readiness(a) - readiness(b) || origin(a) - origin(b))[0]!;
    // One way to do each thing. A model reached two ways, a connection saved for the runtime that also
    // lists it, carried both, and the row drew "Use in chat" twice. The saved connection's way wins,
    // since somebody set it up, and then the order the sources rank in.
    const actions = new Map<string, CatalogAction>();
    for (const member of [...members].sort((a, b) => origin(a) - origin(b)))
      for (const action of member.available_actions) if (!actions.has(action.operation)) actions.set(action.operation, action);
    const editable = members.find((member) => member.editable_connection)?.editable_connection ?? null;
    return { model: { ...best, available_actions: [...actions.values()], editable_connection: editable }, members };
  });
}
