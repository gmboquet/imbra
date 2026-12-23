export class UnitError extends Error {}

export interface Dimension {
  L: number; M: number; T: number; I: number; K: number; N: number; J: number;
}

const ZERO: Dimension = { L: 0, M: 0, T: 0, I: 0, K: 0, N: 0, J: 0 };
const dim = (over: Partial<Dimension>): Dimension => ({ ...ZERO, ...over });

export const DIMENSIONLESS = ZERO;

export interface Unit {

  symbol: string;

  quantity: string;
  dimension: Dimension;

  toBase: number;

  offset?: number;
}

const UNITS: Unit[] = [

  { symbol: "m", quantity: "length", dimension: dim({ L: 1 }), toBase: 1 },
  { symbol: "km", quantity: "length", dimension: dim({ L: 1 }), toBase: 1000 },
  { symbol: "cm", quantity: "length", dimension: dim({ L: 1 }), toBase: 0.01 },
  { symbol: "mm", quantity: "length", dimension: dim({ L: 1 }), toBase: 0.001 },
  { symbol: "um", quantity: "length", dimension: dim({ L: 1 }), toBase: 1e-6 },
  { symbol: "ft", quantity: "length", dimension: dim({ L: 1 }), toBase: 0.3048 },
  { symbol: "in", quantity: "length", dimension: dim({ L: 1 }), toBase: 0.0254 },
  { symbol: "mi", quantity: "length", dimension: dim({ L: 1 }), toBase: 1609.344 },

  { symbol: "s", quantity: "time", dimension: dim({ T: 1 }), toBase: 1 },
  { symbol: "ms", quantity: "time", dimension: dim({ T: 1 }), toBase: 0.001 },
  { symbol: "us", quantity: "time", dimension: dim({ T: 1 }), toBase: 1e-6 },
  { symbol: "min", quantity: "time", dimension: dim({ T: 1 }), toBase: 60 },
  { symbol: "hr", quantity: "time", dimension: dim({ T: 1 }), toBase: 3600 },
  { symbol: "d", quantity: "time", dimension: dim({ T: 1 }), toBase: 86400 },
  { symbol: "yr", quantity: "time", dimension: dim({ T: 1 }), toBase: 31_557_600 },
  { symbol: "ma", quantity: "time", dimension: dim({ T: 1 }), toBase: 31_557_600e6 },

  { symbol: "kg", quantity: "mass", dimension: dim({ M: 1 }), toBase: 1 },
  { symbol: "g", quantity: "mass", dimension: dim({ M: 1 }), toBase: 0.001 },

  { symbol: "k", quantity: "temperature", dimension: dim({ K: 1 }), toBase: 1 },
  { symbol: "degc", quantity: "temperature", dimension: dim({ K: 1 }), toBase: 1, offset: 273.15 },
  { symbol: "degf", quantity: "temperature", dimension: dim({ K: 1 }), toBase: 5 / 9, offset: 255.372_222_222 },

  { symbol: "kg/m3", quantity: "density", dimension: dim({ M: 1, L: -3 }), toBase: 1 },
  { symbol: "g/cc", quantity: "density", dimension: dim({ M: 1, L: -3 }), toBase: 1000 },
  { symbol: "g/cm3", quantity: "density", dimension: dim({ M: 1, L: -3 }), toBase: 1000 },

  { symbol: "ohmm", quantity: "resistivity", dimension: dim({ M: 1, L: 3, T: -3, I: -2 }), toBase: 1 },

  { symbol: "d_perm", quantity: "permeability", dimension: dim({ L: 2 }), toBase: 9.869233e-13 },
  { symbol: "md", quantity: "permeability", dimension: dim({ L: 2 }), toBase: 9.869233e-16 },
  { symbol: "m2", quantity: "permeability", dimension: dim({ L: 2 }), toBase: 1 },

  { symbol: "v", quantity: "voltage", dimension: dim({ M: 1, L: 2, T: -3, I: -1 }), toBase: 1 },
  { symbol: "mv", quantity: "voltage", dimension: dim({ M: 1, L: 2, T: -3, I: -1 }), toBase: 0.001 },

  { symbol: "pa", quantity: "pressure", dimension: dim({ M: 1, L: -1, T: -2 }), toBase: 1 },
  { symbol: "kpa", quantity: "pressure", dimension: dim({ M: 1, L: -1, T: -2 }), toBase: 1000 },
  { symbol: "mpa", quantity: "pressure", dimension: dim({ M: 1, L: -1, T: -2 }), toBase: 1e6 },
  { symbol: "psi", quantity: "pressure", dimension: dim({ M: 1, L: -1, T: -2 }), toBase: 6894.757 },
  { symbol: "bar", quantity: "pressure", dimension: dim({ M: 1, L: -1, T: -2 }), toBase: 1e5 },

  { symbol: "m/s", quantity: "velocity", dimension: dim({ L: 1, T: -1 }), toBase: 1 },
  { symbol: "ft/s", quantity: "velocity", dimension: dim({ L: 1, T: -1 }), toBase: 0.3048 },

  { symbol: "us/ft", quantity: "slowness", dimension: dim({ L: -1, T: 1 }), toBase: 1e-6 / 0.3048 },
  { symbol: "us/m", quantity: "slowness", dimension: dim({ L: -1, T: 1 }), toBase: 1e-6 },

  { symbol: "v/v", quantity: "fraction", dimension: ZERO, toBase: 1 },
  { symbol: "%", quantity: "fraction", dimension: ZERO, toBase: 0.01 },
  { symbol: "gapi", quantity: "gamma ray", dimension: ZERO, toBase: 1 },
  { symbol: "api", quantity: "gamma ray", dimension: ZERO, toBase: 1 },
];

