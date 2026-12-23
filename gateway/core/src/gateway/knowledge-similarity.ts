import { stat } from "node:fs/promises";

import { embed, nearest, type Embedded, type Match } from "../agent/embedding.js";
import { pruneIndex, readIndex, refreshIndex } from "../agent/embedding-index.js";
import type { Meaning } from "../agent/knowledge-search.js";
import type { KnowledgeItem } from "../knowledge.js";

export class SimilarityError extends Error {}

export interface Indexable {
  id: string;

  text: string;

  contentHash?: string;
  modality?: string;
}

export interface SimilarOptions {
  limit?: number;

  floor?: number;

  modality?: string;

  maxPerRefresh?: number;

  prune?: boolean;
  baseUrl?: string;
  fetchFn?: typeof fetch;
}

export interface SimilarResult {
  matches: Match[];

  model: string | null;

  indexed: number;

  pending: number;
  searched: number;

  because: string;
}

export const EMBED_CHARS = 2000;

function passagesOf(items: readonly Indexable[]): Array<{ id: string; text: string; contentHash?: string }> {
  return items.map((item) => ({
    id: item.id,
    text: item.text.slice(0, EMBED_CHARS),
    ...(item.contentHash === undefined ? {} : { contentHash: item.contentHash }),
  }));
}

export async function warm(
  items: readonly Indexable[],
  indexPath: string,
  model: string,
  options: Pick<SimilarOptions, "maxPerRefresh" | "baseUrl" | "fetchFn"> = {},
): Promise<{ embedded: number; pending: number }> {
  if (items.length === 0) return { embedded: 0, pending: 0 };
  const { embedded, pending } = await refreshIndex(indexPath, passagesOf(items), {
    model,
    ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
    ...(options.fetchFn === undefined ? {} : { fetchFn: options.fetchFn }),
    ...(options.maxPerRefresh === undefined ? {} : { maxPerRefresh: options.maxPerRefresh }),
  });
  return { embedded, pending };
}

export async function similar(
  query: string,
  items: readonly Indexable[],
  indexPath: string,
  model: string | null,
  options: SimilarOptions = {},
): Promise<SimilarResult> {
  const asked = query.trim();
  const searched = items.length;
  if (asked === "") {
    return { matches: [], model, indexed: 0, pending: 0, searched, because: "Nothing was asked for." };
  }
  if (model === null) {

    return {
      matches: [], model: null, indexed: 0, pending: 0, searched,
      because: "No embedding model is installed on this machine, so nothing can be matched by meaning. " +
        "Install one (nomic-embed-text, for example) and this starts working; until then the word search is what there is.",
    };
  }
  if (items.length === 0) {
    return { matches: [], model, indexed: 0, pending: 0, searched, because: "The store is empty." };
  }

  const passages = passagesOf(items);

  const embedOptions = {
    model,
    ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
    ...(options.fetchFn === undefined ? {} : { fetchFn: options.fetchFn }),
  };
  const { index, pending } = await refreshIndex(indexPath, passages, {
    ...embedOptions,
    ...(options.maxPerRefresh === undefined ? {} : { maxPerRefresh: options.maxPerRefresh }),
  });

  const [question] = await embed([asked], embedOptions);
  if (!question) throw new SimilarityError("the embedding model returned nothing for the question");

  const byId = new Map(items.map((item) => [item.id, item]));

  const searchable = await liveVectors(indexPath, model, index, new Set(byId.keys()), options.prune === true);

  const want = options.limit ?? 20;
  const scored = nearest(question, searchable, {
    limit: options.modality === undefined ? want : want * 8,
    ...(options.floor === undefined ? {} : { floor: options.floor }),
  });
  const matches = (options.modality === undefined
    ? scored
    : scored.filter((m) => byId.get(m.id)?.modality === options.modality)
  ).slice(0, want);

  return {
    matches,
    model,
    indexed: searchable.length,
    pending,
    searched,
    because: explain(pending, searched, matches, byId),
  };
}

