import { isSealedKnowledge, type KnowledgeDelta, type KnowledgeItem } from "../knowledge.js";
import { knowledgeEvidence } from "../knowledge-evidence.js";
import { leftOutSaid } from "./knowledge-cache.js";
import type { KnowledgeSource } from "./knowledge-context.js";
import { packKnowledgeForClass, type PackedKnowledge } from "./knowledge-context.js";
import { askedPhrases, letterPairs, phraseHolders, withoutAsking } from "./letter-pairs.js";
import type { Embedder } from "./router-train.js";
import { shortNames } from "./short-names.js";
import type { ModelClass } from "./tiers.js";

export interface SearchHit {
  item: KnowledgeItem;
  score: number;

  via: "match" | "meaning" | { edge: string; from: string };
}

export type Meaning = (
  query: string,
  among: readonly KnowledgeItem[],
  limit: number,
) => Promise<ReadonlyArray<{ id: string; score: number }>>;

export const MEANING_LEADS = 5;

export interface AssembledContext {
  packed: PackedKnowledge;

  hits: SearchHit[];
  includedIds: string[];

  dropped: Array<{ id: string; reason: string }>;
  tokenBudget: number;
  tokensUsed: number;
}

const STOP = new Set(["the", "a", "an", "of", "to", "in", "and", "or", "for", "is", "it", "this", "that", "with", "on", "be"]);

function terms(text: string): string[] {
  const whole = text
    .toLowerCase()
    .split(/[^a-z0-9_./-]+/)
    .filter((t) => t.length > 1 && !STOP.has(t));
  const out: string[] = letterPairs(text);
  for (const token of whole) {
    out.push(token);
    const collapsed = named(token);
    if (collapsed) out.push(collapsed);
    if (!/[./_-]/.test(token)) continue;

    const parts = new Set([...token.split(/[./_]+/), ...token.split(/[./_-]+/)]);
    let kept = 0;
    for (const part of parts) {
      if (kept >= 12) break;
      if (part.length <= 1 || part === token || STOP.has(part) || /^\d+$/.test(part) || /^[a-z]{2}$/.test(part)) continue;
      out.push(part);
      kept += 1;
      const joined = named(part);
      if (joined) out.push(joined);
    }
  }
  return out;
}

function stemOf(word: string): string | null {
  if (!/^[a-z]{3,}$/.test(word)) return null;
  let w = word;

  if (!/(ss|us|is)$/.test(w)) {
    for (const [ending, longer] of [["ings", 7], ["ing", 6], ["edly", 7], ["ed", 5], ["es", 5], ["s", 3]] as const) {
      if (w.length <= longer || !w.endsWith(ending)) continue;
      w = w.slice(0, -ending.length);

      if (ending !== "s" && ending !== "es" && /([bdgmnprt])\1$/.test(w)) w = w.slice(0, -1);
      break;
    }
  }
  if (w.length >= 7 && w.endsWith("er")) w = w.slice(0, -2);
  if (w.length > 4 && w.endsWith("e")) w = w.slice(0, -1);

  if (w.length > 3 && w.endsWith("y")) w = `${w.slice(0, -1)}i`;
  return `~${w}`;
}

function named(token: string): string | null {
  return /^[a-z]{1,4}[-_.]\d{1,6}$/.test(token) ? token.replace(/[-_.]/, "") : null;
}

function shortTerms(text: string): string[] {
  const out: string[] = [];
  for (const name of shortNames(text, ordinary)) {
    out.push(name);
    const joined = named(name);
    if (joined) out.push(joined);
  }
  return out;
}

function approxTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export const DEFAULT_CONTEXT_BUDGET: Record<ModelClass, number> = {
  frontier: 16_000,
  mid: 6_000,
  small: 2_000,
};

interface Indexed {
  item: KnowledgeItem;

  counts: Int32Array;

  length: number;
}

const vocabulary = new Map<string, number>();

const spellings: string[] = [];

