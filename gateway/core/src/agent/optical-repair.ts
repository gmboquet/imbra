import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";

import { alignWords, wordsOf } from "./optical-accuracy.js";

export class RepairError extends Error {}

export interface Confusion {

  from: string;

  to: string;
  seen: number;
}

function alignChars(was: string, should: string): Array<{ from: string; to: string }> {
  const a = [...was];
  const b = [...should];
  const cost: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 0; i <= a.length; i += 1) cost[i]![0] = i;
  for (let j = 0; j <= b.length; j += 1) cost[0]![j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const same = a[i - 1] === b[j - 1] ? 0 : 1;
      cost[i]![j] = Math.min(cost[i - 1]![j]! + 1, cost[i]![j - 1]! + 1, cost[i - 1]![j - 1]! + same);
    }
  }
  const steps: Array<{ from: string; to: string }> = [];
  let i = a.length;
  let j = b.length;
  while (i > 0 || j > 0) {
    const same = i > 0 && j > 0 && a[i - 1] === b[j - 1];
    if (i > 0 && j > 0 && cost[i]![j] === cost[i - 1]![j - 1]! + (same ? 0 : 1)) {
      if (!same) steps.push({ from: a[i - 1]!, to: b[j - 1]! });
      i -= 1;
      j -= 1;
    } else if (i > 0 && cost[i]![j] === cost[i - 1]![j]! + 1) {
      steps.push({ from: a[i - 1]!, to: "" });
      i -= 1;
    } else {
      steps.push({ from: "", to: b[j - 1]! });
      j -= 1;
    }
  }
  return steps.reverse();
}

export function confusionsFrom(recognised: string, truth: string): Confusion[] {
  const found = new Map<string, Confusion>();
  for (const step of alignWords(wordsOf(recognised), wordsOf(truth))) {
    if (step.was === null || step.should === null || step.was === step.should) continue;

    if (Math.abs(step.was.length - step.should.length) > 2) continue;
    const edits = alignChars(step.was, step.should);
    if (edits.length > 3) continue;
    for (const edit of edits) {
      if (edit.from === edit.to) continue;
      const key = `${edit.from}>${edit.to}`;
      const prior = found.get(key);
      if (prior) prior.seen += 1;
      else found.set(key, { from: edit.from, to: edit.to, seen: 1 });
    }
  }
  return [...found.values()];
}

export function foldConfusions(rows: readonly Confusion[]): Confusion[] {
  const folded = new Map<string, Confusion>();
  for (const row of rows) {
    const key = `${row.from}>${row.to}`;
    const prior = folded.get(key);
    if (prior) prior.seen += row.seen;
    else folded.set(key, { ...row });
  }
  return [...folded.values()].sort((a, b) => b.seen - a.seen || a.from.localeCompare(b.from));
}

export const SHORTEST_WORD = 3;