export const MEANING_WAIT_MS = 1_500;

export function meaningIn(
  indexPath: string,

  model: () => Promise<string | null | undefined>,
  options: Pick<SimilarOptions, "baseUrl" | "fetchFn"> & { timeoutMs?: number } = {},
): Meaning {
  return async (query, among, limit) => {
    const file = await stat(indexPath).catch(() => null);
    if (file === null || file.size === 0) return [];
    const name = await model();
    if (!name) return [];
    const usable = usableAmong(indexPath, await vectorsIn(indexPath, name, file), among);
    if (usable.length === 0) return [];
    const [question] = await embed([query], {
      model: name,
      timeoutMs: options.timeoutMs ?? MEANING_WAIT_MS,
      ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
      ...(options.fetchFn === undefined ? {} : { fetchFn: options.fetchFn }),
    });
    return question ? nearest(question, usable, { limit }) : [];
  };
}

const usableKept = new Map<string, { rows: readonly Embedded[]; among: readonly KnowledgeItem[]; usable: Embedded[] }>();

function usableAmong(path: string, rows: readonly Embedded[], among: readonly KnowledgeItem[]): Embedded[] {
  const kept = usableKept.get(path);
  if (kept !== undefined && kept.rows === rows && kept.among.length === among.length && kept.among.every((item, at) => item === among[at])) {
    return kept.usable;
  }

  const keys = new Map(among.map((item) => [item.id, (item.text_surface ?? item.id).slice(0, EMBED_CHARS)]));
  const usable = rows.filter((row) => keys.get(row.id) === row.contentHash);
  if (among.every((item) => Object.isFrozen(item))) {
    usableKept.delete(path);
    usableKept.set(path, { rows, among: [...among], usable });
    for (const old of [...usableKept.keys()].slice(0, Math.max(0, usableKept.size - 4))) usableKept.delete(old);
  }
  return usable;
}

const readings = new Map<string, { stamp: string; rows: Embedded[] }>();

async function vectorsIn(path: string, model: string, file: { size: number; mtimeMs: number }): Promise<Embedded[]> {
  const stamp = `${model}\n${file.size}\n${file.mtimeMs}`;
  const kept = readings.get(path);
  if (kept?.stamp === stamp) return kept.rows;
  const rows = await readIndex(path, model);
  readings.delete(path);
  readings.set(path, { stamp, rows });
  for (const old of [...readings.keys()].slice(0, Math.max(0, readings.size - 4))) readings.delete(old);
  return rows;
}

export async function liveVectors(
  indexPath: string,
  model: string,
  index: readonly Embedded[],
  live: ReadonlySet<string>,
  prune = true,
): Promise<Embedded[]> {
  const kept = index.filter((row) => live.has(row.id));
  if (prune && live.size > 0 && kept.length < index.length) {
    await pruneIndex(indexPath, model, live).catch(() => undefined);
  }
  return kept;
}

function explain(
  pending: number,
  searched: number,
  matches: readonly Match[],
  byId: ReadonlyMap<string, Indexable>,
): string {
  const parts: string[] = [];
  if (pending > 0) {
    parts.push(
      `${searched - pending} of ${searched} items have been read for meaning so far; ` +
      `the other ${pending} are being read in the background.`,
    );
  }
  const pictures = matches.filter((m) => {
    const modality = byId.get(m.id)?.modality;
    return modality === "image" || modality === "video";
  }).length;
  if (pictures > 0) {
    parts.push(
      `${pictures} of these ${pictures === 1 ? "is a picture matched" : "are pictures matched"} through the ` +
      "description something wrote of it, not by looking at the picture itself — so it can only be found by what the describer noticed.",
    );
  }
  if (parts.length === 0) parts.push(`Matched by meaning across all ${searched} items.`);
  return parts.join(" ");
}