function termNumber(term: string): number {
  let number = vocabulary.get(term);
  if (number === undefined) {
    number = vocabulary.size;

    const copy = /^[\u0000-\u00ff]*$/.test(term) ? Buffer.from(term, "latin1").toString("latin1") : Buffer.from(term, "utf8").toString("utf8");
    vocabulary.set(copy, number);
    spellings.push(copy);
  }
  return number;
}

function countIn(passage: Indexed, number: number): number {
  const counts = passage.counts;
  let low = 0;
  let high = (counts.length >> 1) - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const at = counts[middle << 1]!;
    if (at === number) return counts[(middle << 1) + 1]!;
    if (at < number) low = middle + 1;
    else high = middle - 1;
  }
  return 0;
}

function holds(passage: Indexed, term: string): boolean {
  const number = vocabulary.get(term);
  return number !== undefined && countIn(passage, number) > 0;
}

const indexedItems = new WeakMap<KnowledgeItem, Indexed>();
let counted = 0;

export function passagesCounted(): number {
  return counted;
}

function indexed(item: KnowledgeItem): Indexed {
  const kept = indexedItems.get(item);
  if (kept) return kept;
  counted += 1;
  const text = [item.id, item.kind, item.text_surface ?? "", JSON.stringify(item.payload ?? "")].join(" ");
  const tally = new Map<number, number>();
  const words = terms(text);
  for (const word of words) {
    const number = termNumber(word);
    tally.set(number, (tally.get(number) ?? 0) + 1);

    const stem = stemOf(word);
    if (stem) {
      const stemmed = termNumber(stem);
      tally.set(stemmed, (tally.get(stemmed) ?? 0) + 1);
    }
  }

  for (const name of shortTerms(text)) {
    const number = termNumber(name);
    tally.set(number, (tally.get(number) ?? 0) + 1);
  }
  const numbers = [...tally.keys()].sort((a, b) => a - b);
  const counts = new Int32Array(numbers.length * 2);
  numbers.forEach((number, at) => {
    counts[at * 2] = number;
    counts[at * 2 + 1] = tally.get(number)!;
  });
  const entry: Indexed = { item, counts, length: words.length };
  if (isSealedKnowledge(item)) indexedItems.set(item, entry);
  return entry;
}

function standing(items: readonly KnowledgeItem[], deltas: readonly KnowledgeDelta[] | undefined): KnowledgeItem[] {
  const replaced = new Set<string>();
  for (const item of items) for (const old of item.supersedes ?? []) replaced.add(old);
  for (const delta of deltas ?? []) for (const old of delta.supersede_item_ids ?? []) replaced.add(old);
  return items.filter((item) => !replaced.has(item.id));
}

