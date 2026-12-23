import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

const pending = new Map<string, Promise<void>>();

export async function withCatalogFile<T>(path: string, operation: () => Promise<T>): Promise<T> {
  const key = resolve(path);
  const result = (pending.get(key) ?? Promise.resolve()).then(operation);
  const settled = result.then(() => {}, () => {});
  pending.set(key, settled);
  try { return await result; } finally { if (pending.get(key) === settled) pending.delete(key); }
}

export async function writeCatalogFile(path: string, document: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  const mode = await stat(path).then(info => info.mode & 0o777, error => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0o600;
    throw error;
  });
  try {
    await writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, { encoding: "utf8", flag: "wx", mode });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
