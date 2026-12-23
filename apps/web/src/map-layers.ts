import type { RasterGrid, ResearchRun } from "./research-run.js";
import { t } from "./i18n.js";
import { spanOf } from "./extent.js";
import { sweepsIn, type Sweep } from "./derivation.js";

/**
 * A map as a stack of georeferenced layers, each bound to the call that produced it.
 *
 * Every geospatial figure this project has shipped so far was a matplotlib PNG — glacier cover over a
 * hillshade, a traced runout, a derived catchment, an impoundment at forty stages. A picture of a map
 * is a claim that the georeferencing, the routing and the fill were right, and none of it can be
 * clicked back to the call that made it. This is the model behind not doing that any more.
 *
 * **Registration is checked rather than assumed**, because the two errors that actually happened in
 * this work were both silent and both produced a plausible-looking picture: a scalar-only inverse
 * projection fed arrays, and a 12 km tile indexed into a 39 km one as though their extents matched.
 * The second was caught only because a number downstream looked wrong. So layers declare their CRS
 * and bounds, this reprojects rather than trusting that somebody already did, and it reports the
 * residual of its own projection instead of trusting it on its shape.
 *
 * **A derived layer carries its validation or is marked unvalidated.** A layer that ranks a thing
 * well and delineates it badly — high AUC, low precision — drawn as a filled mask reads as a map of
 * that thing, and most of the painted pixels are wrong. The honest rendering has to be the default
 * rather than the careful choice, so the score decides it here rather than in the view.
 */

/* ------------------------------------------------------------------------------------- the layers */

export type LayerKind = "hillshade" | "raster" | "mask" | "vector" | "polyline" | "points";

/**
 * What a derived layer was scored against.
 *
 * `against` names the independent thing, because a layer scored against itself is not scored. The
 * baseline is what the same metric gives with no information — an AUC of 0.81 means something only
 * beside the 0.5 that guessing gets, and a precision of 0.25 means something else entirely beside a
 * base rate of 0.06.
 */
export interface LayerValidation {
  against: string;
  metric: string;
  value: number;
  baseline: number | null;
}

/** South, west, north, east, in the layer's own CRS units. */
export type Bounds = [number, number, number, number];

export interface MapLayer {
  layerID: string;
  kind: LayerKind;
  /** Legend text. The only prose this model invents, and it comes from the run's own labels. */
  label: string;
  /** The producing call. `null` is rendered as "no call" and never as a blank. */
  callID: string | null;
  /** The derivation behind it, when the computation panel owns the arithmetic. */
  derivationID: string | null;
  /**
   * Never implied.
   *
   * A raster with bounds and no CRS is a raster in unknown units, and defaulting it to WGS 84 is how
   * a tile in metres gets indexed into a tile in degrees. `null` here is what makes a layer
   * unplaceable rather than plausibly placed.
   */
  crs: string | null;
  bounds: Bounds | null;
  /** Metres or degrees per pixel, rasters only. */
  pixelSize: [number, number] | null;
  opacity: number;
  visible: boolean;
  /** Required when the layer is derived; absent means the view must mark it unvalidated. */
  validation: LayerValidation | null;
  /** The measured extent for the legend — area in km², a length, or a count. */
  extent: string | null;
  /** The grid, for a raster or hillshade. */
  grid: RasterGrid | null;
  /** Longitude/latitude pairs, for a vector, polyline or points layer. */
  geometry: Array<[number, number]> | null;
  /**
   * Closed rings, for a vector or mask layer. `geometry` stays the polyline/point form.
   *
   * A mask can include several disjoint rings. A lake in a braided valley can cover
   * several channels, so drawing just the largest polygon would lose part of it.
   */
  rings: Array<Array<[number, number]>> | null;
  /** Which position on the scrub axis this layer belongs to. `null` is static under the scrub. */
  at: number | null;
}

/* -------------------------------------------------------------------------------- the projection */

/**
 * A CRS as this model understands it. Anything else is `null` and makes the layer unplaceable.
 *
 * Deliberately narrow. A projection library would let this place anything and check nothing, which is
 * how the errors above happened: the failure was never "could not project", it was "projected wrongly
 * and looked fine".
 */
export type Projection =
  | { kind: "wgs84" }
  | { kind: "utm"; zone: number; north: boolean };

export function readCRS(crs: string | null): Projection | null {
  if (crs === null) return null;
  const text = crs.trim();
  if (/^EPSG:4326$/i.test(text) || /^WGS\s*84$/i.test(text)) return { kind: "wgs84" };
  // EPSG:326xx is WGS 84 / UTM north; 327xx is south.
  const epsg = /^EPSG:32([67])(\d{2})$/i.exec(text);
  if (epsg) return { kind: "utm", zone: Number(epsg[2]), north: epsg[1] === "6" };
  // The form a GeoTIFF header hands back: "WGS 84 / UTM zone 45N|WGS 84".
  const named = /UTM\s*zone\s*(\d{1,2})\s*([NS])/i.exec(text);
  if (named) return { kind: "utm", zone: Number(named[1]), north: named[2]!.toUpperCase() === "N" };
  // A compound string whose first component is plain WGS 84.
  if (/^WGS\s*84\b/i.test(text) && !/UTM/i.test(text)) return { kind: "wgs84" };
  return null;
}

