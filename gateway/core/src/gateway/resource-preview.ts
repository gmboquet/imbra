import { constants, type Stats } from "node:fs";
import { createHash } from "node:crypto";
import { mkdtemp, open, readFile, readdir, realpath, rm, stat as pathStat, writeFile, type FileHandle } from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import zlib, { inflateRawSync, inflateSync } from "node:zlib";
import { decodeMeshGeometry, MESH_EXTENSIONS, MeshFormatError } from "../agent/mesh-format.js";
import { ooxmlText, zipEntries } from "../agent/document-decode.js";
import { BlockCache, blockFor, decodeBlock, openEarthTile, type Layout } from "../agent/earth-embedding.js";
import { openTiff, readScientificFile, SEISMIC, Sparse, TIFF_TAGS } from "../agent/scientific-formats.js";
import { AdapterError, adapterFor, runAdapter, type AdapterReading, type FormatAdapter, type RunOptions } from "./format-adapters.js";

export type ResourcePreviewData =
  | { kind: "document"; format: "docx" | "pptx" | "pdf"; sections: Array<{ label: string; text: string; images: Array<{ media_type: string; data_url: string }> }> }
  | { kind: "geometry"; format: string; positions: number[]; triangles: number[]; lines: number[]; colors: number[] | null; coordinate_system: string | null; original_count: number; shown_count: number }
  | { kind: "raster"; format: string; width: number; height: number; source_width: number; source_height: number; bands: number; band: number; values: Array<number | null>; wavelength: string | null }
  | {
      kind: "scientific"; format: string; text: string; facts: Record<string, string | number>;

      images?: Array<{ media_type: string; data_url: string; caption: string }>;

      adapter?: AdapterReading["adapter"];
    };
export interface ResourcePreview {
  schema_version: "1.0.0";
  source: { path: string; bytes: number; modified_at: string; files?: Array<{ path: string; bytes: number; sha256: string }> };
  preview: ResourcePreviewData;
  limits: string[];
}
export class ResourcePreviewError extends Error {
  constructor(public readonly code: "invalid_request" | "forbidden" | "unsupported" | "too_large" | "invalid_data" | "unavailable", message: string) { super(message); this.name = "ResourcePreviewError"; }
}
const FILE_LIMIT = 24 * 1024 * 1024;
const READ_BUDGET = 96 * 1024 * 1024;
const VERTEX_LIMIT = 50_000;
const SAMPLE_SIDE = 128;
function fail(code: ResourcePreviewError["code"], message: string): never { throw new ResourcePreviewError(code, message); }
const finite = (x: number): number => Number.isFinite(x) ? x : fail("invalid_data", "The resource contains non-finite coordinates.");
const inside = (root: string, path: string): boolean => { const r = relative(root, path); return r === "" || (!isAbsolute(r) && r !== ".." && !r.startsWith(`..${sep}`)); };

interface PreviewSource { handle: FileHandle; path: string; stat: Stats }
async function confined(path: string, roots: readonly string[]): Promise<PreviewSource> {
  const actual = await realpath(path).catch(() => fail("unavailable", "The source file is unavailable."));
  const root = roots.find(r => inside(r, actual) && !relative(r, actual).split(sep).some(p => p.startsWith(".")));
  if (!root) fail("forbidden", "The resource is outside the available source folders.");
  const handle = await open(actual, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => fail("unavailable", "The source file could not be opened."));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1) fail("forbidden", "Preview requires a regular source file without additional hard links.");

    const current = await pathStat(actual);
    if (await realpath(actual) !== actual || current.dev !== stat.dev || current.ino !== stat.ino) fail("forbidden", "The source path changed while opening.");
    return { handle, path: actual, stat };
  } catch (error) { await handle.close(); throw error; }
}

