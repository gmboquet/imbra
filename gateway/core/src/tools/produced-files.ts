import { readdir, stat } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";

export interface ProducedFile {
  path: string;

  label: string;
  mediaType: string;
  bytes: number;
}

const MEDIA_TYPES: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".svg": "image/svg+xml", ".bmp": "image/bmp", ".tif": "image/tiff", ".tiff": "image/tiff",
  ".pdf": "application/pdf", ".csv": "text/csv", ".tsv": "text/tab-separated-values", ".json": "application/json",
  ".geojson": "application/geo+json", ".txt": "text/plain", ".md": "text/markdown", ".html": "text/html",
  ".npy": "application/x-npy", ".npz": "application/x-npz", ".nc": "application/x-netcdf", ".las": "application/x-las",
  ".sgy": "application/x-segy", ".segy": "application/x-segy", ".wav": "audio/wav", ".mp4": "video/mp4",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

export function mediaTypeOf(name: string): string | undefined {
  return MEDIA_TYPES[extname(name).toLowerCase()];
}

export const MAX_PRODUCED_BYTES = 8 * 1024 * 1024;

export const MAX_PRODUCED_FILES = 12;

export async function snapshotDirectory(dir: string): Promise<Map<string, number>> {
  const seen = new Map<string, number>();
  await walk(dir, dir, (path, mtime) => { seen.set(path, mtime); });
  return seen;
}

async function walk(root: string, dir: string, visit: (path: string, mtimeMs: number, size: number) => void, depth = 0, budget = { left: 2_000 }): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (budget.left-- <= 0) return;
    if (entry.name.startsWith(".")) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) { if (depth < 3) await walk(root, path, visit, depth + 1, budget); continue; }
    if (!entry.isFile()) continue;
    const s = await stat(path).catch(() => undefined);
    if (s) visit(path, s.mtimeMs, s.size);
  }
}

export async function producedUnder(dir: string, before: ReadonlyMap<string, number>, since: number): Promise<ProducedFile[]> {
  const found: ProducedFile[] = [];
  await walk(dir, dir, (path, mtime, size) => {
    const earlier = before.get(path);
    const changed = earlier === undefined ? mtime >= since - 2_000 : mtime > earlier;
    if (!changed) return;
    const mediaType = mediaTypeOf(path);
    if (!mediaType || size === 0 || size > MAX_PRODUCED_BYTES) return;
    found.push({ path, label: basename(path), mediaType, bytes: size });
  });
  return found.sort((a, b) => a.path.localeCompare(b.path)).slice(0, MAX_PRODUCED_FILES);
}

const PRINTED_PATH = /\/(?:[^\s"'`<>|:*?\\/]+\/)*[^\s"'`<>|:*?\\/]+\.[A-Za-z0-9]{1,5}(?=[\s"'`)\],;:]|$)/g;

const LONGEST_PRINTED = 1_024;

function printedRuns(output: string): string {
  return output.split(/\s+/).filter((run) => run.length > 1 && run.length <= LONGEST_PRINTED).join("\n");
}

const PRINTED_RELATIVE = /(?<=^|[\s"'`(=:])(?:\.{1,2}\/)?(?:[^\s"'`<>|:*?\\/]+\/)*[^\s"'`<>|:*?\\/]+\.[A-Za-z0-9]{1,5}(?=[\s"'`)\],;:]|$)/gm;

export async function producedNamedIn(output: string, since: number, exclude: ReadonlySet<string> = new Set(), cwd?: string): Promise<ProducedFile[]> {
  const found: ProducedFile[] = [];
  const tried = new Set<string>();
  const runs = printedRuns(output);
  const printed = [
    ...[...runs.matchAll(PRINTED_PATH)].map((match) => match[0]),
    ...(cwd ? [...runs.matchAll(PRINTED_RELATIVE)].map((match) => resolve(cwd, match[0])) : []),
  ];
  for (const path of printed) {

    const mediaType = mediaTypeOf(path);
    if (!mediaType) continue;
    if (tried.has(path) || exclude.has(path)) continue;
    tried.add(path);
    if (tried.size > 50) break;
    const s = await stat(path).catch(() => undefined);
    if (!s || !s.isFile() || s.size === 0 || s.size > MAX_PRODUCED_BYTES || s.mtimeMs < since - 2_000) continue;
    found.push({ path, label: basename(path), mediaType, bytes: s.size });
    if (found.length >= MAX_PRODUCED_FILES) break;
  }
  return found;
}

export async function producedBy(output: string, since: number, outputDir?: string, before?: ReadonlyMap<string, number>, cwd?: string): Promise<ProducedFile[]> {
  const under = outputDir && before ? await producedUnder(outputDir, before, since) : [];
  const named = await producedNamedIn(output, since, new Set(under.map((f) => f.path)), cwd);
  return [...under, ...named].slice(0, MAX_PRODUCED_FILES);
}

function sizeText(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} B`;
}

export function producedNote(files: readonly ProducedFile[]): string {
  if (files.length === 0) return "";
  return `\n[files produced, shown to the person with your reply: ${files.map((f) => `${f.label} (${f.mediaType}, ${sizeText(f.bytes)})`).join(", ")}]`;
}
