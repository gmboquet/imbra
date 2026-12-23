import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

export class RegistryInputError extends Error {
  constructor(readonly code: string, detail: string) { super(`${code}: ${detail}`); this.name = "RegistryInputError"; }
}
export function requireEntry(ok: unknown, code: string, detail: string): asserts ok {
  if (!ok) throw new RegistryInputError(code, detail);
}

function safeRelative(path: unknown): asserts path is string {
  requireEntry(typeof path === "string" && path.length > 0 && !isAbsolute(path) && !path.includes("\\")
    && !/[\x00-\x1f\x7f]/.test(path) && path.split("/").every(p => p !== "" && p !== "." && p !== ".."),
    "unsafe_path", "Registered paths must be normalized relative paths");
}

/** Registered originals are local authority; the envelope never supplies a filesystem root. */
export async function readRegistryFile(root: string, member: string, maxBytes: number): Promise<Buffer> {
  safeRelative(member);
  const canonicalRoot = await realpath(root);
  let path = canonicalRoot;
  for (const part of member.split("/")) {
    path = join(path, part);
    requireEntry(!(await lstat(path)).isSymbolicLink(), "symlink", "Symlinked artifact paths are not admitted");
  }
  const canonical = await realpath(path), rel = relative(canonicalRoot, canonical);
  requireEntry(rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel), "containment", "Artifact escapes its configured store");
  const file = await open(canonical, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await file.stat();
    requireEntry(before.isFile() && before.size <= maxBytes, "byte_limit", "Artifact is not a bounded regular file");
    const pathStat = await lstat(canonical);
    requireEntry(!pathStat.isSymbolicLink() && pathStat.ino === before.ino && pathStat.dev === before.dev
      && await realpath(path) === canonical, "changed_file", "Artifact binding changed before reading");
    const bytes = Buffer.alloc(before.size);
    let offset = 0;
    while (offset < bytes.length) {
      const read = await file.read(bytes, offset, bytes.length - offset, offset);
      requireEntry(read.bytesRead > 0, "changed_file", "Artifact was truncated while reading");
      offset += read.bytesRead;
    }
    const after = await file.stat();
    requireEntry(after.size === before.size && after.mtimeMs === before.mtimeMs && after.ctimeMs === before.ctimeMs,
      "changed_file", "Artifact changed while reading");
    return bytes;
  } finally { await file.close(); }
}
