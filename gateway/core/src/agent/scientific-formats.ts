import { basename } from "node:path";
import { describeDatabase, isSqlite, readDatabase } from "./database.js";
import { isCbvs, readCbvsInfo } from "./cbvs.js";
import type { Citation } from "./locator.js";
import { describeWellLog, isWellLog, readWellLog } from "./well-log.js";

export class ScientificFormatError extends Error {}

export interface ScientificSurface {

  kind: "seismic" | "sonar" | "raster" | "gridded" | "pointcloud" | "welllog" | "database";

  format: string;

  text: string;

  facts: Record<string, string | number>;

  limits: string;

  citation?: Citation | null;
}

export const SEISMIC = new Set([".sgy", ".segy", ".seg", ".su"]);

export const SONAR = new Set([".xtf"]);
export const RASTER = new Set([".tif", ".tiff", ".gtif", ".geotiff", ".ntf", ".nitf"]);
export const GRIDDED = new Set([".nc", ".nc4", ".cdf", ".grb", ".grb2", ".grib", ".grib2"]);
export const POINTCLOUD = new Set([".las", ".laz"]);

export const WELLLOG = new Set([".las", ".lsx", ".lis"]);

export const DATABASE = new Set([".db", ".sqlite", ".sqlite3", ".gpkg", ".db3"]);

export function scientificExtensions(): Set<string> {
  return new Set([...SEISMIC, ...SONAR, ...RASTER, ...GRIDDED, ...POINTCLOUD, ...WELLLOG, ...DATABASE]);
}

const EBCDIC = buildEbcdic();

function buildEbcdic(): string[] {
  const table = new Array<string>(256).fill(" ");
  const runs: Array<[number, string]> = [
    [0x81, "abcdefghi"], [0x91, "jklmnopqr"], [0xa2, "stuvwxyz"],
    [0xc1, "ABCDEFGHI"], [0xd1, "JKLMNOPQR"], [0xe2, "STUVWXYZ"],
    [0xf0, "0123456789"],
  ];
  for (const [start, letters] of runs) {
    for (let i = 0; i < letters.length; i += 1) table[start + i] = letters[i]!;
  }
  const singles: Record<number, string> = {
    0x40: " ", 0x4b: ".", 0x4c: "<", 0x4d: "(", 0x4e: "+", 0x50: "&", 0x5a: "!", 0x5b: "$",
    0x5c: "*", 0x5d: ")", 0x5e: ";", 0x60: "-", 0x61: "/", 0x6b: ",", 0x6c: "%", 0x6d: "_",
    0x6e: ">", 0x6f: "?", 0x7a: ":", 0x7d: "'", 0x7e: "=", 0x7f: '"',
  };
  for (const [code, ch] of Object.entries(singles)) table[Number(code)] = ch;
  return table;
}

function decodeHeaderText(bytes: Buffer): string {
  const asAscii = bytes.toString("latin1");
  const asEbcdic = [...bytes].map((b) => EBCDIC[b] ?? " ").join("");
  const letters = (s: string): number => (s.match(/[A-Za-z0-9]/g) ?? []).length;
  const ebcdic = letters(asEbcdic);
  const ascii = letters(asAscii);
  if (ebcdic === 0 && ascii === 0) return "";
  return ebcdic > ascii ? asEbcdic : asAscii;
}

const SEGY_FORMATS: Record<number, string> = {
  1: "4-byte IBM float", 2: "4-byte integer", 3: "2-byte integer", 5: "4-byte IEEE float",
  8: "1-byte integer", 10: "4-byte unsigned integer", 11: "2-byte unsigned integer",
};

export function readSegy(bytes: Buffer): ScientificSurface | null {
  if (bytes.length < 3600) return null;
  const cards: string[] = [];
  const text = decodeHeaderText(bytes.subarray(0, 3200));
  for (let i = 0; i < 40; i += 1) {
    const card = text.slice(i * 80, (i + 1) * 80).replace(/\s+$/, "");
    if (card.trim() !== "") cards.push(card.trim());
  }
  const binary = bytes.subarray(3200, 3600);

  const plausible = (little: boolean): { samples: number; interval: number; formatCode: number } | null => {
    const at = (off: number): number => (little ? binary.readUInt16LE(off) : binary.readUInt16BE(off));
    const samples = at(20);
    const interval = at(16);
    const formatCode = at(24);
    if (samples === 0 || interval === 0) return null;
    if (formatCode < 1 || formatCode > 16) return null;

    return { samples, interval, formatCode };
  };

  const big = plausible(false);
  const chosen = big ?? plausible(true);
  if (chosen === null) return null;
  const { samples, interval, formatCode } = chosen;

  const facts: Record<string, string | number> = {
    samples_per_trace: samples,
    sample_interval_us: interval,
    record_length_ms: Math.round((samples * interval) / 1000),
    sample_format: SEGY_FORMATS[formatCode] ?? `code ${formatCode}`,
    header_cards: cards.length,

    byte_order: big === null ? "little-endian" : "big-endian",
  };
  const described = cards.slice(0, 6).join(" / ");
  return {
    kind: "seismic",
    format: "SEG-Y",
    text:
      `A SEG-Y seismic volume: ${samples} samples per trace at ${interval} µs, ` +
      `${facts["record_length_ms"]} ms of record, stored as ${facts["sample_format"]}.` +
      (described ? ` The survey's own header says: ${described}` : ""),
    facts,
    limits:
      "The traces themselves were not read — no amplitudes, no geometry beyond what the header states, " +
      "and no interpretation. This is the survey describing itself. SEG-Y has no magic number, so " +
      "being SEG-Y at all is inferred from the three mandatory fields reading plausibly; measured " +
      "against random bytes that is wrong about one time in seven hundred, and against every other " +
      "file format tried, never.",
  };
}

const SU_TRACE_IDS = 40;

export function readSu(bytes: Buffer): ScientificSurface | null {

  if (bytes.length < 244) return null;

  const first = (little: boolean): { ns: number; dt: number } | null => {
    const i16 = (at: number): number => (little ? bytes.readUInt16LE(at) : bytes.readUInt16BE(at));
    const ns = i16(114);
    const dt = i16(116);
    if (ns === 0 || dt === 0) return null;
    if (i16(28) > SU_TRACE_IDS) return null;
    return { ns, dt };
  };

  const attempt = (little: boolean): { ns: number; dt: number } | null => {
    const opening = first(little);
    if (opening === null) return null;
    const second = 240 + opening.ns * 4;
    if (second + 118 > bytes.length) return null;
    const ns2 = little ? bytes.readUInt16LE(second + 114) : bytes.readUInt16BE(second + 114);
    const dt2 = little ? bytes.readUInt16LE(second + 116) : bytes.readUInt16BE(second + 116);
    return ns2 === opening.ns && dt2 === opening.dt ? opening : null;
  };

  const little = attempt(true);
  const chosen = little ?? attempt(false);
  if (!chosen) return null;
  const byteOrder = chosen === little ? "little-endian" : "big-endian";

  const traceBytes = 240 + chosen.ns * 4;
  const facts: Record<string, string | number> = {
    samples_per_trace: chosen.ns,
    sample_interval_us: chosen.dt,
    record_length_ms: Math.round((chosen.ns * chosen.dt) / 1000),
    trace_bytes: traceBytes,
    byte_order: byteOrder,
  };
  return {
    kind: "seismic",
    format: "Seismic Unix",
    text:
      `A Seismic Unix trace file: ${chosen.ns} samples per trace at ${chosen.dt} microseconds, ` +
      `${facts["record_length_ms"]} ms of record, ${traceBytes} bytes to a trace.`,
    facts,
    limits:
      "The traces themselves were not read — no amplitudes and no geometry. SU carries no reel header, " +
      "so unlike SEG-Y there is no line name, area or date in the file: the format has nowhere to put " +
      "them. Two trace headers agree on the sample count and interval, which is the whole of what " +
      "identifies this as SU -- the format carries no marker, so a file that cannot show a second " +
      "trace where the first one implies it is refused rather than described.",
  };
}

