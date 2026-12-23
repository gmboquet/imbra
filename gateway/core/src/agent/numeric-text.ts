const NUMERIC_TOKEN = /^[-+−]?\(?\d[\d,]*(?:\.\d+)?(?:[eE][-+]?\d+)?%?\)?$/;

export function numericToken(token: string): boolean {
  return NUMERIC_TOKEN.test(token);
}

export function numericLine(line: string): boolean {
  const tokens = line.trim().split(/[\s,;|]+/).filter(Boolean);
  if (tokens.length < 2) return false;
  const numbers = tokens.filter(numericToken);
  return numbers.length >= 2 && numbers.length / tokens.length >= 0.6;
}

export function isMostlyNumeric(text: string): boolean {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  if (lines.length < 5) return false;
  return lines.filter(numericLine).length / lines.length >= 0.6;
}

export type TableDelimiter = "," | "\t" | ";" | "|" | " ";

export interface TextTable {
  delimiter: TableDelimiter;

  above: string[];

  header: string[] | null;

  rows: Array<{ line: number; cells: string[]; text?: string }>;

  width: number;

  others?: number;
}

export function cellsOf(line: string, delimiter: TableDelimiter): string[] {
  if (delimiter === " ") return line.trim().split(/\s+/);
  if (delimiter === "\t") return line.split("\t").map((cell) => cell.trim());
  if (delimiter === "|") return line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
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

const RULE = /^[\s|+:=-]*$/;

const LINES_ABOVE = { declared: 20, otherwise: 5 };

const LINES_SAMPLED = 2_000;

export function cellValue(cell: string, delimiter: TableDelimiter): number {
  const plain = cell.replace("−", "-");
  return Number(delimiter === ";" && /^[-+]?\d+,\d+$/.test(plain) ? plain.replace(",", ".") : plain.replace(/,/g, ""));
}

function numericColumn(rows: ReadonlyArray<{ cells: string[] }>, column: number): boolean {
  const filled = rows.map((row) => row.cells[column] ?? "").filter((cell) => cell !== "");
  return filled.length > 0 && filled.filter(numericToken).length / filled.length >= 0.6;
}

const YEAR = /^(?:1[89]|20)\d\d$/;

function namesColumns(cells: readonly string[], below: ReadonlyArray<{ cells: string[] }> = []): boolean {
  if (!cells.some((cell) => cell !== "") || !cells.every((cell) => cell.length <= 80)) return false;
  if (cells.every((cell) => !numericToken(cell))) return true;
  const years = cells.map((cell, column) => ({ cell, column })).filter(({ cell }) => numericToken(cell));
  if (years.length < 2 || !years.every(({ cell }) => YEAR.test(cell)) || !cells.some((cell) => cell !== "" && !numericToken(cell))) return false;
  const values = years.map(({ cell }) => Number(cell));
  const rising = values.every((value, i) => i === 0 || value > values[i - 1]!);
  const falling = values.every((value, i) => i === 0 || value < values[i - 1]!);
  if (!rising && !falling) return false;
  return years.some(({ column }) => below.some((row) => {
    const cell = row.cells[column] ?? "";
    return cell !== "" && numericToken(cell) && !YEAR.test(cell);
  }));
}

export function tableIn(text: string, declared = false): TextTable | null {
  const lines: Array<{ line: number; text: string }> = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trimEnd();
    if (line.trim() !== "" && !RULE.test(line)) lines.push({ line: index + 1, text: line });
  });
  if (lines.length < 2) return null;
  const sample = lines.slice(0, LINES_SAMPLED);
  let best: { delimiter: TableDelimiter; width: number; start: number; score: number } | null = null;
  for (const delimiter of [",", "\t", ";", "|", " "] as const) {
    const split = sample.map((line) => cellsOf(line.text, delimiter));
    const tally = new Map<number, number>();
    for (const cells of split) if (cells.length >= 2) tally.set(cells.length, (tally.get(cells.length) ?? 0) + 1);

    for (const [width] of [...tally.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0]).slice(0, 5)) {
      const start = split.findIndex((cells) => cells.length === width);
      if (start > (declared ? LINES_ABOVE.declared : LINES_ABOVE.otherwise)) continue;
      const body = split.slice(start);
      const fitting = body.filter((cells) => cells.length === width);
      if (fitting.length < 2 || body.length - fitting.length > Math.max(1, Math.floor(body.length / 10))) continue;
      const joined = fitting.filter((cells) => cells.some((cell) => /\d\s+[-+−]?\.?\d/.test(cell))).length;
      if (delimiter !== " " && joined * 5 >= fitting.length) continue;
      if (delimiter === " " && fitting.filter((cells) => numericLine(cells.join(" "))).length < fitting.length * 0.6) continue;
      const score = fitting.length * width;
      if (best === null || score > best.score) best = { delimiter, width, start, score };
    }
  }
  if (best === null) return numbersIn(lines);
  const { delimiter, width, start } = best;
  const above = lines.slice(0, start).map((line) => line.text.trim());
  const cut = lines.slice(start).map((line) => ({ line: line.line, cells: cellsOf(line.text, delimiter), text: line.text }));
  const fitting = cut.filter((row) => row.cells.length === width);
  let header: string[] | null;
  let rows: typeof fitting;
  if (delimiter === " ") {

    const first = fitting.findIndex((row) => numericLine(row.text));
    const lead = fitting.slice(0, first);
    const last = lead[lead.length - 1];
    header = last && namesColumns(last.cells) && !last.cells.some((cell) => FUNCTION_WORD.test(cell)) ? last.cells : null;
    above.push(...(header ? lead.slice(0, -1) : lead).map((row) => row.text.trim()));
    rows = fitting.slice(first).filter((row) => numericLine(row.text));
  } else {
    header = namesColumns(fitting[0]!.cells, fitting.slice(1)) ? fitting[0]!.cells : null;
    rows = header ? fitting.slice(1) : fitting;
  }
  if (rows.length === 0) return null;
  const numbers = Array.from({ length: width }, (_, column) => numericColumn(rows, column));
  if (!declared && !numbers.some(Boolean)) return null;
  const others = cut.length - rows.length - (header ? 1 : 0) - (delimiter === " " ? above.length - start : 0);
  return { delimiter, above, header, rows, width, ...(others > 0 ? { others } : {}) };
}

