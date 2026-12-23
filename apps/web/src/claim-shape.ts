import { spanOf } from "./extent.js";
import { t } from "./i18n.js";

/**
 * What a stored statement is, when it is not a sentence.
 *
 * The store keeps whatever a reader took out of a file, and a passage of a Surfer grid is two
 * thousand characters of numbers: the Facts list titled its first row "DSAA 60 40 -60.2 …" for 1,972
 * characters, a CSV read as "well,depth_m,porosity L-30,2100,0.18 B-41,…" run together, and the
 * graph's card showed a slice of JSON or source code as if it were a fact somebody could read. None
 * of that is wrong to keep — it is what the file says — but it is wrong to lead with.
 *
 * So a statement is read for its shape first. Numbers, a grid, a table, JSON and code are said in one
 * line ("A 60×40 grid of numbers", "3 rows: well, depth_m, porosity"), a table is drawn as a table,
 * and the stored text stays one press away, folded underneath. Anything else is prose and is shown as
 * it was stored.
 */

export interface ClaimTable {
  header: string[];
  rows: string[][];
}

/**
 * `cut` marks a statement read from a line the store cut short — a graph node's label, ending "…" —
 * whose counts would be of the cut and not of the passage, so they are not said.
 */
export type ClaimShape =
  | { kind: "prose" }
  | { kind: "grid"; columns: number; rows: number }
  | { kind: "numbers"; count: number; min: number; max: number; cut: boolean }
  | { kind: "table"; table: ClaimTable; tables: ClaimTable[] }
  | { kind: "json"; keys: string[]; items: number | null; whole: boolean }
  | { kind: "code"; lines: number; language: string | null; cut: boolean }
  | { kind: "recognised"; lines: number; best: string | null; cut: boolean };

export interface ShapeHints {
  /** The file it was read from, whose extension can say "code" where the text alone cannot. */
  source?: string | null;
  /**
   * `recognized` for letters a recogniser read off a picture. Only a caller that wants a recognised
   * page summarised passes it: the Facts list shows the page as read, because that is what somebody
   * corrects, and the graph's card is a glance at one node, where a page of broken letters says
   * less than its most readable line.
   */
  basis?: string | null;
  /** What the daemon sent beside the text. A `table` in it is used before the text is parsed. */
  payload?: unknown;
}

const NUMBER = /^[-+−]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/;
const isNumber = (cell: string): boolean => NUMBER.test(cell.trim());
const toNumber = (cell: string): number => Number(cell.trim().replace("−", "-"));

/**
 * Programming languages by file extension.
 *
 * i18n-exempt: the names of programming languages are the same in every language this interface speaks.
 */
const CODE_EXTENSIONS: Readonly<Record<string, string>> = {
  py: "Python", ts: "TypeScript", tsx: "TypeScript", js: "JavaScript", mjs: "JavaScript", cjs: "JavaScript",
  jsx: "JavaScript", rs: "Rust", go: "Go", java: "Java", kt: "Kotlin", swift: "Swift", c: "C", h: "C",
  cpp: "C++", cc: "C++", hpp: "C++", cs: "C#", rb: "Ruby", php: "PHP", sh: "Shell", bash: "Shell",
  zsh: "Shell", r: "R", m: "MATLAB", jl: "Julia", scala: "Scala", sql: "SQL", lua: "Lua", pl: "Perl",
  f90: "Fortran",
};

/** A line that reads as source code rather than prose. Wide on purpose; a share of lines must match. */
const CODE_LINE = new RegExp([
  String.raw`^\s*(?:import\s|from\s+\S+\s+import\s|def\s|class\s|return\b|export\s|const\s|let\s|var\s|function\b|async\s`,
  String.raw`|await\s|raise\s|elif\b|except\b|try:|#include|package\s|public\s|private\s|fn\s|struct\s|impl\b|if\s*\(|for\s*\(|while\s*\()`,
  String.raw`|[;{]\s*$|^\s*[}\])];?\s*$|=>|\b\w+\s*=\s*[\w.]+\(`,
].join(""));

/**
 * A table the daemon already parsed, in any of the three shapes a table is usually sent in: columns
 * and rows, a list of rows whose first is the header, or a list of records.
 */
