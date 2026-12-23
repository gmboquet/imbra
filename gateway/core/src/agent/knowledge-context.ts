import { count } from "../plural.js";
import { readMixleItems } from "./mixle-substrate.js";
import { byDeltaNumber, knowledgeStoreAt, type LeftOut } from "./knowledge-cache.js";
import { knowledgeEvidence } from "../knowledge-evidence.js";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as yieldToRequests } from "node:timers/promises";
import { knowledgeViewAsJson, renderKnowledgeView, type KnowledgeViewReceipt } from "../actions/knowledge-render.js";
import {
  KNOWLEDGE_EXCHANGE_SCHEMA_VERSION,
  validateKnowledgeBundle,
  validateKnowledgeDeltaHistory,
  type KnowledgeBundle,
  type KnowledgeDelta,
  type KnowledgeItem,
  type KnowledgeModality,
} from "../knowledge.js";
import type { ModelClass } from "./tiers.js";

export interface ModelClassCapabilities {
  supportedModalities: KnowledgeModality[];

  supportedSchemaUris?: string[];

  maximumItems: number;

  maximumCharacters?: number;
}

const TEXTUAL: KnowledgeModality[] = ["text", "code", "structured"];
const ANALYTIC: KnowledgeModality[] = [...TEXTUAL, "table", "document", "timeseries", "graph", "tensor"];
const EVERYTHING: KnowledgeModality[] = [
  ...ANALYTIC,
  "image",
  "raster",
  "vector",
  "geospatial",
  "model",
  "simulator",
  "audio",
  "video",
  "mesh",
  "volume",
  "spectrum",
  "unknown",
];

export const DEFAULT_CLASS_CAPABILITIES: Record<ModelClass, ModelClassCapabilities> = {

  frontier: { supportedModalities: EVERYTHING, maximumItems: 64, maximumCharacters: 120_000 },
  mid: { supportedModalities: ANALYTIC, maximumItems: 32, maximumCharacters: 32_000 },
  small: { supportedModalities: TEXTUAL, maximumItems: 8, maximumCharacters: 8_000 },
};

export interface KnowledgeSource {
  getItem(id: string): Promise<KnowledgeItem | undefined>;

  listItems?(): Promise<KnowledgeItem[]>;

  listDeltas?(heldItems?: readonly KnowledgeItem[]): Promise<KnowledgeDelta[]>;

  leftOut?(reader: string): Promise<LeftOut[]>;
}

function validateItem(value: unknown, id: string): KnowledgeItem {
  const probe = validateKnowledgeBundle({
    id: `probe:${id}`,
    project_id: "probe",
    task: "probe",
    target_kind: "probe",
    items: [value],
    gaps: [],
    schema_version: KNOWLEDGE_EXCHANGE_SCHEMA_VERSION,
  });
  return (probe.items ?? [])[0] as KnowledgeItem;
}

const fileListers = new WeakMap<object, string>();

export function fileSourceRoot(source: KnowledgeSource): string | undefined {
  const items = source.listItems ? fileListers.get(source.listItems) : undefined;
  const deltas = source.listDeltas ? fileListers.get(source.listDeltas) : undefined;
  return items !== undefined && items === deltas ? items : undefined;
}