export const TIFF_TAGS = {
  width: 256, height: 257, bitsPerSample: 258, compression: 259, samplesPerPixel: 277,
  software: 305, dateTime: 306, modelPixelScale: 33550, modelTiepoint: 33922,

  modelTransformation: 34264,
  geoKeyDirectory: 34735, geoDoubleParams: 34736, geoAsciiParams: 34737, gdalNodata: 42113,
} as const;

export function transverseMercatorOf(
  tiff: Pick<Tiff, "entries" | "values" | "valueAt">,
): { centralMeridian: number; scale: number; falseEasting: number; falseNorthing: number } | null {
  const directory = tiff.entries.get(TIFF_TAGS.geoKeyDirectory);
  const doubles = tiff.entries.get(TIFF_TAGS.geoDoubleParams);
  if (!directory || !doubles) return null;
  const keys = tiff.values(directory);
  const count = keys.length >= 4 ? (keys[3] ?? 0) : 0;
  if (count === 0 || keys.length < 4 + count * 4) return null;

  const inline = new Map<number, number>();
  const indexed = new Map<number, number>();
  for (let k = 0; k < count; k += 1) {
    const at = 4 + k * 4;
    const id = keys[at]!;
    if (keys[at + 1] === 0) inline.set(id, keys[at + 3]!);
    else if (keys[at + 1] === TIFF_TAGS.geoDoubleParams) indexed.set(id, keys[at + 3]!);
  }
  const number = (id: number): number | null => {
    const index = indexed.get(id);
    return index === undefined ? null : tiff.valueAt(doubles, index);
  };

  if (inline.get(1024) !== 1) return null;
  if (inline.get(3072) !== 32767) return null;
  if (inline.get(3075) !== 1) return null;
  if (inline.get(3076) !== 9001) return null;
  const originLatitude = number(3081);

  if (originLatitude === null || Math.abs(originLatitude) > 1e-9) return null;
  const centralMeridian = number(3080);
  if (centralMeridian === null || Math.abs(centralMeridian) > 180) return null;
  return {
    centralMeridian,
    scale: number(3092) ?? 1,
    falseEasting: number(3082) ?? 0,
    falseNorthing: number(3083) ?? 0,
  };
}

const PROJECTION_METHODS: Record<number, string> = {
  1: "transverse mercator", 2: "transverse mercator, modified Alaska", 3: "oblique mercator",
  4: "oblique mercator, Laborde", 5: "oblique mercator, Rosenmund", 6: "oblique mercator, Spherical",
  7: "mercator", 8: "Lambert conformal conic, 2 standard parallels", 9: "Lambert conformal conic, 1 standard parallel",
  10: "Lambert azimuthal equal area", 11: "Albers equal area", 12: "azimuthal equidistant",
  13: "equidistant conic", 14: "stereographic", 15: "polar stereographic", 16: "oblique stereographic",
  17: "equirectangular", 18: "Cassini-Soldner", 19: "gnomonic", 20: "Miller cylindrical",
  21: "orthographic", 22: "polyconic", 23: "Robinson", 24: "sinusoidal", 25: "van der Grinten",
  26: "new Zealand map grid", 27: "transverse mercator, south oriented",
};

function geoKeys(
  tiff: Pick<Tiff, "entries" | "values">,
  asciiBlob: string,
): { model: string | null; crs: string | null; userDefinedProjection: string | null } | null {
  const directory = tiff.entries.get(TIFF_TAGS.geoKeyDirectory);
  if (!directory) return null;
  const keys = tiff.values(directory);
  if (keys.length < 4) return null;
  const count = keys[3] ?? 0;
  if (keys.length < 4 + count * 4) return null;

  const found = new Map<number, { location: number; count: number; value: number }>();
  for (let k = 0; k < count; k += 1) {
    const at = 4 + k * 4;
    found.set(keys[at]!, { location: keys[at + 1]!, count: keys[at + 2]!, value: keys[at + 3]! });
  }

  const text = (id: number): string | null => {
    const key = found.get(id);
    if (!key || key.location !== TIFF_TAGS.geoAsciiParams) return null;

    const raw = asciiBlob.slice(key.value, key.value + key.count).replace(/\|$/, "").trim();
    return raw === "" ? null : raw;
  };
  const inline = (id: number): number | null => {
    const key = found.get(id);
    return key && key.location === 0 ? key.value : null;
  };

  const modelType = inline(1024);
  const model = modelType === 1 ? "projected" : modelType === 2 ? "geographic" : modelType === 3 ? "geocentric" : null;
  const projectedCode = inline(3072);
  const userDefined = projectedCode === 32767;

  const crs =
    modelType === 1 ? (text(3073) ?? text(1026) ?? null) : modelType === 2 ? (text(2049) ?? text(1026) ?? null) : null;
  const method = userDefined ? inline(3075) : null;
  const named = method === null ? null : (PROJECTION_METHODS[method] ?? `method ${method}`);
  return { model, crs, userDefinedProjection: named };
}

export interface Entry {
  tag: number;
  type: number;
  count: number;

  at: number;
  offset: number;
}

const TYPE_SIZE: Record<number, number> = {
  1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8, 17: 8, 18: 8,
};

export interface Span {
  from: number;
  bytes: Buffer;
}

export class Sparse {
  constructor(private readonly spans: readonly Span[]) {}

  static of(bytes: Buffer): Sparse {
    return new Sparse([{ from: 0, bytes }]);
  }

  slice(at: number, length: number): Buffer | null {
    if (at < 0 || length <= 0) return null;
    for (const span of this.spans) {
      if (at >= span.from && at + length <= span.from + span.bytes.length) {
        return span.bytes.subarray(at - span.from, at - span.from + length);
      }
    }
    return null;
  }
}

export interface Tiff {
  little: boolean;
  entries: Map<number, Entry>;

  valueAt(entry: Entry, index: number): number | null;

  values(entry: Entry | undefined): number[];
  ascii(entry: Entry | undefined): string | null;
  slice(at: number, length: number): Buffer | null;
}

export function openTiff(source: Buffer | Sparse): Tiff | null {
  const file = source instanceof Sparse ? source : Sparse.of(source);
  const head = file.slice(0, 8);
  if (head === null) return null;
  const marker = head.toString("latin1", 0, 2);
  const little = marker === "II";
  if (!little && marker !== "MM") return null;
  const u16 = (at: number): number | null => {
    const b = file.slice(at, 2);
    return b === null ? null : little ? b.readUInt16LE(0) : b.readUInt16BE(0);
  };
  const u32 = (at: number): number | null => {
    const b = file.slice(at, 4);
    return b === null ? null : little ? b.readUInt32LE(0) : b.readUInt32BE(0);
  };
  const f64 = (at: number): number | null => {
    const b = file.slice(at, 8);
    return b === null ? null : little ? b.readDoubleLE(0) : b.readDoubleBE(0);
  };
  const u64 = (at: number): number | null => {
    const b = file.slice(at, 8);
    if (b === null) return null;
    const v = little ? b.readBigUInt64LE(0) : b.readBigUInt64BE(0);

    return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : null;
  };

  const version = u16(2);
  if (version !== 42 && version !== 43) return null;
  const big = version === 43;
  if (big && (u16(4) !== 8 || u16(6) !== 0)) return null;

  const ifd = big ? u64(8) : u32(4);
  if (ifd === null) return null;
  const count = big ? u64(ifd) : u16(ifd);
  if (count === null) return null;
  const entryBytes = big ? 20 : 12;
  const valueField = big ? 12 : 8;
  const inlineBytes = big ? 8 : 4;
  const first = ifd + (big ? 8 : 2);
  const entries = new Map<number, Entry>();
  for (let i = 0; i < count; i += 1) {
    const at = first + i * entryBytes;
    const tag = u16(at);
    const type = u16(at + 2);
    const n = big ? u64(at + 4) : u32(at + 4);
    if (tag === null || type === null || n === null) break;

    const size = TYPE_SIZE[type] ?? 0;
    const inline = size > 0 && size * n <= inlineBytes;
    const offset = inline ? 0 : big ? u64(at + valueField) : u32(at + valueField);
    if (offset === null) break;
    entries.set(tag, { tag, type, count: n, at: at + valueField, offset });
  }

  const valueAt = (entry: Entry, index: number): number | null => {
    const size = TYPE_SIZE[entry.type] ?? 0;
    if (size === 0) return null;

    const base = size * entry.count <= inlineBytes ? entry.at : entry.offset;
    const at = base + index * size;
    if (entry.type === 12) return f64(at);
    if (entry.type === 3) return u16(at);
    if (entry.type === 4) return u32(at);

    if (entry.type === 16 || entry.type === 18) return u64(at);
    return null;
  };
  const ascii = (entry: Entry | undefined): string | null => {
    if (!entry || entry.type !== 2) return null;
    const b = file.slice(entry.count <= inlineBytes ? entry.at : entry.offset, entry.count);
    if (b === null) return null;
    return b.toString("latin1").replace(/\0+$/, "").trim() || null;
  };

  return {
    little,
    entries,
    valueAt,
    values: (entry) => {
      if (!entry) return [];
      const out: number[] = [];
      for (let i = 0; i < entry.count; i += 1) {
        const v = valueAt(entry, i);
        if (v === null) return out;
        out.push(v);
      }
      return out;
    },
    ascii,
    slice: (at, length) => file.slice(at, length),
  };
}

