import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath, type FileHandle } from "node:fs/promises";
import { join, resolve } from "node:path";
import { KNOWLEDGE_EXCHANGE_SCHEMA_VERSION, validateKnowledgeBundle, type KnowledgeItem } from "../knowledge.js";
import type { LeftOut } from "../agent/knowledge-cache.js";
import { ConnectionError } from "./types.js";

export interface LocalKnowledgeCoverage {
  scope: "live_file_store";
  files_scanned: number; total_files: number; start_index: number; next_index: number;
  bytes_read: number; complete: boolean;
}

export interface LocalKnowledgeBudget { deadlineMs?: number; heldBytes?: number; searchedBytes?: number }

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const ONE_MIB = 1_048_576;

const STOP = new Set(["a", "an", "and", "are", "as", "at", "be", "by", "can", "did", "do", "does", "for", "from", "had", "has", "have",
  "how", "i", "in", "is", "it", "its", "me", "of", "on", "or", "so", "that", "the", "their", "there", "this", "to", "was", "we", "were",
  "what", "when", "where", "which", "who", "why", "will", "with", "you"]);

export function queryTerms(query: string): string[] {
  const words = query.toLowerCase().split(/\s+/).map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")).filter(Boolean);
  const kept = words.filter((word) => word.length > 1 && !STOP.has(word));
  return [...new Set(kept.length > 0 ? kept : words)];
}

export function matchScore(text: string, query: string): number {
  const lower = text.toLowerCase();
  const terms = queryTerms(query);
  let score = 0;
  for (const term of terms) {
    if (!lower.includes(term)) continue;
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    score += new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "u").test(lower) ? 2 : 1;
  }
  const phrase = query.trim().toLowerCase().replace(/\s+/g, " ");
  if (score > 0 && terms.length > 1 && lower.replace(/\s+/g, " ").includes(phrase)) score += 2;
  return score;
}

export async function localKnowledgeItems(path: string, options: { query?: string; limit?: number; cursor?: unknown; budget?: LocalKnowledgeBudget } = {}): Promise<{
  items: KnowledgeItem[]; truncated: boolean; next_cursor: string | null; coverage: LocalKnowledgeCoverage; matched: number;

  unreadable: LeftOut[];
}> {
  const unavailable = () => new ConnectionError(422, "local_knowledge_unavailable", "Choose an existing local knowledge store containing an items directory of valid knowledge JSON files.");
  const stale = () => new ConnectionError(409, "local_knowledge_cursor_stale", "The local store inventory or query changed. Start this search again to review the current files.");
  const root = resolve(path), query = options.query?.trim().toLowerCase() ?? "";
  const ranking = queryTerms(query).length > 0;
  try {
    if (await realpath(root) !== root || !(await lstat(root)).isDirectory()) throw unavailable();
    const dir = join(root, "items");
    if (await realpath(dir) !== dir || !(await lstat(dir)).isDirectory()) throw unavailable();
    const retired = await retiredIn(root);

    const all = (await readdir(dir)).filter(name => /^[a-zA-Z0-9][^/\\\u0000-\u001f\u007f]*\.json$/.test(name))
      .filter((name) => !retired.has(name.slice(0, -".json".length))).sort();
    const inventory = sha(JSON.stringify({ root, query, files: all }));
    let start = 0;
    if (options.cursor !== undefined) {
      if (typeof options.cursor !== "string" || options.cursor.length > 512) throw stale();
      let held: unknown; try { held = JSON.parse(Buffer.from(options.cursor, "base64url").toString("utf8")); } catch { throw stale(); }
      const cursor = held as { v?: unknown; i?: unknown; s?: unknown } | null;
      if (!cursor || cursor.v !== 1 || cursor.s !== inventory || !Number.isSafeInteger(cursor.i) || (cursor.i as number) < 1 || (cursor.i as number) >= all.length) throw stale();
      start = cursor.i as number;
    }
    const limit = options.limit ?? 100;
    const deadline = Date.now() + (options.budget?.deadlineMs ?? 8000);

    const byteBudget = ranking ? (options.budget?.searchedBytes ?? 512 * ONE_MIB) : (options.budget?.heldBytes ?? 16 * ONE_MIB);
    const listed: KnowledgeItem[] = [];
    const best: Array<{ item: KnowledgeItem; score: number; order: number }> = [];
    const unreadable: LeftOut[] = [];
    let matched = 0, bytes = 0, next = start;
    const last = ranking ? all.length : Math.min(all.length, start + 5000);
    for (let index = start; index < last; index++) {
      if (Date.now() >= deadline || bytes >= byteBudget || (!ranking && listed.length >= limit)) break;

      let read: Awaited<ReturnType<typeof readJsonFile>>;
      let items: KnowledgeItem[] = [];
      try {
        read = await readJsonFile(dir, all[index]!, byteBudget - bytes, unavailable);
        if (typeof read === "object") {
          bytes += read.size;
          items = validateKnowledgeBundle({ id: "connection-read", project_id: "connection-read", task: "connection-read", target_kind: "connection-read", items: [read.value], gaps: [], schema_version: KNOWLEDGE_EXCHANGE_SCHEMA_VERSION }).items ?? [];
        }
      } catch (error) {
        if (error instanceof ConnectionError) throw error;
        unreadable.push({ path: join(dir, all[index]!), because: error instanceof Error ? error.message : String(error) });
        read = "gone";
      }
      if (read === "over") break;
      next = index + 1;
      for (const item of items) {
        if (retired.has(item.id)) continue;
        if (!ranking) { listed.push(item); continue; }
        const score = matchScore(typeof item.text_surface === "string" ? item.text_surface : "", query);
        if (score === 0) continue;
        matched += 1;
        if (best.length === limit && score <= best[best.length - 1]!.score) continue;
        best.push({ item, score, order: index });
        best.sort((a, b) => b.score - a.score || a.order - b.order);
        if (best.length > limit) best.pop();
      }
    }
    const complete = next >= all.length;
    if (!complete && next === start) throw new ConnectionError(503, "local_knowledge_scan_busy", "No files could be inspected within this search's time budget. Try this portion again.");
    return { items: ranking ? best.map((entry) => entry.item) : listed, truncated: !complete, matched: ranking ? matched : listed.length,
      next_cursor: complete ? null : Buffer.from(JSON.stringify({ v: 1, i: next, s: inventory })).toString("base64url"),
      coverage: { scope: "live_file_store", files_scanned: next - start, total_files: all.length, start_index: start, next_index: next, bytes_read: bytes, complete }, unreadable };
  } catch (error) { if (error instanceof ConnectionError) throw error; throw unavailable(); }
}

