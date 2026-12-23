import { type Embedded, normalize, similarity } from "../agent/embedding.js";

export class TopicError extends Error {}

export interface Topic {
  id: string;

  exemplarId: string;
  size: number;

  spread: number;

  memberIds: string[];
}

export interface TopicResult {
  topics: Topic[];

  clustered: number;
  available: number;
  because: string;
}

export const MAX_CLUSTERED = 4000;

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function mean(vectors: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(vectors[0]!.length);
  for (const vector of vectors) for (let i = 0; i < out.length; i += 1) out[i] = out[i]! + vector[i]!;
  for (let i = 0; i < out.length; i += 1) out[i] = out[i]! / vectors.length;

  return normalize(out);
}

function seedCentres(rows: readonly Embedded[], k: number, random: () => number): Float32Array[] {
  const centres: Float32Array[] = [rows[Math.floor(random() * rows.length)]!.vector];
  while (centres.length < k) {
    const far = rows.map((row) => {
      const best = centres.reduce((max, centre) => Math.max(max, similarity(row.vector, centre)), -1);
      const distance = 1 - best;
      return distance * distance;
    });
    const total = far.reduce((sum, value) => sum + value, 0);
    if (total <= 0) break;
    let target = random() * total;
    let at = 0;
    while (at < far.length - 1 && target > far[at]!) { target -= far[at]!; at += 1; }
    centres.push(rows[at]!.vector);
  }
  return centres;
}

export function topicsFrom(index: readonly Embedded[], options: { k?: number; members?: number; seed?: number } = {}): TopicResult {
  const available = index.length;
  const members = Math.max(1, options.members ?? 6);
  if (available === 0) {
    return { topics: [], clustered: 0, available: 0, because: "Nothing has been read for meaning yet, so there is nothing to group." };
  }
  const random = seeded(options.seed ?? 20260912);

  const rows = available <= MAX_CLUSTERED
    ? [...index]
    : [...index].map((row) => ({ row, at: random() })).sort((a, b) => a.at - b.at).slice(0, MAX_CLUSTERED).map((e) => e.row);

  const k = Math.max(1, Math.min(options.k ?? 8, rows.length));
  let centres = seedCentres(rows, k, random);
  let assignment = new Int32Array(rows.length).fill(-1);

  for (let pass = 0; pass < 15; pass += 1) {
    let moved = 0;
    for (let i = 0; i < rows.length; i += 1) {
      let best = 0, bestScore = -2;
      for (let c = 0; c < centres.length; c += 1) {
        const score = similarity(rows[i]!.vector, centres[c]!);
        if (score > bestScore) { bestScore = score; best = c; }
      }
      if (assignment[i] !== best) { assignment[i] = best; moved += 1; }
    }
    if (moved === 0) break;
    const grouped: Float32Array[][] = Array.from({ length: centres.length }, () => []);
    for (let i = 0; i < rows.length; i += 1) grouped[assignment[i]!]!.push(rows[i]!.vector);
    centres = centres.map((centre, c) => (grouped[c]!.length === 0 ? centre : mean(grouped[c]!)));
  }

  const topics: Topic[] = [];
  for (let c = 0; c < centres.length; c += 1) {
    const mine: { id: string; score: number }[] = [];
    for (let i = 0; i < rows.length; i += 1) {
      if (assignment[i] === c) mine.push({ id: rows[i]!.id, score: similarity(rows[i]!.vector, centres[c]!) });
    }

    if (mine.length === 0) continue;
    mine.sort((a, b) => b.score - a.score);
    const spread = 1 - mine.reduce((sum, m) => sum + m.score, 0) / mine.length;
    topics.push({
      id: `topic-${c}`,
      exemplarId: mine[0]!.id,
      size: mine.length,
      spread: Math.round(spread * 1000) / 1000,
      memberIds: mine.slice(0, members).map((m) => m.id),
    });
  }
  topics.sort((a, b) => b.size - a.size);

  const sampled = rows.length < available;
  return {
    topics,
    clustered: rows.length,
    available,
    because: [
      `${topics.length} groups over ${rows.length} items`,
      sampled ? `sampled from ${available}, so sizes are proportions rather than counts` : "the whole index",
      "k was chosen, not discovered — a group's spread says whether it is a real division or a bag of leftovers",
    ].join("; ") + ".",
  };
}
