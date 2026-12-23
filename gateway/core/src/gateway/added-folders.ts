import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative } from "node:path";

import { rootId } from "../agent/index-directory.js";
import type { KnownRoot } from "../agent/knowledge-roots.js";
import { folderKey } from "./index-jobs.js";

export interface AddedFolder {
  path: string;

  added_at: string;

  kind: "folder" | "file" | "missing";

  last_read_at: string | null;

  due: boolean;

  sync: Record<string, unknown> | null;
}

function daemonsOwn(path: string, own: string): boolean {
  const rel = relative(own, path);
  return !(rel.startsWith("..") || isAbsolute(rel));
}

export async function listAddedFolders(input: {
  roots: readonly KnownRoot[];

  own: string;

  synced: Readonly<Record<string, object | undefined>>;
  due: ReadonlySet<string>;
}): Promise<AddedFolder[]> {
  const folders: AddedFolder[] = [];
  for (const root of input.roots) {
    if (daemonsOwn(root.path, input.own)) continue;
    const found = await stat(root.path).catch(() => null);
    const record = input.synced[root.path] as Record<string, unknown> | undefined;
    const extra = Object.fromEntries(Object.entries(record ?? {}).filter(([key]) => key !== "fingerprint" && key !== "at"));
    folders.push({
      path: root.path,
      added_at: root.at,
      kind: found === null ? "missing" : found.isDirectory() ? "folder" : "file",
      last_read_at: typeof record?.["at"] === "string" ? record["at"] : null,
      due: input.due.has(root.path),
      sync: Object.keys(extra).length > 0 ? extra : null,
    });
  }
  return folders;
}

export async function rootsMatching(roots: readonly KnownRoot[], path: string): Promise<KnownRoot[]> {
  const key = folderKey(path);
  if (key === "") return [];
  const real = await realpath(key).then(folderKey, () => null);
  const matches: KnownRoot[] = [];
  for (const root of roots) {
    const rootKey = folderKey(root.path);
    if (rootKey === key || rootKey === real) {
      matches.push(root);
      continue;
    }
    if (real === null) continue;
    if ((await realpath(rootKey).then(folderKey, () => null)) === real) matches.push(root);
  }
  return matches;
}

export async function folderAsRecorded(roots: readonly KnownRoot[], path: string): Promise<string> {
  const matches = await rootsMatching(roots, path);
  if (matches[0]) return matches[0].path;
  const key = folderKey(path);
  return realpath(key).then(folderKey, () => key);
}

export function passagesFrom(
  roots: readonly KnownRoot[],
  items: ReadonlyArray<{ id: string; payload?: unknown }>,
  retired: ReadonlySet<string>,
): number {
  if (roots.length === 0) return 0;
  const folders = new Set(roots.map((root) => root.digest));
  const files = new Set(roots.map((root) => `${rootId(dirname(root.path))}\u0000${basename(root.path)}`));
  let count = 0;
  for (const item of items) {
    if (retired.has(item.id)) continue;
    const payload = item.payload as { root?: unknown; path?: unknown } | undefined;
    if (typeof payload?.root !== "string") continue;
    if (folders.has(payload.root) || (typeof payload.path === "string" && files.has(`${payload.root}\u0000${payload.path}`))) count += 1;
  }
  return count;
}
