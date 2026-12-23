import { createHash, randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, mkdir, open, readFile, realpath, rename, rm, type FileHandle } from "node:fs/promises";
import { basename, dirname, extname, join, posix } from "node:path";
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

import { refuse as fail, resolveLibraryFile, type LibraryFile } from "./library-file.js";

export const SPREADSHEET_LIMITS = {

  bytes: 25 * 1024 * 1024,

  partBytes: 256 * 1024 * 1024,
  rows: 5_000,
  columns: 200,
  edits: 10_000,

  cellText: 32_767,
} as const;

export type SpreadsheetCellKind = "number" | "boolean" | "error" | "formula";

export interface SpreadsheetSheet {
  name: string;
  rows: number;
  columns: number;
  truncated: boolean;
  total_rows?: number;
  total_columns?: number;

  cells: string[][];

  kinds: Record<string, SpreadsheetCellKind>;
}

export interface SpreadsheetDocument {
  schema_version: "1.0.0";
  path: string;
  name: string;
  sha256: string;
  size_bytes: number;
  modified_at: string;
  sheets: SpreadsheetSheet[];
}

export interface SpreadsheetEdit {
  sheet: string;
  cell: string;
  value: string;
}

export interface SpreadsheetSaved {
  path: string;
  sha256: string;
  previous_sha256: string;
  backup_path: string;
  edited: number;
  edited_cells: Array<{ sheet: string; cell: string }>;

  reread_path: string;
}

function parseCellReference(reference: string): { row: number; column: number } | null {
  const match = /^([A-Za-z]{1,3})([1-9][0-9]{0,6})$/.exec(reference);
  if (!match) return null;
  let column = 0;
  for (const letter of match[1]!.toUpperCase()) column = column * 26 + (letter.charCodeAt(0) - 64);
  const row = Number(match[2]);
  return column <= 16_384 && row <= 1_048_576 ? { row, column } : null;
}

function cellReference(row: number, column: number): string {
  let letters = "";
  for (let n = column; n > 0; n = Math.floor((n - 1) / 26)) letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  return `${letters}${row}`;
}

interface Area {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

function areaOf(reference: string | undefined): Area | null {
  if (!reference) return null;
  const [first = "", last = first] = reference.replace(/\$/g, "").split(":");
  const a = parseCellReference(first);
  const b = parseCellReference(last);
  if (!a || !b) return null;
  return { top: Math.min(a.row, b.row), left: Math.min(a.column, b.column), bottom: Math.max(a.row, b.row), right: Math.max(a.column, b.column) };
}

const covers = (area: Area, row: number, column: number): boolean =>
  row >= area.top && row <= area.bottom && column >= area.left && column <= area.right;

const NAMED_ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

function decodeText(raw: string): string {
  let text = raw.includes("\r") ? raw.replace(/\r\n?/g, "\n") : raw;
  if (text.includes("&")) {
    text = text.replace(/&(?:#(\d+)|#x([0-9A-Fa-f]+)|(lt|gt|amp|quot|apos));/g, (whole, decimal?: string, hex?: string, named?: string) => {
      if (named !== undefined) return NAMED_ENTITIES[named]!;
      const code = decimal !== undefined ? Number(decimal) : parseInt(hex!, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    });
  }
  return text.includes("_x") ? text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))) : text;
}

function encodeText(value: string): string {

  const guarded = value.replace(/_(?=x[0-9A-Fa-f]{4}_)/g, "_x005F_");
  let out = "";
  for (const character of guarded) {
    const code = character.codePointAt(0)!;
    if (character === "&") out += "&amp;";
    else if (character === "<") out += "&lt;";
    else if (character === ">") out += "&gt;";
    else if (code === 0x09 || code === 0x0a) out += character;
    else if (code < 0x20 || code === 0xfffe || code === 0xffff || (code >= 0xd800 && code <= 0xdfff)) {
      out += `_x${code.toString(16).toUpperCase().padStart(4, "0")}_`;
    } else out += character;
  }
  return out;
}

interface Tag {

  start: number;

  end: number;
  closing: boolean;
  selfClosing: boolean;

  qualified: string;
  local: string;
  attributes: string;
}

