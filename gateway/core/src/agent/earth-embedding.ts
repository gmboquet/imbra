import zlib from "node:zlib";
import { type Box, type Geographic, boxOf, isGeographic, toGeographic, toProjected, zoneFrom } from "./projection.js";
import { transverseMercatorOf, Sparse, type Tiff, TIFF_TAGS, openTiff } from "./scientific-formats.js";

const PIXEL_TAGS = {
  bitsPerSample: 258,
  compression: 259,
  stripOffsets: 273,
  samplesPerPixel: 277,
  rowsPerStrip: 278,
  stripByteCounts: 279,
  planarConfiguration: 284,
  predictor: 317,
  tileWidth: 322,
  tileLength: 323,
  tileOffsets: 324,
  tileByteCounts: 325,
  sampleFormat: 339,
} as const;

const COMPRESSION_NAMES: Record<number, string> = {
  1: "uncompressed",
  2: "CCITT Group 3",
  5: "LZW",
  6: "JPEG (old style)",
  7: "JPEG",
  8: "deflate",
  32773: "PackBits",
  32946: "deflate",
  34887: "LERC",
  50000: "Zstandard",
  50001: "WebP",
};

const DECODABLE = new Set([1, 5, 8, 32946, 50000]);

const DECODABLE_NAMES = "uncompressed, LZW, deflate and Zstandard";

export interface Grid {
  width: number;
  height: number;
  bands: number;

  pixelX: number;
  pixelY: number;

  originX: number;
  originY: number;

  zone: { zone: number; north: boolean } | null;

  projection?: { centralMeridian: number; scale: number; falseEasting: number; falseNorthing: number };
  crs: string | null;
}

export function gridOf(tiff: Tiff): Grid | null {
  const { entries, valueAt, values, ascii } = tiff;
  const width = entries.get(TIFF_TAGS.width);
  const height = entries.get(TIFF_TAGS.height);
  if (!width || !height) return null;
  const w = valueAt(width, 0);
  const h = valueAt(height, 0);
  if (w === null || h === null || w <= 0 || h <= 0) return null;

  const scale = entries.get(TIFF_TAGS.modelPixelScale);
  const tie = entries.get(TIFF_TAGS.modelTiepoint);
  const matrix = entries.get(TIFF_TAGS.modelTransformation);

  let px: number | null = null;
  let py: number | null = null;
  let originFromMatrix: { x: number; y: number } | null = null;
  if (matrix && matrix.count >= 16) {
    const m = (i: number) => valueAt(matrix, i);
    const [a, b, , d] = [m(0), m(1), m(2), m(3)];
    const [e, f, , h] = [m(4), m(5), m(6), m(7)];
    if (a === null || b === null || d === null || e === null || f === null || h === null) return null;
    const rotated = Math.abs(b) > Math.abs(a) * 1e-9 || Math.abs(e) > Math.abs(f) * 1e-9;
    if (rotated) return null;
    px = Math.abs(a);
    py = Math.abs(f);
    originFromMatrix = { x: d, y: h };
  }
  if (originFromMatrix === null && (!scale || !tie || scale.count < 2 || tie.count < 6)) return null;
  if (originFromMatrix === null) {
    px = valueAt(scale!, 0);
    py = valueAt(scale!, 1);
  }

  const originX = originFromMatrix ? originFromMatrix.x : valueAt(tie!, 3);
  const originY = originFromMatrix ? originFromMatrix.y : valueAt(tie!, 4);
  if (px === null || py === null || originX === null || originY === null) return null;
  if (!(px > 0) || !(py > 0)) return null;

  const samples = entries.get(PIXEL_TAGS.samplesPerPixel);
  const bands = samples ? valueAt(samples, 0) ?? 1 : 1;
  const crs = ascii(entries.get(TIFF_TAGS.geoAsciiParams))?.split("|").map((s) => s.trim()).find((s) => s !== "") ?? null;

  const zone = zoneFrom(crs);

  const projection = transverseMercatorOf(tiff);
  if (zone === null && projection === null && !isGeographic(crs)) {

    return null;
  }
  void values;
  return {
    width: w,
    height: h,
    bands: bands ?? 1,
    pixelX: px,
    pixelY: py,
    originX,
    originY,
    zone,
    ...(projection ? { projection } : {}),
    crs,
  };
}

