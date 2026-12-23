/**
 * Which of the platform's fourteen native data kinds a thing is, and how to read the ones that are
 * arrays of numbers.
 *
 * The kinds are not this client's invention: `contracts/upstream/imbra/v1` names exactly fourteen —
 * audio, document, field, geometry, graph, image, mesh, signal, table, tensor, text, timeseries,
 * video, volume — and a viewer that covered twelve of them would leave two silently unreadable. So
 * the list is exhaustive here and the dispatcher is required to answer for every member of it, even
 * where the answer is "this is what it is, and here is why it is not drawn".
 *
 * Kept apart from the rendering for the reason the scene maths is: deciding what something *is* from
 * a media type is a decision with wrong answers, and a wrong answer here shows somebody a waveform of
 * a spreadsheet. It can be checked without a canvas.
 */

import { t } from "./i18n.js";
export class DataKindError extends Error {}

export const DATA_KINDS = [
  "audio", "document", "field", "geometry", "graph", "image", "mesh",
  "signal", "table", "tensor", "text", "timeseries", "video", "volume",
] as const;

export type DataKind = (typeof DATA_KINDS)[number];

const BY_EXTENSION: ReadonlyArray<[RegExp, DataKind]> = [
  [/\.(png|jpe?g|gif|webp|bmp|tiff?|avif|svg)$/i, "image"],
  [/\.(mp4|mov|webm|mkv|avi)$/i, "video"],
  [/\.(wav|mp3|m4a|flac|ogg|aac)$/i, "audio"],
  [/\.(csv|tsv|parquet|xlsx?|ods)$/i, "table"],
  [/\.(npy|npz)$/i, "tensor"],
  [/\.(segy|sgy|cbvs)$/i, "volume"],
  [/\.(obj|ply|stl|gltf|glb)$/i, "mesh"],
  [/\.(shp|geojson|kml|gpkg|wkt)$/i, "geometry"],
  [/\.(graphml|gexf|dot)$/i, "graph"],
  [/\.(nc|grib2?|hdf5?|h5|tif{1,2}w?)$/i, "field"],
  [/\.(pdf|docx?|pptx?|rtf|epub)$/i, "document"],
  [/\.(su|sac|mseed|miniseed)$/i, "signal"],
  [/\.(md|txt|log|json|ya?ml|html?)$/i, "text"],
  // Source code is text. Without this a dropped script was "of an unrecorded type" that nothing
  // could draw, when the only thing anyone wants of a .py file is to read it.
  [/\.(py|pyi|ts|tsx|mts|cts|js|mjs|cjs|jsx|rb|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|m|mm|sh|zsh|bash|fish|ps1|sql|r|jl|lua|pl|php|scala|toml|ini|cfg|conf|env|xml|css|scss|less|tex|bib|rst|csv)$/i, "text"],
];

/**
 * What something is, from what is actually known about it.
 *
 * The recorded modality is trusted over the media type where the two disagree, because the store's
 * modality was written by whatever read the bytes and the media type is frequently the browser's
 * guess — a `.npy` volume routinely arrives as `application/octet-stream`, which says nothing.
 *
 * Returns null rather than a default. "I do not know what this is" is a real answer and the viewer
 * has something honest to say about it; picking `text` because nothing else matched would render a
 * seismic volume as mojibake.
 */
export function dataKind(
  mediaType: string | null,
  modality: string | null,
  path: string | null = null,
): DataKind | null {
  const declared = (modality ?? "").trim().toLowerCase();
  if ((DATA_KINDS as readonly string[]).includes(declared)) return declared as DataKind;

  const media = (mediaType ?? "").trim().toLowerCase();
  const top = media.split("/")[0] ?? "";
  if (top === "image") return "image";
  if (top === "video") return "video";
  if (top === "audio") return "audio";
  if (/csv|tab-separated|parquet|spreadsheet/.test(media)) return "table";
  if (/pdf|msword|wordprocessing|presentation|epub/.test(media)) return "document";
  if (/x-npy|x-numpy/.test(media)) return "tensor";
  if (/json|yaml|xml|markdown/.test(media) || top === "text") return "text";

  // The extension last, and only when nothing better said: a name is the weakest evidence here, but
  // `application/octet-stream` plus `.npy` is still a tensor and calling it unknown helps nobody.
  if (path !== null) {
    for (const [pattern, kind] of BY_EXTENSION) if (pattern.test(path)) return kind;
  }
  // `structured` is the store's word for "read into fields", which is a table unless something said
  // otherwise. Checked after the extension so a structured `.npy` is still a tensor.
  if (declared === "structured") return "table";
  return null;
}

