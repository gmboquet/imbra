import { planRoute, ReprojectError } from "./reproject.js";

export class SpatialError extends Error {}

export interface Point { x: number; y: number }

export type Extent = [number, number, number, number];

export interface Geometry {
  kind: "point" | "extent" | "ring";
  crs: string;
  point?: Point;
  extent?: Extent;

  ring?: Point[];
}

export function sameSystem(a: string, b: string): boolean {
  const norm = (s: string): string => s.trim().toLowerCase().replace(/[\s_-]+/g, " ");
  return norm(a) === norm(b);
}

export function isGeographic(crs: string): boolean {
  const s = crs.toLowerCase();
  if (/utm|transverse mercator|albers|lambert|stereographic|state plane|mercator(?! *$)/.test(s)) return false;
  return /^gcs|wgs *84$|nad *83$|nad *27$|etrs *89$|geographic|epsg:4326|epsg:4269/.test(s.trim());
}

function requireSame(a: string, b: string, doing: string): void {
  if (sameSystem(a, b)) return;

  let route: string;
  try {
    const planned = planRoute(a, b);
    route = ` A route exists: ${planned.says}`;
  } catch (error) {
    route = error instanceof ReprojectError ? ` ${error.message}` : "";
  }
  throw new SpatialError(
    `Cannot ${doing}: one is in ${a} and the other in ${b}. ` +
    "These are different coordinate systems, so the arithmetic would produce a number with no meaning." +
    route,
  );
}

const within = (value: number, low: number, high: number): boolean => value >= low && value <= high;

export function extentContainsPoint(extent: Extent, crs: string, point: Point, pointCrs: string): boolean {
  requireSame(crs, pointCrs, "test containment");
  const [west, south, east, north] = extent;
  return within(point.x, west, east) && within(point.y, south, north);
}

export function extentsIntersect(a: Extent, aCrs: string, b: Extent, bCrs: string): boolean {
  requireSame(aCrs, bCrs, "test intersection");
  return !(a[2] < b[0] || b[2] < a[0] || a[3] < b[1] || b[3] < a[1]);
}

export function extentOverlap(a: Extent, aCrs: string, b: Extent, bCrs: string): Extent | null {
  if (!extentsIntersect(a, aCrs, b, bCrs)) return null;
  return [
    Math.max(a[0], b[0]), Math.max(a[1], b[1]),
    Math.min(a[2], b[2]), Math.min(a[3], b[3]),
  ];
}

export function ringContainsPoint(ring: readonly Point[], crs: string, point: Point, pointCrs: string): boolean {
  requireSame(crs, pointCrs, "test containment");
  if (ring.length < 3) throw new SpatialError("a ring with fewer than three points encloses nothing");
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const a = ring[i]!;
    const b = ring[j]!;

    const onSegment =
      Math.abs((b.y - a.y) * (point.x - a.x) - (b.x - a.x) * (point.y - a.y)) < 1e-9 &&
      within(point.x, Math.min(a.x, b.x), Math.max(a.x, b.x)) &&
      within(point.y, Math.min(a.y, b.y), Math.max(a.y, b.y));
    if (onSegment) return true;
    if ((a.y > point.y) !== (b.y > point.y)) {
      const at = a.x + ((point.y - a.y) / (b.y - a.y)) * (b.x - a.x);
      if (point.x < at) inside = !inside;
    }
  }
  return inside;
}

export interface Distance {
  value: number;

  unit: "metres" | "projected units";
  how: "spherical" | "planar";
  because: string;
}

const EARTH_RADIUS_M = 6_371_008.8;

export function distance(a: Point, aCrs: string, b: Point, bCrs: string): Distance {
  requireSame(aCrs, bCrs, "measure a distance");
  if (isGeographic(aCrs)) {
    const toRad = Math.PI / 180;
    const dLat = (b.y - a.y) * toRad;
    const dLon = (b.x - a.x) * toRad;
    const lat1 = a.y * toRad;
    const lat2 = b.y * toRad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
    const value = 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
    return {
      value, unit: "metres", how: "spherical",
      because: `${(value / 1000).toPrecision(4)} km on a sphere of mean Earth radius. ` +
        "These coordinates are degrees, so a straight-line distance between them would be wrong by " +
        "the cosine of the latitude in the east-west direction.",
    };
  }
  const value = Math.hypot(b.x - a.x, b.y - a.y);
  return {
    value, unit: "projected units", how: "planar",
    because: `${value.toPrecision(6)} in the units of ${aCrs}, which this cannot prove are metres. ` +
      "Planar, which is what a projected system is for.",
  };
}

export interface Near<T> {
  item: T;
  distance: Distance;
}