export function footprintOf(grid: Grid): Box | null {
  const corners: Array<[number, number]> = [
    [grid.originX, grid.originY],
    [grid.originX + grid.pixelX * grid.width, grid.originY],
    [grid.originX, grid.originY - grid.pixelY * grid.height],
    [grid.originX + grid.pixelX * grid.width, grid.originY - grid.pixelY * grid.height],
  ];

  if (grid.projection) {
    const placed = corners.map(([x, y]) =>
      toGeographic({ easting: x, northing: y, zone: 0, north: true }, grid.projection),
    );
    const lons = placed.map((p) => p.longitude);
    const lats = placed.map((p) => p.latitude);
    return {
      west: Math.min(...lons),
      east: Math.max(...lons),
      south: Math.min(...lats),
      north: Math.max(...lats),
    };
  }
  if (grid.zone === null) {
    const lons = corners.map((c) => c[0]);
    const lats = corners.map((c) => c[1]);
    return {
      west: Math.min(...lons),
      east: Math.max(...lons),
      south: Math.min(...lats),
      north: Math.max(...lats),
    };
  }
  return boxOf(
    corners.map(([easting, northing]) => ({
      easting,
      northing,
      zone: grid.zone!.zone,
      north: grid.zone!.north,
    })),
  );
}

export function placeOf(grid: Grid, col: number, row: number): Geographic {
  const x = grid.originX + (col + 0.5) * grid.pixelX;
  const y = grid.originY - (row + 0.5) * grid.pixelY;
  if (grid.zone === null) return { longitude: x, latitude: y };
  return toGeographic({ easting: x, northing: y, zone: grid.zone.zone, north: grid.zone.north });
}

export function pixelFor(grid: Grid, point: Geographic): { col: number; row: number } | null {
  let x: number;
  let y: number;
  if (grid.zone === null) {
    x = point.longitude;
    y = point.latitude;
  } else {
    const projected = toProjected(point, grid.zone.zone);
    x = projected.easting;
    y = projected.northing;

    if (projected.north !== grid.zone.north) return null;
  }
  const col = Math.floor((x - grid.originX) / grid.pixelX);
  const row = Math.floor((grid.originY - y) / grid.pixelY);
  if (col < 0 || row < 0 || col >= grid.width || row >= grid.height) return null;
  return { col, row };
}

export interface Layout {
  width: number;
  height: number;
  bands: number;

  complete: boolean;
  bitsPerSample: number[];

  sampleFormat: number[];

  planar: number;
  compression: number;
  predictor: number;
  tiled: boolean;
  blockWidth: number;
  blockHeight: number;
  offsets: number[];
  counts: number[];
  little: boolean;
}

export function layoutOf(tiff: Tiff): Layout | null {
  const { entries, valueAt, values, little } = tiff;
  const width = entries.get(TIFF_TAGS.width);
  const height = entries.get(TIFF_TAGS.height);
  if (!width || !height) return null;
  const w = valueAt(width, 0);
  const h = valueAt(height, 0);
  if (w === null || h === null) return null;

  const samples = entries.get(PIXEL_TAGS.samplesPerPixel);
  const bands = (samples ? valueAt(samples, 0) : 1) ?? 1;
  const bits = values(entries.get(PIXEL_TAGS.bitsPerSample));

  const bitsPerSample = bits.length > 0 ? bits : new Array(bands).fill(1);
  const formats = values(entries.get(PIXEL_TAGS.sampleFormat));
  const sampleFormat = formats.length > 0 ? formats : new Array(bands).fill(1);

  const compression = (entries.has(PIXEL_TAGS.compression) ? valueAt(entries.get(PIXEL_TAGS.compression)!, 0) : 1) ?? 1;
  const predictor = (entries.has(PIXEL_TAGS.predictor) ? valueAt(entries.get(PIXEL_TAGS.predictor)!, 0) : 1) ?? 1;
  const planar = (entries.has(PIXEL_TAGS.planarConfiguration) ? valueAt(entries.get(PIXEL_TAGS.planarConfiguration)!, 0) : 1) ?? 1;

  const tileWidth = entries.get(PIXEL_TAGS.tileWidth);
  const tileLength = entries.get(PIXEL_TAGS.tileLength);
  if (tileWidth && tileLength) {
    const bw = valueAt(tileWidth, 0);
    const bh = valueAt(tileLength, 0);
    const offsets = values(entries.get(PIXEL_TAGS.tileOffsets));
    const counts = values(entries.get(PIXEL_TAGS.tileByteCounts));
    if (bw === null || bh === null || offsets.length === 0) return null;
    const wanted = Math.ceil(w / bw) * Math.ceil(h / bh) * (planar === 2 ? bands : 1);
    return {
      width: w, height: h, bands, bitsPerSample, sampleFormat, planar, compression, predictor,
      tiled: true, blockWidth: bw, blockHeight: bh, offsets, counts, little,
      complete: offsets.length >= wanted && counts.length >= wanted,
    };
  }

  const rows = entries.get(PIXEL_TAGS.rowsPerStrip);

  const perStrip = rows ? valueAt(rows, 0) ?? h : h;
  const offsets = values(entries.get(PIXEL_TAGS.stripOffsets));
  const counts = values(entries.get(PIXEL_TAGS.stripByteCounts));
  if (offsets.length === 0) return null;
  const rowsPer = Math.min(perStrip <= 0 ? h : perStrip, h);
  const wanted = Math.ceil(h / Math.max(1, rowsPer)) * (planar === 2 ? bands : 1);
  return {
    width: w, height: h, bands, bitsPerSample, sampleFormat, planar, compression, predictor,
    tiled: false, blockWidth: w, blockHeight: rowsPer, offsets, counts, little,
    complete: offsets.length >= wanted && counts.length >= wanted,
  };
}

