export class SupportError extends Error {}

export interface Observation {
  x: number;
  y: number;

  id?: string;
}

export type Support = "constrained" | "interpolated" | "extrapolated";

export interface SupportScale {

  spacing: number;

  footprint: [number, number, number, number];
  n: number;
  because: string;
}

function distinct(points: readonly Observation[]): Observation[] {
  const seen = new Map<string, Observation>();
  for (const point of points) {
    const key = `${point.x}|${point.y}`;
    if (!seen.has(key)) seen.set(key, point);
  }
  return [...seen.values()];
}

function nearestDistances(points: readonly Observation[]): number[] {
  return points.map((a, i) => {
    let best = Infinity;
    for (let j = 0; j < points.length; j += 1) {
      if (i === j) continue;
      const b = points[j]!;
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (d < best) best = d;
    }
    return best;
  });
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

export function scaleOf(points: readonly Observation[]): SupportScale | null {
  const places = distinct(points);
  if (places.length < 2) return null;
  const distances = nearestDistances(places).filter((d) => Number.isFinite(d));
  if (distances.length === 0) return null;
  const spacing = median(distances);

  if (spacing <= 0) return null;
  const xs = places.map((p) => p.x);
  const ys = places.map((p) => p.y);
  const footprint: [number, number, number, number] = [
    Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys),
  ];
  const duplicates = points.length - places.length;
  return {
    spacing,
    footprint,
    n: places.length,
    because: `${places.length} distinct observed places, typically ${spacing.toPrecision(3)} apart` +
      `${duplicates > 0 ? ` (${duplicates} further reading${duplicates === 1 ? "" : "s"} fell on a place already observed)` : ""}. ` +
      "Anything further than that from a measurement is drawn, not measured.",
  };
}

export interface SupportAt {
  support: Support;

  distance: number;

  nearest: string | null;
  because: string;
}

export function supportAt(
  points: readonly Observation[],
  scale: SupportScale,
  at: { x: number; y: number },
): SupportAt {
  let distance = Infinity;
  let nearest: string | null = null;
  for (const point of points) {
    const d = Math.hypot(point.x - at.x, point.y - at.y);
    if (d < distance) {
      distance = d;
      nearest = point.id ?? null;
    }
  }
  const [west, south, east, north] = scale.footprint;
  const outside = at.x < west || at.x > east || at.y < south || at.y > north;
  if (outside) {
    return {
      support: "extrapolated", distance, nearest,
      because: "Outside the area the observations bound, so nothing constrains this on at least one side.",
    };
  }
  if (distance <= scale.spacing) {
    return {
      support: "constrained", distance, nearest,
      because: `Within the typical spacing of the observations (${distance.toPrecision(3)} from ` +
        `${nearest ?? "the nearest one"}), so this is close to something measured.`,
    };
  }
  return {
    support: "interpolated", distance, nearest,
    because: `${distance.toPrecision(3)} from the nearest observation, against a typical spacing of ` +
      `${scale.spacing.toPrecision(3)} — inside the surveyed area and between known points, so this value is a guess.`,
  };
}

export interface SupportField {

  cells: Support[];
  width: number;
  height: number;
  scale: SupportScale;
  counts: Record<Support, number>;
  says: string;
}

export function supportField(
  points: readonly Observation[],
  grid: { west: number; south: number; east: number; north: number; width: number; height: number },
): SupportField | null {
  const scale = scaleOf(points);
  if (scale === null) return null;
  if (grid.width < 1 || grid.height < 1) throw new SupportError("a grid with no cells has no support to report");

  const stepX = (grid.east - grid.west) / grid.width;
  const stepY = (grid.north - grid.south) / grid.height;
  const cells: Support[] = [];
  const counts: Record<Support, number> = { constrained: 0, interpolated: 0, extrapolated: 0 };

  for (let row = 0; row < grid.height; row += 1) {
    for (let column = 0; column < grid.width; column += 1) {

      const support = supportAt(points, scale, {
        x: grid.west + (column + 0.5) * stepX,
        y: grid.north - (row + 0.5) * stepY,
      }).support;
      cells.push(support);
      counts[support] += 1;
    }
  }

  const total = cells.length;
  const share = (n: number): string => `${((n / total) * 100).toFixed(0)}%`;
  return {
    cells, width: grid.width, height: grid.height, scale, counts,
    says:
      `${share(counts.constrained)} of this surface is within the observations' own spacing. ` +
      `${share(counts.interpolated)} is between known points and ${share(counts.extrapolated)} is beyond ` +
      "them entirely — the contours there are drawn, not measured.",
  };
}