export function vocabularyFrom(texts: Iterable<string>): Set<string> {
  const words = new Set<string>();
  for (const text of texts) {
    for (const raw of text.split(/[^A-Za-z'-]+/)) {
      const word = trimEdges(raw).toLowerCase();

      if (word.length >= SHORTEST_WORD) words.add(word);
    }
  }
  return words;
}

function trimEdges(word: string): string {
  return word.replace(/^[^A-Za-z0-9]+/, "").replace(/[^A-Za-z0-9]+$/, "");
}

export interface RepairOptions {

  depth?: number;

  table?: number;

  minSeen?: number;
}

const DEFAULTS = { depth: 2, table: 40, minSeen: 2 } as const;

export const EVIDENCE = 4;

export function repairWord(
  word: string,
  confusions: readonly Confusion[],
  vocabulary: ReadonlySet<string>,
  options: RepairOptions = {},
): string | null {
  const depth = options.depth ?? DEFAULTS.depth;
  const minSeen = options.minSeen ?? DEFAULTS.minSeen;
  const table = confusions
    .filter((c) => c.seen >= minSeen && (c.from !== "" || c.to !== ""))
    .slice(0, options.table ?? DEFAULTS.table);
  if (table.length === 0) return null;

  const lead = word.match(/^[^A-Za-z0-9]+/)?.[0] ?? "";
  const tail = word.match(/[^A-Za-z0-9]+$/)?.[0] ?? "";
  const core = trimEdges(word);
  if (vocabulary.has(core.toLowerCase())) return null;

  if (core.length - 1 < EVIDENCE) return null;

  let frontier = new Set<string>([core.toLowerCase()]);
  const seen = new Set<string>(frontier);

  const affordable = Math.min(depth, core.length - EVIDENCE);
  for (let step = 0; step < affordable; step += 1) {
    const next = new Set<string>();
    for (const candidate of frontier) {
      for (const confusion of table) {
        for (const variant of applyOnce(candidate, confusion)) {
          if (seen.has(variant)) continue;
          seen.add(variant);
          next.add(variant);
        }
      }
    }

    const hits = [...next].filter((c) => vocabulary.has(c));
    if (hits.length === 1) return lead + matchCase(core, hits[0]!) + tail;
    if (hits.length > 1) return null;
    frontier = next;

    if (frontier.size > 5_000) break;
  }
  return null;
}

function applyOnce(word: string, confusion: Confusion): string[] {
  const out: string[] = [];
  if (confusion.from === "") {

    for (let i = 0; i <= word.length; i += 1) out.push(word.slice(0, i) + confusion.to + word.slice(i));
    return out;
  }
  let at = word.indexOf(confusion.from);
  while (at !== -1) {
    out.push(word.slice(0, at) + confusion.to + word.slice(at + confusion.from.length));
    at = word.indexOf(confusion.from, at + 1);
  }
  return out;
}

function matchCase(original: string, repaired: string): string {
  if (original === original.toUpperCase() && /[A-Z]/.test(original)) return repaired.toUpperCase();
  if (/^[A-Z]/.test(original)) return repaired.charAt(0).toUpperCase() + repaired.slice(1);
  return repaired;
}

function looksSplit(words: readonly string[], at: number, vocabulary: ReadonlySet<string>): boolean {
  const known = (index: number): boolean | null => {
    const word = words[index];
    if (word === undefined) return null;
    const core = trimEdges(word).toLowerCase();
    if (core === "") return null;

    if (core.length < SHORTEST_WORD) return null;
    return vocabulary.has(core);
  };
  return known(at - 1) === false || known(at + 1) === false;
}

export function repairText(
  text: string,
  confusions: readonly Confusion[],
  vocabulary: ReadonlySet<string>,
  options: RepairOptions = {},
): { text: string; applied: Array<{ was: string; now: string }> } {
  const applied: Array<{ was: string; now: string }> = [];

  const pieces = text.split(/(\s+)/);
  const words = pieces.filter((_, i) => i % 2 === 0);
  const out = pieces.map((piece, i) => {
    if (i % 2 === 1 || piece.trim() === "") return piece;
    if (looksSplit(words, i / 2, vocabulary)) return piece;
    const fixed = repairWord(piece, confusions, vocabulary, options);
    if (fixed === null || fixed === piece) return piece;
    applied.push({ was: piece, now: fixed });
    return fixed;
  });
  return { text: out.join(""), applied };
}

export interface RepairVerdict {
  accepted: boolean;
  because: string;
  before: number;
  after: number;
  pages: number;

  changed: number;

  fixed: number;
  broke: number;
}

export const MINIMUM_PAGES = 3;

export function repairGate(
  heldOut: readonly { recognised: string; truth: string }[],
  confusions: readonly Confusion[],
  vocabulary: ReadonlySet<string>,
  options: RepairOptions = {},
): RepairVerdict {
  const accuracy = (a: string, b: string): number => charAccuracy(a, b);
  const before = mean(heldOut.map((p) => accuracy(p.recognised, p.truth)));
  if (confusions.length === 0) {
    return { accepted: false, because: "nothing has been learned yet", before: shown(before), after: shown(before), pages: heldOut.length, changed: 0, fixed: 0, broke: 0 };
  }
  if (heldOut.length < MINIMUM_PAGES) {
    return {
      accepted: false,
      because:
        `held-out set is ${heldOut.length} page${heldOut.length === 1 ? "" : "s"}, below the minimum of ` +
        `${MINIMUM_PAGES}`,
      before: shown(before), after: shown(before), pages: heldOut.length, changed: 0, fixed: 0, broke: 0,
    };
  }

  let changed = 0;
  let fixed = 0;
  let broke = 0;
  const after: number[] = [];
  for (const page of heldOut) {

    const willChange = new Map(
      repairText(page.recognised, confusions, vocabulary, options).applied.map((c) => [c.was, c.now]),
    );
    for (const step of alignWords(wordsOf(page.recognised), wordsOf(page.truth))) {
      if (step.was === null) continue;
      const now = willChange.get(step.was);
      if (now === undefined || now === step.was) continue;
      changed += 1;

      if (step.should === null) continue;
      const wasRight = trimEdges(step.was).toLowerCase() === trimEdges(step.should).toLowerCase();
      const nowRight = trimEdges(now).toLowerCase() === trimEdges(step.should).toLowerCase();
      if (!wasRight && nowRight) fixed += 1;
      else if (wasRight && !nowRight) broke += 1;
    }
    after.push(accuracy(repairText(page.recognised, confusions, vocabulary, options).text, page.truth));
  }
  const afterMean = mean(after);
  if (changed === 0) {
    return { accepted: false, because: "the repair changed nothing on held-out pages", before: shown(before), after: shown(before), pages: heldOut.length, changed: 0, fixed: 0, broke: 0 };
  }
  if (fixed <= broke) {
    return {
      accepted: false,
      because: `the repair fixed ${fixed} words and broke ${broke} across ${heldOut.length} held-out pages`,
      before: shown(before), after: shown(afterMean), pages: heldOut.length, changed, fixed, broke,
    };
  }

  if (afterMean < before) {
    return {
      accepted: false,
      because:
        `the repair fixed ${fixed} words and broke ${broke}, but character accuracy still fell from ` +
        `${shown(before, 4)} to ${shown(afterMean, 4)} across ${heldOut.length} held-out pages`,
      before: shown(before), after: shown(afterMean), pages: heldOut.length, changed, fixed, broke,
    };
  }
  return {
    accepted: true,
    because:
      `the repair fixed ${fixed} word${fixed === 1 ? "" : "s"} and broke ${broke} across ` +
      `${heldOut.length} held-out pages, ${movementOf(before, afterMean)}`,
    before: shown(before), after: shown(afterMean), pages: heldOut.length, changed, fixed, broke,
  };
}

function mean(xs: readonly number[]): number {
  return xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length;
}

function shown(x: number, places = 3): number {
  const scale = 10 ** places;
  return Math.round(x * scale) / scale;
}

function movementOf(before: number, after: number): string {
  for (const places of [3, 4, 5, 6]) {
    if (shown(before, places) !== shown(after, places)) {
      return `taking character accuracy from ${shown(before, places)} to ${shown(after, places)}`;
    }
  }
  return `leaving character accuracy where it was, at ${shown(before)}`;
}

function charAccuracy(recognised: string, truth: string): number {
  const a = recognised.replace(/\s+/g, " ").trim();
  const b = truth.replace(/\s+/g, " ").trim();
  if (b.length === 0) return 0;
  const x = [...a];
  const y = [...b];
  let previous = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i += 1) {
    const row = new Array<number>(y.length + 1);
    row[0] = i;
    for (let j = 1; j <= y.length; j += 1) {
      row[j] = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1));
    }
    previous = row;
  }

  return Math.max(0, 1 - previous[y.length]! / y.length);
}