export function lzwDecode(input: Buffer): Buffer | null {
  const CLEAR = 256;
  const END = 257;
  const out: number[] = [];
  let table: (number[])[] = [];
  const reset = () => {
    table = [];
    for (let i = 0; i < 256; i += 1) table.push([i]);
    table.push([], []);
  };
  reset();
  let width = 9;
  let bitPos = 0;
  let previous: number[] | null = null;
  const totalBits = input.length * 8;

  const next = (): number | null => {
    if (bitPos + width > totalBits) return null;
    let code = 0;
    for (let i = 0; i < width; i += 1) {
      const bit = (input[(bitPos + i) >> 3]! >> (7 - ((bitPos + i) & 7))) & 1;
      code = (code << 1) | bit;
    }
    bitPos += width;
    return code;
  };

  for (;;) {
    const code = next();
    if (code === null || code === END) break;
    if (code === CLEAR) {
      reset();
      width = 9;
      previous = null;
      continue;
    }
    let entry: number[];
    if (code < table.length && table[code]!.length > 0) {
      entry = table[code]!;
    } else if (previous !== null) {

      entry = [...previous, previous[0]!];
    } else {
      return null;
    }
    for (const byte of entry) out.push(byte);

    if (previous !== null && table.length < 4096) table.push([...previous, entry[0]!]);
    previous = entry;

    if (table.length + 1 >= 1 << width && width < 12) width += 1;
  }
  return Buffer.from(out);
}

function unpredictFloat(block: Buffer, layout: Layout, rowWidth: number, samplesPerPixel: number): Buffer {
  const bits = layout.bitsPerSample[0] ?? 32;
  if (bits % 8 !== 0) return block;
  const bytes = bits >> 3;
  const samplesPerRow = rowWidth * samplesPerPixel;
  const rowBytes = samplesPerRow * bytes;
  if (rowBytes === 0) return block;
  const rows = Math.floor(block.length / rowBytes);
  const tmp = Buffer.alloc(rowBytes);
  for (let r = 0; r < rows; r += 1) {
    const base = r * rowBytes;

    for (let i = samplesPerPixel; i < rowBytes; i += 1) {
      block[base + i] = (block[base + i]! + block[base + i - samplesPerPixel]!) & 0xff;
    }
    block.copy(tmp, 0, base, base + rowBytes);
    for (let sample = 0; sample < samplesPerRow; sample += 1) {
      for (let b = 0; b < bytes; b += 1) {

        const plane = layout.little ? bytes - b - 1 : b;
        block[base + sample * bytes + b] = tmp[plane * samplesPerRow + sample]!;
      }
    }
  }
  return block;
}

