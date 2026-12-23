import { AVAILABILITY_LABEL, type Availability } from "./well-log.js";

/** A matrix of evidence states and sources for wells, claims or other records. */

/* ------------------------------------------------------------------------------------- a cell */

/** Keep the way a value was obtained separate from its availability. */
export type EvidenceKind = "measured" | "cited" | "inferred" | "extracted" | "unstated";

export const EVIDENCE_LABEL: Record<EvidenceKind, string> = {
  measured: "measured",
  cited: "cited from another source",
  inferred: "inferred",
  extracted: "extracted, needs a person",
  unstated: "kind not stated",
};

export interface MatrixCell {
  state: Availability;
  /** What is in the cell when something is. `null` for both kinds of absence. */
  value: string | null;
  /**
   * Where this was determined — a document and page, a table row, or where the search looked.
   *
   * Never blank, including on a not-found: "we searched LOG_MAIN and LOG_ARCHIVE" is the entire
   * content of a not-found, and without it the cell is an assertion nobody can check.
   */
  source: string;
  kind: EvidenceKind;
  /** The call that established it, when a run did. */
  fromCallID: string | null;
}

export interface MatrixRow {
  rowID: string;
  label: string;
  cells: Record<string, MatrixCell>;
}

export interface EvidenceMatrix {
  matrixID: string;
  title: string;
  /** What the rows are — wells, statements, tiles. Named, because a matrix of unnamed rows is a grid. */
  rowsAre: string;
  columns: string[];
  rows: MatrixRow[];
  /** Search scope for any unsuccessful lookups. */
  searched: string[];
}

/* ------------------------------------------------------------------------------------ the counts */

export interface MatrixTally {
  held: number;
  absent: number;
  notFound: number;
  total: number;
  /** Cells whose value was extracted from prose, which may not be computed on. */
  extracted: number;
}

/**
 * What the matrix adds up to, counted rather than eyeballed.
 *
 * The three states are reported separately and never summed into "missing". A reader deciding whether
 * to commission core analysis needs to know how much was *not done* against how much was simply *not
 * found*, because only one of those is answered by looking harder.
 */
export function tally(matrix: EvidenceMatrix): MatrixTally {
  let held = 0;
  let absent = 0;
  let notFound = 0;
  let extracted = 0;
  for (const row of matrix.rows) {
    for (const column of matrix.columns) {
      const cell = row.cells[column];
      if (cell === undefined) {
        // A column with no cell is a not-found, not an empty space: the matrix declared the column,
        // so something was expected there and nothing was recorded.
        notFound += 1;
        continue;
      }
      if (cell.state === "held") held += 1;
      else if (cell.state === "absent") absent += 1;
      else notFound += 1;
      if (cell.kind === "extracted") extracted += 1;
    }
  }
  return { held, absent, notFound, extracted, total: matrix.rows.length * matrix.columns.length };
}

/**
 * Every cell, filled in, so a row that skipped a column does not render as a blank.
 *
 * The one rule this structure exists for. A missing cell and a cell that says "not found in what was
 * searched" look identical in a table and mean opposite things, so the missing one is materialised
 * with the matrix's own scope as its source.
 */
export function completed(matrix: EvidenceMatrix): MatrixRow[] {
  const scope =
    matrix.searched.length === 0
      ? "no search scope was recorded for this matrix"
      : `not found in ${matrix.searched.join(", ")}`;
  return matrix.rows.map((row) => ({
    ...row,
    cells: Object.fromEntries(
      matrix.columns.map((column) => [
        column,
        row.cells[column] ?? {
          state: "not-found" as const,
          value: null,
          source: scope,
          kind: "unstated" as const,
          fromCallID: null,
        },
      ]),
    ),
  }));
}

/* ------------------------------------------------------------------------------- what is missing */

export interface Unsupported {
  rowID: string;
  label: string;
  /** The columns that found nothing, so a gap list is a list of specific gaps. */
  columns: string[];
}

/** List every row with an unsuccessful lookup, naming the affected columns. */
export function unsupported(matrix: EvidenceMatrix): Unsupported[] {
  return completed(matrix).flatMap((row) => {
    const columns = matrix.columns.filter((column) => row.cells[column]?.state === "not-found");
    return columns.length === 0 ? [] : [{ rowID: row.rowID, label: row.label, columns }];
  });
}

/* ---------------------------------------------------------------------------------- the reading */

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((item): item is string => typeof item === "string") : [];

const KINDS: EvidenceKind[] = ["measured", "cited", "inferred", "extracted"];

function readCell(raw: unknown): MatrixCell | null {
  if (!isObject(raw)) return null;
  const state = str(raw["state"]);
  const kind = str(raw["kind"]);
  return {
    // Anything the file does not say is `not-found`, which is the state that must never be inferred
    // away: a record this reader could not understand has not been successfully found.
    state: state === "held" ? "held" : state === "absent" ? "absent" : "not-found",
    value: str(raw["value"]),
    source: str(raw["source"]) ?? "source not recorded",
    kind: KINDS.find((item) => item === kind) ?? "unstated",
    fromCallID: str(raw["fromCallID"]),
  };
}

export function readMatrices(raw: unknown): EvidenceMatrix[] {
  if (!isObject(raw)) return [];
  const list = Array.isArray(raw["matrices"]) ? raw["matrices"] : [];
  return list.flatMap((entry): EvidenceMatrix[] => {
    if (!isObject(entry)) return [];
    const title = str(entry["title"]);
    const columns = strings(entry["columns"]);
    if (title === null || columns.length === 0) return [];
    const rows = (Array.isArray(entry["rows"]) ? entry["rows"] : []).flatMap((rowRaw): MatrixRow[] => {
      if (!isObject(rowRaw)) return [];
      const label = str(rowRaw["label"]);
      if (label === null) return [];
      const cells: Record<string, MatrixCell> = {};
      if (isObject(rowRaw["cells"])) {
        for (const [column, value] of Object.entries(rowRaw["cells"])) {
          const cell = readCell(value);
          if (cell !== null) cells[column] = cell;
        }
      }
      return [{ rowID: str(rowRaw["rowID"]) ?? label, label, cells }];
    });
    return [
      {
        matrixID: str(entry["matrixID"]) ?? title,
        title,
        rowsAre: str(entry["rowsAre"]) ?? "rows",
        columns,
        rows,
        searched: strings(entry["searched"]),
      },
    ];
  });
}

export { AVAILABILITY_LABEL };