const FUNCTION_WORD = /^(?:the|of|a|an|and|or|in|on|for|to|with|at|by|from|is|are|was|were|this|that)$/i;

function numbersIn(lines: ReadonlyArray<{ line: number; text: string }>): TextTable | null {
  if (!isMostlyNumeric(lines.map((line) => line.text).join("\n"))) return null;
  const numeric = lines.filter((line) => numericLine(line.text));
  const tally = new Map<number, number>();
  for (const line of numeric) {
    const width = cellsOf(line.text, " ").length;
    tally.set(width, (tally.get(width) ?? 0) + 1);
  }
  const width = [...tally.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]![0];
  const rows = numeric.filter((line) => cellsOf(line.text, " ").length === width)
    .map((line) => ({ line: line.line, cells: cellsOf(line.text, " "), text: line.text }));
  const first = numeric[0]!.line;

  const above = lines.filter((line) => line.line < first).slice(-LINES_ABOVE.declared).map((line) => line.text.trim());
  return { delimiter: " ", above, header: null, rows, width, others: numeric.length - rows.length };
}

export function tableOfGrid(cells: readonly string[][]): TextTable | null {
  const used = new Set<number>();
  for (const row of cells) row.forEach((cell, column) => { if (cell.trim() !== "") used.add(column); });
  const columns = [...used].sort((a, b) => a - b);
  if (columns.length < 2) return null;
  const filled = cells
    .map((row, index) => ({ line: index + 1, cells: columns.map((column) => (row[column] ?? "").trim()) }))
    .filter((row) => row.cells.some((cell) => cell !== ""));
  const start = filled.findIndex((row) => row.cells.filter((cell) => cell !== "").length * 2 >= columns.length);
  if (start < 0) return null;
  const above = filled.slice(0, start).map((row) => row.cells.filter((cell) => cell !== "").join(" "));
  const header = namesColumns(filled[start]!.cells, filled.slice(start + 1)) ? filled[start]!.cells : null;
  const rows = filled.slice(header ? start + 1 : start);
  if (rows.length === 0) return null;
  return { delimiter: "\t", above, header, rows, width: columns.length };
}