function unpredict(block: Buffer, layout: Layout, rowWidth: number, samplesPerPixel: number): Buffer {
  if (layout.predictor === 3) return unpredictFloat(block, layout, rowWidth, samplesPerPixel);
  if (layout.predictor !== 2) return block;
  const bits = layout.bitsPerSample[0] ?? 8;
  const bytes = bits >> 3;
  if (bits % 8 !== 0) return block;
  const rowBytes = rowWidth * samplesPerPixel * bytes;
  const rows = Math.floor(block.length / rowBytes);
  for (let r = 0; r < rows; r += 1) {
    const base = r * rowBytes;
    for (let i = samplesPerPixel; i < rowWidth * samplesPerPixel; i += 1) {
      const at = base + i * bytes;
      const prev = base + (i - samplesPerPixel) * bytes;
      if (bytes === 1) {
        block[at] = (block[at]! + block[prev]!) & 0xff;
      } else if (bytes === 2) {
        const v = (layout.little ? block.readUInt16LE(at) : block.readUInt16BE(at)) +
          (layout.little ? block.readUInt16LE(prev) : block.readUInt16BE(prev));
        if (layout.little) block.writeUInt16LE(v & 0xffff, at);
        else block.writeUInt16BE(v & 0xffff, at);
      } else if (bytes === 4) {
        const v = ((layout.little ? block.readUInt32LE(at) : block.readUInt32BE(at)) +
          (layout.little ? block.readUInt32LE(prev) : block.readUInt32BE(prev))) >>> 0;
        if (layout.little) block.writeUInt32LE(v, at);
        else block.writeUInt32BE(v, at);
      }
    }
  }
  return block;
}

export function decodeBlock(raw: Buffer, layout: Layout, rowWidth: number, samplesPerPixel: number): Buffer | null {
  let block: Buffer;
  if (layout.compression === 1) block = Buffer.from(raw);
  else if (layout.compression === 8 || layout.compression === 32946) {
    try {
      block = zlib.inflateSync(raw);
    } catch {
      return null;
    }
  } else if (layout.compression === 50000) {
    if (typeof zlib.zstdDecompressSync !== "function") return null;
    try {
      block = zlib.zstdDecompressSync(raw);
    } catch {
      return null;
    }
  } else if (layout.compression === 5) {
    const decoded = lzwDecode(raw);
    if (decoded === null) return null;
    block = decoded;
  } else return null;
  return unpredict(block, layout, rowWidth, samplesPerPixel);
}

function sampleAt(block: Buffer, at: number, bits: number, format: number, little: boolean): number | null {
  if (bits === 8) {
    if (at + 1 > block.length) return null;
    return format === 2 ? block.readInt8(at) : block.readUInt8(at);
  }
  if (bits === 16) {
    if (at + 2 > block.length) return null;
    if (format === 2) return little ? block.readInt16LE(at) : block.readInt16BE(at);
    return little ? block.readUInt16LE(at) : block.readUInt16BE(at);
  }
  if (bits === 32) {
    if (at + 4 > block.length) return null;
    if (format === 3) return little ? block.readFloatLE(at) : block.readFloatBE(at);
    if (format === 2) return little ? block.readInt32LE(at) : block.readInt32BE(at);
    return little ? block.readUInt32LE(at) : block.readUInt32BE(at);
  }
  if (bits === 64 && format === 3) {
    if (at + 8 > block.length) return null;
    return little ? block.readDoubleLE(at) : block.readDoubleBE(at);
  }
  return null;
}

export function blockFor(
  layout: Layout,
  col: number,
  row: number,
  plane = 0,
): { index: number; x: number; y: number; rowWidth: number; rows: number } | null {
  if (col < 0 || row < 0 || col >= layout.width || row >= layout.height) return null;
  const planes = layout.planar === 2 ? layout.bands : 1;
  if (plane < 0 || plane >= planes) return null;
  if (layout.tiled) {
    const across = Math.ceil(layout.width / layout.blockWidth);
    const down = Math.ceil(layout.height / layout.blockHeight);
    const index = Math.floor(row / layout.blockHeight) * across + Math.floor(col / layout.blockWidth);
    return {

      index: plane * across * down + index,
      x: col % layout.blockWidth,
      y: row % layout.blockHeight,

      rowWidth: layout.blockWidth,
      rows: layout.blockHeight,
    };
  }
  const perStrip = layout.blockHeight;
  const strips = Math.ceil(layout.height / perStrip);
  const index = Math.floor(row / perStrip);
  return {
    index: plane * strips + index,
    x: col,
    y: row % perStrip,
    rowWidth: layout.width,

    rows: Math.min(perStrip, layout.height - index * perStrip),
  };
}