export async function previewResource(input: {
  cwd: string; path: string; allowedRoots?: readonly string[]; band?: number; includeSourceHashes?: boolean;

  adapters?: { list: readonly FormatAdapter[]; run: RunOptions };
}): Promise<ResourcePreview> {
  if (typeof input.path !== "string" || !input.path.trim() || input.path.length > 4096 || input.path.includes("\0")) fail("invalid_request", "Choose a source file.");
  if (input.band !== undefined && (!Number.isSafeInteger(input.band) || input.band < 0)) fail("invalid_request", "Choose a valid band index.");
  const roots = await Promise.all([input.cwd, ...(input.allowedRoots ?? [])].map(r => realpath(r).catch(() => "")));
  const source = await confined(resolve(input.cwd, input.path), roots.filter(Boolean));
  const sources = [source];
  let spent = 0;
  let deadline = Date.now() + 10_000;
  const read = async (handle: FileHandle, offset: number, length: number): Promise<Buffer> => {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 0) fail("invalid_data", "The resource contains an invalid byte range.");
    spent += length;
    if (spent > READ_BUDGET || length > FILE_LIMIT || Date.now() > deadline) fail("too_large", "This preview exceeds the bounded read budget. Prepare a smaller subset.");
    const out = Buffer.alloc(length); const { bytesRead } = await handle.read(out, 0, length, offset);
    if (bytesRead !== length) fail("invalid_data", "The resource is truncated or changed while reading.");
    return out;
  };
  try {
    const stat = source.stat;
    const extension = extname(source.path).toLowerCase();
    const head = await read(source.handle, 0, Math.min(375, stat.size));
    const limits: string[] = [];
    let preview: ResourcePreviewData;
    const adapter = input.adapters ? adapterFor(input.adapters.list, source.path) : undefined;

    const drawn = async (): Promise<AdapterReading> => {
      const started = Date.now();
      try {
        return await runAdapter(adapter!, source.path, input.adapters!.run);
      } finally {
        deadline += Date.now() - started;
      }
    };
    if (adapter && adapter.origin === "taught") {

      preview = fromReading(await drawn().catch((error: unknown) => fail("invalid_data", adapterFailure(error))), limits);
    } else if (head.subarray(0, 4).toString("ascii") === "LASF") preview = await lasPreview(head, stat.size, (at, n) => read(source.handle, at, n), limits);
    else if (extension === ".hdr" || [".bip", ".bil", ".bsq", ".img", ".dat", ".bin"].includes(extension)) {
      let headerSource = source;
      if (extension !== ".hdr") {
        const candidates = [source.path + ".hdr", source.path.slice(0, -extension.length) + ".hdr"];
        let found: PreviewSource | undefined;
        for (const candidate of candidates) { try { found = await confined(candidate, roots.filter(Boolean)); break; } catch (e) { if (e instanceof ResourcePreviewError && e.code === "forbidden") throw e; } }
        if (!found) fail("unsupported", "No ENVI header accompanies this raster.");
        headerSource = found; sources.push(found);
      }
      const hstat = headerSource.stat;
      if (hstat.size > 256 * 1024) fail("too_large", "The ENVI header exceeds the preview limit.");
      const header = (await read(headerSource.handle, 0, hstat.size)).toString("utf8");
      const explicit = /^\s*data file\s*=\s*(.+)$/im.exec(header)?.[1]?.trim().replace(/^\{|\}$/g, "");
      if (extension !== ".hdr" && explicit && resolve(dirname(headerSource.path), explicit) !== source.path)
        fail("invalid_data", "This ENVI header names a different binary file. Open the header to preview its declared source.");
      let dataSource = source;
      if (extension === ".hdr") {
        const stem = source.path.slice(0, -4);
        const candidates = explicit ? [resolve(dirname(source.path), explicit)] : [stem, stem + ".img", stem + ".dat", stem + ".bsq", stem + ".bil", stem + ".bip", stem + ".bin"];
        let found: PreviewSource | undefined;
        for (const candidate of candidates) { try { found = await confined(candidate, roots.filter(Boolean)); break; } catch (e) { if (e instanceof ResourcePreviewError && e.code === "forbidden") throw e; } }
        if (!found) fail("unavailable", "The ENVI binary companion is unavailable.");
        dataSource = found; sources.push(found);
      }
      preview = await enviPreview(header, dataSource.stat.size, (at, n) => read(dataSource.handle, at, n), input.band ?? 0, limits);
    } else if ([".tif", ".tiff", ".geotiff"].includes(extension)) {
      preview = await tiffPreview(source.path, stat.size, (at, n) => read(source.handle, at, n), input.band ?? 0, limits);
    } else if (SEISMIC.has(extension)) {

      const said: string[] = [];
      const header = await seismicPreview(source.path, stat.size, (at, n) => read(source.handle, at, n), said);
      preview = header;
      const headerSaid = said.join(" ") || null;
      if (adapter && header.kind === "scientific") {
        preview = await drawn().then((reading) => {
          limits.push(...reading.limits);
          return { ...header, text: reading.text, facts: { ...header.facts, ...reading.facts }, images: reading.images, adapter: reading.adapter };
        }).catch((error: unknown) => {
          if (headerSaid) limits.push(headerSaid);
          limits.push(`The section could not be drawn: ${adapterFailure(error)}`);
          return header;
        });
      } else if (headerSaid) limits.push(headerSaid);
    } else if (adapter) {
      preview = fromReading(await drawn().catch((error: unknown) => fail("invalid_data", adapterFailure(error))), limits);
    } else {
      if (stat.size > FILE_LIMIT) fail("too_large", "This format needs a file smaller than 24 MiB for preview.");
      const bytes = await read(source.handle, 0, stat.size);
      if (extension === ".pdf") preview = await pdfPreview(bytes, limits);
      else if (extension === ".docx" || extension === ".pptx") preview = officePreview(bytes, extension.slice(1) as "docx" | "pptx", limits);
      else if (MESH_EXTENSIONS.has(extension)) { const decoded = decodeMeshGeometry(bytes, extension); preview = decoded.geometry; limits.push(...decoded.limits); }
      else if (extension === ".gpml") preview = gpmlPreview(bytes.toString("utf8"), limits);
      else fail("unsupported", "A prepared visual preview is not available for this format.");
    }

    const files: Array<{ path: string; bytes: number; sha256: string }> = [];
    if (input.includeSourceHashes) for (const opened of sources) {
      const hash = createHash("sha256");
      for (let offset = 0; offset < opened.stat.size; offset += 1024 * 1024) hash.update(await read(opened.handle, offset, Math.min(1024 * 1024, opened.stat.size - offset)));
      files.push({ path: opened.path, bytes: opened.stat.size, sha256: hash.digest("hex") });
    }
    if (Date.now() > deadline) fail("too_large", "This preview exceeded its preparation time limit. Prepare a smaller subset.");
    for (const opened of sources) {
      const after = await opened.handle.stat(), current = await pathStat(opened.path).catch(() => fail("unavailable", "The resource changed while the preview was prepared. Try again."));
      if (after.size !== opened.stat.size || after.mtimeMs !== opened.stat.mtimeMs || after.ctimeMs !== opened.stat.ctimeMs || after.nlink !== 1 || current.dev !== after.dev || current.ino !== after.ino || await realpath(opened.path) !== opened.path) fail("unavailable", "The resource or a companion changed while the preview was prepared. Try again.");
    }
    return { schema_version: "1.0.0", source: { path: source.path, bytes: stat.size, modified_at: stat.mtime.toISOString(), ...(input.includeSourceHashes ? { files } : {}) }, preview, limits };
  } catch (error) {
    if (error instanceof ResourcePreviewError) throw error;
    if (error instanceof MeshFormatError) throw new ResourcePreviewError(error.code, error.message);
    throw new ResourcePreviewError("invalid_data", "The resource could not be decoded for preview.");
  } finally { await Promise.all(sources.map(s => s.handle.close())); }
}

