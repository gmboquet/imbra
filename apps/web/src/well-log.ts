import { spanOf } from "./extent.js";
import { t } from "./i18n.js";

/**
 * Keep readings in the curve's recorded depth datum. Gaps interrupt the plot,
 * and extracted method fields require review before any computation.
 */

/* ------------------------------------------------------------------------------- the depth datum */

/**
 * What a depth is measured from.
 *
 * `unstated` is its own value and not a default. A datum nobody recorded and a datum that happens to
 * be the kelly bushing are different facts, and only one of them lets two curves be compared.
 */
export type DatumKind = "kelly-bushing" | "ground" | "sea-level" | "core-shifted" | "unstated";

export interface DepthDatum {
  kind: DatumKind;
  /** Metres above sea level of the reference point, when it was recorded. */
  elevationM: number | null;
  /** How core depth was brought onto log depth, when that was recorded. */
  note: string | null;
}

export const UNSTATED_DATUM: DepthDatum = { kind: "unstated", elevationM: null, note: null };

/**
 * Whether two curves can be drawn on one depth axis.
 *
 * Same datum with the same elevation is comparable. Anything else is reported rather than reconciled:
 * this model does not shift one curve onto the other's datum, because the shift is a decision with a
 * method behind it and inventing one would put a curve somewhere nobody measured.
 */
export function datumsAgree(a: DepthDatum, b: DepthDatum): { agree: boolean; why: string } {
  if (a.kind === "unstated" || b.kind === "unstated") {
    return { agree: false, why: "one of these does not state what its depths are measured from" };
  }
  if (a.kind !== b.kind) return { agree: false, why: `${a.kind} against ${b.kind}` };
  if (a.elevationM === null || b.elevationM === null) {
    return { agree: false, why: `both are ${a.kind} and one does not state its elevation` };
  }
  const apart = Math.abs(a.elevationM - b.elevationM);
  // A tenth of a metre: below the precision anything here is recorded to, and above nothing.
  return apart <= 0.1
    ? { agree: true, why: `both ${a.kind} at ${a.elevationM} m` }
    : { agree: false, why: `${a.kind} elevations differ by ${apart.toFixed(2)} m` };
}

/** Presentation distinguishes missing depth references from known disagreement. Eligibility is unchanged. */
export function datumComparisonLabel(a: DepthDatum, b: DepthDatum): "Same datum" | "Different datums" | "Datum not recorded" | "Alignment not verified" {
  if (a.kind === "unstated" || b.kind === "unstated") return "Datum not recorded";
  if (a.kind === b.kind && (a.elevationM === null || b.elevationM === null)) return "Alignment not verified";
  return datumsAgree(a, b).agree ? "Same datum" : "Different datums";
}

/* ------------------------------------------------------------------------------- three states */

/** An unsuccessful lookup and a report that rules out a measurement are distinct states. */
export type Availability = "held" | "absent" | "not-found";

export interface Held<T> {
  state: Availability;
  value: T | null;
  /** Where the answer came from, or where it was looked for. Never blank. */
  source: string;
}

export const held = <T>(value: T, source: string): Held<T> => ({ state: "held", value, source });
export const absent = <T>(source: string): Held<T> => ({ state: "absent", value: null, source });
export const notFound = <T>(source: string): Held<T> => ({ state: "not-found", value: null, source });

/** The words each state gets, in the archive's own terms rather than a bare dash. */
export const AVAILABILITY_LABEL: Record<Availability, string> = {
  held: "in the archive",
  absent: "the report says it was not done",
  "not-found": "not found in what was searched",
};

/* ------------------------------------------------------------------------------------ a curve */

/** A method or condition extracted from prose requires confirmation at the cited passage. */
export interface CandidateField {
  name: string;
  value: string;
  /** Where in the document it was read from, so a person can check it in one step. */
  locator: string;
  /** Always true. Read by the view, and by anything tempted to use the value. */
  needsHuman: true;
}

export type CurveSource = "log" | "core" | "report";

export interface LogCurve {
  curveID: string;
  /** The archive's own mnemonic, kept because that is what a geologist will search for. */
  mnemonic: string;
  label: string;
  unit: string;
  /** Measured depth, in the curve's own datum, ascending. */
  depths: number[];
  /** `null` is no reading at that depth. It is not zero and it is not interpolated over. */
  values: Array<number | null>;
  datum: DepthDatum;
  source: CurveSource;
  fromCallID: string | null;
  /** Extracted method and conditions. Candidates, every one. */
  candidates: CandidateField[];
}

export interface Well {
  wellID: string;
  name: string;
  /** What the archive holds for this well, by the three states. */
  inventory: Record<string, Held<string>>;
  curves: LogCurve[];
  tops?:Array<{name:string;md:number}>;
  topsNote?:string;
  fromCallID?:string|null;
}

