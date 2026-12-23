export class DepthError extends Error {}

export type Along = "MD" | "TVD" | "TVDSS";

export type DatumName = "KB" | "RT" | "DF" | "GL" | "MSL" | "PD";

export const DATUM_MEANING: Record<DatumName, string> = {
  KB: "kelly bushing",
  RT: "rotary table",
  DF: "drill floor",
  GL: "ground level, or the seabed offshore",
  MSL: "mean sea level",
  PD: "the permanent datum this log declares",
};

export interface Datum {
  name: DatumName;

  elevation: number | null;
  unit: string | null;
}

export interface Depth {
  value: number;
  unit: string;
  along: Along;

  from: Datum | null;
}

const LAS_DATUMS: { key: string; name: DatumName }[] = [
  { key: "KB", name: "KB" },
  { key: "EKB", name: "KB" },
  { key: "ERT", name: "RT" },
  { key: "RT", name: "RT" },
  { key: "EDF", name: "DF" },
  { key: "DF", name: "DF" },
  { key: "GL", name: "GL" },
  { key: "EGL", name: "GL" },
  { key: "EPDAT", name: "PD" },
];

const number = (raw: string | undefined): number | null => {
  if (raw === undefined) return null;
  const value = Number(raw.trim());
  return Number.isFinite(value) ? value : null;
};

export function datumsIn(well: Record<string, string>, unit: string | null = null): Datum[] {
  const found: Datum[] = [];
  const seen = new Set<DatumName>();
  for (const { key, name } of LAS_DATUMS) {
    const elevation = number(well[key]);
    if (elevation === null) continue;

    if (seen.has(name)) continue;
    seen.add(name);
    found.push({ name, elevation, unit });
  }
  return found;
}

export interface ReferenceReading {

  from: Datum | null;

  declared: Datum[];

  spread: number | null;

  offshore: boolean | null;
  because: string;
}

export function referenceIn(well: Record<string, string>, unit: string | null = null): ReferenceReading {
  const declared = datumsIn(well, unit);
  const groundLevel = declared.find((d) => d.name === "GL");
  const offshore = groundLevel?.elevation === undefined || groundLevel.elevation === null
    ? null
    : groundLevel.elevation < 0;

  if (declared.length === 0) {
    return {
      from: null, declared: [], spread: null, offshore,
      because: "This log declares no datum at all, so its depths are numbers measured from somewhere " +
        "nobody wrote down. They cannot be put beside another well's.",
    };
  }

  const candidates = declared.filter((d) => d.name !== "GL" && d.elevation !== null);
  const elevations = candidates.map((d) => d.elevation!);
  const spread = elevations.length < 2 ? 0 : Math.max(...elevations) - Math.min(...elevations);

  const said = (extra: string): string =>
    `${extra}${offshore === true ? ` Ground level is ${groundLevel!.elevation}, so this well is offshore and part of that depth is water.` : ""}`;

  if (candidates.length === 1) {
    return {
      from: candidates[0]!, declared, spread: 0, offshore,
      because: said(`Only ${candidates[0]!.name} (${DATUM_MEANING[candidates[0]!.name]}) is declared at ` +
        `${candidates[0]!.elevation}${unit ? ` ${unit}` : ""}, so the depths run from it.`),
    };
  }
  return {

    from: null,
    declared,
    spread,
    offshore,
    because: said(
      `This log declares ${candidates.length} datums — ` +
      candidates.map((d) => `${d.name} at ${d.elevation}`).join(", ") +
      `${unit ? ` ${unit}` : ""} — and never says which its depths run from. ` +
      (spread === 0
        ? "They are all at the same elevation, so the ambiguity costs nothing here."
        : `The difference between them is ${spread}${unit ? ` ${unit}` : ""}, which is how wrong a sub-sea ` +
          "depth from this log could be."),
    ),
  };
}

export interface Converted {
  depth: Depth;
  because: string;
}

export function toSubSea(depth: Depth): Converted {
  if (depth.along === "TVDSS") {
    return { depth, because: "Already measured below mean sea level." };
  }
  if (depth.along === "MD") {
    throw new DepthError(
      "A measured depth runs along the borehole and a sub-sea depth runs straight down. Converting " +
      "needs this well's deviation survey, which is not here. Treating them as equal is right in a " +
      "vertical well and increasingly wrong in every other.",
    );
  }
  if (depth.from === null) {
    throw new DepthError(
      `${depth.value} ${depth.unit} TVD cannot be put below sea level: nothing records what it is ` +
      "measured from, and the answer is that number minus an elevation nobody wrote down.",
    );
  }
  if (depth.from.elevation === null) {
    throw new DepthError(
      `These depths run from the ${DATUM_MEANING[depth.from.name]} and nothing records how high it is, ` +
      "so the offset to sea level is unknown.",
    );
  }
  if (depth.from.unit !== null && depth.from.unit !== depth.unit) {

    throw new DepthError(
      `The depth is in ${depth.unit} and the ${depth.from.name} elevation is in ${depth.from.unit}. ` +
      "Converting would hide that one of the two is wrong about this well.",
    );
  }
  const value = depth.value - depth.from.elevation;
  return {
    depth: { value, unit: depth.unit, along: "TVDSS", from: { name: "MSL", elevation: 0, unit: depth.unit } },
    because: `${depth.value} ${depth.unit} below the ${DATUM_MEANING[depth.from.name]}, which stands ` +
      `${depth.from.elevation} ${depth.unit} above sea level, is ${value} ${depth.unit} sub-sea.`,
  };
}

export interface Comparison {
  comparable: boolean;
  because: string;
}

export function comparableDepths(a: Depth, b: Depth): Comparison {
  if (a.unit !== b.unit) {
    return { comparable: false, because: `One is in ${a.unit} and the other in ${b.unit}.` };
  }
  if (a.along !== b.along) {
    return {
      comparable: false,
      because: `One is ${a.along} and the other ${b.along}. ${a.along === "MD" || b.along === "MD"
        ? "Along-hole and vertical depths are equal only in a vertical well."
        : "These measure from different places."}`,
    };
  }
  if (a.along === "TVDSS") {
    return { comparable: true, because: "Both are below mean sea level, which is one datum everywhere." };
  }
  if (a.from === null || b.from === null) {
    return {
      comparable: false,
      because: "At least one of these does not record what it is measured from, so whether they share " +
        "a zero is unknown rather than known.",
    };
  }
  if (a.from.name !== b.from.name || a.from.elevation !== b.from.elevation) {
    const offset = a.from.elevation !== null && b.from.elevation !== null
      ? ` They are ${Math.abs(a.from.elevation - b.from.elevation)} ${a.unit} apart, so comparing them directly is wrong by that much.`
      : "";
    return {
      comparable: false,
      because: `One is from ${a.from.name} and the other from ${b.from.name}.${offset}`,
    };
  }
  return { comparable: true, because: `Both are ${a.along} from ${a.from.name}, so they share a zero.` };
}
