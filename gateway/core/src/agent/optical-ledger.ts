import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";

export type Measurement = {
  at: string;

  accuracy: number;

  characters: number;

  corrected: number;

  habits: number;
  engine: string;

  accepted: boolean;

  offset?: number;

  sampled_from?: number;
};

export async function appendMeasurement(path: string, measurement: Measurement): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, `${JSON.stringify(measurement)}\n`, "utf8");
}

export async function readMeasurements(path: string): Promise<Measurement[]> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {

    return [];
  }
  const out: Measurement[] = [];
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const held = JSON.parse(line) as Partial<Measurement>;
      if (typeof held.at !== "string" || typeof held.accuracy !== "number") continue;
      out.push({
        at: held.at,
        accuracy: held.accuracy,
        characters: typeof held.characters === "number" ? held.characters : 0,
        corrected: typeof held.corrected === "number" ? held.corrected : 0,
        habits: typeof held.habits === "number" ? held.habits : 0,
        engine: typeof held.engine === "string" ? held.engine : "",
        accepted: held.accepted === true,

        ...(typeof held.offset === "number" && held.offset >= 0 ? { offset: held.offset } : {}),
        ...(typeof held.sampled_from === "number" && held.sampled_from > 0
          ? { sampled_from: held.sampled_from }
          : {}),
      });
    } catch {

    }
  }

  return out.sort((a, b) => a.at.localeCompare(b.at));
}

export type Improvement = {
  measurements: number;
  first: Measurement | null;
  latest: Measurement | null;

  change: number | null;

  moreCorrections: number | null;
  verdict: string;
};

export const LEAST_PER_SIDE = 3;

export function improvement(measurements: readonly Measurement[]): Improvement {
  if (measurements.length === 0) {
    return {
      measurements: 0,
      first: null,
      latest: null,
      change: null,
      moreCorrections: null,
      verdict: "The recogniser has not been measured here yet, so nothing is known about how it does.",
    };
  }
  const first = measurements[0]!;
  const latest = measurements[measurements.length - 1]!;
  if (measurements.length === 1) {
    return {
      measurements: 1,
      first,
      latest,
      change: null,
      moreCorrections: null,
      verdict:
        `Measured once, at ${(latest.accuracy * 100).toFixed(1)}% of characters over ` +
        `${latest.characters.toLocaleString("en")}. One measurement is a reading, not a trend — ` +
        `correct a page and measure again to see whether it moves.`,
    };
  }

  const rotates = new Set(measurements.map((m) => m.offset ?? -1)).size > 1;
  const mean = (rows: readonly Measurement[]): number =>
    rows.reduce((sum, m) => sum + m.accuracy, 0) / rows.length;
  const half = Math.floor(measurements.length / 2);
  const earlier = measurements.slice(0, half);
  const later = measurements.slice(measurements.length - half);

  if (rotates && half < LEAST_PER_SIDE) {
    return {
      measurements: measurements.length,
      first,
      latest,
      change: null,
      moreCorrections: latest.corrected - first.corrected,
      verdict:
        `${measurements.length} measurements, each of a different slice of the store — ` +
        `${(first.accuracy * 100).toFixed(1)}% to ${(latest.accuracy * 100).toFixed(1)}%. ` +
        `That spread is which pages each reading landed on, not the engine changing. ` +
        `${LEAST_PER_SIDE * 2} readings are needed before a trend means anything.`,
    };
  }

  const change = rotates
    ? Number((mean(later) - mean(earlier)).toFixed(4))
    : Number((latest.accuracy - first.accuracy).toFixed(4));
  const moreCorrections = latest.corrected - first.corrected;
  const span = rotates
    ? `across ${measurements.length} measurements of rotating slices, averaged ${half} against ${half}`
    : `over ${measurements.length} measurements`;
  const since =
    moreCorrections > 0
      ? ` while ${moreCorrections} more page${moreCorrections === 1 ? "" : "s"} were corrected by hand`
      : moreCorrections < 0
        ? ""
        : " with no more pages corrected in between";

  const moved =
    change > 0.0005
      ? `up ${(change * 100).toFixed(1)} points`
      : change < -0.0005
        ? `down ${(Math.abs(change) * 100).toFixed(1)} points`
        : "unchanged";

  return {
    measurements: measurements.length,
    first,
    latest,
    change,
    moreCorrections,
    verdict:
      `Character accuracy is ${moved} ${span}${since}: ` +
      (rotates
        ? `${(mean(earlier) * 100).toFixed(1)}% to ${(mean(later) * 100).toFixed(1)}% on average.`
        : `${(first.accuracy * 100).toFixed(1)}% to ${(latest.accuracy * 100).toFixed(1)}%.`) +
      (change <= 0.0005
        ? " Correcting a page teaches it a habit, and so does measuring: each run reads a slice of the" +
          " store the last one did not, and keeps what beats the held-out half."
        : ""),
  };
}
