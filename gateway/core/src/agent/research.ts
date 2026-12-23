import type { KnowledgeGap, KnowledgeItem } from "../knowledge.js";
import type { KnowledgeSource } from "./knowledge-context.js";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { searchKnowledge, type QueryLog } from "./knowledge-search.js";

export interface RecurringTopic {

  term: string;

  queries: number;

  misses: number;

  openGaps: string[];
}

const STOP = new Set([
  "the", "a", "an", "of", "to", "in", "and", "or", "for", "is", "it", "this", "that", "with", "on", "be",
  "how", "what", "why", "does", "do", "we", "our", "i", "you", "can", "should", "when", "where", "which",
  "from", "by", "at", "as", "are", "was", "were", "will", "would", "there", "then", "than", "into",
]);

function terms(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_./-]+/)
    .filter((t) => t.length > 2 && !STOP.has(t));
}

export interface QueryRecord {
  query: string;

  missed: boolean;
}

export function recurringTopics(
  queries: QueryRecord[],
  gaps: KnowledgeGap[] = [],
  opts: { minQueries?: number; minMisses?: number } = {},
): RecurringTopic[] {
  const minQueries = opts.minQueries ?? 3;
  const minMisses = opts.minMisses ?? 2;

  const byTerm = new Map<string, { queries: number; misses: number }>();
  for (const q of queries) {

    for (const t of new Set(terms(q.query))) {
      const e = byTerm.get(t) ?? { queries: 0, misses: 0 };
      e.queries++;
      if (q.missed) e.misses++;
      byTerm.set(t, e);
    }
  }

  const out: RecurringTopic[] = [];
  for (const [term, counts] of byTerm) {
    if (counts.queries < minQueries || counts.misses < minMisses) continue;
    out.push({
      term,
      queries: counts.queries,
      misses: counts.misses,
      openGaps: gaps
        .filter((g) => g.status !== "resolved" && terms(g.question).includes(term))
        .map((g) => g.id),
    });
  }

  return out.sort((a, b) => b.misses - a.misses || b.queries - a.queries);
}

export interface ResearchBrief {
  topic: string;
  task: string;

  contextKnowledge: string[];

  resolves: string[];
}

export async function briefFor(
  topic: RecurringTopic,
  source: KnowledgeSource,
  opts: { limit?: number } = {},
): Promise<ResearchBrief> {
  const existing = await searchKnowledge(source, topic.term, { limit: opts.limit ?? 5 }).catch(() => []);
  const ids = existing.map((h) => h.item.id);
  return {
    topic: topic.term,
    task:
      `The fleet has asked about "${topic.term}" ${topic.queries} time(s) and come back empty ` +
      `${topic.misses} of those. Establish what is actually true about it in this workspace and record ` +
      `it with contribute_knowledge — one item per distinct finding, each with a text_surface a later ` +
      `reader can search for. Cite what you checked. Where something remains unknown, record_gap it ` +
      `rather than guessing: an honest gap is worth more than a plausible answer, because the next ` +
      `session will believe whatever it finds here.` +
      (ids.length ? ` Read these first and supersede them if they are wrong: ${ids.join(", ")}.` : ""),
    contextKnowledge: ids,
    resolves: topic.openGaps,
  };
}

export function itemsFrom(before: KnowledgeItem[], after: KnowledgeItem[]): KnowledgeItem[] {
  const had = new Set(before.map((i) => i.id));
  return after.filter((i) => !had.has(i.id));
}

export function createFileQueryLog(path: string): QueryLog & { read(): Promise<QueryRecord[]> } {
  return {
    record(query: string, missed: boolean): void {
      void mkdir(dirname(path), { recursive: true })
        .then(() => appendFile(path, `${JSON.stringify({ query, missed })}\n`, "utf8"))
        .catch(() => undefined);
    },
    async read(): Promise<QueryRecord[]> {
      let raw: string;
      try {
        raw = await readFile(path, "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw e;
      }
      const out: QueryRecord[] = [];
      for (const line of raw.split("\n")) {
        const text = line.trim();
        if (!text) continue;
        try {
          const v = JSON.parse(text) as QueryRecord;
          if (typeof v.query === "string") out.push({ query: v.query, missed: v.missed === true });
        } catch {

        }
      }
      return out;
    },
  };
}
