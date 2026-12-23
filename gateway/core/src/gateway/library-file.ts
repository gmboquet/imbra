import type { Stats } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export type LibraryFileErrorCode =
  | "invalid_request"
  | "forbidden"
  | "not_found"
  | "changed"
  | "too_large"
  | "unsupported"
  | "formula_cell"
  | "invalid_data";

const STATUS: Record<LibraryFileErrorCode, number> = {
  invalid_request: 400,
  forbidden: 403,
  not_found: 404,
  changed: 409,
  too_large: 413,
  unsupported: 415,
  formula_cell: 422,
  invalid_data: 422,
};

export class LibraryFileError extends Error {
  readonly status: number;
  constructor(readonly code: LibraryFileErrorCode, message: string) {
    super(message);
    this.name = "LibraryFileError";
    this.status = STATUS[code];
  }
}

export function refuse(code: LibraryFileErrorCode, message: string): never {
  throw new LibraryFileError(code, message);
}

export interface LibraryFile {

  path: string;

  real: string;

  stats: Stats;

  reread: string;
}

const NOT_HELD =
  "That path is not a file in the Library. Only files inside a folder or file added to the Library can be opened or saved this way.";

function below(root: string, path: string): string | null {
  const rest = relative(root, path);
  if (rest === "") return "";
  return isAbsolute(rest) || rest === ".." || rest.startsWith(`..${sep}`) ? null : rest;
}

const hidden = (rest: string): boolean => rest !== "" && rest.split(sep).some((part) => part.startsWith("."));

export async function resolveLibraryFile(requested: unknown, roots: readonly { path: string }[]): Promise<LibraryFile> {
  if (typeof requested !== "string" || requested.trim() === "" || requested.length > 4096 || requested.includes("\0")) {
    refuse("invalid_request", "path is required: the absolute path of a file in the Library.");
  }
  if (!isAbsolute(requested)) refuse("invalid_request", `path must be absolute, and ${requested} is not.`);
  const wanted = resolve(requested);

  const held: Array<{ path: string; real: string }> = [];
  for (const root of roots) {
    if (typeof root.path !== "string" || !isAbsolute(root.path)) continue;
    const real = await realpath(root.path).catch(() => null);
    if (real !== null) held.push({ path: root.path, real });
  }

  let real: string;
  try {
    real = await realpath(wanted);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      const parent = await realpath(dirname(wanted)).then((p) => join(p, basename(wanted)), () => wanted);
      const wouldHold = held.some((root) =>
        [below(root.path, wanted), below(root.real, wanted), below(root.real, parent)].some((rest) => rest !== null && !hidden(rest)),
      );
      refuse(wouldHold ? "not_found" : "forbidden", wouldHold ? `There is no file at ${wanted}.` : NOT_HELD);
    }
    if (code === "EACCES" || code === "EPERM") {
      refuse("forbidden", `macOS will not let this daemon read ${wanted}. Grant it access in System Settings › Privacy & Security.`);
    }
    throw error;
  }

  const holding = held
    .map((root) => ({ ...root, rest: below(root.real, real) }))
    .filter((root): root is { path: string; real: string; rest: string } => root.rest !== null && !hidden(root.rest))
    .sort((a, b) => b.real.length - a.real.length);
  const nearest = holding[0];
  if (nearest === undefined) refuse("forbidden", NOT_HELD);

  let stats: Stats;
  try {
    stats = await lstat(real);
  } catch {
    refuse("not_found", `There is no file at ${wanted}.`);
  }
  if (!stats.isFile()) refuse("not_found", `${wanted} is not a regular file.`);
  if (stats.nlink !== 1) refuse("forbidden", `${wanted} has other hard links, so it is not opened or saved through the Library.`);

  const named = (root: { path: string; rest: string }): string => (root.rest === "" ? root.path : join(root.path, root.rest));
  const direct = holding.find((root) => root.rest === "" || dirname(named(root)) === root.path);
  return { path: named(nearest), real, stats, reread: direct ? named(direct) : nearest.path };
}
