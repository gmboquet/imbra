import { inflateRawSync } from "node:zlib";

import { count } from "../plural.js";
import { pagesAlreadyRead, scannedPages, scansUnread } from "./pdf-scans.js";
import { readPdfText, scanPdfStreams, type ImagePlacement } from "./pdf-text.js";

export class DecodeError extends Error {}

export interface Decoded {
  text: string;

  unread: string[];

  pages?: string[];

  images?: number;

  placements?: ImagePlacement[];

  scanned?: number[];

  readPages?: number[];

  pageSizes?: Array<{ width: number; height: number }>;

  broken?: string;
}

interface ZipEntry {
  name: string;

  method: number;
  offset: number;
  compressedSize: number;
  uncompressedSize: number;
}

const SIGNATURE_END_OF_DIRECTORY = 0x06054b50;
const SIGNATURE_CENTRAL_FILE = 0x02014b50;

export function zipEntries(buffer: Buffer): ZipEntry[] {

  const from = Math.max(0, buffer.length - 0xffff - 22);
  let end = -1;
  for (let i = buffer.length - 22; i >= from; i--) {
    if (buffer.readUInt32LE(i) === SIGNATURE_END_OF_DIRECTORY) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new DecodeError("not a zip archive: no end-of-directory record");

  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);

  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (at + 46 > buffer.length || buffer.readUInt32LE(at) !== SIGNATURE_CENTRAL_FILE) {
      throw new DecodeError("zip central directory is malformed");
    }
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    entries.push({

      name: buffer.toString("utf8", at + 46, at + 46 + nameLength).replace(/\\/g, "/"),
      method: buffer.readUInt16LE(at + 10),
      compressedSize: buffer.readUInt32LE(at + 20),
      uncompressedSize: buffer.readUInt32LE(at + 24),
      offset: buffer.readUInt32LE(at + 42),
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

export function zipRead(buffer: Buffer, entry: ZipEntry): Buffer {

  const nameLength = buffer.readUInt16LE(entry.offset + 26);
  const extraLength = buffer.readUInt16LE(entry.offset + 28);
  const start = entry.offset + 30 + nameLength + extraLength;
  const raw = buffer.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return Buffer.from(raw);
  if (entry.method === 8) return inflateRawSync(raw);
  throw new DecodeError(`zip entry "${entry.name}" uses compression method ${entry.method}`);
}

export function ooxmlText(raw: string): string {

  const xml = raw.replace(/<(w|a):tbl\b[\s\S]*?<\/\1:tbl>/g, (table: string, ns: string) => {

    if (new RegExp(`<${ns}:tbl[\\s>]`).test(table.slice(1))) return table;
    const rows = [...table.matchAll(new RegExp(`<${ns}:tr\\b[\\s\\S]*?<\\/${ns}:tr>`, "g"))].map((row) =>
      [...row[0].matchAll(new RegExp(`<${ns}:tc\\b[\\s\\S]*?<\\/${ns}:tc>`, "g"))].map((cell) =>
        cell[0].split(new RegExp(`<\\/${ns}:p>`)).map((part) => runsOf(part).join("").trim()).filter((part) => part !== "").join(" ")));
    return tableLines(rows).map((line) => `<${ns}:p><${ns}:t>${escapeXml(line)}</${ns}:t></${ns}:p>`).join("");
  });

  const paragraphs = xml.split(/<\/(?:w:p|a:p)>/);
  if (paragraphs.length > 1) {
    return paragraphs
      .map((part) => runsOf(part).join("").trim())
      .filter((line) => line !== "")
      .join("\n");
  }
  return runsOf(xml).join("\n");
}

export function tableLines(rows: readonly (readonly string[])[]): string[] {
  const width = Math.max(0, ...rows.map((row) => row.length));
  if (width === 0) return [];
  const header = rows[0]!;
  const named = rows.length > 1 && width > 1 && header.length === width && header.every((cell) => cell !== "" && cell.length <= 40);
  if (!named) return rows.map((row) => row.filter((cell) => cell !== "").join(" | ")).filter((line) => line !== "");
  return [
    header.join(" | "),
    ...rows.slice(1)
      .map((row) => row.map((cell, column) => (cell === "" ? null : `${header[column] ?? `column ${column + 1}`}: ${cell}`)).filter((cell) => cell !== null).join("; "))
      .filter((line) => line !== ""),
  ];
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function runsOf(xml: string): string[] {
  const pieces: string[] = [];
  for (const match of xml.matchAll(/<(?:w:t|a:t|t)(?:\s[^>]*)?>([\s\S]*?)<\/(?:w:t|a:t|t)>/g)) {
    pieces.push(unescapeXml(match[1] ?? ""));
  }
  return pieces;
}

export function sheetText(sheetXml: string, sharedStrings: readonly string[]): string {
  const rows: string[] = [];
  for (const row of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = [];
    for (const cell of (row[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attributes = cell[1] ?? "";
      const body = cell[2] ?? "";
      const type = /\bt="([^"]*)"/.exec(attributes)?.[1] ?? "";
      const value = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      if (type === "s") {
        const index = Number(value);
        cells.push(Number.isInteger(index) ? sharedStrings[index] ?? "" : "");
      } else if (type === "inlineStr") {
        cells.push(runsOf(body).join(""));
      } else if (type === "b") {
        cells.push(value === "1" ? "TRUE" : value === "0" ? "FALSE" : "");
      } else {
        cells.push(value === undefined ? "" : unescapeXml(value));
      }
    }
    const line = cells.join("\t").replace(/\t+$/, "");
    if (line.trim() !== "") rows.push(line);
  }
  return rows.join("\n");
}

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");
}

const PARTS: Record<string, RegExp> = {
  docx: /^word\/(document|footnotes|endnotes|header\d*|footer\d*)\.xml$/,

  pptx: /^ppt\/(slides\/slide\d+|notesSlides\/notesSlide\d+)\.xml$/,
  xlsx: /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/,
};

export type OfficeFormat = keyof typeof PARTS;

function readingOrder(name: string): [number, number] {
  const number = Number(/(\d+)\.xml$/.exec(name)?.[1] ?? 0);
  return [number, /notesSlide/.test(name) ? 1 : 0];
}

export function decodeOffice(buffer: Buffer, format: OfficeFormat): Decoded {
  const pattern = PARTS[format];
  if (!pattern) throw new DecodeError(`unsupported office format: ${format}`);

  const entries = zipEntries(buffer)
    .filter((e) => pattern.test(e.name))
    .sort((a, b) => {
      const [an, ak] = readingOrder(a.name);
      const [bn, bk] = readingOrder(b.name);
      return an - bn || ak - bk || a.name.localeCompare(b.name, undefined, { numeric: true });
    });

  const pieces: string[] = [];
  const unread: string[] = [];

  const shared: string[] = [];
  if (format === "xlsx") {
    const strings = entries.find((e) => e.name === "xl/sharedStrings.xml");
    if (strings) {
      try {
        for (const item of zipRead(buffer, strings).toString("utf8").matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(runsOf(item[1] ?? "").join(""));
      } catch (error) {
        unread.push(`${strings.name}: ${error instanceof Error ? error.message : "could not be read"}`);
      }
    }
  }
  for (const entry of entries) {
    if (format === "xlsx" && entry.name === "xl/sharedStrings.xml") continue;
    try {
      const xml = zipRead(buffer, entry).toString("utf8");
      pieces.push(format === "xlsx" ? sheetText(xml, shared) : ooxmlText(xml));
    } catch (error) {
      unread.push(`${entry.name}: ${error instanceof Error ? error.message : "could not be read"}`);
    }
  }

  if (format === "xlsx" && shared.length > 0 && pieces.every((p) => p.trim() === "")) pieces.push(shared.join("\n"));
  const text = pieces.filter((p) => p.trim() !== "").join("\n\n").trim();
  if (text === "" && unread.length === 0) {

    unread.push(entries.length === 0 ? "no readable parts found in the archive" : "every part was empty");
  }
  return { text, unread };
}

export function picturesUnread(images: number): string {
  return `${count(images, "image")} on the pages ${images === 1 ? "is" : "are"} a picture, not text; a vision model reads those`;
}

export function decodePdf(buffer: Buffer): Decoded {
  const unread: string[] = [];

  const structured = readPdfText(buffer);
  if (structured !== null) {
    if (structured.undecodedRuns > 0) {
      unread.push(
        `${count(structured.undecodedRuns, "text run")} in a font with no Unicode map could not be read`,
      );
    }
    if (structured.unreadStreams > 0) {
      unread.push(`${count(structured.unreadStreams, "content stream")} could not be inflated`);
    }

    const scanned = scannedPages(structured);

    const readPages = pagesAlreadyRead(structured);
    const wholePages = new Set([...scanned, ...readPages]);
    const pictures = structured.placements.filter((placed) => !wholePages.has(placed.page)).length;
    if (scanned.length > 0) unread.push(scansUnread(scanned.length, structured.pages));
    if (pictures > 0) unread.push(picturesUnread(pictures));
    if (structured.text === "" && unread.length === 0) unread.push("its pages have no text on them");
    return {
      text: structured.text, unread, pages: structured.pageTexts, placements: structured.placements, pageSizes: structured.pageSizes,
      ...(pictures > 0 ? { images: pictures } : {}),
      ...(scanned.length > 0 ? { scanned } : {}),
      ...(readPages.length > 0 ? { readPages } : {}),
    };
  }

  const scanned = scanPdfStreams(buffer);
  if (scanned.imageStreams + scanned.unreadStreams > 0) {
    unread.push(`${scanned.imageStreams + scanned.unreadStreams} stream(s) hold images or an encoding this reader does not decode`);
  }

  if (scanned.text === "" && unread.length === 0) {
    const broken = buffer.subarray(0, 1024).includes("%PDF-")
      ? "no pages could be found in it; it may be damaged"
      : "it is not a PDF: it does not begin the way one does";
    return { text: "", unread: [broken], broken };
  }
  return { text: scanned.text, unread };
}

export const DECODABLE: Record<string, "docx" | "pptx" | "xlsx" | "pdf"> = {
  ".docx": "docx",
  ".pptx": "pptx",
  ".xlsx": "xlsx",
  ".pdf": "pdf",
};

export function decode(buffer: Buffer, extension: string): Decoded {
  const how = DECODABLE[extension.toLowerCase()];
  if (!how) throw new DecodeError(`no decoder for ${extension || "a file with no extension"}`);
  return how === "pdf" ? decodePdf(buffer) : decodeOffice(buffer, how);
}