export function readTable(value: unknown): ClaimTable | null {
  const cell = (v: unknown): string => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    if (value.every((row) => Array.isArray(row))) {
      const [head, ...rest] = value as unknown[][];
      return head && head.length > 0 ? { header: head.map(cell), rows: rest.map((row) => row.map(cell)) } : null;
    }
    if (value.every((row) => row !== null && typeof row === "object")) {
      const header = [...new Set((value as Record<string, unknown>[]).flatMap((row) => Object.keys(row)))];
      return header.length > 0 ? { header, rows: (value as Record<string, unknown>[]).map((row) => header.map((key) => cell(row[key]))) } : null;
    }
    return null;
  }
  if (value === null || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const header = record["columns"] ?? record["header"] ?? record["headers"];
  const rows = record["rows"] ?? record["data"];
  if (!Array.isArray(header) || !Array.isArray(rows) || header.length === 0) return null;
  return {
    header: header.map((h) => (typeof h === "object" && h !== null && "name" in h ? cell((h as { name: unknown }).name) : cell(h))),
    rows: rows.filter((row): row is unknown[] => Array.isArray(row)).map((row) => row.map(cell)),
  };
}

/** One row of delimited text, with the quoting a CSV writer uses so "Smith, J." stays one cell. */
function splitRow(line: string, delimiter: string): string[] {
  if (delimiter === "|") return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  if (delimiter === "\t") return line.split("\t").map((c) => c.trim());
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell.trim() === "") { quoted = true; cell = ""; }
    else if (ch === delimiter) { cells.push(cell.trim()); cell = ""; }
    else cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

/**
 * Rows delimited by tabs, pipes or commas, under a header that names them.
 *
 * Every row is as wide as the header except the last, which may be cut short: a stored passage is a
 * slice of a file and can end in the middle of a row. A header has a letter in it and no empty or
 * sentence-long cell, and a comma table narrower than three columns needs a number somewhere, because
 * two lines of prose with one comma each are not a table.
 */
export function tableOf(text: string): ClaimTable | null {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+$/, "")).filter((l) => l.trim() !== "");
  if (lines.length < 2 || lines.length > 5000) return null;
  for (const delimiter of ["\t", "|", ","]) {
    if (!lines[0]!.includes(delimiter)) continue;
    // A Markdown table's rule under its header is not a row.
    const rows = lines.filter((line) => !(delimiter === "|" && /^\s*\|?\s*:?-{3,}/.test(line))).map((line) => splitRow(line, delimiter));
    const header = rows[0]!;
    const width = header.length;
    const body = rows.slice(1);
    if (width < 2 || body.length === 0) continue;
    if (!body.every((row, i) => row.length === width || (i === body.length - 1 && row.length < width))) continue;
    if (!header.some((cell) => /\p{L}/u.test(cell)) || header.some((cell) => cell === "" || cell.length > 48)) continue;
    // A column's name is not a clause. The store's own summary of a table, "new-stations.csv: a table,
    // 4 rows of 3 columns: station, flow_lps, conductivity_uScm.", split at its commas into a grid headed
    // "new-stations.csv: a table" and "4 rows of 3 columns: station".
    if (header.some((cell) => /:\s/.test(cell) || /\.$/.test(cell))) continue;
    if (delimiter === "," && width < 3 && !body.some((row) => row.some(isNumber))) continue;
    return { header, rows: body.map((row) => (row.length < width ? [...row, ...Array<string>(width - row.length).fill("")] : row)) };
  }
  return null;
}

/**
 * Every table in a statement: a workbook's sheets are stored one after another with a blank line
 * between them, each under its own header. Read as one, the second header broke the first table's
 * width and the whole passage was shown as a run-on line. Where the blocks are not all tables, the
 * statement is read as a single table, blank lines and all, as before.
 */
export function tablesOf(text: string): ClaimTable[] | null {
  const blocks = text.split(/\r?\n[ \t]*\r?\n/).filter((block) => block.trim() !== "");
  if (blocks.length > 1) {
    const tables = blocks.map(tableOf);
    if (tables.every((table): table is ClaimTable => table !== null)) return tables;
  }
  const one = tableOf(text);
  return one ? [one] : null;
}

/** A Surfer ASCII grid (`DSAA`, then columns and rows) or an Esri one (`ncols`, `nrows`). */
function gridOf(text: string): { columns: number; rows: number } | null {
  const surfer = /^\s*DSAA\s+(\d+)\s+(\d+)\b/.exec(text);
  if (surfer) return { columns: Number(surfer[1]), rows: Number(surfer[2]) };
  const head = text.slice(0, 400);
  const columns = /^\s*ncols\s+(\d+)\s*$/im.exec(head);
  const rows = /^\s*nrows\s+(\d+)\s*$/im.exec(head);
  return columns && rows ? { columns: Number(columns[1]), rows: Number(rows[1]) } : null;
}

/** A run of numbers and nothing else, such as the middle of a grid a file was cut into. */
function numbersOf(text: string): { count: number; min: number; max: number } | null {
  const tokens = text.replace(/…\s*$/, "").trim().split(/[\s,;]+/).filter(Boolean);
  if (tokens.length < 8) return null;
  const values = tokens.filter(isNumber).map(toNumber);
  if (values.length / tokens.length < 0.95) return null;
  let min = Infinity;
  let max = -Infinity;
  for (const value of values) { if (value < min) min = value; if (value > max) max = value; }
  return { count: values.length, min, max };
}

