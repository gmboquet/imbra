import { MESH_EXTENSIONS } from "./mesh-format.js";
import { ENVI_EXTENSIONS } from "./envi-source.js";
import { assessGenericText } from "./binary-text-guard.js";
import { readScientific, scientificExtensions } from "./scientific-formats.js";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { DECODABLE, decode, type Decoded } from "./document-decode.js";
import type { ImagePlacement } from "./pdf-text.js";
import { open, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join, relative } from "node:path";
import { IGNORED_EVERYWHERE, IGNORED_UNDER_HOME } from "../tools/fs.js";
import { count } from "../plural.js";

export interface IndexableFile {

  path: string;
  bytes: number;
  contentHash: string;

  instrument?: true;
}

export class IndexError extends Error {}

export const READABLE = new Set([
  ".md", ".txt", ".rst", ".org",
  ".json", ".yaml", ".yml", ".toml", ".ini", ".csv", ".tsv",
  ".ts", ".tsx", ".js", ".jsx", ".py", ".rs", ".go", ".java", ".rb", ".sh", ".sql",

  ...Object.keys(DECODABLE),
]);

export const VIEWABLE = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic", ".tiff", ".bmp"]);

export const WATCHABLE = new Set([".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi", ".mpg", ".mpeg"]);

export const INSTRUMENT = scientificExtensions();

export const AUDIBLE = new Set([".mp3", ".wav", ".m4a", ".flac", ".aac", ".ogg", ".opus", ".aiff"]);

export const LOCK_FILE = /^~\$/;

export const SKIP_FILES = [
  /\.min\.(js|css)$/i,
  /-[0-9a-f]{8,}\.(js|css)$/i,
  /\.(map|lock)$/i,
  /^(package-lock|yarn|pnpm-lock)\b/i,
];

export const SKIP_DIRS = new Set([
  "_build", "_static", "site-packages", ".tox", ".mypy_cache", ".pytest_cache",
  "node_modules", ".git", "dist", "build", "target", "__pycache__", ".venv", "venv",
  ".next", ".cache", "coverage", ".imbra-gateway",

  "icons", "gen",
]);

export function underSkippedDirectory(relativePath: string): boolean {
  return relativePath.split(/[\\/]/).slice(0, -1).some((name) => SKIP_DIRS.has(name) || name.startsWith("."));
}

export const MAX_READ_BYTES = 256_000;

export async function hashOf(path: string): Promise<string> {
  const digest = createHash("sha256");
  await pipeline(createReadStream(path), digest);
  return digest.digest("hex");
}

export interface WalkResult {
  files: IndexableFile[];

  skipped: Array<{ path: string; because: string }>;

  stopped?: { because: string };
}

export const WALK_DEADLINE_MS = 5 * 60_000;

export const LISTING_DEADLINE_MS = 30_000;

export const DIRECTORY_MS = 20_000;

export interface WalkOptions {

  limit?: number;

  deadlineMs?: number;

  directoryMs?: number;

  signal?: AbortSignal;

  alreadyRead?: ReadonlySet<string>;

  hashes?: Map<string, WalkHash>;
}

export interface WalkHash {
  bytes: number;
  mtimeMs: number;
  ctimeMs: number;
  hash: string;
}

export const WALK_CEILING = 200_000;

export const FINGERPRINT_LIMIT = 50_000;

const EVERYWHERE = IGNORED_EVERYWHERE.map((pattern) => {
  const segment = pattern.replace(/^\*\*\//, "").replace(/\/\*\*$/, "");
  return new RegExp(`^${segment.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")}$`);
});
const UNDER_HOME = new Set(IGNORED_UNDER_HOME.map((pattern) => pattern.replace(/\/\*\*$/, "")));

async function homes(): Promise<string[]> {
  const home = homedir();
  const real = await realpath(home).catch(() => home);
  return [...new Set([home, real])];
}

export function excludedDirectory(full: string, name: string, homeDirs: readonly string[]): string | null {
  if (EVERYWHERE.some((pattern) => pattern.test(name)) || homeDirs.some((home) => UNDER_HOME.has(relative(home, full)))) {
    return "a system, cache or cloud folder, where a walk can hang rather than finish";
  }
  return null;
}

function within<T>(work: Promise<T>, ms: number, signal: AbortSignal | undefined): Promise<{ value: T } | { late: "clock" | "stopped" }> {
  return new Promise((resolve, reject) => {
    const settle = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    };
    const stop = (): void => { settle(); resolve({ late: "stopped" }); };
    const timer = setTimeout(() => { settle(); resolve({ late: "clock" }); }, Math.max(0, ms));
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
    work.then((value) => { settle(); resolve({ value }); }, (error: unknown) => { settle(); reject(error); });
  });
}