const A = 6378137.0;
const F = 1 / 298.257223563;
const K0 = 0.9996;

/**
 * UTM to longitude/latitude, by the series rather than by a lattice.
 *
 * Four corners do not need an interpolated lattice, and a lattice is what went wrong last time: a
 * scalar-only inverse was handed arrays and the result was interpolated from a shape nobody checked.
 * The series is exact to well under a metre over a zone, and `projectionError` below measures that
 * rather than asserting it.
 */
export function utmToLonLat(easting: number, northing: number, zone: number, north: boolean): [number, number] {
  const e2 = F * (2 - F);
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const x = easting - 500000;
  const y = north ? northing : northing - 10000000;
  const m = y / K0;
  const mu = m / (A * (1 - e2 / 4 - (3 * e2 * e2) / 64 - (5 * e2 * e2 * e2) / 256));
  const phi1 =
    mu +
    ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 ** 2) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) +
    ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);
  const sin1 = Math.sin(phi1);
  const cos1 = Math.cos(phi1);
  const tan1 = Math.tan(phi1);
  const ep2 = e2 / (1 - e2);
  const c1 = ep2 * cos1 * cos1;
  const t1 = tan1 * tan1;
  const n1 = A / Math.sqrt(1 - e2 * sin1 * sin1);
  const r1 = (A * (1 - e2)) / (1 - e2 * sin1 * sin1) ** 1.5;
  const d = x / (n1 * K0);
  const lat =
    phi1 -
    ((n1 * tan1) / r1) *
      ((d * d) / 2 -
        ((5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - 9 * ep2) * d ** 4) / 24 +
        ((61 + 90 * t1 + 298 * c1 + 45 * t1 * t1 - 252 * ep2 - 3 * c1 * c1) * d ** 6) / 720);
  const lon =
    (d -
      ((1 + 2 * t1 + c1) * d ** 3) / 6 +
      ((5 - 2 * c1 + 28 * t1 - 3 * c1 * c1 + 8 * ep2 + 24 * t1 * t1) * d ** 5) / 120) /
    cos1;
  return [(zone * 6 - 183) + (lon * 180) / Math.PI, (lat * 180) / Math.PI];
}

/** Longitude/latitude to UTM. Present so the inverse can be measured rather than believed. */
export function lonLatToUTM(lon: number, lat: number, zone: number, north: boolean): [number, number] {
  const e2 = F * (2 - F);
  const ep2 = e2 / (1 - e2);
  const phi = (lat * Math.PI) / 180;
  const lambda = (lon * Math.PI) / 180;
  const lambda0 = ((zone * 6 - 183) * Math.PI) / 180;
  const n = A / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
  const t = Math.tan(phi) ** 2;
  const c = ep2 * Math.cos(phi) ** 2;
  const a1 = Math.cos(phi) * (lambda - lambda0);
  const m =
    A *
    ((1 - e2 / 4 - (3 * e2 * e2) / 64 - (5 * e2 ** 3) / 256) * phi -
      ((3 * e2) / 8 + (3 * e2 * e2) / 32 + (45 * e2 ** 3) / 1024) * Math.sin(2 * phi) +
      ((15 * e2 * e2) / 256 + (45 * e2 ** 3) / 1024) * Math.sin(4 * phi) -
      ((35 * e2 ** 3) / 3072) * Math.sin(6 * phi));
  const easting =
    K0 * n * (a1 + ((1 - t + c) * a1 ** 3) / 6 + ((5 - 18 * t + t * t + 72 * c - 58 * ep2) * a1 ** 5) / 120) + 500000;
  const northing =
    K0 *
      (m +
        n *
          Math.tan(phi) *
          ((a1 * a1) / 2 +
            ((5 - t + 9 * c + 4 * c * c) * a1 ** 4) / 24 +
            ((61 - 58 * t + t * t + 600 * c - 330 * ep2) * a1 ** 6) / 720)) +
    (north ? 0 : 10000000);
  return [easting, northing];
}

/**
 * How far this projection misses by, in metres, at the point it is being used.
 *
 * The check §7.8.2 says was missing the first time. A round trip through the forward and the inverse
 * has to come back to where it started; when it does not, the layer is not placed rather than placed
 * approximately, because "approximately" is what an unnoticed registration error looks like.
 */
export function projectionError(easting: number, northing: number, zone: number, north: boolean): number {
  const [lon, lat] = utmToLonLat(easting, northing, zone, north);
  const [backE, backN] = lonLatToUTM(lon, lat, zone, north);
  return Math.hypot(backE - easting, backN - northing);
}

/** The residual above which a layer is refused rather than drawn. One metre on a 10 m pixel. */
export const PROJECTION_TOLERANCE_M = 1;

/* ------------------------------------------------------------------------------ the registration */

export type RegistrationState = "registered" | "unchecked" | "disjoint";