export function normaliseSymbol(raw: string): string {
  let text = raw.trim().toLowerCase();
  if (text === "") return "";
  text = text
    .replace(/[°º]/g, "deg")
    .replace(/µ/g, "u")
    .replace(/\s+/g, "")
    .replace(/\*/g, "")
    .replace(/³/g, "3")
    .replace(/²/g, "2");
  const alias: Record<string, string> = {
    meter: "m", meters: "m", metre: "m", metres: "m",
    foot: "ft", feet: "ft", f: "ft",
    inch: "in", inches: "in",
    sec: "s", secs: "s", second: "s", seconds: "s",
    usec: "us", microsec: "us", "usec/ft": "us/ft", "us/f": "us/ft", "usec/f": "us/ft",
    msec: "ms",
    "g/c3": "g/cc", "gm/cc": "g/cc", "gm/c3": "g/cc",
    "ohm-m": "ohmm", "ohm.m": "ohmm", "ohmmeter": "ohmm",
    c: "degc", degrec: "degc", degreec: "degc", celsius: "degc",
    fahrenheit: "degf", degref: "degf",
    frac: "v/v", fraction: "v/v", dec: "v/v",

    darcy: "d_perm", darcies: "d_perm", mdarcy: "md", millidarcy: "md", md: "md",
    pct: "%", percent: "%",
    ma: "ma", myr: "ma",
  };
  return alias[text] ?? text;
}

const BY_SYMBOL = new Map(UNITS.map((u) => [u.symbol, u]));

export function parseUnit(raw: string | null | undefined): Unit | null {
  if (raw === null || raw === undefined) return null;
  return BY_SYMBOL.get(normaliseSymbol(raw)) ?? null;
}

export function sameDimension(a: Dimension, b: Dimension): boolean {
  return a.L === b.L && a.M === b.M && a.T === b.T && a.I === b.I && a.K === b.K && a.N === b.N && a.J === b.J;
}

export interface Compatibility {
  compatible: boolean;

  because: string;
}

export function compatible(a: string | null, b: string | null): Compatibility {
  const left = parseUnit(a);
  const right = parseUnit(b);
  if (left === null || right === null) {
    const unknown = [left === null ? a ?? "(none)" : null, right === null ? b ?? "(none)" : null]
      .filter((x): x is string => x !== null).join(" and ");
    return {
      compatible: false,
      because: `${unknown} is not a unit this workbench recognises, so whether these can be compared is unknown — not that they can.`,
    };
  }
  if (!sameDimension(left.dimension, right.dimension)) {
    return {
      compatible: false,
      because: `${left.symbol} measures ${left.quantity} and ${right.symbol} measures ${right.quantity}. ` +
        "These are different quantities; converting between them is not a unit change.",
    };
  }
  if (sameDimension(left.dimension, ZERO) && left.quantity !== right.quantity) {
    return {
      compatible: false,
      because: `${left.symbol} and ${right.symbol} are both dimensionless but measure different things ` +
        `(${left.quantity} and ${right.quantity}), so a common scale would be meaningless.`,
    };
  }
  return {
    compatible: true,
    because: left.symbol === right.symbol
      ? `Both are ${left.symbol}.`
      : `Both measure ${left.quantity}; ${left.symbol} converts to ${right.symbol}.`,
  };
}

export function convert(value: number, from: string, to: string): number {
  const fit = compatible(from, to);
  if (!fit.compatible) throw new UnitError(fit.because);
  const left = parseUnit(from)!;
  const right = parseUnit(to)!;
  const base = value * left.toBase + (left.offset ?? 0);
  return (base - (right.offset ?? 0)) / right.toBase;
}

export function describeUnit(raw: string | null | undefined): string {
  const unit = parseUnit(raw);
  if (unit === null) {
    return raw === null || raw === undefined || raw.trim() === ""
      ? "No unit is recorded, so this number cannot be compared with anything."
      : `${raw} is not a unit this workbench recognises. It is kept as written and not used in any comparison.`;
  }
  return `${unit.symbol} measures ${unit.quantity}.`;
}

export function knownUnits(): Array<{ symbol: string; quantity: string }> {
  return UNITS.map((u) => ({ symbol: u.symbol, quantity: u.quantity }))
    .sort((a, b) => a.quantity.localeCompare(b.quantity) || a.symbol.localeCompare(b.symbol));
}