export async function walk(root: string, limitOrOptions: number | WalkOptions = {}): Promise<WalkResult> {
  const options: WalkOptions = typeof limitOrOptions === "number" ? { limit: limitOrOptions } : limitOrOptions;
  const limit = options.limit ?? 2000;
  const deadline = Date.now() + (options.deadlineMs ?? WALK_DEADLINE_MS);
  const directoryMs = options.directoryMs ?? DIRECTORY_MS;
  const signal = options.signal;
  const homeDirs = await homes();
  const files: IndexableFile[] = [];

  let toRead = 0;
  const skipped: Array<{ path: string; because: string }> = [];
  let stopped: WalkResult["stopped"];
  const left = (): number => deadline - Date.now();
  const halt = (late: "clock" | "stopped"): void => {
    stopped ??= late === "stopped"
      ? { because: "the walk was stopped" }
      : { because: `the walk ran out of time after ${Math.round((options.deadlineMs ?? WALK_DEADLINE_MS) / 1000)} s` };
  };

  async function visit(dir: string): Promise<void> {
    if (stopped) return;
    const rel = relative(root, dir) || ".";
    let entries;
    try {
      const listed = await within(readdir(dir, { withFileTypes: true }), Math.min(directoryMs, left()), signal);
      if ("late" in listed) {
        if (listed.late === "stopped" || left() <= 0) return halt(listed.late === "stopped" ? "stopped" : "clock");
        skipped.push({ path: rel, because: `did not list within ${Math.round(directoryMs / 1000)} s, so nothing in it was read` });
        return;
      }
      entries = listed.value;
    } catch {
      skipped.push({ path: rel, because: "could not be read" });
      return;
    }
    for (const entry of entries) {
      if (signal?.aborted) return halt("stopped");
      if (left() <= 0) return halt("clock");

      if (toRead >= limit) {
        stopped = { because: `the walk stopped after finding ${count(limit, "file")} to read` };
        return;
      }
      if (files.length >= WALK_CEILING) {
        stopped = { because: `the walk stopped at ${count(WALK_CEILING, "file")}` };
        return;
      }
      const full = join(dir, entry.name);
      const rel = relative(root, full);
      if (entry.isSymbolicLink()) {
        skipped.push({ path: rel, because: "a symlink, which could point outside this directory" });
        continue;
      }
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) {
          skipped.push({ path: rel, because: "a directory that never holds indexable content" });
          continue;
        }
        const excluded = excludedDirectory(full, entry.name, homeDirs);
        if (excluded !== null) {
          skipped.push({ path: rel, because: excluded });
          continue;
        }
        await visit(full);
        if (stopped) return;
        continue;
      }
      if (!entry.isFile()) continue;

      if (entry.name.startsWith(".")) {
        skipped.push({ path: rel, because: "a hidden file, which holds settings rather than content" });
        continue;
      }
      if (LOCK_FILE.test(entry.name)) {
        skipped.push({ path: rel, because: "an Office lock file, which only says who has a document open" });
        continue;
      }
      const extension = extname(entry.name).toLowerCase();
      let unnamedInstrument = false;

      if (SKIP_FILES.some((pattern) => pattern.test(entry.name))) {
        skipped.push({ path: rel, because: "build output rather than something somebody wrote" });
        continue;
      }

      const sniff = async (): Promise<boolean | null> => {
        const looked = await within(sniffInstrument(full), left(), signal);
        if ("late" in looked) {
          halt(looked.late);
          return null;
        }
        return looked.value;
      };
      if (ENVI_EXTENSIONS.has(extension) && extension !== ".hdr") {

        const sniffed = await sniff();
        if (sniffed === null) return;
        unnamedInstrument = sniffed;
        if (!unnamedInstrument && !(await hasEnviHeader(full))) {

          const text = extension === ".dat" ? await within(opensAsText(full), left(), signal) : { value: false };
          if ("late" in text) return halt(text.late);
          if (!text.value) {
            skipped.push({ path: rel, because: `${extension} is not a readable type without a supported signature or companion ENVI header` });
            continue;
          }
        }
      }
      if (
        !READABLE.has(extension) &&
        !VIEWABLE.has(extension) &&
        !WATCHABLE.has(extension) &&
        !AUDIBLE.has(extension) &&
        !MESH_EXTENSIONS.has(extension) &&
        !ENVI_EXTENSIONS.has(extension) &&

        !INSTRUMENT.has(extension)
      ) {

        const sniffed = await sniff();
        if (sniffed === null) return;
        if (!sniffed) {

          const text = TEXT_DATA.has(extension) ? await within(opensAsText(full), left(), signal) : { value: false };
          if ("late" in text) return halt(text.late);
          if (!text.value) {
            skipped.push({ path: rel, because: `${extension || "no extension"} is not a readable type` });
            continue;
          }
        } else unnamedInstrument = true;
      }
      try {
        const measured = await within((async () => {
          const info = await stat(full);
          const held = options.hashes?.get(full);
          if (held && held.bytes === info.size && held.mtimeMs === info.mtimeMs && held.ctimeMs === info.ctimeMs) {
            return { bytes: info.size, contentHash: held.hash };
          }
          const contentHash = await hashOf(full);

          const after = await stat(full);
          if (after.size === info.size && after.mtimeMs === info.mtimeMs) {
            options.hashes?.set(full, { bytes: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, hash: contentHash });
          }
          return { bytes: info.size, contentHash };
        })(), left(), signal);
        if ("late" in measured) return halt(measured.late);
        files.push({
          path: rel,
          ...measured.value,
          ...(unnamedInstrument ? { instrument: true as const } : {}),
        });
        if (options.alreadyRead?.has(measured.value.contentHash) !== true) toRead += 1;
      } catch {
        skipped.push({ path: rel, because: "could not be read" });
      }
    }
  }

  await visit(root);
  return { files, skipped, ...(stopped ? { stopped } : {}) };
}

