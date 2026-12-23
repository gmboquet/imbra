import { rootId } from "./index-directory.js";
import { askedPhrases, letterPairs, phraseHolders, withoutAsking } from "./letter-pairs.js";
import { isMostlyNumeric } from "./numeric-text.js";
import { worthRemembering } from "./remember.js";
import { shortNames, writesShortName } from "./short-names.js";
import { knowledgeEvidence } from "../knowledge-evidence.js";
import type { KnowledgeItem } from "../knowledge.js";

export interface Passage {

  sourceContentHash?: string;
  uncertainty?: KnowledgeItem["uncertainty"];
  provenance?: KnowledgeItem["provenance"];
  relations?: KnowledgeItem["relations"];
  id: string;
  text: string;

  source?: string | null;

  basis?: string | null;

  describedBy?: string | null;

  transformation?: string;

  modality?: string | null;

  attached?: boolean;

  root?: string | null;
}

const COMMON = new Set([
  "about", "after", "all", "also", "and", "any", "are", "because", "been", "before", "being", "between",
  "both", "but", "can", "could", "did", "does", "doing", "done", "each", "for", "from", "get", "gets",
  "had", "has", "have", "her", "here", "him", "his", "how", "into", "its", "just", "like", "make",
  "many", "may", "might", "more", "most", "much", "must", "not", "now", "off", "one", "only", "other",
  "our", "out", "over", "own", "same", "she", "should", "since", "some", "such", "than", "that", "the",
  "their", "them", "then", "there", "these", "they", "this", "those", "through", "too", "under", "use",
  "used", "using", "very", "was", "way", "were", "what", "when", "where", "which", "while", "who",
  "why", "will", "with", "would", "you", "your",
,

  "ours", "ever", "every", "never", "nothing", "rather", "against", "around", "another",
  "anything", "something", "however", "therefore", "whether", "without", "within", "again",
  "already", "always", "often", "still", "even", "else", "least", "made", "given", "yet"
]);

const numbersNothing = (word: string): boolean => word.length <= 2 || COMMON.has(word);

export function terms(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9_.-]+/)
      .map((t) => t.replace(/^[.-]+|[.-]+$/g, ""))
      .filter((t) => t.length > 2 && !COMMON.has(t))
      .map(stem)

      .filter((t) => !COMMON.has(t)),
  );
}

function stem(word: string): string {
  for (const ending of ["ings", "ing", "edly", "ed", "es", "s"]) {
    if (word.length > ending.length + 3 && word.endsWith(ending)) return trimE(word.slice(0, -ending.length));
  }
  return trimE(word);
}

function trimE(word: string): string {
  return word.length > 4 && word.endsWith("e") ? word.slice(0, -1) : word;
}

export interface RecallOptions {

  attachedIds?: ReadonlySet<string>;

  scope?: "workspace" | "attachments";

  limit?: number;

  budget?: number;

  relatedness?: number;

  distinctiveness?: number;

  smallStore?: number;

  attached?: readonly string[];
}