export function nearestTo<T extends { point: Point }>(
  items: readonly T[],
  crs: string,
  at: Point,
  atCrs: string,
  options: { radius?: number; limit?: number } = {},
): { found: Near<T>[]; unit: Distance["unit"]; because: string } {
  requireSame(crs, atCrs, "find what is nearby");
  const measured = items
    .map((item) => ({ item, distance: distance(item.point, crs, at, crs) }))
    .sort((a, b) => a.distance.value - b.distance.value);
  const unit: Distance["unit"] = isGeographic(crs) ? "metres" : "projected units";
  const inRadius = options.radius === undefined
    ? measured
    : measured.filter((m) => m.distance.value <= options.radius!);
  const found = options.limit === undefined ? inRadius : inRadius.slice(0, options.limit);
  return {
    found,
    unit,
    because:
      `${found.length} of ${items.length}` +
      `${options.radius === undefined ? "" : ` within ${options.radius} ${unit}`}` +
      `${options.limit !== undefined && inRadius.length > found.length ? `, showing the nearest ${options.limit} of ${inRadius.length}` : ""}. ` +
      (unit === "projected units"
        ? `Distances are in the units of ${crs}, which this cannot prove are metres.`
        : "Distances are metres on a sphere."),
  };
}

export interface Edge {
  from: string;
  to: string;

  directed?: boolean;
  weight?: number;
}

export interface Components {

  components: string[][];
  says: string;
}

export function components(nodes: readonly string[], edges: readonly Edge[]): Components {
  const parent = new Map(nodes.map((n) => [n, n]));
  const find = (n: string): string => {
    let root = n;
    while (parent.get(root) !== root) root = parent.get(root)!;

    let walk = n;
    while (parent.get(walk) !== root) {
      const next = parent.get(walk)!;
      parent.set(walk, root);
      walk = next;
    }
    return root;
  };
  for (const edge of edges) {
    if (!parent.has(edge.from) || !parent.has(edge.to)) continue;
    const a = find(edge.from);
    const b = find(edge.to);
    if (a !== b) parent.set(a, b);
  }
  const groups = new Map<string, string[]>();
  for (const node of nodes) {
    const root = find(node);
    groups.set(root, [...(groups.get(root) ?? []), node]);
  }
  const found = [...groups.values()].sort((a, b) => b.length - a.length || a[0]!.localeCompare(b[0]!));

  const oneWay = edges.filter((e) => e.directed === true && parent.has(e.from) && parent.has(e.to)).length;
  const caveat = oneWay === 0
    ? ""
    : ` ${oneWay} connection${oneWay === 1 ? " is" : "s are"} one-way and ${oneWay === 1 ? "it joins" : "they join"} ` +
      "its two ends here — a one-way connection joins its two ends here, and a stricter definition would separate them.";
  return {
    components: found,
    says: (found.length === 1
      ? `All ${nodes.length} are connected, ignoring the direction of any edge.`
      : `${nodes.length} in ${found.length} separate groups (largest ${found[0]?.length ?? 0}), ` +
        "ignoring the direction of any edge.") + caveat,
  };
}

export interface Path {
  nodes: string[];
  cost: number;
  because: string;
}

export function shortestPath(
  nodes: readonly string[],
  edges: readonly Edge[],
  from: string,
  to: string,
): Path | null {
  if (!nodes.includes(from) || !nodes.includes(to)) return null;
  if (edges.some((e) => (e.weight ?? 1) < 0)) {
    throw new SpatialError(
      "A negative edge weight is not a distance, and this refuses to run rather than return the " +
      "confident wrong answer a shortest-path search gives on one.",
    );
  }
  const out = new Map<string, { to: string; weight: number }[]>();
  for (const edge of edges) {
    out.set(edge.from, [...(out.get(edge.from) ?? []), { to: edge.to, weight: edge.weight ?? 1 }]);
    if (edge.directed !== true) {
      out.set(edge.to, [...(out.get(edge.to) ?? []), { to: edge.from, weight: edge.weight ?? 1 }]);
    }
  }
  const cost = new Map<string, number>([[from, 0]]);
  const previous = new Map<string, string>();
  const settled = new Set<string>();
  while (settled.size < nodes.length) {
    let next: string | null = null;
    let best = Infinity;
    for (const [node, c] of cost) {
      if (!settled.has(node) && c < best) { best = c; next = node; }
    }
    if (next === null) break;
    if (next === to) break;
    settled.add(next);
    for (const edge of out.get(next) ?? []) {
      const through = best + edge.weight;
      if (through < (cost.get(edge.to) ?? Infinity)) {
        cost.set(edge.to, through);
        previous.set(edge.to, next);
      }
    }
  }
  if (!cost.has(to)) return null;
  const path: string[] = [to];
  while (path[0] !== from) {
    const step = previous.get(path[0]!);
    if (step === undefined) return null;
    path.unshift(step);
  }
  return {
    nodes: path,
    cost: cost.get(to)!,
    because: `${path.length - 1} step${path.length === 2 ? "" : "s"}, total cost ${cost.get(to)!.toPrecision(6)}. ` +
      "Edges are two-way unless declared directed.",
  };
}