export function createFileKnowledgeSource(root: string): KnowledgeSource {
  const store = knowledgeStoreAt(root);
  async function getItem(id: string): Promise<KnowledgeItem | undefined> {
    if (id.startsWith("mixle:")) return (await readMixleItems(root)).find(item => item.id === id);

    if (id.includes("/") || id.includes("\\") || id.includes("..")) {
      throw new Error(`invalid knowledge item id "${id}"`);
    }
    let raw: string;
    try {
      raw = await readFile(join(root, "items", `${id}.json`), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw e;
    }
    return validateItem(JSON.parse(raw), id);
  }

  async function listItems(): Promise<KnowledgeItem[]> {
    return [...(await store.snapshot()).items];
  }

  async function leftOut(reader: string): Promise<LeftOut[]> {
    return store.unsaid(await store.snapshot(), reader);
  }

  async function listDeltas(this: KnowledgeSource | undefined, heldItems?: readonly KnowledgeItem[]): Promise<KnowledgeDelta[]> {
    const lister = this?.listItems ?? listItems;
    if (heldItems === undefined && lister !== listItems) return deltasAgainst(await lister.call(this));
    const now = await store.snapshot();
    const own = heldItems === undefined ||
      (heldItems.length === now.items.length && heldItems.every((item, index) => item === now.items[index]));
    if (!own) return deltasAgainst(heldItems!);

    if (now.deltas === null) throw now.historyError ?? new Error("the knowledge store's history could not be read");
    return [...now.deltas];
  }

  async function deltasAgainst(items: readonly KnowledgeItem[]): Promise<KnowledgeDelta[]> {
    const names = await deltaFiles(join(root, "deltas"));
    if (names.length === 0) return [];
    const raws = await Promise.all(
      names.map(async (name) => JSON.parse(await readFile(join(root, "deltas", name), "utf8")) as unknown),
    );
    return validateKnowledgeDeltaHistory(items, raws, yieldToRequests);
  }

  fileListers.set(listItems, store.root);
  fileListers.set(listDeltas, store.root);
  return { getItem, listItems, listDeltas, leftOut };
}

async function deltaFiles(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((n) => n.endsWith(".json")).sort(byDeltaNumber);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

export interface PackedKnowledge {

  text: string;

  receipt: KnowledgeViewReceipt;
}

function renderItem(item: KnowledgeItem): string {
  const head = `--- ${item.id} (${item.kind}/${item.modality}) ---${knowledgeEvidence(item)}`;
  if (item.text_surface) return `${head}\n${item.text_surface}`;
  if (item.artifact_ref) return `${head}\nartifact: ${item.artifact_ref}`;
  if (item.payload !== undefined) return `${head}\n${JSON.stringify(item.payload, null, 2)}`;
  return `${head}\n(no readable surface; content hash ${item.content_hash})`;
}

export class KnowledgePackError extends Error {
  constructor(
    message: string,
    readonly code: "unknown_item" | "lossy_handoff" | "invalid_bundle",
  ) {
    super(message);
    this.name = "KnowledgePackError";
  }
}

export async function packKnowledgeForClass(args: {
  source: KnowledgeSource;
  itemIds: string[];
  task: string;
  modelClass: ModelClass;
  projectId?: string;
  bundleId?: string;
  capabilities?: Partial<Record<ModelClass, ModelClassCapabilities>>;
  maxItemLossFraction?: number;
  modelId?: string;
}): Promise<PackedKnowledge> {
  const items: KnowledgeItem[] = [];
  const missing: string[] = [];
  for (const id of args.itemIds) {
    const item = await args.source.getItem(id);
    if (item) items.push(item);
    else missing.push(id);
  }
  if (missing.length > 0) {
    throw new KnowledgePackError(
      `the knowledge store is missing ${count(missing.length, "item")}: ${missing.join(", ")}`,
      "unknown_item",
    );
  }

  const caps = args.capabilities?.[args.modelClass] ?? DEFAULT_CLASS_CAPABILITIES[args.modelClass];
  const maxLoss = args.maxItemLossFraction ?? 0;
  const bundle: KnowledgeBundle = {
    id: args.bundleId ?? `delegation:${args.modelClass}`,
    project_id: args.projectId ?? "imbra-gateway",
    task: args.task,
    target_kind: "agent",
    items,
    gaps: [],
    handoff_policy: { max_item_loss_fraction: maxLoss },
    schema_version: KNOWLEDGE_EXCHANGE_SCHEMA_VERSION,
  };

  try {
    validateKnowledgeBundle(bundle);
  } catch (e) {
    throw new KnowledgePackError((e as Error).message, "invalid_bundle");
  }

  let view;
  try {
    view = renderKnowledgeView(bundle, {
      providerId: "imbra-gateway",
      modelId: args.modelId ?? args.modelClass,
      supportedModalities: caps.supportedModalities,
      supportedSchemaUris: caps.supportedSchemaUris ?? [...new Set(items.map((i) => i.schema_uri))],
      maximumItems: caps.maximumItems,
      ...(caps.maximumCharacters !== undefined ? { maximumCharacters: caps.maximumCharacters } : {}),
    });
  } catch (e) {

    throw new KnowledgePackError((e as Error).message, "lossy_handoff");
  }

  const omitted =
    view.receipt.losses.length > 0
      ? `\n\nNot included (your model cannot take them): ${view.receipt.losses
          .map((l) => `${l.itemId} — ${l.reason}`)
          .join("; ")}`
      : "";
  const text = `Knowledge handed to you:\n${view.renderedSummary}\n\n${view.nativeItems
    .map(renderItem)
    .join("\n\n")}${omitted}`;
  return { text, receipt: view.receipt };
}

export { knowledgeViewAsJson };