export function recall(
  question: string,
  passages: readonly Passage[],
  options: RecallOptions = {},
): Passage[] {
  if (passages.length === 0) return [];

  const attached = options.attached ?? [];

  const attachedRoots = new Set(attached.map((path) => rootId(path)));
  const isAttached = (passage: Passage): boolean => {
    if (options.attachedIds !== undefined) return options.attachedIds.has(passage.id);
    if (typeof passage.root === "string" && attachedRoots.has(passage.root)) return true;

    const source = passage.source;
    if (typeof source !== "string") return false;
    return attached.some((path) => source === path || path.endsWith(`/${source}`));
  };
  const carried = passages.filter(isAttached).map((p) => ({ ...p, attached: true }));
  if (options.scope === "attachments") {

    const sources = new Map<string, Passage[]>();
    for (const passage of carried) {
      const key = passage.sourceContentHash ?? JSON.stringify([passage.root, passage.source ?? passage.id]);
      const group = sources.get(key) ?? []; group.push(passage); sources.set(key, group);
    }
    const fair: Passage[] = [];
    for (let round = 0; ; round++) {
      let added = false;
      for (const group of sources.values()) if (group[round]) { fair.push(group[round]!); added = true; }
      if (!added) break;
    }
    return bounded(fair, options);
  }

  const asked = terms(question);

  const short = shortNames(question, numbersNothing);
  for (const name of short) asked.add(name);

  const pairs = [...new Set(letterPairs(withoutAsking(question)))];
  for (const pair of pairs) asked.add(pair);
  const holders = new Map<string, Passage[]>();
  if (asked.size === 0) return bounded(carried, options);
  const writing = [...new Set(short)].map((name) => ({ name, pattern: writesShortName(name) }));

  const seenIn = new Map<string, number>();
  const indexed = passages.map((passage) => {
    const words = terms(passage.text);
    for (const { name, pattern } of writing) if (pattern.test(passage.text)) words.add(name);
    for (const pair of pairs) {
      if (!passage.text.includes(pair)) continue;
      words.add(pair);
      const holding = holders.get(pair);
      if (holding) holding.push(passage); else holders.set(pair, [passage]);
    }
    for (const word of words) {
      if (asked.has(word)) seenIn.set(word, (seenIn.get(word) ?? 0) + 1);
    }
    return { passage, words };
  });

  const widest = Math.max(1, Math.floor(passages.length * (options.distinctiveness ?? 0.05)));
  const rarityMeansSomething = passages.length >= (options.smallStore ?? 20);

  let subject: string | undefined;
  let rarest = Number.POSITIVE_INFINITY;
  for (const word of asked) {
    const spread = seenIn.get(word) ?? 0;
    if (spread > 0 && spread < rarest) {
      rarest = spread;
      subject = word;
    }
  }

  if (subject === undefined) return bounded(carried, options);

  const names = namesIn(question);
  const namedForms = [...names].filter((name) => asked.has(name)).map(formsOf);
  if (namedForms.length > 0 && !namedForms.some((forms) => indexed.some(({ passage, words }) => mentions(words, passage.source, forms)))) {
    return bounded(carried, options);
  }

  const phrased = new Map<Passage, number>();
  for (const [, saying] of phraseHolders(askedPhrases(question), holders, (passage) => passage.text, widest)) {
    for (const passage of saying) phrased.set(passage, (phrased.get(passage) ?? 0) + Math.log(1 + passages.length / saying.length));
  }
  const scored = indexed
    .map(({ passage, words }) => {
      let score = 0;
      let matched = 0;
      let rarestHere = Number.POSITIVE_INFINITY;
      for (const word of asked) {
        if (!words.has(word)) continue;
        const spread = seenIn.get(word) ?? 1;

        score += Math.log(1 + passages.length / spread);
        rarestHere = Math.min(rarestHere, spread);
        matched += 1;
      }
      if (score > 0) score += phrased.get(passage) ?? 0;
      return { passage, score, matched, rarest: rarestHere, words };
    })
    .filter((entry) => entry.score > 0 && (rarityMeansSomething ? entry.rarest <= widest : entry.matched >= 2))
    .sort((a, b) => b.score - a.score || a.passage.id.localeCompare(b.passage.id));

  const seen = new Set(carried.map((p) => p.id));

  const named = passages.flatMap(passage => {
    if (passage.uncertainty?.["model"] !== "mixle.substrate.belief") return [];
    const producer = passage.uncertainty["produced_by"] as { model?: unknown } | undefined;
    if (typeof producer?.model !== "string") return [];
    const modelWords = terms(producer.model);
    if (!modelWords.size || ![...modelWords].every(word => asked.has(word))) return [];
    const matches = [...terms(passage.text)].filter(word => asked.has(word) && !modelWords.has(word)).length;
    return matches ? [{ passage, matches }] : [];
  }).sort((a, b) => b.matches - a.matches).slice(0, 4).map(entry => entry.passage);

  const fromReply = (passage: Passage): boolean => passage.uncertainty?.["basis"] === "claimed" &&
    (passage.provenance ?? []).some((entry) => typeof entry.uri === "string" && entry.uri.startsWith("mixle-agent://run/"));
  const read = scored.filter((entry) => !fromReply(entry.passage));

  const readFloor = (read[0]?.score ?? 0) * (options.relatedness ?? 0.5);
  const above = read.filter((entry) => entry.score >= readFloor);

  const fileOf = (passage: Passage): string => passage.sourceContentHash ?? passage.source ?? passage.id;
  const files = new Set([...carried, ...above.map((entry) => entry.passage)].map(fileOf));

  const scoreOf = new Map(scored.map((entry) => [entry.passage.id, entry]));
  const covering: Passage[] = [];
  for (const word of asked) {
    if (!names.has(word)) continue;
    const forms = formsOf(word);
    const naming = indexed.filter(({ passage, words }) => !fromReply(passage) && mentions(words, passage.source, forms));
    const best = new Map<string, { passage: Passage; score: number }>();
    for (const { passage } of naming) {
      const score = scoreOf.get(passage.id)?.score ?? 0;
      const file = fileOf(passage);
      const held = best.get(file);
      if (!held || score > held.score) best.set(file, { passage, score });
    }

    if (best.size === 0 || (rarityMeansSomething && naming.length > widest && best.size > NAMED_FILES)) continue;
    for (const { passage } of [...best.values()].sort((a, b) => b.score - a.score || a.passage.id.localeCompare(b.passage.id))) {
      if (covering.length >= NAMED_FILES) break;
      if (files.has(fileOf(passage)) && !above.some((entry) => entry.passage.id === passage.id)) continue;
      covering.push(passage);
      files.add(fileOf(passage));
    }
  }

  const remembered = scored.filter((entry) => fromReply(entry.passage) && entry.score >= readFloor && worthRemembering(entry.passage.text))
    .slice(0, 1).map((entry) => entry.passage);
  const ordered: Passage[] = [...carried];
  for (const passage of [...named, ...covering, ...above.map(e => e.passage), ...remembered]) {
    if (!seen.has(passage.id)) { ordered.push(passage); seen.add(passage.id); }
  }

  const limit = Math.max(options.limit ?? DEFAULT_LIMIT, Math.min(NAMED_FILES, carried.length + covering.length + 2));
  return bounded(observationNeighbours(ordered, passages), { ...options, limit });
}