/* ---------------------------------------------------------------------------------- the reading */

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function readDatum(raw: unknown): DepthDatum {
  if (!isObject(raw)) return UNSTATED_DATUM;
  const kind = str(raw["kind"]);
  const known: DatumKind[] = ["kelly-bushing", "ground", "sea-level", "core-shifted"];
  return {
    // A datum this model does not recognise is unstated rather than passed through: an unknown
    // reference point cannot be compared with anything, which is what unstated means.
    kind: known.find((item) => item === kind) ?? "unstated",
    elevationM: num(raw["elevationM"]),
    note: str(raw["note"]),
  };
}

export function readWells(raw: unknown): Well[] {
  if (!isObject(raw)) return [];
  const list = Array.isArray(raw["wells"]) ? raw["wells"] : [];
  return list.flatMap((entry): Well[] => {
    if (!isObject(entry)) return [];
    const name = str(entry["name"]);
    if (name === null) return [];
    const inventory: Record<string, Held<string>> = {};
    if (isObject(entry["inventory"])) {
      for (const [key, value] of Object.entries(entry["inventory"])) {
        if (!isObject(value)) continue;
        const state = str(value["state"]);
        const source = str(value["source"]) ?? "source not recorded";
        inventory[key] =
          state === "held"
            ? held(str(value["value"]) ?? "held", source)
            : state === "absent"
              ? absent(source)
              : // Anything else is "not found", which is the state that must never be inferred away.
                notFound(source);
      }
    }
    return [
      {
        wellID: str(entry["wellID"]) ?? name,
        name,
        inventory,
        curves: readCurves(entry["curves"]),
        tops: (Array.isArray(entry["tops"])?entry["tops"]:[]).flatMap(t=>isObject(t)&&str(t["name"])!==null&&num(t["md"])!==null?[{name:String(t["name"]),md:Number(t["md"])}]:[]),
        // From the catalogue: this default was hard-coded in Chinese, shown to every reader of a well
        // whose record carried no note of its own, English included.
        topsNote:str(entry["topsNote"])??t("wells.topsNote"),
        fromCallID:str(entry["fromCallID"]),
      },
    ];
  });
}

function readCurves(raw: unknown): LogCurve[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry): LogCurve[] => {
    if (!isObject(entry)) return [];
    const mnemonic = str(entry["mnemonic"]);
    const depths = Array.isArray(entry["depths"]) ? entry["depths"].map(num) : [];
    if (mnemonic === null || depths.length === 0) return [];
    const values = Array.isArray(entry["values"]) ? entry["values"].map(num) : [];
    const source = str(entry["source"]);
    return [
      {
        curveID: str(entry["curveID"]) ?? mnemonic,
        mnemonic,
        label: str(entry["label"]) ?? mnemonic,
        unit: str(entry["unit"]) ?? "",
        // A depth that is not a number is not a depth, and the reading goes with it. Filtered
        // together, or the two arrays come apart and every later value slides onto the wrong depth —
        // which is a curve about a different part of the well.
        ...pairsOf(depths, values),
        datum: readDatum(entry["datum"]),
        source: source === "core" || source === "report" ? source : "log",
        fromCallID: str(entry["fromCallID"]),
        candidates: readCandidates(entry["candidates"]),
      },
    ];
  });
}

/**
 * Depths and readings, kept in step.
 *
 * Filtering one and not the other is how a curve comes to describe a different part of the well: the
 * arrays are positional, so dropping a depth without dropping its reading moves every value below it
 * up one sample.
 */
function pairsOf(
  depths: ReadonlyArray<number | null>,
  values: ReadonlyArray<number | null>,
): { depths: number[]; values: Array<number | null> } {
  const keptDepths: number[] = [];
  const keptValues: Array<number | null> = [];
  for (const [index, depth] of depths.entries()) {
    if (depth === null) continue;
    keptDepths.push(depth);
    keptValues.push(values[index] ?? null);
  }
  return { depths: keptDepths, values: keptValues };
}

function readCandidates(raw: unknown): CandidateField[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry): CandidateField[] => {
    if (!isObject(entry)) return [];
    const name = str(entry["name"]);
    const value = str(entry["value"]);
    if (name === null || value === null) return [];
    return [
      {
        name,
        value,
        // Never blank: a candidate a person cannot find in one step is a candidate nobody checks.
        locator: str(entry["locator"]) ?? "locator not recorded",
        needsHuman: true,
      },
    ];
  });
}

/* --------------------------------------------------------------------------------- the geometry */

export interface DepthRange {
  top: number;
  bottom: number;
}