/**
 * A JSON document, whole or a slice of one.
 *
 * A passage is usually a slice — a file of 36,000 characters is stored in pieces — so it rarely parses.
 * The keys still say what it is about; the shallowest ones are the slice's own, and the deeper ones
 * are their contents. A graph node's label has its lines folded into one, which is read the same way.
 */
function jsonOf(text: string): { keys: string[]; items: number | null; whole: boolean } | null {
  const trimmed = text.replace(/…\s*$/, "").trim();
  if (/^[{[]/.test(trimmed)) {
    try {
      const value: unknown = JSON.parse(trimmed);
      if (Array.isArray(value)) return { keys: [], items: value.length, whole: true };
      if (value !== null && typeof value === "object") return { keys: Object.keys(value), items: null, whole: true };
    } catch {
      /* A slice of a longer document: read below. */
    }
  }
  const lines = trimmed.split(/\n/).filter((l) => l.trim() !== "");
  const KEY = /^(\s*)"((?:[^"\\]|\\.){1,80})"\s*:/;
  if (lines.length === 1) {
    if (!/^[{["]/.test(trimmed)) return null;
    const keys = [...trimmed.matchAll(/"((?:[^"\\]|\\.){1,80})"\s*:/g)].map((m) => m[1]!);
    return keys.length >= 2 ? { keys: [...new Set(keys)], items: null, whole: false } : null;
  }
  const shaped = lines.filter((l) =>
    KEY.test(l) || /^\s*[{}[\]],?\s*$/.test(l) || /^\s*"(?:[^"\\]|\\.)*",?\s*$/.test(l) ||
    /^\s*-?\d[\d.eE+-]*,?\s*$/.test(l) || /^\s*(?:true|false|null),?\s*$/.test(l)).length;
  const keyed = lines.map((l) => KEY.exec(l)).filter((m): m is RegExpExecArray => m !== null);
  if (keyed.length < 2 || shaped / lines.length < 0.8) return null;
  // The shallowest indent among the keys; `spanOf`, since a spread of every line's key throws on a large one.
  const depth = spanOf(keyed.map((m) => m[1]!.length))!.low;
  return { keys: [...new Set(keyed.filter((m) => m[1]!.length === depth).map((m) => m[2]!))], items: null, whole: false };
}

/** Source code: by the file's extension where it has one, and otherwise by how its lines read. */
function codeOf(text: string, source: string | null | undefined): { lines: number; language: string | null } | null {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  const extension = /\.([A-Za-z0-9]+)$/.exec(source ?? "")?.[1]?.toLowerCase();
  const language = extension ? CODE_EXTENSIONS[extension] ?? null : null;
  if (language) return { lines: lines.length, language };
  if (lines.length < 3) return null;
  return lines.filter((l) => CODE_LINE.test(l)).length / lines.length >= 0.5 ? { lines: lines.length, language: null } : null;
}

/**
 * A recognised page's most readable line: the first with two words or more, where at least half of
 * what is on it reads as words — letters only, three or more, and a vowel where the letters are Latin.
 */