export interface Registration {
  state: RegistrationState;
  /** How many distinct CRS the visible layers declare. */
  crsCount: number;
  /** Layers that could not be placed at all, with why. */
  unplaceable: Array<{ layerID: string; label: string; why: string }>;
  /** Layers whose declared bounds fall outside the frame. Named, never silently dropped. */
  outside: Array<{ layerID: string; label: string }>;
  /** Layers this model reprojected, and by how far its own projection missed. */
  reprojected: Array<{ layerID: string; from: string; errorMetres: number }>;
  /** What the title bar says. */
  line: string;
}

/** Whether two extents in the same frame overlap at all. */
export function intersects(a: Bounds, b: Bounds): boolean {
  const [aS, aW, aN, aE] = a;
  const [bS, bW, bN, bE] = b;
  return aS < bN && bS < aN && aW < bE && bW < aE;
}

export const union = (boxes: readonly Bounds[]): Bounds | null =>
  boxes.length === 0
    ? null
    : [
        spanOf(boxes.map((b) => b[0]))?.low ?? 0,
        spanOf(boxes.map((b) => b[1]))?.low ?? 0,
        spanOf(boxes.map((b) => b[2]))?.high ?? 0,
        spanOf(boxes.map((b) => b[3]))?.high ?? 0,
      ];

/**
 * Put a layer in the frame's coordinates, or say why it cannot go there.
 *
 * The frame is WGS 84 throughout, so this is where a UTM footprint becomes comparable with a DEM in
 * degrees — which is the exact comparison that was skipped when a 12 km tile was indexed into a 39 km
 * one. Returns the reprojected bounds and the residual of the projection that produced them.
 */
export function placeInFrame(
  layer: MapLayer,
): { bounds: Bounds; from: string | null; errorMetres: number } | { why: string } {
  if (layer.bounds === null) return { why: "no bounds recorded, so it cannot be placed" };
  const projection = readCRS(layer.crs);
  if (projection === null) {
    return {
      why:
        layer.crs === null
          ? "no CRS recorded, and a raster with bounds and no CRS is a raster in unknown units"
          : `${layer.crs} is a CRS this view cannot project from`,
    };
  }
  if (projection.kind === "wgs84") return { bounds: layer.bounds, from: null, errorMetres: 0 };

  const [south, west, north, east] = layer.bounds;
  const error = Math.max(
    projectionError(west, south, projection.zone, projection.north),
    projectionError(east, north, projection.zone, projection.north),
  );
  if (!(error <= PROJECTION_TOLERANCE_M)) {
    return { why: `this view's projection misses by ${error.toFixed(1)} m here, so it is not placed` };
  }
  const [lonW, latS] = utmToLonLat(west, south, projection.zone, projection.north);
  const [lonE, latN] = utmToLonLat(east, north, projection.zone, projection.north);
  return {
    bounds: [Math.min(latS, latN), Math.min(lonW, lonE), Math.max(latS, latN), Math.max(lonW, lonE)],
    from: layer.crs,
    errorMetres: error,
  };
}

/**
 * Whether the visible layers are registered to each other, stated rather than assumed.
 *
 * `unchecked` is a real answer and the honest one whenever something on the frame could not be
 * placed — compositing the rest and saying "registered" would be a claim about the layer that is
 * missing from the claim.
 */
export function registrationOf(layers: readonly MapLayer[], frame: Bounds | null): Registration {
  const visible = layers.filter((layer) => layer.visible);
  const unplaceable: Registration["unplaceable"] = [];
  const outside: Registration["outside"] = [];
  const reprojected: Registration["reprojected"] = [];
  const crsSeen = new Set<string>();

  for (const layer of visible) {
    if (layer.crs !== null) crsSeen.add(layer.crs);
    const placed = placeInFrame(layer);
    if ("why" in placed) {
      unplaceable.push({ layerID: layer.layerID, label: layer.label, why: placed.why });
      continue;
    }
    if (placed.from !== null) {
      reprojected.push({ layerID: layer.layerID, from: placed.from, errorMetres: placed.errorMetres });
    }
    if (frame !== null && !intersects(placed.bounds, frame)) {
      outside.push({ layerID: layer.layerID, label: layer.label });
    }
  }

  const state: RegistrationState =
    unplaceable.length > 0
      ? "unchecked"
      : visible.length > 1 && outside.length === visible.length
        ? "disjoint"
        : "registered";
  const crsCount = crsSeen.size;
  const line =
    state === "unchecked"
      // The same catalogue marker the chip uses, so the title bar does not stay English beside it.
      ? t("chip.registrationUnchecked")
      : state === "disjoint"
        ? "no two layers share this extent"
        : `${crsCount} CRS · registered`;
  return { state, crsCount, unplaceable, outside, reprojected, line };
}

/* ------------------------------------------------------------------------------- the sanity band */

/**
 * A DEM whose samples fall outside its own declared range is refused, with the range shown.
 *
 * Cheap, and it catches the whole class outright: a grid indexed into the wrong extent produces
 * elevations that are not elevations, and a picture of it looks like terrain either way.
 */