function geometry(format: string, positions: number[], triangles: number[], lines: number[] = [], original = positions.length / 3, coordinate_system: string | null = null): Extract<ResourcePreviewData, { kind: "geometry" }> {
  if (!positions.length) fail("invalid_data", "No displayable coordinates were found.");
  positions.forEach(finite);
  return { kind: "geometry", format, positions, triangles, lines, colors: null, coordinate_system, original_count: original, shown_count: positions.length / 3 };
}

async function lasPreview(head: Buffer, size: number, read: (at: number, n: number) => Promise<Buffer>, limits: string[]): Promise<ResourcePreviewData> {
  if (head.length < 227) fail("invalid_data", "The LAS header is truncated.");
  const format = head[104]!; if (format & 0xc0 || format > 10) fail("unsupported", "Compressed LAZ needs a prepared point-cloud preview.");
  const offset = head.readUInt32LE(96), stride = head.readUInt16LE(105);
  const major = head[24]!, minor = head[25]!, headerSize = head.readUInt16LE(94);
  if (major !== 1 || minor > 4) fail("unsupported", "This LAS version needs a prepared point-cloud preview.");
  const minimumHeader = minor >= 4 ? 375 : minor === 3 ? 235 : 227;
  if (headerSize < minimumHeader || head.length < minimumHeader || offset < headerSize) fail("invalid_data", "The LAS point records overlap an incomplete header.");
  if ((format >= 6 && minor < 4) || (format >= 4 && minor < 3) || (format >= 2 && minor < 2)) fail("invalid_data", "The LAS point format is inconsistent with its version.");
  const minimum = [20, 28, 26, 34, 57, 63, 30, 36, 38, 59, 67][format]!;
  const legacy = head.readUInt32LE(107);
  const wide = head[24] === 1 && head[25]! >= 4 && head.length >= 255 ? Number(head.readBigUInt64LE(247)) : 0;
  const count = wide || legacy;
  if (!Number.isSafeInteger(count) || !count || stride < minimum || !Number.isSafeInteger(offset + count * stride) || offset + count * stride > size) fail("invalid_data", "The LAS point records are truncated or inconsistent with the header.");
  const scales = [131, 139, 147].map(at => finite(head.readDoubleLE(at))), offsets = [155, 163, 171].map(at => finite(head.readDoubleLE(at)));
  if (scales.some(s => s <= 0)) fail("invalid_data", "The LAS coordinate scales must be positive.");
  const step = Math.max(1, Math.ceil(count / 10_000)); const positions: number[] = [];

  for (let i = 0; i < count; i += step) { const point = await read(offset + i * stride, 12); positions.push(...scales.map((s, axis) => point.readInt32LE(axis * 4) * s + offsets[axis]!)); }
  limits.push(`Showing ${positions.length / 3} of ${count} source points (stride ${step}). Coordinate values include the LAS scale and offset.`);
  return geometry("LAS", positions, [], [], count);
}