export interface AsciiGrid {
  format: "Surfer ASCII grid (DSAA)" | "ESRI ASCII grid";
  columns: number;
  rows: number;

  x: { from: number; to: number; step: number };
  y: { from: number; to: number; step: number };

  stated?: { low: number; high: number };

  values: { low: number; high: number } | null;

  nodes: number;
  blank: number;
  blankMarker?: string;
}

const SURFER_BLANK = 1.70141e38;

const plain = (value: number): number => Number(value.toPrecision(6));

export function gridIn(text: string): AsciiGrid | null {
  const head = text.slice(0, 4_096).trimStart();
  const scan = (from: number, blankIf: (token: string, value: number) => boolean) => {
    let nodes = 0, blank = 0, low = Infinity, high = -Infinity;
    const token = /\S+/g;
    token.lastIndex = from;
    for (let match = token.exec(text); match !== null; match = token.exec(text)) {
      const value = Number(match[0]);
      if (!Number.isFinite(value)) return null;
      nodes += 1;
      if (blankIf(match[0], value)) { blank += 1; continue; }
      if (value < low) low = value;
      if (value > high) high = value;
    }
    return { nodes, blank, values: Number.isFinite(low) ? { low, high } : null };
  };
  if (/^DSAA\s/.test(head)) {
    const header = /^\s*DSAA\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)/.exec(text);
    if (header === null) return null;
    const [columns, rows, xlo, xhi, ylo, yhi, zlo, zhi] = header.slice(1).map(Number) as [number, number, number, number, number, number, number, number];
    if (![columns, rows, xlo, xhi, ylo, yhi, zlo, zhi].every(Number.isFinite) || !Number.isInteger(columns) || !Number.isInteger(rows) || columns < 1 || rows < 1) return null;
    const read = scan(header[0].length, (_, value) => Math.abs(value) >= SURFER_BLANK);
    if (read === null) return null;
    return {
      format: "Surfer ASCII grid (DSAA)",
      columns, rows,
      x: { from: xlo, to: xhi, step: columns > 1 ? plain((xhi - xlo) / (columns - 1)) : 0 },
      y: { from: ylo, to: yhi, step: rows > 1 ? plain((yhi - ylo) / (rows - 1)) : 0 },
      stated: { low: zlo, high: zhi },
      ...read,
      blankMarker: "1.70141e+38",
    };
  }
  if (!/^ncols\s/i.test(head)) return null;
  const fields = new Map<string, string>();
  const line = /^[ \t]*([A-Za-z_]+)[ \t]+(\S+)[ \t]*\r?\n/gm;

  let end = text.lastIndexOf("\n", text.length - text.trimStart().length) + 1;
  line.lastIndex = end;
  for (let match = line.exec(text); match !== null && match.index === end; match = line.exec(text)) {
    fields.set(match[1]!.toLowerCase(), match[2]!);
    end = line.lastIndex;
  }
  const number = (...names: string[]): number | undefined => {
    for (const name of names) {
      const value = Number(fields.get(name));
      if (fields.has(name) && Number.isFinite(value)) return value;
    }
    return undefined;
  };
  const columns = number("ncols"), rows = number("nrows");
  const x = number("xllcorner", "xllcenter"), y = number("yllcorner", "yllcenter");
  const dx = number("cellsize", "dx"), dy = number("cellsize", "dy");
  if (columns === undefined || rows === undefined || x === undefined || y === undefined || dx === undefined || dy === undefined) return null;
  if (!Number.isInteger(columns) || !Number.isInteger(rows) || columns < 1 || rows < 1) return null;

  const centred = fields.has("xllcenter");
  const marker = fields.get("nodata_value");
  const read = scan(end, (token, value) => marker !== undefined && (token === marker || value === Number(marker)));
  if (read === null) return null;
  return {
    format: "ESRI ASCII grid",
    columns, rows,
    x: { from: x, to: plain(x + (centred ? columns - 1 : columns) * dx), step: dx },
    y: { from: y, to: plain(y + (centred ? rows - 1 : rows) * dy), step: dy },
    ...read,
    ...(marker !== undefined ? { blankMarker: marker } : {}),
  };
}
