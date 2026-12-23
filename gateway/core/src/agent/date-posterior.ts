import { bareYearIsDate, withoutNonDates, type TextForm } from "./not-a-date.js";

export class DatePosteriorError extends Error {}

export type DateBasis =
  | "stated"
  | "named"
  | "context"
  | "filed";

export interface DateEvidence {
  basis: DateBasis;

  at: Date;

  spreadDays: number;

  quote: string;
}

export const WEIGHT: Record<DateBasis, number> = {
  stated: 1.0,
  named: 0.7,
  context: 0.4,
  filed: 0.15,
};

export interface Posterior {

  at: Date | null;

  earliest: Date | null;
  latest: Date | null;

  confidence: number;

  used: DateEvidence[];

  disagreed: DateEvidence[];
  because: string;
}

const DAY = 86_400_000;

export function posteriorDate(evidence: readonly DateEvidence[], now: Date = new Date()): Posterior {
  const usable = evidence.filter((e) => Number.isFinite(e.at.getTime()) && e.spreadDays > 0);
  if (usable.length === 0) {
    return {
      at: null, earliest: null, latest: null, confidence: 0, used: [], disagreed: [],

      because: "Nothing in this document, its name or its neighbours says when it applies.",
    };
  }

  const sane = usable.filter((e) => e.at.getTime() - e.spreadDays * DAY <= now.getTime() + 2 * DAY);
  const pool = sane.length > 0 ? sane : usable;

  let sumWeights = 0;
  let sumWeighted = 0;
  for (const e of pool) {

    const variance = e.spreadDays * e.spreadDays;
    const w = WEIGHT[e.basis] / variance;
    sumWeights += w;
    sumWeighted += w * e.at.getTime();
  }
  const mean = sumWeighted / sumWeights;

  const combinedDays = Math.sqrt(1 / sumWeights);
  const scatter = Math.sqrt(
    pool.reduce((sum, e) => {
      const w = WEIGHT[e.basis] / (e.spreadDays * e.spreadDays);
      return sum + w * ((e.at.getTime() - mean) / DAY) ** 2;
    }, 0) / sumWeights,
  );
  const spreadDays = Math.max(combinedDays, scatter, 0.5);

  const at = new Date(Math.round(mean));
  const ranked = [...pool].sort((a, b) => (WEIGHT[b.basis] / b.spreadDays ** 2) - (WEIGHT[a.basis] / a.spreadDays ** 2));

  const disagreed = pool.filter((e) => Math.abs(e.at.getTime() - mean) / DAY > Math.max(spreadDays * 2, e.spreadDays));

  return {
    at,
    earliest: new Date(Math.round(mean - spreadDays * DAY)),
    latest: new Date(Math.round(mean + spreadDays * DAY)),
    confidence: confidenceFrom(spreadDays, ranked, disagreed.length),
    used: ranked,
    disagreed,
    because: explain(at, spreadDays, ranked, disagreed),
  };
}

function confidenceFrom(spreadDays: number, ranked: readonly DateEvidence[], disagreements: number): number {
  const best = ranked[0];
  if (!best) return 0;
  const fromSpread = 1 / (1 + spreadDays / 30);
  const fromBasis = WEIGHT[best.basis];
  const penalty = 1 / (1 + disagreements);
  return Math.round(fromSpread * fromBasis * penalty * 1000) / 1000;
}

const iso = (date: Date): string => date.toISOString().slice(0, 10);

const SAYS: Record<DateBasis, string> = {
  stated: "written in the document",
  named: "in the filename",
  context: "from related items in the store",
  filed: "the file's own timestamp",
};

