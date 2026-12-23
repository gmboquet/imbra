import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";

export class AccuracyError extends Error {}

export interface Correction {
  wrong: string;
  right: string;
  seen: number;
  firstSeen: string;
  lastSeen: string;

  from: "person" | "decoded" | "roundtrip";
}

export interface PageAccuracy {

  characters: number;

  words: number;

  claimed?: number;
}

function distance<T>(a: readonly T[], b: readonly T[]): number {
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = new Array<number>(b.length + 1);
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + cost);
    }
    previous = row;
  }
  return previous[b.length]!;
}

export const COMPARISON_LIMIT = 20_000;

export function normalizeForComparison(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function wordsOf(text: string): string[] {
  return normalizeForComparison(text).split(" ").filter((w) => w !== "");
}

export function characterAccuracy(recognised: string, truth: string): number {
  const a = normalizeForComparison(recognised);
  const b = normalizeForComparison(truth);
  if (a.length > COMPARISON_LIMIT || b.length > COMPARISON_LIMIT) {
    throw new AccuracyError(
      `a page of ${Math.max(a.length, b.length)} characters is past the comparison limit`,
    );
  }
  if (b.length === 0) throw new AccuracyError("there is nothing to compare against");
  return Math.max(0, 1 - distance([...a], [...b]) / b.length);
}

export function pageAccuracy(recognised: string, truth: string, claimed?: number): PageAccuracy {
  const a = normalizeForComparison(recognised);
  const b = normalizeForComparison(truth);
  if (a.length > COMPARISON_LIMIT || b.length > COMPARISON_LIMIT) {
    throw new AccuracyError(
      `a page of ${Math.max(a.length, b.length)} characters is past the comparison limit`,
    );
  }
  if (b.length === 0) throw new AccuracyError("there is nothing to compare against");
  const characters = characterAccuracy(recognised, truth);
  const truthWords = wordsOf(truth);
  const seen = new Map<string, number>();
  for (const word of wordsOf(recognised)) seen.set(word, (seen.get(word) ?? 0) + 1);
  let matched = 0;
  for (const word of truthWords) {
    const left = seen.get(word) ?? 0;
    if (left > 0) {
      matched += 1;
      seen.set(word, left - 1);
    }
  }
  const round = (x: number): number => Math.round(x * 1000) / 1000;
  return {
    characters: round(characters),
    words: truthWords.length === 0 ? 0 : round(matched / truthWords.length),
    ...(claimed === undefined ? {} : { claimed: round(claimed) }),
  };
}

export function alignWords(
  recognised: readonly string[],
  truth: readonly string[],
): Array<{ was: string | null; should: string | null }> {
  const n = recognised.length;
  const m = truth.length;
  if (n * m > COMPARISON_LIMIT * 50) throw new AccuracyError("the pages are too long to align");
  const cost: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = 0; i <= n; i += 1) cost[i]![0] = i;
  for (let j = 0; j <= m; j += 1) cost[0]![j] = j;
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      const same = recognised[i - 1] === truth[j - 1] ? 0 : 1;
      cost[i]![j] = Math.min(cost[i - 1]![j]! + 1, cost[i]![j - 1]! + 1, cost[i - 1]![j - 1]! + same);
    }
  }
  const out: Array<{ was: string | null; should: string | null }> = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    const same = i > 0 && j > 0 && recognised[i - 1] === truth[j - 1];
    if (i > 0 && j > 0 && cost[i]![j] === cost[i - 1]![j - 1]! + (same ? 0 : 1)) {
      out.push({ was: recognised[i - 1]!, should: truth[j - 1]! });
      i -= 1;
      j -= 1;
    } else if (i > 0 && cost[i]![j] === cost[i - 1]![j]! + 1) {
      out.push({ was: recognised[i - 1]!, should: null });
      i -= 1;
    } else {
      out.push({ was: null, should: truth[j - 1]! });
      j -= 1;
    }
  }
  return out.reverse();
}

export const MISREAD_LIMIT = 0.5;

export function correctionsFrom(
  recognised: string,
  truth: string,
  from: Correction["from"],
  at: string,
): Correction[] {
  const found = new Map<string, Correction>();
  for (const step of alignWords(wordsOf(recognised), wordsOf(truth))) {

    if (step.was === null || step.should === null || step.was === step.should) continue;
    const span = Math.max(step.was.length, step.should.length);
    if (distance([...step.was], [...step.should]) > span * MISREAD_LIMIT) continue;
    const key = `${step.was} ${step.should}`;
    const prior = found.get(key);
    if (prior) prior.seen += 1;
    else found.set(key, { wrong: step.was, right: step.should, seen: 1, firstSeen: at, lastSeen: at, from });
  }
  return [...found.values()];
}

