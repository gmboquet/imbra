/**
 * Where inside a source a claim came from, in words a person can act on.
 *
 * The store now carries locators — a page and a crop box, a pixel window, a depth interval, a trace —
 * and until something renders them a claim still *reads* as though it came from a file rather than
 * from a place inside one. The difference is the whole point of having them: "in the report
 * somewhere" and "on page 4, the box around the third figure" are the difference between a claim a
 * reader can check and one they have to take.
 *
 * **This renders what is there and says plainly when nothing is.** A claim from a reader that does
 * not emit a locator gets a stated absence, not a blank and not a guess at the file's extent. Two of
 * five readers emit one today, so the absent case is the common one and has to read as a fact about
 * that reader rather than as a rendering fault.
 */

export interface Locator {
  kind: string;
  [field: string]: unknown;
}

export interface Citation {
  source: string;
  locator: Locator;
  /** What it went through to get here. Empty means the claim is about the source directly. */
  through: { operator: string; preservesPosition: boolean }[];
}

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() !== "" ? v.trim() : null;

/**
 * Read a citation, refusing a partial one.
 *
 * The same refusals the daemon makes, repeated here rather than trusted, because this reads whatever
 * arrives over a socket. A locator with no kind cannot be rendered as anything, and rendering it as
 * "somewhere in this file" would put a citation on a claim that has none.
 */
export function readCitation(raw: unknown): Citation | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const source = str(r["source"]);
  const rawLocator = r["locator"];
  if (source === null || typeof rawLocator !== "object" || rawLocator === null) return null;
  const locator = rawLocator as Record<string, unknown>;
  const kind = str(locator["kind"]);
  if (kind === null) return null;
  return {
    source,
    locator: { ...locator, kind },
    through: Array.isArray(r["through"])
      ? r["through"].flatMap((step) => {
          if (typeof step !== "object" || step === null) return [];
          const s = step as Record<string, unknown>;
          const operator = str(s["operator"]);
          // Defaults to false, as the contract does: an unstated claim to preserve position is not a
          // claim that it was preserved.
          return operator === null ? [] : [{ operator, preservesPosition: s["preservesPosition"] === true }];
        })
      : [],
  };
}

const round = (value: number): string =>
  Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(6)));

/** The locator as a phrase, in the terms the thing it points into uses. */
export function locatorInWords(locator: Locator): string {
  const l = locator as Record<string, unknown>;
  switch (locator.kind) {
    case "document_page": {
      const page = num(l["page"]);
      const box = typeof l["box"] === "object" && l["box"] !== null ? l["box"] as Record<string, unknown> : null;
      const where = box === null
        ? ""
        : ` at ${round(num(box["width"]) ?? 0)}×${round(num(box["height"]) ?? 0)} from ` +
          `${round(num(box["x"]) ?? 0)}, ${round(num(box["y"]) ?? 0)}`;
      return `page ${page ?? "?"}${where}`;
    }
    case "raster_window": {
      const w = typeof l["window"] === "object" && l["window"] !== null ? l["window"] as Record<string, unknown> : null;
      const size = w === null
        ? "a pixel window"
        : `pixels ${round(num(w["x"]) ?? 0)}, ${round(num(w["y"]) ?? 0)} to ` +
          `${round((num(w["x"]) ?? 0) + (num(w["width"]) ?? 0))}, ${round((num(w["y"]) ?? 0) + (num(w["height"]) ?? 0))}`;
      const band = num(l["band"]);
      // The coordinate system travels with the corners or not at all: four numbers without one are
      // not a place, and this is where that rule reaches the screen.
      const crs = str(l["crs"]);
      const bounds = Array.isArray(l["bounds"]) && l["bounds"].length === 4
        ? ` covering ${(l["bounds"] as number[]).map(round).join(", ")}${crs === null ? " in an unnamed coordinate system" : ` in ${crs}`}`
        : "";
      return `${size}${band === null ? "" : `, band ${band}`}${bounds}`;
    }
    case "vector_feature": {
      const layer = str(l["layer"]);
      return `feature ${str(l["featureID"]) ?? "?"}${layer === null ? "" : ` in ${layer}`}`;
    }
    case "seismic_trace": {
      const inline = num(l["inline"]);
      const crossline = num(l["crossline"]);
      const trace = num(l["trace"]);
      const where = inline !== null && crossline !== null
        ? `inline ${inline}, crossline ${crossline}`
        : trace !== null ? `trace ${trace}` : "a trace";
      const from = num(l["from"]);
      const to = num(l["to"]);
      // The domain is never omitted: the same index means a different thing in time and in depth.
      return `${where}${from !== null && to !== null ? `, ${round(from)}–${round(to)}` : ""} in ${str(l["domain"]) ?? "an unstated domain"}`;
    }
    case "curve_interval":
      return `${str(l["mnemonic"]) ?? "a curve"} over ${round(num(l["from"]) ?? 0)}–${round(num(l["to"]) ?? 0)} ${str(l["unit"]) ?? ""}`.trim();
    case "sample": {
      const depth = num(l["depth"]);
      return `sample ${str(l["sampleID"]) ?? "?"}${depth === null ? "" : ` at ${round(depth)} ${str(l["unit"]) ?? ""}`.trimEnd()}`;
    }
    case "database_row":
      return `row ${str(l["key"]) ?? "?"} of ${str(l["table"]) ?? "a table"}`;
    case "time_span": {
      const from = num(l["fromMs"]) ?? 0;
      const to = num(l["toMs"]) ?? 0;
      const clock = (ms: number): string => {
        const total = Math.round(ms / 1000);
        return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
      };
      return `${clock(from)}–${clock(to)}`;
    }
    case "byte_range":
      return `bytes ${round(num(l["from"]) ?? 0)}–${round(num(l["to"]) ?? 0)}`;
    default:
      // A kind this build does not know about. Named rather than dropped, because a newer daemon
      // emitting a locator this client cannot phrase is a version mismatch, not a missing citation.
      return `a ${locator.kind} this version cannot describe`;
  }
}

/**
 * Whether the citation still points at the place the claim is about.
 *
 * A chain of steps that all preserve position resolves; one that does not ends the chain, and what
 * survives is the *source*, not the locator. Saying "page 4" after an operation that reflowed the
 * text is a citation that looks checkable and is wrong.
 */
export function resolvable(citation: Citation): { yes: boolean; because: string } {
  const lost = citation.through.filter((step) => !step.preservesPosition);
  if (lost.length === 0) {
    return {
      yes: true,
      because: citation.through.length === 0
        ? "This claim is about the source directly."
        : `Through ${citation.through.map((s) => s.operator).join(", ")}, each of which keeps position.`,
    };
  }
  return {
    yes: false,
    because: `${lost[0]!.operator} does not preserve position, so this points at ${citation.source} ` +
      "as a whole and not at the place inside it.",
  };
}

/** The whole citation as one sentence. */
export function citationInWords(citation: Citation | null): string {
  if (citation === null) {
    // The common case today, and it must read as a fact about the reader rather than a blank.
    return "The reader that made this claim does not record where inside the source it came from.";
  }
  const where = resolvable(citation);
  return where.yes
    ? `${locatorInWords(citation.locator)} of ${citation.source}.`
    : `${citation.source} — ${where.because}`;
}