async function readJsonFile(dir: string, name: string, room: number, unavailable: () => ConnectionError, largest = ONE_MIB): Promise<{ value: unknown; size: number } | "over" | "gone"> {
  const path = join(dir, name);
  const sameDir = async (): Promise<boolean> => (await realpath(dir).catch(() => null)) === dir;
  let file: FileHandle;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "gone";
    if ((error as NodeJS.ErrnoException).code === "ELOOP") throw new Error("it is a link, and a link is not followed out of the store");
    throw error;
  }
  try {
    const before = await file.stat();
    if (!(await sameDir())) throw unavailable();
    if (!before.isFile()) throw new Error("it is not a plain file");
    if (before.nlink !== 1) throw new Error("it is linked under another name too, so it is not read as the store's own");
    if (before.size > largest) throw new Error(`it is larger than the ${largest / ONE_MIB} MiB an item file may be`);
    if (before.size > room) return "over";
    const content = Buffer.alloc(before.size); let offset = 0;
    while (offset < content.length) {
      const { bytesRead } = await file.read(content, offset, content.length - offset, offset);
      if (!bytesRead) throw new Error("it changed while it was read"); offset += bytesRead;
    }
    const after = await file.stat(), current = await lstat(path).catch(() => null);
    if (!(await sameDir())) throw unavailable();
    if (current === null) return "gone";
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs || after.nlink !== 1 || current.isSymbolicLink() || current.dev !== before.dev || current.ino !== before.ino) {
      throw new Error("it changed while it was read");
    }
    return { value: JSON.parse(content.toString("utf8")) as unknown, size: before.size };
  } finally { await file.close(); }
}

async function retiredIn(root: string): Promise<Set<string>> {
  const retired = new Set<string>();
  const dir = join(root, "deltas");
  let names: string[];
  try {
    if (await realpath(dir) !== dir || !(await lstat(dir)).isDirectory()) return retired;
    names = (await readdir(dir)).filter((name) => /^[a-zA-Z0-9][^/\\\u0000-\u001f\u007f]*\.json$/.test(name));
  } catch { return retired; }
  const fail = () => new ConnectionError(422, "local_knowledge_unavailable", "unreadable delta");
  for (const name of names) {

    const read = await readJsonFile(dir, name, 64 * ONE_MIB, fail, 64 * ONE_MIB).catch(() => null);
    if (read === null || typeof read !== "object") continue;
    const ids = (read.value as { supersede_item_ids?: unknown } | null)?.supersede_item_ids;
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === "string") retired.add(id);
  }
  return retired;
}
