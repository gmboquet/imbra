import { similarity, normalize } from "./embedding.js";

export class VoiceprintError extends Error {}

export interface Voiceprint {
  voiceprintId: string;
  personId: string;

  vector: Float32Array;

  model: string;
  enrolledAt: string;

  samples: number;

  sampledFrom: Array<{ audioPath: string; startMs: number; endMs: number }>;

  verified?: boolean;
}

export const PROPOSE = 0.70;

export const MARGIN = 0.05;

export interface VoiceCandidate {
  personId: string;
  voiceprintId: string;
  score: number;
}

export type MatchState = "confirmed" | "suggested" | "ambiguous" | "unmatched";

export interface Match {
  state: MatchState;

  personId: string | null;
  candidates: VoiceCandidate[];
  because: string;
}

export function match(
  embedding: readonly number[] | null,
  enrolled: readonly Voiceprint[],
  model: string | null,
  options: { propose?: number; margin?: number } = {},
): Match {
  const propose = options.propose ?? PROPOSE;
  const margin = options.margin ?? MARGIN;

  if (embedding === null || embedding.length === 0) {
    return { state: "unmatched", personId: null, candidates: [], because: "This voice has no voiceprint, so it cannot be matched to anyone." };
  }
  if (enrolled.length === 0) {
    return { state: "unmatched", personId: null, candidates: [], because: "Nobody is enrolled, so there is nothing to match against." };
  }

  const comparable = enrolled.filter((v) => model === null || v.model === model);
  if (comparable.length === 0) {
    return {
      state: "unmatched", personId: null, candidates: [],
      because: `Everyone enrolled was enrolled with a different model, so none of it compares with ${model ?? "this one"}. Re-enrol to match again.`,
    };
  }

  const query = normalize(Float32Array.from(embedding));
  const scored = comparable
    .filter((v) => v.vector.length === query.length)
    .map((v) => ({ personId: v.personId, voiceprintId: v.voiceprintId, score: Math.round(similarity(query, v.vector) * 1000) / 1000 }))
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) {
    return { state: "unmatched", personId: null, candidates: [], because: "No enrolled voiceprint has the same shape as this one." };
  }
  const best = scored[0]!;
  if (best.score < propose) {
    return {
      state: "unmatched", personId: null, candidates: scored.slice(0, 3),
      because: `The closest enrolled voice is ${best.score.toFixed(2)}, under the ${propose} needed to propose anyone.`,
    };
  }
  const second = scored[1];
  if (second !== undefined && best.score - second.score < margin) {
    return {
      state: "ambiguous", personId: null, candidates: scored.slice(0, 3),
      because: `Two enrolled voices are almost equally close (${best.score.toFixed(2)} and ${second.score.toFixed(2)}). Which one it is has to be decided by a person.`,
    };
  }
  return {
    state: "suggested", personId: best.personId, candidates: scored.slice(0, 3),
    because: `Closest enrolled voice at ${best.score.toFixed(2)}. Suggested, not settled — confirm it and it will be remembered.`,
  };
}

export const COHORT_Z = 3;

export const COHORT_MIN = 3;