function gpmlPreview(xml: string, limits: string[]): ResourcePreviewData {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) fail("invalid_data", "External XML declarations are not supported.");
  for (const dimension of xml.matchAll(/\bsrsDimension\s*=\s*["']([^"']+)["']/g)) if (dimension[1] !== "2") fail("unsupported", "The GPML preview needs two-dimensional latitude/longitude coordinates.");
  for (const name of xml.matchAll(/\bsrsName\s*=\s*["']([^"']+)["']/g)) if (!/^(?:#?WGS84|EPSG:4326|urn:ogc:def:crs:EPSG:[\d.]*:4326|https?:\/\/www\.opengis\.net\/(?:def\/crs\/EPSG\/0\/4326|gml\/srs\/epsg\.xml#4326))$/i.test(name[1]!)) fail("unsupported", "The GPML coordinate reference system needs a prepared geographic preview.");
  const positions: number[] = [], lines: number[] = [];
  for (const match of xml.matchAll(/<gml:(posList|pos)(?:\s[^>]*)?>([\s\S]*?)<\/gml:\1>/g)) {
    const coords = match[2]!.trim().split(/\s+/).map(Number);
    if (coords.length % 2) fail("unsupported", "The GPML preview needs latitude/longitude pairs.");
    let previous: number | null = null;
    for (let i = 0; i < coords.length; i += 2) {
      const lat = finite(coords[i]!), lon = finite(coords[i + 1]!);
      if (Math.abs(lat) > 90 || Math.abs(lon) > 360) fail("invalid_data", "The GPML coordinates exceed geographic bounds.");
      const phi = lat * Math.PI / 180, theta = lon * Math.PI / 180, current = positions.length / 3;
      positions.push(Math.cos(phi) * Math.cos(theta), Math.sin(phi), Math.cos(phi) * Math.sin(theta));
      if (previous !== null) lines.push(previous, current); previous = current;
      if (positions.length / 3 > VERTEX_LIMIT) fail("too_large", "The GPML geometry needs a smaller subset.");
    }
  }
  limits.push("Recorded GPML coordinates on a globe. Plate rotations and topology reconstruction are not applied.");
  return geometry("GPML", positions, [], lines, positions.length / 3, "unit_sphere");
}

function officePreview(bytes: Buffer, format: "docx" | "pptx", limits: string[]): ResourcePreviewData {
  const entries = zipEntries(bytes);
  if (entries.length > 10_000) fail("too_large", "The Office package has too many parts.");
  if (new Set(entries.map(e => e.name)).size !== entries.length) fail("invalid_data", "The Office package contains duplicate part names.");
  const extracted = new Map<string, Buffer>();
  let unpacked = 0;
  const extract = (name: string): Buffer | null => {
    const cached = extracted.get(name); if (cached) return cached;
    const entry = entries.find(e => e.name === name); if (!entry) return null;
    if (entry.uncompressedSize > 4 * 1024 * 1024 || (unpacked += entry.uncompressedSize) > FILE_LIMIT) fail("too_large", "The Office preview exceeds its decompression budget.");
    const at = entry.offset;
    if (at + 30 > bytes.length || bytes.readUInt32LE(at) !== 0x04034b50) fail("invalid_data", "The Office package contains an invalid part.");
    if (bytes.readUInt16LE(at + 6) & 1) fail("unsupported", "Encrypted Office packages need an unlocked copy for preview.");
    if (bytes.readUInt16LE(at + 8) !== entry.method || bytes.toString("utf8", at + 30, at + 30 + bytes.readUInt16LE(at + 26)) !== name) fail("invalid_data", "The Office package part directory is inconsistent.");
    const start = at + 30 + bytes.readUInt16LE(at + 26) + bytes.readUInt16LE(at + 28);
    if (start + entry.compressedSize > bytes.length) fail("invalid_data", "The Office package is truncated.");
    const raw = bytes.subarray(start, start + entry.compressedSize);
    const decoded = entry.method === 0 ? raw : entry.method === 8 ? inflateRawSync(raw, { maxOutputLength: Math.max(1, entry.uncompressedSize) }) : fail("unsupported", "Unsupported Office package compression.");
    if (decoded.length !== entry.uncompressedSize) fail("invalid_data", "The Office package part size is inconsistent.");
    extracted.set(name, decoded);
    return decoded;
  };
  const attributes = (tag: string): Record<string, string> => Object.fromEntries([...tag.matchAll(/([\w:]+)\s*=\s*["']([^"']*)["']/g)].map(m => [m[1], m[2]]));
  const relationships = (xml: string): Record<string, string>[] => [...xml.matchAll(/<(?:\w+:)?Relationship\b[^>]*\/?\s*>/g)].map(m => attributes(m[0]));
  let parts = entries.filter(e => format === "docx" ? e.name === "word/document.xml" : /^ppt\/slides\/slide\d+\.xml$/.test(e.name)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (format === "pptx") {
    const presentation = extract("ppt/presentation.xml");
    if (presentation) {
      const rels = extract("ppt/_rels/presentation.xml.rels");
      if (!rels) fail("invalid_data", "The presentation slide relationships are missing.");
      const byId = new Map(relationships(rels.toString("utf8")).map(attrs => [attrs["Id"], attrs]));
      const slideIds = [...presentation.toString("utf8").matchAll(/<(?:\w+:)?sldId\b[^>]*>/g)].map(m => attributes(m[0])["r:id"]);
      if (new Set(slideIds).size !== slideIds.length) fail("invalid_data", "The presentation repeats a slide relationship.");
      parts = slideIds.map(id => {
        const rel = byId.get(id);
        if (!rel || rel["TargetMode"] === "External" || !rel["Type"]?.endsWith("/slide")) fail("invalid_data", "The presentation contains an invalid slide relationship.");
        const name = relative("/", resolve("/ppt", rel["Target"]!));
        const part = entries.find(e => e.name === name);
        if (!part || !/^ppt\/slides\/[^/]+\.xml$/.test(name)) fail("invalid_data", "A slide in the presentation is unavailable.");
        return part;
      });
    } else limits.push("Presentation ordering is unavailable; slide parts are shown by filename.");
  }
  if (!parts.length) fail("invalid_data", "No document or slides were found in this Office package.");
  if (parts.length > 60) limits.push(`Showing the first 60 of ${parts.length} sections.`);
  let imageBytes = 0;
  const sections = parts.slice(0, 60).map((part, index) => {
    const xml = extract(part.name)!.toString("utf8");
    const text = ooxmlText(xml).slice(0, 20_000);
    const images: Array<{ media_type: string; data_url: string }> = [];
    const relPath = `${dirname(part.name)}/_rels/${basename(part.name)}.rels`;
    const rels = extract(relPath)?.toString("utf8") ?? "";
    const used = new Set([...xml.matchAll(/r:embed=["']([^"']+)["']/g)].map(m => m[1]!));
    for (const attrs of relationships(rels)) {
      if (attrs["TargetMode"] === "External" || !used.has(attrs["Id"] ?? "")) continue;
      const target = attrs["Target"] ?? "";
      const path = target.startsWith("/") ? target.slice(1) : relative("/", resolve("/", dirname(part.name), target));
      const type: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
      const media_type = type[extname(path).toLowerCase()]; if (!media_type || images.length >= 12) continue;
      const image = extract(path); if (!image) continue;
      imageBytes += image.length; if (imageBytes > 6 * 1024 * 1024) { limits.push("Some embedded images exceed the preview budget."); break; }
      images.push({ media_type, data_url: `data:${media_type};base64,${image.toString("base64")}` });
    }
    if (ooxmlText(xml).length > text.length) limits.push(`Section ${index + 1} text is shortened to 20,000 characters.`);
    return { label: format === "pptx" ? `Slide ${index + 1}` : "Document", text, images };
  });
  limits.push("Text and embedded figures; original page layout and animations are not reproduced.");
  return { kind: "document", format, sections };
}

async function enviPreview(header: string, size: number, read: (at: number, n: number) => Promise<Buffer>, band: number, limits: string[]): Promise<ResourcePreviewData> {
  if (!/^\s*ENVI\b/.test(header)) fail("invalid_data", "The raster companion is not an ENVI header.");
  const fields = new Map([...header.matchAll(/^\s*([\w ]+)\s*=\s*(\{[^}]*\}|[^\r\n]+)/gm)].map(m => [m[1]!.trim().toLowerCase(), m[2]!.trim()]));
  const width = Number(fields.get("samples")), height = Number(fields.get("lines")), bands = Number(fields.get("bands"));
  const offset = Number(fields.get("header offset") ?? "0"), order = Number(fields.get("byte order")), type = Number(fields.get("data type"));
  const interleave = fields.get("interleave")?.toLowerCase();
  if (![width, height, bands].every(n => Number.isSafeInteger(n) && n > 0) || !Number.isSafeInteger(offset) || offset < 0 || ![0, 1].includes(order) || !["bsq", "bil", "bip"].includes(interleave ?? "")) fail("invalid_data", "The ENVI dimensions, offset, byte order or interleave are invalid.");
  if (band >= bands) fail("invalid_request", "The requested band does not exist.");
  const widths: Record<number, number> = { 1: 1, 2: 2, 3: 4, 4: 4, 5: 8, 12: 2, 13: 4 };
  const stride = widths[type]; if (!stride) fail("unsupported", "This ENVI sample type needs a prepared real-valued raster.");
  const count = width * height * bands;
  if (!Number.isSafeInteger(count * stride) || offset + count * stride > size) fail("invalid_data", "The ENVI raster is truncated or inconsistent with its dimensions.");
  const w = Math.min(width, SAMPLE_SIDE), h = Math.min(height, SAMPLE_SIDE), values: Array<number | null> = [];
  const nodata = Number(fields.get("data ignore value"));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const row = Math.min(height - 1, Math.floor((y + 0.5) * height / h)), col = Math.min(width - 1, Math.floor((x + 0.5) * width / w));
    const index = interleave === "bsq" ? band * width * height + row * width + col : interleave === "bil" ? row * bands * width + band * width + col : (row * width + col) * bands + band;
    const b = await read(offset + index * stride, stride), little = order === 0;
    const n = type === 1 ? b[0]! : type === 2 ? (little ? b.readInt16LE() : b.readInt16BE()) : type === 3 ? (little ? b.readInt32LE() : b.readInt32BE()) : type === 4 ? (little ? b.readFloatLE() : b.readFloatBE()) : type === 5 ? (little ? b.readDoubleLE() : b.readDoubleBE()) : type === 12 ? (little ? b.readUInt16LE() : b.readUInt16BE()) : (little ? b.readUInt32LE() : b.readUInt32BE());
    values.push(Number.isFinite(n) && n !== nodata ? n : null);
  }
  const wavelengths = fields.get("wavelength")?.replace(/[{}]/g, "").split(",").map(s => s.trim());
  limits.push(`Band ${band + 1} of ${bands}; ${w} × ${h} source samples from ${width} × ${height}.`);
  return { kind: "raster", format: "ENVI", width: w, height: h, source_width: width, source_height: height, bands, band, values, wavelength: wavelengths?.[band] ? `${wavelengths[band]} ${fields.get("wavelength units") ?? ""}`.trim() : null };
}
async function tiffPreview(path: string, size: number, read: (at: number, n: number) => Promise<Buffer>, band: number, limits: string[]): Promise<ResourcePreviewData> {
  const spans: Array<{ from: number; bytes: Buffer }> = [];
  const tile = await openEarthTile(path, async (at, n) => { const bytes = await read(at, n); spans.push({ from: at, bytes }); return bytes; }, size);
  if (!tile?.layout) fail("unsupported", "This TIFF needs a prepared raster preview for its compression or layout.");
  const layout = tile.layout;
  const bits = layout.bitsPerSample[0] ?? 0;
  if (!layout.complete || ![1, 2].includes(layout.planar) || ![1, 5, 8, 32946, 50000].includes(layout.compression) || ![1, 2, 3].includes(layout.predictor) || new Set(layout.bitsPerSample).size !== 1 || ![8, 16, 32, 64].includes(bits) || layout.sampleFormat.some(f => ![1, 2, 3].includes(f)) || (bits === 64 && layout.sampleFormat.some(f => f !== 3)) || (bits < 32 && layout.sampleFormat.includes(3)) || (layout.predictor === 2 && (bits === 64 || layout.sampleFormat.includes(3))) || (layout.predictor === 3 && layout.sampleFormat.some(f => f !== 3))) fail("unsupported", "This TIFF sample encoding needs a prepared raster preview.");
  if (![layout.width, layout.height, layout.bands, layout.blockWidth, layout.blockHeight].every(n => Number.isSafeInteger(n) && n > 0) || layout.bands > 4096) fail("invalid_data", "The TIFF dimensions or band count are invalid.");
  const perBlock = layout.planar === 2 ? 1 : layout.bands;
  const maximumBlock = layout.blockWidth * layout.blockHeight * perBlock * (bits / 8);
  if (!Number.isSafeInteger(maximumBlock) || maximumBlock > FILE_LIMIT) fail("too_large", "The TIFF blocks exceed the preview memory budget. Prepare smaller tiles.");
  const tiff = openTiff(new Sparse(spans));
  const nodataEntry = tiff?.entries.get(TIFF_TAGS.gdalNodata);
  let nodataText = tiff?.ascii(nodataEntry);
  if (nodataEntry) {
    if (nodataEntry.type !== 2 || nodataEntry.count > 4096) fail("invalid_data", "The TIFF nodata declaration is invalid.");
    if (nodataText == null && nodataEntry.count > 4) nodataText = (await read(nodataEntry.offset, nodataEntry.count)).toString("ascii");
  }
  const nodataValue = nodataText?.replace(/\0/g, "").trim();
  const nodata = nodataValue ? Number(nodataValue) : null;
  if (band >= layout.bands) fail("invalid_request", "The requested band does not exist.");
  const source_width = layout.width, source_height = layout.height;
  const width = Math.min(source_width, 64), height = Math.min(source_height, 64), cache = new BlockCache(32 * 1024 * 1024);
  const values: Array<number | null> = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const col = Math.min(source_width - 1, Math.floor((x + 0.5) * source_width / width)), row = Math.min(source_height - 1, Math.floor((y + 0.5) * source_height / height));
    const where = blockFor(layout, col, row, layout.planar === 2 ? band : 0);
    if (!where) fail("invalid_data", "The TIFF sample has no valid block.");
    let block = cache.get(where.index);
    if (!block) {
      const offset = layout.offsets[where.index], count = layout.counts[where.index];
      if (offset === undefined || count === undefined || !Number.isSafeInteger(offset + count) || offset < 0 || count <= 0 || offset + count > size) fail("invalid_data", "The TIFF block byte range is invalid.");
      const expected = where.rowWidth * where.rows * perBlock * (bits / 8);
      block = boundedTiffBlock(await read(offset, count), layout, where.rowWidth, perBlock, expected);
      cache.set(where.index, block);
    }
    const at = ((where.y * where.rowWidth + where.x) * perBlock + (layout.planar === 2 ? 0 : band)) * (bits / 8);
    const format = layout.sampleFormat[band] ?? layout.sampleFormat[0] ?? 1;
    const n = tiffNumber(block, at, bits, format, layout.little);
    values.push(Number.isFinite(n) && n !== nodata ? n : null);
  }
  limits.push(`Band ${band + 1} of ${layout.bands}; ${width} × ${height} source samples in pixel order. Values retain the source encoding.`);
  return { kind: "raster", format: "TIFF", width, height, source_width, source_height, bands: layout.bands, band, values, wavelength: null };
}

