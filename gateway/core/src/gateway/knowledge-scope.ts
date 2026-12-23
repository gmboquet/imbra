import { resolve } from "node:path";
import type { Passage } from "../agent/recall.js";
import { localKnowledgeItems } from "../connections/local-knowledge.js";
import type { ConnectionRecord } from "../connections/types.js";

export type KnowledgeScope = "all" | "none";

export function readKnowledgeScope(raw: unknown): KnowledgeScope {
  if (raw === undefined || raw === null || raw === "all") return "all";
  if (raw === "none") return "none";
  throw new Error('knowledge_scope must be "all" or "none".');
}

export interface ConnectedKnowledgeStore {
  id: string;
  label: string;
  path: string;
}

export function connectedKnowledgeStores(connections: readonly ConnectionRecord[], ownStore: string): ConnectedKnowledgeStore[] {
  const own = resolve(ownStore);
  return connections.flatMap((connection) => {
    const path = connection.options["path"];
    if (connection.category !== "knowledge" || connection.protocol !== "local-knowledge" || !connection.enabled) return [];
    if (typeof path !== "string" || resolve(path) === own) return [];
    return [{ id: connection.connection_id, label: connection.label, path }];
  });
}

export async function connectedStorePassages(
  stores: readonly ConnectedKnowledgeStore[],
  question: string,
  perStore = 6,
): Promise<Passage[]> {
  if (!stores.length || !question.trim()) return [];
  const found = await Promise.all(stores.map(async (store): Promise<Passage[]> => {
    try {
      const { items } = await localKnowledgeItems(store.path, { query: question, limit: perStore, budget: { deadlineMs: 3_000 } });
      return items.flatMap((item): Passage[] => {
        const text = item.text_surface;
        if (typeof text !== "string" || !text.trim()) return [];
        const payload = (item.payload ?? {}) as { path?: unknown; basis?: unknown; described_by?: unknown };
        const file = typeof payload.path === "string" ? payload.path : null;
        return [{
          id: `store:${store.id}:${item.id}`,
          text,
          source: file ? `${store.label} › ${file}` : store.label,
          basis: typeof payload.basis === "string" ? payload.basis : null,
          describedBy: typeof payload.described_by === "string" ? payload.described_by : null,
          modality: typeof item.modality === "string" ? item.modality : null,
          uncertainty: item.uncertainty,
          provenance: item.provenance,
          relations: item.relations,
        }];
      });
    } catch {
      return [];
    }
  }));
  return found.flat();
}
