/**
 * A spreadsheet as the daemon reads it, and the edits a person makes to it.
 *
 * The Library showed a workbook as the text the indexer pulled out of it — every cell run together in
 * one column, with nothing to say which number sat under which heading. The daemon now answers
 * `GET v1/spreadsheet` with the cells themselves and `POST v1/spreadsheet/save` with a checked
 * write-back; this file is the client's reading of both, validated here so the view never draws a
 * shape it was not given.
 */

export type CellKind = "number" | "boolean" | "error" | "formula";

export interface SpreadsheetSheet {
  name: string;
  rows: number;
  columns: number;
  truncated: boolean;
  /** The real extent when `truncated`; otherwise the same as `rows` and `columns`. */
  totalRows: number;
  totalColumns: number;
  /** Row-major from A1; every row has `columns` strings, "" for an empty cell. */
  cells: string[][];
  /** Sparse, by A1 reference, for cells that are not plain text. */
  kinds: Readonly<Record<string, CellKind>>;
}

export interface SpreadsheetDocument {
  path: string;
  name: string;
  /** What a save must still find on disk, or it is refused rather than overwriting somebody's change. */
  sha256: string;
  sizeBytes: number;
  modifiedAt: string;
  sheets: SpreadsheetSheet[];
}

export interface SpreadsheetEdit { sheet: string; cell: string; value: string }

export interface SpreadsheetSaved {
  sha256: string;
  previousSha256: string;
  backupPath: string;
  edited: number;
  reread: { jobId: string; path: string } | null;
}

export interface SpreadsheetAccess {
  load(path: string): Promise<SpreadsheetDocument>;
  save(input: { path: string; expectedSha256: string; edits: readonly SpreadsheetEdit[] }): Promise<SpreadsheetSaved>;
}

const KINDS = new Set<CellKind>(["number", "boolean", "error", "formula"]);
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown, what: string): string => {
  if (typeof value !== "string") throw new Error(`The spreadsheet reply has no ${what}.`);
  return value;
};
const count = (value: unknown, what: string): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error(`The spreadsheet reply has an invalid ${what}.`);
  return value;
};

/** Spreadsheets the Library can open as a table. */
export function isSpreadsheetPath(path: string | null | undefined): path is string {
  return typeof path === "string" && /\.xlsx$/i.test(path);
}

/** Zero-based row and column to an A1 reference: (2, 1) is "B3". */
export function cellRef(row: number, column: number): string {
  let name = "";
  for (let n = column + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return `${name}${row + 1}`;
}

/** The column letters alone: 0 is "A", 27 is "AB". */
export function columnName(column: number): string {
  return cellRef(0, column).replace(/\d+$/, "");
}

export function readSpreadsheet(value: unknown): SpreadsheetDocument {
  const body = record(value);
  if (body["schema_version"] !== "1.0.0") throw new Error("The daemon answered with a spreadsheet format this app does not read.");
  if (!Array.isArray(body["sheets"])) throw new Error("The spreadsheet reply has no sheets.");
  const sheets = body["sheets"].map((raw, index): SpreadsheetSheet => {
    const sheet = record(raw);
    const rows = count(sheet["rows"], `row count on sheet ${index + 1}`);
    const columns = count(sheet["columns"], `column count on sheet ${index + 1}`);
    const cells = Array.isArray(sheet["cells"]) ? sheet["cells"] : null;
    if (!cells || cells.length !== rows) throw new Error(`Sheet ${index + 1} does not have the rows it says it has.`);
    const grid = cells.map((row) => {
      if (!Array.isArray(row) || row.length !== columns || row.some((cell) => typeof cell !== "string")) {
        throw new Error(`Sheet ${index + 1} has a row of the wrong width.`);
      }
      return row as string[];
    });
    const kinds: Record<string, CellKind> = {};
    for (const [ref, kind] of Object.entries(record(sheet["kinds"]))) {
      if (/^[A-Z]{1,3}\d{1,7}$/.test(ref) && KINDS.has(kind as CellKind)) kinds[ref] = kind as CellKind;
    }
    const truncated = sheet["truncated"] === true;
    return {
      name: text(sheet["name"], `name for sheet ${index + 1}`), rows, columns, truncated,
      totalRows: truncated && typeof sheet["total_rows"] === "number" ? sheet["total_rows"] : rows,
      totalColumns: truncated && typeof sheet["total_columns"] === "number" ? sheet["total_columns"] : columns,
      cells: grid, kinds,
    };
  });
  return {
    path: text(body["path"], "path"), name: text(body["name"], "name"), sha256: text(body["sha256"], "checksum"),
    sizeBytes: count(body["size_bytes"], "size"), modifiedAt: text(body["modified_at"], "modification time"), sheets,
  };
}

export function readSpreadsheetSaved(value: unknown): SpreadsheetSaved {
  const body = record(value);
  const reread = record(body["reread"]);
  return {
    sha256: text(body["sha256"], "new checksum"),
    previousSha256: text(body["previous_sha256"], "previous checksum"),
    backupPath: text(body["backup_path"], "backup location"),
    edited: count(body["edited"], "edit count"),
    reread: typeof reread["job_id"] === "string" && typeof reread["path"] === "string"
      ? { jobId: reread["job_id"], path: reread["path"] } : null,
  };
}
