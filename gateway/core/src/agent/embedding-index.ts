import { appendFile, mkdir, open, rename, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { embed, type EmbedOptions, type Embedded, type Match } from "./embedding.js";
import type { Passage } from "./recall.js";

export class IndexError extends Error {}

interface Row {
  id: string;
  hash: string;

  v: string;

  m: string;
}

function encode(vector: Float32Array): string {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength).toString("base64");
}

function decode(encoded: string): Float32Array | null {
  const bytes = Buffer.from(encoded, "base64");

  if (bytes.byteLength === 0 || bytes.byteLength % 4 !== 0) return null;
  const out = new Float32Array(bytes.byteLength / 4);
  Buffer.from(out.buffer).set(bytes);
  return out;
}

export async function readIndex(path: string, model?: string): Promise<Embedded[]> {

  const read = (following.get(path) ?? Promise.resolve()).then(() => follow(path));
  const settled = read.then(() => undefined, () => undefined);
  following.set(path, settled);
  let held: IndexReading | null;
  try {
    held = await read;
  } finally {
    if (following.get(path) === settled) following.delete(path);
  }
  if (held === null) return [];
  const newest = model === undefined ? held.any : held.byModel.get(model);
  return newest ? [...newest.values()] : [];
}

interface IndexReading {
  ino: bigint;

  offset: number;

  tail: Buffer;

  byModel: Map<string, Map<string, Embedded>>;

  any: Map<string, Embedded>;
}

const readings = new Map<string, IndexReading>();
const following = new Map<string, Promise<void>>();
const READINGS_KEPT = 4;
const TAIL_BYTES = 256;

async function follow(path: string): Promise<IndexReading | null> {
  let info;
  try {
    info = await stat(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      readings.delete(path);
      return null;
    }
    throw error;
  }
  const size = Number(info.size);
  const kept = readings.get(path);
  if (kept !== undefined && kept.ino === info.ino && kept.offset === size) return kept;
  const reading: IndexReading = kept !== undefined && kept.ino === info.ino && kept.offset < size
    ? kept
    : { ino: info.ino, offset: 0, tail: Buffer.alloc(0), byModel: new Map(), any: new Map() };
  const from = reading.offset - reading.tail.length;
  let bytes = Buffer.alloc(size - from);
  const handle = await open(path, "r");
  try {
    let at = 0;
    while (at < bytes.length) {
      const { bytesRead } = await handle.read(bytes, at, bytes.length - at, from + at);
      if (bytesRead === 0) break;
      at += bytesRead;
    }
    bytes = bytes.subarray(0, at);
  } finally {
    await handle.close();
  }

  if (reading.tail.length > 0 && !bytes.subarray(0, reading.tail.length).equals(reading.tail)) {
    readings.delete(path);
    return follow(path);
  }
  bytes = bytes.subarray(reading.tail.length);

  const end = bytes.lastIndexOf(10);
  if (end >= 0) {
    for (const line of bytes.subarray(0, end).toString("utf8").split("\n")) {
      if (line.trim() === "") continue;
      try {
        const row = JSON.parse(line) as Partial<Row>;
        if (typeof row.id !== "string" || typeof row.hash !== "string" || typeof row.v !== "string") continue;
        const vector = decode(row.v);
        if (vector === null) continue;
        const entry = { id: row.id, contentHash: row.hash, vector };
        reading.any.set(row.id, entry);

        if (typeof row.m === "string") {
          const mine = reading.byModel.get(row.m) ?? new Map<string, Embedded>();
          mine.set(row.id, entry);
          reading.byModel.set(row.m, mine);
        }
      } catch {

      }
    }
    const before = Buffer.concat([reading.tail, bytes.subarray(0, end + 1)]);
    reading.offset += end + 1;
    reading.tail = Buffer.from(before.subarray(Math.max(0, before.length - TAIL_BYTES)));
  }
  readings.delete(path);
  readings.set(path, reading);
  for (const old of [...readings.keys()].slice(0, Math.max(0, readings.size - READINGS_KEPT))) readings.delete(old);
  return reading;
}

export async function appendIndex(
  path: string,
  model: string,
  rows: readonly Embedded[],
): Promise<void> {
  if (rows.length === 0) return;
  await mkdir(dirname(path), { recursive: true });
  await appendFile(
    path,
    rows
      .map((r) => JSON.stringify({ id: r.id, hash: r.contentHash, v: encode(r.vector), m: model } satisfies Row))
      .join("\n") + "\n",
    "utf8",
  );
}

export async function refreshIndex(
  path: string,
  passages: ReadonlyArray<Pick<Passage, "id" | "text"> & { contentHash?: string }>,
  options: EmbedOptions & {

    maxPerRefresh?: number;
  },
): Promise<{ index: Embedded[]; embedded: number; unchanged: number; pending: number }> {
  const held = await readIndex(path, options.model);
  const current = new Map(held.map((row) => [row.id, row]));
  const hashOf = (p: { id: string; text: string; contentHash?: string }): string => p.contentHash ?? p.text;

  const all = passages.filter((p) => current.get(p.id)?.contentHash !== hashOf(p));
  if (all.length === 0) {
    return { index: held, embedded: 0, unchanged: passages.length, pending: 0 };
  }
  const stale = all.slice(0, Math.max(1, options.maxPerRefresh ?? MAX_PER_REFRESH));

  const vectors = await embed(stale.map((p) => p.text), options);
  const fresh: Embedded[] = stale.map((p, i) => ({ id: p.id, contentHash: hashOf(p), vector: vectors[i]! }));
  await appendIndex(path, options.model, fresh);
  for (const row of fresh) current.set(row.id, row);
  return {
    index: [...current.values()],
    embedded: fresh.length,
    unchanged: passages.length - all.length,
    pending: all.length - fresh.length,
  };
}

export const MAX_PER_REFRESH = 200;

export async function pruneIndex(
  path: string,
  model: string,
  live: ReadonlySet<string>,
): Promise<{ kept: number; dropped: number }> {
  const held = await readIndex(path, model);
  const kept = held.filter((row) => live.has(row.id));
  if (kept.length === held.length) return { kept: kept.length, dropped: 0 };
  await mkdir(dirname(path), { recursive: true });

  const aside = `${path}.${process.pid}.tmp`;
  await writeFile(
    aside,
    kept
      .map((r) => JSON.stringify({ id: r.id, hash: r.contentHash, v: encode(r.vector), m: model } satisfies Row))
      .join("\n") + (kept.length > 0 ? "\n" : ""),
    "utf8",
  );
  await rename(aside, path);
  return { kept: kept.length, dropped: held.length - kept.length };
}

export interface Blend {
  passages: Passage[];

  fromWords: number;
  fromMeaning: number;
}

export function blend(
  lexical: readonly Passage[],
  semantic: readonly Match[],
  all: ReadonlyMap<string, Passage>,
  options: { extra?: number } = {},
): Blend {
  const already = new Set(lexical.map((p) => p.id));
  const extra: Passage[] = [];
  for (const match of semantic) {
    if (already.has(match.id)) continue;
    const passage = all.get(match.id);

    if (!passage) continue;
    extra.push(passage);
    if (extra.length >= (options.extra ?? SEMANTIC_EXTRA)) break;
  }
  return { passages: [...lexical, ...extra], fromWords: lexical.length, fromMeaning: extra.length };
}

export const SEMANTIC_EXTRA = 2;
