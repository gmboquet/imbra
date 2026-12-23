import { knowledgeEvidence } from "../knowledge-evidence.js";
import {
  validateKnowledgeBundle,
  type KnowledgeBundle,
  type KnowledgeItem,
  type KnowledgeModality,
} from "../knowledge.js";
import { ACTION_SCHEMA_VERSION, type JsonValue, sha256 } from "./contracts.js";

export interface ProviderKnowledgeTarget {
  providerId: string;
  modelId: string;
  supportedModalities: KnowledgeModality[];
  supportedSchemaUris: string[];
  maximumItems: number;

  maximumCharacters?: number;
}

export interface KnowledgeViewReceipt {
  sourceBundleId: string;
  sourceRevision: number;
  sourceDigest: string;
  viewDigest: string;
  providerId: string;
  modelId: string;
  includedItemIds: string[];
  omittedItemIds: string[];
  losses: Array<{ itemId: string; reason: string }>;
  itemLossFraction: number;
  maximumItemLossFraction: number;
  schemaVersion: typeof ACTION_SCHEMA_VERSION;
}

export interface ProviderKnowledgeView {
  sourceBundleId: string;
  sourceRevision: number;
  nativeItems: KnowledgeItem[];
  gaps: KnowledgeBundle["gaps"];
  renderedSummary: string;
  receipt: KnowledgeViewReceipt;
}

export function renderKnowledgeView(bundle: KnowledgeBundle, target: ProviderKnowledgeTarget): ProviderKnowledgeView {
  if (!Number.isInteger(target.maximumItems) || target.maximumItems < 0) {
    throw new Error("Provider maximumItems must be a non-negative integer");
  }
  const originalDigest = sha256(bundle);
  const source = validateKnowledgeBundle(bundle);
  const sourceDigest = sha256(source);
  const required = new Set(source.handoff_policy?.required_item_ids ?? []);
  const requiredModalities = new Set(source.handoff_policy?.required_modalities ?? []);
  const included: KnowledgeItem[] = [];
  const losses: Array<{ itemId: string; reason: string }> = [];
  const sourceItems = source.items ?? [];
  const compatible = (item: KnowledgeItem) =>
    target.supportedModalities.includes(item.modality) && target.supportedSchemaUris.includes(item.schema_uri);
  const ordered: KnowledgeItem[] = [];
  const queued = new Set<string>();
  const queue = (item: KnowledgeItem | undefined) => {
    if (item && !queued.has(item.id)) {
      ordered.push(item);
      queued.add(item.id);
    }
  };
  for (const itemId of required) queue(sourceItems.find((item) => item.id === itemId));
  for (const modality of requiredModalities) {
    queue(sourceItems.find((item) => item.modality === modality && compatible(item)));
  }
  for (const item of sourceItems) queue(item);

  const textBudget = target.maximumCharacters;
  let spent = 0;
  for (const item of ordered) {
    const size = (item.text_surface ?? JSON.stringify(item.payload ?? "")).length + knowledgeEvidence(item).length;
    let reason: string | undefined;
    if (!target.supportedModalities.includes(item.modality)) reason = `unsupported modality ${item.modality}`;
    else if (!target.supportedSchemaUris.includes(item.schema_uri)) reason = `unsupported schema ${item.schema_uri}`;
    else if (included.length >= target.maximumItems) reason = "target item budget exceeded";
    else if (textBudget !== undefined && size > textBudget) {

      reason = `item is ${size} characters, over this model's whole ${textBudget}-character budget`;
    } else if (textBudget !== undefined && spent + size > textBudget) {
      reason = "target text budget exceeded";
    }
    if (reason) {
      losses.push({ itemId: item.id, reason });
    } else {
      included.push(structuredClone(item));
      spent += size;
    }
  }
  const lostRequired = losses.filter((loss) => required.has(loss.itemId));
  if (lostRequired.length > 0) throw new Error(`Provider view would omit required items: ${lostRequired.map((x) => x.itemId).join(", ")}`);
  const includedModalities = new Set(included.map((item) => item.modality));
  const lostModalities = [...requiredModalities].filter((modality) => !includedModalities.has(modality));
  if (lostModalities.length > 0) {
    throw new Error(`Provider view would omit required modalities: ${lostModalities.join(", ")}`);
  }
  const itemLossFraction = sourceItems.length === 0 ? 0 : losses.length / sourceItems.length;
  const maximumItemLossFraction = source.handoff_policy?.max_item_loss_fraction ?? 0;
  if (itemLossFraction > maximumItemLossFraction) {
    throw new Error(
      `Provider view item loss ${itemLossFraction.toFixed(6)} exceeds budget ${maximumItemLossFraction.toFixed(6)}`,
    );
  }
  const viewPayload = {
    sourceBundleId: source.id,
    sourceRevision: source.revision ?? 1,
    nativeItems: included,
    gaps: structuredClone(source.gaps ?? []),
    renderedSummary: `Task: ${source.task}\nItems: ${included.map((item) => `${item.id} (${item.modality})`).join(", ") || "none"}\nOpen gaps: ${(source.gaps ?? []).filter((gap) => gap.status !== "resolved").map((gap) => gap.id).join(", ") || "none"}`,
  };
  const receipt: KnowledgeViewReceipt = {
    sourceBundleId: source.id,
    sourceRevision: source.revision ?? 1,
    sourceDigest,
    viewDigest: sha256(viewPayload),
    providerId: target.providerId,
    modelId: target.modelId,
    includedItemIds: included.map((item) => item.id),
    omittedItemIds: losses.map((loss) => loss.itemId),
    losses,
    itemLossFraction,
    maximumItemLossFraction,
    schemaVersion: ACTION_SCHEMA_VERSION,
  };
  if (sha256(bundle) !== originalDigest) throw new Error("Canonical knowledge bundle was mutated while rendering");
  return { ...viewPayload, receipt };
}

export function knowledgeViewAsJson(view: ProviderKnowledgeView): JsonValue {
  return structuredClone(view) as unknown as JsonValue;
}