export function outOfBand(grid: RasterGrid): string | null {
  let lowest = Infinity;
  let highest = -Infinity;
  for (const row of grid.values) {
    for (const value of row) {
      if (value === null) continue;
      lowest = Math.min(lowest, value);
      highest = Math.max(highest, value);
    }
  }
  if (!Number.isFinite(lowest)) return null;
  // A tenth of the declared span, so a rounding difference is not a refusal.
  const slack = Math.max((grid.max - grid.min) * 0.1, 1e-6);
  if (lowest < grid.min - slack || highest > grid.max + slack) {
    return `sampled ${lowest.toFixed(1)}–${highest.toFixed(1)} against a declared ${grid.min}–${grid.max}`;
  }
  return null;
}

/* ---------------------------------------------------------------------- how a layer should render */

export type Representation = "ramp" | "mask" | "hatched";

/**
 * How a derived layer should be drawn, decided from its score rather than left to whoever draws it.
 *
 * A layer that ranks well and delineates badly — high AUC against a low precision — drawn as a filled
 * mask beside real outlines reads as a map of the thing. At a precision of 0.25, three of every four
 * painted pixels are wrong. So it defaults to a ranked ramp, which claims an ordering and not an
 * extent; and a derived layer with no score at all is hatched and chipped, because an unvalidated
 * layer that looks like a measured one is the same failure with none of the evidence.
 */
export function representationOf(layer: MapLayer): Representation {
  if (layer.derivationID === null) return layer.kind === "mask" ? "mask" : "ramp";
  if (layer.validation === null) return "hatched";
  const { metric, value, baseline } = layer.validation;
  if (/precision/i.test(metric)) {
    // Precision against its own base rate: better than chance is not the same as good enough to paint.
    return baseline !== null && value >= Math.max(baseline * 4, 0.6) ? "mask" : "ramp";
  }
  return "ramp";
}

/* -------------------------------------------------------------------------------- the scrub axis */

export interface ScrubSample {
  at: number;
  /** The quantities this sample produced, for the readout. */
  readout: Array<{ label: string; value: number; unit: string }>;
  callIDs: string[];
  /**
   * The outline this sample computed, if it computed one.
   *
   * Most sweeps never trace a shape at all — the reference run's eleven water levels carry a volume
   * and an area each and not one outline — so `null` here is the ordinary case and not a defect. When
   * a tool does trace one this is where it reaches the map, and when only some samples in a sweep have
   * it, `scrubFrom` says which rather than the axis quietly gaining a shape partway through.
   */
  geometry: Array<[number, number]> | null;
}

export interface ScrubAxis {
  parameter: string;
  unit: string;
  samples: ScrubSample[];
  /**
   * Why there is no geometry to move, when there is not.
   *
   * The reference run swept eleven water levels and recorded a volume and an area for each, and no
   * outline for any of them. An axis with a readout and no shape is the truth; a shape interpolated
   * to fill the frame would be forty lakes nobody computed.
   */
  geometryNote: string | null;
}

/**
 * The scrub axis, from a sweep the computation panel already found.
 *
 * It snaps to computed samples and never interpolates between them, because the intermediate lake was
 * never computed. That is the whole difference between moving through a result and animating a guess.
 */
export function scrubFrom(sweep: Sweep): ScrubAxis {
  const samples = sweep.points.map((point) => ({
    at: point.x,
    readout: [{ label: sweep.resultLabel, value: point.y, unit: sweep.resultUnit }],
    callIDs: point.callIDs,
    geometry: point.geometry,
  }));
  return { parameter: sweep.parameter, unit: sweep.parameterUnit, samples, geometryNote: geometryNoteFor(samples) };
}

/**
 * What the scrub can move besides the readout, said from what the samples actually carry.
 *
 * Written from the data on every call rather than fixed at "no outline for any of them": that
 * sentence stops being true the moment one tool traces a shape, and a note that does not update with
 * the data it describes is exactly the kind of claim this workbench exists to never make.
 */
function geometryNoteFor(samples: readonly ScrubSample[]): string | null {
  const withGeometry = samples.filter((sample) => sample.geometry !== null).length;
  if (withGeometry === 0) {
    return (
      "This sweep recorded a quantity at each step and no outline for any of them, so the axis moves " +
      "the readout and not the map."
    );
  }
  if (withGeometry === samples.length) return null;
  return `Outlines for ${withGeometry} of ${samples.length} samples; the rest move the readout only.`;
}

export function scrubsIn(run: ResearchRun): ScrubAxis[] {
  return sweepsIn(run.calls).map(sweep => {
    const axis = scrubFrom(sweep);
    const represented = axis.samples.filter(sample => sample.geometry !== null || run.map_layers.some(layer =>
      layer.callID !== null && sample.callIDs.includes(layer.callID) && layer.at !== null &&
      Math.abs(layer.at-sample.at)<1e-6 && (layer.rings !== null || layer.geometry !== null)));
    return {...axis, geometryNote: represented.length === axis.samples.length ? null : represented.length === 0
      ? axis.geometryNote : `Outlines for ${represented.length} of ${axis.samples.length} samples; the rest move the readout only.`};
  });
}

