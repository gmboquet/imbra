import { normalize, similarity } from "./embedding.js";

export interface Pair {

  from: Float32Array;

  to: Float32Array;

  about?: string;
}

export const RIDGE_TRIED = [0.01, 0.1, 1, 10, 100] as const;

export const MIN_PAIRS = 40;

export const HELD_OUT = 0.3;

export const BEATS_CHANCE = 3;

export const LUCK_CEILING = 0.01;

export function luckOfAtLeast(hits: number, n: number): number {
  if (n <= 0) return 1;
  if (hits <= 0) return 1;
  const p = 1 / n;
  let below = 0;
  let term = Math.pow(1 - p, n);
  for (let k = 0; k < hits && k <= n; k += 1) {
    below += term;
    term *= ((n - k) / (k + 1)) * (p / (1 - p));
  }
  return Math.min(1, Math.max(0, 1 - below));
}

export interface BindingQuality {

  heldOut: number;

  recallAt1: number;

  recallAt5: number;

  meanReciprocalRank: number;

  chance: number;

  firstPlaces: number;

  luck: number;

  ridge: number;

  verdict: string;
}

export interface Binding {

  from: string;

  to: string;
  sourceDimensions: number;
  targetDimensions: number;

  weights: Float32Array;
  quality: BindingQuality;
  fittedOn: number;
  fittedAt: string;
}

function solve(a: number[][], b: number[][]): number[][] | null {
  const d = a.length;
  const width = b[0]?.length ?? 0;

  const m = a.map((row) => [...row]);
  const y = b.map((row) => [...row]);

  for (let col = 0; col < d; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < d; row += 1) {
      if (Math.abs(m[row]![col]!) > Math.abs(m[pivot]![col]!)) pivot = row;
    }
    if (Math.abs(m[pivot]![col]!) < 1e-12) return null;
    if (pivot !== col) {
      [m[col], m[pivot]] = [m[pivot]!, m[col]!];
      [y[col], y[pivot]] = [y[pivot]!, y[col]!];
    }
    const diagonal = m[col]![col]!;
    for (let row = col + 1; row < d; row += 1) {
      const factor = m[row]![col]! / diagonal;
      if (factor === 0) continue;
      for (let k = col; k < d; k += 1) m[row]![k]! -= factor * m[col]![k]!;
      for (let k = 0; k < width; k += 1) y[row]![k]! -= factor * y[col]![k]!;
    }
  }

  const x: number[][] = Array.from({ length: d }, () => new Array<number>(width).fill(0));
  for (let col = d - 1; col >= 0; col -= 1) {
    for (let k = 0; k < width; k += 1) {
      let sum = y[col]![k]!;
      for (let j = col + 1; j < d; j += 1) sum -= m[col]![j]! * x[j]![k]!;
      x[col]![k] = sum / m[col]![col]!;
    }
  }
  return x;
}

function weightsFor(pairs: readonly Pair[], ridge: number): Float32Array | null {
  const d = pairs[0]!.from.length;
  const t = pairs[0]!.to.length;

  const xtx: number[][] = Array.from({ length: d }, () => new Array<number>(d).fill(0));
  const xty: number[][] = Array.from({ length: d }, () => new Array<number>(t).fill(0));
  for (const pair of pairs) {
    for (let i = 0; i < d; i += 1) {
      const xi = pair.from[i]!;
      if (xi === 0) continue;
      for (let j = i; j < d; j += 1) xtx[i]![j]! += xi * pair.from[j]!;
      for (let k = 0; k < t; k += 1) xty[i]![k]! += xi * pair.to[k]!;
    }
  }

  for (let i = 0; i < d; i += 1) for (let j = 0; j < i; j += 1) xtx[i]![j] = xtx[j]![i]!;
  for (let i = 0; i < d; i += 1) xtx[i]![i]! += ridge;

  const solved = solve(xtx, xty);
  if (solved === null) return null;
  const weights = new Float32Array(d * t);
  for (let i = 0; i < d; i += 1) for (let k = 0; k < t; k += 1) weights[i * t + k] = solved[i]![k]!;
  return weights;
}