function considered(extension: string): boolean {
  return READABLE.has(extension) || VIEWABLE.has(extension) || WATCHABLE.has(extension) || AUDIBLE.has(extension) ||
    MESH_EXTENSIONS.has(extension) || ENVI_EXTENSIONS.has(extension) || INSTRUMENT.has(extension) || TEXT_DATA.has(extension);
}

export const TEXT_DATA: ReadonlySet<string> = new Set([".grd", ".asc", ".xyz", ".prn"]);

export async function hasEnviHeader(full: string): Promise<boolean> {
  const extension = extname(full);
  const paired = await Promise.all([full + ".hdr", full.slice(0, -extension.length) + ".hdr"]
    .map((header) => stat(header).then((info) => info.isFile()).catch(() => false)));
  return paired.some(Boolean);
}

export async function opensAsText(path: string): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(path, "r");
    const buffer = Buffer.alloc(SNIFF_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead === 0) return false;
    const head = buffer.subarray(0, bytesRead);
    if (head.includes(0)) return false;
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(head, { stream: true });
      return true;
    } catch {
      return false;
    }
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => {});
  }
}

export async function folderFingerprint(root: string, limitOrOptions: number | WalkOptions = {}): Promise<string | null> {
  const options: WalkOptions = typeof limitOrOptions === "number" ? { limit: limitOrOptions } : limitOrOptions;

  const limit = options.limit ?? FINGERPRINT_LIMIT;
  const deadline = Date.now() + (options.deadlineMs ?? LISTING_DEADLINE_MS);
  const directoryMs = options.directoryMs ?? DIRECTORY_MS;
  const left = (): number => deadline - Date.now();
  const listed = await within(stat(root), left(), options.signal).catch(() => null);
  if (listed === null || "late" in listed) return null;
  const info = listed.value;
  const digest = createHash("sha256");
  if (info.isFile()) return digest.update(`${info.size}\t${Math.round(info.mtimeMs)}`).digest("hex");
  const homeDirs = await homes();
  const seen: string[] = [];

  let short = false;
  async function visit(dir: string): Promise<void> {
    if (short || seen.length >= limit) return;
    let entries;
    try {
      const answered = await within(readdir(dir, { withFileTypes: true }), Math.min(directoryMs, left()), options.signal);
      if ("late" in answered) {
        short = true;
        return;
      }
      entries = answered.value;
    } catch {
      return;
    }
    for (const entry of entries) {
      if (seen.length >= limit) return;
      if (options.signal?.aborted || left() <= 0) {
        short = true;
        return;
      }
      if (entry.isSymbolicLink() || entry.name.startsWith(".") || LOCK_FILE.test(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && excludedDirectory(full, entry.name, homeDirs) === null) await visit(full);
        continue;
      }
      if (!entry.isFile() || SKIP_FILES.some((pattern) => pattern.test(entry.name))) continue;
      if (!considered(extname(entry.name).toLowerCase())) continue;
      const file = await within(stat(full), left(), options.signal).catch(() => null);
      if (file !== null && "late" in file) {
        short = true;
        return;
      }
      if (file) seen.push(`${relative(root, full)}\t${file.value.size}\t${Math.round(file.value.mtimeMs)}`);
    }
  }
  await visit(root);
  return digest.update(seen.sort().join("\n") + (short ? "\nincomplete" : "")).digest("hex");
}