export function readTiff(source: Buffer | Sparse, at?: string): ScientificSurface | null {
  const tiff = openTiff(source);
  if (tiff === null) return null;
  const { entries, valueAt, ascii } = tiff;
  const width = entries.get(TIFF_TAGS.width);
  const height = entries.get(TIFF_TAGS.height);
  if (!width || !height) return null;
  const w = valueAt(width, 0) ?? 0;
  const h = valueAt(height, 0) ?? 0;
  const bands = entries.has(TIFF_TAGS.samplesPerPixel) ? valueAt(entries.get(TIFF_TAGS.samplesPerPixel)!, 0) ?? 1 : 1;
  const facts: Record<string, string | number> = { width: w, height: h, bands };

  const scale = entries.get(TIFF_TAGS.modelPixelScale);
  const tie = entries.get(TIFF_TAGS.modelTiepoint);
  const matrix = entries.get(TIFF_TAGS.modelTransformation);

  const fromMatrix = ((): { px: number; py: number; originX: number; originY: number } | null => {
    if (!matrix || matrix.count < 16) return null;
    const m = (i: number): number | null => valueAt(matrix, i);
    const [a, b, , d] = [m(0), m(1), m(2), m(3)];
    const [e, f2, , h2] = [m(4), m(5), m(6), m(7)];
    if (a === null || b === null || d === null || e === null || f2 === null || h2 === null) return null;
    if (Math.abs(b) > Math.abs(a) * 1e-9 || Math.abs(e) > Math.abs(f2) * 1e-9) return null;

    return { px: Math.abs(a), py: Math.abs(f2), originX: d, originY: h2 };
  })();

  let geo = "";
  if (fromMatrix || (scale && tie && scale.count >= 2 && tie.count >= 6)) {
    const px = fromMatrix ? fromMatrix.px : valueAt(scale!, 0);
    const py = fromMatrix ? fromMatrix.py : valueAt(scale!, 1);
    const originX = fromMatrix ? fromMatrix.originX : valueAt(tie!, 3);
    const originY = fromMatrix ? fromMatrix.originY : valueAt(tie!, 4);
    if (px !== null && py !== null && originX !== null && originY !== null && px > 0) {
      facts["pixel_size_x"] = px;
      facts["pixel_size_y"] = py;
      facts["origin_x"] = originX;
      facts["origin_y"] = originY;
      facts["extent_x"] = px * w;
      facts["extent_y"] = py * h;
      geo =
        ` It is georeferenced: ${px} by ${py} units per pixel, origin at ${originX.toFixed(4)}, ` +
        `${originY.toFixed(4)}, covering ${(px * w).toFixed(1)} by ${(py * h).toFixed(1)} units.`;
    }
  }

  const declared = geoKeys(tiff, ascii(entries.get(TIFF_TAGS.geoAsciiParams)) ?? "");
  const blob = ascii(entries.get(TIFF_TAGS.geoAsciiParams));
  const firstField = blob?.split("|").map((t) => t.trim()).find((t) => t !== "") ?? null;

  const cited = declared?.crs ?? firstField;
  const crs = declared?.userDefinedProjection
    ? `user-defined ${declared.userDefinedProjection}${cited ? ` on ${cited}` : ""}`
    : cited;
  if (crs) facts["crs"] = crs;
  if (declared?.model) facts["coordinates"] = declared.model;

  if (declared?.userDefinedProjection) facts["projection"] = declared.userDefinedProjection;
  const software = ascii(entries.get(TIFF_TAGS.software));
  if (software) facts["software"] = software;
  const captured = ascii(entries.get(TIFF_TAGS.dateTime));
  if (captured) facts["captured"] = captured;

  const georeferenced = geo !== "";
  return {
    kind: "raster",
    format: georeferenced ? "GeoTIFF" : "TIFF",

    citation: at === undefined ? null : {
      source: at,
      locator: {
        kind: "raster_window",
        window: { x: 0, y: 0, width: w, height: h },
        ...(crs ? { crs } : {}),

        ...(georeferenced
          ? {
              bounds: [
                facts["origin_x"] as number,
                (facts["origin_y"] as number) - (facts["extent_y"] as number),
                (facts["origin_x"] as number) + (facts["extent_x"] as number),
                facts["origin_y"] as number,
              ] as [number, number, number, number],
            }
          : {}),
      },
      through: [],
    },
    text:
      `A ${georeferenced ? "georeferenced raster" : "raster image"}: ${w} by ${h} pixels, ` +
      `${bands} band${bands === 1 ? "" : "s"}.${geo}` +
      (crs ? ` Coordinate system: ${crs}.` : "") +
      (captured ? ` Recorded ${captured}.` : "") +
      (software ? ` Written by ${software}.` : ""),
    facts,
    limits: georeferenced
      ? "No pixels were read: nothing here describes what is *in* the scene, only where and how big it is."
      : "No pixels were read, and the file carries no georeferencing, so this is a picture of unknown extent.",
  };
}

const GRIB_CENTRE: Record<number, string> = {
  7: "NCEP", 8: "US NWS Telecommunications Gateway", 9: "US NWS other", 34: "JMA Tokyo",
  38: "CMA Beijing", 46: "INPE Brazil", 54: "CMC Montreal", 57: "US Air Force Weather Agency",
  58: "Fleet Numerical Meteorology and Oceanography", 59: "NOAA Earth System Research Laboratory",
  60: "NCAR", 74: "UK Met Office", 78: "DWD Offenbach", 80: "CNMCA Rome", 82: "SMHI Norrköping",
  84: "IPMA Lisbon", 85: "Météo-France Toulouse", 86: "FMI Helsinki", 88: "MET Norway",
  94: "DMI Copenhagen", 96: "Nicosia", 97: "ESA", 98: "ECMWF", 99: "KNMI De Bilt",
  160: "NOAA NESDIS", 161: "NOAA OAR", 176: "COLA", 195: "NOAA NOS",
};

const GRIB_REFERENCE_MEANS: Record<number, string> = {
  0: "its analysis time", 1: "the start of the forecast", 2: "the forecast's verifying time",
  3: "the observation time",
};

const GRIB_DATA_KIND: Record<number, string> = {
  0: "analysis", 1: "forecast", 2: "analysis and forecast", 3: "control forecast",
  4: "perturbed forecast", 5: "control and perturbed forecast", 6: "processed satellite observations",
  7: "processed radar observations", 8: "event probability",
};

const GRIB_STATUS: Record<number, string> = {
  0: "operational", 1: "operational test", 2: "research", 3: "re-analysis", 4: "TIGGE",
  5: "TIGGE test", 6: "sub-seasonal operational", 7: "sub-seasonal test", 8: "UERRA", 9: "UERRA test",
};

