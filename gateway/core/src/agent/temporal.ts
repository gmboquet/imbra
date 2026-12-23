import { evidenceFor, posteriorDate, yearlessDates } from "./date-posterior.js";
import { bareYearIsDate, formOf, withoutNonDates, type TextForm } from "./not-a-date.js";

export class TemporalError extends Error {}

export type TimeBasis = "stated" | "named" | "filed" | "none";

export interface ValidTime {

  from: string | null;
  to: string | null;
  basis: TimeBasis;

  evidence: string | null;

  ambiguous: boolean;
}

export const NO_TIME: ValidTime = { from: null, to: null, basis: "none", evidence: null, ambiguous: false };

const YEAR = /(?<!\d)(19|20)\d{2}(?!\d)/g;

const MONTHS = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];

const ISO_DATE = /(?<!\d)((?:19|20)\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?!\d)/g;

const YEAR_MONTH = /(?<!\d)((?:19|20)\d{2})-(0[1-9]|1[0-2])(?![\d-])/g;
const MONTH_YEAR = new RegExp(`\\b(${MONTHS.join("|")})\\.?\\s+((?:19|20)\\d{2})(?!\\d)`, "gi");
const DAY_MONTH_YEAR = new RegExp(`\\b(\\d{1,2})\\s+(${MONTHS.join("|")})\\.?\\s+((?:19|20)\\d{2})(?!\\d)`, "gi");
const QUARTER = /\bQ([1-4])\s*((?:19|20)\d{2})(?!\d)/gi;

const pad = (n: number): string => String(n).padStart(2, "0");
const startOfYear = (year: number): string => `${year}-01-01`;
const endOfYear = (year: number): string => `${year}-12-31`;
const endOfMonth = (year: number, month: number): string =>
  `${year}-${pad(month)}-${pad(new Date(Date.UTC(year, month, 0)).getUTCDate())}`;

interface Found {
  from: string;
  to: string;
  evidence: string;
}

type Reading = TextForm | "name";

function datesIn(text: string, form: Reading, reference?: Date): Found[] {

  const cleaned = withoutNonDates(text);
  const found: Found[] = [];
  const claimed = new Set<number>();

  const take = (match: RegExpExecArray, from: string, to: string): void => {
    for (let i = match.index; i < match.index + match[0].length; i += 1) claimed.add(i);
    found.push({ from, to, evidence: match[0].trim() });
  };

  for (const match of cleaned.matchAll(ISO_DATE)) {
    const [, y, m, d] = match;
    take(match as RegExpExecArray, `${y}-${m}-${d}`, `${y}-${m}-${d}`);
  }
  for (const match of cleaned.matchAll(YEAR_MONTH)) {
    if (claimed.has(match.index)) continue;
    const year = Number(match[1]);
    const month = Number(match[2]);
    take(match as RegExpExecArray, `${year}-${pad(month)}-01`, endOfMonth(year, month));
  }
  for (const match of cleaned.matchAll(DAY_MONTH_YEAR)) {
    if (claimed.has(match.index)) continue;
    const day = Number(match[1]);
    const month = MONTHS.indexOf(match[2]!.toLowerCase()) + 1;
    const year = Number(match[3]);
    if (day < 1 || day > 31) continue;
    take(match as RegExpExecArray, `${year}-${pad(month)}-${pad(day)}`, `${year}-${pad(month)}-${pad(day)}`);
  }
  for (const match of cleaned.matchAll(MONTH_YEAR)) {
    if (claimed.has(match.index)) continue;
    const month = MONTHS.indexOf(match[1]!.toLowerCase()) + 1;
    const year = Number(match[2]);
    take(match as RegExpExecArray, `${year}-${pad(month)}-01`, endOfMonth(year, month));
  }
  for (const match of cleaned.matchAll(QUARTER)) {
    if (claimed.has(match.index)) continue;
    const quarter = Number(match[1]);
    const year = Number(match[2]);
    const first = (quarter - 1) * 3 + 1;
    take(match as RegExpExecArray, `${year}-${pad(first)}-01`, endOfMonth(year, first + 2));
  }

  if (form !== "name") {
    const stated = found[0] ? new Date(`${found[0].from}T00:00:00Z`) : undefined;
    for (const each of yearlessDates(cleaned, { ...(stated ? { stated } : {}), ...(reference ? { reference } : {}), form })) {
      const at = each.at.toISOString().slice(0, 10);
      found.push({ from: at, to: at, evidence: each.quote });
    }
  }
  for (const match of cleaned.matchAll(YEAR)) {
    if (claimed.has(match.index)) continue;

    if (form !== "name" && !bareYearIsDate(cleaned, match.index, form)) continue;
    const year = Number(match[0]);
    take(match as RegExpExecArray, startOfYear(year), endOfYear(year));
  }
  return found;
}