/**
 * Whether a layer bound to a scrub position belongs on the canvas at this one.
 *
 * `at: null` is static under the scrub and always belongs, which is every layer this file could draw
 * before a run could supply its own. Anything else belongs only at its own position: a layer for the
 * lake at one stage is a picture of that stage, and showing it at another draws a lake beside its own
 * blockage that nothing computed. With no current sample to compare against, it is left visible rather
 * than suppressed for a reason nobody looking at the map could check.
 */
export function atCurrentSample(layer: MapLayer, currentAt: number | null): boolean {
  if (layer.at === null || currentAt === null) return true;
  return Math.abs(layer.at - currentAt) < 1e-6;
}

/* -------------------------------------------------------------------------------- supplied layers */

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

const KNOWN_KINDS: readonly LayerKind[] = ["hillshade", "raster", "mask", "vector", "polyline", "points"];

function readBounds(raw: unknown): Bounds | null {
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  const parsed = raw.map(num);
  return parsed.every((v): v is number => v !== null) ? (parsed as Bounds) : null;
}

function readPixelSize(raw: unknown): [number, number] | null {
  if (!Array.isArray(raw) || raw.length !== 2) return null;
  const w = num(raw[0]);
  const h = num(raw[1]);
  return w !== null && h !== null ? [w, h] : null;
}

/**
 * A score, or none. `against`, `metric` and `value` are what let a reader judge it, so a validation
 * missing any of the three is not a validation this reader will pass along as one.
 */
function readValidation(raw: unknown): LayerValidation | null {
  if (!isObject(raw)) return null;
  const against = str(raw["against"]);
  const metric = str(raw["metric"]);
  const value = num(raw["value"]);
  if (against === null || metric === null || value === null) return null;
  return { against, metric, value, baseline: num(raw["baseline"]) };
}

function readPoint(raw: unknown): [number, number] | null {
  if (!Array.isArray(raw) || raw.length !== 2) return null;
  const lon = num(raw[0]);
  const lat = num(raw[1]);
  return lon !== null && lat !== null ? [lon, lat] : null;
}

/**
 * One path of points, or none.
 *
 * All of it or none of it: a ring missing one vertex is not a shorter ring, it is a different polygon,
 * so one malformed point drops the whole path rather than closing it over the gap.
 */
function readPath(raw: unknown): Array<[number, number]> | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const points = raw.map(readPoint);
  return points.every((p): p is [number, number] => p !== null) ? points : null;
}

function readRings(raw: unknown): Array<Array<[number, number]>> | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const rings = raw.map(readPath);
  return rings.every((r): r is Array<[number, number]> => r !== null) ? rings : null;
}

/**
 * One layer a run supplied for itself, trusted no further than a call's own output would be.
 *
 * A hardcoded reader cannot invent a `crs` it was never given, and neither does this one: a supplied
 * layer with `bounds` and no `crs` comes back exactly as unplaceable as a derived layer would, and a
 * supplied layer with a `derivationID` and no `validation` comes back exactly as hatched and
 * `UNVALIDATED`. A fixture must not be able to buy credibility a call could not.
 */
function readMapLayer(raw: unknown): MapLayer | null {
  if (!isObject(raw)) return null;
  const layerID = str(raw["layerID"]);
  const label = str(raw["label"]);
  const kind = KNOWN_KINDS.find((item) => item === raw["kind"]);
  // No honest default exists for an identity, a legend line or a kind this model cannot draw.
  if (layerID === null || label === null || kind === undefined) return null;
  return {
    layerID,
    kind,
    label,
    callID: str(raw["callID"]),
    derivationID: str(raw["derivationID"]),
    crs: str(raw["crs"]),
    bounds: readBounds(raw["bounds"]),
    pixelSize: readPixelSize(raw["pixelSize"]),
    opacity: num(raw["opacity"]) ?? 1,
    visible: raw["visible"] !== false,
    validation: readValidation(raw["validation"]),
    extent: str(raw["extent"]),
    // A raster grid is what the hardcoded reader below already builds from a run's own decoded data.
    // Nothing in the reference case — a glacier inventory, a runout, a corridor, a lake per stage —
    // needs one supplied whole, and a JSON file is not where this view wants to start trusting one.
    grid: null,
    geometry: readPath(raw["geometry"]),
    rings: readRings(raw["rings"]),
    at: num(raw["at"]),
  };
}

/**
 * The layers a run supplied for itself, from `map_layers` in its own document.
 *
 * Everything the hardcoded reader below already knows how to draw — a DEM, a station list, a tile
 * footprint — had a layer before this existed. What did not is the finding itself: a glacier
 * inventory, a traced runout, the AOI a run derived, the lake behind a blockage at each stage it
 * computed. Those reach the map through here or they do not reach it at all.
 */
export function readMapLayers(raw: unknown): MapLayer[] {
  if (!isObject(raw)) return [];
  const list = Array.isArray(raw["map_layers"]) ? raw["map_layers"] : [];
  return list.flatMap((entry) => {
    const layer = readMapLayer(entry);
    return layer === null ? [] : [layer];
  });
}