const GRIB_PARAMETER: Record<string, string> = {
  "0/0/0": "temperature", "0/0/1": "virtual temperature", "0/0/2": "potential temperature",
  "0/0/4": "maximum temperature", "0/0/5": "minimum temperature", "0/0/6": "dew point temperature",
  "0/0/17": "skin temperature",
  "0/1/0": "specific humidity", "0/1/1": "relative humidity", "0/1/3": "precipitable water",
  "0/1/7": "precipitation rate", "0/1/8": "total precipitation", "0/1/11": "snow depth",
  "0/1/22": "cloud water",
  "0/2/1": "wind speed", "0/2/2": "u-component of wind", "0/2/3": "v-component of wind",
  "0/2/8": "vertical velocity", "0/2/22": "wind gust",
  "0/3/0": "pressure", "0/3/1": "pressure reduced to mean sea level", "0/3/5": "geopotential height",
  "0/3/9": "geometric height",
  "0/4/7": "downward short-wave radiation flux",
  "0/6/1": "total cloud cover", "0/6/3": "low cloud cover", "0/6/4": "medium cloud cover",
  "0/6/5": "high cloud cover",
  "0/7/6": "convective available potential energy", "0/7/7": "convective inhibition",
  "2/0/0": "land cover", "2/0/1": "surface roughness", "2/0/22": "soil moisture",
  "10/0/3": "significant height of combined wind waves and swell", "10/0/4": "direction of wind waves",
  "10/3/0": "water temperature", "10/4/3": "salinity",
};

const GRIB_SURFACE: Record<number, string> = {
  1: "the ground or water surface", 2: "the cloud base", 3: "the cloud top", 4: "the 0 °C isotherm",
  6: "the maximum wind level", 7: "the tropopause", 8: "the top of the atmosphere",
  100: "an isobaric surface", 101: "mean sea level", 102: "a height above mean sea level",
  103: "a height above ground", 104: "a sigma level", 106: "a depth below land surface",
  108: "a pressure difference from the ground", 200: "the whole atmosphere",
};

const GRIB_TIME_UNIT: Record<number, string> = {
  0: "minute", 1: "hour", 2: "day", 3: "month", 4: "year", 10: "3 hours", 11: "6 hours",
  12: "12 hours", 13: "second",
};

function gribAngle(bytes: Buffer, at: number): number {
  const raw = bytes.readUInt32BE(at);
  const magnitude = raw & 0x7fffffff;
  return ((raw & 0x80000000) !== 0 ? -magnitude : magnitude) / 1e6;
}

function gribGridAndParameter(bytes: Buffer, discipline: number, from: number): Record<string, string | number> {
  const facts: Record<string, string | number> = {};
  let at = from;
  for (let section = 0; section < 8; section += 1) {
    if (at + 5 > bytes.length) break;
    const length = bytes.readUInt32BE(at);
    const number = bytes.readUInt8(at + 4);
    if (length < 5 || number < 2 || number > 7) break;
    if (at + length > bytes.length) break;

    if (number === 3 && length >= 72 && at + 72 <= bytes.length && bytes.readUInt16BE(at + 12) === 0) {
      facts["grid_points"] = bytes.readUInt32BE(at + 6);
      facts["grid"] = `${bytes.readUInt32BE(at + 30)} by ${bytes.readUInt32BE(at + 34)}`;
      const north = gribAngle(bytes, at + 46);
      const south = gribAngle(bytes, at + 55);
      facts["north"] = Math.max(north, south);
      facts["south"] = Math.min(north, south);
      facts["west"] = gribAngle(bytes, at + 50);
      facts["east"] = gribAngle(bytes, at + 59);
      const di = bytes.readUInt32BE(at + 63) / 1e6;
      const dj = bytes.readUInt32BE(at + 67) / 1e6;

      facts["resolution_degrees"] = di === dj ? di : `${di} by ${dj}`;
    }
    if (number === 4 && length >= 34 && at + 34 <= bytes.length && bytes.readUInt16BE(at + 7) === 0) {
      const category = bytes.readUInt8(at + 9);
      const parameter = bytes.readUInt8(at + 10);
      facts["parameter"] =
        GRIB_PARAMETER[`${discipline}/${category}/${parameter}`] ??
        `discipline ${discipline}, category ${category}, parameter ${parameter}`;
      const surface = bytes.readUInt8(at + 22);
      if (GRIB_SURFACE[surface]) facts["level"] = GRIB_SURFACE[surface];
      const unit = bytes.readUInt8(at + 17);
      const ahead = bytes.readUInt32BE(at + 18);
      if (GRIB_TIME_UNIT[unit]) {

        facts["lead_time"] =
          ahead === 0
            ? "at the analysis time"
            : `${ahead} ${GRIB_TIME_UNIT[unit]}${ahead === 1 ? "" : "s"} ahead`;
      }
    }
    at += length;
  }
  return facts;
}

function gribIdentification(bytes: Buffer): Record<string, string | number> | null {
  if (bytes.length < 16 + 21) return null;
  const length = bytes.readUInt32BE(16);
  if (length < 21 || bytes.readUInt8(20) !== 1) return null;

  const facts: Record<string, string | number> = {};
  const centre = bytes.readUInt16BE(21);
  facts["centre"] = GRIB_CENTRE[centre] ?? `centre ${centre}`;
  const subCentre = bytes.readUInt16BE(23);
  if (subCentre !== 0) facts["sub_centre"] = subCentre;

  const year = bytes.readUInt16BE(28);
  const month = bytes.readUInt8(30);
  const day = bytes.readUInt8(31);
  const hour = bytes.readUInt8(32);
  const minute = bytes.readUInt8(33);
  const second = bytes.readUInt8(34);

  const two = (n: number): string => String(n).padStart(2, "0");
  if (year >= 1900 && year <= 2200 && month >= 1 && month <= 12 && day >= 1 && day <= 31 && hour <= 23 && minute <= 59 && second <= 60) {
    facts["reference_time"] = `${year}-${two(month)}-${two(day)}T${two(hour)}:${two(minute)}:${two(second)}Z`;
    facts["reference_time_is"] = GRIB_REFERENCE_MEANS[bytes.readUInt8(27)] ?? `code ${bytes.readUInt8(27)}`;
  }
  const status = bytes.readUInt8(35);
  if (GRIB_STATUS[status]) facts["production_status"] = GRIB_STATUS[status];
  const kind = bytes.readUInt8(36);
  if (GRIB_DATA_KIND[kind]) facts["data_kind"] = GRIB_DATA_KIND[kind];
  return facts;
}

const GRIB_DISCIPLINE: Record<number, string> = {
  0: "meteorological", 1: "hydrological", 2: "land surface", 3: "space", 10: "oceanographic",
};