export function foldCorrections(rows: readonly Correction[]): Correction[] {
  const rank: Record<Correction["from"], number> = { person: 3, decoded: 2, roundtrip: 1 };
  const folded = new Map<string, Correction>();
  for (const row of rows) {
    const key = `${row.wrong} ${row.right}`;
    const prior = folded.get(key);
    if (!prior) {
      folded.set(key, { ...row });
      continue;
    }
    prior.seen += row.seen;
    if (row.firstSeen < prior.firstSeen) prior.firstSeen = row.firstSeen;
    if (row.lastSeen > prior.lastSeen) prior.lastSeen = row.lastSeen;
    if (rank[row.from] > rank[prior.from]) prior.from = row.from;
  }
  return [...folded.values()].sort((a, b) => b.seen - a.seen || a.wrong.localeCompare(b.wrong));
}

export function unambiguous(rows: readonly Correction[]): Correction[] {
  const byWrong = new Map<string, Correction[]>();
  for (const row of rows) byWrong.set(row.wrong, [...(byWrong.get(row.wrong) ?? []), row]);
  return rows.filter((row) => (byWrong.get(row.wrong) ?? []).length === 1);
}

export function applyCorrections(
  text: string,
  corrections: readonly Correction[],
  options: { minSeen?: number } = {},
): { text: string; applied: Array<{ wrong: string; right: string; times: number }> } {
  const minSeen = options.minSeen ?? 1;
  const table = new Map<string, string>();
  for (const row of unambiguous(corrections)) {
    if (row.seen >= minSeen) table.set(row.wrong, row.right);
  }
  if (table.size === 0) return { text, applied: [] };
  const counts = new Map<string, number>();

  const out = text.split(/(\s+)/).map((piece) => {
    const right = table.get(piece);
    if (right === undefined) return piece;
    counts.set(piece, (counts.get(piece) ?? 0) + 1);
    return right;
  });
  return {
    text: out.join(""),
    applied: [...counts.entries()].map(([wrong, times]) => ({ wrong, right: table.get(wrong)!, times })),
  };
}

export interface AnsweredPage {
  recognised: string;
  truth: string;
  claimed?: number;
}

export interface CorrectionVerdict {
  accepted: boolean;
  because: string;

  before: number;
  after: number;
  pages: number;

  keep: Correction[];
}

export const MINIMUM_PAGES = 3;

export function correctionGate(
  heldOut: readonly AnsweredPage[],
  corrections: readonly Correction[],
): CorrectionVerdict {
  const mean = (xs: readonly number[]): number =>
    xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
  const shown = (x: number): number => Math.round(x * 1000) / 1000;
  const baseline = heldOut.map((p) => characterAccuracy(p.recognised, p.truth));
  const before = mean(baseline);

  if (corrections.length === 0) {
    return {
      accepted: false,
      because: "there are no corrections to apply",
      before: shown(before),
      after: shown(before),
      pages: heldOut.length,
      keep: [],
    };
  }
  if (heldOut.length < MINIMUM_PAGES) {
    return {
      accepted: false,
      because:
        `held-out set is ${heldOut.length} page${heldOut.length === 1 ? "" : "s"}, below the minimum of ` +
        `${MINIMUM_PAGES} — a table measured on less than that has not been measured`,
      before: shown(before),
      after: shown(before),
      pages: heldOut.length,
      keep: [],
    };
  }

  const keep: Correction[] = [];
  for (const correction of unambiguous(corrections)) {
    let gain = 0;
    for (const [index, page] of heldOut.entries()) {
      const { text } = applyCorrections(page.recognised, [correction]);
      if (text === page.recognised) continue;
      gain += characterAccuracy(text, page.truth) - baseline[index]!;
    }
    if (gain > 0) keep.push(correction);
  }

  const after = mean(
    heldOut.map((p) => characterAccuracy(applyCorrections(p.recognised, keep).text, p.truth)),
  );
  if (keep.length === 0) {
    return {
      accepted: false,
      because: `none of the ${corrections.length} corrections helped on held-out pages`,
      before: shown(before),
      after: shown(before),
      pages: heldOut.length,
      keep: [],
    };
  }
  if (after <= before) {
    return {
      accepted: false,
      because: `the table would take accuracy from ${before} to ${after}`,
      before: shown(before),
      after: shown(after),
      pages: heldOut.length,
      keep: [],
    };
  }
  return {
    accepted: true,
    because:
      `${keep.length} of ${corrections.length} correction${corrections.length === 1 ? "" : "s"} raised ` +
      `character accuracy from ${before} to ${after} across ${heldOut.length} held-out pages`,
    before: shown(before),
    after: shown(after),
    pages: heldOut.length,
    keep,
  };
}

