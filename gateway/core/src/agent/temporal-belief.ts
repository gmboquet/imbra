import { BASIS_WEIGHT, type ValidTime } from "./temporal.js";

export class BeliefError extends Error {}

export interface Belief {

  estimate: number;

  low: number;
  high: number;

  because: string;
}

export const HALF_LIFE_DAYS: Record<string, number> = {

  geospatial_layer: 365 * 200,
  image: 365 * 50,
  mesh: 365 * 50,

  timeseries: 365 * 100,
  signal: 365 * 100,
  table: 365 * 5,
  dataset: 365 * 5,
  document: 365 * 3,

  project: 365,
  approval: 180,
  workflow: 365,
  capability: 365,
  model: 365,
  trace: 90,
};

export const DEFAULT_HALF_LIFE_DAYS = 365 * 3;

export function halfLifeFor(kind: string | null | undefined): number {
  return (kind !== null && kind !== undefined && HALF_LIFE_DAYS[kind] !== undefined)
    ? HALF_LIFE_DAYS[kind]!
    : DEFAULT_HALF_LIFE_DAYS;
}

export interface TemporalClaim {
  id: string;
  time: ValidTime;

  confidence: number | null;

  kind?: string | null;

  source?: string | null;
}

const DAY = 86_400_000;
const at = (iso: string): number => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);

export function supportAt(time: ValidTime, instant: string): number {
  if (time.basis === "none") {

    return 0.15;
  }
  const point = at(instant);
  const from = time.from === null ? -Infinity : at(time.from);
  const to = time.to === null ? Infinity : at(time.to);
  if (point >= from && point <= to) return 1;

  const away = point < from ? (from - point) / DAY : (point - to) / DAY;

  const spread: Record<string, number> = { stated: 180, named: 540, filed: 1460 };
  return Math.exp(-away / (spread[time.basis] ?? 540));
}

export function persistenceAt(time: ValidTime, instant: string, halfLifeDays: number): number {
  if (time.basis === "none" || time.to === null) return 1;
  const point = at(instant);
  const observed = at(time.to);
  if (point <= observed) return 1;
  const elapsed = (point - observed) / DAY;
  return Math.pow(0.5, elapsed / Math.max(1, halfLifeDays));
}

export function beliefAt(claim: TemporalClaim, instant: string): Belief {
  const halfLife = halfLifeFor(claim.kind);
  const support = supportAt(claim.time, instant);
  const persistence = persistenceAt(claim.time, instant, halfLife);

  const confidence = claim.confidence ?? 0.5;
  const estimate = support * persistence * confidence;

  const fromBasis = (3 - BASIS_WEIGHT[claim.time.basis]) * 0.08;
  const fromDistance = (1 - support) * 0.25;
  const fromDecay = (1 - persistence) * 0.25;
  const fromPricing = claim.confidence === null ? 0.15 : 0.05;
  const width = fromBasis + fromDistance + fromDecay + fromPricing;

  const years = (halfLife / 365).toFixed(halfLife >= 365 ? 0 : 1);
  return {
    estimate: clamp(estimate),
    low: clamp(estimate - width),
    high: clamp(estimate + width),
    because:
      `${describeSupport(claim.time, support)} ` +
      `${persistence >= 0.999
        ? "Nothing has aged since it was observed."
        : `About ${Math.round(persistence * 100)}% of it is still assumed to hold, on a ${years}-year half-life for this kind of statement — an assumption, not a measurement.`}` +
      `${claim.confidence === null ? " The store never priced this claim, so the interval is wider." : ""}`,
  };
}

function describeSupport(time: ValidTime, support: number): string {
  if (time.basis === "none") return "Nothing says when this applies, so it counts weakly at every instant rather than not at all.";
  if (support >= 0.999) return "The instant falls inside the period this is about.";
  return `The instant falls outside the period this is about, so it counts for about ${Math.round(support * 100)}% of its weight.`;
}

const clamp = (value: number): number => Math.max(0, Math.min(1, value));

export function posteriorAt(claims: readonly TemporalClaim[], instant: string): Belief & { from: number } {
  if (claims.length === 0) {
    return { estimate: 0, low: 0, high: 0, from: 0, because: "Nothing in the store bears on this instant." };
  }
  const scored = claims.map((claim) => ({ claim, belief: beliefAt(claim, instant) }))
    .sort((a, b) => b.belief.estimate - a.belief.estimate);

  const strongestPerSource = new Map<string, typeof scored[number]>();
  for (const entry of scored) {

    if (entry.claim.time.basis === "none") continue;
    const key = entry.claim.source ?? `unsourced:${entry.claim.id}`;
    const held = strongestPerSource.get(key);
    if (held === undefined || entry.belief.estimate > held.belief.estimate) strongestPerSource.set(key, entry);
  }
  const beliefs = [...strongestPerSource.values()].sort((a, b) => b.belief.estimate - a.belief.estimate);

  const undatedFloor = scored
    .filter((entry) => entry.claim.time.basis === "none")
    .reduce((most, entry) => Math.max(most, entry.belief.estimate), 0);

  if (beliefs.length === 0) {
    const width = 0.3;
    return {
      estimate: clamp(undatedFloor),
      low: clamp(undatedFloor - width),
      high: clamp(undatedFloor + width),
      from: 0,
      because:
        `Nothing that says when it applies bears on this instant. ${scored.length} claim` +
        `${scored.length === 1 ? "" : "s"} reach the question but none of them is dated, so this is a floor ` +
        "rather than a reading, and the interval is wide because almost nothing is pinned down.",
    };
  }
  const leader = beliefs[0]!;

  let combined = leader.belief.estimate;
  for (const other of beliefs.slice(1)) {

    combined = combined + other.belief.estimate * (1 - combined) * 0.5;
  }

  combined = Math.max(combined, undatedFloor);

  const spread = beliefs.length < 2
    ? 0
    : (leader.belief.estimate - beliefs[beliefs.length - 1]!.belief.estimate) * 0.3;
  const width = (leader.belief.high - leader.belief.low) / 2 + spread;

  return {
    estimate: clamp(combined),
    low: clamp(combined - width),
    high: clamp(combined + width),
    from: beliefs.length,
    because:
      `Led by one claim${beliefs.length > 1 ? ` and supported by ${beliefs.length - 1} more from other sources` : ""}` +
      `${claims.length > beliefs.length ? ` (${claims.length - beliefs.length} further passages share a source with one of these and do not count again)` : ""}. ` +
      `${leader.belief.because}` +
      `${spread > 0.05 ? " They disagree about this instant, which widens the interval." : ""}` +
      `${scored.length > beliefs.length + 1 ? ` ${scored.length - beliefs.length} undated claims also reach the question; together they raise a floor rather than adding up.` : ""}`,
  };
}

export function beliefOverTime(
  claims: readonly TemporalClaim[],
  from: string,
  to: string,
  steps = 48,
): Array<{ at: string; belief: Belief & { from: number } }> {
  const start = at(from);
  const end = at(to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    throw new BeliefError("a period needs a start before its end");
  }
  const stride = (end - start) / Math.max(1, steps - 1);
  const out: Array<{ at: string; belief: Belief & { from: number } }> = [];
  for (let i = 0; i < steps; i += 1) {
    const instant = new Date(start + stride * i).toISOString().slice(0, 10);
    out.push({ at: instant, belief: posteriorAt(claims, instant) });
  }
  return out;
}