export function readGridded(bytes: Buffer): ScientificSurface | null {
  const magic = bytes.toString("latin1", 0, 4);

  if (magic === "GRIB") {

    if (bytes.length < 8) return null;
    const edition = bytes.readUInt8(7);

    if (edition !== 1 && edition !== 2) return null;
    const facts: Record<string, string | number> = { edition };
    let identified: Record<string, string | number> | null = null;
    if (edition === 2) {
      const discipline = bytes.readUInt8(6);
      facts["discipline"] = GRIB_DISCIPLINE[discipline] ?? `code ${discipline}`;
      identified = gribIdentification(bytes);
      if (identified) {
        Object.assign(facts, identified);

        Object.assign(facts, gribGridAndParameter(bytes, discipline, 16 + bytes.readUInt32BE(16)));
      }
    } else {

      facts["message_length_bytes"] = (bytes.readUInt8(4) << 16) | (bytes.readUInt8(5) << 8) | bytes.readUInt8(6);
    }
    const what = edition === 2 ? `, ${facts["discipline"]} data` : "";

    const run = identified
      ? ` Produced by ${facts["centre"]}` +
        (facts["data_kind"] ? ` as ${/^[aeiou]/.test(String(facts["data_kind"])) ? "an" : "a"} ${facts["data_kind"]}` : "") +
        (facts["production_status"] && facts["production_status"] !== "operational"
          ? ` (${facts["production_status"]})`
          : "") +
        (facts["reference_time"] ? `, with ${facts["reference_time"]} ${facts["reference_time_is"]}` : "") +
        "."
      : "";

    const grid = facts["grid"]
      ? ` On a ${facts["grid"]} grid at ${facts["resolution_degrees"]}°, ` +
        `covering ${facts["south"]} to ${facts["north"]} north and ${facts["west"]} to ${facts["east"]} east.`
      : "";
    const first = facts["parameter"]
      ? ` Its first message is ${facts["parameter"]}` +
        (facts["level"] ? ` at ${facts["level"]}` : "") +
        (facts["lead_time"] ? `, ${facts["lead_time"]}` : "") +
        "."
      : "";
    return {
      kind: "gridded",
      format: `GRIB${edition}`,
      text:
        `A GRIB${edition} gridded forecast or analysis${what}.${run}${first}${grid} ` +
        `GRIB holds one or more coded grids, each with its own parameter, level and valid time.`,
      facts,
      limits:
        (identified
          ? "Read: which centre produced this, when, and what kind of run it was. "
          : "Only the indicator section was read. ") +
        (facts["parameter"]
          ? "The parameter, level, lead time and grid are those of the file's first message only — " +
            "a GRIB file is a concatenation of messages and the rest were not looked at, so this says " +
            "what the file opens with rather than what it contains. No values were decoded. "
          : "The parameter, the grid, the level and the valid time are in later sections and were not " +
            "decoded, and no values were read. ") +
        (facts["grid"] === undefined && facts["parameter"] !== undefined
          ? "The grid is on a template this does not decode, so its shape is unknown rather than absent. "
          : "") +
        (edition === 1
          ? "GRIB1 carries no discipline in that section — what kind of data it is lives in the " +
            "product definition section, which was not read, so none is claimed here."
          : "") +
        (edition === 2 && !identified
          ? "The identification section could not be reached, so who produced this and when are " +
            "unknown rather than absent."
          : ""),
    };
  }

  if (bytes.length > 8 && bytes.readUInt8(0) === 0x89 && bytes.toString("latin1", 1, 4) === "HDF") {
    const facts: Record<string, string | number> = { container: "HDF5" };

    const version = bytes.readUInt8(8);
    if (version <= 3) facts["superblock_version"] = version;

    const offsetsAt = version <= 1 ? 13 : 9;
    const offsetBytes = bytes.length > offsetsAt ? bytes.readUInt8(offsetsAt) : 0;
    if (offsetBytes === 4 || offsetBytes === 8) {
      facts["offset_bytes"] = offsetBytes;

      const eofAt = version <= 1 ? 24 + offsetBytes * 2 : 12 + offsetBytes * 2;
      if (offsetBytes === 8 && bytes.length >= eofAt + 8) {
        const declared = Number(bytes.readBigUInt64LE(eofAt));

        if (Number.isSafeInteger(declared) && declared > 0) facts["declared_bytes"] = declared;
      }
    }

    const head = bytes.toString("latin1", 0, Math.min(bytes.length, 65536));
    const netcdf4 = head.includes("_Netcdf4Dimid") || head.includes("_Netcdf4Coordinates");
    if (netcdf4) facts["convention"] = "netCDF-4";
    return {
      kind: "gridded",
      format: netcdf4 ? "NetCDF-4 / HDF5" : "HDF5",
      text:
        (netcdf4
          ? "A NetCDF-4 file, which is HDF5 underneath: a hierarchy of named groups, dimensions and " +
            "variables, typically a gridded product with named axes."
          : "An HDF5 file: a hierarchy of named groups and datasets. Nothing marks it as netCDF-4, so " +
            "what it holds is not assumed.") +
        (facts["declared_bytes"] ? ` It states its own length as ${facts["declared_bytes"]} bytes.` : ""),
      facts,
      limits:
        "The variables were not named. HDF5 keeps its directory in a fractal heap and a B-tree rather " +
        "than a flat header, so listing them means walking that structure — the names are in the file " +
        "as plain strings and are deliberately not scraped, because scraping returns `deflate` and " +
        "`DIMENSION_SCALE` alongside them and no way to tell which is which. Nothing inside was read." +
        (facts["declared_bytes"]
          ? " The length above is what the file says about itself; comparing it with the file's actual " +
            "size is how a complete one is told from a download that stopped."
          : ""),
    };
  }

  if (magic.startsWith("CDF")) {
    const version = bytes.readUInt8(3);

    if (version !== 1 && version !== 2 && version !== 5) return null;
    const facts: Record<string, string | number> = { classic_version: version };
    const header = readClassicHeader(bytes, version);
    const dims = header.dimensions;
    const vars = header.variables;
    if (dims.length > 0) facts["dimensions"] = dims.join(", ");
    if (vars.length > 0) facts["variables"] = vars.map((v) => (v.units ? `${v.name} (${v.units})` : v.name)).join(", ");

    const named =
      vars.length > 0
        ? ` It holds ${vars.length} variable${vars.length === 1 ? "" : "s"}: ` +
          `${vars.map((v) => (v.units ? `${v.name} in ${v.units}` : v.name)).join(", ")}.`
        : "";

    for (const [name, value] of header.provenance) facts[name] = value;
    const producedBy = header.provenance.get("source") ?? header.provenance.get("model");
    const ran = header.provenance.get("institution");
    const called = header.provenance.get("title");

    const attribution = ((): string => {
      if (producedBy && ran) return ` It says it came from ${producedBy}, run at ${ran}.`;
      if (producedBy) return ` It says it came from ${producedBy}.`;
      if (ran) return ` It says it was run at ${ran}.`;
      if (called) return ` It calls itself "${called}", and does not say what produced it.`;
      return " It does not say what produced it.";
    })() + (called && (producedBy || ran) ? ` Titled "${called}".` : "");

    return {
      kind: "gridded",
      format: `NetCDF classic v${version}`,
      text:
        `A NetCDF classic file` +
        (dims.length > 0 ? ` on ${dims.length} dimension${dims.length === 1 ? "" : "s"}: ${dims.join(", ")}.` : ".") +
        named +
        attribution +
        " NetCDF holds named variables over shared axes, which is how gridded model output is usually stored.",
      facts,
      limits: !header.understood
        ? `This is CDF-${version}, which sizes its header fields differently from the classic layout ` +
          "this reads. Nothing inside was read rather than read wrongly — the format is named from the " +
          "magic bytes and that is all."
        : vars.length > 0
          ? "The names, shapes and units come from the header. No values were read, so nothing here " +
            "says what the numbers are, over what period, or whether they are sensible."
          : "The dimensions were read from the header; the variables and their values were not. Nothing " +
            "here says what quantity is stored or over what period.",
    };
  }
  return null;
}

interface ClassicVariable {
  name: string;
  units?: string;
}

const GRID_PROVENANCE = ["source", "institution", "title", "history", "model", "Conventions"] as const;