export function renderConfusions(rows: readonly Confusion[], verdict?: RepairVerdict): string | null {
  if (rows.length === 0) return null;
  const say = (c: Confusion): string =>
    c.from === "" ? `drops "${c.to}"` : c.to === "" ? `invents "${c.from}"` : `reads "${c.to}" as "${c.from}"`;
  const lines = [`The recogniser's habits, learned from ${rows.reduce((a, c) => a + c.seen, 0)} observed misreadings:`];
  for (const row of rows.slice(0, 12)) lines.push(`  ${say(row)} (${row.seen} times)`);
  if (rows.length > 12) lines.push(`  and ${rows.length - 12} more`);
  if (verdict) lines.push(verdict.accepted ? `In use: ${verdict.because}.` : `Not in use: ${verdict.because}.`);
  return lines.join("\n");
}

export async function readConfusions(path: string): Promise<Confusion[]> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const rows: Confusion[] = [];
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const row = JSON.parse(line) as Partial<Confusion>;
      if (typeof row.from !== "string" || typeof row.to !== "string") continue;

      if (row.from === "" && row.to === "") continue;
      rows.push({ from: row.from, to: row.to, seen: typeof row.seen === "number" && row.seen > 0 ? row.seen : 1 });
    } catch {

    }
  }
  return foldConfusions(rows);
}

export async function appendConfusions(path: string, rows: readonly Confusion[]): Promise<void> {
  if (rows.length === 0) return;
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
}
