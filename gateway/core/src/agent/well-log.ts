import { parseUnit } from "./units.js";
import { referenceIn, type ReferenceReading } from "./depth-reference.js";
import type { Citation } from "./locator.js";

export class WellLogError extends Error {}

export interface LogCurve {

  mnemonic: string;
  unit: string | null;
  description: string | null;

  values: Array<number | null>;

  recorded: number;
}

export interface WellLog {
  version: string;

  wrapped: boolean;
  well: Record<string, string>;
  start: number | null;
  stop: number | null;
  step: number | null;
  depthUnit: string | null;

  nullValue: number | null;
  depths: number[];
  curves: LogCurve[];

  limits: string;
}

export function isWellLog(bytes: Buffer | Uint8Array): boolean {

  const head = Buffer.from(bytes.subarray(0, 512)).toString("latin1");
  if (head.startsWith("LASF")) return false;
  return /^﻿?\s*~\s*V/i.test(head);
}

function headerLine(line: string): { mnemonic: string; unit: string; value: string; description: string } | null {
  const trimmed = line.trim();
  if (trimmed === "" || trimmed.startsWith("#") || trimmed.startsWith("~")) return null;
  const dot = trimmed.indexOf(".");
  if (dot < 0) return null;
  const mnemonic = trimmed.slice(0, dot).trim();
  const rest = trimmed.slice(dot + 1);

  const colon = rest.lastIndexOf(":");
  const head = colon < 0 ? rest : rest.slice(0, colon);
  const description = colon < 0 ? "" : rest.slice(colon + 1).trim();
  const space = head.search(/\s/);
  const unit = space < 0 ? head.trim() : head.slice(0, space).trim();
  const value = space < 0 ? "" : head.slice(space).trim();
  return { mnemonic, unit, value, description };
}

const number = (text: string): number | null => {
  const value = Number.parseFloat(text);
  return Number.isFinite(value) ? value : null;
};