function readClassicHeader(
  bytes: Buffer,
  version: number,
): {
  dimensions: string[];
  variables: ClassicVariable[];
  understood: boolean;
  provenance: Map<string, string>;
} {
  const dimensions: string[] = [];
  const variables: ClassicVariable[] = [];
  const provenance = new Map<string, string>();

  if (version !== 1 && version !== 2) return { dimensions, variables, understood: false, provenance };
  const offsetBytes = version === 2 ? 8 : 4;

  try {
    let at = 8;
    const u32 = (): number => {
      const v = bytes.readUInt32BE(at);
      at += 4;
      return v;
    };
    const padded = (n: number): number => n + ((4 - (n % 4)) % 4);
    const readName = (): string => {
      const len = u32();
      if (len > bytes.length - at) throw new RangeError("name past the end");
      const name = bytes.toString("utf8", at, at + len);
      at += padded(len);
      return name;
    };

    const readAttributes = (wanted: readonly string[]): Map<string, string> => {
      const found = new Map<string, string>();
      const tag = u32();
      const n = u32();
      if (tag !== 12) return found;
      for (let i = 0; i < Math.min(n, 64); i += 1) {
        const name = readName();
        const type = u32();
        const count = u32();
        const width = type === 1 || type === 2 ? 1 : type === 3 ? 2 : type === 6 ? 8 : 4;
        const start = at;
        at += padded(count * width);

        if (type === 2 && wanted.includes(name)) {
          const text = bytes.toString("utf8", start, start + count).replace(/\0+$/, "").trim();
          if (text !== "") found.set(name, text);
        }
      }
      return found;
    };

    const dimTag = u32();
    const dimCount = u32();
    if (dimTag === 10) {
      for (let i = 0; i < Math.min(dimCount, 64); i += 1) {
        const name = readName();
        const size = u32();
        dimensions.push(`${name}=${size === 0 ? "unlimited" : size}`);
      }
    }

    for (const [name, value] of readAttributes(GRID_PROVENANCE)) provenance.set(name, value);
    const varTag = u32();
    const varCount = u32();
    if (varTag !== 11) return { dimensions, variables, understood: true, provenance };
    for (let i = 0; i < Math.min(varCount, 64); i += 1) {
      const name = readName();
      const rank = u32();
      at += Math.min(rank, 1024) * 4;
      const units = readAttributes(["units"]).get("units");
      u32();
      u32();
      at += offsetBytes;
      variables.push(units ? { name, units } : { name });
    }
  } catch {

  }
  return { dimensions, variables, understood: true, provenance };
}

export function readLas(bytes: Buffer): ScientificSurface | null {
  if (bytes.length < 227 || bytes.toString("latin1", 0, 4) !== "LASF") return null;
  const major = bytes.readUInt8(24);
  const minor = bytes.readUInt8(25);
  const pointFormat = bytes.readUInt8(104);
  const legacyCount = bytes.readUInt32LE(107);

  const wideAvailable = (major > 1 || (major === 1 && minor >= 4)) && bytes.length >= 255;
  const wideCount = wideAvailable ? Number(bytes.readBigUInt64LE(247)) : 0;
  const count = wideCount > 0 ? wideCount : legacyCount;
  const disagree = wideCount > 0 && legacyCount > 0 && wideCount !== legacyCount;
  const scaleX = bytes.readDoubleLE(131);
  const maxX = bytes.readDoubleLE(179);
  const minX = bytes.readDoubleLE(187);
  const maxY = bytes.readDoubleLE(195);
  const minY = bytes.readDoubleLE(203);
  const maxZ = bytes.readDoubleLE(211);
  const minZ = bytes.readDoubleLE(219);
  const facts: Record<string, string | number> = {
    version: `${major}.${minor}`,
    point_format: pointFormat,
    points: count,
    scale_x: scaleX,
    extent_x: Number((maxX - minX).toFixed(3)),
    extent_y: Number((maxY - minY).toFixed(3)),
    extent_z: Number((maxZ - minZ).toFixed(3)),
  };
  return {
    kind: "pointcloud",
    format: `LAS ${major}.${minor}`,
    text:
      `A LAS ${major}.${minor} point cloud: ${count.toLocaleString("en")} points in format ` +
      `${pointFormat}, spanning ${facts["extent_x"]} by ${facts["extent_y"]} units horizontally and ` +
      `${facts["extent_z"]} vertically.`,
    facts,
    limits:
      "No points were read. The extent and the count come from the header the writer recorded." +
      (disagree
        ? ` The two count fields disagree — ${wideCount.toLocaleString("en")} in the 1.4 field against ` +
          `${legacyCount.toLocaleString("en")} in the legacy one; the 1.4 field is the one reported.`
        : ""),
  };
}

const NITF_HEADER: ReadonlyArray<readonly [string, number]> = [
  ["FHDR", 9], ["CLEVEL", 2], ["STYPE", 4], ["OSTAID", 10], ["FDT", 14], ["FTITLE", 80],

  ["FSCLAS", 1], ["FSCLSY", 2], ["FSCODE", 11], ["FSCTLH", 2], ["FSREL", 20], ["FSDCTP", 2],
  ["FSDCDT", 8], ["FSDCXM", 4], ["FSDG", 1], ["FSDGDT", 8], ["FSCLTX", 43], ["FSCATP", 1],
  ["FSCAUT", 40], ["FSCRSN", 1], ["FSSRDT", 8], ["FSCTLN", 15],
  ["FSCOP", 5], ["FSCPYS", 5], ["ENCRYP", 1], ["FBKGC", 3], ["ONAME", 24], ["OPHONE", 18],
  ["FL", 12], ["HL", 6], ["NUMI", 3],
];

const NITF_IMAGE: ReadonlyArray<readonly [string, number]> = [
  ["IM", 2], ["IID1", 10], ["IDATIM", 14], ["TGTID", 17], ["IID2", 80],
  ["ISCLAS", 1], ["ISCLSY", 2], ["ISCODE", 11], ["ISCTLH", 2], ["ISREL", 20], ["ISDCTP", 2],
  ["ISDCDT", 8], ["ISDCXM", 4], ["ISDG", 1], ["ISDGDT", 8], ["ISCLTX", 43], ["ISCATP", 1],
  ["ISCAUT", 40], ["ISCRSN", 1], ["ISSRDT", 8], ["ISCTLN", 15],
  ["ENCRYP", 1], ["ISORCE", 42], ["NROWS", 8], ["NCOLS", 8], ["PVTYPE", 3], ["IREP", 8],
  ["ICAT", 8], ["ABPP", 2], ["PJUST", 1], ["ICORDS", 1],
];

function fields(
  bytes: Buffer,
  at: number,
  table: ReadonlyArray<readonly [string, number]>,
): { get: (name: string) => string; end: number } | null {
  const width = table.reduce((n, [, w]) => n + w, 0);
  if (bytes.length < at + width) return null;
  const out = new Map<string, string>();
  let offset = at;
  for (const [name, size] of table) {
    out.set(name, bytes.toString("latin1", offset, offset + size).trim());
    offset += size;
  }
  return { get: (name) => out.get(name) ?? "", end: offset };
}

const NITF_CATEGORY: Record<string, string> = {
  SAR: "synthetic aperture radar",
  SARIQ: "synthetic aperture radar, raw in-phase and quadrature",
  VIS: "visible imagery",
  IR: "infrared",
  MS: "multispectral",
  HS: "hyperspectral",
  MAP: "a map",
  DTEM: "a terrain elevation model",
  MRI: "magnetic resonance imagery",
  FL: "forward-looking infrared",
};

function nitfCorner(raw: string, system: string): { lat: number; lon: number } | null {
  if (system === "D" && /^[+-]\d{2}\.\d{3}[+-]\d{3}\.\d{3}$/.test(raw)) {
    return { lat: Number(raw.slice(0, 7)), lon: Number(raw.slice(7)) };
  }
  if (system !== "G") return null;
  const m = /^(\d{2})(\d{2})(\d{2})([NS])(\d{3})(\d{2})(\d{2})([EW])$/.exec(raw);
  if (!m) return null;
  const lat = (Number(m[1]) + Number(m[2]) / 60 + Number(m[3]) / 3600) * (m[4] === "S" ? -1 : 1);
  const lon = (Number(m[5]) + Number(m[6]) / 60 + Number(m[7]) / 3600) * (m[8] === "W" ? -1 : 1);
  return { lat, lon };
}

function nitfBands(bytes: Buffer, at: number): { count: number; meanings: string[] } | null {
  const digits = (from: number, width: number): number | null => {
    const raw = bytes.toString("latin1", from, from + width);
    return raw.length === width && /^\d+$/.test(raw) ? Number(raw) : null;
  };

  const comments = digits(at, 1);
  if (comments === null) return null;
  let off = at + 1 + comments * 80;

  const compression = bytes.toString("latin1", off, off + 2);
  if (!/^[A-Z][0-9A-Z]$/.test(compression)) return null;
  off += 2;

  if (compression !== "NC" && compression !== "NM") off += 4;

  let count = digits(off, 1);
  if (count === null) return null;
  off += 1;
  if (count === 0) {

    count = digits(off, 5);
    if (count === null || count === 0) return null;
    off += 5;
  }
  if (count > 999) return null;

  const meanings: string[] = [];
  for (let band = 0; band < count; band += 1) {

    const subcategory = bytes.toString("latin1", off + 2, off + 8).trim();
    const luts = digits(off + 12, 1);
    if (luts === null) return null;
    off += 13;
    if (luts > 0) {
      const entries = digits(off, 5);
      if (entries === null) return null;
      off += 5 + luts * entries;
    }
    if (off > bytes.length) return null;
    meanings.push(subcategory);
  }
  return { count, meanings };
}