function tiffNumber(block: Buffer, at: number, bits: number, format: number, little: boolean): number {
  if (at < 0 || at + bits / 8 > block.length) fail("invalid_data", "The TIFF block is incomplete.");
  if (format === 3) return bits === 64 ? (little ? block.readDoubleLE(at) : block.readDoubleBE(at)) : (little ? block.readFloatLE(at) : block.readFloatBE(at));
  if (bits === 8) return format === 2 ? block.readInt8(at) : block.readUInt8(at);
  if (bits === 16) return format === 2 ? (little ? block.readInt16LE(at) : block.readInt16BE(at)) : (little ? block.readUInt16LE(at) : block.readUInt16BE(at));
  return format === 2 ? (little ? block.readInt32LE(at) : block.readInt32BE(at)) : (little ? block.readUInt32LE(at) : block.readUInt32BE(at));
}

function boundedTiffBlock(raw: Buffer, layout: Layout, rowWidth: number, samples: number, expected: number): Buffer {
  if (!Number.isSafeInteger(expected) || expected < 1 || expected > FILE_LIMIT) fail("too_large", "The TIFF block exceeds the preview memory budget.");
  let bytes: Buffer;
  try {
    if (layout.compression === 1) bytes = raw;
    else if (layout.compression === 8 || layout.compression === 32946) bytes = inflateSync(raw, { maxOutputLength: expected });
    else if (layout.compression === 50000) {
      if (typeof zlib.zstdDecompressSync !== "function") fail("unsupported", "This TIFF requires a Node.js runtime with Zstandard support.");
      bytes = zlib.zstdDecompressSync(raw, { maxOutputLength: expected });
    } else if (layout.compression === 5) bytes = boundedLzw(raw, expected);
    else fail("unsupported", "Unsupported TIFF compression.");
  } catch (error) { if (error instanceof ResourcePreviewError) throw error; fail("invalid_data", "The compressed TIFF block is invalid or exceeds its declared pixel layout."); }
  if (bytes.length !== expected) fail("invalid_data", "The TIFF block size does not match its declared pixel layout.");

  const decoded = decodeBlock(bytes, { ...layout, compression: 1 }, rowWidth, samples);
  if (!decoded) fail("invalid_data", "The TIFF predictor could not be decoded.");
  return decoded;
}