export function project(vector: Float32Array, binding: Pick<Binding, "weights" | "sourceDimensions" | "targetDimensions">): Float32Array | null {
  if (vector.length !== binding.sourceDimensions) return null;
  const out = new Float32Array(binding.targetDimensions);
  for (let i = 0; i < binding.sourceDimensions; i += 1) {
    const xi = vector[i]!;
    if (xi === 0) continue;
    const row = i * binding.targetDimensions;
    for (let k = 0; k < binding.targetDimensions; k += 1) out[k]! += xi * binding.weights[row + k]!;
  }
  return normalize(out);
}

function measure(
  weights: Float32Array,
  held: readonly Pair[],
  sourceDimensions: number,
  targetDimensions: number,
): Omit<BindingQuality, "ridge" | "verdict"> {
  let first = 0;
  let topFive = 0;
  let reciprocal = 0;
  for (const pair of held) {
    const projected = project(pair.from, { weights, sourceDimensions, targetDimensions });
    if (projected === null) continue;
    const truth = similarity(projected, pair.to);

    let above = 0;
    let tied = 0;
    for (const other of held) {
      if (other === pair) continue;
      const other_ = similarity(projected, other.to);
      if (other_ > truth) above += 1;
      else if (other_ === truth) tied += 1;
    }
    const rank = above + 1 + tied / 2;
    if (rank === 1) first += 1;
    if (rank <= 5) topFive += 1;
    reciprocal += 1 / rank;
  }
  const n = held.length;
  return {
    heldOut: n,
    recallAt1: n === 0 ? 0 : Number((first / n).toFixed(4)),
    recallAt5: n === 0 ? 0 : Number((topFive / n).toFixed(4)),
    meanReciprocalRank: n === 0 ? 0 : Number((reciprocal / n).toFixed(4)),
    chance: n === 0 ? 0 : Number((1 / n).toFixed(4)),
    firstPlaces: first,
    luck: n === 0 ? 1 : Number(luckOfAtLeast(first, n).toFixed(6)),
  };
}

export interface FitOptions {

  from?: string;
  to?: string;
  heldOut?: number;
  ridges?: readonly number[];
  now?: () => Date;
}

export function fitBinding(
  pairs: readonly Pair[],
  options: FitOptions = {},
): { ok: true; binding: Binding } | { ok: false; because: string } {
  if (pairs.length < MIN_PAIRS) {
    return {
      ok: false,
      because:
        `${pairs.length} paired observation${pairs.length === 1 ? "" : "s"} against the ${MIN_PAIRS} ` +
        `needed. A map fitted on fewer describes those pairs rather than the modality.`,
    };
  }
  const d = pairs[0]!.from.length;
  const t = pairs[0]!.to.length;
  if (d === 0 || t === 0) return { ok: false, because: "a pair carries an empty vector" };
  if (pairs.some((p) => p.from.length !== d || p.to.length !== t)) {
    return {
      ok: false,
      because:
        "the pairs are not all the same shape, so they did not all come from the same two encoders",
    };
  }

  const share = options.heldOut ?? HELD_OUT;
  const cut = Math.floor(pairs.length * (1 - share));
  const train = pairs.slice(0, cut);
  const held = pairs.slice(cut);
  if (train.length === 0 || held.length < 2) {
    return { ok: false, because: "not enough pairs to both fit and measure on" };
  }

  let best: { weights: Float32Array; quality: Omit<BindingQuality, "ridge" | "verdict">; ridge: number } | null = null;
  for (const ridge of options.ridges ?? RIDGE_TRIED) {
    const weights = weightsFor(train, ridge);
    if (weights === null) continue;
    const quality = measure(weights, held, d, t);

    if (best === null || quality.meanReciprocalRank > best.quality.meanReciprocalRank) {
      best = { weights, quality, ridge };
    }
  }
  if (best === null) return { ok: false, because: "the pairs are degenerate: no ridge produced a solvable system" };

  const beat = best.quality.chance === 0 ? 0 : best.quality.recallAt1 / best.quality.chance;
  const from = options.from ?? "another modality";
  const to = options.to ?? "text";
  const q = best.quality;
  if (beat < BEATS_CHANCE || q.luck > LUCK_CEILING) {

    const shortOf =
      beat < BEATS_CHANCE
        ? `${beat.toFixed(1)}x, below the ${BEATS_CHANCE}x needed`
        : `${beat.toFixed(1)}x, but ${q.firstPlaces} first place${q.firstPlaces === 1 ? "" : "s"} against ` +
          `the one expected by luck is a result luck itself supplies ${(q.luck * 100).toFixed(1)}% of the ` +
          `time, over the ${(LUCK_CEILING * 100).toFixed(0)}% allowed`;
    return {
      ok: false,
      because:
        `ranked the right ${to} first for ${(q.recallAt1 * 100).toFixed(1)}% of ` +
        `${q.heldOut} held-out pairs, against ${(q.chance * 100).toFixed(1)}% by ` +
        `chance — ${shortOf}. A map that cannot rank better ` +
        `than luck would answer confidently about ${from} it cannot read.`,
    };
  }

  return {
    ok: true,
    binding: {
      from,
      to,
      sourceDimensions: d,
      targetDimensions: t,
      weights: best.weights,
      fittedOn: train.length,
      fittedAt: (options.now ?? (() => new Date()))().toISOString(),
      quality: {
        ...best.quality,
        ridge: best.ridge,
        verdict:
          `Ranked the right ${to} first for ${(best.quality.recallAt1 * 100).toFixed(1)}% of ` +
          `${best.quality.heldOut} held-out pairs and in the top five for ` +
          `${(best.quality.recallAt5 * 100).toFixed(1)}%, against ${(best.quality.chance * 100).toFixed(1)}% ` +
          `by chance — ${beat.toFixed(1)} times better. That is ${best.quality.firstPlaces} first ` +
          `places against the one luck alone would expect, which luck supplies ` +
          `${(best.quality.luck * 100).toFixed(2)}% of the time. Fitted on ${train.length} pairs it ` +
          `never saw these on.`,
      },
    },
  };
}