export function confidenceCalibration(pages: readonly AnsweredPage[]): {
  multiplier: number;
  pages: number;
  claimed: number;
  observed: number;
  because: string;
} {
  const measured = pages.filter((p) => typeof p.claimed === "number" && p.claimed > 0);
  const round = (x: number): number => Math.round(x * 1000) / 1000;
  if (measured.length === 0) {
    return {
      multiplier: 1,
      pages: 0,
      claimed: 0,
      observed: 0,
      because: "nothing has been measured, so the engine is taken at its word",
    };
  }
  const claimed = measured.reduce((a, p) => a + p.claimed!, 0) / measured.length;
  const observed =
    measured.reduce((a, p) => a + pageAccuracy(p.recognised, p.truth).characters, 0) / measured.length;

  const multiplier = round(Math.min(1, claimed === 0 ? 1 : observed / claimed));
  return {
    multiplier,
    pages: measured.length,
    claimed: round(claimed),
    observed: round(observed),
    because:
      `over ${measured.length} page${measured.length === 1 ? "" : "s"} the engine claimed ` +
      `${Math.round(claimed * 100)}% and got ${Math.round(observed * 100)}%`,
  };
}

export async function readCorrections(path: string): Promise<Correction[]> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const rows: Correction[] = [];
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const row = JSON.parse(line) as Partial<Correction>;
      if (typeof row.wrong !== "string" || typeof row.right !== "string" || row.wrong === "") continue;
      rows.push({
        wrong: row.wrong,
        right: row.right,
        seen: typeof row.seen === "number" && row.seen > 0 ? row.seen : 1,
        firstSeen: typeof row.firstSeen === "string" ? row.firstSeen : "",
        lastSeen: typeof row.lastSeen === "string" ? row.lastSeen : "",
        from: row.from === "person" || row.from === "decoded" ? row.from : "roundtrip",
      });
    } catch {

    }
  }
  return foldCorrections(rows);
}

export async function appendCorrections(path: string, rows: readonly Correction[]): Promise<void> {
  if (rows.length === 0) return;
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
}

export function renderCorrections(rows: readonly Correction[], verdict?: CorrectionVerdict): string | null {
  if (rows.length === 0) return null;
  const lines = [`The recogniser has learned ${rows.length} correction${rows.length === 1 ? "" : "s"}:`];
  for (const row of rows.slice(0, 20)) {
    lines.push(`  "${row.wrong}" reads as "${row.right}" (${row.seen} times, from ${row.from})`);
  }
  if (rows.length > 20) lines.push(`  and ${rows.length - 20} more`);
  if (verdict) {
    lines.push(verdict.accepted ? `Applied: ${verdict.because}.` : `Not applied: ${verdict.because}.`);
  }
  return lines.join("\n");
}

export interface CorrectedPage extends AnsweredPage {
  at: string;

  item: string;
}

export async function readAnsweredPages(path: string): Promise<CorrectedPage[]> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const rows: CorrectedPage[] = [];
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const row = JSON.parse(line) as Partial<CorrectedPage>;
      if (typeof row.recognised !== "string" || typeof row.truth !== "string") continue;
      if (row.recognised.trim() === "" || row.truth.trim() === "") continue;
      rows.push({
        recognised: row.recognised,
        truth: row.truth,
        at: typeof row.at === "string" ? row.at : "",
        item: typeof row.item === "string" ? row.item : "",
        ...(typeof row.claimed === "number" ? { claimed: row.claimed } : {}),
      });
    } catch {

    }
  }

  const newest = new Map<string, CorrectedPage>();
  for (const row of rows) {
    const key = row.item !== "" ? row.item : `${row.recognised} ${row.truth}`;
    const prior = newest.get(key);
    if (!prior || row.at >= prior.at) newest.set(key, row);
  }
  return [...newest.values()];
}

export async function appendAnsweredPages(path: string, rows: readonly CorrectedPage[]): Promise<void> {
  if (rows.length === 0) return;
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
}