function boundedLzw(input: Buffer, expected: number): Buffer {
  const out = Buffer.alloc(expected);
  let table: Buffer[] = [], width = 9, bit = 0, used = 0, previous: Buffer | null = null, ended = false, commands = 0;
  const deadline = Date.now() + 5_000;
  const reset = () => { table = Array.from({ length: 256 }, (_, i) => Buffer.from([i])); table.push(Buffer.alloc(0), Buffer.alloc(0)); width = 9; previous = null; };
  reset();
  while (bit + width <= input.length * 8) {
    if (++commands % 1024 === 0 && Date.now() > deadline) fail("too_large", "The TIFF block exceeded its decoding time limit.");
    let code = 0;
    for (let i = 0; i < width; i++, bit++) code = (code << 1) | ((input[bit >> 3]! >> (7 - (bit & 7))) & 1);
    if (code === 257) { ended = true; break; }
    if (code === 256) { if (commands > 1 && !previous) fail("invalid_data", "The LZW TIFF block contains repeated reset codes."); reset(); continue; }
    const entry: Buffer | null = table[code]?.length ? table[code]! : previous && code === table.length ? Buffer.concat([previous, previous.subarray(0, 1)]) : null;
    if (!entry || used + entry.length > expected) fail("invalid_data", "The LZW TIFF block is invalid or exceeds its declared pixel layout.");
    entry.copy(out, used); used += entry.length;
    if (previous && table.length < 4096) table.push(Buffer.concat([previous, entry.subarray(0, 1)]));
    previous = entry;
    if (table.length + 1 >= 1 << width && width < 12) width++;
  }
  if (!ended || used !== expected) fail("invalid_data", "The LZW TIFF block is incomplete.");
  return out;
}