export function readWellLog(bytes: Buffer | Uint8Array, options: { maxDepths?: number } = {}): WellLog {
  const text = Buffer.from(bytes).toString("latin1");
  if (!isWellLog(bytes)) throw new WellLogError("not a Log ASCII Standard file");

  const lines = text.split(/\r?\n/);
  const sections = new Map<string, string[]>();
  let current = "";
  let dataFrom = -1;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^\s*~/.test(line)) {
      current = (line.trim().replace(/^~\s*/, "")[0] ?? "").toUpperCase();
      sections.set(current, []);
      if (current === "A") { dataFrom = i + 1; break; }
      continue;
    }
    if (current !== "") sections.get(current)!.push(line);
  }

  const versionRows = (sections.get("V") ?? []).map(headerLine).filter((r): r is NonNullable<typeof r> => r !== null);
  const version = versionRows.find((r) => r.mnemonic.toUpperCase() === "VERS")?.value ?? "unknown";
  if (/^3/.test(version)) {
    throw new WellLogError(
      `LAS ${version} uses typed sections and a declared delimiter; reading it under 2.0 rules would ` +
      "produce columns that are wrong rather than missing. It is recognised and left unread.",
    );
  }
  const wrapped = (versionRows.find((r) => r.mnemonic.toUpperCase() === "WRAP")?.value ?? "NO").toUpperCase().startsWith("Y");

  const well: Record<string, string> = {};
  for (const row of sections.get("W") ?? []) {
    const parsed = headerLine(row);
    if (parsed !== null && parsed.value !== "") well[parsed.mnemonic.toUpperCase()] = parsed.value;
  }
  const start = well["STRT"] === undefined ? null : number(well["STRT"]);
  const stop = well["STOP"] === undefined ? null : number(well["STOP"]);
  const step = well["STEP"] === undefined ? null : number(well["STEP"]);
  const nullValue = well["NULL"] === undefined ? null : number(well["NULL"]);
  const depthUnit = (sections.get("W") ?? []).map(headerLine)
    .find((r) => r !== null && r.mnemonic.toUpperCase() === "STRT")?.unit ?? null;

  const declared = (sections.get("C") ?? []).map(headerLine).filter((r): r is NonNullable<typeof r> => r !== null);
  if (declared.length === 0) throw new WellLogError("no curve section: nothing says what the columns are");

  if (dataFrom < 0) throw new WellLogError("no ~A section: the file declares curves and carries no data");

  const maxDepths = options.maxDepths ?? 200_000;
  const columns: Array<Array<number | null>> = declared.map(() => []);
  const depths: number[] = [];
  let truncated = false;

  const push = (depth: number, values: (number | null)[]): void => {
    depths.push(depth);
    for (let c = 0; c < declared.length; c += 1) columns[c]!.push(values[c] ?? null);
  };
  const read = (raw: string | undefined): number | null => {
    const value = raw === undefined ? Number.NaN : Number.parseFloat(raw);

    const absent = !Number.isFinite(value) || (nullValue !== null && Math.abs(value - nullValue) < 1e-6);
    return absent ? null : value;
  };

  if (wrapped) {

    const perDepth = declared.length - 1;
    let depth: number | null = null;
    let values: (number | null)[] = [];
    for (let i = dataFrom; i < lines.length; i += 1) {
      const row = lines[i]!.trim();
      if (row === "" || row.startsWith("#") || row.startsWith("~")) continue;
      if (depths.length >= maxDepths) { truncated = true; break; }
      const cells = row.split(/\s+/);
      if (depth === null) {
        const at = Number.parseFloat(cells[0] ?? "");
        if (!Number.isFinite(at)) continue;
        depth = at;
        values = [read(cells[0])];

        for (let c = 1; c < cells.length && values.length <= perDepth; c += 1) values.push(read(cells[c]));
      } else {
        for (const cell of cells) {
          if (values.length > perDepth) break;
          values.push(read(cell));
        }
      }
      if (values.length > perDepth) {
        push(depth, values);
        depth = null;
        values = [];
      }
    }

    if (depth !== null && values.length > 1) push(depth, values);
  } else {
    for (let i = dataFrom; i < lines.length; i += 1) {
      const row = lines[i]!.trim();
      if (row === "" || row.startsWith("#") || row.startsWith("~")) continue;
      if (depths.length >= maxDepths) { truncated = true; break; }
      const cells = row.split(/\s+/);
      const depth = Number.parseFloat(cells[0] ?? "");
      if (!Number.isFinite(depth)) continue;
      push(depth, declared.map((_, c) => read(cells[c])));
    }
  }

  const curves: LogCurve[] = declared.map((row, c) => ({
    mnemonic: row.mnemonic,
    unit: row.unit === "" ? null : row.unit,
    description: row.description === "" ? null : row.description,
    values: columns[c]!,
    recorded: columns[c]!.reduce((n: number, v) => n + (v === null ? 0 : 1), 0),
  }));

  const blank = curves.filter((c) => c.recorded === 0).length;
  return {
    version, wrapped, well, start, stop, step, depthUnit, nullValue, depths, curves,
    limits: [
      `Read as LAS ${version}.`,
      nullValue === null
        ? "No null value is declared, so nothing could be told apart from a real measurement."
        : `${nullValue} is the file's null and is read as "not recorded here", never as a value.`,
      blank > 0 ? `${blank} of ${curves.length} curves are declared and recorded nothing at any depth.` : null,
      truncated ? `Stopped after ${maxDepths.toLocaleString("en")} depths; the file holds more.` : null,
      "Nothing here interprets the curves: no lithology, no picks, no corrections.",
    ].filter((part): part is string => part !== null).join(" "),
  };
}

function rangeOf(values: ReadonlyArray<number | null>): [number, number] | null {
  let low = Infinity;
  let high = -Infinity;
  for (const value of values) {
    if (value === null) continue;
    if (value < low) low = value;
    if (value > high) high = value;
  }
  return low <= high ? [low, high] : null;
}

function figure(value: number): string {
  return Number(value.toPrecision(4)).toLocaleString("en", { maximumFractionDigits: 6 });
}