const NAMED_FILES = 12;
const DEFAULT_LIMIT = 6;

export function namesUnknown(question: string, passages: readonly Passage[]): boolean {
  const asked = terms(question);
  const named = [...namesIn(question)].filter((name) => asked.has(name)).map(formsOf);
  if (named.length === 0) return false;
  return !passages.some((passage) => named.some((forms) => mentions(terms(passage.text), passage.source, forms)));
}

function formsOf(word: string): string[] {
  const collapsed = word.replace(/[-_.]/g, "");
  return collapsed !== word && collapsed.length > 2 ? [word, collapsed] : [word];
}

function mentions(words: ReadonlySet<string>, source: string | null | undefined, forms: readonly string[]): boolean {
  for (const form of forms) {
    if (words.has(form)) return true;
    for (const word of words) if (word.length > form.length && word.startsWith(form) && /[-_.]/.test(word[form.length]!)) return true;
  }
  if (typeof source !== "string") return false;
  const file = source.split(/[\\/]/).pop()!.toLowerCase();
  return forms.some((form) => file === form || (file.startsWith(form) && /[-_.]/.test(file[form.length] ?? "")));
}

const CALENDAR = /^(?:january|february|march|april|may|june|july|august|september|october|november|december|monday|tuesday|wednesday|thursday|friday|saturday|sunday|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)$/i;

