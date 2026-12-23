import { createHash } from "node:crypto";
import { lstat, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, relative } from "node:path";

import type { Contribution, KnowledgeSink } from "./knowledge-write.js";
import { itemFromContribution } from "./knowledge-write.js";
import { KNOWLEDGE_EXCHANGE_SCHEMA_VERSION, validateKnowledgeDeltaProposal } from "../knowledge.js";
import { describeMesh, MESH_EXTENSIONS, MESH_FILE_LIMIT, MeshFormatError } from "./mesh-format.js";
import { describeEnviSource, ENVI_EXTENSIONS } from "./envi-source.js";
import { ResourcePreviewError } from "../gateway/resource-preview.js";
import { count } from "../plural.js";
import { cellValue, gridIn, isMostlyNumeric, numericToken, tableIn, tableOfGrid, type AsciiGrid, type TextTable } from "./numeric-text.js";
import { readSpreadsheet } from "../gateway/spreadsheet.js";
import { AUDIBLE, MARKUP, VIEWABLE, WATCHABLE, hasEnviHeader, hashOf, opensAsText, planIndex, textOf, walk, withoutMarkup, type WalkHash } from "./directory-index.js";
import { CAVEAT_OPENING, OpticalError, findOpticalBinary, legibleLines, readOptically, usableRead, type OpticalOptions } from "./optical-text.js";
import { repairText, type Confusion } from "./optical-repair.js";
import { readScientificFile, scientificExtensions, type ScientificSurface } from "./scientific-formats.js";
import { credentialRules, redactDeep, redactText } from "./sharing.js";
import { digitize, georeferenced, renderDigitization, type Digitization, type Toponym } from "./map-digitize.js";
import { footprintOf, openEarthTile } from "./earth-embedding.js";
import { appendDescription, descriptionKey, promptDigest, readDescriptions, type Description } from "./description-cache.js";
import { imageSize, tooSmallToDescribe, worthDescribing } from "./image-size.js";
import { TranscriptionFailed, TranscriptionStopped, namesToHear, transcribe, transcriberAvailable, transcriberIdentity, transcriptLimits, withVoicesNamed, type DoubtfulWord, type Heard, type HeardVoices, type VoiceName } from "./transcribe.js";
import { type Box, renderBox } from "./projection.js";
import { open } from "node:fs/promises";

const SCIENTIFIC = scientificExtensions();

async function readWindow(path: string, offset: number, length: number): Promise<Buffer> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, offset);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

import { WatchError, watchVideo, watchedText } from "./watch-video.js";
import { describeImage, DescribeError } from "./describe-image.js";
import { figurePrompt, officeFigures, pdfFigures, plainFigures, type Figure } from "./document-figures.js";
import { picturesUnread } from "./document-decode.js";
import { readPdfText, type ImagePlacement } from "./pdf-text.js";
import { VISION_MAX_SIDE } from "./image-downscale.js";
import {
  findPageRenderer, NO_PAGE_RENDERER, pagesAlreadyRead, scanDpi, scannedPagePrompt, scannedPages, SCANNED_PAGE_CHARACTERS, scansUnread,
  type PageRenderer,
} from "./pdf-scans.js";

export class IndexError extends Error {}

export const CHUNK_CHARACTERS = 1_800;

export const CHUNK_OVERLAP = 200;

export interface IndexedChunk {
  text: string;

  ordinal: number;

  heading?: string;
}

export function headingsIn(text: string): Array<{ at: number; heading: string }> {
  const found: Array<{ at: number; heading: string }> = [];
  const pattern = /^[ \t]{0,3}(#{1,6})[ \t]+(\S.*?)[ \t]*#*[ \t]*$/gm;
  for (const match of text.matchAll(pattern)) {
    const heading = (match[2] ?? "").trim();

    if (heading.length < 2 || heading.length > 120) continue;
    found.push({ at: match.index ?? 0, heading });
  }
  return found;
}

export function tableSpans(text: string): Array<{ start: number; end: number }> {
  const lines = text.split("\n");
  const starts: number[] = [];
  let offset = 0;
  for (const line of lines) { starts.push(offset); offset += line.length + 1; }
  const numeric = (line: string): boolean => {
    const tokens = line.trim().split(/\s+/).filter(Boolean);
    if (tokens.length < 2) return false;
    const numbers = tokens.filter((t) => /^[-+−]?\(?\d[\d,]*(?:\.\d+)?%?\)?$/.test(t));
    return numbers.length >= 2 && numbers.length / tokens.length >= 0.4;
  };
  const short = (line: string): boolean => line.trim() !== "" && line.trim().length <= 60;
  const spans: Array<{ start: number; end: number }> = [];
  let i = 0;
  while (i < lines.length) {
    if (!numeric(lines[i]!)) { i++; continue; }
    let last = i;
    let gap = 0;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j]!;
      if (numeric(line)) { last = j; gap = 0; continue; }
      if (!short(line) || ++gap > 3) break;
    }

    if (last === i) { i++; continue; }
    let first = i;
    for (let k = i - 1, back = 0; k >= 0 && back < 20; k--, back++) {
      const line = lines[k]!.trim();
      if (/^Table\s+\d+/i.test(line)) { first = k; break; }
      if (!short(lines[k]!)) break;
      first = k;
    }
    spans.push({ start: starts[first]!, end: starts[last]! + lines[last]!.length });
    i = last + 1;
  }
  return spans;
}

export function chunk(
  text: string,
  size = CHUNK_CHARACTERS,
  overlap = CHUNK_OVERLAP,

  withHeadings = true,
): IndexedChunk[] {
  if (size <= 0) throw new IndexError("chunk size must be positive");
  if (overlap < 0 || overlap >= size) throw new IndexError("overlap must be non-negative and smaller than the chunk");

  const trimmed = text.trim();
  if (trimmed === "") return [];

  const headings = withHeadings ? headingsIn(trimmed) : [];
  const tables = tableSpans(trimmed);

  const under = (at: number): string | undefined => {
    let held: string | undefined;
    for (const h of headings) {
      if (h.at > at) break;
      held = h.heading;
    }
    return held;
  };
  if (trimmed.length <= size) {
    const only = under(0) ?? headings[0]?.heading;
    return [{ text: trimmed, ordinal: 0, ...(only ? { heading: only } : {}) }];
  }

  const chunks: IndexedChunk[] = [];
  let at = 0;
  while (at < trimmed.length) {
    let end = Math.min(at + size, trimmed.length);
    if (end < trimmed.length) {

      const window = trimmed.slice(at, end);
      const boundary = Math.max(
        window.lastIndexOf("\n\n"),
        window.lastIndexOf(". "),
        window.lastIndexOf("\n"),
      );
      if (boundary > size * 0.5) end = at + boundary + 1;

      const table = tables.find((span) => span.start < end && end < span.end && span.start >= at);
      if (table) {
        if (table.end - at <= size * 1.5) end = Math.min(trimmed.length, table.end + 1);
        else if (table.start - at >= size * 0.3) end = table.start;
      }
    }

    const heading = under(at);
    chunks.push({
      text: trimmed.slice(at, end).trim(),
      ordinal: chunks.length,
      ...(heading ? { heading } : {}),
    });
    if (end >= trimmed.length) break;

    const back = Math.max(0, end - overlap);
    const space = trimmed.indexOf(" ", back);
    const resume = space > back && space < end ? space + 1 : back;

    at = resume > at ? resume : end;
  }
  return chunks.filter((c) => c.text !== "");
}

export const DECODER_REVISION = 23;

export type Reader = "text" | "recognized" | "instrument" | "described" | "watched" | "figure" | "heard" | "conversation";

export const READER_REVISIONS: Readonly<Record<Reader, { revision: number; since: number }>> = {
  text: { revision: DECODER_REVISION, since: DECODER_REVISION },

  recognized: { revision: 15, since: 15 },

  instrument: { revision: 16, since: 16 },

  described: { revision: 15, since: 1 },
  watched: { revision: 14, since: 1 },

  figure: { revision: 16, since: 16 },

  heard: { revision: 17, since: 17 },
  conversation: { revision: 14, since: 1 },
};

export function readerOf(item: { modality?: unknown; payload?: unknown }): Reader {
  const payload = (item.payload ?? {}) as { basis?: unknown; figure?: unknown; format?: unknown; harness?: unknown; exchange?: unknown };
  if (typeof payload.harness === "string" && typeof payload.exchange === "number") return "conversation";
  if (payload.basis === "recognized") return "recognized";
  if (payload.basis === "described") {
    if (item.modality === "audio") return "heard";
    if (item.modality === "video") return "watched";
    return typeof payload.figure === "string" ? "figure" : "described";
  }
  return typeof payload.format === "string" ? "instrument" : "text";
}

export function isCurrentReading(id: string, reader: Reader): boolean {
  const revision = revisionOf(id);
  return revision >= READER_REVISIONS[reader].since && revision <= READER_REVISIONS[reader].revision;
}

export function isStaleReading(id: string, reader: Reader): boolean {
  return revisionOf(id) < READER_REVISIONS[reader].since;
}

export interface KnownNothing {
  contentHash: string;
  kind: "empty" | "unreadable" | "unseen";
  because?: string;
  pages?: { blank: number[]; unseen: number[] };
}
export interface NothingRead extends KnownNothing { path: string }

export function readersKey(language: string = DEFAULT_OCR_LANGUAGE): string {
  return `${Object.entries(READER_REVISIONS).map(([reader, { revision }]) => `${reader}${revision}`).join(".")}:${language}`;
}

export function heavyToRead(extension: string): boolean {
  const lower = extension.toLowerCase();
  return VIEWABLE.has(lower) || AUDIBLE.has(lower) || WATCHABLE.has(lower);
}

export function isHandCorrection(id: string): boolean {
  return id.startsWith("corrected:");
}

export function readingSlot(id: string): string {
  return id.replace(/~\d+(?=#)/, "").replace(/#r\d+(?=\.)/, "#r");
}

export const BY_HAND = "runtime:operator";

export interface Retirements {

  byHand: ReadonlySet<string>;

  lost: ReadonlySet<string>;
}

export function retirementsOf(
  items: ReadonlyArray<{ id?: unknown; payload?: unknown }>,
  deltas: ReadonlyArray<{ produced_by?: unknown; add_items?: ReadonlyArray<{ payload?: unknown }>; supersede_item_ids?: readonly string[] }>,
): Retirements {
  const byHand = new Set<string>();
  const lost = new Set<string>();
  for (const delta of deltas) if (delta.produced_by === BY_HAND) for (const id of delta.supersede_item_ids ?? []) byHand.add(id);
  if (byHand.size === 0) return { byHand, lost };
  const bytesOf = (payload: unknown): string | undefined => {
    const hash = (payload as { content_hash?: unknown } | undefined)?.content_hash;
    return typeof hash === "string" ? hash : undefined;
  };
  const touched = new Set<string>();
  for (const item of items) {
    const hash = bytesOf(item.payload);
    if (typeof item.id === "string" && hash !== undefined && byHand.has(item.id)) touched.add(hash);
  }
  const bytes = new Map<string, string>();
  for (const item of items) {
    const hash = bytesOf(item.payload);
    if (typeof item.id === "string" && hash !== undefined && touched.has(hash)) bytes.set(item.id, hash);
  }
  for (const delta of deltas) {
    if (delta.produced_by === BY_HAND || (delta.supersede_item_ids ?? []).length === 0) continue;
    const replacing = new Set((delta.add_items ?? []).flatMap((item) => bytesOf(item.payload) ?? []));
    for (const id of delta.supersede_item_ids ?? []) {
      const held = bytes.get(id);
      if (held !== undefined && !byHand.has(id) && !replacing.has(held)) lost.add(id);
    }
  }
  return { byHand, lost };
}

function settledByHand(passages: Iterable<{ id: string; contentHash?: string; byHand?: boolean; lost?: boolean }>): Set<string> {
  const slots = new Map<string, Set<string>>();
  const lost: Array<{ id: string; contentHash: string }> = [];
  for (const passage of passages) {
    if (passage.contentHash === undefined) continue;
    if (passage.lost) lost.push({ id: passage.id, contentHash: passage.contentHash });
    if (!passage.byHand) continue;
    const bySlot = slots.get(passage.contentHash) ?? new Set<string>();
    bySlot.add(readingSlot(passage.id));
    slots.set(passage.contentHash, bySlot);
  }
  for (const passage of lost) {
    if (!slots.get(passage.contentHash)?.has(readingSlot(passage.id))) slots.delete(passage.contentHash);
  }
  return new Set(slots.keys());
}

export const DEFAULT_OCR_LANGUAGE = "eng";

export function hearingToken(identity: string | null | undefined): string {
  const repo = speechRepo(identity);
  return repo === null ? "" : `h${createHash("sha256").update(repo).digest("hex").slice(0, 8)}`;
}

export function speechRepo(identity: string | null | undefined): string | null {
  const trimmed = (identity ?? "").trim();

  if (trimmed === "" || trimmed === "the nominated speech backend") return null;
  return trimmed.split("@")[0]!;
}

export function hearingOf(id: string): string {
  const match = /#(?:r\d+\.)?(h[0-9a-f]{8})\.\d+$/.exec(id);
  return match ? match[1]! : "";
}

export function chunkId(
  contentHash: string,
  ordinal: number,
  revision = DECODER_REVISION,
  language?: string,

  hearing?: string,

  form?: string,
): string {

  const suffix = revision > 1 ? `r${revision}.` : "";

  const tongue = language && language !== DEFAULT_OCR_LANGUAGE ? `${language}.` : "";
  const heard = hearing ? `${hearing}.` : "";
  const shaped = form ? `${form}.` : "";
  return `file:${contentHash.slice(0, 24)}#${suffix}${tongue}${heard}${shaped}${ordinal}`;
}

export const TABLE_FORM = "t";

export function formOf(id: string): string {
  const match = /#(?:r\d+\.)?(?:[a-z]{3}(?:_[a-z]{2,8})?(?:\+[a-z]{3}(?:_[a-z]{2,8})?)*\.)?(?:h[0-9a-f]{8}\.)?([a-z])\.\d+$/.exec(id);
  return match ? match[1]! : "";
}

export function languageOf(id: string): string {
  const match = /#(?:r\d+\.)?([a-z]{3}(?:_[a-z]{2,8})?(?:\+[a-z]{3}(?:_[a-z]{2,8})?)*)\.\d+$/.exec(id);
  return match ? match[1]! : DEFAULT_OCR_LANGUAGE;
}

export const JSON_FORM = "j";

export const JSON_EXTENSIONS: ReadonlySet<string> = new Set([".json", ".geojson"]);

const JSON_PROSE_CHARS = 120;
const JSON_PROSE_CAP = 1_500;
const JSON_LINES = 80;

const JSON_ITEMS_SAID = 10;

function parseJson(text: string): { value: unknown; commented: boolean } | null {
  try {
    return { value: JSON.parse(text), commented: false };
  } catch {

  }

  const outsideStrings = (input: string, keep: (at: number) => { write: string; skip: number }): string => {
    let out = "";
    for (let i = 0; i < input.length; i++) {
      const c = input[i]!;
      if (c === '"') {
        let end = i + 1;
        while (end < input.length && input[end] !== '"') end += input[end] === "\\" ? 2 : 1;
        out += input.slice(i, end + 1);
        i = end;
        continue;
      }
      const kept = keep(i);
      out += kept.write;
      i += kept.skip;
    }
    return out;
  };
  const uncommented = outsideStrings(text, (i) => {
    if (text.startsWith("//", i)) {
      const end = text.indexOf("\n", i);
      return { write: "\n", skip: (end < 0 ? text.length : end) - i };
    }
    if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      return { write: " ", skip: (end < 0 ? text.length : end + 2) - i - 1 };
    }
    return { write: text[i]!, skip: 0 };
  });
  const tidied = outsideStrings(uncommented, (i) =>
    uncommented[i] === "," && /^\s*[}\]]/.test(uncommented.slice(i + 1, i + 1 + 200)) ? { write: "", skip: 0 } : { write: uncommented[i]!, skip: 0 },
  );
  try {

    return { value: JSON.parse(tidied), commented: uncommented !== text };
  } catch {
    return null;
  }
}

