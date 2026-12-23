import { open, stat, type FileHandle } from "node:fs/promises";
import type { Citation } from "./locator.js";

export class CbvsError extends Error {}

const MAGIC = "dGB";

const SUPPORTED_VERSION = 2;

const PLATFORM_LITTLE_ENDIAN = 1;
const TAIL_SIZE = 8;
const AUX_SIZE = 20;
const HEADER_FIXED_PREFIX = 24;
const COMPONENT_TRAILING_FIELDS = 28;
const GEOMETRY_SIZE = 89;
const POLICY_EXPLICIT_COORDS = 1;

const HEADER_WINDOW = 64 * 1024;

export interface Component {
  name: string;
  zStart: number;
  zStep: number;
  samples: number;

  storage: { bytes: number; integer: boolean; signed: boolean; code: number };
}

export interface Geometry {
  inlineStart: number; inlineStop: number; inlineStep: number;
  crosslineStart: number; crosslineStop: number; crosslineStep: number;

  fullyRectangular: boolean;
  tracesPerPosition: number;

  xOrigin: number; xPerInline: number; xPerCrossline: number;
  yOrigin: number; yPerInline: number; yPerCrossline: number;
}

export interface CbvsInfo {
  path: string;
  version: number;

  policy: number;
  components: Component[];
  geometry: Geometry;

  z: { start: number; step: number; count: number; domain: null };

  positions: number;
  traceStride: number;
  dataStart: number;

  samplesReadable: boolean;
  says: string;
  limits: string;
}

export function isCbvs(bytes: Buffer | Uint8Array): boolean {
  return bytes.length >= 8 && Buffer.from(bytes.subarray(0, 3)).toString("latin1") === MAGIC;
}

function decodeStorage(code: number): Component["storage"] {
  if (code >> 8 !== 1) {
    throw new CbvsError(`storage code 0x${code.toString(16)}: only codes whose high byte is 0x01 are implemented`);
  }
  if ((code & 0xe0) !== 0) {
    throw new CbvsError(`storage code 0x${code.toString(16)}: bits 5-7 are set and their meaning is unknown here`);
  }
  const bytes = 1 << (code & 0x07);
  const integer = (code & 0x08) !== 0;
  const signed = (code & 0x10) !== 0;
  if (integer && ![1, 2, 4, 8].includes(bytes)) {
    throw new CbvsError(`storage code 0x${code.toString(16)}: ${bytes}-byte integer is not a type this reads`);
  }
  if (!integer && ![4, 8].includes(bytes)) {
    throw new CbvsError(`storage code 0x${code.toString(16)}: ${bytes}-byte float is not a type this reads`);
  }
  return { bytes, integer, signed, code };
}

async function readAt(handle: FileHandle, offset: number, length: number, what: string): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, offset);
  if (bytesRead < length) {
    throw new CbvsError(`${what}: wanted ${length} bytes at ${offset} and the file ended after ${bytesRead}`);
  }
  return buffer;
}