/* ------------------------------------------------------------------------------- reading the run */

const km2 = (value: number): string => `${value.toFixed(1)} km²`;

/**
 * Roughly how many square kilometres a WGS 84 extent covers.
 *
 * For a legend, where the point is "is this the tile I think it is" rather than a cadastral figure.
 * The cosine of the mid-latitude is enough at these sizes and is stated as approximate.
 */
export function areaOf(bounds: Bounds): number {
  const [south, west, north, east] = bounds;
  const mid = ((south + north) / 2) * (Math.PI / 180);
  return (north - south) * 111.32 * ((east - west) * 111.32 * Math.cos(mid));
}

function gridArea(grid: RasterGrid): string | null {
  if (grid.bounds === null) return null;
  const projection = readCRS(grid.crs);
  if (projection === null) return null;
  const [south, west, north, east] = grid.bounds;
  return km2(projection.kind === "utm" ? (north-south)*(east-west)/1e6 : areaOf(grid.bounds));
}

/**
 * Every georeferenced layer the run produced.
 *
 * Built from what the run actually recorded, which means the awkward cases arrive on their own: a
 * DEM with real bounds, an embedding grid with none, a tile header in a different projection, and
 * stations some of which are outside the frame. Those are the cases the panel exists for, and none of
 * them had to be invented.
 */
export function layersOf(run: ResearchRun): MapLayer[] {
  const out: MapLayer[] = [];

  for (const item of run.renderables) {
    if (item.kind !== "raster") continue;
    const grid = item.grid;
    const georeferenced = grid.bounds !== null;
    const elevation = (grid.units ?? "").toLowerCase() === "m";
    if (georeferenced && elevation) {
      // A DEM is drawn twice on purpose: as relief you read the shape from, and as a field you read
      // values off. They answer different questions and either alone is the wrong one half the time.
      out.push({
        layerID: `${item.id}:hillshade`,
        kind: "hillshade",
        label: `${item.label} · relief`,
        callID: item.fromCallIDs[0] ?? null,
        derivationID: null,
        crs: grid.crs,
        bounds: grid.bounds,
        pixelSize: pixelSizeOf(grid),
        opacity: 1,
        visible: true,
        validation: null,
        extent: gridArea(grid),
        grid,
        geometry: null,
        rings: null,
        at: null,
      });
    }
    out.push({
      layerID: item.id,
      kind: "raster",
      label: item.label,
      callID: item.fromCallIDs[0] ?? null,
      // A similarity field is the output of an operator, and saying so is what makes the view ask
      // for its validation.
      derivationID: elevation ? null : item.id,
      crs: grid.crs,
      bounds: grid.bounds,
      pixelSize: pixelSizeOf(grid),
      opacity: elevation ? 0.75 : 0.85,
      visible: !elevation,
      validation: null,
      extent: gridArea(grid),
      grid,
      geometry: null,
      rings: null,
      at: null,
    });
  }

  const stations = pointsOf(run);
  if (stations !== null) out.push(stations);
  const tile = tileFootprintOf(run);
  if (tile !== null) out.push(tile);

  /*
   * What the run computed for itself, appended after everything the hardcoded reader above already
   * knows how to draw. A derived layer's `layerID` wins any collision: it was built from this exact
   * run by code in this repository, and a run's own document claiming the same id is not a reason to
   * let it override what this view already has a stronger reason to trust.
   */
  const seen = new Set(out.map((entry) => entry.layerID));
  for (const layer of run.map_layers) {
    if (seen.has(layer.layerID)) continue;
    seen.add(layer.layerID);
    out.push(layer);
  }
  return out;
}

function pixelSizeOf(grid: RasterGrid): [number, number] | null {
  if (grid.bounds === null || grid.width === 0 || grid.height === 0) return null;
  const [south, west, north, east] = grid.bounds;
  return [(east - west) / grid.width, (north - south) / grid.height];
}

/** The stations, as points. Some of them fall outside the frame, which is a finding and not a bug. */
function pointsOf(run: ResearchRun): MapLayer | null {
  const table = run.renderables.find(
    (item) => item.kind === "table" && /station/i.test(item.label),
  );
  if (table === undefined || table.kind !== "table") return null;
  const geometry = table.rows.flatMap((row): Array<[number, number]> => {
    const lon = Number(row["longitude"]);
    const lat = Number(row["latitude"]);
    return Number.isFinite(lon) && Number.isFinite(lat) ? [[lon, lat]] : [];
  });
  if (geometry.length === 0) return null;
  return {
    layerID: "stations",
    kind: "points",
    label: "Seismic stations",
    callID: table.fromCallIDs[0] ?? null,
    derivationID: null,
    crs: "EPSG:4326",
    // Folded: a station table can hold more rows than a call can carry arguments.
    bounds: [
      spanOf(geometry.map((p) => p[1]))?.low ?? 0,
      spanOf(geometry.map((p) => p[0]))?.low ?? 0,
      spanOf(geometry.map((p) => p[1]))?.high ?? 0,
      spanOf(geometry.map((p) => p[0]))?.high ?? 0,
    ],
    pixelSize: null,
    opacity: 1,
    visible: true,
    validation: null,
    extent: `${geometry.length} stations`,
    grid: null,
    geometry,
    rings: null,
    at: null,
  };
}