export function readableLine(text: string): string | null {
  const word = (token: string): boolean => {
    const bare = token.replace(/^[("'“‘[]+|[)"'”’\].,:;!?…]+$/g, "");
    if (!/^\p{L}{3,}$/u.test(bare)) return false;
    return !/^[A-Za-z]+$/.test(bare) || /[aeiouyAEIOUY]/.test(bare);
  };
  for (const line of text.split(/\r?\n/)) {
    const tokens = line.trim().split(/\s+/).filter(Boolean);
    const words = tokens.filter(word).length;
    if (words >= 2 && words / tokens.length >= 0.5) return line.trim().length > 72 ? `${line.trim().slice(0, 71)}…` : line.trim();
  }
  return null;
}

export function shapeOf(text: string, hints: ShapeHints = {}): ClaimShape {
  const payload = hints.payload !== null && typeof hints.payload === "object" ? (hints.payload as Record<string, unknown>) : null;
  const sent = payload ? readTable(payload["table"]) : null;
  if (sent && sent.rows.length > 0) return { kind: "table", table: sent, tables: [sent] };
  const cut = /…\s*$/.test(text);
  if (hints.basis === "recognized") {
    return { kind: "recognised", lines: text.split(/\r?\n/).filter((l) => l.trim() !== "").length, best: readableLine(text), cut };
  }
  const grid = gridOf(text);
  if (grid) return { kind: "grid", ...grid };
  // A file whose extension says code is code, before its commas are mistaken for a table.
  const extension = /\.([A-Za-z0-9]+)$/.exec(hints.source ?? "")?.[1]?.toLowerCase();
  if (extension && CODE_EXTENSIONS[extension]) return { kind: "code", ...codeOf(text, hints.source)!, cut };
  const tables = tablesOf(text);
  if (tables) return { kind: "table", table: tables[0]!, tables };
  const json = jsonOf(text);
  if (json) return { kind: "json", ...json };
  const code = codeOf(text, hints.source);
  if (code) return { kind: "code", ...code, cut };
  const numbers = numbersOf(text);
  if (numbers) return { kind: "numbers", ...numbers, cut };
  return { kind: "prose" };
}

const shortNumber = (value: number): string =>
  Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(4)));

const listed = (items: readonly string[], most: number): string =>
  items.slice(0, most).join(", ") + (items.length > most ? ", …" : "");

/** The one line a shaped statement is said in; null for prose, which is shown as it was stored. */
export function summaryOf(shape: ClaimShape): string | null {
  switch (shape.kind) {
    case "prose": return null;
    case "grid": return t("info.shapeGrid", { columns: shape.columns, rows: shape.rows });
    case "numbers":
      return shape.cut ? t("info.shapeNumbersCut") : t("info.shapeNumbers", { count: shape.count, min: shortNumber(shape.min), max: shortNumber(shape.max) });
    case "table":
      return shape.tables.length > 1
        ? t("info.shapeTables", { count: shape.tables.length, rows: shape.tables.reduce((sum, table) => sum + table.rows.length, 0), columns: listed(shape.table.header, 4) })
        : t("info.shapeTable", { rows: shape.table.rows.length, columns: listed(shape.table.header, 5) });
    case "json":
      if (shape.items !== null) return t("info.shapeJsonList", { count: shape.items });
      return shape.whole ? t("info.shapeJsonObject", { keys: listed(shape.keys, 4) }) : t("info.shapeJsonPart", { keys: listed(shape.keys, 4) });
    case "code":
      if (shape.cut) return shape.language ? t("info.shapeCodeCutIn", { language: shape.language }) : t("info.shapeCodeCut");
      return shape.language ? t("info.shapeCodeIn", { lines: shape.lines, language: shape.language }) : t("info.shapeCode", { lines: shape.lines });
    case "recognised":
      if (shape.cut) return shape.best ? t("info.shapeRecognisedCut", { line: shape.best }) : t("info.shapeRecognisedCutUnread");
      return shape.best ? t("info.shapeRecognised", { lines: shape.lines, line: shape.best }) : t("info.shapeRecognisedUnread", { lines: shape.lines });
  }
}

/** A statement, read: its shape and the line to lead with, which is null when it is prose. */
export interface ReadClaim {
  shape: ClaimShape;
  line: string | null;
}

export function readClaim(text: string, hints: ShapeHints = {}): ReadClaim {
  const shape = shapeOf(text, hints);
  return { shape, line: summaryOf(shape) };
}

/** A table taken out of a claim, drawn small: the header, the first rows, and how many more there are. */
export function renderClaimTable(table: ClaimTable, most = 8): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "claim-table-wrap";
  const grid = document.createElement("table");
  grid.className = "claim-table";
  const head = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const name of table.header) {
    const cell = document.createElement("th");
    cell.setAttribute("scope", "col");
    cell.textContent = name;
    headRow.append(cell);
  }
  head.append(headRow);
  const body = document.createElement("tbody");
  for (const row of table.rows.slice(0, most)) {
    const line = document.createElement("tr");
    for (const value of row) {
      const cell = document.createElement("td");
      cell.textContent = value;
      line.append(cell);
    }
    body.append(line);
  }
  grid.append(head, body);
  wrap.append(grid);
  if (table.rows.length > most) {
    const more = document.createElement("p");
    more.className = "muted claim-table-more";
    more.textContent = t("info.shapeMoreRows", { count: table.rows.length - most });
    wrap.append(more);
  }
  return wrap;
}

/**
 * What goes under a shaped statement's line: its table, where it is one, and the stored text itself,
 * folded, for somebody who wants the values rather than their description. Nothing for prose.
 */
export function claimExtras(text: string, read: ReadClaim): HTMLElement[] {
  if (read.line === null) return [];
  const extras: HTMLElement[] = [];
  if (read.shape.kind === "table") for (const table of read.shape.tables) extras.push(renderClaimTable(table));
  const values = document.createElement("details");
  values.className = "claim-values";
  const label = document.createElement("summary");
  label.textContent = read.shape.kind === "code" || read.shape.kind === "recognised" ? t("info.showText") : t("info.showValues");
  const raw = document.createElement("pre");
  raw.textContent = text;
  values.append(label, raw);
  extras.push(values);
  return extras;
}
