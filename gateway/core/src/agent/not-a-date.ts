const NOT_A_DATE = /(?:WGS|NAD|GCS|ETRS|SAD|AGD|OSGB|EPSG|ITRF|NAVD|NGVD)[ _-]?(?:19|20)\d{2}(?!\d)/gi;

const UNITS = String.raw`ms|msecs?|milliseconds?|secs?|seconds?|mins?|minutes?|hrs?|hours?|m|meters?|metres?|km|kilomet(?:er|re)s?|cm|mm|µm|um|nm|ft|feet|foot|mi|miles?|hz|khz|mhz|m\/s|km\/s|ft\/s|bar|psi|kpa|mpa|gpa|pa|°[cf]?|deg|degrees?|kg|g\/cc|g\/cm3|bbl|mcf|samples?|rows?|traces?|wells?|picks?|points?|pixels?|px|dpi|mv|kw|mw|gw|db|%`;

const MEASURED = new RegExp(
  String.raw`(?<!\d)(?:19|20)\d{2}(?!\d)(?:\s*(?:[-–—]|to)\s*\d+(?:\.\d+)?)?(?=\s*(?:${UNITS})(?![a-z])|\s+s(?![a-z]))`,
  "gi",
);

const LABELLED = /(\b(?:depths?|elevations?|twt|tvd|tvdss|md|inlines?|crosslines?|xlines?|traces?|cdps?|shotpoints?)\b["']?\s*(?:[:=#]\s*)?)((?:19|20)\d{2})(?!\d)/gi;

export function withoutNonDates(text: string): string {
  const blank = (found: string): string => " ".repeat(found.length);
  return text
    .replace(NOT_A_DATE, blank)
    .replace(MEASURED, blank)
    .replace(LABELLED, (_all: string, label: string, year: string) => label + blank(year));
}

export type TextForm = "prose" | "data";

const DATA_FILES = new Set(["csv", "tsv", "tab", "psv", "xlsx", "xlsm", "xls", "ods", "json", "jsonl", "ndjson", "geojson", "las", "dbf", "dat", "xyz"]);

const valuesLine = (line: string): boolean => /[^\s,;][,;][^\s,;]/.test(line) && !/[,;]\s/.test(line);

function tableLine(line: string): boolean {
  return line.includes("\t") || (line.match(/\|/g)?.length ?? 0) >= 2 || valuesLine(line);
}

export function formOf(input: { text?: string | null; path?: string | null; basis?: string | null }): TextForm {

  if (input.basis === "recognized") return "data";
  const extension = /\.([a-z0-9]+)$/i.exec(input.path ?? "")?.[1]?.toLowerCase();
  if (extension !== undefined && DATA_FILES.has(extension)) return "data";
  const text = (input.text ?? "").trim();
  if (/^[[{]/.test(text) && /"[^"\n]*"\s*:/.test(text)) return "data";
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  return lines.length >= 2 && lines.filter(tableLine).length * 2 > lines.length ? "data" : "prose";
}

const DATED_BEFORE = /(?:\b(?:in|since|during|until|till|circa|ca\.|c\.|years?|yr|dated?|published|surveyed|acquired|recorded|revised|photorevised|compiled|printed|copyright|updated|edition|checked|taken|spring|summer|autumn|fall|winter|early|mid|late)["']?\s*[:=]?\s*|©\s*|\(c\)\s*|\bmid-)$/i;

const DATED_AFTER = /^(?:'?s\b|\s*(?:edition|surveys?|revision|census)\b)/i;

const NUMBER = String.raw`[-+−]?\d+(?:\.\d+)?%?`;
const JOIN = String.raw`(?:\s*[,;|\t]\s*|\s*[-–—]\s*|\s+to\s+|\s+)`;
const NUMBER_BEFORE = new RegExp(String.raw`(?<=^|[\s,;|\t(\[=:])(${NUMBER})${JOIN}$`);
const NUMBER_AFTER = new RegExp(String.raw`^${JOIN}(${NUMBER})(?=$|[\s,;|\t)\]%])`);

const valueLike = (n: string): boolean =>
  /[.%]|^[-+−]/.test(n) || (!/^(?:19|20)\d{2}$/.test(n) && n.replace(/\D/g, "").length >= 3);

function amongValues(before: string, after: string): boolean {
  let left = before;
  let right = after;
  for (let step = 0; step < 12; step += 1) {
    const found = NUMBER_BEFORE.exec(left);
    if (!found) break;
    if (valueLike(found[1]!)) return true;
    left = left.slice(0, found.index);
  }
  for (let step = 0; step < 12; step += 1) {
    const found = NUMBER_AFTER.exec(right);
    if (!found) break;
    if (valueLike(found[1]!)) return true;
    right = right.slice(found[0].length);
  }
  return false;
}

function tableCell(before: string, after: string): boolean {
  const line = `${before}0000${after}`;
  const delimiter = line.includes("\t") ? "\t" : (line.match(/\|/g)?.length ?? 0) >= 2 ? "|" : valuesLine(line) ? /[,;]/ : null;
  if (delimiter === null) return false;
  const left = before.split(delimiter);
  const right = after.split(delimiter);
  const empty = (cell: string | undefined): boolean => /^[\s"']*$/.test(cell ?? "");
  return (left.length > 1 || right.length > 1) && empty(left[left.length - 1]) && empty(right[0]);
}

const CONTEXT = 200;

export function bareYearIsDate(text: string, at: number, form: TextForm): boolean {
  const lineStart = text.lastIndexOf("\n", at - 1) + 1;
  const newline = text.indexOf("\n", at + 4);
  const lineEnd = newline < 0 ? text.length : newline;
  const before = text.slice(Math.max(lineStart, at - CONTEXT), at);
  const after = text.slice(at + 4, Math.min(lineEnd, at + 4 + CONTEXT));

  if (/^\.\d/.test(after) || /\d\.$/.test(before) || /(?:^|[\s(\[=:;,|])[-+−]$/.test(before)) return false;
  if (DATED_BEFORE.test(before) || DATED_AFTER.test(after)) return true;

  if (/"$/.test(before) && /^"\s*:/.test(after)) return true;
  if (form === "data") return false;
  if (tableCell(before, after)) return false;
  return !amongValues(before, after);
}