function explain(at: Date, spreadDays: number, ranked: readonly DateEvidence[], disagreed: readonly DateEvidence[]): string {
  const best = ranked[0]!;
  const parts = [
    `Probably ${iso(at)}, give or take ${spreadDays < 1 ? "a day" : `${Math.round(spreadDays)} days`}, mostly on ${SAYS[best.basis]}${best.quote ? ` ("${best.quote.slice(0, 60)}")` : ""}.`,
  ];
  if (ranked.length > 1) {
    parts.push(`${ranked.length} pieces of evidence were combined.`);
  }
  if (disagreed.length > 0) {

    parts.push(
      `${disagreed.length === 1 ? "One disagrees" : `${disagreed.length} disagree`}: ` +
      disagreed.map((e) => `${SAYS[e.basis]} says ${iso(e.at)}`).join(", ") + ".",
    );
  }
  if (best.basis === "filed") {
    parts.push("Nothing but the filesystem says when this is from, and a copied file carries today's timestamp — treat it as a hint.");
  }
  return parts.join(" ");
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

function day(year: number, month: number, date: number): Date {
  const at = new Date(Date.UTC(year, month, date));
  return at.getUTCFullYear() === year && at.getUTCMonth() === month && at.getUTCDate() === date ? at : new Date(Number.NaN);
}

const CAPITAL_MONTH = "Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?";

const YEARLESS = new RegExp(
  `\\b(?:(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${CAPITAL_MONTH})|(${CAPITAL_MONTH})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?)\\b(?:,?\\s+((?:19|20)\\d{2})\\b|(?![,.]?\\s*\\d))`,
  "g",
);

export function yearlessDates(
  text: string,
  options: { stated?: Date; reference?: Date; form?: TextForm | "name" } = {},
): Array<{ at: Date; quote: string; anchored: boolean }> {
  const matches = [...text.matchAll(YEARLESS)];
  if (matches.length === 0) return [];
  let anchor = options.stated;
  if (anchor === undefined) {
    const cleaned = withoutNonDates(text);

    const [first = "", ...rest] = cleaned.split("\n");
    const heading = rest.length > 0 && first.length <= 80 ? first : "";
    for (const m of heading.matchAll(/\b(19[89]\d|20[0-4]\d)\b/g)) {
      if (!bareYearIsDate(cleaned, m.index, options.form === "name" ? "prose" : options.form ?? "prose")) continue;
      anchor = new Date(Date.UTC(+m[1]!, 6, 1));
      break;
    }
  }
  const anchored = anchor !== undefined;
  anchor ??= options.reference;
  const known = anchor !== undefined && Number.isFinite(anchor.getTime()) ? anchor : undefined;
  const out: Array<{ at: Date; quote: string; anchored: boolean }> = [];
  for (const m of matches) {
    const date = Number(m[1] ?? m[4]);
    const name = (m[2] ?? m[3] ?? "").toLowerCase().slice(0, 3);
    const month = MONTHS.findIndex((each) => each.startsWith(name));
    if (month < 0 || date < 1 || date > 31) continue;
    if (m[5] !== undefined) {

      const written = day(Number(m[5]), month, date);
      if (Number.isFinite(written.getTime())) out.push({ at: written, quote: m[0]!, anchored: true });
      continue;
    }

    if (known === undefined) continue;
    const year = known.getUTCFullYear();
    const nearest = [year - 1, year, year + 1]
      .map((each) => day(each, month, date))
      .filter((at) => Number.isFinite(at.getTime()))
      .sort((x, y) => Math.abs(x.getTime() - known.getTime()) - Math.abs(y.getTime() - known.getTime()))[0];
    if (nearest) out.push({ at: nearest, quote: m[0]!, anchored });
  }
  return out;
}

export function datesIn(
  text: string,
  basis: DateBasis,

  form: TextForm | "name" = basis === "named" ? "name" : "prose",

  reference?: Date,
): DateEvidence[] {
  const found: DateEvidence[] = [];
  const seen = new Set<string>();
  const push = (at: Date, spreadDays: number, quote: string): void => {
    if (!Number.isFinite(at.getTime())) return;
    const key = `${at.toISOString()}|${spreadDays}`;
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ basis, at, spreadDays, quote: quote.trim() });
  };

  for (const m of text.matchAll(/\b(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?!\d)/g)) {
    push(day(+m[1]!, +m[2]! - 1, +m[3]!), 0.5, m[0]!);
  }

  for (const m of text.matchAll(/\b(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\b/g)) {
    push(day(+m[1]!, +m[2]! - 1, +m[3]!), 0.5, m[0]!);
  }

  for (const m of withoutNonDates(text).matchAll(/(?<!\d)((?:19|20)\d{2})-(0[1-9]|1[0-2])(?![\d-])/g)) {
    push(day(+m[1]!, +m[2]! - 1, 15), 15, m[0]!);
  }

  const month = MONTHS.map((m) => `${m.slice(0, 3)}[a-z]*`).join("|");
  for (const m of text.matchAll(new RegExp(`\\b(?:(\\d{1,2})\\s+)?(${month})\\.?,?\\s+(\\d{4})\\b`, "gi"))) {
    const index = MONTHS.findIndex((name) => name.startsWith(m[2]!.toLowerCase().slice(0, 3)));
    if (index < 0) continue;
    push(day(+m[3]!, index, m[1] ? +m[1] : 15), m[1] ? 0.5 : 15, m[0]!);
  }
  for (const m of text.matchAll(new RegExp(`\\b(${month})\\.?\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`, "gi"))) {
    const index = MONTHS.findIndex((name) => name.startsWith(m[1]!.toLowerCase().slice(0, 3)));
    if (index < 0) continue;
    push(day(+m[3]!, index, +m[2]!), 0.5, m[0]!);
  }

  for (const m of text.matchAll(/\bQ([1-4])\s*,?\s*(20\d{2})\b/gi)) {
    push(new Date(Date.UTC(+m[2]!, (+m[1]! - 1) * 3 + 1, 15)), 45, m[0]!);
  }

  if (basis !== "named") {
    const stated = found.find((e) => e.spreadDays <= 15)?.at;
    for (const each of yearlessDates(text, { ...(stated ? { stated } : {}), ...(reference ? { reference } : {}), form })) {
      push(each.at, each.anchored ? 0.5 : 30, each.quote);
    }
  }

  if (found.length === 0) {
    const cleaned = withoutNonDates(text);
    for (const m of cleaned.matchAll(/\b(19[89]\d|20[0-4]\d)\b/g)) {
      if (form !== "name" && !bareYearIsDate(cleaned, m.index, form)) continue;
      push(new Date(Date.UTC(+m[1]!, 6, 1)), 180, m[0]!);
    }
  }
  return found;
}

export function evidenceFor(input: {
  title?: string;
  body?: string;
  filename?: string;
  modifiedAt?: Date;

  neighbours?: readonly { at: Date; spreadDays?: number; quote?: string }[];

  form?: TextForm;

  now?: Date;
}): DateEvidence[] {
  const out: DateEvidence[] = [];
  const form = input.form ?? "prose";
  const reference = input.modifiedAt ?? input.now;
  if (input.title) out.push(...datesIn(input.title, "stated", form, reference));
  if (input.filename) out.push(...datesIn(input.filename, "named"));

  if (input.body) out.push(...datesIn(input.body, "context", form, reference).map((e) => ({ ...e, spreadDays: Math.max(e.spreadDays, 30) })));
  for (const n of input.neighbours ?? []) {
    out.push({ basis: "context", at: n.at, spreadDays: n.spreadDays ?? 30, quote: n.quote ?? "a related item" });
  }
  if (input.modifiedAt) {
    out.push({ basis: "filed", at: input.modifiedAt, spreadDays: 365, quote: "file timestamp" });
  }
  return out;
}
