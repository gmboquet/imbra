export class LocatorError extends Error {}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Locator =

  | { kind: "document_page"; page: number; crop?: Box; label?: string }

  | { kind: "raster_window"; window: Box; band?: number; crs?: string; bounds?: [number, number, number, number] }

  | { kind: "vector_feature"; featureID: string; layer?: string }

  | {
      kind: "seismic_trace";
      inline?: number; crossline?: number; trace?: number; from?: number; to?: number;
      domain: "time" | "depth";

      component?: number;
    }

  | { kind: "curve_interval"; mnemonic: string; from: number; to: number; unit: string }

  | { kind: "sample"; sampleID: string; depth?: number; unit?: string }

  | { kind: "database_row"; table: string; key: string; query?: string }

  | { kind: "time_span"; fromMs: number; toMs: number }

  | { kind: "byte_range"; from: number; to: number };

export const LOCATOR_KINDS = [
  "document_page", "raster_window", "vector_feature", "seismic_trace",
  "curve_interval", "sample", "database_row", "time_span", "byte_range",
] as const;

export interface Step {

  operator: string;

  preservesPosition: boolean;

  because: string;
}

export interface Citation {

  source: string;
  locator: Locator;

  through: Step[];
}

const box = (raw: unknown): Box | null => {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const nums = ["x", "y", "width", "height"].map((k) => (typeof r[k] === "number" ? r[k] : null));
  if (nums.some((n) => n === null || !Number.isFinite(n))) return null;
  const [x, y, width, height] = nums as number[];

  if (width! <= 0 || height! <= 0) return null;
  return { x: x!, y: y!, width: width!, height: height! };
};

const num = (raw: unknown): number | null =>
  typeof raw === "number" && Number.isFinite(raw) ? raw : null;

const str = (raw: unknown): string | null =>
  typeof raw === "string" && raw.trim() !== "" ? raw.trim() : null;

export function readLocator(raw: unknown): Locator | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  switch (str(r["kind"])) {
    case "document_page": {
      const page = num(r["page"]);

      if (page === null || page < 1 || !Number.isInteger(page)) return null;
      const crop = box(r["crop"]);
      return { kind: "document_page", page, ...(crop ? { crop } : {}), ...(str(r["label"]) ? { label: str(r["label"])! } : {}) };
    }
    case "raster_window": {
      const window = box(r["window"]);
      if (window === null) return null;
      const band = num(r["band"]);
      const bounds = Array.isArray(r["bounds"]) && r["bounds"].length === 4 && r["bounds"].every((b) => typeof b === "number")
        ? (r["bounds"] as [number, number, number, number]) : undefined;
      return {
        kind: "raster_window", window,
        ...(band !== null ? { band } : {}),
        ...(str(r["crs"]) ? { crs: str(r["crs"])! } : {}),
        ...(bounds ? { bounds } : {}),
      };
    }
    case "vector_feature": {
      const featureID = str(r["featureID"]);
      return featureID === null ? null : { kind: "vector_feature", featureID, ...(str(r["layer"]) ? { layer: str(r["layer"])! } : {}) };
    }
    case "seismic_trace": {
      const domain = str(r["domain"]);

      if (domain !== "time" && domain !== "depth") return null;
      const parts = { inline: num(r["inline"]), crossline: num(r["crossline"]), trace: num(r["trace"]) };
      if (parts.inline === null && parts.crossline === null && parts.trace === null) return null;
      const from = num(r["from"]);
      const to = num(r["to"]);
      const component = num(r["component"]);
      return {
        kind: "seismic_trace", domain,

        ...(component !== null && component >= 0 ? { component } : {}),
        ...(parts.inline !== null ? { inline: parts.inline } : {}),
        ...(parts.crossline !== null ? { crossline: parts.crossline } : {}),
        ...(parts.trace !== null ? { trace: parts.trace } : {}),
        ...(from !== null ? { from } : {}),
        ...(to !== null ? { to } : {}),
      };
    }
    case "curve_interval": {
      const mnemonic = str(r["mnemonic"]);
      const from = num(r["from"]);
      const to = num(r["to"]);

      const unit = str(r["unit"]);
      if (mnemonic === null || from === null || to === null || unit === null || to < from) return null;
      return { kind: "curve_interval", mnemonic, from, to, unit };
    }
    case "sample": {
      const sampleID = str(r["sampleID"]);
      if (sampleID === null) return null;
      const depth = num(r["depth"]);
      const unit = str(r["unit"]);

      if (depth !== null && unit === null) return null;
      return { kind: "sample", sampleID, ...(depth !== null ? { depth, unit: unit! } : {}) };
    }
    case "database_row": {
      const table = str(r["table"]);
      const key = str(r["key"]);
      if (table === null || key === null) return null;
      return { kind: "database_row", table, key, ...(str(r["query"]) ? { query: str(r["query"])! } : {}) };
    }
    case "time_span": {
      const fromMs = num(r["fromMs"]);
      const toMs = num(r["toMs"]);
      if (fromMs === null || toMs === null || toMs < fromMs) return null;
      return { kind: "time_span", fromMs, toMs };
    }
    case "byte_range": {
      const from = num(r["from"]);
      const to = num(r["to"]);
      if (from === null || to === null || to <= from || from < 0) return null;
      return { kind: "byte_range", from, to };
    }
    default:
      return null;
  }
}