export async function readCbvsInfo(path: string): Promise<CbvsInfo> {
  const size = (await stat(path)).size;
  const handle = await open(path, "r");
  try {
    const head = await readAt(handle, 0, Math.min(HEADER_WINDOW, size), `${path}: CBVS header`);
    if (!isCbvs(head)) throw new CbvsError(`${path} does not begin with ${MAGIC}, so it is not CBVS.`);

    const platform = head.readUInt8(3);
    if (platform !== PLATFORM_LITTLE_ENDIAN) {

      throw new CbvsError(
        `${path} was written on platform ${platform}, which is big-endian. This reader implements ` +
        "little-endian only, and decoding it anyway would return plausible garbage rather than fail.",
      );
    }
    const version = head.readUInt8(4);
    if (version !== SUPPORTED_VERSION) {
      throw new CbvsError(`${path} declares CBVS version ${version}; this reads version ${SUPPORTED_VERSION}.`);
    }
    const policy = head.readUInt8(6);
    const dataStart = head.readUInt32LE(8);
    const componentCount = head.readUInt32LE(20);
    if (componentCount < 1 || componentCount > 4096) {
      throw new CbvsError(`${path} declares an implausible component count of ${componentCount}.`);
    }

    const components: Component[] = [];
    let offset = HEADER_FIXED_PREFIX;
    for (let index = 0; index < componentCount; index += 1) {
      if (offset + 4 > head.length) throw new CbvsError(`${path}: the header window ends inside component ${index}.`);
      const nameLength = head.readUInt32LE(offset);
      if (nameLength > 1024 || offset + 4 + nameLength + COMPONENT_TRAILING_FIELDS > head.length) {
        throw new CbvsError(`${path}: component ${index} declares an unusable name length ${nameLength}.`);
      }
      const name = head.toString("latin1", offset + 4, offset + 4 + nameLength).replace(/\0+$/, "");
      const end = offset + 4 + nameLength;
      const storage = decodeStorage(head.readUInt32LE(end + 4));
      const zStart = head.readFloatLE(end + 8);
      const zStep = head.readFloatLE(end + 12);
      const samples = head.readInt32LE(end + 16);
      const scaler = head.readFloatLE(end + 24);
      if (samples < 1) throw new CbvsError(`${path}: component ${name} declares ${samples} samples.`);
      if (scaler !== 1) {

        throw new CbvsError(
          `${path}: component ${name} declares scaler ${scaler}. Only 1.0 is supported, because what ` +
          "any other value means is not established and applying it would change every sample.",
        );
      }
      components.push({ name, zStart, zStep, samples, storage });
      offset = end + COMPONENT_TRAILING_FIELDS;
    }

    if (offset + GEOMETRY_SIZE > head.length) throw new CbvsError(`${path}: the header window ends before the geometry block.`);
    const fullyRectangular = head.readInt32LE(offset) !== 0;
    const tracesPerPosition = Math.max(1, head.readInt32LE(offset + 4));
    const inlineStart = head.readInt32LE(offset + 8);
    const crosslineStart = head.readInt32LE(offset + 12);
    const inlineStop = head.readInt32LE(offset + 16);
    const crosslineStop = head.readInt32LE(offset + 20);
    const inlineStep = head.readInt32LE(offset + 24);
    const crosslineStep = head.readInt32LE(offset + 28);
    if (inlineStep === 0 || crosslineStep === 0) throw new CbvsError(`${path}: the bin grid declares a zero step.`);
    if (inlineStop < inlineStart || crosslineStop < crosslineStart) {
      throw new CbvsError(`${path}: the bin range runs backwards.`);
    }
    const geometry: Geometry = {
      inlineStart, inlineStop, inlineStep, crosslineStart, crosslineStop, crosslineStep,
      fullyRectangular, tracesPerPosition,
      xOrigin: head.readDoubleLE(offset + 32),
      xPerInline: head.readDoubleLE(offset + 40),
      xPerCrossline: head.readDoubleLE(offset + 48),
      yOrigin: head.readDoubleLE(offset + 56),
      yPerInline: head.readDoubleLE(offset + 64),
      yPerCrossline: head.readDoubleLE(offset + 72),
    };

    const tail = await readAt(handle, size - TAIL_SIZE, TAIL_SIZE, `${path}: CBVS end marker`);
    if (tail.toString("latin1", 5, 8) !== "BGd") {
      throw new CbvsError(`${path}: the end marker is not "BGd"; the file is truncated or not CBVS.`);
    }
    if (tail.readUInt8(4) !== PLATFORM_LITTLE_ENDIAN) {
      throw new CbvsError(`${path}: the end marker declares byte order ${tail.readUInt8(4)}; this reads little-endian only.`);
    }
    const trailerSize = tail.readUInt32LE(0);
    const trailerStart = size - TAIL_SIZE - trailerSize;
    if (trailerStart < dataStart) {
      throw new CbvsError(`${path}: a ${trailerSize}-byte trailer would overlap the traces, which start at ${dataStart}.`);
    }

    const traceStride = AUX_SIZE + components.reduce((sum, c) => sum + c.samples * c.storage.bytes, 0);
    const body = trailerStart - dataStart;
    if (body % traceStride !== 0) {

      throw new CbvsError(
        `${path}: the trace region is ${body} bytes, which is not a whole number of ${traceStride}-byte ` +
        "traces. The header and this file disagree, so no sample from it can be trusted.",
      );
    }
    const positions = body / traceStride;

    const samplesReadable = policy === POLICY_EXPLICIT_COORDS;
    const first = components[0]!;
    return {
      path, version, policy, components, geometry,
      z: { start: first.zStart, step: first.zStep, count: first.samples, domain: null },
      positions, traceStride, dataStart, samplesReadable,
      says:
        `A CBVS seismic volume: ${components.length} component${components.length === 1 ? "" : "s"} ` +
        `(${components.map((c) => c.name).join(", ")}), ${positions.toLocaleString("en")} traces of ` +
        `${first.samples} samples, inlines ${inlineStart}–${inlineStop} step ${inlineStep}, ` +
        `crosslines ${crosslineStart}–${crosslineStop} step ${crosslineStep}.`,
      limits: [
        "The z axis is not labelled time or depth: nothing in this header says which, and a 0-6 range " +
          "is as plausible in seconds as in kilometres.",
        samplesReadable
          ? "Samples can be read: this file stores a coordinate for every trace."
          : "Samples are refused: this file's position directory uses the compact bin-grid encoding, " +
            "which is not decoded here. Mis-indexing it would return the wrong trace for every request " +
            "without failing. The header, geometry and trace count above are exact.",
        "Nothing here interprets the amplitudes: no horizons, no attributes, no picks.",
      ].join(" "),
    };
  } finally {
    await handle.close();
  }
}