const SNIFF_BYTES = 4096;

const SNIFF_FLOOR = 512;

async function sniffInstrument(path: string): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size < SNIFF_FLOOR) return false;
    handle = await open(path, "r");
    const buffer = Buffer.alloc(Math.min(SNIFF_BYTES, info.size));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    return readScientific(buffer.subarray(0, bytesRead)) !== null;
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => {});
  }
}

export interface Extraction {
  path: string;
  contentHash: string;

  statement: string;
}

export interface IndexPlan {

  toRead: IndexableFile[];

  unchanged: IndexableFile[];
  skipped: WalkResult["skipped"];
}

export function planIndex(walked: WalkResult, alreadyExtracted: ReadonlySet<string>): IndexPlan {
  const toRead: IndexableFile[] = [];
  const unchanged: IndexableFile[] = [];
  for (const file of walked.files) {
    (alreadyExtracted.has(file.contentHash) ? unchanged : toRead).push(file);
  }
  return { toRead, unchanged, skipped: walked.skipped };
}

export function extractionPrompt(path: string, content: string): string {
  const head = content.length > MAX_READ_BYTES ? content.slice(0, MAX_READ_BYTES) : content;
  return [
    `File: ${path}`,
    "",
    "State in one or two sentences what this file is and what it contains that someone would later",
    "want to find. Facts only — no summary of your own reasoning, no speculation about intent, and",
    "nothing you cannot point at in the text. If the file is empty or says nothing useful, reply with",
    "exactly: NOTHING.",
    "",
    "--- file ---",
    head,
    "--- end ---",
  ].join("\n");
}