export function readNitf(bytes: Buffer): ScientificSurface | null {
  const head = fields(bytes, 0, NITF_HEADER);
  if (!head) return null;
  const version = head.get("FHDR");
  if (!/^NITF0[12]\.\d\d$/.test(version)) return null;

  const fileLength = Number(head.get("FL"));
  const headerLength = Number(head.get("HL"));
  const images = Number(head.get("NUMI"));
  if (!Number.isInteger(headerLength) || headerLength <= 0) return null;
  if (!Number.isInteger(images) || images < 0 || images > 999) return null;

  const facts: Record<string, string | number> = {
    version,
    images,
    ...(Number.isInteger(fileLength) && fileLength > 0 ? { file_bytes: fileLength } : {}),
  };
  const title = head.get("FTITLE");
  if (title) facts["title"] = title;
  const classification = head.get("FSCLAS");
  if (classification) facts["classification"] = classification;
  const station = head.get("OSTAID");
  if (station) facts["originating_station"] = station;

  let described = "";
  const image = fields(bytes, headerLength, NITF_IMAGE);
  if (images > 0 && image && image.get("IM") === "IM") {
    const rows = Number(image.get("NROWS"));
    const columns = Number(image.get("NCOLS"));
    const category = image.get("ICAT");
    const bits = Number(image.get("ABPP"));
    const pixel = image.get("PVTYPE");
    if (Number.isInteger(rows) && Number.isInteger(columns) && rows > 0 && columns > 0) {
      facts["rows"] = rows;
      facts["columns"] = columns;
    }
    if (category) facts["category"] = category;
    if (Number.isInteger(bits) && bits > 0) facts["bits_per_pixel"] = bits;
    if (pixel) facts["pixel_type"] = pixel;
    const source = image.get("ISORCE");
    if (source) facts["sensor"] = source;
    const captured = image.get("IDATIM");
    if (/^\d{14}$/.test(captured)) facts["captured_at"] = captured;

    const system = image.get("ICORDS");
    if (system && system !== " ") {
      const raw = bytes.toString("latin1", image.end, image.end + 60);
      const corners = [0, 1, 2, 3]
        .map((i) => nitfCorner(raw.slice(i * 15, i * 15 + 15), system))
        .filter((c): c is { lat: number; lon: number } => c !== null);
      if (corners.length === 4) {
        const lats = corners.map((c) => c.lat);
        const lons = corners.map((c) => c.lon);
        facts["south"] = Number(Math.min(...lats).toFixed(5));
        facts["north"] = Number(Math.max(...lats).toFixed(5));
        facts["west"] = Number(Math.min(...lons).toFixed(5));
        facts["east"] = Number(Math.max(...lons).toFixed(5));
        described =
          ` It covers ${facts["south"]} to ${facts["north"]} north and ${facts["west"]} to ` +
          `${facts["east"]} east.`;
      } else if (corners.length > 0) {
        facts["corners_read"] = corners.length;
      }
    }

    const bands = nitfBands(bytes, system && system !== " " ? image.end + 60 : image.end);
    if (bands) {
      facts["bands"] = bands.count;
      const meant = bands.meanings.filter((m) => m !== "").join(", ");
      if (meant) facts["band_meanings"] = meant;
    }
  }

  const what = NITF_CATEGORY[String(facts["category"] ?? "")] ?? null;
  const size = facts["rows"] && facts["columns"] ? `${facts["rows"]} by ${facts["columns"]} pixels` : null;

  const meanings = String(facts["band_meanings"] ?? "").split(", ");
  const complex =
    String(facts["pixel_type"] ?? "") === "C" || (meanings.includes("I") && meanings.includes("Q"));
  return {
    kind: "raster",
    format: `NITF ${version.slice(4)}`,
    text:
      `A ${version} file holding ${images === 1 ? "one image segment" : `${images} image segments`}` +
      `${what ? ` of ${what}` : ""}${size ? `, ${size}` : ""}` +
      `${facts["bits_per_pixel"] ? ` at ${facts["bits_per_pixel"]} bits per pixel` : ""}` +
      `${typeof facts["bands"] === "number" && facts["bands"] > 1 ? ` in ${facts["bands"]} bands` : ""}` +
      `${complex ? ", complex-valued" : ""}.` +
      `${facts["sensor"] ? ` Sensor: ${facts["sensor"]}.` : ""}${described}` +
      `${title ? ` Titled "${title}".` : ""}`,
    facts,
    limits:
      "No pixels were read. Everything here is the file and image headers as the writer recorded them, " +
      "and only the first image segment was looked at. UTM corner coordinates are reported as unread " +
      "rather than converted." +

      (facts["bands"] === undefined
        ? " The band descriptions could not be reached, so how many bands this scene has is unknown — " +
          "which is not the same as its having one."
        : ""),
  };
}

const XTF_SONAR: Record<number, string> = {
  0: "no sonar", 1: "JAMSTEC chirp sub-bottom", 2: "PC31 8-channel analogue", 3: "chirp SIS-1000",
  4: "Spectrum 32-channel analogue", 5: "Klein 2000", 6: "PC31 analogue with RWS navigation",
  7: "EG&G DF1000", 8: "Reson SeaBat 900x", 9: "Klein 595", 10: "EG&G 260",
  11: "Sonatech Diver Detection System", 12: "Odom EchoScan II", 13: "ELAC multibeam",
  14: "Klein 5000", 15: "Reson SeaBat 8101", 16: "Imagenex 858", 17: "USN SILOS",
  18: "Sonatech super-high-resolution sidescan", 19: "Delph AU32", 20: "generic sonar",
  21: "Simrad SM2000", 22: "multimedia audio", 23: "EdgeTech ACI card for the 260",
  24: "EdgeTech Black Box", 25: "Fugro deeptow", 26: "C&C EdgeTech chirp conversion",
  27: "DTI SAS synthetic-aperture processor", 28: "Fugro Osiris AUV sidescan",
  29: "Fugro Osiris AUV multibeam", 30: "GeoAcoustics SLS", 31: "Simrad EM2000/EM3000",
  32: "Klein 3000", 33: "SHRSSS chirp", 34: "Benthos C3D SARA/CAATI", 35: "EdgeTech MP-X",
  36: "CMAX", 37: "Benthos SIS-1624", 38: "EdgeTech 4200", 39: "Benthos SIS-1500",
  40: "Benthos SIS-1502", 41: "Benthos SIS-3000", 42: "Benthos SIS-7000", 43: "DF1000 DCU",
  44: "sidescan, system unstated", 45: "multibeam, system unstated", 46: "Reson 7125",
  47: "CODA Echoscope", 48: "Kongsberg SAS",
};

const printable = (text: string): boolean => /^[\x20-\x7e]*$/.test(text);