export function describeLocator(locator: Locator): string {
  switch (locator.kind) {
    case "document_page":
      return `page ${locator.page}${locator.crop ? `, the region ${Math.round(locator.crop.width)}×${Math.round(locator.crop.height)} at ${Math.round(locator.crop.x)},${Math.round(locator.crop.y)}` : ""}`;
    case "raster_window":
      return `pixels ${Math.round(locator.window.width)}×${Math.round(locator.window.height)} at ${Math.round(locator.window.x)},${Math.round(locator.window.y)}` +
        `${locator.band !== undefined ? ` in band ${locator.band}` : ""}${locator.crs ? ` (${locator.crs})` : ""}`;
    case "vector_feature":
      return `feature ${locator.featureID}${locator.layer ? ` in ${locator.layer}` : ""}`;
    case "seismic_trace": {
      const at = [
        locator.inline !== undefined ? `inline ${locator.inline}` : null,
        locator.crossline !== undefined ? `crossline ${locator.crossline}` : null,
        locator.trace !== undefined ? `trace ${locator.trace}` : null,
      ].filter((p): p is string => p !== null).join(", ");
      const span = locator.from !== undefined && locator.to !== undefined ? `, ${locator.from}–${locator.to} in ${locator.domain}` : ` in ${locator.domain}`;
      return `${at}${span}`;
    }
    case "curve_interval":
      return `${locator.mnemonic} from ${locator.from} to ${locator.to} ${locator.unit}`;
    case "sample":
      return `sample ${locator.sampleID}${locator.depth !== undefined ? ` at ${locator.depth} ${locator.unit}` : ""}`;
    case "database_row":
      return `row ${locator.key} of ${locator.table}`;
    case "time_span":
      return `${(locator.fromMs / 1000).toFixed(2)}–${(locator.toMs / 1000).toFixed(2)} seconds`;
    case "byte_range":
      return `bytes ${locator.from}–${locator.to}`;
  }
}

export function resolvable(citation: Citation): { yes: boolean; because: string } {
  const lost = citation.through.find((step) => !step.preservesPosition);
  if (lost === undefined) {
    return {
      yes: true,
      because: citation.through.length === 0
        ? `Points directly at ${describeLocator(citation.locator)} in ${citation.source}.`
        : `Points at ${describeLocator(citation.locator)} in ${citation.source}, through ${citation.through.length} step${citation.through.length === 1 ? "" : "s"} that each keep position.`,
    };
  }
  return {
    yes: false,
    because: `This came from ${citation.source} and ${lost.operator} does not keep position: ${lost.because}. ` +
      "The source can be opened; the exact place in it cannot be pointed to.",
  };
}

export function through(citation: Citation, step: Step): Citation {
  return { ...citation, through: [...citation.through, step] };
}

export function citationInWords(citation: Citation): string {
  const where = resolvable(citation);
  return where.yes
    ? `${citation.source} — ${describeLocator(citation.locator)}`
    : `${citation.source} — the exact place is no longer resolvable (${citation.through.find((s) => !s.preservesPosition)?.operator})`;
}

export function readCitation(raw: unknown): Citation | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const source = str(r["source"]);
  const locator = readLocator(r["locator"]);
  if (source === null || locator === null) return null;
  const through = Array.isArray(r["through"]) ? r["through"] : [];
  return {
    source,
    locator,
    through: through.flatMap((value) => {
      if (typeof value !== "object" || value === null) return [];
      const s = value as Record<string, unknown>;
      const operator = str(s["operator"]);
      if (operator === null) return [];
      return [{
        operator,

        preservesPosition: s["preservesPosition"] === true,
        because: str(s["because"]) ?? "the record does not say what this step did",
      }];
    }),
  };
}