function fromReading(reading: AdapterReading, limits: string[]): ResourcePreviewData {
  limits.push(...reading.limits);
  return { kind: "scientific", format: reading.format, text: reading.text, facts: reading.facts, images: reading.images, adapter: reading.adapter };
}

function adapterFailure(error: unknown): string {
  return error instanceof AdapterError || error instanceof Error ? error.message : "the format adapter failed";
}

async function seismicPreview(path: string, size: number, read: (at: number, n: number) => Promise<Buffer>, limits: string[]): Promise<ResourcePreviewData> {

  const surface = await readScientificFile(path, (at, n) => read(at, Math.max(0, Math.min(n, size - at))));
  if (!surface) fail("invalid_data", "This file's header does not read as SEG-Y or Seismic Unix.");
  limits.push(surface.limits);
  return { kind: "scientific", format: surface.format, text: surface.text, facts: surface.facts };
}

async function pdfPreview(bytes: Buffer, limits: string[]): Promise<ResourcePreviewData> {
  if (!bytes.subarray(0, 1024).includes(Buffer.from("%PDF-"))) fail("invalid_data", "The source is not a PDF file.");
  const temp = await mkdtemp(resolve(tmpdir(), "imbra-resource-pdf-"));
  try {
    const input = resolve(temp, "source.pdf"), prefix = resolve(temp, "page");
    await writeFile(input, bytes, { mode: 0o600 });
    try {
      await promisify(execFile)(process.env["IMBRA_GATEWAY_PDFTOPPM"] ?? "pdftoppm", ["-f", "1", "-l", "3", "-scale-to", "900", "-png", input, prefix], { timeout: 8_000, maxBuffer: 64 * 1024 });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") fail("unavailable", "PDF page rendering needs Poppler (pdftoppm) on the workspace host.");
      fail("invalid_data", "The PDF pages could not be rendered. Check encryption or prepare a smaller PDF.");
    }
    const pages = (await readdir(temp)).filter(n => /^page-\d+\.png$/.test(n)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    if (!pages.length) fail("invalid_data", "No PDF pages were rendered.");
    const sections = [];
    let total = 0;
    for (const page of pages.slice(0, 3)) {
      const image = await readFile(resolve(temp, page)); total += image.length;
      if (total > 6 * 1024 * 1024) fail("too_large", "The rendered PDF pages exceed the preview budget.");
      sections.push({ label: `Page ${Number(/\d+/.exec(page)![0])}`, text: "", images: [{ media_type: "image/png", data_url: `data:image/png;base64,${image.toString("base64")}` }] });
    }
    limits.push("Preview of the first three PDF pages, scaled to 900 pixels. Open the original for all pages.");
    return { kind: "document", format: "pdf", sections };
  } finally { await rm(temp, { recursive: true, force: true }); }
}