export function usable(reply: string): boolean {
  const text = reply.trim();
  if (text.length < 12) return false;
  if (/^nothing\b/i.test(text)) return false;
  if (/^(i (cannot|can't|am unable)|as an ai|sorry)/i.test(text)) return false;
  return true;
}

export function itemFor(extraction: Extraction, root: string, now: () => string = () => new Date().toISOString()) {
  return {
    id: `file:${createHash("sha256").update(`${root}\u0000${extraction.path}`).digest("hex").slice(0, 24)}`,
    kind: "file" as const,
    modality: "text" as const,
    schema_uri: "urn:imbra:indexed-file:1",
    content_hash: extraction.contentHash,
    payload: { path: extraction.path, statement: extraction.statement },
    text_surface: extraction.statement,
    provenance: [{ id: `indexed:${extraction.path}` }],

    uncertainty: { basis: "claimed" },
    created_at: now(),
  };
}

export function renderIndexPlan(plan: IndexPlan): string {
  if (plan.toRead.length === 0 && plan.unchanged.length === 0) {
    return `Nothing indexable found. ${plan.skipped.length} path(s) skipped.`;
  }
  const parts = [`${plan.toRead.length} file(s) to read`];
  if (plan.unchanged.length > 0) parts.push(`${plan.unchanged.length} unchanged since last time`);
  if (plan.skipped.length > 0) parts.push(`${plan.skipped.length} skipped`);
  return parts.join(", ") + ".";
}

export function withoutMarkup(text: string): string {

  const out: string[] = [];
  let prose: string[] = [];
  let fence: string[] = [];
  let inFence = false;
  const flush = (): void => {
    if (prose.length > 0) out.push(unmark(prose.join("\n")));
    prose = [];
  };
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {

      if (inFence) {
        out.push(...fence);
        fence = [];
      } else {
        flush();
      }
      inFence = !inFence;
      continue;
    }
    if (inFence) fence.push(line);
    else prose.push(line);
  }

  if (inFence) prose.push(...fence);
  flush();
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function unlink(text: string): string {
  return text

    .replace(/!\[([^\]]*)\]\([^)\s]*(?:\s+"[^"]*")?\)/g, "$1")
    .replace(/\[([^\]]+)\]\(\s*([^)\s]*)(?:\s+"[^"]*")?\s*\)/g, (_all, label: string, target: string) =>
      /^[a-z][a-z0-9+.-]*:/i.test(target) && !/^(?:\.|\/)/.test(target) ? `${label} (${target})` : label,
    )

    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")

    .replace(/<((?:https?|mailto):[^>\s]+)>/g, "$1");
}

function unmark(text: string): string {
  return unlink(text)
    .replace(/^[ \t]*[=~^"'`#*+-]{3,}[ \t]*$/gm, "")
    .replace(/^\.\.\s+\w[\w-]*::.*$/gm, "")
    .replace(/:\w+:`([^`]*)`/g, "$1")
    .replace(/``([^`]+)``/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")

    .replace(/\*\*/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*\|\s?|\s?\|\s*$/gm, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const MARKUP = new Set([".md", ".markdown", ".mdx", ".rst", ".docx", ".pptx", ".xlsx", ".pdf"]);

export function textOf(
  buffer: Buffer,
  extension: string,
):
  | {
      basis: "decoded"; text: string; marked: string; unread: string[]; broken?: string; images?: number; pages?: string[]; placements?: ImagePlacement[];
      scanned?: number[]; readPages?: number[]; pageSizes?: Array<{ width: number; height: number }>;
    }
  | { basis: "needs_viewing"; text: ""; marked: ""; unread: string[] } {
  const lower = extension.toLowerCase();
  if (VIEWABLE.has(lower)) {
    return {
      basis: "needs_viewing",
      text: "",
      marked: "",
      unread: ["a picture, which only a vision model can read"],
    };
  }

  const strip = (value: string): string => (MARKUP.has(lower) ? withoutMarkup(value) : value);
  if (DECODABLE[lower]) {
    const decoded: Decoded = decode(buffer, lower);
    return {
      basis: "decoded",
      text: strip(decoded.text),
      marked: decoded.text,
      unread: decoded.unread,
      ...(decoded.broken !== undefined ? { broken: decoded.broken } : {}),

      ...(decoded.images !== undefined ? { images: decoded.images } : {}),

      ...(decoded.pages !== undefined ? { pages: decoded.pages } : {}),
      ...(decoded.placements !== undefined ? { placements: decoded.placements } : {}),

      ...(decoded.scanned !== undefined ? { scanned: decoded.scanned } : {}),

      ...(decoded.readPages !== undefined ? { readPages: decoded.readPages } : {}),
      ...(decoded.pageSizes !== undefined ? { pageSizes: decoded.pageSizes } : {}),
    };
  }
  const { text: raw, unread } = decodeText(buffer);
  const guard = assessGenericText(buffer, raw);
  if (!guard.safe) return { basis: "decoded", text: "", marked: "", unread: [...unread, guard.because] };
  return { basis: "decoded", text: strip(raw), marked: raw, unread };
}

function decodeText(buffer: Buffer): { text: string; unread: string[] } {
  const [a, b, c] = [buffer[0], buffer[1], buffer[2]];
  if (buffer.length >= 2 && a === 0xff && b === 0xfe) return utf16(buffer.subarray(2), false);
  if (buffer.length >= 2 && a === 0xfe && b === 0xff) return utf16(buffer.subarray(2), true);

  if (buffer.length >= 3 && a === 0xef && b === 0xbb && c === 0xbf) return utf8(buffer.subarray(3));

  const guess = unmarkedUtf16(buffer);
  if (guess !== null) return utf16(buffer, guess === "be");
  return utf8(buffer);
}

function unmarkedUtf16(buffer: Buffer): "le" | "be" | null {
  const look = Math.min(buffer.length - (buffer.length % 2), 4096);
  if (look < 16) return null;
  let evenZero = 0;
  let oddZero = 0;
  for (let i = 0; i < look; i += 2) {
    if (buffer[i] === 0) evenZero += 1;
    if (buffer[i + 1] === 0) oddZero += 1;
  }
  const pairs = look / 2;

  if (oddZero > pairs * 0.3 && evenZero <= pairs * 0.01) return "le";
  if (evenZero > pairs * 0.3 && oddZero <= pairs * 0.01) return "be";
  return null;
}

function utf16(bytes: Buffer, bigEndian: boolean): { text: string; unread: string[] } {
  const even = bytes.length - (bytes.length % 2);
  const body = bytes.subarray(0, even);
  const text = (bigEndian ? Buffer.from(body).swap16() : body).toString("utf16le");
  const unread = even === bytes.length ? [] : ["the file ends mid-character, so its last byte was not read"];
  return { text, unread };
}

function utf8(bytes: Buffer): { text: string; unread: string[] } {
  const text = bytes.toString("utf8");
  const bad = (text.match(/\ufffd/g) ?? []).length;
  return {
    text,
    unread: bad === 0
      ? []
      : [`${bad} byte${bad === 1 ? "" : "s"} in this file ${bad === 1 ? "is" : "are"} not valid UTF-8 and ` +
         "could not be read; the file may be in another encoding"],
  };
}