/**
 * The embedding tile's footprint, from its header.
 *
 * Worth drawing precisely because of what went wrong with it: a 12 km tile was once indexed into a
 * 39 km DEM as though the two shared an extent, and every number downstream was meaningless while
 * nothing looked wrong. Drawn as an outline against the DEM, that mistake is a rectangle in the wrong
 * place rather than a plausible picture.
 */
function tileFootprintOf(run: ResearchRun): MapLayer | null {
  const tile = run.tile;
  if (tile === null) return null;
  const [width, height] = tile.size;
  const [originX, originY] = tile.origin;
  const [pixelX, pixelY] = tile.pixel;
  if (width <= 0 || height <= 0) return null;
  // A GeoTIFF origin is its top-left, so the northing decreases down the image.
  const south = originY - height * Math.abs(pixelY);
  const east = originX + width * Math.abs(pixelX);
  return {
    layerID: "embedding-tile",
    kind: "vector",
    label: "Embedding tile footprint",
    callID: run.calls.find((call) => call.tool === "describe_embedding_tile")?.callID ?? null,
    derivationID: null,
    crs: tile.crs,
    bounds: [south, originX, originY, east],
    pixelSize: [Math.abs(pixelX), Math.abs(pixelY)],
    opacity: 1,
    visible: true,
    validation: null,
    extent: `${((width * Math.abs(pixelX)) / 1000).toFixed(1)} × ${((height * Math.abs(pixelY)) / 1000).toFixed(1)} km`,
    grid: null,
    geometry: null,
    rings: null,
    at: null,
  };
}

/* ------------------------------------------------------------------------------------ the frames */

export interface MapFrame {
  frameID: string;
  label: string;
  bounds: Bounds;
  layerIDs: string[];
}

/**
 * Layers grouped into the frames they actually share.
 *
 * The reference run holds two DEMs of places 1,300 km apart. Composited over one extent they would be
 * two specks at opposite corners of a frame containing nothing; treated as two frames they are two
 * maps, which is what they are. A map panel that assumes every layer belongs on one frame is the
 * same mistake as assuming two tiles share an extent.
 */
export function framesOf(layers: readonly MapLayer[]): MapFrame[] {
  const placed = layers.flatMap((layer) => {
    const put = placeInFrame(layer);
    return "why" in put ? [] : [{ layer, bounds: put.bounds }];
  });
  /*
   * A frame is defined by what covers ground, not by what is scattered across it.
   *
   * The twenty-six stations span 19°N to 41°N — the run reached for anything that recorded the event,
   * including instruments a thousand kilometres away. Letting them set the extent put a 1 500 km²
   * DEM into a frame twenty degrees tall, where it is a speck. So rasters anchor the frame and
   * everything else joins one it touches; a station outside is reported by `registrationOf`, which is
   * where "outside this extent" belongs.
   */
  const anchors = placed.filter((item) => item.layer.kind === "hillshade" || item.layer.kind === "raster");
  const frames: Array<{ bounds: Bounds; members: typeof placed }> = [];
  for (const item of anchors.length > 0 ? anchors : placed) {
    const home = frames.find((frame) => intersects(frame.bounds, item.bounds));
    if (home) {
      home.members.push(item);
      home.bounds = union([home.bounds, item.bounds])!;
    } else {
      frames.push({ bounds: item.bounds, members: [item] });
    }
  }
  // Everything else joins the frame it overlaps, without moving it.
  if (anchors.length > 0) {
    for (const item of placed) {
      if (anchors.includes(item)) continue;
      const home = frames.find((frame) => intersects(frame.bounds, item.bounds));
      if (home) home.members.push(item);
    }
  }
  // Largest first: the frame with the most layers is the one somebody opened the panel to look at.
  frames.sort((a, b) => b.members.length - a.members.length);
  return frames.map((frame, index) => ({
    frameID: `frame-${index + 1}`,
    label:
      frame.members.find((m) => m.layer.kind === "hillshade")?.layer.label.replace(" · relief", "") ??
      frame.members[0]?.layer.label ??
      `frame ${index + 1}`,
    bounds: frame.bounds,
    layerIDs: frame.members.map((m) => m.layer.layerID),
  }));
}

/* ------------------------------------------------------------------------------------ the legend */

export interface LegendEntry {
  layerID: string;
  label: string;
  kind: LayerKind;
  callID: string | null;
  /** The measured extent, or the reason there is none. */
  extent: string;
  representation: Representation;
  /** Short marks the view renders as chips: UNVALIDATED, OUTSIDE THIS EXTENT, REPROJECTED, NO CALL. */
  marks: string[];
  /** The score, when the layer has one, in the words the legend shows. */
  score: string | null;
  visible: boolean;
}