export function limitsOf(layout: Layout | null, grid: Grid | null, crs: string | null): string {
  const said: string[] = [];
  if (grid === null) {
    said.push(
      crs
        ? `Its coordinate system, "${crs}", is not one this can place on the earth — only WGS 84 UTM and plain longitude and latitude are read, because applying the wrong datum shifts a point by hundreds of metres without failing.`
        : "It carries no georeferencing, so nothing here can say where its pixels are.",
    );
  }
  if (layout === null) {
    said.push("Its pixel layout could not be read, so no sample can be fetched.");
  } else {
    if (!DECODABLE.has(layout.compression)) {
      const name = COMPRESSION_NAMES[layout.compression] ?? `scheme ${layout.compression}`;
      said.push(`Its pixels are stored as ${name}, which is not decoded here; ${DECODABLE_NAMES} are.`);
    }
    const widths = new Set(layout.bitsPerSample);
    if (widths.size > 1) said.push("Its bands are not all the same width, which this does not read.");
    const bits = layout.bitsPerSample[0] ?? 0;
    if (widths.size === 1 && ![8, 16, 32, 64].includes(bits)) {
      said.push(`Its samples are ${bits} bits wide; 8, 16, 32 and 64 are read.`);
    }
    if (layout.predictor !== 1 && layout.predictor !== 2 && layout.predictor !== 3) {
      said.push(`It uses predictor ${layout.predictor}, which is not undone here.`);
    }
    if (!layout.complete) {
      said.push(
        "Its table of block positions runs past the part of the file that was read, so some of its " +
          "ground could be reported as uncovered when it is not; no sample is taken from it.",
      );
    }
  }
  if (said.length === 0) return "Every band is read from the file itself. Nothing here is inferred.";
  return said.join(" ");
}

export interface EarthTile {
  path: string;
  grid: Grid | null;
  layout: Layout | null;
  footprint: Box | null;
  bands: number;
  crs: string | null;

  limits: string;

  readable: boolean;
}

export type ReadAt = (offset: number, length: number) => Promise<Buffer>;

export async function openEarthTile(path: string, readAt: ReadAt, size: number): Promise<EarthTile | null> {
  const HEADER = 8192;
  const head = await readAt(0, Math.min(HEADER, size));
  if (head.length < 8) return null;
  const marker = head.toString("latin1", 0, 2);
  if (marker !== "II" && marker !== "MM") return null;
  const little = marker === "II";
  if ((little ? head.readUInt16LE(2) : head.readUInt16BE(2)) !== 42) return null;
  const ifd = little ? head.readUInt32LE(4) : head.readUInt32BE(4);

  const spans = [{ from: 0, bytes: head }];
  if (ifd + 4096 > head.length) {
    const WINDOW = 4 * 1024 * 1024;
    const from = Math.max(0, Math.min(ifd - WINDOW / 8, size - WINDOW));
    const bytes = await readAt(Math.max(0, from), Math.min(WINDOW, size - Math.max(0, from)));
    if (bytes.length > 0) spans.push({ from: Math.max(0, from), bytes });
  }
  const tiff = openTiff(new Sparse(spans));
  if (tiff === null) return null;

  const grid = gridOf(tiff);
  const layout = layoutOf(tiff);
  const crs = tiff.ascii(tiff.entries.get(TIFF_TAGS.geoAsciiParams))?.split("|").map((s) => s.trim()).find((s) => s !== "") ?? null;
  const footprint = grid ? footprintOf(grid) : null;
  const limits = limitsOf(layout, grid, crs);
  const widths = layout ? new Set(layout.bitsPerSample) : new Set<number>();
  const readable =
    grid !== null &&
    layout !== null &&
    DECODABLE.has(layout.compression) &&
    layout.complete &&
    widths.size === 1 &&
    [8, 16, 32, 64].includes(layout.bitsPerSample[0] ?? 0) &&
    (layout.predictor === 1 || layout.predictor === 2);
  return {
    path,
    grid,
    layout,
    footprint,
    bands: grid?.bands ?? layout?.bands ?? 0,
    crs,
    limits,
    readable,
  };
}