function lexicalSearch(index: readonly Indexed[], query: string, limit: number): Array<{ item: KnowledgeItem; score: number }> {

  const numberOf = (term: string): number => vocabulary.get(term) ?? -1;
  const q = [...terms(withoutAsking(query)), ...shortTerms(query)].map((term) => {
    const stem = stemOf(term);
    return { term: numberOf(term), stem: stem === null ? null : numberOf(stem) };
  });
  if (q.length === 0) return [];
  const n = index.length || 1;
  let words = 0;
  for (const d of index) words += d.length;
  const avgLen = words / n || 1;
  const df = new Map<number, number>();

  const pairs = new Set(letterPairs(withoutAsking(query)).map(numberOf));
  const holders = new Map<string, Indexed[]>();
  for (const t of new Set(q.flatMap(({ term, stem }) => (stem !== null ? [term, stem] : [term])))) {
    let holding = 0;
    const holdingPair: Indexed[] | undefined = pairs.has(t) && t >= 0 ? [] : undefined;
    if (t >= 0) for (const d of index) if (countIn(d, t) > 0) { holding += 1; holdingPair?.push(d); }
    df.set(t, holding);
    if (holdingPair) holders.set(spellings[t]!, holdingPair);
  }

  const idf = (t: number): number => Math.log(1 + (n - (df.get(t) ?? 0) + 0.5) / ((df.get(t) ?? 0) + 0.5));

  const counted = new Map<Indexed, string>();
  const said = (d: Indexed): string => {
    let text = counted.get(d);
    if (text === undefined) counted.set(d, text = `${d.item.text_surface ?? ""}\n${JSON.stringify(d.item.payload ?? "")}`);
    return text;
  };
  const phrased = new Map<Indexed, number>();
  for (const [, saying] of phraseHolders(askedPhrases(query), holders, said, Math.max(1, Math.floor(n * 0.05)))) {
    for (const d of saying) phrased.set(d, (phrased.get(d) ?? 0) + Math.log(1 + (n - saying.length + 0.5) / (saying.length + 0.5)));
  }

  const scored: Array<{ item: KnowledgeItem; score: number }> = [];
  for (const d of index) {
    let score = 0;
    for (const { term, stem } of q) {

      const asked = term >= 0 ? countIn(d, term) : 0;
      const t = asked > 0 || stem === null ? term : stem;
      const tf = t === term ? asked : t >= 0 ? countIn(d, t) : 0;
      if (tf === 0) continue;
      score += idf(t) * ((tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * (d.length / avgLen))));
    }
    if (score > 0) score += phrased.get(d) ?? 0;
    if (query.includes(d.item.id)) score += 10;
    if (score > 0) scored.push({ item: d.item, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit);
}

const ASKING = new Set(
  ("who whom whose what which when where why how whether did does do done doing was were are am been being " +
    "has have had having will would can could should shall may might must i me my mine we us our ours you your " +
    "yours he him his she her hers they them their theirs its there here at by from about into onto upon over " +
    "under after before since until during through across around near like than then so as but if not no nor " +
    "yet any some all each every either neither both also just only very much many more most less least tell " +
    "show find give please say says said").split(" "),
);

const ordinary = (word: string): boolean => STOP.has(word) || ASKING.has(word);

function askedWords(query: string): string[] {
  return [
    ...query
      .toLowerCase()
      .split(/[^a-z0-9_./-]+/)
      .map((word) => word.replace(/^[./_-]+|[./_-]+$/g, ""))
      .filter((word) => word.length > 1 && !STOP.has(word) && !ASKING.has(word)),
    ...new Set(letterPairs(withoutAsking(query))),
  ];
}

function unheld(query: string, passage: Indexed): string[] {
  const has = (word: string): boolean => {
    const joined = named(word);
    const stem = stemOf(word);
    return holds(passage, word) || (joined !== null && holds(passage, joined)) || (stem !== null && holds(passage, stem));
  };
  const missing = askedWords(query)
    .filter((word) => {
      if (has(word)) return false;
      const segments = word.split(/[./_]+/).filter((segment) => segment.length > 1);
      return !(segments.length > 1 && segments.every(has));
    });

  for (const name of shortNames(query, ordinary)) {
    if (!has(name) && !(name.length === 1 && heads(passage, name))) missing.push(name);
  }
  return missing;
}

function heads(passage: Indexed, letter: string): boolean {
  const counts = passage.counts;
  for (let at = 0; at < counts.length; at += 2) {
    const term = spellings[counts[at]!];
    if (term !== undefined && term.length > 2 && term[0] === letter && "-_.".includes(term[1]!) && term[2]! >= "0" && term[2]! <= "9") return true;
  }
  return false;
}

async function ledByMeaning(
  seeds: ReadonlyArray<{ item: KnowledgeItem; score: number }>,
  index: readonly Indexed[],
  query: string,
  meaning: Meaning,
  among: readonly KnowledgeItem[],
): Promise<Array<{ item: KnowledgeItem; score: number; byMeaning: boolean }> | null> {
  const best = seeds[0] ? index.find((entry) => entry.item === seeds[0]!.item) : undefined;
  const lacking = best ? new Set(unheld(query, best)) : null;
  if (lacking && lacking.size === 0) return null;

  const near = (await meaning(query, among, MEANING_LEADS).catch(() => [])).slice(0, MEANING_LEADS);
  const found = new Map(seeds.map((seed) => [seed.item.id, seed.item]));

  const wanted = new Set(near.filter((match) => !found.has(match.id)).map((match) => match.id));
  const held = new Map<string, KnowledgeItem>();
  if (wanted.size > 0) for (const item of among) if (wanted.has(item.id)) held.set(item.id, item);
  const holdsAsMuch = (item: KnowledgeItem): boolean => {
    const entry = index.find((one) => one.item === item);
    return entry !== undefined && lacking !== null && unheld(query, entry).length <= lacking.size;
  };
  const both = near.filter((match) => found.has(match.id)).map((match) => found.get(match.id)!).filter(holdsAsMuch);
  const only = near.filter((match) => !found.has(match.id) && held.has(match.id)).map((match) => held.get(match.id)!);
  if (both.length === 0 && only.length === 0) return null;
  const agreed = new Set(both.map((item) => item.id));
  const rest = seeds.filter((seed) => !agreed.has(seed.item.id)).map((seed) => seed.item);
  const ordered = both.map((item) => ({ item, byMeaning: false }));
  const asked = askedWords(query);
  const wordsFirst = lacking !== null && asked.length > 0 && asked.filter((word) => !lacking.has(word)).length * 2 >= asked.length;
  for (let turn = 0; turn < Math.max(only.length, rest.length); turn += 1) {
    if (wordsFirst && turn < rest.length) ordered.push({ item: rest[turn]!, byMeaning: false });
    if (turn < only.length) ordered.push({ item: only[turn]!, byMeaning: true });
    if (!wordsFirst && turn < rest.length) ordered.push({ item: rest[turn]!, byMeaning: false });
  }
  const top = seeds[0]?.score ?? 1;
  return ordered.map((entry, at) => ({ ...entry, score: (top * (ordered.length - at)) / ordered.length }));
}

export async function searchKnowledge(
  source: KnowledgeSource,
  query: string,
  opts: {
    limit?: number; includeSuperseded?: boolean; embedder?: Embedder;

    perFile?: number;

    meaning?: Meaning;
  } = {},
): Promise<SearchHit[]> {
  const limit = opts.limit ?? 8;
  const items = source.listItems ? await source.listItems() : [];
  if (items.length === 0) return [];
  const deltas: KnowledgeDelta[] = source.listDeltas ? await source.listDeltas() : [];
  const eligible = opts.includeSuperseded ? items : standing(items, deltas);
  const index = eligible.map(indexed);

  let seeds: Array<{ item: KnowledgeItem; score: number; byMeaning?: boolean }> = lexicalSearch(index, query, opts.perFile ? limit * 4 : limit * 2);
  const led = opts.meaning ? await ledByMeaning(seeds, index, query, opts.meaning, eligible) : null;
  if (led) seeds = led;
  if (opts.embedder && !led && seeds.length > 1) {
    try {
      const [qv, ...dv] = await opts.embedder([query, ...seeds.map((s) => (s.item.text_surface ?? s.item.id).slice(0, 400))]);
      const norm = (v: number[]): number => Math.hypot(...v) || 1;
      const qn = norm(qv!);
      seeds = seeds
        .map((s, i) => {
          const cos = dv[i]!.reduce((acc, x, j) => acc + x * qv![j]!, 0) / (norm(dv[i]!) * qn);
          return { ...s, score: s.score * (0.5 + 0.5 * Math.max(0, cos)) };
        })
        .sort((a, b) => b.score - a.score);
    } catch {

    }
  }
  if (opts.perFile) {
    const fileOf = (item: KnowledgeItem): string => {
      const hash = (item.payload as { content_hash?: unknown } | undefined)?.content_hash;
      return typeof hash === "string" ? hash : item.id;
    };
    const taken = new Map<string, number>();
    seeds = seeds.filter((seed) => {
      const file = fileOf(seed.item);
      const n = taken.get(file) ?? 0;
      if (n >= opts.perFile!) return false;
      taken.set(file, n + 1);
      return true;
    });
  }

  const out = new Map<string, SearchHit>();
  for (const s of seeds.slice(0, limit)) out.set(s.item.id, { item: s.item, score: s.score, via: s.byMeaning ? "meaning" : "match" });

  let byId: Map<string, KnowledgeItem> | undefined;
  for (const s of seeds.slice(0, limit)) {
    for (const r of s.item.relations ?? []) {
      byId ??= new Map(eligible.map((i) => [i.id, i]));
      const neighbour = byId.get(r.target_id);
      if (!neighbour || out.has(neighbour.id)) continue;
      out.set(neighbour.id, { item: neighbour, score: s.score * 0.4, via: { edge: r.predicate, from: s.item.id } });
    }
  }
  return [...out.values()].sort((a, b) => b.score - a.score);
}

export async function assembleContext(
  source: KnowledgeSource,
  query: string,
  opts: { forClass: ModelClass; tokenBudget?: number; limit?: number; embedder?: Embedder },
): Promise<AssembledContext | undefined> {
  const tokenBudget = opts.tokenBudget ?? DEFAULT_CONTEXT_BUDGET[opts.forClass];
  const hits = await searchKnowledge(source, query, { limit: opts.limit ?? 12, ...(opts.embedder ? { embedder: opts.embedder } : {}) });
  if (hits.length === 0) return undefined;

  const included: string[] = [];
  const dropped: Array<{ id: string; reason: string }> = [];
  let used = 0;
  for (const h of hits) {
    const cost = approxTokens((h.item.text_surface ?? JSON.stringify(h.item.payload ?? "")) + knowledgeEvidence(h.item)) + 24;

    if (cost > tokenBudget || (used + cost > tokenBudget && included.length > 0)) {
      dropped.push({ id: h.item.id, reason: `budget (${cost} tokens against ${tokenBudget - used} remaining)` });
      continue;
    }
    included.push(h.item.id);
    used += cost;
  }
  if (included.length === 0) return undefined;

  const packed = await packKnowledgeForClass({
    source,
    itemIds: included,
    task: query,
    modelClass: opts.forClass,
    maxItemLossFraction: 1,
  });
  for (const loss of packed.receipt.losses) dropped.push({ id: loss.itemId, reason: `class: ${loss.reason}` });

  return {
    packed,
    hits,
    includedIds: packed.receipt.includedItemIds,
    dropped,
    tokenBudget,
    tokensUsed: used,
  };
}

function readingOf(item: KnowledgeItem): string {

  const fromReply = item.uncertainty?.["basis"] === "claimed" &&
    (item.provenance ?? []).some((entry) => typeof entry.uri === "string" && entry.uri.startsWith("mixle-agent://run/"));
  if (fromReply) return ", what an earlier reply said, unchecked";
  const payload = (item.payload ?? {}) as { basis?: unknown; described_by?: unknown };
  if (payload.basis === "recognized") return ", read off the picture";
  if (payload.basis !== "described") return "";
  const who = typeof payload.described_by === "string" && payload.described_by.trim() !== "" ? payload.described_by : "a model";
  if (item.modality === "audio") return `, what ${who} heard in the recording`;
  if (item.modality === "video") return `, what ${who} saw in frames sampled from the video`;
  return `, what ${who} saw when it looked at the picture`;
}

export async function findItem(source: KnowledgeSource, id: string): Promise<KnowledgeItem | undefined> {
  const exact = (await source.getItem(id).catch(() => undefined)) ??
    (id.includes(":") ? undefined : await source.getItem(`file:${id}`).catch(() => undefined));
  if (exact || !/^(?:file:)?[0-9a-f]{12,64}$/i.test(id) || !source.listItems) return exact;
  const prefix = `${id.startsWith("file:") ? id : `file:${id}`}#`;
  const passages = ((await source.listItems().catch(() => [])) as KnowledgeItem[])
    .filter((item) => item.id.startsWith(prefix))
    .sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
  return passages[0];
}

export type Locate = (item: KnowledgeItem) => string | undefined;

export function renderHitList(hits: SearchHit[], locate?: Locate): string {
  if (hits.length === 0) return "(no matching knowledge)";
  return hits
    .map((h) => {

      const via = h.via === "match" ? "" : h.via === "meaning" ? " [found by meaning]" : ` [via ${h.via.edge} ← ${h.via.from}]`;
      const surface = (h.item.text_surface ?? "").replace(/\s+/g, " ").slice(0, 90);
      const at = locate?.(h.item);
      return `${h.item.id} (${h.item.kind}/${h.item.modality}${readingOf(h.item)}, score ${h.score.toFixed(2)})${via} — ${surface}${at ? ` · file ${at}` : ""}`;
    })
    .join("\n");
}

import type { Tool, ToolResult } from "../tools/types.js";

export interface QueryLog {
  record(query: string, missed: boolean): void;
}

export interface ConnectedStore {
  label: string;
  search(query: string, limit: number): Promise<Array<{ text: string; file?: string | null }>>;
}

const CONNECTED_HITS = 3;

async function connectedHits(stores: readonly ConnectedStore[], query: string): Promise<string> {
  const sections: string[] = [];
  for (const store of stores) {
    const found = await store.search(query, CONNECTED_HITS).catch(() => []);
    if (found.length === 0) continue;
    sections.push(
      `Also in "${store.label}", a knowledge store connected in the Library. Its passages are shown whole, ` +
        "since they are not in this workspace's store and `load` does not reach them:\n" +
        found.map((hit) => `- ${hit.text.replace(/\s+/g, " ").trim().slice(0, 400)}${hit.file ? ` · file ${hit.file}` : ""}`).join("\n"),
    );
  }
  return sections.length > 0 ? `\n\n${sections.join("\n\n")}` : "";
}

export function createKnowledgeSearchTool(
  source: KnowledgeSource,

  meaning?: Meaning,
  queryLog?: QueryLog,

  locator?: () => Promise<Locate>,

  connected?: () => Promise<readonly ConnectedStore[]>,
): Tool {
  return {
    name: "search_knowledge",
    description:
      "Search the shared knowledge store. Returns matching item ids with one-line summaries (superseded " +
      "items excluded), each with the path of the file it was read from where there is one. That path is " +
      "where the file is: open it there with your other tools, which also take the item's id in place of " +
      "the path, and do not search the disk for it. Pass `load` with up to " +
      "5 ids from a previous search to get their full " +
      "contents. Search first, load only what you need.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "What you are looking for, in plain words or item ids. Not needed with `load`." },
        load: { type: "array", items: { type: "string" }, description: "Item ids to load in full (max 5)." },
      },
      required: [],
    },
    async run(input): Promise<ToolResult> {
      const query = String(input["query"] ?? "").trim();
      const load = Array.isArray(input["load"]) ? (input["load"] as unknown[]).map(String).slice(0, 5) : [];

      if (!query && load.length === 0) return { output: "search_knowledge: give a `query`, or `load` with ids from a search.", isError: true };
      const locate = locator ? await locator().catch(() => undefined) : undefined;
      if (load.length > 0) {
        const parts: string[] = [];
        for (const id of load) {

          const item = await findItem(source, id);
          const at = item ? locate?.(item) : undefined;
          parts.push(
            item
              ? `--- ${item.id} (${item.kind}/${item.modality}${readingOf(item)})${at ? ` · file ${at}` : ""} ---\n${item.text_surface ?? JSON.stringify(item.payload ?? null, null, 1)}`
              : `--- ${id} ---\n(not in the store)`,
          );
        }
        return { output: parts.join("\n\n") };
      }
      const hits = await searchKnowledge(source, query, { limit: 8, perFile: 2, ...(meaning ? { meaning } : {}) });

      queryLog?.record(query, hits.length === 0);
      const elsewhere = connected ? await connectedHits(await connected().catch(() => []), query) : "";

      const left = leftOutSaid((await source.leftOut?.("search").catch(() => [])) ?? []).trim();
      return { output: renderHitList(hits, locate) + elsewhere + (left ? `\n\n${left}` : "") };
    },
  };
}
