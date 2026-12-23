import { open } from "node:fs/promises";
import { inflateSync } from "node:zlib";

export class RasterError extends Error {}

export interface Window {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Pixels {
  window: Window;

  values: number[];
  band: number;

  format: { bits: number; kind: "float" | "signed" | "unsigned" };
  because: string;
}

const TAG = {
  width: 256, height: 257, bits: 258, compression: 259,
  stripOffsets: 273, samples: 277, rowsPerStrip: 278, stripByteCounts: 279,
  planar: 284, tileWidth: 322, sampleFormat: 339,
} as const;

interface Header {
  little: boolean;
  entries: Map<number, { type: number; count: number; at: number }>;
}

function readHeader(head: Buffer): Header {
  const marker = head.toString("latin1", 0, 2);
  if (marker !== "II" && marker !== "MM") throw new RasterError("not a TIFF: no byte-order marker.");
  const little = marker === "II";
  const u16 = (o: number): number => (little ? head.readUInt16LE(o) : head.readUInt16BE(o));
  const u32 = (o: number): number => (little ? head.readUInt32LE(o) : head.readUInt32BE(o));
  if (u16(2) !== 42) throw new RasterError("BigTIFF and other versions are not read here; this handles classic TIFF.");
  const directory = u32(4);
  if (directory + 2 > head.length) throw new RasterError("the directory is past the header window this read.");
  const count = u16(directory);
  const entries = new Map<number, { type: number; count: number; at: number }>();
  for (let i = 0; i < count; i += 1) {
    const entry = directory + 2 + i * 12;
    if (entry + 12 > head.length) break;
    entries.set(u16(entry), { type: u16(entry + 2), count: u32(entry + 4), at: entry + 8 });
  }
  return { little, entries };
}

function valuesOf(head: Buffer, header: Header, tag: number): number[] {
  const entry = header.entries.get(tag);
  if (entry === undefined) return [];
  const { little } = header;
  const u16 = (o: number): number => (little ? head.readUInt16LE(o) : head.readUInt16BE(o));
  const u32 = (o: number): number => (little ? head.readUInt32LE(o) : head.readUInt32BE(o));
  const width = entry.type === 3 ? 2 : entry.type === 4 ? 4 : entry.type === 1 ? 1 : 0;
  if (width === 0) return [];

  const base = entry.count * width <= 4 ? entry.at : u32(entry.at);
  const out: number[] = [];
  for (let i = 0; i < entry.count; i += 1) {
    const at = base + i * width;
    if (at + width > head.length) break;
    out.push(width === 2 ? u16(at) : width === 4 ? u32(at) : head.readUInt8(at));
  }
  return out;
}

export async function readWindow(
  at: string,
  window: Window,
  band = 0,
  headerBytes = 64 * 1024,
): Promise<Pixels> {
  if (window.width <= 0 || window.height <= 0) {
    throw new RasterError(`a ${window.width}x${window.height} window holds no pixels.`);
  }
  const handle = await open(at, "r");
  try {
    const head = Buffer.alloc(headerBytes);
    const { bytesRead } = await handle.read(head, 0, headerBytes, 0);
    const header = readHeader(head.subarray(0, bytesRead));

    const one = (tag: number, fallback?: number): number => {
      const found = valuesOf(head, header, tag)[0];
      if (found === undefined) {
        if (fallback !== undefined) return fallback;
        throw new RasterError(`${at}: tag ${tag} is missing and has no default.`);
      }
      return found;
    };

    const width = one(TAG.width);
    const height = one(TAG.height);
    const samples = one(TAG.samples, 1);
    const bits = valuesOf(head, header, TAG.bits)[0] ?? 8;
    const compression = one(TAG.compression, 1);
    const planar = one(TAG.planar, 1);
    const sampleFormat = valuesOf(head, header, TAG.sampleFormat)[0] ?? 1;

    if (header.entries.has(TAG.tileWidth)) {
      throw new RasterError(
        `${at} is tiled, and this reads striped layouts only. A tiled window needs the tile grid, ` +
        "which is a different index — and guessing it would return the wrong pixels rather than fail.",
      );
    }
    if (planar !== 1) {
      throw new RasterError(
        `${at} stores its bands separately (planar configuration ${planar}) and this reads interleaved ` +
        "bands only. Reading it as interleaved would mix the bands together.",
      );
    }
    if (compression !== 1 && compression !== 8 && compression !== 32946) {
      throw new RasterError(
        `${at} uses compression ${compression}, which this does not decode. Returning zeros for it ` +
        "would say the pixels are empty when the truth is that nobody read them.",
      );
    }
    if (![8, 16, 32, 64].includes(bits)) {
      throw new RasterError(`${at}: ${bits}-bit samples are not read here.`);
    }
    if (band < 0 || band >= samples) {
      throw new RasterError(`${at} holds ${samples} band${samples === 1 ? "" : "s"}; band ${band} is not one of them.`);
    }
    if (window.x < 0 || window.y < 0 || window.x + window.width > width || window.y + window.height > height) {
      throw new RasterError(
        `the window ${window.width}x${window.height} at ${window.x}, ${window.y} runs outside this ` +
        `${width}x${height} raster. A clipped window would answer a question nobody asked.`,
      );
    }

    const rowsPerStrip = one(TAG.rowsPerStrip, height);
    const offsets = valuesOf(head, header, TAG.stripOffsets);
    const counts = valuesOf(head, header, TAG.stripByteCounts);
    if (offsets.length === 0) throw new RasterError(`${at} declares no strip offsets.`);

    const bytesPerSample = bits / 8;
    const rowBytes = width * samples * bytesPerSample;
    const values: number[] = [];

    const firstStrip = Math.floor(window.y / rowsPerStrip);
    const lastStrip = Math.floor((window.y + window.height - 1) / rowsPerStrip);
    const rows = new Map<number, Buffer>();
    for (let strip = firstStrip; strip <= lastStrip; strip += 1) {
      const offset = offsets[strip];
      const length = counts[strip];
      if (offset === undefined || length === undefined) {
        throw new RasterError(`${at}: strip ${strip} has no offset or byte count, so the window cannot be read.`);
      }
      const raw = Buffer.alloc(length);
      const got = await handle.read(raw, 0, length, offset);
      if (got.bytesRead < length) throw new RasterError(`${at}: strip ${strip} is short; the file is truncated.`);
      const body = compression === 1 ? raw : inflateSync(raw);
      for (let r = 0; r < rowsPerStrip; r += 1) {
        const row = strip * rowsPerStrip + r;
        if (row >= height) break;
        const from = r * rowBytes;
        if (from + rowBytes > body.length) break;
        rows.set(row, body.subarray(from, from + rowBytes));
      }
    }

    const read = (buffer: Buffer, at2: number): number => {
      const le = header.little;
      if (sampleFormat === 3) return bits === 32 ? (le ? buffer.readFloatLE(at2) : buffer.readFloatBE(at2))
        : (le ? buffer.readDoubleLE(at2) : buffer.readDoubleBE(at2));
      if (sampleFormat === 2) {
        if (bits === 8) return buffer.readInt8(at2);
        if (bits === 16) return le ? buffer.readInt16LE(at2) : buffer.readInt16BE(at2);
        if (bits === 32) return le ? buffer.readInt32LE(at2) : buffer.readInt32BE(at2);
        return Number(le ? buffer.readBigInt64LE(at2) : buffer.readBigInt64BE(at2));
      }
      if (bits === 8) return buffer.readUInt8(at2);
      if (bits === 16) return le ? buffer.readUInt16LE(at2) : buffer.readUInt16BE(at2);
      if (bits === 32) return le ? buffer.readUInt32LE(at2) : buffer.readUInt32BE(at2);
      return Number(le ? buffer.readBigUInt64LE(at2) : buffer.readBigUInt64BE(at2));
    };

    for (let y = window.y; y < window.y + window.height; y += 1) {
      const row = rows.get(y);
      if (row === undefined) throw new RasterError(`${at}: row ${y} is not in any strip that was read.`);
      for (let x = window.x; x < window.x + window.width; x += 1) {
        values.push(read(row, (x * samples + band) * bytesPerSample));
      }
    }

    const kind = sampleFormat === 3 ? "float" : sampleFormat === 2 ? "signed" : "unsigned";
    return {
      window, values, band,
      format: { bits, kind },
      because:
        `${values.length} pixels of band ${band} from a ${width}x${height} raster, ` +
        `${bits}-bit ${kind}, read from ${lastStrip - firstStrip + 1} strip` +
        `${lastStrip === firstStrip ? "" : "s"} of ${offsets.length}. Values are as stored; nothing was rescaled.`,
    };
  } finally {
    await handle.close();
  }
}