export function readXtf(bytes: Buffer): ScientificSurface | null {

  if (bytes.length < 256 || bytes.readUInt8(0) !== 123) return null;

  const program = bytes.toString("latin1", 2, 10).replace(/\0+$/, "").trim();
  const sonarName = bytes.toString("latin1", 18, 34).replace(/\0+$/, "").trim();
  const sonarType = bytes.readUInt16LE(34);
  const note = bytes.toString("latin1", 36, 100).replace(/\0+$/, "").trim();
  const named = bytes.toString("latin1", 100, 164).replace(/\0+$/, "").trim();
  const navUnits = bytes.readUInt16LE(164);
  const sonarChannels = bytes.readUInt16LE(166);
  const bathymetryChannels = bytes.readUInt16LE(168);

  if (navUnits !== 0 && navUnits !== 3) return null;
  if (sonarChannels + bathymetryChannels < 1 || sonarChannels + bathymetryChannels > 64) return null;
  if (!printable(program) || !printable(sonarName)) return null;

  const facts: Record<string, string | number> = {
    sonar_type: sonarType,
    sonar_channels: sonarChannels,
    bathymetry_channels: bathymetryChannels,
    navigation_units: navUnits === 3 ? "degrees" : "metres",
    ...(program ? { recorded_by: program } : {}),
    ...(sonarName ? { sonar: sonarName } : {}),
    ...(named ? { recorded_as: named } : {}),
    ...(note ? { note } : {}),
  };

  const system = XTF_SONAR[sonarType] ?? sonarName ?? "";
  return {
    kind: "sonar",
    format: "XTF",
    text:
      `An XTF sonar line, recorded as ${system || `sonar type ${sonarType}`}: ` +
      `${sonarChannels === 1 ? "one sonar channel" : `${sonarChannels} sonar channels`}` +
      `${bathymetryChannels > 0 ? ` and ${bathymetryChannels} bathymetry` : ""}, ` +
      `navigating in ${facts["navigation_units"]}.` +
      `${program ? ` Recorded by ${program}.` : ""}${note ? ` Note: ${note}` : ""}`,
    facts,
    limits:
      "No pings were read -- this is the file header only, so the line's length, its track and the " +
      "imagery itself are all unread. The format is identified from a single marker byte corroborated " +
      "by the navigation units, the channel counts and the recording program's name. The sonar named " +
      "here is the one the recording program declared, which is the nearest entry in a fixed list and " +
      "can differ from the towfish actually deployed.",
  };
}

export function suWindow(bytes: Buffer): number | null {
  if (bytes.length < 244) return null;
  let far: number | null = null;
  for (const little of [true, false]) {
    const ns = little ? bytes.readUInt16LE(114) : bytes.readUInt16BE(114);
    const dt = little ? bytes.readUInt16LE(116) : bytes.readUInt16BE(116);
    const trid = little ? bytes.readUInt16LE(28) : bytes.readUInt16BE(28);
    if (ns === 0 || dt === 0 || trid > SU_TRACE_IDS) continue;
    const needed = 240 + ns * 4 + 118;
    if (far === null || needed > far) far = needed;
  }
  return far;
}

export const SU_WINDOW = 1024 * 1024;

export function readScientific(bytes: Buffer, at?: string): ScientificSurface | null {

  return (
    readTiff(bytes, at) ?? readNitf(bytes) ?? readXtf(bytes) ?? readGridded(bytes) ?? readLas(bytes) ??
    readWellLogSurface(bytes) ?? readSegy(bytes) ?? readSu(bytes)
  );
}

export function readWellLogSurface(bytes: Buffer): ScientificSurface | null {
  if (!isWellLog(bytes)) return null;
  try {
    const log = readWellLog(bytes);
    const recorded = log.curves.filter((c) => c.recorded > 0);
    return {
      kind: "welllog",
      format: `LAS ${log.version}`,
      text: describeWellLog(log),
      facts: {
        well: log.well["WELL"] ?? "",
        company: log.well["COMP"] ?? "",
        field: log.well["FLD"] ?? "",
        start: log.start ?? 0,
        stop: log.stop ?? 0,
        step: log.step ?? 0,
        depth_unit: log.depthUnit ?? "",
        depths: log.depths.length,
        curves: log.curves.length,
        curves_recorded: recorded.length,
        mnemonics: recorded.map((c) => c.mnemonic).join(" "),
      },
      limits: log.limits,
    };
  } catch (error) {
    const because = error instanceof Error ? error.message : "could not be read";
    return {
      kind: "welllog",
      format: "LAS",
      text: `A Log ASCII Standard well log that this workbench did not read: ${because}`,
      facts: { read: "no" },
      limits: because,
    };
  }
}

export const HEADER_BYTES = 8192;

export const WELL_LOG_WINDOW = 32 * 1024 * 1024;

export async function readWellLogFile(
  head: Buffer,
  readAt: (offset: number, length: number) => Promise<Buffer>,
  window = WELL_LOG_WINDOW,
): Promise<ScientificSurface | null> {
  const parts = [head];
  let read = head.length;

  let more = head.length >= HEADER_BYTES;
  while (more && read < window) {
    const want = Math.min(4 * 1024 * 1024, window - read);
    const next = await readAt(read, want);
    if (next.length > 0) parts.push(next);
    read += next.length;
    more = next.length === want;
  }
  const surface = readWellLogSurface(Buffer.concat(parts));
  if (surface === null || !more) return surface;
  const cut = `Only the first ${(window / (1024 * 1024)).toLocaleString("en")} MB of the file were read, so the depths after them are not in this reading.`;
  return { ...surface, limits: `${surface.limits} ${cut}` };
}

export const DIRECTORY_WINDOW = 256 * 1024;

export async function readScientificFile(
  path: string,
  readAt: (offset: number, length: number) => Promise<Buffer>,
): Promise<ScientificSurface | null> {
  const head = await readAt(0, HEADER_BYTES);
  if (head.length === 0) return null;

  if (isCbvs(head)) {
    const volume = await readCbvsInfo(path);
    const first = volume.components[0]!;
    return {
      kind: "seismic",
      format: `CBVS ${volume.version}`,
      text: volume.says,
      facts: {
        components: volume.components.length,
        component_names: volume.components.map((c) => c.name).join(", "),
        traces: volume.positions,
        samples: first.samples,
        z_start: first.zStart,
        z_step: first.zStep,
        inline_start: volume.geometry.inlineStart,
        inline_stop: volume.geometry.inlineStop,
        crossline_start: volume.geometry.crosslineStart,
        crossline_stop: volume.geometry.crosslineStop,
        samples_readable: volume.samplesReadable ? "yes" : "no",
      },

      citation: null,
      limits: volume.limits,
    };
  }

  if (isSqlite(head)) {
    try {
      const database = readDatabase(path);
      const described = describeDatabase(database);
      return {
        kind: "database",
        format: "SQLite 3",

        text: described.text,
        facts: {
          tables: database.tables.length,
          rows: database.tables.reduce((sum, t) => sum + t.rows, 0),
          citable_tables: database.tables.filter((t) => t.key.length > 0).length,
          table_names: database.tables.map((t) => t.name).join(", "),
        },

        citation: null,
        limits: described.limits,
      };
    } catch (error) {

      throw new ScientificFormatError(
        `${basename(path)} begins like a SQLite database and could not be read: ` +
        `${error instanceof Error ? error.message : "unknown"}`,
      );
    }
  }

  const marker = head.toString("latin1", 0, 2);
  const isTiff = (marker === "II" || marker === "MM") && head.length >= 8;
  if (!isTiff) {
    if (isWellLog(head)) return readWellLogFile(head, readAt);
    const found = readScientific(head, path);
    if (found) return found;

    const needed = suWindow(head);
    if (needed === null || needed <= head.length || needed > SU_WINDOW) return null;
    const wider = await readAt(0, needed);
    return wider.length >= needed ? readScientific(wider, path) : null;
  }

  const little = marker === "II";
  const version = little ? head.readUInt16LE(2) : head.readUInt16BE(2);
  if (version !== 42 && version !== 43) return readScientific(head, path);

  if (version === 43 && head.length < 16) return null;
  const directory =
    version === 43
      ? Number(little ? head.readBigUInt64LE(8) : head.readBigUInt64BE(8))
      : little
        ? head.readUInt32LE(4)
        : head.readUInt32BE(4);
  if (!Number.isSafeInteger(directory) || directory < 0) return readScientific(head, path);
  if (directory + 2 <= head.length) return readTiff(Sparse.of(head), path);

  const from = Math.max(0, directory - DIRECTORY_WINDOW / 4);
  const tail = await readAt(from, DIRECTORY_WINDOW);
  if (tail.length === 0) return readTiff(Sparse.of(head), path);
  return readTiff(new Sparse([{ from: 0, bytes: head }, { from, bytes: tail }]), path);
}