/**
 * The legend, generated from the layers.
 *
 * Every visible layer appears in it with its measured extent — a layer missing from the legend is a
 * bug and not a style choice, because the legend is the only place a reader can check that what they
 * are looking at is what they think they are looking at.
 *
 * The awkward rows are the point of it: a layer that could not be placed says so instead of being
 * dropped, a layer outside the frame gets a row rather than an absence, and a points layer says how
 * many of its points are actually in view — the twenty-six stations here reach from 19°N to 41°N and
 * two of them are on this map.
 */
export function legendOf(layers: readonly MapLayer[], frame: Bounds | null): LegendEntry[] {
  return layers.map((layer) => {
    const placed = placeInFrame(layer);
    const marks: string[] = [];
    let extent = layer.extent ?? "extent not recorded";

    if ("why" in placed) {
      marks.push("NOT PLACED");
      extent = placed.why;
    } else {
      if (placed.from !== null) marks.push("REPROJECTED");
      if (frame !== null && !intersects(placed.bounds, frame)) marks.push("OUTSIDE THIS EXTENT");
      if (frame !== null && layer.geometry !== null) {
        // How many are actually here. A count of what was fetched, on a map showing two of them, is
        // a caption about a different picture.
        const inside = layer.geometry.filter(
          ([lon, lat]) => lat >= frame[0] && lat <= frame[2] && lon >= frame[1] && lon <= frame[3],
        ).length;
        extent = `${layer.geometry.length} total · ${inside} in this extent`;
        if (inside === 0) marks.push("OUTSIDE THIS EXTENT");
      }
    }
    // Never blank: the runtime not recording a producer is a different statement from there not
    // being one, and a legend row with an empty column says neither.
    if (layer.callID === null) marks.push("NO CALL");
    const representation = representationOf(layer);
    if (representation === "hatched") marks.push("UNVALIDATED");

    return {
      layerID: layer.layerID,
      label: layer.label,
      kind: layer.kind,
      callID: layer.callID,
      extent,
      representation,
      marks,
      score:
        layer.validation === null
          ? null
          : `${layer.validation.metric} ${layer.validation.value}` +
            (layer.validation.baseline === null ? "" : ` against ${layer.validation.baseline}`),
      visible: layer.visible,
    };
  });
}

/* ---------------------------------------------------------------------------------- hit testing */

/** The rectangle a frame was drawn into, in whatever pixels the caller is working in. */
export interface DrawnFrame {
  left: number;
  top: number;
  w: number;
  h: number;
}

/**
 * A pixel in the drawn frame, as longitude and latitude.
 *
 * Through the letterboxed box rather than the whole canvas: the pane outside the frame is not ground,
 * and treating it as ground puts every click a little to one side of what it points at.
 */
export function toWorld(box: DrawnFrame, frame: Bounds, x: number, y: number): [number, number] {
  const [south, west, north, east] = frame;
  return [
    west + ((x - box.left) / Math.max(box.w, 1)) * (east - west),
    north - ((y - box.top) / Math.max(box.h, 1)) * (north - south),
  ];
}

/**
 * Whether a point falls inside a closed ring, by the even-odd rule.
 *
 * Exact for the rings this model ever draws — simple polygons with no self-intersection — and it is
 * what lets a multi-ring layer be hit on its actual shape rather than on the box around every piece of
 * it, which for 207 glaciers scattered across a basin would be most of the basin.
 */
export function pointInRing(ring: ReadonlyArray<[number, number]>, lon: number, lat: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!;
    const b = ring[j]!;
    const crosses = a[1] > lat !== b[1] > lat;
    if (crosses && lon < ((b[0] - a[0]) * (lat - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/**
 * Which layer is under a point, topmost first.
 *
 * A layer with geometry or rings is hit on its actual shape and never on the box around it. Found by
 * clicking the middle of the terrain and being handed the station layer: the twenty-six stations span
 * 19°N to 41°N, so their bounding box covers the whole map while not one of them is on it. A hit test
 * that answers "the box around this is under you" names the wrong layer whenever a layer is scattered
 * — which a point set is, and which a glacier inventory of 207 separate polygons is too.
 */
export function hitLayer(
  layers: readonly MapLayer[],
  lon: number,
  lat: number,
  nearDegrees: number,
): MapLayer | null {
  for (const layer of [...layers].reverse()) {
    if (!layer.visible) continue;
    if (layer.geometry !== null) {
      const near = layer.geometry.some(
        ([pointLon, pointLat]) =>
          Math.abs(pointLon - lon) <= nearDegrees && Math.abs(pointLat - lat) <= nearDegrees,
      );
      if (near) return layer;
      continue;
    }
    if (layer.rings !== null) {
      if (layer.rings.some((ring) => pointInRing(ring, lon, lat))) return layer;
      continue;
    }
    const placed = placeInFrame(layer);
    if ("why" in placed) continue;
    const [south, west, north, east] = placed.bounds;
    if (lat >= south && lat <= north && lon >= west && lon <= east) return layer;
  }
  return null;
}