/** One line saying what a kind is, for a viewer that has to name something it cannot draw. */
export function kindDescription(kind: DataKind): string {
  const said: Record<DataKind, string> = {
    audio: t("explorer.aRecordingPlayedHereWith"),
    document: t("explorer.aDocumentWithPagesAnd"),
    field: t("explorer.aGriddedFieldAValue"),
    geometry: t("explorer.shapesWithCoordinatesPointsLines"),
    graph: t("explorer.nodesAndTheEdgesBetween"),
    image: t("explorer.aPicture"),
    mesh: t("explorer.aSurfaceBuiltFromVertices"),
    signal: t("explorer.aRecordedTraceAgainstTime"),
    table: t("explorer.rowsAndColumns"),
    tensor: t("explorer.anArrayOfNumbersWith"),
    text: t("explorer.text"),
    timeseries: t("explorer.valuesAgainstTime"),
    video: t("explorer.movingPictures"),
    volume: t("explorer.aThreeDimensionalArrayA"),
  };
  return said[kind];
}

/* ------------------------------------------------------------------------------ numpy arrays */

export interface NpyArray {
  dtype: string;
  shape: number[];
  /** Values in the file's storage order. Length is the product of the shape. */
  values: Float64Array;
  /** True when the file said the data is column-major, which changes what a slice means. */
  fortranOrder: boolean;
}

const NPY_MAGIC = [0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59]; // \x93NUMPY

/**
 * Read a `.npy` file for a local display preview.
 *
 * This adapter does not publish decoded Data, infer scientific axes or units, or admit Knowledge.
 * Scientific decoding and its provenance remain the producer's responsibility.
 *
 * Worth doing in the client rather than asking the daemon to convert: the store is full of arrays —
 * `{"format":"NPY","shape":[128,128,128],"dtype":"<i2"}` is an ordinary claim here — and a viewer that
 * could only show their shape would be a viewer that never shows the data.
 *
 * Deliberately strict. A header that cannot be parsed throws rather than guessing a shape, because a
 * wrong shape does not fail: it renders, as a plausible picture of nothing.
 */
export function readNpy(bytes: Uint8Array): NpyArray {
  if (bytes.length < 10) throw new DataKindError("too short to be a NumPy array");
  for (let i = 0; i < NPY_MAGIC.length; i += 1) {
    if (bytes[i] !== NPY_MAGIC[i]) throw new DataKindError("not a NumPy array (bad magic)");
  }
  const major = bytes[6]!;
  if (![1, 2, 3].includes(major)) throw new DataKindError(`unsupported NumPy version ${major}`);
  const headerStart = major === 1 ? 10 : 12;
  if (bytes.length < headerStart) throw new DataKindError("truncated NumPy header length");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // v1 uses two header-length bytes, v2 and v3 use four.
  const headerLength = major === 1 ? view.getUint16(8, true) : view.getUint32(8, true);
  if (headerLength > bytes.length - headerStart) throw new DataKindError("truncated NumPy header");
  const header = new TextDecoder("latin1").decode(bytes.subarray(headerStart, headerStart + headerLength));

  const descr = /'descr'\s*:\s*'([^']+)'/.exec(header)?.[1];
  const order = /'fortran_order'\s*:\s*(True|False)/.exec(header)?.[1];
  const fortran = order === "True";
  const shapeRaw = /'shape'\s*:\s*\(([^)]*)\)/.exec(header)?.[1];
  if (descr === undefined || shapeRaw === undefined || order === undefined) throw new DataKindError("unreadable NumPy header");

  const shape = shapeRaw.split(",").map((s) => s.trim()).filter((s) => s !== "").map((s) => {
    const n = Number(s);
    if (!/^\d+$/.test(s) || !Number.isSafeInteger(n) || n < 0) throw new DataKindError(`bad dimension "${s}"`);
    return n;
  });

  const little = descr.startsWith("<") || descr.startsWith("|");
  const type = descr.replace(/^[<>|=]/, "");
  const count = shape.reduce((a, b) => a * b, 1);
  if (!Number.isSafeInteger(count)) throw new DataKindError("array shape exceeds the preview range");
  const body = bytes.subarray(headerStart + headerLength);
  const data = new DataView(body.buffer, body.byteOffset, body.byteLength);

  const readers: Record<string, [number, (at: number) => number]> = {
    f8: [8, (at) => data.getFloat64(at, little)],
    f4: [4, (at) => data.getFloat32(at, little)],
    i8: [8, (at) => Number(data.getBigInt64(at, little))],
    i4: [4, (at) => data.getInt32(at, little)],
    i2: [2, (at) => data.getInt16(at, little)],
    i1: [1, (at) => data.getInt8(at)],
    u8: [8, (at) => Number(data.getBigUint64(at, little))],
    u4: [4, (at) => data.getUint32(at, little)],
    u2: [2, (at) => data.getUint16(at, little)],
    u1: [1, (at) => data.getUint8(at)],
    b1: [1, (at) => data.getUint8(at)],
  };
  const reader = readers[type];
  // Half floats are common in model output and there is no DataView accessor for them.
  if (reader === undefined && type === "f2") {
    if (body.byteLength < count * 2) throw new DataKindError(`array is short: needs ${count * 2} bytes, found ${body.byteLength}`);
    const values = new Float64Array(count);
    for (let i = 0; i < count; i += 1) values[i] = half(data.getUint16(i * 2, little));
    return { dtype: descr, shape, values, fortranOrder: fortran };
  }
  if (reader === undefined) throw new DataKindError(`unsupported NumPy dtype "${descr}"`);

  const [width, read] = reader;
  if (body.byteLength < count * width) {
    throw new DataKindError(`array is short: ${shape.join("×")} of ${descr} needs ${count * width} bytes, found ${body.byteLength}`);
  }
  const values = new Float64Array(count);
  for (let i = 0; i < count; i += 1) values[i] = read(i * width);
  return { dtype: descr, shape, values, fortranOrder: fortran };
}

