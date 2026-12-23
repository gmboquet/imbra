import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";

import { rootId } from "./index-directory.js";

export interface KnownRoot {

  digest: string;

  path: string;
  at: string;
}

export async function rememberRoot(file: string, path: string, at = new Date().toISOString()): Promise<void> {
  if (!isAbsolute(path)) return;
  const known = await knownRoots(file);
  const digest = rootId(path);
  if (known.some((r) => r.digest === digest)) return;
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, JSON.stringify({ digest, path, at } satisfies KnownRoot) + "\n", "utf8");
}

export async function forgetRoot(file: string, path: string, at = new Date().toISOString()): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, JSON.stringify({ digest: rootId(path), path, at, forgotten: true }) + "\n", "utf8");
}

export async function knownRoots(file: string): Promise<KnownRoot[]> {
  const raw = await readFile(file, "utf8").catch(() => "");
  const rows = new Map<string, KnownRoot>();
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const row = JSON.parse(line) as Partial<KnownRoot> & { forgotten?: unknown };
      if (typeof row.digest !== "string" || typeof row.path !== "string") continue;
      if (row.forgotten === true) rows.delete(row.digest);
      else if (!rows.has(row.digest)) rows.set(row.digest, { digest: row.digest, path: row.path, at: String(row.at ?? "") });
    } catch {

    }
  }
  return [...rows.values()];
}

export function resolveSource(
  roots: readonly KnownRoot[],
  passage: { root?: unknown; path?: unknown },
): string | undefined {
  const path = passage.path;
  if (typeof path !== "string" || path === "") return undefined;

  if (isAbsolute(path)) return path;
  const root = passage.root;
  if (typeof root !== "string") return undefined;
  const held = roots.find((r) => r.digest === root);
  if (held) return join(held.path, path);

  const candidate = roots.find((known) => {
    const parent = dirname(known.path);
    return isAbsolute(known.path) && (root === rootId(parent) || root === parent) &&
      join(parent, path) === known.path;
  });
  return candidate?.path;
}