export function jsonContributions(path: string, contentHash: string, text: string, root: string): Contribution[] | null {
  const parsed = parseJson(text);
  if (parsed === null) return null;
  const value = parsed.value;
  const lines: string[] = [];
  let omitted = 0;

  let whole = true;
  const say = (line: string): void => {
    if (lines.length < JSON_LINES) lines.push(line);
    else omitted += 1;
  };
  const cut = (said: string, cap: number): string => {
    if (said.length <= cap) return said;
    whole = false;
    return `${said.slice(0, cap)} …`;
  };
  const scalar = (v: unknown): string => (typeof v === "string" ? cut(v, JSON_PROSE_CAP) : JSON.stringify(v));

  const fields = (item: Record<string, unknown>): string =>
    cut(Object.entries(item).map(([key, v]) => `${key} ${typeof v === "string" ? v : JSON.stringify(v)}`).join(", "), 400);
  const list = (items: unknown[], at: string): void => {
    const objects = items.filter((item): item is Record<string, unknown> => item !== null && typeof item === "object" && !Array.isArray(item));
    const strings = items.filter((item): item is string => typeof item === "string");
    const numbers = items.filter((item): item is number => typeof item === "number" && Number.isFinite(item));

    const short = items.length <= JSON_ITEMS_SAID;
    if (!short) whole = false;
    if (items.length === 0) {
      say(`${at}: an empty list.`);
    } else if (objects.length === items.length) {
      const keys = new Map<string, number>();
      for (const item of objects) for (const key of Object.keys(item)) keys.set(key, (keys.get(key) ?? 0) + 1);
      const shared = [...keys.entries()].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([key]) => key);
      say(`${at}: a list of ${count(items.length, "object")}, with keys ${shared.join(", ")}${keys.size > 14 ? ` and ${keys.size - 14} more` : ""}.`);
      if (short) {
        objects.forEach((item, index) => say(`  ${index + 1}. ${fields(item)}`));
        return;
      }
      for (const key of shared) {
        const values = objects.map((item) => item[key]).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
        if (values.length >= 2) say(`  ${key} runs from ${Math.min(...values)} to ${Math.max(...values)}.`);
      }
      say(`  first: ${fields(objects[0]!)}`);
    } else if (numbers.length === items.length) {
      say(short ? `${at}: ${numbers.join(", ")}` : `${at}: a list of ${count(items.length, "number")} from ${Math.min(...numbers)} to ${Math.max(...numbers)}.`);
    } else if (strings.length === items.length && strings.some((s) => s.length > JSON_PROSE_CHARS)) {

      say(`${at}: a list of ${count(items.length, "text")}:`);
      strings.slice(0, JSON_ITEMS_SAID).forEach((text, index) => say(`  ${index + 1}. ${scalar(text)}`));
      if (!short) say(`  … and ${count(strings.length - JSON_ITEMS_SAID, "more")}.`);
    } else if (strings.length === items.length) {
      say(short ? `${at}: ${strings.join("; ")}` : `${at}: a list of ${count(items.length, "text")}: ${strings.slice(0, JSON_ITEMS_SAID).join("; ")}; …`);
    } else if (short) {
      say(`${at}: a list of ${count(items.length, "item")}:`);
      items.forEach((item, index) => say(`  ${index + 1}. ${cut(JSON.stringify(item), 200)}`));
    } else {
      say(`${at}: a list of ${count(items.length, "item")}, first ${cut(JSON.stringify(items[0]), 200)}`);
    }
  };
  const walk = (v: unknown, at: string, depth: number): void => {
    if (Array.isArray(v)) return list(v, at || "the document");
    if (v === null || typeof v !== "object") return say(`${at || "value"}: ${scalar(v)}`);
    const entries = Object.entries(v as Record<string, unknown>);
    if (entries.length === 0 && at !== "") return say(`${at}: an empty object.`);
    if (depth >= 3) {
      whole = false;
      say(`${at}: an object with keys ${entries.slice(0, 12).map(([key]) => key).join(", ")}${entries.length > 12 ? ", …" : ""}`);
      return;
    }
    for (const [key, child] of entries) walk(child, at ? `${at}.${key}` : key, depth + 1);
  };
  const shape = Array.isArray(value)
    ? `a JSON list of ${count(value.length, "item")}`
    : value !== null && typeof value === "object"
      ? `a JSON object with ${count(Object.keys(value as object).length, "key")}`
      : "a JSON value";
  walk(value, "", 0);
  if (omitted > 0) whole = false;
  const said = [
    `${basename(path)}: ${shape}, ${count(text.length, "character")}${parsed.commented ? ", read with its comments set aside" : ""}.`,
    ...lines,
    ...(omitted > 0 ? [`… and ${count(omitted, "more field")}.`] : []),
    ...(whole ? [] : ["The rest is in the file; a tool opens it in full."]),
  ].join("\n");
  return chunk(said).map((piece) => ({
    id: chunkId(contentHash, piece.ordinal, READER_REVISIONS.text.revision, undefined, undefined, JSON_FORM),
    kind: "document" as const,
    modality: "structured" as const,
    text: piece.text,
    payload: { path, root, passage: piece.ordinal, content_hash: contentHash, basis: "decoded", json: { characters: text.length, whole } },
    uncertainty: {
      basis: "decoded",
      limits: whole
        ? "Every field of the document read from its bytes and said as it is written; its punctuation is not in the stored text."
        : "A description of the document read from its bytes: scalar fields and prose are verbatim, a short list is said item by " +
          "item and a long one is counted and its first item quoted, and the rest is in the file.",
    },
  }));
}

export const TABLE_EXTENSIONS: ReadonlySet<string> = new Set([".txt", ".csv", ".tsv", ".dat", ".asc", ".xyz", ".prn"]);

const DECLARED_TABLES: ReadonlySet<string> = new Set([".csv", ".tsv", ".prn"]);

const TABLE_COLUMNS_SUMMARISED = 12;

const TABLE_ROWS_SAID = 12;
const TABLE_ROWS_SAID_CHARS = 1_200;

export const TABLE_ROWS_KEPT = 200;

const TABLE_COLUMNS_KEPT = 40;
const TABLE_CELL_CHARS = 80;

export function declaredColumns(above: readonly string[], width: number): string[] | null {
  if (width < 4 || !above.some((line) => /^dTect\b/i.test(line)) || !above.some((line) => /^PickSet\b/i.test(line))) return null;
  const setting = (name: string): string =>
    above.find((line) => line.toLowerCase().startsWith(`${name.toLowerCase()}:`))?.slice(name.length + 1).trim() ?? "";
  const time = /^yes$/i.test(setting("Z Is Time"));
  const velocity = /^yes$/i.test(setting("Is Velocity")) ? `${setting("Velocity Type") || "the pick's"} velocity` : "";
  return Array.from({ length: width }, (_, column) =>
    column === 0 ? "x" : column === 1 ? "y" : column === 2 ? (time ? "two-way time (s)" : "z")
      : column === 3 && velocity ? velocity : `value ${column - (velocity ? 3 : 2)}`);
}