export interface Trace {
  inline: number;
  crossline: number;

  position: number;
  component: string;

  samples: number[];

  x: number;
  y: number;
  because: string;
}

export function coordinateOf(geometry: Geometry, inline: number, crossline: number): { x: number; y: number } {
  return {
    x: geometry.xOrigin + geometry.xPerInline * inline + geometry.xPerCrossline * crossline,
    y: geometry.yOrigin + geometry.yPerInline * inline + geometry.yPerCrossline * crossline,
  };
}

function sampleAt(buffer: Buffer, at: number, storage: Component["storage"]): number {
  if (!storage.integer) return storage.bytes === 4 ? buffer.readFloatLE(at) : buffer.readDoubleLE(at);
  if (storage.bytes === 1) return storage.signed ? buffer.readInt8(at) : buffer.readUInt8(at);
  if (storage.bytes === 2) return storage.signed ? buffer.readInt16LE(at) : buffer.readUInt16LE(at);
  if (storage.bytes === 4) return storage.signed ? buffer.readInt32LE(at) : buffer.readUInt32LE(at);
  return Number(storage.signed ? buffer.readBigInt64LE(at) : buffer.readBigUInt64LE(at));
}

export async function readTrace(info: CbvsInfo, position: number, component = 0): Promise<Trace> {
  if (!info.samplesReadable) {
    throw new CbvsError(
      `${info.path}: samples cannot be read from this file. Its position directory uses the compact ` +
      "bin-grid encoding, which is not decoded here, and indexing it wrongly would return the wrong " +
      "trace for every request without failing.",
    );
  }
  if (position < 0 || position >= info.positions) {
    throw new CbvsError(`${info.path}: trace ${position} is outside the ${info.positions} this file holds.`);
  }
  const chosen = info.components[component];
  if (chosen === undefined) throw new CbvsError(`${info.path}: component ${component} does not exist.`);

  const before = info.components.slice(0, component).reduce((sum, c) => sum + c.samples * c.storage.bytes, 0);
  const at = info.dataStart + position * info.traceStride + AUX_SIZE + before;
  const length = chosen.samples * chosen.storage.bytes;

  const handle = await open(info.path, "r");
  let buffer: Buffer;
  try {
    buffer = await readAt(handle, at, length, `${info.path}: trace ${position}`);
  } finally {
    await handle.close();
  }
  const samples = Array.from({ length: chosen.samples }, (_, i) => sampleAt(buffer, i * chosen.storage.bytes, chosen.storage));

  const perInline = Math.floor((info.geometry.crosslineStop - info.geometry.crosslineStart) / info.geometry.crosslineStep) + 1;
  const inline = info.geometry.inlineStart + Math.floor(position / perInline) * info.geometry.inlineStep;
  const crossline = info.geometry.crosslineStart + (position % perInline) * info.geometry.crosslineStep;
  const { x, y } = coordinateOf(info.geometry, inline, crossline);

  return {
    inline, crossline, position, component: chosen.name, samples, x, y,
    because:
      `${chosen.samples} samples of ${chosen.name} at trace ${position}` +
      `${info.geometry.fullyRectangular ? ` (inline ${inline}, crossline ${crossline})` : ""}, ` +
      `read from ${length} bytes at offset ${at}. Values are as stored; nothing was rescaled.`,
  };
}

export function citeTrace(info: CbvsInfo, trace: Trace, domain: "time" | "depth" | null): Citation | null {
  if (domain === null) return null;
  return {
    source: info.path,
    locator: {
      kind: "seismic_trace",
      inline: trace.inline,
      crossline: trace.crossline,
      trace: trace.position,

      component: info.components.findIndex((c) => c.name === trace.component),
      domain,
    },
    through: [],
  };
}
