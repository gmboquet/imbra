type Kind = "length" | "time" | "velocity" | "slowness" | "fraction";

const UNITS: Record<string, { kind: Kind; size: number }> = {
  "m": { kind: "length", size: 1 },
  "km": { kind: "length", size: 1000 },
  "ft": { kind: "length", size: 0.3048 },
  "ms": { kind: "time", size: 0.001 },
  "s": { kind: "time", size: 1 },
  "m/s": { kind: "velocity", size: 1 },
  "km/s": { kind: "velocity", size: 1000 },
  "ft/s": { kind: "velocity", size: 0.3048 },

  "m/ms": { kind: "velocity", size: 1000 },
  "ft/ms": { kind: "velocity", size: 304.8 },
  "m/us": { kind: "velocity", size: 1e6 },
  "ft/us": { kind: "velocity", size: 304800 },
  "us/ft": { kind: "slowness", size: 1e-6 / 0.3048 },
  "us/m": { kind: "slowness", size: 1e-6 },
  "%": { kind: "fraction", size: 0.01 },
};

const FIGURE = /(?<![\w.,])([~≈]\s?)?(\d{1,3}(?:[,    ]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s?(km\/s|m\/ms|ft\/ms|m\/[µμu]s|ft\/[µμu]s|m\/s|ft\/s|[µμu]s\/ft|[µμu]s\/m|km|ms|ft|m|s|%)(?![\w/])/g;

const CITED = /(?<![\w.,])(\d{1,3}(?:[,\u00a0\u202f\u2009 ]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?:\s?(km\/s|m\/ms|ft\/ms|m\/[µμu]s|ft\/[µμu]s|m\/s|ft\/s|[µμu]s\/ft|[µμu]s\/m|km|ms|ft|m|s|%)(?![\w/]))?/g;

const HELD = /(?<![\w.])(\d{1,3}(?:[,    ]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)(?:\s?(km\/s|m\/ms|ft\/ms|m\/[µμu]s|ft\/[µμu]s|m\/s|ft\/s|[µμu]s\/ft|[µμu]s\/m|km|ms|ft|m|s|%)(?![\w/]))?/gi;

const GROUPING = /[,\u00a0\u202f\u2009 ]/g;

const unitOf = (written: string): string => written.toLowerCase().replace(/[µμ]/g, "u");

function roundsFrom(written: string, approximate: boolean): [number, number] {
  const digits = written.replace(GROUPING, "");
  const value = Number(digits);
  let half: number;
  if (digits.includes(".")) half = 10 ** -digits.split(".")[1]!.length / 2;
  else {
    const trailing = digits.length - digits.replace(/0+$/, "").length;
    half = trailing === 0 || digits.replace(/0+$/, "") === "" ? 0.5 : Math.max(0.5, Math.min(10 ** trailing / 2, Math.abs(value) * 0.01));
  }
  if (approximate) {

    const trailing = digits.includes(".") ? 0 : digits.length - digits.replace(/0+$/, "").length;
    half = Math.max(half, Math.min(10 ** trailing / 2, Math.abs(value) * 0.1), Math.abs(value) * 0.03);
  }
  return [value - half, value + half];
}

export interface Held { bare: number[]; byKind: Map<Kind, number[]> }

export function numbersHeld(sources: readonly string[]): Held {
  const bare = new Set<number>();
  const byKind = new Map<Kind, Set<number>>();
  for (const text of sources) for (const match of text.matchAll(HELD)) {
    const value = Number(match[1]!.replace(GROUPING, ""));
    if (!Number.isFinite(value)) continue;
    const unit = match[2] ? UNITS[unitOf(match[2])] : undefined;
    if (!unit) { bare.add(value); continue; }
    const kind = byKind.get(unit.kind) ?? new Set<number>();
    kind.add(value * unit.size);
    byKind.set(unit.kind, kind);
  }
  const sorted = (values: Set<number>): number[] => [...values].sort((a, b) => a - b);
  return { bare: sorted(bare), byKind: new Map([...byKind].map(([kind, values]) => [kind, sorted(values)])) };
}

function anyWithin(sorted: readonly number[], from: number, to: number): boolean {
  let low = 0, high = sorted.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (sorted[middle]! < from) low = middle + 1;
    else high = middle;
  }
  return low < sorted.length && sorted[low]! <= to;
}

export function unfoundFigures(reply: string, sources: readonly string[]): string[] {
  const prose = reply.replace(/```[\s\S]*?(```|$)/g, " ");
  const held = numbersHeld(sources);
  const slack = (value: number): number => Math.abs(value) * 1e-9;
  const holds = (unitName: string | null, low: number, high: number): boolean => {
    const unit = unitName === null ? undefined : UNITS[unitName];
    if (!unit) return anyWithin(held.bare, low - slack(low), high + slack(high));
    const inBase = held.byKind.get(unit.kind) ?? [];
    return anyWithin(inBase, low * unit.size - slack(low * unit.size), high * unit.size + slack(high * unit.size)) ||
      anyWithin(held.bare, low - slack(low), high + slack(high)) ||

      (unit.kind === "fraction" && anyWithin(held.bare, low * unit.size - slack(low), high * unit.size + slack(high))) ||

      (unitName === "ms" && anyWithin(held.bare, low / 1000 - slack(low / 1000), high / 1000 + slack(high / 1000))) ||
      (unitName === "s" && anyWithin(held.bare, low * 1000 - slack(low * 1000), high * 1000 + slack(high * 1000)));
  };

  const cited: Array<{ value: number; unit: string | null }> = [];
  for (const match of prose.matchAll(CITED)) {
    const written = match[1]!;
    const unitName = match[2] ? unitOf(match[2]) : null;
    const known = unitName !== null && UNITS[unitName] !== undefined ? unitName : null;
    const [low, high] = roundsFrom(written, false);
    if (holds(known, low, high)) cited.push({ value: Number(written.replace(GROUPING, "")), unit: known });
    if (cited.length >= 60) break;
  }
  const derived = (unit: string, low: number, high: number): boolean => {
    const percent = UNITS[unit]?.kind === "fraction";
    for (const a of cited) for (const b of cited) {
      if (a === b || a.unit !== b.unit || (!percent && a.unit !== unit)) continue;
      const candidates = percent
        ? [a.value !== 0 ? (Math.abs(a.value - b.value) / Math.abs(a.value)) * 100 : NaN, b.value !== 0 ? (a.value / b.value) * 100 : NaN]
        : [Math.abs(a.value - b.value)];
      if (candidates.some((value) => value >= low - slack(low) && value <= high + slack(high))) return true;
    }
    return false;
  };
  const unfound: string[] = [];
  for (const match of prose.matchAll(FIGURE)) {
    const unitName = unitOf(match[3]!);
    if (!UNITS[unitName]) continue;
    const [low, high] = roundsFrom(match[2]!, match[1] !== undefined);
    const written = match[0].trim();
    if (!holds(unitName, low, high) && !derived(unitName, low, high) && !unfound.includes(written)) unfound.push(written);
  }
  return unfound;
}

export function figuresCorrection(figures: readonly string[]): string {
  return (
    `These figures in your reply are in nothing you were given and nothing a tool printed in this run: ${figures.join(", ")}. ` +
    "Each is your own arithmetic, a slip, or an estimate. Give your reply again, as it was, with each of these figures " +
    "corrected where it does not hold, followed in brackets by the arithmetic that gives it from a figure you were given " +
    "or computed (a unit conversion counts), or marked as an estimate. Change nothing else, and add no list, table or " +
    "audit of the figures: the person reads the reply, not the check."
  );
}