export function tableContributions(
  path: string,
  contentHash: string,
  table: TextTable,
  root: string,

  sheet?: { name: string; from: number },
): Contribution[] {
  const from = sheet?.from ?? 0;
  const where = sheet ? `${basename(path)}, sheet ${sheet.name}` : basename(path);
  const declared = table.header === null ? declaredColumns(table.above, table.width) : null;
  const names = Array.from({ length: table.width }, (_, column) => table.header?.[column]?.trim() || declared?.[column] || `column ${column + 1}`);
  const cellsIn = (column: number): string[] => table.rows.map((row) => row.cells[column] ?? "").filter((cell) => cell !== "");
  const numeric = names.map((_, column) => {
    const filled = cellsIn(column);
    return filled.length > 0 && filled.filter(numericToken).length / filled.length >= 0.6;
  });
  const onlyNumbers = numeric.every(Boolean);
  const named = table.header !== null && names.some((_, column) => !numeric[column] && cellsIn(column).length > 0);
  const described = names.slice(0, TABLE_COLUMNS_SUMMARISED).map((name, column) => {
    const filled = cellsIn(column);
    if (filled.length === 0) return `${name}: empty`;

    const some = filled.length < table.rows.length ? ` (in ${filled.length} of ${count(table.rows.length, "row")})` : "";

    if (numeric[column] && filled.every((cell) => Math.abs(cellValue(cell, table.delimiter)) >= 1e30)) return `${name}: 1e30 throughout, the exporter's mark for "undefined"`;
    if (numeric[column]) {
      let low = Infinity, high = -Infinity;
      for (const cell of filled) {
        const value = cellValue(cell, table.delimiter);
        if (!Number.isFinite(value)) continue;
        if (value < low) low = value;
        if (value > high) high = value;
      }
      if (Number.isFinite(low)) return `${name}: ${low === high ? low : `${low} to ${high}`}${some}`;
    }
    const distinct = [...new Set(filled)];
    return `${name}: ${distinct.slice(0, 5).map((cell) => cell.slice(0, 40)).join(", ")}${distinct.length > 5 ? ` and ${distinct.length - 5} more` : ""}${some}`;
  });
  const clip = (cell: string, most: number): string => (cell.length > most ? `${cell.slice(0, most)} …` : cell);
  const verbatim = (row: TextTable["rows"][number]): string => clip((row.text ?? row.cells.join("\t")).trim(), 300);

  const meaningful = table.above.filter((line) => !/^[\s!#*=_~.;:|-]*$/.test(line) && !/^[^:]{1,60}:\s*$/.test(line));
  const preamble = meaningful.length <= 8 ? meaningful : [...meaningful.slice(0, 2), "…", ...meaningful.slice(-6)];
  const kept = table.rows.slice(0, TABLE_ROWS_KEPT);

  const rowSaid = (row: TextTable["rows"][number]): string | null => {
    const cells = row.cells.map((cell, column) => (cell === "" ? null : `${names[column]} ${cell}`)).filter((cell) => cell !== null);
    if (cells.length < 2) return null;
    const blank = names.filter((_, column) => (row.cells[column] ?? "") === "");
    const empty = blank.length === 0 ? ""
      : `; ${blank.length > 8 ? `${blank.slice(0, 8).join(", ")} and ${blank.length - 8} more` : blank.length === 1 ? blank[0] : `${blank.slice(0, -1).join(", ")} and ${blank[blank.length - 1]}`} ${blank.length === 1 ? "is" : "are"} empty`;
    return `${cells.join(", ")}${empty}`;
  };

  const inline = named && table.rows.length <= TABLE_ROWS_SAID ? table.rows.map(rowSaid).filter((row): row is string => row !== null) : [];
  const whole = inline.length > 0 && inline.join("; ").length <= TABLE_ROWS_SAID_CHARS;
  const said = [
    `${where}: a table${onlyNumbers ? " of numbers" : ""}, ${count(table.rows.length, "row")} of ${count(table.width, "column")}` +
      `${table.header ? `: ${names.slice(0, TABLE_COLUMNS_SUMMARISED).join(", ")}${table.width > TABLE_COLUMNS_SUMMARISED ? ", …" : ""}` : ""}` +
      `${table.others ? `, and ${count(table.others, "line")} of another length` : ""}.`,
    ...(preamble.length > 0 ? [`Above the rows: ${preamble.map((line) => clip(line, 200)).join(" / ")}`] : []),
    `Columns — ${described.join("; ")}${table.width > TABLE_COLUMNS_SUMMARISED ? `; and ${table.width - TABLE_COLUMNS_SUMMARISED} more` : ""}.`,
    ...(named
      ? [whole
          ? `Rows — ${inline.join("; ")}.`
          : table.rows.length > TABLE_ROWS_KEPT
            ? `Its first ${TABLE_ROWS_KEPT} rows are stored one by one; the other ${table.rows.length - TABLE_ROWS_KEPT} are in the file.`
            : `Each row is stored on its own as well.`]
      : [
          `First rows:\n${table.rows.slice(0, 3).map(verbatim).join("\n")}`,
          ...(table.rows.length > 3 ? [`Last row:\n${verbatim(table.rows[table.rows.length - 1]!)}`] : []),
          "The rows are in the file; a tool opens it in full.",
        ]),
  ].join("\n");
  const summary: Contribution = {
    id: chunkId(contentHash, from, READER_REVISIONS.text.revision, undefined, undefined, TABLE_FORM),
    kind: "document" as const,
    modality: "text" as const,
    text: said,
    payload: {
      path, root, passage: from, content_hash: contentHash, basis: "decoded",
      ...(sheet ? { sheet: sheet.name } : {}),
      table: {
        columns: names.slice(0, TABLE_COLUMNS_KEPT).map((name) => clip(name, TABLE_CELL_CHARS)),
        rows: kept.map((row) => row.cells.slice(0, TABLE_COLUMNS_KEPT).map((cell) => clip(cell, TABLE_CELL_CHARS))),
        total_rows: table.rows.length,
        total_columns: table.width,
      },
    },
    uncertainty: {
      basis: "decoded",
      limits: named
        ? `A description of the table read from its bytes: its columns are named and summed up${whole ? ", its rows said in full," : ""} and its rows are stored ` +
          `one by one beside it${table.rows.length > TABLE_ROWS_KEPT ? `, the first ${TABLE_ROWS_KEPT} of them; the rest are in the file` : ""}.`
        : "A description of the table read from its bytes: the first and last rows are verbatim, the shape and ranges are counted, and the other rows are in the file.",
    },
  };
  if (!named) return [summary];
  const rows = kept.map((row, index): Contribution | null => {

    const sentence = rowSaid(row);
    if (sentence === null) return null;
    return {
      id: chunkId(contentHash, from + 1 + index, READER_REVISIONS.text.revision, undefined, undefined, TABLE_FORM),
      kind: "document" as const,
      modality: "text" as const,
      text: clip(`${where}, ${sheet ? "row" : "line"} ${row.line}: ${sentence}.`, 600),
      payload: {
        path, root, passage: from + 1 + index, content_hash: contentHash, basis: "decoded",
        row: index + 1,
        ...(sheet ? { sheet: sheet.name, sheet_row: row.line } : { line: row.line }),
      },
      uncertainty: { basis: "decoded", limits: "One row of the table, each cell named by its column, read from the file's bytes." },
    };
  });
  return [summary, ...rows.filter((row): row is Contribution => row !== null)];
}

export const GRID_FORM = "g";

const GRID_EXTENSIONS: ReadonlySet<string> = new Set([".grd", ".asc"]);

export function gridContributions(path: string, contentHash: string, grid: AsciiGrid, root: string): Contribution[] {
  const expected = grid.columns * grid.rows;
  const said = [
    `${basename(path)}: ${/^[AEIOU]/.test(grid.format) ? "an" : "a"} ${grid.format} of ${grid.columns} by ${grid.rows} nodes, ${count(expected, "node")} in all.`,
    `x runs from ${grid.x.from} to ${grid.x.to} and y from ${grid.y.from} to ${grid.y.to}` +
      `${grid.format === "ESRI ASCII grid" ? " (the grid's edges)" : ""}, ${grid.x.step} apart in x and ${grid.y.step} in y.`,
    grid.values === null
      ? "Every node is blank."
      : `Its values run from ${grid.values.low} to ${grid.values.high}` +
        (grid.stated === undefined
          ? "."
          : grid.stated.low === grid.values.low && grid.stated.high === grid.values.high
            ? ", as its header says."
            : `; its header says ${grid.stated.low} to ${grid.stated.high}.`),
    grid.blank === 0
      ? "No node is blank."
      : `${grid.blank} of its ${count(grid.nodes, "node")} ${grid.blank === 1 ? "is" : "are"} blank${grid.blankMarker ? ` (${grid.blankMarker})` : ""}.`,
    ...(grid.nodes !== expected ? [`The file holds ${count(grid.nodes, "value")} where its header promises ${expected}.`] : []),
    "The nodes are in the file; a tool opens it in full.",
  ].join("\n");
  return [{
    id: chunkId(contentHash, 0, READER_REVISIONS.text.revision, undefined, undefined, GRID_FORM),
    kind: "document" as const,
    modality: "structured" as const,
    text: said,
    payload: { path, root, passage: 0, content_hash: contentHash, basis: "decoded", grid },
    uncertainty: {
      basis: "decoded",
      limits: "A description of the grid read from its bytes: the size, extent and spacing are its header's, the value range and blank " +
        "nodes are counted over every node, and the nodes are in the file.",
    },
  }];
}

export const CODE_FORM = "c";

export const CODE_LANGUAGES: Readonly<Record<string, string>> = {
  ".ts": "TypeScript", ".tsx": "TypeScript", ".mts": "TypeScript", ".cts": "TypeScript",
  ".js": "JavaScript", ".jsx": "JavaScript", ".mjs": "JavaScript", ".cjs": "JavaScript",
  ".py": "Python", ".rs": "Rust", ".go": "Go", ".java": "Java", ".kt": "Kotlin", ".scala": "Scala",
  ".cs": "C#", ".swift": "Swift", ".c": "C", ".h": "C", ".cpp": "C++", ".cc": "C++", ".hpp": "C++",
  ".rb": "Ruby", ".php": "PHP", ".lua": "Lua", ".jl": "Julia", ".pl": "Perl", ".r": "R",
  ".sh": "shell", ".bash": "shell", ".zsh": "shell", ".ps1": "PowerShell", ".sql": "SQL",
};

const CODE_HEAD_LINES = 40;
const CODE_HEAD_CHARS = 1_200;

const CODE_NAMES_SAID = 40;
const CODE_NAMES_KEPT = 200;

export function topLevelNames(text: string, extension: string): Array<{ kind: string; name: string; line: number }> {
  const language = CODE_LANGUAGES[extension];
  const patterns: RegExp[] = [
    /^(?:(?:export|default|declare|public|private|protected|internal|static|final|abstract|sealed|async|pub(?:\([^)]*\))?|open|local|unsafe|data|inline)\s+)*(class|struct|enum|interface|trait|protocol|extension|object|module|namespace|union|function\*?|func|fun|fn|def|sub|macro|type|mod|record|actor)\s+([A-Za-z_$][\w$.:-]*)/,
  ];
  if (language === "TypeScript" || language === "JavaScript") patterns.push(/^(?:export\s+)?(?:declare\s+)?(const|let|var)\s+([A-Za-z_$][\w$]*)/);
  if (language === "Python") patterns.push(/^([A-Z][A-Z0-9_]*)\s*(?::[^=]+)?=(?!=)/);
  if (language === "Go") patterns.push(/^(var|const)\s+([A-Za-z_]\w*)/, /^(func)\s+\([^)]*\)\s*([A-Za-z_]\w*)/);
  if (language === "Rust") patterns.push(/^(?:pub(?:\([^)]*\))?\s+)?(const|static)\s+([A-Za-z_]\w*)/, /^(impl)(?:<[^>]*>)?\s+([\w:]+(?:<[^>]*>)?(?:\s+for\s+[\w:]+)?)/);
  if (language === "shell") patterns.push(/^()([A-Za-z_][\w-]*)\s*\(\)/);
  if (language === "C" || language === "C++") patterns.push(/^#define\s+()([A-Za-z_]\w*)/, /^typedef\s+(struct|enum|union)?[^;]*?\b([A-Za-z_]\w*)\s*;/);
  if (language === "SQL") patterns.push(/^\s*create\s+(?:or\s+replace\s+)?(?:temp(?:orary)?\s+)?(table|view|materialized\s+view|function|procedure|unique\s+index|index|trigger|type|schema)\s+(?:if\s+not\s+exists\s+)?([\w."[\]]+)/i);
  const kindOf = (word: string, pattern: RegExp): string => {
    const lower = word.toLowerCase().replace(/\*$/, "").replace(/\s+/g, " ");
    if (["function", "func", "fun", "fn", "def", "sub"].includes(lower)) return "function";
    if (lower === "const" || lower === "static") return "constant";
    if (lower === "let" || lower === "var") return "variable";
    if (lower === "mod") return "module";

    if (lower === "") return pattern.source.startsWith("^#define") ? "macro" : pattern.source.startsWith("^typedef") ? "type" : "function";
    return lower;
  };
  const found: Array<{ kind: string; name: string; line: number }> = [];
  const seen = new Set<string>();
  text.split(/\r?\n/).forEach((line, index) => {
    for (const pattern of patterns) {
      const match = pattern.exec(line);
      if (!match) continue;

      const [kind, written] = match.length === 2 ? ["constant", match[1]!] : [kindOf(match[1] ?? "", pattern), match[2]!];

      const name = written.replace(/[:.-]+$/, "");
      const key = `${kind} ${name}`;
      if (!seen.has(key)) found.push({ kind, name, line: index + 1 });
      seen.add(key);
      break;
    }
  });
  return found;
}

export function codeContributions(path: string, contentHash: string, text: string, root: string, extension: string): Contribution[] {
  const language = CODE_LANGUAGES[extension] ?? "source";
  const lines = text.split(/\r?\n/);
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === "") lines.pop();
  if (lines.length === 0) return [];
  const names = topLevelNames(text, extension);

  const shebang = lines[0]!.startsWith("#!") ? 1 : 0;
  const comment = /^\s*(?:\/\/|#|\/\*|\*|--|;)/;
  let from = shebang;
  while (from < lines.length && (comment.test(lines[from]!) || lines[from]!.trim() === "")) from += 1;
  const licence = from > shebang && /copyright|licen[cs]e|spdx/i.test(lines.slice(shebang, from).join("\n"));
  if (!licence) from = shebang;
  const opening = [...lines.slice(0, shebang), ...lines.slice(from)];
  const head: string[] = [];
  let size = 0;
  for (const line of opening.slice(0, CODE_HEAD_LINES)) {
    if (head.length > 0 && size + line.length + 1 > CODE_HEAD_CHARS) break;
    head.push(line.length > CODE_HEAD_CHARS ? `${line.slice(0, CODE_HEAD_CHARS)} …` : line);
    size += line.length + 1;
  }

  const shown = head.length === opening.length && !opening.some((line) => line.length > CODE_HEAD_CHARS);
  const whole = shown && !licence;
  const listed = names.slice(0, CODE_NAMES_SAID).map((each) => `${each.kind} ${each.name}`);
  const said = [
    `${basename(path)}: ${language} source, ${count(lines.length, "line")}.`,
    names.length === 0
      ? "It declares no names at the top level that this reads."
      : `It declares ${count(names.length, "name")} at the top level: ${listed.join(", ")}${names.length > CODE_NAMES_SAID ? `, and ${names.length - CODE_NAMES_SAID} more` : ""}.`,
    `${licence ? "After its licence header it" : "It"} opens:`,
    head.join("\n"),
    whole ? "That is the whole file." : shown ? "That is all of it but the licence header." : "The rest is in the file; a tool opens it in full.",
  ].join("\n");
  return [{
    id: chunkId(contentHash, 0, READER_REVISIONS.text.revision, undefined, undefined, CODE_FORM),
    kind: "document" as const,
    modality: "text" as const,
    text: said,
    payload: {
      path, root, passage: 0, content_hash: contentHash, basis: "decoded",
      code: { language, lines: lines.length, names: names.slice(0, CODE_NAMES_KEPT) },
    },
    uncertainty: {
      basis: "decoded",
      limits: whole
        ? "The whole source file, as it is written, under a line saying what it declares."
        : "A description of the source file read from its bytes: its language, the names it declares at the top level, and its " +
          "opening lines as they are written; the rest is in the file.",
    },
  }];
}

export function workbookContributions(
  path: string,
  contentHash: string,
  bytes: Buffer,
  root: string,
): { pieces: Contribution[]; unread: string[] } | null {
  let sheets: ReturnType<typeof readSpreadsheet>["sheets"];
  try {
    sheets = readSpreadsheet(bytes).sheets;
  } catch {
    return null;
  }
  const pieces: Contribution[] = [];
  const unread: string[] = [];
  const prose: string[] = [];
  for (const sheet of sheets) {
    if (sheet.truncated) {
      unread.push(`sheet ${sheet.name} has ${count(sheet.total_rows ?? sheet.rows, "row")} and ${count(sheet.total_columns ?? sheet.columns, "column")}; ` +
        `the first ${count(sheet.rows, "row")} and ${count(sheet.columns, "column")} were read`);
    }
    const table = tableOfGrid(sheet.cells);
    if (table === null) {
      const lines = sheet.cells.map((row) => row.filter((cell) => cell.trim() !== "").join("\t")).filter((line) => line !== "");
      if (lines.length > 0) prose.push([`## ${sheet.name}`, ...lines].join("\n"));
      continue;
    }
    pieces.push(...tableContributions(path, contentHash, table, root, { name: sheet.name, from: pieces.length }));
  }
  if (prose.length > 0) pieces.push(...contributionsFor(path, contentHash, prose.join("\n\n"), root, true));
  return { pieces, unread };
}

export function contributionsFor(
  path: string,
  contentHash: string,

  text: string,
  root: string,

  markup = true,
): Contribution[] {

  return chunk(text, CHUNK_CHARACTERS, CHUNK_OVERLAP, markup).map((piece) => ({
    id: chunkId(contentHash, piece.ordinal, READER_REVISIONS.text.revision),
    kind: "document" as const,
    modality: "text" as const,
    text: markup ? withoutMarkup(piece.text) : piece.text,
    payload: {
      path,
      root,
      passage: piece.ordinal,
      content_hash: contentHash,

      ...(piece.heading ? { heading: (markup ? withoutMarkup(piece.heading) : piece.heading).trim() } : {}),

      basis: "decoded",
    },

    uncertainty: markup
      ? {
          basis: "decoded",
          limits:
            "The prose as it renders, with the markup removed — headings, emphasis and code fences are " +
            "not in the stored text. Quotable as a sentence, not byte for byte.",
        }
      : { basis: "decoded" },
  }));
}

export function describedContributions(
  path: string,
  contentHash: string,
  text: string,
  model: string,
  root: string,

  from = 0,
): Contribution[] {
  return chunk(withoutMarkup(text)).map((piece) => ({
    id: chunkId(contentHash, from + piece.ordinal, READER_REVISIONS.described.revision),
    kind: "document" as const,
    modality: "image" as const,
    text: piece.text,
    payload: {
      path,
      root,
      passage: from + piece.ordinal,
      content_hash: contentHash,
      basis: "described",
      described_by: model,
    },
    uncertainty: { basis: "described", described_by: model },
  }));
}

export function figureContributions(
  path: string,
  contentHash: string,
  figure: { id: string; slide: number | null; page: number | null; mediaType: string },
  description: string,
  model: string,
  root: string,
  from: number,
): Contribution[] {
  return chunk(withoutMarkup(description)).map((piece) => ({
    id: chunkId(contentHash, from + piece.ordinal, READER_REVISIONS.figure.revision),
    kind: "document" as const,
    modality: "image" as const,
    text: piece.text,
    payload: {
      path,
      root,
      passage: from + piece.ordinal,
      content_hash: contentHash,
      basis: "described",
      described_by: model,

      figure: figure.id,
      figure_media_type: figure.mediaType,
      ...(figure.slide !== null ? { slide: figure.slide } : {}),
      ...(figure.page !== null ? { page: figure.page } : {}),
    },
    uncertainty: { basis: "described", described_by: model, of: "a figure inside a document" },
  }));
}

export function recognizedContributions(
  path: string,
  contentHash: string,
  read: { text: string; confidence: number; engine: string; limits: string },
  root: string,
  language?: string,
): Contribution[] {

  return chunk(withoutMarkup(read.text)).map((piece) => ({
    id: chunkId(contentHash, piece.ordinal, READER_REVISIONS.recognized.revision, language),
    kind: "document" as const,
    modality: "image" as const,
    text: piece.ordinal === 0 ? `${piece.text}\n\n(${read.limits})` : piece.text,
    payload: {
      path,
      root,
      passage: piece.ordinal,
      content_hash: contentHash,
      basis: "recognized",
      recognized_by: read.engine,
      recognized_confidence: read.confidence,
      recognized_in: language ?? DEFAULT_OCR_LANGUAGE,
    },
    uncertainty: {
      basis: "recognized",
      recognized_by: read.engine,
      confidence: read.confidence,
      limits: read.limits,
    },
  }));
}

function scannedPagePayload(
  at: { path: string; root: string; contentHash: string; page: number; scanned: number; source?: string },
  passage: number,
): Record<string, unknown> {
  return {
    path: at.path,
    root: at.root,
    passage,
    content_hash: at.contentHash,
    page: at.page,
    pages_scanned: at.scanned,
    ...(at.source ? { citation: { source: at.source, locator: { kind: "document_page", page: at.page }, through: [] } } : {}),
  };
}

export function scannedPageContributions(
  at: { path: string; root: string; contentHash: string; page: number; scanned: number; source?: string },
  read: { text: string; confidence: number; engine: string; limits: string },
  from: number,
  language?: string,
): Contribution[] {
  return chunk(withoutMarkup(read.text), SCANNED_PAGE_CHARACTERS, CHUNK_OVERLAP, false).map((piece) => ({
    id: chunkId(at.contentHash, from + piece.ordinal, READER_REVISIONS.recognized.revision, language),
    kind: "document" as const,
    modality: "image" as const,
    text: piece.ordinal === 0 ? `${piece.text}\n\n(${read.limits})` : piece.text,
    payload: {
      ...scannedPagePayload(at, from + piece.ordinal),
      basis: "recognized",
      recognized_by: read.engine,
      recognized_confidence: read.confidence,
      recognized_in: language ?? DEFAULT_OCR_LANGUAGE,
    },
    uncertainty: { basis: "recognized", recognized_by: read.engine, confidence: read.confidence, limits: read.limits },
  }));
}

export function describedPageContributions(
  at: { path: string; root: string; contentHash: string; page: number; scanned: number; source?: string },
  description: string,
  model: string,
  from: number,
): Contribution[] {
  return chunk(withoutMarkup(description), SCANNED_PAGE_CHARACTERS, CHUNK_OVERLAP, false).map((piece) => ({
    id: chunkId(at.contentHash, from + piece.ordinal, READER_REVISIONS.described.revision),
    kind: "document" as const,
    modality: "image" as const,
    text: piece.text,
    payload: { ...scannedPagePayload(at, from + piece.ordinal), basis: "described", described_by: model },
    uncertainty: { basis: "described", described_by: model, of: "a scanned page the text recogniser read no words on" },
  }));
}

export function instrumentContributions(
  path: string,
  contentHash: string,
  surface: ScientificSurface,
  root: string,
  where: Box | null = null,
): Contribution[] {

  const placed = where
    ? ` It covers ${renderBox(where)}.`
    : "";
  return [{
    id: chunkId(contentHash, 0, READER_REVISIONS.instrument.revision),
    kind: "document" as const,
    modality: "structured" as const,
    text: `${basename(path)} — ${surface.text}${placed}\n\n${surface.limits}`,
    payload: {
      path,
      root,
      passage: 0,
      content_hash: contentHash,
      basis: "decoded",
      format: surface.format,
      instrument_kind: surface.kind,
      ...surface.facts,
      ...(where
        ? { west: where.west, south: where.south, east: where.east, north: where.north }
        : {}),

      ...(surface.citation ? { citation: surface.citation } : {}),

      surface_sha256: createHash("sha256")
        .update(JSON.stringify({ text: surface.text, facts: surface.facts }))
        .digest("hex"),
    },
    uncertainty: { basis: "decoded", decoded_as: surface.format },
  }];
}

export function mapContributions(
  path: string,
  contentHash: string,
  map: Digitization,
  root: string,
): Contribution[] {
  const sureness =
    map.features.length === 0
      ? 0
      : Math.round((map.features.reduce((s, f) => s + f.confidence, 0) / map.features.length) * 1000) / 1000;
  return [{

    id: chunkId(contentHash, 1, READER_REVISIONS.recognized.revision),
    kind: "document" as const,
    modality: "structured" as const,
    text: `${basename(path)} — ${renderDigitization(map)}`,
    payload: {
      path,
      root,
      passage: 1,
      content_hash: contentHash,
      basis: "recognized",
      crs: map.crs,
      features: map.features.length,
      recognized_confidence: sureness,
    },
    uncertainty: { basis: "recognized", confidence: sureness, limits: map.limits },
  }];
}

const SIBLING_TEXT = new Set([".csv", ".tsv", ".txt", ".md", ".json"]);

export function heardContributions(
  path: string,
  contentHash: string,
  text: string,
  engine: string,
  root: string,

  doubtful?: readonly DoubtfulWord[],

  alsoHeard?: Heard["alsoHeard"],

  voices?: HeardVoices,
): Contribution[] {
  const token = hearingToken(engine);
  const pieces = chunk(withoutMarkup(text));
  return pieces.map((piece) => ({
    id: chunkId(contentHash, piece.ordinal, READER_REVISIONS.heard.revision, undefined, token),
    kind: "document" as const,
    modality: "audio" as const,
    text: piece.text,
    payload: {
      path,
      root,
      passage: piece.ordinal,
      content_hash: contentHash,
      basis: "described",
      described_by: engine,
    },
    uncertainty: { basis: "described", described_by: engine, limits: transcriptLimits(engine, doubtful, alsoHeard, voices, pieces.length) },
  }));
}

export function watchedContributions(
  path: string,
  contentHash: string,
  text: string,
  model: string,
  root: string,
): Contribution[] {
  return chunk(withoutMarkup(text)).map((piece) => ({
    id: chunkId(contentHash, piece.ordinal, READER_REVISIONS.watched.revision),
    kind: "document" as const,
    modality: "video" as const,
    text: piece.text,
    payload: {
      path,
      root,
      passage: piece.ordinal,
      content_hash: contentHash,
      basis: "described",
      described_by: model,
    },
    uncertainty: { basis: "described", described_by: model },
  }));
}

export interface IndexReport {
  root: string;
  inspected_sources?: Array<{ path: string; format: string; content_sha256: string; size_bytes: number; ready_for: "analysis" }>;

  nothing?: NothingRead[];

  indexed: number;

  passages: number;

  current?: number;

  credentialsRemoved?: number;

  unchanged: number;

  heldElsewhere?: number;

  orphaned: number;

  gone?: { files: number; passages: number };

  moved?: Array<{ path: string; from: string }>;

  duplicates?: Array<{ path: string; of: string }>;

  figures?: number;

  figuresTruncated?: Array<{ path: string; because: string }>;

  figuresUnread?: Array<{ path: string; because: string }>;

  scans?: Array<{ path: string; recognised: number; described: number }>;

  pagesUnread?: Array<{ path: string; because: string }>;

  pagesTruncated?: Array<{ path: string; because: string }>;

  awaitingVision: string[];

  unreadable?: Array<{ path: string; because: string }>;

  tooSmall?: Array<{ path: string; because: string }>;

  recognized?: string[];

  described?: Array<{ path: string; model: string }>;

  empty?: string[];

  awaitingHearing: string[];

  failed: Array<{ path: string; because: string }>;

  storeUnreadable?: Array<{ path: string; because: string }>;

  partial?: Array<{ path: string; because: string }>;

  skipped: Array<{ path: string; because: string }>;

  walkStopped?: string;
}

const SCANNED_DOCUMENT = /\.pdf$/i;

export function renderIndexReport(report: IndexReport): string {

  const unheard = report.awaitingHearing ?? [];

  const store = report.storeUnreadable ?? [];
  const storeSaid = store.length === 0
    ? ""
    : store.length === 1
      ? ` The knowledge store's ${store[0]!.path} could not be read, so it was left out: ${store[0]!.because}.`
      : ` ${count(store.length, "item file")} of the knowledge store could not be read, so they were left out: ` +
        `${store.slice(0, 3).map((file) => `${file.path} (${file.because})`).join("; ")}${store.length > 3 ? `; and ${store.length - 3} more` : ""}.`;

  if (
    report.indexed === 0 &&
    report.unchanged === 0 &&
    report.awaitingVision.length === 0 &&
    (report.tooSmall ?? []).length === 0 &&
    (report.duplicates ?? []).length === 0 &&
    unheard.length === 0 &&
    report.failed.length === 0 &&
    (report.unreadable ?? []).length === 0 &&

    (report.pagesUnread ?? []).length === 0 &&

    (report.gone?.passages ?? 0) === 0 &&

    report.walkStopped === undefined
  ) {
    return `Nothing indexable in ${report.root}. ${count(report.skipped.length, "path")} skipped.${storeSaid}`;
  }
  const parts: string[] = [];
  if (report.indexed > 0) {
    const current = report.current ?? 0;
    parts.push(report.passages === 0 && current > 0

      ? `${count(report.indexed, "file")} read again, ${report.indexed === 1 ? "its" : "their"} ${count(current, "passage")} already current`
      : `${count(report.indexed, "file")} read into ${count(report.passages, "passage")}${current > 0 ? `, and ${current} more already current` : ""}`);
  }

  const elsewhere = Math.min(report.heldElsewhere ?? 0, report.unchanged);
  if (report.unchanged > elsewhere) parts.push(`${report.unchanged - elsewhere} unchanged`);
  if (elsewhere > 0) parts.push(`${count(elsewhere, "file")} the same as ${elsewhere === 1 ? "one" : "files"} already read elsewhere`);
  const moved = report.moved ?? [];
  if (moved.length === 1) {
    parts.push(`${moved[0]!.path} was ${moved[0]!.from}, and its passages now name it`);
  } else if (moved.length > 1) {
    parts.push(`${count(moved.length, "file")} moved, and their passages now name where they are`);
  }
  if (report.gone && report.gone.passages > 0) {

    parts.push(
      `${count(report.gone.files, "file")} no longer in the folder, so ` +
        `${report.gone.passages === 1 ? "its passage was" : `${count(report.gone.passages, "passage")} were`} retired`,
    );
  }

  if (report.orphaned > 0) {
    parts.push(
      `${count(report.orphaned, "passage")} still held for files this folder no longer reads`,
    );
  }

  if ((report.figures ?? 0) > 0) {
    parts.push(`${count(report.figures ?? 0, "figure")} inside documents described`);
  }
  for (const cut of report.figuresTruncated ?? []) {
    parts.push(`${cut.path} ${cut.because}`);
  }
  const unseen = report.figuresUnread ?? [];
  if (unseen.length === 1) {
    parts.push(`a figure in ${unseen[0]!.path} could not be described (${unseen[0]!.because}); reading the folder again tries it again`);
  } else if (unseen.length > 1) {
    parts.push(`${count(unseen.length, "figure")} inside documents could not be described; reading the folder again tries them again`);
  }

  const scans = report.scans ?? [];
  const pagesRead = scans.filter((scan) => scan.recognised > 0);
  const pagesRecognised = pagesRead.reduce((sum, scan) => sum + scan.recognised, 0);
  if (pagesRead.length === 1) {
    parts.push(`${count(pagesRecognised, "scanned page")} of ${pagesRead[0]!.path} ${pagesRecognised === 1 ? "was" : "were"} read by the text recogniser`);
  } else if (pagesRead.length > 1) {
    parts.push(`${count(pagesRecognised, "scanned page")} in ${pagesRead.length} documents were read by the text recogniser`);
  }
  const pagesDescribed = scans.reduce((sum, scan) => sum + scan.described, 0);
  if (pagesDescribed > 0) {
    parts.push(
      `${count(pagesDescribed, "scanned page")} with no words the recogniser could read ` +
        `${pagesDescribed === 1 ? "was" : "were"} described by a vision model`,
    );
  }
  for (const cut of report.pagesTruncated ?? []) parts.push(`${cut.path} ${cut.because}`);
  const pagesUnread = report.pagesUnread ?? [];
  if (pagesUnread.length === 1) {
    parts.push(`a scanned page of ${pagesUnread[0]!.path} could not be read (${pagesUnread[0]!.because}); reading the folder again tries it again`);
  } else if (pagesUnread.length > 1) {
    parts.push(`${count(pagesUnread.length, "scanned page")} could not be read; reading the folder again tries them again`);
  }
  const recognised = report.recognized ?? [];
  if (recognised.length > 0) {

    parts.push(
      `${count(recognised.length, "picture")} ` +
        `${recognised.length === 1 ? "was" : "were"} read by the text recogniser`,
    );
  }
  const described = report.described ?? [];
  if (described.length > 0) {
    const models = [...new Set(described.map((picture) => picture.model))];
    parts.push(
      `${count(described.length, "picture")} ${described.length === 1 ? "was" : "were"} described by ` +
        `${models.length === 1 ? models[0] : `${models.length} vision models`}`,
    );
  }

  const waitingDocuments = report.awaitingVision.filter((path) => SCANNED_DOCUMENT.test(path));
  const waitingPictures = report.awaitingVision.length - waitingDocuments.length;
  if (waitingPictures > 0) {

    parts.push(
      `${count(waitingPictures, "picture")} ` +
        `${waitingPictures === 1 ? "needs" : "need"} a vision model`,
    );
  }
  if (waitingDocuments.length > 0) {
    parts.push(
      `${count(waitingDocuments.length, "document")} ${waitingDocuments.length === 1 ? "has" : "have"} ` +
        `scanned pages only a vision model can read`,
    );
  }
  const copies = report.duplicates ?? [];
  if (copies.length > 0) {

    parts.push(
      copies.length === 1
        ? `${copies[0]!.path} is identical to ${copies[0]!.of} and is stored under that name`
        : `${count(copies.length, "file")} were identical to others in the same pass and are stored under those names`,
    );
  }
  const blank = report.empty ?? [];
  if (blank.length > 0) {
    parts.push(blank.length === 1 ? `${blank[0]} is empty` : `${count(blank.length, "file")} were empty`);
  }
  const tiny = report.tooSmall ?? [];
  if (tiny.length > 0) {

    parts.push(
      tiny.length === 1
        ? `${tiny[0]!.path} was too small to describe: ${tiny[0]!.because}`
        : `${count(tiny.length, "picture")} were too small to describe, all under 128 pixels`,
    );
  }
  if (unheard.length > 0) {

    parts.push(`${count(unheard.length, "recording")} cannot be heard by anything installed here`);
  }
  const partial = report.partial ?? [];
  if (partial.length === 1) {
    parts.push(`${partial[0]!.path} was read with a part left unread: ${partial[0]!.because}`);
  } else if (partial.length > 1) {
    parts.push(`${partial.length} were read with parts left unread`);
  }

  const refused = report.unreadable ?? [];
  if (refused.length === 1) parts.push(`${refused[0]!.path} cannot be read as it is: ${refused[0]!.because}`);
  else if (refused.length > 1) parts.push(`${refused.length} cannot be read as they are`);
  if (report.failed.length === 1) {

    const only = report.failed[0]!;
    parts.push(`${only.path} could not be read: ${only.because}`);
  } else if (report.failed.length > 1) {
    parts.push(`${report.failed.length} could not be read`);
  }

  if (report.walkStopped) parts.push(`${report.walkStopped}, so the rest of the folder was not read this time`);
  return parts.join(", ") + "." + storeSaid;
}

export interface IndexProgress {

  path: string;

  done: number;

  total: number;
  doing: string;
  step?: IndexStep;

  more?: true;
}

export type IndexStep =
  | { code: "reading" | "listening" | "recognising" }
  | { code: "watching" | "describing"; values: { model: string } }
  | { code: "describing-figure"; values: { figure: number; of: number; model: string } }
  | { code: "describing-page"; values: { page: number; model: string } }
  | { code: "recognising-page"; values: { page: number; pages: number } }
  | { code: "recognising-scanned-page"; values: { page: number; scanned: number; of: number } };

export function stepPhrase(step: IndexStep): string {
  switch (step.code) {
    case "reading": return "reading";
    case "listening": return "listening";
    case "recognising": return "recognising the words in it";
    case "watching": return `watching with ${step.values.model}`;
    case "describing": return `describing with ${step.values.model}`;
    case "describing-figure": return `describing figure ${step.values.figure} of ${step.values.of} with ${step.values.model}`;
    case "describing-page": return `describing page ${step.values.page} with ${step.values.model}`;
    case "recognising-page": return `recognising the words on page ${step.values.page} of ${step.values.pages}`;
    case "recognising-scanned-page":
      return `recognising the words on page ${step.values.page}, scanned page ${step.values.scanned} of ${step.values.of}`;
  }
}

export interface GroundNote {

  path: string;
  contentHash: string;

  where: Box | null;

  bands: number | null;
  crs: string | null;

  zone?: { zone: number; north: boolean } | null;
  projection?: { centralMeridian: number; scale: number; falseEasting: number; falseNorthing: number };

  features?: Toponym[];
  pixelSize?: { x: number; y: number };
}

export interface IndexOptions {
  root: string;
  sink: KnowledgeSink;

  onGround?: (note: GroundNote) => void;

  onProgress?: (progress: IndexProgress) => void;

  signal?: AbortSignal;

  writeEvery?: { files?: number; ms?: number };

  beforeEachFile?: (file?: { heavy: boolean }) => Promise<{ waitedMs: number }>;

  visionModel?: string;

  visionReader?: import("./describe-image.js").DescribeOptions;

  hearWith?: { modelDir: string; identity: string };

  nameVoices?: (heard: { path: string; contentHash: string; voices: HeardVoices }) => Promise<ReadonlyMap<string, VoiceName>>;

  hearAgain?: boolean;

  figures?: boolean;

  descriptions?: string;

  read?: (path: string) => Promise<Buffer>;

  alreadyIndexed?: ReadonlySet<string>;

  hashes?: Map<string, WalkHash>;

  figuresHeld?: ReadonlyMap<string, { figures: ReadonlySet<string>; next: number; found?: number; pages?: ReadonlySet<number>; scanned?: number }>;

  supersedeByPath?: ReadonlyMap<string, readonly string[]>;

  rootedPaths?: ReadonlySet<string>;

  supersedeByHash?: ReadonlyMap<string, readonly string[]>;

  existing?: ReadonlyMap<string, HeldPassage>;

  unreadableIds?: ReadonlySet<string>;

  knownNothing?: ReadonlyMap<string, KnownNothing>;

  onHeldElsewhere?: (contentHashes: string[]) => void;

  only?: string;

  within?: string;
  limit?: number;

  optical?: OpticalOptions | false;

  pageRenderer?: PageRenderer | false;

  opticalRepair?: { confusions: readonly Confusion[]; vocabulary: ReadonlySet<string> };
}

export const FIGURES_PER_DOCUMENT = 40;

export const PAGES_DESCRIBED_PER_DOCUMENT = FIGURES_PER_DOCUMENT;

export const WRITE_EVERY_FILES = 25;

export const WRITE_EVERY_MS = 60_000;

async function figuresIn(
  path: string,
  bytes: Buffer,
  extension: string,

  layout?: PdfLayout,

  wholePages?: ReadonlySet<number>,
): Promise<{ figures: Figure[]; because: string | null; setAside: string | null }> {
  try {
    const pulled = extension === ".pdf"
      ? await pdfFiguresOnPages(path, layout ?? pdfLayout(bytes), wholePages)
      : extension === ".pptx" || extension === ".docx" || extension === ".xlsx"
        ? { figures: officeFigures(bytes), because: "" }
        : { figures: [], because: "" };
    const found = wholePages === undefined || wholePages.size === 0
      ? pulled
      : { ...pulled, figures: pulled.figures.filter((figure) => figure.page === null || !wholePages.has(figure.page)) };

    const plain = await plainFigures(found.figures);
    const skipped = [
      ...(plain.blank > 0 ? [`${count(plain.blank, "figure")} ${plain.blank === 1 ? "was" : "were"} blank`] : []),
      ...(plain.repeated > 0 ? [`${count(plain.repeated, "figure")} repeated another`] : []),
    ];
    return {
      figures: plain.kept,

      because: found.figures.length === 0 && found.because.startsWith("Figures were not looked for") ? found.because : null,
      setAside: skipped.length > 0 ? `${skipped.join(" and ")}, so ${plain.blank + plain.repeated === 1 ? "it was" : "they were"} not described` : null,
    };
  } catch (error) {
    return { figures: [], because: `figures could not be pulled out: ${error instanceof Error ? error.message : "no reason given"}`, setAside: null };
  }
}

function onTheirPages(figures: readonly Figure[], pages: readonly string[]): Figure[] {
  return figures.map((figure) => {
    const words = figure.page === null ? undefined : pages[figure.page - 1];
    return figure.context === "" && words !== undefined && words.trim() !== "" ? { ...figure, context: words } : figure;
  });
}

interface PdfLayout {
  pages: readonly string[];
  placements: readonly ImagePlacement[];
  scanned?: readonly number[];

  readPages?: readonly number[];
  sizes?: ReadonlyArray<{ width: number; height: number }>;
}

async function pdfFiguresOnPages(path: string, layout: PdfLayout, wholePages?: ReadonlySet<number>): Promise<{ figures: Figure[]; because: string }> {
  let pages: Array<[number, number]> | undefined;
  if (wholePages !== undefined && wholePages.size > 0 && layout.pages.length > 0) {
    pages = [];
    for (let page = 1; page <= layout.pages.length; page += 1) {
      if (wholePages.has(page)) continue;
      const last = pages.at(-1);
      if (last !== undefined && last[1] === page - 1) last[1] = page;
      else pages.push([page, page]);
    }
  }
  const pulled = await pdfFigures(path, { placements: layout.placements, ...(pages ? { pages } : {}) });
  return { ...pulled, figures: onTheirPages(pulled.figures, layout.pages) };
}

function pdfLayout(bytes: Buffer): PdfLayout {
  try {
    const read = readPdfText(bytes);
    if (read === null) return { pages: [], placements: [], scanned: [], readPages: [], sizes: [] };
    return { pages: read.pageTexts, placements: read.placements, scanned: scannedPages(read), readPages: pagesAlreadyRead(read), sizes: read.pageSizes };
  } catch {
    return { pages: [], placements: [], scanned: [], readPages: [], sizes: [] };
  }
}

async function describeOnceMore(bytes: Buffer, options: Parameters<typeof describeImage>[1]): ReturnType<typeof describeImage> {
  try {
    return await describeImage(bytes, options);
  } catch (error) {

    if (!(error instanceof DescribeError) || !/could not be reached|did not answer within/.test(error.message)) throw error;
    return describeImage(bytes, options);
  }
}

export const RECOGNISED_ON_ITS_OWN = 0.7;

export const TRANSCRIPT = "transcript:turns";

const FIGURES_REVISITED = new Set([".docx", ".pptx", ".xlsx"]);

function figuresOwedBy(held: { figures: ReadonlySet<string>; found?: number }): boolean {
  return held.found !== undefined && held.figures.size < Math.min(held.found, FIGURES_PER_DOCUMENT);
}

function pagesOwedBy(held: { pages?: ReadonlySet<number>; scanned?: number }, nothing: number): boolean {
  return held.scanned !== undefined && (held.pages?.size ?? 0) + nothing < held.scanned;
}

export async function indexDirectory(options: IndexOptions): Promise<IndexReport> {
  if (options.visionReader && options.visionReader.model !== options.visionModel) throw new DescribeError("the vision reader and requested model do not match");
  const visionProvider = options.visionReader?.provider;
  const read = options.read ?? ((path: string) => readFile(path));

  const described = options.descriptions ? await readDescriptions(options.descriptions) : new Map<string, Description>();
  const remember = async (
    contentHash: string,
    model: string,
    text: string,

    extra: { prompt?: string; by?: string; provider?: string | null; doubtful?: DoubtfulWord[]; alsoHeard?: Heard["alsoHeard"]; voices?: HeardVoices } = {},
  ): Promise<void> => {
    const provider = extra.provider === undefined ? visionProvider : extra.provider ?? undefined;
    const entry: Description = {
      contentHash, model, text, describedAt: new Date().toISOString(),
      ...(provider ? { provider } : {}),
      ...(extra.prompt ? { prompt: extra.prompt } : {}),
      ...(extra.by ? { by: extra.by } : {}),
      ...(extra.doubtful ? { doubtful: extra.doubtful } : {}),
      ...(extra.alsoHeard ? { alsoHeard: extra.alsoHeard } : {}),
      ...(extra.voices ? { voices: extra.voices } : {}),
    };
    described.set(descriptionKey(contentHash, model, provider, extra.prompt), entry);
    if (!options.descriptions) return;

    await appendDescription(options.descriptions, entry).catch(() => {});
  };

  const describeFigure = async (
    figure: Figure,

    asking?: (model: string) => void,

    prompt: string = figurePrompt(figure),
  ): Promise<{ text: string; model: string } | null> => {
    const model = options.visionReader?.model ?? (options.visionModel as string);
    const asked = promptDigest(prompt);
    const bytes = createHash("sha256").update(figure.bytes).digest("hex");
    const held = described.get(descriptionKey(bytes, model, visionProvider, asked));
    if (held) return { text: held.text, model: held.model };
    asking?.(model);
    const seen = await describeOnceMore(figure.bytes, { ...(options.visionReader ?? { model }), prompt });
    if (seen !== null) await remember(bytes, seen.model, seen.text, { prompt: asked });
    return seen;
  };

  try {
    await stat(options.root);
  } catch {
    throw new IndexError(`There is nothing at ${options.root} on this machine.`);
  }

  const single = await isFile(options.root);
  const holder = single && options.within !== undefined && options.root.startsWith(`${options.within.replace(/\/+$/, "")}/`)
    ? options.within.replace(/\/+$/, "") : null;
  const walked = single
    ? {
        files: [
          {
            path: holder === null ? basename(options.root) : relative(holder, options.root),
            bytes: (await stat(options.root)).size,
            contentHash: await hashOf(options.root),
          },
        ],
        skipped: [],
      }
    : await walk(options.root, {
        limit: options.limit ?? 2_000,
        ...(options.alreadyIndexed ? { alreadyRead: options.alreadyIndexed } : {}),
        ...(options.hashes ? { hashes: options.hashes } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
      });
  if (single) options = { ...options, root: holder ?? dirname(options.root) };
  const plan = planIndex(
    options.only
      ? { ...walked, files: walked.files.filter((f) => f.path === options.only) }
      : walked,
    options.alreadyIndexed ?? new Set(),
  );

  const root = rootId(options.root);

  const supersede = new Set<string>();

  const existing = options.existing;
  const found = new Set(walked.files.map((file) => file.path));
  const leaving = new Map<string, string[]>();
  if (existing && !single && options.only === undefined && walked.stopped === undefined) {
    for (const [path, ids] of options.supersedeByPath ?? []) {
      if (found.has(path)) continue;
      const standing = ids.filter((id) => {
        const held = existing.get(id);
        return held !== undefined && !held.retired && held.root === root && !isHandCorrection(id);
      });
      if (standing.length === 0) continue;
      if (await isGone(join(options.root, path))) leaving.set(path, standing);
    }
  }
  const leavingIds = new Set([...leaving.values()].flat());

  const moved: Array<{ path: string; from: string }> = [];

  let heldElsewhere = 0;

  const movedBytes = new Set<string>();
  const standing = new Map<string, number>();
  const standingHere = new Set<string>();

  const handHeld = settledByHand([...existing ?? []].flatMap(([id, held]) =>
    held.byHand || held.lost || leavingIds.has(id) ? [{ id, contentHash: held.contentHash, byHand: held.byHand, lost: held.lost === true || leavingIds.has(id) }] : []));
  if (existing) {
    for (const [id, held] of existing) {
      if (held.retired || leavingIds.has(id) || held.contentHash === undefined) continue;
      standing.set(held.contentHash, (standing.get(held.contentHash) ?? 0) + 1);
      if (held.root === root) standingHere.add(held.contentHash);
    }
    const leftFrom = new Map<string, string>();
    for (const [path, ids] of leaving) {
      for (const id of ids) {
        const hash = existing.get(id)?.contentHash;
        if (hash !== undefined && !leftFrom.has(hash)) leftFrom.set(hash, path);
      }
    }
    for (const file of [...plan.unchanged]) {
      if ((standing.get(file.contentHash) ?? 0) > 0 || handHeld.has(file.contentHash)) continue;
      plan.unchanged.splice(plan.unchanged.indexOf(file), 1);
      plan.toRead.push(file);
      const from = leftFrom.get(file.contentHash);
      if (from !== undefined) {
        moved.push({ path: file.path, from });
        movedBytes.add(file.contentHash);
      }
    }
    heldElsewhere = plan.unchanged.filter((file) => !standingHere.has(file.contentHash) && !handHeld.has(file.contentHash)).length;
    if (options.onHeldElsewhere) {

      const elsewhere = [...new Set(plan.unchanged.map((file) => file.contentHash).filter((hash) => !standingHere.has(hash) && !handHeld.has(hash)))];
      try {
        options.onHeldElsewhere(elsewhere);
      } catch {

      }
    }
  }

  const heldStill = (contentHash: string): boolean =>
    existing ? (standing.get(contentHash) ?? 0) > 0 || handHeld.has(contentHash) : options.alreadyIndexed?.has(contentHash) === true;

  for (const file of plan.unchanged) {

    for (const id of options.supersedeByHash?.get(file.contentHash) ?? []) {
      if (!isHandCorrection(id)) supersede.add(id);
    }

    const bytes = file.contentHash.slice(0, 24);
    for (const id of options.supersedeByPath?.get(file.path) ?? []) {
      const reader = existing?.get(id)?.reader;
      const current = hashPrefixOf(id) === bytes && (reader ? isCurrentReading(id, reader) : revisionOf(id) === DECODER_REVISION);
      if (!current && !isHandCorrection(id) && existing?.get(id)?.retired !== true) supersede.add(id);
    }
  }

  const awaitingReplacement = new Map<string, string[]>();
  for (const id of leavingIds) {
    const bytes = existing?.get(id)?.contentHash;
    if (bytes !== undefined && movedBytes.has(bytes)) awaitingReplacement.set(bytes, [...(awaitingReplacement.get(bytes) ?? []), id]);
    else if (!isHandCorrection(id)) supersede.add(id);
  }

  const standDown = (path: string, contentHash?: string): void => {

    for (const id of options.supersedeByPath?.get(path) ?? []) {
      if (!isHandCorrection(id)) supersede.add(id);
    }

    if (contentHash) {
      for (const id of options.supersedeByHash?.get(contentHash) ?? []) {
        if (!isHandCorrection(id)) supersede.add(id);
      }

      for (const id of awaitingReplacement.get(contentHash) ?? []) if (!isHandCorrection(id)) supersede.add(id);
      awaitingReplacement.delete(contentHash);
    }
  };
  const contributions: Contribution[] = [];
  const awaitingVision: string[] = [];
  const tooSmall: Array<{ path: string; because: string }> = [];
  const duplicates: Array<{ path: string; of: string }> = [];
  const recognized: string[] = [];
  const pictures: Array<{ path: string; model: string }> = [];
  const empty: string[] = [];
  const nothing: NothingRead[] = [];

  const unreadable: Array<{ path: string; because: string }> = [];

  const optical: OpticalOptions | null = await (async () => {
    if (options.optical === false) return null;
    const given: OpticalOptions = options.optical ?? {};

    const language = given.language ?? process.env["IMBRA_GATEWAY_OCR_LANGUAGE"]?.trim();
    const wanted: OpticalOptions = language ? { ...given, language } : given;
    if (wanted.binary) return wanted;
    const found = await findOpticalBinary({ runFn: wanted.runFn });
    return found === null ? null : { ...wanted, binary: found };
  })();
  const repair = options.opticalRepair ?? null;
  const awaitingHearing: string[] = [];
  const failed: Array<{ path: string; because: string }> = [];
  const partial: Array<{ path: string; because: string }> = [];
  let indexed = 0;
  let unchangedSources = 0;

  let figures = 0;
  const tooMany: Array<{ path: string; because: string }> = [];
  const figuresUnread: Array<{ path: string; because: string }> = [];

  const figuresOwed: Array<{ file: { path: string; contentHash: string }; figures: Figure[]; passage: number }> = [];

  const pagesOwed: Array<{
    file: { path: string; contentHash: string };

    pages: number[];

    scanned: readonly number[];
    pageCount: number;

    words: readonly string[];
    sizes: ReadonlyArray<{ width: number; height: number }>;

    fresh: boolean;

    known?: { blank: number[]; unseen: number[] };
  }> = [];

  const nextPassage = new Map<string, number>();

  const scansRead = new Map<string, { recognised: number; described: number }>();
  const pagesUnread: Array<{ path: string; because: string }> = [];
  const pagesTruncated: Array<{ path: string; because: string }> = [];

  let rendererLooked: Promise<PageRenderer | null> | undefined;
  const pageRenderer = (): Promise<PageRenderer | null> => {
    if (options.pageRenderer === false) return Promise.resolve(null);
    if (options.pageRenderer !== undefined) return Promise.resolve(options.pageRenderer);
    return (rendererLooked ??= findPageRenderer().catch(() => null));
  };

  const figuresWanted =
    options.figures === true && (options.visionReader !== undefined || (options.visionModel ?? "") !== "");

  let finished = 0;
  const report = (path: string, step: IndexStep): void => {
    if (!options.onProgress) return;
    try {
      options.onProgress({ path, done: finished, total: plan.toRead.length, doing: stepPhrase(step), step, ...(walked.stopped ? { more: true as const } : {}) });
    } catch {

    }
  };

  const readThisPass = new Map<string, string>();

  const rules = credentialRules();
  let credentialsRemoved = 0;
  const redact = (contribution: Contribution): void => {
    const cleaned = redactText(contribution.text, rules);
    const fired = cleaned.redactions.reduce((n, r) => n + r.hits, 0);
    if (fired > 0) contribution.text = cleaned.text;
    credentialsRemoved += fired;
    if (contribution.payload !== undefined) {
      const scrubbed = redactDeep(contribution.payload, rules);
      if (scrubbed.hits > 0) contribution.payload = scrubbed.value;
      credentialsRemoved += scrubbed.hits;
    }
  };

  const taken = new Set<string>(options.unreadableIds ?? []);

  const written = new Set<string>();

  const generations = new Map<string, string[]>();
  for (const id of existing?.keys() ?? []) {
    const natural = withGeneration(id, 1);
    if (natural !== id) generations.set(natural, [...(generations.get(natural) ?? []), id]);
  }

  const corrected = new Set<string>();
  for (const [id, held] of existing ?? []) if (isHandCorrection(id) && !held.retired && held.corrects) corrected.add(readingSlot(held.corrects));
  for (const [id, held] of existing ?? []) if (held.byHand && !isHandCorrection(id)) corrected.add(readingSlot(id));
  let settled = 0;

  let current = 0;
  const settle = (): void => {
    const incoming = contributions.splice(settled);
    const rekey: Contribution[] = [];
    for (const contribution of incoming) {
      redact(contribution);
      if (!existing) {
        contributions.push(contribution);
        continue;
      }
      if (corrected.has(readingSlot(contribution.id))) {
        for (const id of [contribution.id, ...(generations.get(contribution.id) ?? [])]) {
          const held = existing.get(id);
          if (held !== undefined && !held.retired && !isHandCorrection(id)) supersede.add(id);
        }
        continue;
      }
      const at = (contribution.payload ?? {}) as { path?: unknown; root?: unknown };
      const twin = [contribution.id, ...(generations.get(contribution.id) ?? [])].find((id) => {
        const held = existing.get(id);
        return held !== undefined && !held.retired && !leavingIds.has(id) && !taken.has(id) && !written.has(id) &&
          held.text === contribution.text && held.path === at.path && held.root === at.root;
      });
      if (twin !== undefined) {
        supersede.delete(twin);
        taken.add(twin);
        current += 1;
        continue;
      }
      if (!existing.has(contribution.id) && !taken.has(contribution.id)) {
        taken.add(contribution.id);
        contributions.push(contribution);
        continue;
      }
      rekey.push(contribution);
    }
    if (rekey.length > 0 && existing) {
      const free = (generation: number): boolean =>
        rekey.every((c) => !existing.has(withGeneration(c.id, generation)) && !taken.has(withGeneration(c.id, generation)));
      let generation = 2;
      while (!free(generation)) generation += 1;
      for (const contribution of rekey) {
        contribution.id = withGeneration(contribution.id, generation);
        taken.add(contribution.id);
        contributions.push(contribution);
      }
    }
    settled = contributions.length;
  };

  let flushed = 0;
  let passages = 0;
  const cadence = { files: options.writeEvery?.files ?? WRITE_EVERY_FILES, ms: options.writeEvery?.ms ?? WRITE_EVERY_MS };
  let filesSinceWrite = 0;
  let lightSinceWrite = 0;
  let lastWrite = Date.now();
  const write = async (): Promise<void> => {
    const adding = contributions.slice(flushed, settled);
    const retiring = [...supersede].filter((id) => !written.has(id));
    filesSinceWrite = 0;
    lightSinceWrite = 0;
    lastWrite = Date.now();
    if (adding.length === 0 && retiring.length === 0) return;
    const base = await options.sink.currentBundle();
    const producedBy = "runtime:indexer";
    const delta = validateKnowledgeDeltaProposal(base, {
      base_bundle_id: base.id,
      base_revision: base.revision ?? 1,
      produced_by: producedBy,
      add_items: adding.map((c) => itemFromContribution(c, producedBy)),
      ...(retiring.length > 0 ? { supersede_item_ids: retiring } : {}),
      schema_version: KNOWLEDGE_EXCHANGE_SCHEMA_VERSION,
    });
    await options.sink.applyDelta(delta);
    flushed = settled;
    passages += adding.length;
    for (const id of retiring) written.add(id);
  };

  const namesBeside = async (path: string): Promise<string[]> => {
    const folder = dirname(path);
    const texts = contributions
      .filter((c) => { const at = (c.payload as { path?: unknown } | undefined)?.path; return typeof at === "string" && dirname(at) === folder; })
      .map((c) => c.text);
    try {
      for (const item of (await options.sink.currentBundle()).items ?? []) {
        const at = item.payload as { root?: unknown; path?: unknown } | undefined;
        if (at?.root === root && typeof at.path === "string" && dirname(at.path) === folder && typeof item.text_surface === "string") texts.push(item.text_surface);
      }
    } catch {

    }

    try {
      const here = join(options.root, folder);
      let taken = 0;
      for (const entry of (await readdir(here, { withFileTypes: true })).slice(0, 500)) {
        if (taken >= 20 || !entry.isFile() || !SIBLING_TEXT.has(extname(entry.name).toLowerCase())) continue;
        const at = join(here, entry.name);
        if ((await stat(at)).size > 256 * 1024) continue;
        texts.push(await readFile(at, "utf8"));
        taken += 1;
      }
    } catch {

    }
    return namesToHear(texts);
  };

  const between = async (): Promise<void> => {
    settle();
    if (filesSinceWrite >= cadence.files || Date.now() - lastWrite >= cadence.ms) await write();
  };

  plan.toRead.sort((a, b) => Number(heavyToRead(extname(a.path))) - Number(heavyToRead(extname(b.path))));
  for (const [position, file] of plan.toRead.entries()) {
    await between();
    const extension = extname(file.path).toLowerCase();

    if (heavyToRead(extension) && lightSinceWrite > 0) await write();
    else if (!heavyToRead(extension)) lightSinceWrite += 1;
    filesSinceWrite += 1;
    finished = position;

    const known = options.knownNothing?.get(file.path);
    if (known !== undefined && known.pages === undefined && known.contentHash === file.contentHash && (known.kind !== "unseen" || !options.visionModel)) {
      if (known.kind === "unreadable") unreadable.push({ path: file.path, because: known.because ?? "it could not be read as it is" });
      if (known.kind === "unseen") awaitingVision.push(file.path);
      nothing.push({ path: file.path, ...known });
      continue;
    }

    const firstSeenAt = ENVI_EXTENSIONS.has(extension) ? undefined : readThisPass.get(file.contentHash);
    if (firstSeenAt !== undefined) {
      duplicates.push({ path: file.path, of: firstSeenAt });
      standDown(file.path, file.contentHash);
      continue;
    }
    readThisPass.set(file.contentHash, file.path);

    if (options.signal?.aborted) break;
    if (options.beforeEachFile) await options.beforeEachFile({ heavy: heavyToRead(extension) });
    if (options.signal?.aborted) break;
    report(file.path, { code: "reading" });

    const recognizedInstrument = ENVI_EXTENSIONS.has(extension) && extension !== ".hdr"
      ? await readScientificFile(join(options.root, file.path), (offset, length) => readWindow(join(options.root, file.path), offset, length)).catch(() => null)
      : null;

    const textDat = extension === ".dat" && !file.instrument && !recognizedInstrument &&
      !(await hasEnviHeader(join(options.root, file.path))) && await opensAsText(join(options.root, file.path));
    if (ENVI_EXTENSIONS.has(extension) && !file.instrument && !recognizedInstrument && !textDat) {
      try {
        const surface = await describeEnviSource(join(options.root, file.path), file.contentHash);
        const id = chunkId(surface.bundleHash, 0, READER_REVISIONS.instrument.revision);
        if (!heldStill(surface.bundleHash)) {
          contributions.push({ id, kind: "document", modality: "structured", text: `${surface.text}\n\n${surface.limits}`,
            payload: { path: file.path, root, passage: 0, content_hash: surface.bundleHash, basis: "decoded", ...surface.facts, limits: surface.limits },
            uncertainty: { basis: "decoded", decoded_as: "ENVI", scientific_properties_established: false, limits: surface.limits } });
          indexed++;
        } else unchangedSources++;
        standDown(file.path, file.contentHash);

        const bundle = surface.bundleHash.slice(0, 24);
        for (const held of [...supersede]) {
          if (hashPrefixOf(held) === bundle && isCurrentReading(held, "instrument")) supersede.delete(held);
        }
        supersede.delete(id);
      } catch (error) {
        failed.push({ path: file.path, because: error instanceof ResourcePreviewError ? error.message : "The ENVI source could not be decoded; its bytes were not indexed as text." });
      }
      continue;
    }
    if (MESH_EXTENSIONS.has(extension)) {
      try {
        if (file.bytes > MESH_FILE_LIMIT) throw new MeshFormatError("too_large", "Mesh indexing supports source files up to 24 MiB; prepare a smaller subset.");
        const meshPath = join(options.root, file.path);
        const bytes = options.read ? await read(meshPath) : await readWindow(meshPath, 0, file.bytes + 1);
        if (createHash("sha256").update(bytes).digest("hex") !== file.contentHash) throw new MeshFormatError("invalid_data", "The source changed while indexing; retry with stable source bytes.");
        const surface = describeMesh(bytes, extension);
        contributions.push({
          id: chunkId(file.contentHash, 0, READER_REVISIONS.instrument.revision), kind: "document", modality: "structured",
          text: `${basename(file.path)} — ${surface.text}\n\n${surface.limits.join(" ")}`,
          payload: {
            path: file.path, root, passage: 0, content_hash: file.contentHash,
            basis: "decoded", format: surface.format, ...surface.facts,
            limits: surface.limits,
            surface_sha256: createHash("sha256").update(JSON.stringify(surface)).digest("hex"),
          },
          uncertainty: { basis: "decoded", decoded_as: surface.format, scientific_properties_established: false, limits: surface.limits },
        });
        standDown(file.path, file.contentHash);
        indexed++;
      } catch (error) {
        failed.push({ path: file.path, because: error instanceof MeshFormatError ? error.message : "The mesh could not be decoded; its source bytes were not indexed as text." });
      }
      continue;
    }
    if (AUDIBLE.has(extension)) {
      if (!transcriberAvailable()) {
        awaitingHearing.push(file.path);
        continue;
      }
      try {

        const hearing = await transcriberIdentity(options.hearWith === undefined ? {} : { modelDir: options.hearWith.modelDir });
        const kept = hearing === null ? undefined : described.get(descriptionKey(file.contentHash, hearing, undefined, TRANSCRIPT));
        const cached = kept && options.hearAgain && !kept.voices ? undefined : kept;
        let heard: { text: string; engine: string; doubtful?: DoubtfulWord[]; alsoHeard?: Heard["alsoHeard"]; voices?: HeardVoices } | null;
        if (cached) {
          heard = { text: cached.text, engine: cached.by ?? cached.model, ...(cached.doubtful ? { doubtful: cached.doubtful } : {}),
            ...(cached.alsoHeard ? { alsoHeard: cached.alsoHeard } : {}), ...(cached.voices ? { voices: cached.voices } : {}) };
        } else {
          report(file.path, { code: "listening" });
          heard = await transcribe(join(options.root, file.path), {
            ...(options.hearWith === undefined ? {} : { modelDir: options.hearWith.modelDir }),

            vocabulary: await namesBeside(file.path),

            ...(options.signal ? { signal: options.signal } : {}),
          });
          if (heard !== null && hearing !== null) {
            await remember(file.contentHash, hearing, heard.text, { prompt: TRANSCRIPT, by: heard.engine, provider: null, ...(heard.doubtful ? { doubtful: heard.doubtful } : {}),
              ...(heard.alsoHeard ? { alsoHeard: heard.alsoHeard } : {}), ...(heard.voices ? { voices: heard.voices } : {}) });
          }
        }
        if (heard === null) {

          failed.push({ path: file.path, because: "nothing could be heard in it" });
          continue;
        }

        const names = heard.voices && options.nameVoices
          ? await options.nameVoices({ path: join(options.root, file.path), contentHash: file.contentHash, voices: heard.voices }).catch(() => new Map<string, VoiceName>())
          : new Map<string, VoiceName>();
        contributions.push(
          ...heardContributions(file.path, file.contentHash, withVoicesNamed(heard.text, names), heard.engine, root, heard.doubtful, heard.alsoHeard, heard.voices),
        );
        standDown(file.path, file.contentHash);
        indexed += 1;
      } catch (error) {

        if (error instanceof TranscriptionStopped || options.signal?.aborted) break;

        if (error instanceof TranscriptionFailed) {
          failed.push({ path: file.path, because: error.message });
          continue;
        }

        awaitingHearing.push(file.path);
      }
      continue;
    }

    if (SCIENTIFIC.has(extension) || file.instrument || recognizedInstrument) {

      const surface = recognizedInstrument ?? await readScientificFile(join(options.root, file.path), (offset, length) =>
        readWindow(join(options.root, file.path), offset, length),
      ).catch(() => null);
      if (surface) {
        standDown(file.path, file.contentHash);

        let where: Box | null = null;
        let bands: number | null = null;
        let placement: {
          zone: { zone: number; north: boolean } | null;
          projection?: { centralMeridian: number; scale: number; falseEasting: number; falseNorthing: number };
        } | null = null;
        try {
          const full = join(options.root, file.path);
          const size = await stat(full).then((s) => s.size).catch(() => 0);
          if (size > 0) {
            const tile = await openEarthTile(full, (offset, length) => readWindow(full, offset, length), size);
            if (tile?.grid) {
              where = footprintOf(tile.grid);
              placement = {
                zone: tile.grid.zone,
                ...(tile.grid.projection ? { projection: tile.grid.projection } : {}),
              };
            }

            if (tile?.layout) bands = tile.layout.bands;
          }
        } catch {

        }
        contributions.push(...instrumentContributions(file.path, file.contentHash, surface, root, where));
        indexed += 1;

        let digitized: Digitization | null = null;
        if (optical !== null && georeferenced(surface)) {
          try {
            const read = await readOptically(join(options.root, file.path), optical);
            if (read !== null) {
              const map = digitize(read, surface, repair ? { repair } : {});
              if (map.features.length > 0) {
                contributions.push(...mapContributions(file.path, file.contentHash, map, root));
                recognized.push(file.path);
                digitized = map;
              }
            }
          } catch (error) {

            const said = error instanceof Error ? error.message : String(error);
            if (error instanceof OpticalError) {
              unreadable.push({ path: file.path, because: said.slice(0, 300) });
              nothing.push({ path: file.path, contentHash: file.contentHash, kind: "unreadable", because: said.slice(0, 300) });
            }
          }
        }

        if (options.onGround && (where !== null || digitized !== null)) {
          try {
            options.onGround({
              path: join(options.root, file.path),
              contentHash: file.contentHash,
              where,
              bands,
              crs: digitized?.crs ?? (typeof surface.facts["crs"] === "string" ? surface.facts["crs"] : null),

              ...(placement?.zone !== undefined ? { zone: placement.zone } : {}),
              ...(placement?.projection ? { projection: placement.projection } : {}),
              ...(digitized ? { features: digitized.features, pixelSize: digitized.pixelSize } : {}),
            });
          } catch {

          }
        }
        continue;
      }
      failed.push({ path: file.path, because: "the header does not match the format its name claims" });
      continue;
    }
    if (WATCHABLE.has(extension)) {
      if (!options.visionModel) {

        awaitingVision.push(file.path);
        continue;
      }
      try {

        const already = described.get(descriptionKey(file.contentHash, options.visionModel, visionProvider));
        let account: string;
        let by: string;
        if (already) {
          account = already.text;
          by = already.model;
        } else {
          report(file.path, { code: "watching", values: { model: String(options.visionModel) } });
          const watched = await watchVideo(join(options.root, file.path), {
            model: options.visionModel,
            describe: async (frame) => describeImage(frame, options.visionReader ?? { model: options.visionModel as string }),
          });
          if (watched.moments.length === 0) {
            failed.push({ path: file.path, because: "no frame showed anything the model could report" });
            continue;
          }
          account = watchedText(file.path, watched);
          by = watched.model;
          await remember(file.contentHash, by, account);
        }
        contributions.push(
          ...watchedContributions(
            file.path,
            file.contentHash,
            account,
            by,
            root,
          ).map(item => visionProvider ? { ...item, payload: { ...(item.payload as Record<string, unknown>), described_provider: visionProvider }, uncertainty: { ...(item.uncertainty as Record<string, unknown>), described_provider: visionProvider } } : item),
        );
        standDown(file.path, file.contentHash);
        indexed++;
      } catch (error) {
        failed.push({
          path: file.path,
          because: error instanceof WatchError ? error.message : "could not be sampled",
        });
      }
      continue;
    }
    if (VIEWABLE.has(extension)) {

      let recognisedPage = false;
      let readAlready = false;

      let readPassages = 0;

      let wordsOnIt: { text: string; confidence: number; engine: string; setAside: number; lines: number } | null = null;

      const withdraw = (): void => {
        if (wordsOnIt === null) return;
        for (const id of options.supersedeByHash?.get(file.contentHash) ?? []) {
          if (!isHandCorrection(id)) supersede.add(id);
        }
      };
      if (optical !== null) {
        try {
          report(file.path, { code: "recognising" });
          const read = await readOptically(join(options.root, file.path), optical);

          const legible = read === null ? null : legibleLines(read);
          if (read !== null && legible !== null && usableRead(read) && legible.text.replace(/[^\p{L}\p{N}]/gu, "").length >= 12) {
            const repaired = repair
              ? repairText(legible.text, repair.confusions, repair.vocabulary)
              : { text: legible.text, applied: [] };
            if (read.confidence < RECOGNISED_ON_ITS_OWN) {
              wordsOnIt = { text: repaired.text, confidence: read.confidence, engine: read.engine, setAside: legible.setAside, lines: legible.kept + legible.setAside };
            } else {
              const before = contributions.length;
              contributions.push(
                ...recognizedContributions(
                  file.path,
                  file.contentHash,
                  {
                    ...read,
                    text: repaired.text,
                    limits:
                      read.limits +
                      (legible.setAside > 0
                        ? ` ${legible.setAside} of its ${legible.kept + legible.setAside} lines were set aside as marks the engine was ` +
                          `not sure were words.`
                        : "") +
                      (repaired.applied.length > 0
                        ? ` ${repaired.applied.length} word${repaired.applied.length === 1 ? " was" : "s were"} ` +
                          `repaired against words the store already holds.`
                        : ""),
                  },
                  root,

                  optical?.language,
                ),
              );
              readPassages = contributions.length - before;
              recognized.push(file.path);
              standDown(file.path, file.contentHash);

              indexed++;
              readAlready = true;

              recognisedPage = read.words.length >= 40;
            }
          }
        } catch (error) {

          failed.push({
            path: file.path,
            because: error instanceof OpticalError ? error.message : "could not be recognised",
          });
        }
      }
      if (recognisedPage) continue;
      if (!options.visionModel) {

        awaitingVision.push(file.path);
        nothing.push({ path: file.path, contentHash: file.contentHash, kind: "unseen" });
        withdraw();
        continue;
      }
      try {

        const held = described.get(descriptionKey(file.contentHash, options.visionModel, visionProvider));
        let seen: { text: string; model: string } | null = held ? { text: held.text, model: held.model } : null;
        if (!held) {

          const bytes = await read(join(options.root, file.path));

          const size = imageSize(bytes);
          if (!worthDescribing(size)) {
            tooSmall.push({ path: file.path, because: tooSmallToDescribe(size!) });
            withdraw();
            continue;
          }
          report(file.path, { code: "describing", values: { model: String(options.visionModel) } });
          seen = await describeOnceMore(bytes, options.visionReader ?? { model: options.visionModel });
        }
        if (seen && !held) await remember(file.contentHash, seen.model, seen.text);
        if (!seen) {

          if (!readAlready) {
            failed.push({ path: file.path, because: "the vision model saw nothing to report" });
          }
          withdraw();
          continue;
        }

        const words = wordsOnIt;
        const describedPieces = describedContributions(file.path, file.contentHash, seen.text, seen.model, root, readPassages);
        const wordPieces = words === null ? [] : describedContributions(file.path, file.contentHash,
          `Words the text recogniser (${words.engine}) read off it at ${Math.round(words.confidence * 100)}% confidence` +
            `${words.setAside > 0 ? `, ${words.setAside} of its ${words.lines} lines set aside as marks it was not sure were words` : ""}:\n${words.text}`,
          words.engine, root, readPassages + describedPieces.length);
        contributions.push(
          ...[...describedPieces, ...wordPieces].map((item) => {
            const byVision = describedPieces.includes(item);
            const payload = {
              ...(item.payload as Record<string, unknown>),
              ...(visionProvider && byVision ? { described_provider: visionProvider } : {}),
              ...(words ? { words_read_off_it: { recognized_by: words.engine, recognized_confidence: words.confidence, recognized_in: optical?.language ?? DEFAULT_OCR_LANGUAGE } } : {}),
            };
            const uncertainty = {
              ...(item.uncertainty as Record<string, unknown>),
              ...(visionProvider && byVision ? { described_provider: visionProvider } : {}),
              ...(words ? { limits: `The words read off it were recognised at ${Math.round(words.confidence * 100)}% confidence, and any of them may be misread.` } : {}),
            };
            return { ...item, payload, uncertainty };
          }),
        );
        if (words) recognized.push(file.path);
        pictures.push({ path: file.path, model: seen.model });
        standDown(file.path, file.contentHash);
        if (!readAlready) indexed++;
      } catch (error) {

        if (!readAlready) {
          failed.push({
            path: file.path,
            because: error instanceof DescribeError ? error.message : "could not be described",
          });
        }
        withdraw();
      }
      continue;
    }
    try {
      const bytes = await read(join(options.root, file.path));

      if (bytes.length === 0) {
        empty.push(file.path);
        nothing.push({ path: file.path, contentHash: file.contentHash, kind: "empty" });
        continue;
      }

      const workbook = extension === ".xlsx" ? workbookContributions(file.path, file.contentHash, bytes, root) : null;
      const decoded = workbook === null ? textOf(bytes, extension) : { marked: "", unread: workbook.unread };
      const { marked, unread } = decoded;

      const numbers = workbook === null && (TABLE_EXTENSIONS.has(extension) || GRID_EXTENSIONS.has(extension));
      const grid = numbers ? gridIn(marked) : null;
      const table = numbers && grid === null ? tableIn(marked, DECLARED_TABLES.has(extension)) : null;
      const pieces = workbook?.pieces ?? (grid !== null
        ? gridContributions(file.path, file.contentHash, grid, root)
        : table !== null
          ? tableContributions(file.path, file.contentHash, table, root)
          : (JSON_EXTENSIONS.has(extension) ? jsonContributions(file.path, file.contentHash, marked, root) : null) ??
            (CODE_LANGUAGES[extension] !== undefined
              ? codeContributions(file.path, file.contentHash, marked, root, extension)
              : contributionsFor(file.path, file.contentHash, marked, root, MARKUP.has(extension))));

      const scanned = "scanned" in decoded ? decoded.scanned ?? [] : [];
      const pageTexts = "pages" in decoded ? decoded.pages ?? [] : [];
      const scanReason = scanned.length > 0 ? scansUnread(scanned.length, pageTexts.length) : null;
      const renderer = scanned.length > 0 ? await pageRenderer() : null;
      const scans = scanned.length === 0 ? "none" : renderer === null ? "unrenderable" : optical === null && !options.visionModel ? "waiting" : "owed";
      const unreadHere = unread
        .filter((reason) => reason !== scanReason)
        .concat(scans === "unrenderable" ? [`${scanReason}, and ${NO_PAGE_RENDERER}`] : []);
      const owePages = (fresh: boolean): void => {
        pagesOwed.push({
          file, pages: [...scanned], scanned, pageCount: pageTexts.length, words: pageTexts,
          sizes: "pageSizes" in decoded ? decoded.pageSizes ?? [] : [], fresh,
        });
      };
      if (pieces.length === 0) {

        if ("broken" in decoded && decoded.broken !== undefined) {
          unreadable.push({ path: file.path, because: decoded.broken });
          nothing.push({ path: file.path, contentHash: file.contentHash, kind: "unreadable", because: decoded.broken });
          continue;
        }

        if (scans === "owed") {
          for (const reason of unreadHere) partial.push({ path: file.path, because: reason });
          owePages(true);
          nextPassage.set(file.contentHash, 0);
          continue;
        }

        if (scans === "waiting") {
          awaitingVision.push(file.path);
          nothing.push({ path: file.path, contentHash: file.contentHash, kind: "unseen" });
          continue;
        }

        for (const reason of unreadHere) failed.push({ path: file.path, because: reason });
        if (unreadHere.length === 0) failed.push({ path: file.path, because: "there is no text in it" });
        continue;
      }

      const layout = "pages" in decoded && decoded.pages !== undefined ? { pages: decoded.pages, placements: decoded.placements ?? [] } : undefined;

      const wholePages = new Set([...(scans === "owed" ? scanned : []), ...("readPages" in decoded ? decoded.readPages ?? [] : [])]);
      const found = figuresWanted
        ? await figuresIn(join(options.root, file.path), bytes, extension, layout, wholePages)
        : null;

      const pictures = found !== null && found.because === null && "images" in decoded && decoded.images !== undefined
        ? picturesUnread(decoded.images)
        : null;

      for (const reason of unreadHere) if (reason !== pictures) partial.push({ path: file.path, because: reason });
      if (found !== null) {
        if (found.because !== null) failed.push({ path: file.path, because: found.because });
        if (found.setAside !== null) partial.push({ path: file.path, because: found.setAside });
        if (found.figures.length > 0) {

          for (const piece of pieces) piece.payload = { ...(piece.payload as Record<string, unknown>), figures_found: found.figures.length };

          figuresOwed.push({ file, figures: found.figures, passage: pieces.length });
        }
      }
      if (scanned.length > 0) {

        for (const piece of pieces) piece.payload = { ...(piece.payload as Record<string, unknown>), pages_scanned: scanned.length };
        if (scans === "owed") owePages(false);
        if (scans === "waiting") {
          awaitingVision.push(file.path);
          nothing.push({ path: file.path, contentHash: file.contentHash, kind: "unseen", pages: { blank: [], unseen: [...scanned] } });
        }
      }
      nextPassage.set(file.contentHash, pieces.length);
      contributions.push(...pieces);

      standDown(file.path, file.contentHash);
      indexed++;
    } catch (error) {
      failed.push({
        path: file.path,
        because: error instanceof Error ? error.message : "could not be read",
      });
    }
  }

  const halted = (): boolean => options.signal?.aborted === true;

  let deferredBegun = false;
  const beforeDeferred = async (): Promise<void> => {
    if (deferredBegun) return between();
    deferredBegun = true;
    settle();
    await write();
  };

  finished = plan.toRead.length;
  const describing = (path: string, index: number, of: number) => (model: string): void =>
    report(path, { code: "describing-figure", values: { figure: index, of, model } });

  if (options.figuresHeld !== undefined || options.knownNothing !== undefined) {
    for (const file of plan.unchanged) {
      if (halted()) break;
      if (!SCANNED_DOCUMENT.test(file.path)) continue;
      const known = options.knownNothing?.get(file.path);
      const ledger = known !== undefined && known.contentHash === file.contentHash ? known.pages : undefined;
      const blank = ledger?.blank ?? [];

      const unseen = options.visionModel ? [] : ledger?.unseen ?? [];
      const carry = (): void => {
        if (ledger === undefined || known === undefined || blank.length + unseen.length === 0) return;
        nothing.push({ path: file.path, contentHash: file.contentHash, kind: unseen.length > 0 ? "unseen" : "empty", pages: { blank, unseen } });
        if (unseen.length > 0 && !awaitingVision.includes(file.path)) awaitingVision.push(file.path);
      };
      const held = options.figuresHeld?.get(file.contentHash);

      const queued = pagesOwed.some((owed) => owed.file.contentHash === file.contentHash);
      if (held?.scanned === undefined || queued || !pagesOwedBy(held, blank.length + unseen.length)) {
        carry();
        continue;
      }
      const renderer = await pageRenderer();
      if (renderer === null || (optical === null && !options.visionModel)) {
        carry();
        continue;
      }
      let layout: PdfLayout;
      try {
        layout = pdfLayout(await read(join(options.root, file.path)));
      } catch {
        carry();
        continue;
      }
      const settled = new Set([...(held.pages ?? []), ...blank, ...unseen]);
      const scanned = layout.scanned ?? [];
      const pages = scanned.filter((page) => !settled.has(page));
      if (pages.length === 0) {
        carry();
        continue;
      }
      pagesOwed.push({
        file, pages, scanned, pageCount: layout.pages.length, words: layout.pages, sizes: layout.sizes ?? [], fresh: false,
        known: { blank, unseen },
      });
      nextPassage.set(file.contentHash, Math.max(nextPassage.get(file.contentHash) ?? 0, held.next));
    }
  }

  const readScannedPage = async (
    renderer: PageRenderer,
    owed: (typeof pagesOwed)[number],
    page: number,
    scratch: string,

    mayDescribe: boolean,
  ): Promise<
    | { kind: "recognised"; read: { text: string; confidence: number; engine: string; limits: string } }
    | { kind: "described"; text: string; model: string }
    | { kind: "blank" }
    | { kind: "unseen" }
    | { kind: "later" }
  > => {
    const pdf = join(options.root, owed.file.path);
    const size = owed.sizes[page - 1];
    const gray = await renderer.render(pdf, page, { dpi: scanDpi(size), as: "gray", into: scratch });
    if (optical !== null) {
      const read = await readOptically(gray, optical);
      const legible = read === null ? null : legibleLines(read);

      const own = (owed.words[page - 1] ?? "").replace(/[^\p{L}\p{N}]/gu, "").length;
      if (read !== null && legible !== null && usableRead(read) && legible.text.replace(/[^\p{L}\p{N}]/gu, "").length - own >= 12) {
        const repaired = repair ? repairText(legible.text, repair.confusions, repair.vocabulary) : { text: legible.text, applied: [] };
        return {
          kind: "recognised",
          read: {
            text: repaired.text,
            confidence: read.confidence,
            engine: read.engine,

            limits:
              read.limits.replace(CAVEAT_OPENING, `${CAVEAT_OPENING} of page ${page}, a scan with no text in it,`) +
              (legible.setAside > 0
                ? ` ${legible.setAside} of its ${legible.kept + legible.setAside} lines were set aside as marks the engine was not sure were words.`
                : "") +
              (repaired.applied.length > 0
                ? ` ${repaired.applied.length} word${repaired.applied.length === 1 ? " was" : "s were"} repaired against words the store already holds.`
                : ""),
          },
        };
      }
    }

    const plain = await plainFigures([{ id: `page-${page}.tif`, bytes: await readFile(gray), mediaType: "image/tiff", slide: null, page, context: "" }]);
    if (plain.blank > 0) return { kind: "blank" };
    if (!options.visionModel) return { kind: "unseen" };
    if (!mayDescribe) return { kind: "later" };

    const shown = await renderer.render(pdf, page, { dpi: scanDpi(size, undefined, VISION_MAX_SIDE), as: "colour", into: scratch });
    const seen = await describeFigure(
      { id: `page-${page}`, bytes: await readFile(shown), mediaType: "image/png", slide: null, page, context: "" },
      (model) => report(owed.file.path, { code: "describing-page", values: { page, model } }),
      scannedPagePrompt(page, owed.pageCount, owed.words[page - 1] ?? ""),
    );
    if (seen === null) throw new DescribeError("the vision model saw nothing on it to report");
    return { kind: "described", text: seen.text, model: seen.model };
  };

  for (const owed of pagesOwed) {
    if (halted()) break;
    const renderer = await pageRenderer();
    if (renderer === null) break;
    const { path, contentHash } = owed.file;
    const blank = [...(owed.known?.blank ?? [])];
    const unseen = [...(owed.known?.unseen ?? [])];
    const tally = scansRead.get(path) ?? { recognised: 0, described: 0 };
    let stored = 0;
    let unreadHere = 0;
    let whole = true;
    let describedHere = 0;
    let later = 0;
    for (const page of owed.pages) {
      if (halted()) { whole = false; break; }
      await beforeDeferred();

      if (options.beforeEachFile) await options.beforeEachFile({ heavy: true });
      if (halted()) { whole = false; break; }
      const position = owed.scanned.indexOf(page) + 1;
      report(path, owed.scanned.length === owed.pageCount
        ? { code: "recognising-page", values: { page, pages: owed.pageCount } }
        : { code: "recognising-scanned-page", values: { page, scanned: position, of: owed.scanned.length } });
      const scratch = await mkdtemp(join(tmpdir(), "imbra-scan-"));
      try {
        const outcome = await readScannedPage(renderer, owed, page, scratch, describedHere < PAGES_DESCRIBED_PER_DOCUMENT);
        if (outcome.kind === "blank") { blank.push(page); continue; }
        if (outcome.kind === "unseen") { unseen.push(page); continue; }

        if (outcome.kind === "later") { later++; continue; }
        if (outcome.kind === "described") describedHere++;
        const at = { path, root, contentHash, page, scanned: owed.scanned.length, source: join(options.root, path) };
        const from = nextPassage.get(contentHash) ?? 0;
        const made = outcome.kind === "recognised"
          ? scannedPageContributions(at, outcome.read, from, optical?.language)
          : describedPageContributions(at, outcome.text, outcome.model, from).map((item) => visionProvider
            ? { ...item, payload: { ...(item.payload as Record<string, unknown>), described_provider: visionProvider }, uncertainty: { ...(item.uncertainty as Record<string, unknown>), described_provider: visionProvider } }
            : item);

        if (owed.fresh && stored === 0) {
          standDown(path, contentHash);
          indexed++;
        }
        nextPassage.set(contentHash, from + made.length);
        contributions.push(...made);
        stored += made.length;
        if (outcome.kind === "recognised") tally.recognised++;
        else tally.described++;
        scansRead.set(path, tally);
      } catch (error) {

        unreadHere++;
        pagesUnread.push({ path, because: `page ${page}: ${error instanceof Error ? error.message.slice(0, 240) : "no reason given"}` });
      } finally {
        await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
      }
    }
    if (later > 0) {
      pagesTruncated.push({
        path,
        because: `has ${describedHere + later} scanned pages the recogniser read no words on; ${describedHere} were described, ` +
          `and reading the folder again describes more`,
      });
    }

    if (owed.fresh && stored === 0 && whole && unreadHere === 0 && later === 0) {
      if (unseen.length > 0) {
        if (!awaitingVision.includes(path)) awaitingVision.push(path);
        nothing.push({ path, contentHash, kind: "unseen" });
      } else if (blank.length > 0) {
        empty.push(path);
        nothing.push({ path, contentHash, kind: "empty" });
      }
    } else if (blank.length + unseen.length > 0) {
      nothing.push({
        path, contentHash, kind: unseen.length > 0 ? "unseen" : "empty",
        pages: { blank: [...new Set(blank)].sort((a, b) => a - b), unseen: [...new Set(unseen)].sort((a, b) => a - b) },
      });
      if (unseen.length > 0 && !awaitingVision.includes(path)) awaitingVision.push(path);
    }
  }

  for (const owed of figuresOwed) {
    if (halted()) break;

    let passage = nextPassage.get(owed.file.contentHash) ?? owed.passage;
    let described = 0;
    const of = Math.min(owed.figures.length, FIGURES_PER_DOCUMENT);
    for (const [index, figure] of owed.figures.entries()) {
      if (halted()) break;
      if (described >= FIGURES_PER_DOCUMENT) {
        tooMany.push({
          path: owed.file.path,
          because: `has ${owed.figures.length} figures; the first ${FIGURES_PER_DOCUMENT} were described`,
        });
        break;
      }
      await beforeDeferred();

      if (options.beforeEachFile) await options.beforeEachFile({ heavy: true });
      if (halted()) break;
      try {
        const seen = await describeFigure(figure, describing(owed.file.path, index + 1, of));
        if (seen === null) continue;
        const made = figureContributions(
          owed.file.path, owed.file.contentHash, figure, seen.text, seen.model, root, passage,
        );
        passage += made.length;
        nextPassage.set(owed.file.contentHash, passage);
        contributions.push(...made);
        described++;
        figures++;
      } catch (error) {

        figuresUnread.push({ path: owed.file.path, because: error instanceof Error ? error.message : "no reason given" });
      }
    }
  }

  if (figuresWanted && options.figuresHeld) {
    for (const file of plan.unchanged) {
      if (halted()) break;
      await between();
      const extension = extname(file.path).toLowerCase();
      const held = options.figuresHeld.get(file.contentHash);
      if (held === undefined || !(FIGURES_REVISITED.has(extension) || figuresOwedBy(held))) continue;
      let found: { figures: Figure[]; because: string | null; setAside: string | null };
      try {
        const bytes = await read(join(options.root, file.path));

        const layout = extension === ".pdf" ? pdfLayout(bytes) : undefined;
        const readable = layout?.scanned?.length && (await pageRenderer()) !== null && (optical !== null || options.visionModel);
        found = await figuresIn(join(options.root, file.path), bytes, extension, layout,
          new Set([...(readable ? layout!.scanned! : []), ...(layout?.readPages ?? [])]));
      } catch {
        continue;
      }
      const room = Math.max(0, FIGURES_PER_DOCUMENT - held.figures.size);

      let passage = Math.max(held.next, nextPassage.get(file.contentHash) ?? 0);
      const missing = found.figures.filter((each) => !held.figures.has(each.id)).slice(0, room);
      for (const [index, figure] of missing.entries()) {
        if (halted()) break;
        await beforeDeferred();
        if (options.beforeEachFile) await options.beforeEachFile({ heavy: true });
        if (halted()) break;
        try {
          const seen = await describeFigure(figure, describing(file.path, index + 1, missing.length));
          if (seen === null) continue;
          const made = figureContributions(file.path, file.contentHash, figure, seen.text, seen.model, root, passage);
          passage += made.length;
          nextPassage.set(file.contentHash, passage);
          contributions.push(...made);
          figures++;
        } catch (error) {
          figuresUnread.push({ path: file.path, because: error instanceof Error ? error.message : "no reason given" });
        }
      }
    }
  }

  settle();

  for (const id of leavingIds) if (!isHandCorrection(id)) supersede.add(id);

  await write();

  const walkedPaths = new Set([...plan.toRead, ...plan.unchanged].map((f) => f.path));
  let orphaned = 0;
  for (const [path, ids] of options.supersedeByPath ?? []) {
    if (walkedPaths.has(path) || leaving.has(path)) continue;

    if (options.rootedPaths && !options.rootedPaths.has(path)) continue;
    orphaned += existing ? ids.filter((id) => existing.get(id)?.retired !== true).length : ids.length;
  }

  return {
    root: options.root,
    indexed,
    orphaned,
    passages,
    ...(current > 0 ? { current } : {}),
    ...(credentialsRemoved > 0 ? { credentialsRemoved } : {}),
    unchanged: plan.unchanged.length + unchangedSources,
    ...(heldElsewhere > 0 ? { heldElsewhere } : {}),

    ...(() => {
      const movedFrom = new Set(moved.map((each) => each.from));
      const departed = [...leaving].filter(([path]) => !movedFrom.has(path));
      const passages = departed.reduce((sum, [, ids]) => sum + ids.length, 0);
      return passages > 0 ? { gone: { files: departed.length, passages } } : {};
    })(),
    ...(moved.length > 0 ? { moved } : {}),
    awaitingVision,
    ...(unreadable.length > 0 ? { unreadable } : {}),
    ...(partial.length > 0 ? { partial } : {}),
    ...(tooSmall.length > 0 ? { tooSmall } : {}),
    ...(duplicates.length > 0 ? { duplicates } : {}),
    recognized,
    ...(pictures.length > 0 ? { described: pictures } : {}),
    ...(empty.length > 0 ? { empty } : {}),
    ...(nothing.length > 0 ? { nothing } : {}),

    ...(figuresWanted ? { figures } : {}),
    ...(tooMany.length > 0 ? { figuresTruncated: tooMany } : {}),
    ...(figuresUnread.length > 0 ? { figuresUnread } : {}),
    ...(scansRead.size > 0 ? { scans: [...scansRead].map(([path, read]) => ({ path, ...read })) } : {}),
    ...(pagesUnread.length > 0 ? { pagesUnread } : {}),
    ...(pagesTruncated.length > 0 ? { pagesTruncated } : {}),
    awaitingHearing,
    failed,
    skipped: plan.skipped,
    ...(walked.stopped ? { walkStopped: walked.stopped.because } : {}),
  };
}

export function indexedHashes(
  items: ReadonlyArray<{ id?: unknown; payload?: unknown; modality?: unknown }>,

  revision?: number,
  language: string = DEFAULT_OCR_LANGUAGE,

  hearing?: string | null,

  retired?: ReadonlySet<string>,

  retirements?: Retirements,
): Set<string> {
  const hashes = new Set<string>();
  const stale = new Set<string>();
  const refining = hearingToken(hearing);

  const handSlots = new Set<string>();
  let settled = new Set<string>();
  if (retired !== undefined && retirements !== undefined && retirements.byHand.size > 0) {
    const touched = new Set<string>();
    for (const item of items) {
      if (typeof item.id !== "string" || !retirements.byHand.has(item.id)) continue;
      const hash = (item.payload as { content_hash?: unknown } | undefined)?.content_hash;
      if (typeof hash !== "string") continue;
      touched.add(hash);
      handSlots.add(readingSlot(item.id));
    }
    const passages: Array<{ id: string; contentHash: string; byHand: boolean; lost: boolean }> = [];
    for (const item of items) {
      const payload = item.payload as { content_hash?: unknown; basis?: unknown } | undefined;
      if (typeof item.id !== "string" || typeof payload?.content_hash !== "string" || !touched.has(payload.content_hash)) continue;
      const byHand = retired.has(item.id) && retirements.byHand.has(item.id);
      const another = (payload.basis === "recognized" && languageOf(item.id) !== language) ||
        (refining !== "" && item.modality === "audio" && hearingOf(item.id) !== refining);
      passages.push({ id: item.id, contentHash: payload.content_hash, byHand: byHand && !another, lost: retired.has(item.id) && retirements.lost.has(item.id) });
    }
    settled = settledByHand(passages);
  }
  if (retired && retired.size > 0) items = items.filter((item) => typeof item.id !== "string" || !retired.has(item.id));

  const asDigits = new Map<string, { numeric: number; total: number; table: boolean }>();
  for (const item of items) {
    const payload = item.payload as { content_hash?: unknown; path?: unknown } | undefined;
    if (!payload || typeof payload.content_hash !== "string" || typeof payload.path !== "string") continue;
    if (!TABLE_EXTENSIONS.has(extname(payload.path).toLowerCase())) continue;
    const held = asDigits.get(payload.content_hash) ?? { numeric: 0, total: 0, table: false };
    if (typeof item.id === "string" && formOf(item.id) === TABLE_FORM) held.table = true;
    const text = (item as { text_surface?: unknown }).text_surface;
    held.total += 1;
    if (typeof text === "string" && isMostlyNumeric(text)) held.numeric += 1;
    asDigits.set(payload.content_hash, held);
  }
  const readAsDigits = new Set([...asDigits].filter(([, held]) => !held.table && held.numeric > 0 && held.numeric * 2 >= held.total).map(([hash]) => hash));

  const correctedSlots = new Set<string>();
  for (const item of items) {
    if (typeof item.id !== "string" || !isHandCorrection(item.id)) continue;
    const from = (item.payload as { corrected_from?: unknown } | undefined)?.corrected_from;
    if (typeof from === "string") correctedSlots.add(readingSlot(from));
  }
  for (const item of items) {
    const payload = item.payload as { content_hash?: unknown; basis?: unknown } | undefined;
    if (!payload || typeof payload.content_hash !== "string") continue;

    if (typeof item.id === "string" && isHandCorrection(item.id)) {
      hashes.add(payload.content_hash);
      continue;
    }
    const slot = typeof item.id === "string" && (correctedSlots.size > 0 || handSlots.size > 0) ? readingSlot(item.id) : undefined;
    if (slot !== undefined && (correctedSlots.has(slot) || handSlots.has(slot))) {
      stale.add(payload.content_hash);
      continue;
    }
    if (readAsDigits.has(payload.content_hash)) continue;

    if (refining !== "" && item.modality === "audio" && typeof item.id === "string" && hearingOf(item.id) !== refining) {
      continue;
    }

    if (payload.basis === "recognized" && typeof item.id === "string" && languageOf(item.id) !== language) {
      continue;
    }

    if (typeof item.id === "string") {
      const reader = readerOf(item);
      const current = revision === undefined ? isCurrentReading(item.id, reader) : revisionOf(item.id) === revision;
      if (!current) {
        if (retired !== undefined && (revision === undefined ? isStaleReading(item.id, reader) : revisionOf(item.id) < revision)) {
          stale.add(payload.content_hash);
        }
        continue;
      }
    }
    hashes.add(payload.content_hash);
  }

  for (const hash of settled) if (!readAsDigits.has(hash)) hashes.add(hash);

  for (const hash of stale) hashes.delete(hash);
  return hashes;
}

export function supersedableByHash(
  items: ReadonlyArray<{ id?: unknown; payload?: unknown; modality?: unknown }>,

  revision?: number,

  hearing?: string | null,

  retired?: ReadonlySet<string>,
): Map<string, string[]> {
  const byHash = new Map<string, string[]>();
  const refining = hearingToken(hearing);
  for (const item of items) {
    if (typeof item.id !== "string") continue;
    if (retired?.has(item.id)) continue;
    const payload = item.payload as { content_hash?: unknown } | undefined;
    const hash = typeof payload?.content_hash === "string" ? payload.content_hash : undefined;
    if (hash === undefined) continue;
    const olderDecoder = revision === undefined ? isStaleReading(item.id, readerOf(item)) : revisionOf(item.id) < revision;
    const weakerHearing = refining !== "" && item.modality === "audio" && hearingOf(item.id) !== refining;
    if (!olderDecoder && !weakerHearing) continue;
    byHash.set(hash, [...(byHash.get(hash) ?? []), item.id]);
  }
  return byHash;
}

export function figuresHeldIn(
  items: ReadonlyArray<{ id?: unknown; payload?: unknown; modality?: unknown }>,

  revision?: number,

  retired?: ReadonlySet<string>,

  retirements?: Retirements,
): Map<string, { figures: Set<string>; next: number; found?: number; pages: Set<number>; scanned?: number }> {
  type Held = { figures: Set<string>; next: number; found?: number; pages: Set<number>; scanned?: number };
  const held = new Map<string, Held>();
  for (const item of items) {
    const payload = item.payload as {
      content_hash?: unknown; figure?: unknown; figures_found?: unknown; page?: unknown; pages_scanned?: unknown;
    } | undefined;
    if (typeof item.id !== "string" || typeof payload?.content_hash !== "string") continue;
    const byHand = retired?.has(item.id) === true && retirements?.byHand.has(item.id) === true;
    if (!byHand && (revision === undefined ? !isCurrentReading(item.id, readerOf(item)) : revisionOf(item.id) !== revision)) continue;
    if (!byHand && retired?.has(item.id)) continue;
    const entry: Held = held.get(payload.content_hash) ?? { figures: new Set<string>(), next: 0, pages: new Set<number>() };
    const ordinal = /[.#](\d+)$/.exec(item.id);
    if (ordinal) entry.next = Math.max(entry.next, Number(ordinal[1]) + 1);
    if (typeof payload.figure === "string") entry.figures.add(payload.figure);
    if (typeof payload.figures_found === "number" && Number.isInteger(payload.figures_found) && payload.figures_found > 0) {
      entry.found = Math.max(entry.found ?? 0, payload.figures_found);
    }
    if (typeof payload.pages_scanned === "number" && Number.isInteger(payload.pages_scanned) && payload.pages_scanned > 0) {
      entry.scanned = Math.max(entry.scanned ?? 0, payload.pages_scanned);

      if (typeof payload.page === "number" && Number.isInteger(payload.page) && payload.figure === undefined) entry.pages.add(payload.page);
    }
    held.set(payload.content_hash, entry);
  }
  return held;
}

export function revisionOf(id: string): number {
  const match = /#r(\d+)\./.exec(id);
  return match ? Number(match[1]) : 1;
}

export function withGeneration(id: string, generation: number): string {
  const at = id.indexOf("#");
  const head = (at < 0 ? id : id.slice(0, at)).replace(/~\d+$/, "");
  return `${head}${generation > 1 ? `~${generation}` : ""}${at < 0 ? "" : id.slice(at)}`;
}

export function generationOf(id: string): number {
  const match = /~(\d+)(?:#|$)/.exec(id);
  return match ? Number(match[1]) : 1;
}

export function hashPrefixOf(id: string): string | null {
  const match = /^file:([0-9a-f]+)(?:~\d+)?#/.exec(id);
  return match ? match[1]! : null;
}

export interface HeldPassage {

  retired: boolean;
  contentHash?: string;
  path?: string;
  root?: string;

  text?: string;

  reader?: Reader;

  corrects?: string;

  byHand?: boolean;

  lost?: boolean;
}

export function heldPassages(
  items: ReadonlyArray<{ id?: unknown; payload?: unknown; text_surface?: unknown; modality?: unknown }>,
  retired: ReadonlySet<string>,
  retirements?: Retirements,
): Map<string, HeldPassage> {
  const held = new Map<string, HeldPassage>();
  for (const item of items) {
    if (typeof item.id !== "string") continue;
    const payload = (item.payload ?? {}) as { content_hash?: unknown; path?: unknown; root?: unknown; corrected_from?: unknown };
    held.set(item.id, {
      retired: retired.has(item.id),
      ...(retired.has(item.id) && retirements?.byHand.has(item.id) ? { byHand: true } : {}),
      ...(retired.has(item.id) && retirements?.lost.has(item.id) ? { lost: true } : {}),
      ...(isHandCorrection(item.id) && typeof payload.corrected_from === "string" ? { corrects: payload.corrected_from } : {}),
      ...(typeof payload.content_hash === "string" ? { contentHash: payload.content_hash } : {}),
      ...(typeof payload.path === "string" ? { path: payload.path } : {}),
      ...(typeof payload.root === "string" ? { root: payload.root } : {}),
      ...(typeof item.text_surface === "string" ? { text: item.text_surface } : {}),
      reader: readerOf(item),
    });
  }
  return held;
}

async function isGone(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return false;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR";
  }
}

export function rootId(root: string): string {
  return createHash("sha256").update(root).digest("hex").slice(0, 16);
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}