const TAG = /<(\/?)([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)((?:[^>"'/]|"[^"]*"|'[^']*'|\/(?!>))*)(\/?)>/y;

function nextTag(xml: string, from: number): Tag | null {
  let at = from;
  for (;;) {
    const open = xml.indexOf("<", at);
    if (open < 0) return null;
    const next = xml.charCodeAt(open + 1);
    if (next === 0x21 || next === 0x3f) {
      const terminator = xml.startsWith("<!--", open) ? "-->" : xml.startsWith("<![CDATA[", open) ? "]]>" : next === 0x3f ? "?>" : ">";
      const close = xml.indexOf(terminator, open + 2);
      if (close < 0) fail("invalid_data", "A part of this workbook ends inside a comment or declaration.");
      at = close + terminator.length;
      continue;
    }
    TAG.lastIndex = open;
    const match = TAG.exec(xml);
    if (!match) fail("invalid_data", "A part of this workbook is not well-formed XML.");
    const qualified = match[2]!;
    return {
      start: open,
      end: TAG.lastIndex,
      closing: match[1] === "/",
      selfClosing: match[4] === "/",
      qualified,
      local: qualified.slice(qualified.indexOf(":") + 1),
      attributes: match[3]!,
    };
  }
}

function closingTag(xml: string, open: Tag): { start: number; end: number } {
  const needle = `</${open.qualified}`;
  for (let from = open.end; ; ) {
    const start = xml.indexOf(needle, from);
    if (start < 0) fail("invalid_data", `A <${open.qualified}> element in this workbook is never closed.`);

    const after = xml.charCodeAt(start + needle.length);
    if (after === 0x3e || after === 0x20 || after === 0x09 || after === 0x0a || after === 0x0d) {
      return { start, end: xml.indexOf(">", start) + 1 };
    }
    from = start + needle.length;
  }
}

const attributePatterns = new Map<string, RegExp>();

function attribute(attributes: string, name: string): string | undefined {
  let pattern = attributePatterns.get(name);
  if (pattern === undefined) {
    pattern = new RegExp(`(?:^|\\s)${name.replace(/[.:]/g, "\\$&")}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
    attributePatterns.set(name, pattern);
  }
  const match = pattern.exec(attributes);
  return match ? decodeText(match[1] ?? match[2] ?? "") : undefined;
}

function withoutAttributes(attributes: string, names: readonly string[]): string {
  return attributes.replace(/(\s+)([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)\s*=\s*("[^"]*"|'[^']*')/g, (whole, _space: string, name: string) =>
    names.includes(name) ? "" : whole,
  );
}

interface Splice {
  start: number;
  end: number;
  text: string;
}

function applySplices(text: string, splices: Splice[]): string {
  const ordered = splices
    .map((splice, order) => ({ ...splice, order }))
    .sort((a, b) => a.start - b.start || Number(a.end > a.start) - Number(b.end > b.start) || a.order - b.order);
  const pieces: string[] = [];
  let at = 0;
  for (const splice of ordered) {
    pieces.push(text.slice(at, splice.start), splice.text);
    at = Math.max(at, splice.end);
  }
  pieces.push(text.slice(at));
  return pieces.join("");
}

interface ZipRecord {
  name: string;
  flags: number;
  method: number;
  crc: number;
  compressedSize: number;
  localOffset: number;
  dataStart: number;

  localEnd: number;

  central: Buffer;
}

interface Zip {
  buffer: Buffer;
  records: ZipRecord[];
  byName: Map<string, ZipRecord>;
  comment: Buffer;
}

const LOCAL_FILE = 0x04034b50;
const CENTRAL_FILE = 0x02014b50;
const END_OF_DIRECTORY = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const DATA_DESCRIPTOR = 0x08074b50;
const ZIP64 = "This workbook is a zip64 archive, which is not written here.";

function readZip(buffer: Buffer): Zip {

  if (buffer.length >= 8 && buffer.readUInt32LE(0) === 0xe011cfd0 && buffer.readUInt32LE(4) === 0xe11ab1a1) {
    fail("unsupported", "This workbook is encrypted or in the old binary format; only an unencrypted .xlsx can be opened here.");
  }
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 0xffff); i--) {
    if (buffer.readUInt32LE(i) === END_OF_DIRECTORY && i + 22 + buffer.readUInt16LE(i + 20) <= buffer.length) {
      end = i;
      break;
    }
  }
  if (end < 0) fail("invalid_data", "This file is not a readable .xlsx: it is not a zip archive.");
  const count = buffer.readUInt16LE(end + 10);
  const directorySize = buffer.readUInt32LE(end + 12);
  const directoryOffset = buffer.readUInt32LE(end + 16);
  if ((end >= 20 && buffer.readUInt32LE(end - 20) === ZIP64_LOCATOR) || count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    fail("unsupported", ZIP64);
  }
  if (buffer.readUInt16LE(end + 4) !== 0 || buffer.readUInt16LE(end + 6) !== 0 || buffer.readUInt16LE(end + 8) !== count) {
    fail("unsupported", "This workbook is split across several archive volumes.");
  }
  const malformed = "This file is not a readable .xlsx: its zip directory is malformed.";
  if (directoryOffset + directorySize > end) fail("invalid_data", malformed);

  const records: ZipRecord[] = [];
  let at = directoryOffset;
  for (let i = 0; i < count; i++) {
    if (at + 46 > end || buffer.readUInt32LE(at) !== CENTRAL_FILE) fail("invalid_data", malformed);
    const flags = buffer.readUInt16LE(at + 8);
    const crc = buffer.readUInt32LE(at + 16);
    const compressedSize = buffer.readUInt32LE(at + 20);
    const uncompressedSize = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const recordEnd = at + 46 + nameLength + extraLength + buffer.readUInt16LE(at + 32);
    const localOffset = buffer.readUInt32LE(at + 42);
    if (recordEnd > end) fail("invalid_data", malformed);
    if ([compressedSize, uncompressedSize, localOffset].includes(0xffffffff) || hasExtraField(buffer, at + 46 + nameLength, extraLength, 0x0001)) {
      fail("unsupported", ZIP64);
    }
    if (buffer.readUInt16LE(at + 34) !== 0) fail("unsupported", "This workbook is split across several archive volumes.");
    const name = buffer.toString("utf8", at + 46, at + 46 + nameLength);
    if (flags & 0x0001) fail("unsupported", `This workbook's ${name} is encrypted.`);
    if (localOffset + 30 > directoryOffset || buffer.readUInt32LE(localOffset) !== LOCAL_FILE) fail("invalid_data", malformed);
    const dataStart = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28);
    let localEnd = dataStart + compressedSize;
    if (flags & 0x0008) localEnd += descriptorLength(buffer, localEnd, crc, directoryOffset);
    if (localEnd > directoryOffset) fail("invalid_data", malformed);
    records.push({ name, flags, method: buffer.readUInt16LE(at + 10), crc, compressedSize, localOffset, dataStart, localEnd, central: buffer.subarray(at, recordEnd) });
    at = recordEnd;
  }

  const ordered = [...records].sort((a, b) => a.localOffset - b.localOffset);
  for (let i = 1; i < ordered.length; i++) {
    if (ordered[i]!.localOffset < ordered[i - 1]!.localEnd) fail("invalid_data", malformed);
  }
  const byName = new Map<string, ZipRecord>();
  for (const record of records) {
    if (!byName.has(record.name)) byName.set(record.name, record);
    if (!byName.has(record.name.toLowerCase())) byName.set(record.name.toLowerCase(), record);
  }
  return { buffer, records, byName, comment: buffer.subarray(end + 22, end + 22 + buffer.readUInt16LE(end + 20)) };
}

function hasExtraField(buffer: Buffer, at: number, length: number, id: number): boolean {
  for (let i = at; i + 4 <= at + length; i += 4 + buffer.readUInt16LE(i + 2)) {
    if (buffer.readUInt16LE(i) === id) return true;
  }
  return false;
}

function descriptorLength(buffer: Buffer, at: number, crc: number, limit: number): number {
  const signed = at + 16 <= limit && buffer.readUInt32LE(at) === DATA_DESCRIPTOR;
  if (signed && buffer.readUInt32LE(at + 4) === crc) return 16;
  if (at + 12 <= limit && buffer.readUInt32LE(at) === crc) return 12;
  return signed ? 16 : 12;
}

function entry(zip: Zip, name: string): ZipRecord | null {
  return zip.byName.get(name) ?? zip.byName.get(name.toLowerCase()) ?? null;
}

function inflate(zip: Zip, record: ZipRecord): Buffer {
  const raw = zip.buffer.subarray(record.dataStart, record.dataStart + record.compressedSize);
  const limit = SPREADSHEET_LIMITS.partBytes;
  let bytes: Buffer;
  if (record.method === 0) {
    bytes = Buffer.from(raw);
  } else if (record.method === 8) {
    try {
      bytes = inflateRawSync(raw, { maxOutputLength: limit });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE") {
        fail("too_large", `${record.name} expands past ${limit / 1024 / 1024} MiB, which is more than is read here.`);
      }
      fail("invalid_data", `${record.name} in this workbook could not be decompressed.`);
    }
  } else {
    fail("unsupported", `${record.name} in this workbook uses zip compression method ${record.method}.`);
  }
  if (bytes.length > limit) fail("too_large", `${record.name} is larger than ${limit / 1024 / 1024} MiB, which is more than is read here.`);
  if (crc32(bytes) !== record.crc) fail("invalid_data", `${record.name} in this workbook does not match its checksum.`);
  return bytes;
}

function xmlPart(zip: Zip, record: ZipRecord): { text: string; bom: boolean } {
  const bytes = inflate(zip, record);
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    fail("unsupported", `${record.name} in this workbook is UTF-16; only UTF-8 parts are read here.`);
  }
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  return { text: bytes.toString("utf8", bom ? 3 : 0), bom };
}

const encodePart = (text: string, bom: boolean): Buffer => Buffer.from(bom ? `﻿${text}` : text, "utf8");

function rebuildZip(zip: Zip, changes: ReadonlyMap<string, Buffer | null>): Buffer {
  const pieces: Buffer[] = [];
  const directory = new Map<ZipRecord, Buffer>();
  let offset = 0;
  for (const record of [...zip.records].sort((a, b) => a.localOffset - b.localOffset)) {
    const change = changes.get(record.name);
    if (change === null) continue;
    if (change === undefined) {
      const local = zip.buffer.subarray(record.localOffset, record.localEnd);
      const central = Buffer.from(record.central);
      central.writeUInt32LE(offset, 42);
      directory.set(record, central);
      pieces.push(local);
      offset += local.length;
      continue;
    }
    const nameLength = record.central.readUInt16LE(28);
    const name = record.central.subarray(46, 46 + nameLength);
    const comment = record.central.subarray(46 + nameLength + record.central.readUInt16LE(30));
    const compressed = deflateRawSync(change);
    const crc = crc32(change);

    const flags = record.flags & 0x0800;
    const needed = Math.max(20, record.central.readUInt16LE(6));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL_FILE, 0);
    local.writeUInt16LE(needed, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(8, 8);
    record.central.copy(local, 10, 12, 16);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(change.length, 22);
    local.writeUInt16LE(nameLength, 26);
    const central = Buffer.alloc(46);
    record.central.copy(central, 0, 0, 46);
    central.writeUInt16LE(needed, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(change.length, 24);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(comment.length, 32);
    central.writeUInt32LE(offset, 42);
    directory.set(record, Buffer.concat([central, name, comment]));
    pieces.push(local, name, compressed);
    offset += local.length + name.length + compressed.length;
  }
  const records = zip.records.flatMap((record) => directory.get(record) ?? []);
  const size = records.reduce((total, record) => total + record.length, 0);
  if (offset + size > 0xffffffff || records.length >= 0xffff) fail("unsupported", ZIP64);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_OF_DIRECTORY, 0);
  end.writeUInt16LE(records.length, 8);
  end.writeUInt16LE(records.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(zip.comment.length, 20);
  return Buffer.concat([...pieces, ...records, end, zip.comment]);
}

interface Relationship {
  id: string;
  type: string;
  target: string;
  external: boolean;
}

function relationshipsIn(xml: string): Relationship[] {
  const found: Relationship[] = [];
  for (let tag = nextTag(xml, 0); tag !== null; tag = nextTag(xml, tag.end)) {
    if (tag.closing || tag.local !== "Relationship") continue;
    found.push({
      id: attribute(tag.attributes, "Id") ?? "",
      type: attribute(tag.attributes, "Type") ?? "",
      target: attribute(tag.attributes, "Target") ?? "",
      external: attribute(tag.attributes, "TargetMode") === "External",
    });
  }
  return found;
}

const typeOf = (relationship: Relationship): string => relationship.type.slice(relationship.type.lastIndexOf("/") + 1);

function resolveTarget(source: string, target: string): string {
  let decoded = target;
  try {
    decoded = decodeURIComponent(target);
  } catch {

  }
  return decoded.startsWith("/") ? posix.normalize(decoded).slice(1) : posix.normalize(posix.join(posix.dirname(source), decoded));
}

interface Workbook {
  zip: Zip;
  workbook: ZipRecord;
  relationships: ZipRecord | null;
  contentTypes: ZipRecord | null;
  sheets: Array<{ name: string; record: ZipRecord }>;
  sharedStrings: ZipRecord | null;
  calcChain: ZipRecord | null;
}

function openWorkbook(buffer: Buffer): Workbook {
  const zip = readZip(buffer);
  let workbookName = "xl/workbook.xml";
  const packageRelationships = entry(zip, "_rels/.rels");
  if (packageRelationships !== null) {
    const office = relationshipsIn(xmlPart(zip, packageRelationships).text).find((r) => !r.external && typeOf(r) === "officeDocument");
    if (office) workbookName = resolveTarget("", office.target);
  }
  const workbook = entry(zip, workbookName);
  if (workbook === null) fail("invalid_data", "This file is not a readable .xlsx: it has no workbook part.");
  const relationships = entry(zip, posix.join(posix.dirname(workbook.name), "_rels", `${posix.basename(workbook.name)}.rels`));
  const related = relationships === null ? [] : relationshipsIn(xmlPart(zip, relationships).text).filter((r) => !r.external);
  const byId = new Map(related.map((r) => [r.id, r] as const));
  const partOfType = (type: string): ZipRecord | null => {
    const found = related.find((r) => typeOf(r) === type);
    return found ? entry(zip, resolveTarget(workbook.name, found.target)) : null;
  };

  const sheets: Workbook["sheets"] = [];
  const xml = xmlPart(zip, workbook).text;
  let listing = false;
  for (let tag = nextTag(xml, 0); tag !== null; tag = nextTag(xml, tag.end)) {
    if (tag.local === "sheets") {
      listing = !tag.closing && !tag.selfClosing;
      continue;
    }
    if (!listing || tag.closing || tag.local !== "sheet") continue;
    const name = attribute(tag.attributes, "name");
    const id = /(?:^|\s)[A-Za-z_][\w.-]*:id\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(tag.attributes);
    const relationship = id ? byId.get(decodeText(id[1] ?? id[2] ?? "")) : undefined;

    if (name === undefined || relationship === undefined || typeOf(relationship) !== "worksheet") continue;
    const record = entry(zip, resolveTarget(workbook.name, relationship.target));
    if (record !== null) sheets.push({ name, record });
  }
  return {
    zip,
    workbook,
    relationships,
    contentTypes: entry(zip, "[Content_Types].xml"),
    sheets,
    sharedStrings: partOfType("sharedStrings"),
    calcChain: partOfType("calcChain") ?? entry(zip, posix.join(posix.dirname(workbook.name), "calcChain.xml")),
  };
}

const PREFIX = "(?:[A-Za-z_][\\w.-]*:)?";
const RICH_TEXT_RUN = new RegExp(`<${PREFIX}t(?:\\s[^>]*[^/>])?>([\\s\\S]*?)</${PREFIX}t\\s*>`, "g");
const PHONETIC = new RegExp(`<${PREFIX}rPh(?=[\\s/>])[^>]*?(?:/>|>[\\s\\S]*?</${PREFIX}rPh\\s*>)`, "g");
const STRING_ITEM = new RegExp(`<${PREFIX}si(?=[\\s/>])(?:[^>]*?/>|[^>]*>([\\s\\S]*?)</${PREFIX}si\\s*>)`, "g");

function richText(inner: string): string {
  const visible = inner.includes("rPh") ? inner.replace(PHONETIC, "") : inner;
  let text = "";
  for (const run of visible.matchAll(RICH_TEXT_RUN)) text += decodeText(run[1]!);
  return text;
}

function sharedStringsIn(xml: string): string[] {
  return [...xml.matchAll(STRING_ITEM)].map((item) => (item[1] === undefined ? "" : richText(item[1])));
}

interface RowSpan {
  row: number;
  start: number;
  openEnd: number;

  closeStart: number;
  end: number;
  qualified: string;
  attributes: string;
}

interface CellSpan {
  row: number;
  column: number;
  start: number;
  end: number;
  qualified: string;
  attributes: string;

  inner: string | null;
}

interface SheetDataSpan {
  start: number;
  openEnd: number;

  closeStart: number;
  end: number;
  qualified: string;
  attributes: string;
}

function walkSheet(xml: string, onCell: (cell: CellSpan, row: RowSpan) => void, onRow?: (row: RowSpan) => void): SheetDataSpan {
  let tag = nextTag(xml, 0);
  while (tag !== null && (tag.closing || tag.local !== "sheetData")) tag = nextTag(xml, tag.end);
  if (tag === null) fail("invalid_data", "A worksheet in this workbook has no sheetData.");
  const data: SheetDataSpan = { start: tag.start, openEnd: tag.end, closeStart: -1, end: tag.end, qualified: tag.qualified, attributes: tag.attributes };
  if (tag.selfClosing) return data;
  let rowNumber = 0;
  for (let at = tag.end; ; ) {
    const next = nextTag(xml, at);
    if (next === null) fail("invalid_data", "A worksheet's sheetData in this workbook is never closed.");
    if (next.closing && next.local === "sheetData") {
      data.closeStart = next.start;
      data.end = next.end;
      return data;
    }
    if (next.closing || next.local !== "row") {
      at = next.closing || next.selfClosing ? next.end : closingTag(xml, next).end;
      continue;
    }
    rowNumber = numbered(attribute(next.attributes, "r"), rowNumber, 1_048_576);
    const row: RowSpan = { row: rowNumber, start: next.start, openEnd: next.end, closeStart: -1, end: next.end, qualified: next.qualified, attributes: next.attributes };
    at = next.end;
    let columnNumber = 0;
    while (!next.selfClosing) {
      const inner = nextTag(xml, at);
      if (inner === null) fail("invalid_data", "A worksheet row in this workbook is never closed.");
      if (inner.closing && inner.local === "row") {
        row.closeStart = inner.start;
        row.end = at = inner.end;
        break;
      }
      if (inner.closing || inner.local !== "c") {
        at = inner.closing || inner.selfClosing ? inner.end : closingTag(xml, inner).end;
        continue;
      }
      const reference = attribute(inner.attributes, "r");
      const parsed = reference === undefined ? null : parseCellReference(reference);
      if (reference !== undefined && parsed === null) fail("invalid_data", `A cell in this workbook is addressed as ${reference}.`);
      columnNumber = parsed?.column ?? columnNumber + 1;
      const close = inner.selfClosing ? null : closingTag(xml, inner);
      const cell: CellSpan = {
        row: rowNumber,
        column: columnNumber,
        start: inner.start,
        end: close?.end ?? inner.end,
        qualified: inner.qualified,
        attributes: inner.attributes,
        inner: close === null ? null : xml.slice(inner.end, close.start),
      };
      onCell(cell, row);
      at = cell.end;
    }
    onRow?.(row);
  }
}

function numbered(value: string | undefined, previous: number, limit: number): number {
  if (value === undefined) return previous + 1;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > limit) fail("invalid_data", `A row in this workbook is numbered ${value}.`);
  return number;
}

interface CellContent {
  text: string;

  filled: boolean;
  kind: SpreadsheetCellKind | null;

  textual: boolean;
  formula: { type: string | undefined; ref: string | undefined } | null;
}

const FORMULA = new RegExp(`<${PREFIX}f(?=[\\s/>])([^>]*?)/?>`);
const VALUE = new RegExp(`<${PREFIX}v(?=[\\s/>])[^>]*?(?:/>|>([\\s\\S]*?)</${PREFIX}v\\s*>)`);
const INLINE_STRING = new RegExp(`<${PREFIX}is(?=[\\s/>])[^>]*?(?:/>|>([\\s\\S]*?)</${PREFIX}is\\s*>)`);
const EXTENSIONS = new RegExp(`<${PREFIX}extLst[\\s/>]`);

function contentOf(cell: CellSpan, shared: readonly string[]): CellContent {
  if (cell.inner === null) return { text: "", filled: false, kind: null, textual: false, formula: null };
  const type = attribute(cell.attributes, "t") ?? "n";
  const cut = cell.inner.search(EXTENSIONS);
  const body = cut < 0 ? cell.inner : cell.inner.slice(0, cut);
  const formulaTag = FORMULA.exec(body);
  const value = VALUE.exec(body);
  const inline = type === "inlineStr" ? INLINE_STRING.exec(body) : null;
  const raw = value?.[1] ?? "";
  let text: string;
  if (type === "s") text = shared[Number.parseInt(raw, 10)] ?? "";
  else if (type === "inlineStr") text = inline !== null ? richText(inline[1] ?? "") : decodeText(raw);
  else if (type === "b") text = /^\s*(?:1|true)\s*$/i.test(raw) ? "TRUE" : /^\s*(?:0|false)\s*$/i.test(raw) ? "FALSE" : decodeText(raw);
  else text = decodeText(raw);
  const held = value !== null || inline !== null;
  const formula = formulaTag === null ? null : { type: attribute(formulaTag[1]!, "t"), ref: attribute(formulaTag[1]!, "ref") };
  return {
    text,
    filled: held || formula !== null,
    kind: formula !== null ? "formula" : !held ? null : type === "b" ? "boolean" : type === "e" ? "error" : type === "n" && value !== null ? "number" : null,
    textual: held && (type === "s" || type === "inlineStr" || type === "str"),
    formula,
  };
}

function computedArea(formula: CellContent["formula"]): Area | null {
  return formula !== null && (formula.type === "array" || formula.type === "dataTable") ? areaOf(formula.ref) : null;
}

function readSheet(name: string, xml: string, shared: readonly string[]): SpreadsheetSheet {
  const { rows: rowLimit, columns: columnLimit } = SPREADSHEET_LIMITS;
  const grid: Array<string[] | undefined> = [];
  const kinds: Record<string, SpreadsheetCellKind> = {};
  const computed: Area[] = [];
  let totalRows = 0;
  let totalColumns = 0;
  walkSheet(xml, (cell) => {
    const content = contentOf(cell, shared);
    const area = computedArea(content.formula);
    if (area !== null) computed.push(area);

    if (!content.filled) return;
    totalRows = Math.max(totalRows, cell.row);
    totalColumns = Math.max(totalColumns, cell.column);
    if (cell.row > rowLimit || cell.column > columnLimit) return;
    (grid[cell.row - 1] ??= [])[cell.column - 1] = content.text;
    if (content.kind !== null) kinds[cellReference(cell.row, cell.column)] = content.kind;
  });
  const rows = Math.min(totalRows, rowLimit);
  const columns = Math.min(totalColumns, columnLimit);
  for (const area of computed) {
    for (let row = area.top; row <= Math.min(area.bottom, rows); row++) {
      for (let column = area.left; column <= Math.min(area.right, columns); column++) kinds[cellReference(row, column)] = "formula";
    }
  }
  const cells = Array.from({ length: rows }, (_, row) => Array.from({ length: columns }, (_, column) => grid[row]?.[column] ?? ""));
  const truncated = totalRows > rowLimit || totalColumns > columnLimit;
  return { name, rows, columns, truncated, ...(truncated ? { total_rows: totalRows, total_columns: totalColumns } : {}), cells, kinds };
}

export function readSpreadsheet(buffer: Buffer): { sheets: SpreadsheetSheet[] } {
  const workbook = openWorkbook(buffer);
  const shared = workbook.sharedStrings === null ? [] : sharedStringsIn(xmlPart(workbook.zip, workbook.sharedStrings).text);
  return { sheets: workbook.sheets.map((sheet) => readSheet(sheet.name, xmlPart(workbook.zip, sheet.record).text, shared)) };
}

interface Target {
  row: number;
  column: number;
  reference: string;
  value: string;
}

const DECIMAL = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

const numberText = (value: string): string => (/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value) ? value : String(Number(value)));

function writeCell(qualified: string, target: Target, attributes: string, textual: boolean): string {
  const prefix = qualified.slice(0, qualified.indexOf(":") + 1);

  const open = `<${qualified} r="${target.reference}"${withoutAttributes(attributes, ["r", "t", "vm"]).trimEnd()}`;
  if (target.value === "") return `${open}/>`;
  if (!textual && DECIMAL.test(target.value) && Number.isFinite(Number(target.value))) {
    return `${open}><${prefix}v>${numberText(target.value)}</${prefix}v></${qualified}>`;
  }
  return `${open} t="inlineStr"><${prefix}is><${prefix}t xml:space="preserve">${encodeText(target.value)}</${prefix}t></${prefix}is></${qualified}>`;
}

function areaText(area: Area): string {
  const from = cellReference(area.top, area.left);
  const to = cellReference(area.bottom, area.right);
  return from === to ? from : `${from}:${to}`;
}

function inheritedStyle(xml: string, before: number, row: RowSpan | undefined, column: number): string | undefined {
  if (row !== undefined && /^(?:1|true)$/.test(attribute(row.attributes, "customFormat") ?? "")) {
    const style = attribute(row.attributes, "s");
    if (style !== undefined) return style;
  }
  for (let tag = nextTag(xml, 0); tag !== null && tag.start < before; tag = nextTag(xml, tag.end)) {
    if (tag.closing || tag.local !== "col") continue;
    const min = Number(attribute(tag.attributes, "min"));
    const max = Number(attribute(tag.attributes, "max"));
    if (column >= min && column <= max) return attribute(tag.attributes, "style");
  }
  return undefined;
}

function editSheet(xml: string, targets: readonly Target[]): { xml: string; formulas: string[] } {
  const wanted = new Set(targets.map((target) => target.row));
  const held = new Map<number, { span: RowSpan; cells: CellSpan[] }>();
  const rowStarts: Array<{ row: number; start: number }> = [];
  const computed: Area[] = [];
  const data = walkSheet(
    xml,
    (cell, row) => {
      if (cell.inner !== null && cell.inner.includes("f")) {
        const area = computedArea(contentOf(cell, []).formula);
        if (area !== null) computed.push(area);
      }
      if (!wanted.has(row.row)) return;
      const record = held.get(row.row) ?? { span: row, cells: [] };
      held.set(row.row, record);
      if (record.span === row) record.cells.push(cell);
    },
    (row) => {
      rowStarts.push({ row: row.row, start: row.start });
      if (wanted.has(row.row) && !held.has(row.row)) held.set(row.row, { span: row, cells: [] });
    },
  );

  const prefix = data.qualified.slice(0, data.qualified.indexOf(":") + 1);
  const splices: Splice[] = [];
  const formulas: string[] = [];
  const newRows: Array<{ row: number; text: string }> = [];
  let written: Area | null = null;

  const byRow = new Map<number, Target[]>();
  for (const target of [...targets].sort((a, b) => a.row - b.row || a.column - b.column)) {
    byRow.set(target.row, [...(byRow.get(target.row) ?? []), target]);
  }
  for (const [rowNumber, rowTargets] of byRow) {
    const row = held.get(rowNumber);
    const added: string[] = [];
    let outsideSpans = false;
    for (const target of rowTargets) {
      if (computed.some((area) => covers(area, target.row, target.column))) {
        formulas.push(target.reference);
        continue;
      }
      const existing = row?.cells.find((cell) => cell.column === target.column);
      if (existing !== undefined) {
        const content = contentOf(existing, []);
        if (content.formula !== null) {
          formulas.push(target.reference);
          continue;
        }
        splices.push({ start: existing.start, end: existing.end, text: writeCell(existing.qualified, target, existing.attributes, content.textual) });
      } else {

        if (target.value === "") continue;
        const style = inheritedStyle(xml, data.start, row?.span, target.column);
        const text = writeCell(`${prefix}c`, target, style === undefined || style === "0" ? "" : ` s="${style}"`, false);
        const spans = row === undefined ? undefined : attribute(row.span.attributes, "spans");
        if (spans !== undefined && !spans.trim().split(/\s+/).some((range) => {
          const [low = 0, high = low] = range.split(":").map(Number);
          return target.column >= low && target.column <= high;
        })) outsideSpans = true;
        if (row !== undefined && row.span.closeStart >= 0) {
          const after = row.cells.find((cell) => cell.column > target.column);
          const at = after?.start ?? row.span.closeStart;
          splices.push({ start: at, end: at, text });
        } else {
          added.push(text);
        }
      }
      if (target.value !== "") {
        written = written === null
          ? { top: target.row, left: target.column, bottom: target.row, right: target.column }
          : { top: Math.min(written.top, target.row), left: Math.min(written.left, target.column), bottom: Math.max(written.bottom, target.row), right: Math.max(written.right, target.column) };
      }
    }
    if (row !== undefined) {

      const attributes = outsideSpans ? withoutAttributes(row.span.attributes, ["spans"]).trimEnd() : row.span.attributes.trimEnd();
      if (row.span.closeStart < 0 && added.length > 0) {
        splices.push({ start: row.span.start, end: row.span.end, text: `<${row.span.qualified}${attributes}>${added.join("")}</${row.span.qualified}>` });
      } else if (outsideSpans) {
        splices.push({ start: row.span.start, end: row.span.openEnd, text: `<${row.span.qualified}${attributes}${row.span.closeStart < 0 ? "/>" : ">"}` });
      }
    } else if (added.length > 0) {
      newRows.push({ row: rowNumber, text: `<${prefix}row r="${rowNumber}">${added.join("")}</${prefix}row>` });
    }
  }
  if (formulas.length > 0) return { xml, formulas };

  if (data.closeStart < 0) {
    if (newRows.length > 0) {
      const rows = newRows.map((row) => row.text).join("");
      splices.push({ start: data.start, end: data.end, text: `<${data.qualified}${data.attributes.trimEnd()}>${rows}</${data.qualified}>` });
    }
  } else {
    for (const newRow of newRows) {
      const at = rowStarts.find((row) => row.row > newRow.row)?.start ?? data.closeStart;
      splices.push({ start: at, end: at, text: newRow.text });
    }
  }

  if (written !== null) {
    for (let tag = nextTag(xml, 0); tag !== null && tag.start < data.start; tag = nextTag(xml, tag.end)) {
      if (tag.closing || tag.local !== "dimension") continue;
      const current = areaOf(attribute(tag.attributes, "ref"));
      const covering: Area = current === null
        ? written
        : { top: Math.min(current.top, written.top), left: Math.min(current.left, written.left), bottom: Math.max(current.bottom, written.bottom), right: Math.max(current.right, written.right) };
      if (current === null || areaText(current) !== areaText(covering)) {
        const rest = withoutAttributes(tag.attributes, ["ref"]).trimEnd();
        splices.push({ start: tag.start, end: tag.end, text: `<${tag.qualified} ref="${areaText(covering)}"${rest}${tag.selfClosing ? "/>" : ">"}` });
      }
      break;
    }
  }
  return { xml: applySplices(xml, splices), formulas };
}

const AFTER_CALCULATION = new Set(["oleSize", "customWorkbookViews", "pivotCaches", "smartTagPr", "smartTagTypes", "webPublishing", "fileRecoveryPr", "webPublishObjects", "extLst"]);

function recalculateOnLoad(xml: string): string {
  let root: Tag | null = null;
  let depth = 0;
  for (let tag = nextTag(xml, 0); tag !== null; tag = nextTag(xml, tag.end)) {
    if (tag.closing) {
      depth -= 1;
      if (depth === 0 && root !== null) return insertCalculation(xml, tag.start, root);
      continue;
    }
    if (root === null) {
      if (tag.selfClosing) break;
      root = tag;
      depth = 1;
      continue;
    }
    if (depth === 1 && tag.local === "calcPr") {
      const rest = withoutAttributes(tag.attributes, ["fullCalcOnLoad"]).trimEnd();
      return `${xml.slice(0, tag.start)}<${tag.qualified}${rest} fullCalcOnLoad="1"${tag.selfClosing ? "/>" : ">"}${xml.slice(tag.end)}`;
    }
    if (depth === 1 && AFTER_CALCULATION.has(tag.local)) return insertCalculation(xml, tag.start, root);
    if (!tag.selfClosing) depth += 1;
  }
  fail("invalid_data", "This workbook's workbook part is not well-formed XML.");
}

function insertCalculation(xml: string, at: number, root: Tag): string {
  const prefix = root.qualified.slice(0, root.qualified.indexOf(":") + 1);
  return `${xml.slice(0, at)}<${prefix}calcPr fullCalcOnLoad="1"/>${xml.slice(at)}`;
}

function withoutElements(xml: string, local: string, drop: (attributes: string) => boolean): string {
  const splices: Splice[] = [];
  for (let tag = nextTag(xml, 0); tag !== null; tag = nextTag(xml, tag.end)) {
    if (tag.closing || tag.local !== local || !drop(tag.attributes)) continue;
    splices.push({ start: tag.start, end: tag.selfClosing ? tag.end : closingTag(xml, tag).end, text: "" });
  }
  return splices.length === 0 ? xml : applySplices(xml, splices);
}

function checkEdits(edits: readonly SpreadsheetEdit[]): void {
  if (!Array.isArray(edits) || edits.length === 0) fail("invalid_request", "edits is empty, so there is nothing to save.");
  if (edits.length > SPREADSHEET_LIMITS.edits) {
    fail("invalid_request", `At most ${SPREADSHEET_LIMITS.edits} cells can be saved at once, and this asks for ${edits.length}.`);
  }
  edits.forEach((edit, index) => {
    if (typeof edit !== "object" || edit === null) fail("invalid_request", `edits[${index}] must be an object with sheet, cell and value.`);
    if (typeof edit.sheet !== "string" || edit.sheet === "") fail("invalid_request", `edits[${index}].sheet must name a sheet.`);
    if (typeof edit.cell !== "string" || parseCellReference(edit.cell) === null) {
      fail("invalid_request", `edits[${index}].cell must be one A1 reference such as B3, not ${JSON.stringify(edit.cell)}.`);
    }
    if (typeof edit.value !== "string") fail("invalid_request", `edits[${index}].value must be a string; "" clears the cell.`);
    if (edit.value.length > SPREADSHEET_LIMITS.cellText) {
      fail("invalid_request", `edits[${index}].value is longer than the ${SPREADSHEET_LIMITS.cellText} characters a cell can hold.`);
    }
  });
}

export function applySpreadsheetEdits(buffer: Buffer, edits: readonly SpreadsheetEdit[]): { buffer: Buffer; edited: Array<{ sheet: string; cell: string }> } {
  checkEdits(edits);
  const workbook = openWorkbook(buffer);
  const bySheet = new Map<Workbook["sheets"][number], Map<string, Target>>();
  for (const edit of edits) {
    const sheet = workbook.sheets.find((candidate) => candidate.name === edit.sheet);
    if (sheet === undefined) fail("invalid_request", `This workbook has no sheet named ${JSON.stringify(edit.sheet)}.`);
    const { row, column } = parseCellReference(edit.cell)!;
    const reference = cellReference(row, column);
    const targets = bySheet.get(sheet) ?? new Map<string, Target>();
    bySheet.set(sheet, targets);
    targets.delete(reference);
    targets.set(reference, { row, column, reference, value: edit.value });
  }

  const changes = new Map<string, Buffer | null>();
  const refused: string[] = [];
  const edited: Array<{ sheet: string; cell: string }> = [];
  for (const [sheet, targets] of bySheet) {
    const part = xmlPart(workbook.zip, sheet.record);
    const result = editSheet(part.text, [...targets.values()]);
    refused.push(...result.formulas.map((reference) => `${sheet.name}!${reference}`));
    changes.set(sheet.record.name, encodePart(result.xml, part.bom));
    for (const reference of targets.keys()) edited.push({ sheet: sheet.name, cell: reference });
  }
  if (refused.length > 0) {
    const named = refused.length === 1 ? `${refused[0]} holds a formula` : `${refused.slice(0, 5).join(", ")}${refused.length > 5 ? ` and ${refused.length - 5} more` : ""} hold formulas`;
    fail("formula_cell", `${named}, and a formula's result cannot be typed over here. Nothing was written.`);
  }

  const workbookPart = xmlPart(workbook.zip, workbook.workbook);
  changes.set(workbook.workbook.name, encodePart(recalculateOnLoad(workbookPart.text), workbookPart.bom));
  if (workbook.calcChain !== null) {
    const chain = workbook.calcChain;
    changes.set(chain.name, null);
    if (workbook.relationships !== null) {
      const part = xmlPart(workbook.zip, workbook.relationships);
      const kept = withoutElements(part.text, "Relationship", (attributes) => {
        const type = attribute(attributes, "Type") ?? "";
        return type.slice(type.lastIndexOf("/") + 1) === "calcChain";
      });
      if (kept !== part.text) changes.set(workbook.relationships.name, encodePart(kept, part.bom));
    }
    if (workbook.contentTypes !== null) {
      const part = xmlPart(workbook.zip, workbook.contentTypes);
      const kept = withoutElements(part.text, "Override", (attributes) => (attribute(attributes, "PartName") ?? "").toLowerCase() === `/${chain.name}`.toLowerCase());
      if (kept !== part.text) changes.set(workbook.contentTypes.name, encodePart(kept, part.bom));
    }
  }
  return { buffer: rebuildZip(workbook.zip, changes), edited };
}

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

function fitName(prefix: string, name: string): string {
  const extension = extname(name);
  let stem = [...name.slice(0, name.length - extension.length)];
  while (stem.length > 0 && Buffer.byteLength(prefix + stem.join("") + extension) > 255) stem = stem.slice(0, -1);
  return prefix + stem.join("") + extension;
}

async function readLibraryWorkbook(file: LibraryFile): Promise<{ bytes: Buffer; stats: Stats }> {
  if (extname(file.real).toLowerCase() !== ".xlsx") {
    fail("unsupported", `Only .xlsx workbooks open as a table, and ${basename(file.path)} is not one.`);
  }
  if (file.stats.size > SPREADSHEET_LIMITS.bytes) {
    fail("too_large", `${basename(file.path)} is ${(file.stats.size / 1024 / 1024).toFixed(1)} MiB, and workbooks above 25 MiB are not opened here.`);
  }
  let handle: FileHandle;
  try {
    handle = await open(file.real, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    fail(code === "ENOENT" ? "not_found" : "forbidden", code === "ENOENT" ? `There is no file at ${file.path}.` : `${file.path} could not be opened.`);
  }
  try {
    const stats = await handle.stat();

    if (!stats.isFile() || stats.dev !== file.stats.dev || stats.ino !== file.stats.ino) fail("changed", `${file.path} changed while it was being opened.`);
    const bytes = await handle.readFile();
    if (bytes.length > SPREADSHEET_LIMITS.bytes) fail("too_large", `${basename(file.path)} grew past 25 MiB while it was being read.`);
    return { bytes, stats };
  } finally {
    await handle.close();
  }
}

export async function openLibrarySpreadsheet(path: unknown, roots: readonly { path: string }[]): Promise<SpreadsheetDocument> {
  const file = await resolveLibraryFile(path, roots);
  const { bytes, stats } = await readLibraryWorkbook(file);
  const { sheets } = readSpreadsheet(bytes);
  return {
    schema_version: "1.0.0",
    path: file.path,
    name: basename(file.path),
    sha256: sha256(bytes),
    size_bytes: bytes.length,
    modified_at: stats.mtime.toISOString(),
    sheets,
  };
}

export function readSpreadsheetSaveRequest(body: unknown): { path: string; expectedSha256: string; edits: SpreadsheetEdit[] } {
  const record = typeof body === "object" && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  if (record === null) fail("invalid_request", "The body must be a JSON object with path, expected_sha256 and edits.");
  const { path, expected_sha256: expected, edits } = record;
  if (typeof path !== "string" || path.trim() === "") fail("invalid_request", "path is required: the absolute path of a spreadsheet in the Library.");
  if (typeof expected !== "string" || !/^[0-9a-f]{64}$/i.test(expected)) {
    fail("invalid_request", "expected_sha256 is required: the sha256 the file had when it was opened.");
  }
  if (!Array.isArray(edits)) fail("invalid_request", "edits is required: a list of { sheet, cell, value }.");
  checkEdits(edits as SpreadsheetEdit[]);
  return {
    path,
    expectedSha256: expected.toLowerCase(),
    edits: (edits as SpreadsheetEdit[]).map(({ sheet, cell, value }) => ({ sheet, cell, value })),
  };
}

export async function saveLibrarySpreadsheet(input: {
  path: string;
  expectedSha256: string;
  edits: readonly SpreadsheetEdit[];
  roots: readonly { path: string }[];

  backupDir: string;
  now?: Date;
}): Promise<SpreadsheetSaved> {
  checkEdits(input.edits);
  if (!/^[0-9a-f]{64}$/i.test(input.expectedSha256)) fail("invalid_request", "expected_sha256 must be a sha256 in hex.");
  const file = await resolveLibraryFile(input.path, input.roots);
  const { bytes, stats } = await readLibraryWorkbook(file);
  const previous = sha256(bytes);
  if (previous !== input.expectedSha256.toLowerCase()) {
    fail("changed", `${basename(file.path)} changed since it was opened, so nothing was written. Open it again to see what it holds now.`);
  }
  const { buffer, edited } = applySpreadsheetEdits(bytes, input.edits);
  const backupPath = await keepBackup(bytes, previous, file, input.backupDir, input.now ?? new Date());
  await replaceFile(file, buffer, stats);
  return {
    path: file.path,
    sha256: sha256(buffer),
    previous_sha256: previous,
    backup_path: backupPath,
    edited: edited.length,
    edited_cells: edited,
    reread_path: file.reread,
  };
}

async function keepBackup(bytes: Buffer, sha: string, file: LibraryFile, directory: string, now: Date): Promise<string> {
  await mkdir(directory, { recursive: true });
  const stamp = now.toISOString().replace(/\.\d+Z$/, "Z").replace(/[-:]/g, "");
  const target = join(directory, fitName(`${stamp}-${sha.slice(0, 12)}-`, basename(file.real)));
  let handle: FileHandle | undefined;
  try {
    handle = await open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;

    if (sha256(await readFile(target)) !== sha) throw new Error(`A different file already exists at ${target}; nothing was written.`);
    return target;
  }
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);

    await rm(target, { force: true }).catch(() => undefined);
    throw error;
  }
  await handle.close();
  return target;
}

async function replaceFile(file: LibraryFile, bytes: Buffer, read: Stats): Promise<void> {
  const temporary = join(dirname(file.real), fitName(".", `${basename(file.real)}.${randomUUID().slice(0, 8)}.saving`));
  let handle: FileHandle | undefined;
  try {
    handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    await handle.writeFile(bytes);

    await handle.chmod(read.mode & 0o777).catch(() => undefined);
    await handle.sync();
    await handle.close();
    handle = undefined;
    const current = await lstat(file.real);
    if (current.dev !== read.dev || current.ino !== read.ino || current.size !== read.size || current.mtimeMs !== read.mtimeMs || (await realpath(file.real)) !== file.real) {
      fail("changed", `${basename(file.path)} changed while it was being saved, so nothing was written. Open it again to see what it holds now.`);
    }
    await rename(temporary, file.real);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }

  const folder = await open(dirname(file.real), constants.O_RDONLY).catch(() => undefined);
  await folder?.sync().catch(() => undefined);
  await folder?.close().catch(() => undefined);
}