export function blockSetBytes(layout: Layout, bands: number): number {
  const width = layout.blockWidth ?? layout.width;
  const height = layout.blockHeight ?? 1;
  const bits = layout.bitsPerSample[0] ?? 8;
  return width * height * Math.ceil(bits / 8) * (layout.planar === 2 ? bands : 1);
}

export const DEFAULT_BLOCK_BUDGET = 192 * 1024 * 1024;

export class BlockCache {
  private readonly blocks = new Map<number, Buffer>();
  private held = 0;

  constructor(private readonly budget = DEFAULT_BLOCK_BUDGET) {}

  get(index: number): Buffer | null {
    return this.blocks.get(index) ?? null;
  }

  set(index: number, block: Buffer): void {

    if (block.length > this.budget) return;
    if (this.held + block.length > this.budget) {
      this.blocks.clear();
      this.held = 0;
    }
    this.blocks.set(index, block);
    this.held += block.length;
  }

  get bytes(): number {
    return this.held;
  }
}

export async function samplesAt(
  tile: EarthTile,
  readAt: ReadAt,
  col: number,
  row: number,
  cache?: BlockCache,
): Promise<Float32Array | null> {
  const layout = tile.layout;
  if (!tile.readable || layout === null) return null;
  const bits = layout.bitsPerSample[0]!;
  const bytes = bits >> 3;
  const planes = layout.planar === 2 ? layout.bands : 1;
  const perBlock = layout.planar === 2 ? 1 : layout.bands;
  const out = new Float32Array(layout.bands);

  for (let plane = 0; plane < planes; plane += 1) {
    const where = blockFor(layout, col, row, plane);
    if (where === null) return null;
    const offset = layout.offsets[where.index];
    const count = layout.counts[where.index];
    if (offset === undefined || count === undefined || count <= 0) return null;
    let block = cache?.get(where.index) ?? null;
    if (block === null) {
      const raw = await readAt(offset, count);
      if (raw.length < count) return null;
      block = decodeBlock(raw, layout, where.rowWidth, perBlock);
      if (block === null) return null;
      cache?.set(where.index, block);
    }
    const base = (where.y * where.rowWidth + where.x) * perBlock * bytes;
    for (let b = 0; b < perBlock; b += 1) {

      const band = layout.planar === 2 ? plane : b;
      const format = layout.sampleFormat[band] ?? layout.sampleFormat[0] ?? 1;
      const value = sampleAt(block, base + b * bytes, bits, format, layout.little);
      if (value === null) return null;
      out[band] = value;
    }
  }
  return out;
}

export async function vectorAt(
  tile: EarthTile,
  readAt: ReadAt,
  point: Geographic,
): Promise<Float32Array | null> {
  if (tile.grid === null) return null;
  const pixel = pixelFor(tile.grid, point);
  if (pixel === null) return null;
  return samplesAt(tile, readAt, pixel.col, pixel.row);
}

export function alike(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / Math.sqrt(na * nb);
}

export interface Sampled {
  place: Geographic;
  col: number;
  row: number;
  vector: Float32Array;
}

export async function sweep(
  tile: EarthTile,
  readAt: ReadAt,
  across = 32,
): Promise<Sampled[]> {
  if (!tile.readable || tile.grid === null || tile.layout === null) return [];
  const grid = tile.grid;
  const step = Math.max(1, Math.floor(Math.min(grid.width, grid.height) / Math.max(1, across)));
  const out: Sampled[] = [];
  const cache = new BlockCache();
  for (let row = Math.floor(step / 2); row < grid.height; row += step) {
    for (let col = Math.floor(step / 2); col < grid.width; col += step) {
      const vector = await samplesAt(tile, readAt, col, row, cache);
      if (vector === null) continue;
      out.push({ place: placeOf(grid, col, row), col, row, vector });
    }
  }
  return out;
}

export function mostAlike(
  samples: readonly Sampled[],
  target: Float32Array,
  count = 5,
): Array<{ place: Geographic; score: number }> {
  return samples
    .map((s) => ({ place: s.place, score: alike(s.vector, target) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, count);
}