function span(found: readonly Found[], basis: TimeBasis): ValidTime {
  if (found.length === 0) return NO_TIME;
  const sorted = [...found].sort((a, b) => a.from.localeCompare(b.from));
  const from = sorted[0]!.from;
  const to = sorted.reduce((latest, f) => (f.to > latest ? f.to : latest), sorted[0]!.to);
  const distinct = new Set(found.map((f) => `${f.from}/${f.to}`));
  return {
    from,
    to,
    basis,

    evidence: [...new Set(found.map((f) => f.evidence))].join(", "),
    ambiguous: distinct.size > 1,
  };
}

export interface TemporalInput {

  text?: string | null;

  path?: string | null;

  fileModified?: string | null;

  basis?: string | null;
}

export interface DatedTime extends ValidTime {

  confidence: number;

  because: string;
}

export function posteriorTimeOf(input: TemporalInput, now: Date = new Date()): DatedTime {
  const name = (input.path ?? "").split("/").pop() ?? "";
  const modified = (input.fileModified ?? "").trim();

  const evidence = evidenceFor({
    ...(input.text ? { title: input.text } : {}),
    ...(name ? { filename: name } : {}),
    ...(/^\d{4}-\d{2}-\d{2}/.test(modified) ? { modifiedAt: new Date(modified) } : {}),
    form: formOf(input),
    now,
  });
  const found = posteriorDate(evidence, now);
  if (found.at === null) return { ...NO_TIME, confidence: 0, because: found.because };

  const best = found.used[0]!;
  const day = (d: Date): string => d.toISOString().slice(0, 10);

  const toTheDay = found.earliest !== null && found.latest !== null && found.latest.getTime() - found.earliest.getTime() <= 86_400_000;
  return {
    from: day(toTheDay ? found.at : found.earliest ?? found.at),
    to: day(toTheDay ? found.at : found.latest ?? found.at),

    basis: best.basis === "context" ? "stated" : best.basis,
    evidence: best.quote || null,

    ambiguous: found.disagreed.length > 0,
    confidence: found.confidence,
    because: found.because,
  };
}

export function validTimeOf(input: TemporalInput): ValidTime {
  const modified = (input.fileModified ?? "").trim();
  const reference = /^\d{4}-\d{2}-\d{2}/.test(modified) ? new Date(modified) : undefined;
  const stated = span(datesIn(input.text ?? "", formOf(input), reference), "stated");
  if (stated.basis !== "none") return stated;

  const name = (input.path ?? "").split("/").pop() ?? "";
  const named = span(datesIn(name, "name"), "named");
  if (named.basis !== "none") return named;

  const filed = (input.fileModified ?? "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(filed)) {
    const day = filed.slice(0, 10);
    return {
      from: day,
      to: day,
      basis: "filed",

      evidence: `file last modified ${day}`,
      ambiguous: false,
    };
  }
  return NO_TIME;
}

export const BASIS_WEIGHT: Record<TimeBasis, number> = { stated: 3, named: 2, filed: 1, none: 0 };

export function covers(time: ValidTime, instant: string): boolean {
  if (time.basis === "none") return false;
  const at = instant.slice(0, 10);
  if (time.from !== null && at < time.from) return false;
  if (time.to !== null && at > time.to) return false;
  return true;
}

export function overlaps(time: ValidTime, from: string | null, to: string | null): boolean {
  if (time.basis === "none") return false;
  const wantFrom = from?.slice(0, 10) ?? null;
  const wantTo = to?.slice(0, 10) ?? null;
  if (wantTo !== null && time.from !== null && time.from > wantTo) return false;
  if (wantFrom !== null && time.to !== null && time.to < wantFrom) return false;
  return true;
}

export function laterFirst(a: ValidTime, b: ValidTime): number {
  const byEnd = (b.to ?? b.from ?? "").localeCompare(a.to ?? a.from ?? "");
  if (byEnd !== 0) return byEnd;
  return BASIS_WEIGHT[b.basis] - BASIS_WEIGHT[a.basis];
}

export function timeInWords(time: ValidTime): string {
  if (time.basis === "none") return "Nothing says when this applies.";
  const range = time.from === time.to
    ? time.from ?? "an open period"
    : `${time.from ?? "any time"} to ${time.to ?? "now"}`;
  const how: Record<Exclude<TimeBasis, "none">, string> = {
    stated: "said so in the text",
    named: "from the file's name, which is a convention rather than a statement",
    filed: "the file's modification time, which says nothing about the content — a copy carries today's",
  };
  return `About ${range} — ${how[time.basis as Exclude<TimeBasis, "none">]}` +
    `${time.ambiguous ? ". Several different dates appear, so this spans them rather than picking one" : ""}` +
    `${time.evidence === null ? "" : ` (${time.evidence})`}.`;
}