export function matchRecording(
  speakers: ReadonlyArray<{ id: string; embedding: readonly number[] | null }>,
  enrolled: readonly Voiceprint[],
  model: string | null,
  options: { propose?: number; margin?: number; z?: number } = {},
): Map<string, Match> {
  const z = options.z ?? COHORT_Z;
  const out = new Map<string, Match>();
  const base = new Map(speakers.map((sp) => [sp.id, match(sp.embedding, enrolled, model, options)] as const));

  const comparable = enrolled.filter((v) => model === null || v.model === model);
  const scores = new Map<string, Map<string, number>>();
  for (const sp of speakers) {
    if (sp.embedding === null || sp.embedding.length === 0) continue;
    const q = normalize(Float32Array.from(sp.embedding));
    for (const v of comparable) {
      if (v.vector.length !== q.length) continue;
      const row = scores.get(v.voiceprintId) ?? new Map<string, number>();
      row.set(sp.id, similarity(q, v.vector));
      scores.set(v.voiceprintId, row);
    }
  }

  const claims = new Map<string, number>();
  for (const m of base.values()) {
    if (m.state === "suggested" && m.personId !== null) claims.set(m.personId, (claims.get(m.personId) ?? 0) + 1);
  }

  for (const sp of speakers) {
    const m = base.get(sp.id)!;
    if (m.state !== "suggested" || m.personId === null) {
      out.set(sp.id, m);
      continue;
    }
    const print = comparable.find((v) => v.personId === m.personId);
    const row = print === undefined ? undefined : scores.get(print.voiceprintId);
    const mine = row?.get(sp.id);
    const cohort = row === undefined ? [] : [...row.entries()].filter(([id]) => id !== sp.id).map(([, v]) => v);

    if (mine === undefined || cohort.length === 0) {
      out.set(sp.id, m);
      continue;
    }

    if (cohort.length < COHORT_MIN) {

      const nearest = Math.max(...cohort);
      const need = options.margin ?? MARGIN;
      if (mine - nearest < need) {
        out.set(sp.id, {
          ...m, state: "ambiguous", personId: null,
          because: `${m.personId}'s voiceprint is about as close to another voice in this recording (${nearest.toFixed(2)}) as to this one (${mine.toFixed(2)}), so it cannot say which of them it is.`,
        });
        continue;
      }
      out.set(sp.id, m);
      continue;
    }

    const mean = cohort.reduce((a, b) => a + b, 0) / cohort.length;
    const sd = Math.sqrt(cohort.reduce((a, b) => a + (b - mean) ** 2, 0) / cohort.length);
    const standing = sd === 0 ? (mine > mean ? Number.POSITIVE_INFINITY : 0) : (mine - mean) / sd;

    if (standing < z) {
      out.set(sp.id, {
        ...m,
        state: "unmatched",
        personId: null,
        because:
          `Close to ${m.personId}'s voiceprint (${mine.toFixed(2)}), but that print is nearly as close to the other ` +
          `voices in this recording (they average ${mean.toFixed(2)}), so the closeness is the recording's rather than ` +
          `the person's. ${standing.toFixed(1)} standard deviations above them, and ${z} are needed.` +
          ((claims.get(m.personId) ?? 0) > 1 ? ` The same print also matched ${claims.get(m.personId)! - 1} other voice(s) here.` : ""),
      });
      continue;
    }
    out.set(sp.id, {
      ...m,
      because: `${m.because} It stands ${Number.isFinite(standing) ? standing.toFixed(1) : "far"} standard deviations above the other voices in this recording.`,
    });
  }
  return out;
}

export function enrol(
  existing: Voiceprint | null,
  embedding: readonly number[],
  model: string,
  at: string,
  ids: { voiceprintId: string; personId: string },

  from?: { audioPath: string; startMs: number; endMs: number },
): Voiceprint {
  const fresh = normalize(Float32Array.from(embedding));
  if (existing === null) {
    return { ...ids, vector: fresh, model, enrolledAt: at, samples: 1, sampledFrom: from ? [from] : [] };
  }
  if (existing.model !== model) {
    throw new VoiceprintError(`this voiceprint was enrolled with ${existing.model} and cannot absorb a vector from ${model}`);
  }
  if (existing.vector.length !== fresh.length) {
    throw new VoiceprintError("the new vector has a different shape from the enrolled one");
  }
  const merged = new Float32Array(fresh.length);
  const n = existing.samples;
  for (let i = 0; i < merged.length; i += 1) merged[i] = (existing.vector[i]! * n + fresh[i]!) / (n + 1);
  return {
    ...existing, vector: normalize(merged), enrolledAt: at, samples: n + 1,

    sampledFrom: [...(existing.sampledFrom ?? []), ...(from ? [from] : [])].slice(-8),
  };
}