import type { Digitization } from "./map-digitize.js";
import type { EarthTile, ReadAt } from "./earth-embedding.js";
import { BlockCache, pixelFor, samplesAt } from "./earth-embedding.js";
import { toGeographic } from "./projection.js";

export const PAIR_CONFIDENCE = 0.7;

export async function pairsFromMap(
  tile: EarthTile,
  readAt: ReadAt,
  map: Digitization,
  embedText: (texts: readonly string[]) => Promise<Float32Array[]>,
  options: {
    least?: number;

    sheet?: {
      zone?: { zone: number; north: boolean } | null;
      projection?: { centralMeridian: number; scale: number; falseEasting: number; falseNorthing: number };
    };
  } = {},
): Promise<Pair[]> {
  if (!tile.readable || tile.grid === null) return [];
  const floor = options.least ?? PAIR_CONFIDENCE;
  const sheet = options.sheet;
  const wanted = map.features.filter((f) => f.confidence >= floor && f.text.trim() !== "");
  if (wanted.length === 0) return [];

  const placed = sheet?.projection ?? sheet?.zone ?? tile.grid.zone;
  const cache = new BlockCache();
  const kept: Array<{ text: string; from: Float32Array }> = [];
  for (const feature of wanted) {

    const place =
      placed === null || placed === undefined
        ? { longitude: feature.easting, latitude: feature.northing }
        : "centralMeridian" in placed
          ? toGeographic({ easting: feature.easting, northing: feature.northing, zone: 0, north: true }, placed)
          : toGeographic({
              easting: feature.easting,
              northing: feature.northing,
              zone: placed.zone,
              north: placed.north,
            });
    const pixel = pixelFor(tile.grid, place);
    if (pixel === null) continue;
    const from = await samplesAt(tile, readAt, pixel.col, pixel.row, cache);
    if (from === null) continue;
    kept.push({ text: feature.text, from });
  }
  if (kept.length === 0) return [];

  const vectors = await embedText(kept.map((k) => k.text));
  if (vectors.length !== kept.length) return [];
  return kept.map((k, i) => ({ from: normalize(k.from), to: normalize(vectors[i]!), about: k.text }));
}

export function whyNotBound(pairs: number, needed = MIN_PAIRS): string | null {
  if (pairs >= needed) return null;
  if (pairs === 0) {
    return (
      "Nothing here pairs a measurement with words about the same thing. A georeferenced sheet whose " +
      "place names can be read gives one pair per name, which is where these usually come from."
    );
  }
  return `${pairs} paired observation${pairs === 1 ? "" : "s"} against the ${needed} needed to fit a map.`;
}