/**
 * The depth interval a set of curves covers, from what they actually carry.
 *
 * Only over depths with a reading. A curve whose values are null from 2 000 m to 2 400 m does not
 * cover that interval, and stretching the axis to include it draws four hundred metres of blank as
 * though something had been logged there.
 */
export function depthRange(curves: readonly LogCurve[]): DepthRange | null {
  let top = Infinity;
  let bottom = -Infinity;
  for (const curve of curves) {
    for (const [index, depth] of curve.depths.entries()) {
      if (curve.values[index] === null || curve.values[index] === undefined) continue;
      top = Math.min(top, depth);
      bottom = Math.max(bottom, depth);
    }
  }
  return Number.isFinite(top) && Number.isFinite(bottom) ? { top, bottom } : null;
}

/** Split the plot at every missing reading so gaps remain visible. */
export function segmentsOf(curve: LogCurve): Array<Array<{ depth: number; value: number }>> {
  const out: Array<Array<{ depth: number; value: number }>> = [];
  let run: Array<{ depth: number; value: number }> = [];
  for (const [index, depth] of curve.depths.entries()) {
    const value = curve.values[index];
    if (value === null || value === undefined) {
      if (run.length > 0) out.push(run);
      run = [];
      continue;
    }
    run.push({ depth, value });
  }
  if (run.length > 0) out.push(run);
  return out;
}

/** Sample spacing can vary, so report a count and range instead of a coverage percentage. */
export interface Readings {
  /** Readings with a value, inside the interval. */
  count: number;
  /** The shallowest and deepest of them, or null when there are none. */
  first: number | null;
  last: number | null;
}

export function readingsOver(curve: LogCurve, range: DepthRange): Readings {
  const depths = curve.depths.filter(
    (depth, index) =>
      depth >= range.top &&
      depth <= range.bottom &&
      curve.values[index] !== null &&
      curve.values[index] !== undefined,
  );
  const span = spanOf(depths);
  return { count: depths.length, first: span?.low ?? null, last: span?.high ?? null };
}

/* ------------------------------------------------------------------------------ the comparison */

export interface Comparison {
  /** The two curves being read against each other, in the order they were asked for. */
  a: LogCurve;
  b: LogCurve;
  agree: boolean;
  why: string;
  /** Depths where both have a reading, so a reader can see what is actually comparable. */
  shared: number;
}

/** Pairing readings by depth does not establish that their reference elevations agree. */
export function compareCurves(a: LogCurve, b: LogCurve, toleranceM = 0.5): Comparison {
  const verdict = datumsAgree(a.datum, b.datum);
  const readable = (curve: LogCurve): number[] =>
    curve.depths.filter((_, index) => curve.values[index] !== null && curve.values[index] !== undefined);
  const aDepths = readable(a);
  const bDepths = readable(b);
  /*
   * Counted from the sparser curve, and searched rather than scanned.
   *
   * It counted `a`'s readings that had any `b` reading nearby, whichever curve `a` was. A dense log
   * against a six-reading core gave "49 depths in common" — forty-nine of the log's samples fall near
   * six core points, but there are six depths in common, and "in common" cannot exceed what the
   * smaller set holds. Counting from the sparser side makes that true by construction.
   *
   * And every reading of one curve was compared with every reading of the other: two 120,000-reading
   * logs is 14 billion comparisons, which froze the well panel for 5.9 seconds at mount and again on
   * every resize. The denser side is sorted once and binary-searched, and in a sorted list the nearest
   * depth is one of the two either side of the insertion point.
   */
  const [fewer, more] = aDepths.length <= bDepths.length ? [aDepths, bDepths] : [bDepths, aDepths];
  const sorted = [...more].sort((x, y) => x - y);
  let shared = 0;
  for (const depth of fewer) {
    let low = 0;
    let high = sorted.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (sorted[middle]! < depth) low = middle + 1;
      else high = middle;
    }
    const near = [sorted[low - 1], sorted[low]].some(
      (other) => other !== undefined && Math.abs(other - depth) <= toleranceM);
    if (near) shared += 1;
  }
  return { a, b, agree: verdict.agree, why: verdict.why, shared };
}

/** A curve needs a recorded datum and confirmed method before it can enter a calculation. */
export function computableOn(curve: LogCurve): { ok: boolean; why: string } {
  if (curve.candidates.length > 0) {
    return {
      ok: false,
      why:
        `${curve.candidates.map((item) => item.name).join(", ")} were read out of prose and are ` +
        "candidates for a person to confirm, so this curve is not an input to anything.",
    };
  }
  if (curve.datum.kind === "unstated") {
    return { ok: false, why: "its depths do not say what they are measured from." };
  }
  return { ok: true, why: "" };
}