/** IEEE 754 half precision, which DataView cannot read. */
function half(bits: number): number {
  const sign = (bits & 0x8000) ? -1 : 1;
  const exponent = (bits >> 10) & 0x1f;
  const fraction = bits & 0x3ff;
  if (exponent === 0) return sign * fraction * 2 ** -24;
  if (exponent === 0x1f) return fraction === 0 ? sign * Infinity : NaN;
  return sign * (fraction + 1024) * 2 ** (exponent - 25);
}

/**
 * One two-dimensional slice of an array, for drawing.
 *
 * The middle slice of the leading axis by default, because the first slice of a volume is routinely
 * its edge — padding, or the outside of the box — and a viewer that opens on it shows a black square
 * and looks broken.
 */
export function sliceOf(array: NpyArray, index?: number): { width: number; height: number; values: Float64Array; at: number; of: number } {
  const shape = array.shape;
  if (shape.length === 0) throw new DataKindError("a scalar has no slice");
  if (shape.length > 3) {
    throw new DataKindError(`Unsupported array dimensionality: ${shape.length} dimensions (${shape.join(" × ")}). This preview supports one to three dimensions; request a prepared slice with named axes from the producer.`);
  }
  if (shape.some((n) => n === 0)) throw new DataKindError("Empty array: a dimension has no cells to preview.");
  if (index !== undefined && !Number.isFinite(index)) throw new DataKindError("slice index must be finite");
  if (shape.length === 1) {
    return { width: shape[0]!, height: 1, values: array.values, at: 0, of: 1 };
  }
  const of = shape.length === 3 ? shape[0]! : 1;
  const at = Math.max(0, Math.min(Math.floor(index ?? of / 2), of - 1));
  const height = shape[shape.length - 2]!;
  const width = shape[shape.length - 1]!;
  const plane = height * width;
  if (!array.fortranOrder) {
    return { width, height, values: array.values.subarray(at * plane, (at + 1) * plane), at, of };
  }
  // A Fortran array's first axis varies fastest. Preserve the source buffer and gather the chosen
  // plane into the row-major coordinates expected by the raster, including a fixed leading axis.
  const values = new Float64Array(plane);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      values[y * width + x] = array.values[at + of * (y + height * x)]!;
    }
  }
  return { width, height, values, at, of };
}

/** Smallest and largest finite value, so a ramp is scaled to the data rather than to its outliers' NaNs. */
export function rangeOf(values: ArrayLike<number>): { min: number; max: number; finite: number } {
  let min = Infinity, max = -Infinity, finite = 0;
  for (let i = 0; i < values.length; i += 1) {
    const v = values[i]!;
    if (!Number.isFinite(v)) continue;
    finite += 1;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return finite === 0 ? { min: 0, max: 0, finite: 0 } : { min, max, finite };
}