export function namesIn(question: string): Set<string> {
  const names = new Set<string>();
  const tokens = question.split(/\s+/);
  tokens.forEach((token, index) => {
    const bare = token.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
    const opens = index === 0 || /[.?!:]["')\]]*$/.test(tokens[index - 1] ?? "");

    if (CALENDAR.test(bare)) return;
    if ((/\d/.test(bare) && /[A-Za-z]/.test(bare)) || (/^[A-Z]/.test(bare) && !opens)) for (const term of terms(bare)) names.add(term);
  });
  return names;
}

function observationNeighbours(ordered: Passage[], all: readonly Passage[]): Passage[] {
  const bySource = new Map<string, Passage[]>();
  for (const passage of all) {
    if (passage.uncertainty?.["model"] !== "mixle.substrate.belief") continue;
    for (const relation of passage.relations ?? []) {
      if (!["supported_by", "contradicted_by"].includes(relation.predicate)) continue;
      const linked = bySource.get(relation.target_id) ?? [];
      linked.push(passage); bySource.set(relation.target_id, linked);
    }
  }
  if (!bySource.size) return ordered;
  const result: Passage[] = [], seen = new Set<string>();
  const add = (passage: Passage) => { if (!seen.has(passage.id)) { result.push(passage); seen.add(passage.id); } };
  ordered.filter(p => p.attached).forEach(add);
  for (const [index, passage] of ordered.entries()) {

    if (index < 6) {
      const sources = [passage.id, ...(passage.relations ?? []).filter(r => ["supported_by", "contradicted_by"].includes(r.predicate)).map(r => r.target_id)];
      const neighbours = sources.flatMap(id => bySource.get(id) ?? []);
      neighbours.sort((a, b) => a.text.length - b.text.length || a.id.localeCompare(b.id)).slice(0, 4).forEach(add);
    }
    add(passage);
  }
  return result;
}

function bounded(passages: readonly Passage[], options: RecallOptions): Passage[] {
  const limit = options.limit ?? 6;
  const budget = options.budget ?? 6_000;
  const kept: Passage[] = [];
  let spent = 0;
  for (const passage of passages) {
    if (kept.length >= limit) break;

    const size = passage.text.length + knowledgeEvidence(passage).length;
    if (spent + size > budget && (kept.length > 0 || options.scope === "attachments")) continue;
    kept.push(passage);
    spent += size;
  }
  return kept;
}

export function renderRecall(passages: readonly Passage[]): string {
  if (passages.length === 0) return "";
  const attached = passages.filter((p) => p.attached);
  const found = passages.filter((p) => !p.attached);

  const sections: string[] = [];

  if (attached.length > 0) {
    sections.push(
      "The files attached to this message, as already read for you:",
      "",
      attached.map(describe).join("\n\n"),
      "",
      "These are indexed passages from the selected files, not a guarantee of complete-file coverage.",
      "Image OCR and model descriptions are interpretations, not direct access to every visual feature.",

      "This is what was attached, as already read: you have been shown it and do not need to open or",
      "look for the files. Use the supplied evidence; say what is missing when the requested detail is absent.",
    );
  }

  if (found.length > 0) {
    if (sections.length > 0) sections.push("");
    sections.push(
      "Also from stored workspace knowledge, which may or may not bear on the request:",
      "",
      found.map(describe).join("\n\n"),
      "",
      "If this does not bear on the request, ignore it and answer normally, without mentioning it. Do not",
      "go looking for what is not here, and do not fill a gap from memory — say what is missing instead.",
    );
  }

  return sections.join("\n");
}

function harnessConversation(source: string): string | null {
  const match = /\/\.([a-z-]+)\/projects\/([^/]+)\/[^/]+\.jsonl$/.exec(source);
  if (!match) return null;
  const [, harness, project] = match as unknown as [string, string, string];

  const where = project.startsWith("-") ? project.replace(/-/g, "/") : project;
  return `a ${harness} conversation in ${where}`;
}

export function passageLabel(p: Passage): string {
  if (p.uncertainty?.["model"] === "mixle.substrate.belief") return `Recorded belief ${p.id} (observation-based)`;
  const conversation = p.provenance?.find(entry => entry.uri?.startsWith("mixle-agent://run/"));
  if (!p.source && conversation && p.uncertainty?.["basis"] === "claimed") {
    return `Conversation memory (unverified) · ${conversation.uri}`;
  }
  const where = p.source === undefined || p.source === null
    ? "a stored passage"
    : (harnessConversation(p.source) ?? p.source);
  if (p.basis === "described") {
    const who = p.describedBy ?? "a model";
    if (p.modality === "video") return `${where} (frames ${who} watched)`;
    if (p.modality === "audio") return `${where} (transcribed by ${who})`;
    return `${where} (described by ${who})`;
  }

  if (p.basis === "recognized") return `${where} (read off the picture)`;
  if (p.basis === "checked") return `${where} (corrected by hand)`;

  if (p.basis === "decoded") return `${where} (read from the file)`;

  return p.source ? `${where} (a passage)` : "a stored passage";
}

function describe(p: Passage): string {
  const where =
    p.basis === "described"
      ? ` — ${lookedAt(p)}`
      : p.source
        ? ` (from ${p.source})`
        : "";
  return `--- passage [${p.id}]${where}${knowledgeEvidence(p)}\n${p.text.trim()}`;
}

function lookedAt(p: Passage): string {
  const who = p.describedBy ?? "a model";
  const what = p.source ?? "";

  if (p.modality === "video") return `what ${who} saw in frames sampled from the video ${what}`.trimEnd();
  if (p.modality === "audio") return `what ${who} heard in the recording ${what}`.trimEnd();
  return `what ${who} saw when it looked at the picture ${what}`.trimEnd();
}

export function capPerSource<T extends { id: string; source?: string | null }>(passages: readonly T[], max: number): { kept: T[]; dropped: T[] } {
  const seen = new Map<string, number>();
  const kept: T[] = [], dropped: T[] = [];
  for (const passage of passages) {
    const key = passage.source ?? passage.id;
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    (n <= max ? kept : dropped).push(passage);
  }
  return { kept, dropped };
}

export { isMostlyNumeric };

export const NUMERIC_EXCERPT_LINES = 3;

export function digestNumeric<T extends { id: string; source?: string | null; text: string; transformation?: string }>(
  passages: readonly T[],
): { kept: T[]; dropped: T[] } {
  const excerptedSources = new Set<string>();
  const kept: T[] = [], dropped: T[] = [];
  for (const passage of passages) {
    if (!isMostlyNumeric(passage.text)) { kept.push(passage); continue; }
    const key = passage.source ?? passage.id;
    if (excerptedSources.has(key)) { dropped.push(passage); continue; }
    excerptedSources.add(key);
    const lines = passage.text.split("\n").filter((line) => line.trim() !== "");
    const shown = lines.slice(0, NUMERIC_EXCERPT_LINES);
    const rest = lines.length - shown.length;
    kept.push({
      ...passage,
      text: `${shown.join("\n")}\n… ${rest} more lines of numbers in this passage, and more passages like it; a table is not read from a packet — open the file itself with a tool.`,
      transformation: `numeric table excerpted: the first ${shown.length} of ${lines.length} lines; the file is attached for the tools to open in full`,
    });
  }
  return { kept, dropped };
}