export function describeWellLog(log: WellLog): string {
  const name = log.well["WELL"] ?? "an unnamed well";
  const unit = log.depthUnit ?? "units";
  const interval = log.start === null || log.stop === null
    ? `${log.depths.length.toLocaleString("en")} depth steps`
    : `${log.start} to ${log.stop} ${unit}`;

  const index = log.curves[0]?.mnemonic.toUpperCase();
  const measures = log.curves.filter((c) => c.mnemonic.toUpperCase() !== index);
  const recorded = measures
    .filter((c) => c.recorded > 0)
    .sort((a, b) => b.recorded - a.recorded);
  const named = recorded.slice(0, 8)
    .map((c) => {

      const unit = parseUnit(c.unit);
      const measured = unit?.quantity;

      const span = rangeOf(c.values);
      const values = span ? ` ${figure(span[0])} to ${figure(span[1])}` : "";
      const speed = unit?.quantity === "slowness" && span && span[0] > 0
        ? ` (${Math.round(1 / (span[1] * unit.toBase)).toLocaleString("en")} to ${Math.round(1 / (span[0] * unit.toBase)).toLocaleString("en")} m/s as a velocity)`
        : "";
      return `${c.mnemonic}${c.unit === null ? "" : ` (${c.unit}${measured === undefined ? "" : `, ${measured}`})`}${values}${speed}` +
        ` over ${Math.round((c.recorded / Math.max(1, log.depths.length)) * 100)}% of it`;
    })
    .join(", ");

  return (
    `A wireline log from ${name}, ${interval}, ${log.depths.length.toLocaleString("en")} depth steps. ` +
    `${recorded.length} of the ${measures.length} curves declared besides depth recorded anything: ${named}` +
    `${recorded.length > 8 ? `, and ${recorded.length - 8} more` : ""}.`
  );
}

export interface CurveTrack {
  mnemonic: string;
  unit: string | null;

  quantity: string | null;

  citation: Citation | null;
  description: string | null;
  recorded: number;

  min: number | null;
  max: number | null;

  band: Array<[number, number, number] | null>;
}

export interface LogTracks {
  well: Record<string, string>;
  depthUnit: string | null;
  start: number | null;
  stop: number | null;

  reference: ReferenceReading;

  decimation: number;
  depths: number;
  curves: CurveTrack[];
  limits: string;
}

export function logTracks(log: WellLog, buckets = 600, source: string | null = null): LogTracks {
  const total = log.depths.length;
  const size = Math.max(1, Math.ceil(total / Math.max(1, buckets)));
  const curves: CurveTrack[] = [];
  for (const curve of log.curves) {
    if (curve.recorded === 0) continue;
    const band: Array<[number, number, number] | null> = [];
    let min: number | null = null;
    let max: number | null = null;
    for (let start = 0; start < total; start += size) {
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = start; i < Math.min(start + size, total); i += 1) {
        const v = curve.values[i];
        if (v === null || v === undefined) continue;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      if (lo === Infinity) { band.push(null); continue; }
      const depth = log.depths[Math.min(start + Math.floor(size / 2), total - 1)] ?? log.depths[start] ?? 0;
      band.push([depth, lo, hi]);
      min = min === null || lo < min ? lo : min;
      max = max === null || hi > max ? hi : max;
    }

    let firstAt: number | null = null;
    let lastAt: number | null = null;
    for (let i = 0; i < total; i += 1) {
      if (curve.values[i] === null || curve.values[i] === undefined) continue;
      if (firstAt === null) firstAt = log.depths[i] ?? null;
      lastAt = log.depths[i] ?? lastAt;
    }

    curves.push({
      mnemonic: curve.mnemonic,
      unit: curve.unit,

      quantity: parseUnit(curve.unit)?.quantity ?? null,

      citation: firstAt === null || lastAt === null || log.depthUnit === null || source === null
        ? null
        : {
            source,
            locator: { kind: "curve_interval", mnemonic: curve.mnemonic, from: firstAt, to: lastAt, unit: log.depthUnit },

            through: [],
          },
      description: curve.description,
      recorded: curve.recorded,
      min,
      max,
      band,
    });
  }
  const dropped = log.curves.length - curves.length;
  const unrecognised = curves.filter((c) => c.unit !== null && c.quantity === null).map((c) => c.mnemonic);
  return {
    well: log.well,
    depthUnit: log.depthUnit,
    start: log.start,
    stop: log.stop,

    reference: referenceIn(log.well, log.depthUnit),
    decimation: size,
    depths: total,
    curves,
    limits:
      `${log.limits}` +
      `${size > 1 ? ` Drawn ${size} samples to a step, as the lowest and highest reading in each, so a thin bed is not smoothed away.` : ""}` +
      `${dropped > 0 ? ` ${dropped} declared curves recorded nothing and are not drawn.` : ""}` +

      `${unrecognised.length > 0
        ? ` ${unrecognised.join(", ")} ${unrecognised.length === 1 ? "carries a unit" : "carry units"} nothing here recognises, so ${unrecognised.length === 1 ? "it cannot be compared" : "they cannot be compared"} with the others.`
        : ""}`,
  };
}
