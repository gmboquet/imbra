import { sceneAspect, type GeoScene, type SceneField, type SceneSurface, type SceneWell } from "./geo-scene-data.js";
import { t as tt } from "./i18n.js";

/**
 * The rendering half of the geological scene, kept apart from the panel that mounts it.
 *
 * Separated because everything here is arithmetic that can be checked without a browser: where a
 * point in the survey lands in the scene's box, what a camera orbit does to a position, how a
 * colour scale maps a value, whether a ray hits a well. The panel wires those to Three.js and to
 * the workspace; this decides what the answers are.
 *
 * That split is the reason any of it is testable. The existing volume panel puts its camera
 * arithmetic, its colour ramp and its pointer handling inside one 876-character line, so none of it
 * can be exercised without a WebGL context — and consequently none of it ever has been.
 */

export class SceneViewError extends Error {}

/** A position in the scene's own physical frame. */
export interface ScenePoint {
  x: number;
  y: number;
  z: number;
}

/**
 * Map a physical position into the normalised box the renderer draws in.
 *
 * Renderers want a bounded, origin-centred box; geology arrives in UTM eastings with six digits and
 * two-way times in milliseconds. Doing this conversion in one named place is what keeps the two from
 * being confused — and the aspect ratio comes from the frame, so the box is the survey's shape and
 * not a cube.
 *
 * The vertical flip is not cosmetic. Depth and two-way time both increase downwards while a
 * renderer's Y increases upwards, so a scene drawn without this is upside down: the shallowest
 * horizon sits at the bottom and every structural high reads as a low.
 */
export function toBox(scene: GeoScene, point: ScenePoint, exaggeration = 1): ScenePoint {
  const [x0, y0, z0, x1, y1, z1] = scene.frame.extent;
  const aspect = sceneAspect(scene.frame, exaggeration);
  const unit = (v: number, lo: number, hi: number): number => (v - lo) / (hi - lo) - 0.5;
  const vertical = unit(point.z, z0, z1);
  return {
    x: unit(point.x, x0, x1) * aspect.x,
    y: (scene.frame.verticalIncreasesDownward ? -vertical : vertical) * aspect.z,
    z: unit(point.y, y0, y1) * aspect.y,
  };
}

/** The inverse, so a click in the box can be reported in the units the survey uses. */
export function fromBox(scene: GeoScene, point: ScenePoint, exaggeration = 1): ScenePoint {
  const [x0, y0, z0, x1, y1, z1] = scene.frame.extent;
  const aspect = sceneAspect(scene.frame, exaggeration);
  const real = (v: number, lo: number, hi: number): number => (v + 0.5) * (hi - lo) + lo;
  const vertical = scene.frame.verticalIncreasesDownward ? -point.y : point.y;
  return {
    x: real(point.x / aspect.x, x0, x1),
    y: real(point.z / aspect.y, y0, y1),
    z: real(vertical / aspect.z, z0, z1),
  };
}

/**
 * Where the camera sits, in the terms a person manipulates it with.
 *
 * Spherical rather than a matrix, because the three things a reader does to a subsurface view are
 * spin it, tilt it and get closer — and because a bookmark has to be a few numbers somebody can read
 * in a manifest, compare between two runs and see is the same view.
 */
export interface CameraState {
  /** Radians around the vertical axis. */
  azimuth: number;
  /** Radians from the horizontal plane. Clamped away from the poles, where orbit degenerates. */
  elevation: number;
  /** Multiples of the box's largest dimension. */
  distance: number;
  /** What the camera looks at, in box coordinates. */
  target: ScenePoint;
}

export const DEFAULT_CAMERA: CameraState = {
  azimuth: Math.PI * 0.25,
  elevation: Math.PI * 0.18,
  distance: 2.4,
  target: { x: 0, y: 0, z: 0 },
};

/**
 * Straight up and straight down are excluded.
 *
 * At the pole the azimuth stops meaning anything and the view rolls as it crosses, which reads to
 * somebody dragging as the model spinning on its own. Every orbit control does this; it is written
 * down because the existing viewer does not and its rotation can be driven past vertical.
 */
export const ELEVATION_LIMIT = Math.PI / 2 - 0.02;

/** Distance bounds, so a scroll cannot put the camera inside the geology or in the next county. */
export const DISTANCE_RANGE: readonly [number, number] = [0.4, 12];

export function orbit(camera: CameraState, dAzimuth: number, dElevation: number): CameraState {
  return {
    ...camera,
    azimuth: camera.azimuth + dAzimuth,
    elevation: Math.max(-ELEVATION_LIMIT, Math.min(ELEVATION_LIMIT, camera.elevation + dElevation)),
  };
}

export function dolly(camera: CameraState, factor: number): CameraState {
  const [near, far] = DISTANCE_RANGE;
  return { ...camera, distance: Math.max(near, Math.min(far, camera.distance * factor)) };
}

/**
 * Slide the point the camera looks at, in the plane of the screen.
 *
 * In screen terms, not world terms: dragging right must move the scene right whatever direction the
 * camera happens to be facing, and a pan implemented on world axes reverses itself as soon as the
 * view passes ninety degrees.
 */
export function pan(camera: CameraState, dRight: number, dUp: number): CameraState {
  const right = { x: Math.cos(camera.azimuth), y: 0, z: -Math.sin(camera.azimuth) };
  const up = {
    x: -Math.sin(camera.azimuth) * Math.sin(camera.elevation),
    y: Math.cos(camera.elevation),
    z: -Math.cos(camera.azimuth) * Math.sin(camera.elevation),
  };
  return {
    ...camera,
    target: {
      x: camera.target.x + right.x * dRight + up.x * dUp,
      y: camera.target.y + right.y * dRight + up.y * dUp,
      z: camera.target.z + right.z * dRight + up.z * dUp,
    },
  };
}

/** The camera's position in box coordinates, which is what the renderer actually needs. */
export function cameraPosition(camera: CameraState): ScenePoint {
  const horizontal = Math.cos(camera.elevation) * camera.distance;
  return {
    x: camera.target.x + Math.sin(camera.azimuth) * horizontal,
    y: camera.target.y + Math.sin(camera.elevation) * camera.distance,
    z: camera.target.z + Math.cos(camera.azimuth) * horizontal,
  };
}

/**
 * A saved view.
 *
 * Carries the scene revision, so reopening a bookmark against a changed reconstruction can say the
 * geometry moved rather than quietly showing a different scene from the same angle. A reviewer who
 * saved "the view that shows the spill point" needs to be told when the spill point has been
 * recomputed, not shown the new one as though nothing happened.
 */
export interface CameraBookmark {
  label: string;
  sceneID: string;
  revision: number;
  camera: CameraState;
}

export function bookmarkMatches(bookmark: CameraBookmark, scene: GeoScene): "same" | "restructured" | "other-scene" {
  if (bookmark.sceneID !== scene.sceneID) return "other-scene";
  return bookmark.revision === scene.revision ? "same" : "restructured";
}

/**
 * A colour ramp for a property field.
 *
 * Perceptually ordered and printable in greyscale, because these figures end up in a film and in a
 * document. Diverging ramps are deliberately not offered: a diverging scale asserts a meaningful
 * midpoint, and impedance has none.
 */
const RAMP: ReadonlyArray<readonly [number, number, number]> = [
  [12, 32, 62], [24, 74, 108], [30, 120, 128], [86, 160, 108],
  [180, 186, 84], [236, 190, 96], [246, 148, 84], [226, 92, 78],
];

/**
 * Colour for a value, with the unobserved case kept separate.
 *
 * `supported: false` returns a neutral grey rather than a ramp colour. A posterior mean extrapolated
 * into a region nothing measured has a number, and drawing that number in the same palette as a
 * constrained one is how a reconstruction starts asserting things it does not know.
 */
export function rampColour(value: number, low: number, high: number, supported = true): [number, number, number] {
  if (!supported) return [104, 108, 112];
  if (!Number.isFinite(value) || !(high > low)) return [104, 108, 112];
  const t = Math.max(0, Math.min(1, (value - low) / (high - low)));
  const at = t * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(at));
  const f = at - i;
  const a = RAMP[i]!;
  const b = RAMP[i + 1]!;
  return [
    Math.round(a[0] + (b[0] - a[0]) * f),
    Math.round(a[1] + (b[1] - a[1]) * f),
    Math.round(a[2] + (b[2] - a[2]) * f),
  ];
}

/**
 * A transfer function for seismic amplitudes.
 *
 * Not the property ramp, and the separation is the point. Amplitudes are signed and their zero is
 * meaningful — a trough is not a small peak — so they get a symmetric grey-to-colour scale centred on
 * zero, which is what every seismic display in the field uses and what an interpreter's eye is
 * trained on. Running them through the sequential property ramp would put "high impedance" colours on
 * a positive reflection coefficient and imply a physical reading the cube does not carry.
 *
 * `gain` scales before clipping. It is a display control and the panel says so, because the plan is
 * explicit that no cosmetic contrast change may silently alter a scientific comparison.
 */
export function amplitudeColour(value: number, gain = 1): [number, number, number] {
  if (!Number.isFinite(value)) return [40, 44, 48];
  const t = Math.max(-1, Math.min(1, value * gain));
  const magnitude = Math.abs(t);
  // Blue for one polarity, red for the other, meeting at a neutral mid — and the neutral is where
  // zero is, not where the middle of the data happens to fall.
  const [r, g, b] = t >= 0 ? [214, 78, 62] : [58, 104, 196];
  const base = 176;
  return [
    Math.round(base + (r - base) * magnitude),
    Math.round(base + (g - base) * magnitude),
    Math.round(base + (b - base) * magnitude),
  ];
}

/** One entry of a colour legend: the swatch and the value it stands for. */
export interface LegendStop {
  colour: [number, number, number];
  value: number;
}

/**
 * A legend for a property field.
 *
 * The plan requires that "physical units and color scales are visible". Until this the unit reached
 * the reader only when they clicked something, which means a scene nobody clicked was a picture of
 * unlabelled colours — and an unlabelled colour scale is not a weaker figure, it is an unreadable one.
 */
export function legendStops(low: number, high: number, count = 6): LegendStop[] {
  if (!(high > low)) return [];
  return Array.from({ length: count }, (_, i) => {
    const value = low + ((high - low) * i) / (count - 1);
    return { colour: rampColour(value, low, high), value };
  });
}

/** The same, for amplitudes, which are symmetric about zero rather than spanning a data range. */
export function amplitudeLegend(gain = 1, count = 5): LegendStop[] {
  return Array.from({ length: count }, (_, i) => {
    const value = -1 + (2 * i) / (count - 1);
    return { colour: amplitudeColour(value, gain), value };
  });
}

/**
 * Which pyramid level to read at a given camera distance.
 *
 * Chosen by index into a coarsest-first list, so the furthest camera gets the smallest array. The
 * clamp matters more than the thresholds: a volume with one level must return 0 rather than an index
 * nothing holds, and that is the ordinary case for a cube nobody has tiled yet.
 */
export function levelFor(distance: number, levels: number): number {
  if (levels <= 1) return 0;
  const wanted = distance <= 1.2 ? levels - 1 : distance <= 3 ? Math.floor((levels - 1) / 2) : 0;
  return Math.max(0, Math.min(levels - 1, wanted));
}

/**
 * How far apart to draw the exploded layers.
 *
 * Zero is not exploded. The plan asks for cutaway and exploded-layer inspection "with an explicit
 * exploded-view indicator", because a separated stack of horizons is a picture of geology that does
 * not exist — and a reader arriving at a screenshot of one, with no indicator, would read the gaps as
 * real stratigraphic thickness.
 */
export function explodedOffset(index: number, count: number, amount: number): number {
  if (amount === 0 || count <= 1) return 0;
  // Centred, so the stack expands about its middle rather than drifting off the top of the box.
  return (index - (count - 1) / 2) * amount;
}

/**
 * What the scene can and cannot show, worked out from the scene rather than assumed.
 *
 * Every one of these drives a control that is either offered or explained. A greyed button with no
 * reason is indistinguishable from a broken one, and the plan's requirement that unobserved regions
 * stay apparent only means something if the interface says when it has no uncertainty to show.
 */
export interface SceneCapability {
  /** Uncertainty exists somewhere in this scene. */
  uncertainty: boolean;
  /** Seismic amplitudes are present, so the volume controls mean something. */
  volume: boolean;
  /** A prior field exists alongside the posterior, so the two can be compared. */
  priorComparison: boolean;
  /** Why not, when not. */
  priorBecause: string | null;
  /** Why not, when not. Null when it is available. */
  uncertaintyBecause: string | null;
  /** More than one structural interpretation is present. */
  alternatives: readonly string[];
  /** Wells whose path was surveyed rather than constructed. */
  surveyedWells: number;
  constructedWells: number;
  /** True when the vertical axis is time, so nothing may be labelled as a depth. */
  timeDomain: boolean;
}

export function capabilityOf(scene: GeoScene): SceneCapability {
  const withUncertainty =
    scene.fields.some((f) => f.uncertainty !== null) || scene.surfaces.some((s) => s.uncertainty !== null);
  const alternatives = [...new Set(
    scene.surfaces.map((s) => s.alternativeOf).filter((a): a is string => a !== null),
  )].sort();
  /*
   * A prior is a second field whose id ends `:prior`, paired with the posterior it belongs to. Named
   * by convention rather than by a flag because the pairing has to survive a manifest written by
   * anybody, and a convention a producer can see in one example is more likely to be followed than a
   * boolean they have to be told about.
   */
  const priors = scene.fields.filter((f) => f.fieldID.endsWith(":prior"));
  const paired = priors.some((p) =>
    scene.fields.some((f) => f.fieldID === p.fieldID.slice(0, -":prior".length)),
  );
  return {
    volume: scene.volumes.length > 0,
    priorComparison: paired,
    priorBecause: paired
      ? null
      : priors.length > 0
        ? "A prior field is present but the posterior it belongs to is not, so there is nothing to compare it against."
        : "This scene carries no prior field, so prior and posterior cannot be shown side by side.",
    uncertainty: withUncertainty,
    uncertaintyBecause: withUncertainty
      ? null
      : scene.fields.length === 0 && scene.surfaces.length === 0
        ? "This scene has no surfaces or fields to carry uncertainty."
        : "Nothing in this scene arrived with uncertainty. That is not the same as an uncertainty of zero.",
    alternatives,
    surveyedWells: scene.wells.filter((w) => w.surveyed).length,
    constructedWells: scene.wells.filter((w) => !w.surveyed).length,
    timeDomain: scene.frame.vertical === "twt_ms",
  };
}

/**
 * A rolling frame-rate estimate.
 *
 * The plan sets a 30 fps target on the presentation machine, and the existing viewer cannot be held
 * to it because it has no render loop at all — it draws on interaction, so there is no rate to
 * measure. This is the measurement, and the panel shows it, because a performance requirement nobody
 * can see the current value of is a requirement nobody will notice failing.
 *
 * A median over the window rather than a mean: one frame that hit a texture upload doubles a mean and
 * moves a median hardly at all, and the question is what it usually does.
 */
export class FrameRate {
  private readonly durations: number[] = [];
  private last: number | null = null;
  private dropped = 0;

  constructor(private readonly window = 60) {}

  sample(now: number): void {
    if (this.last !== null) {
      const delta = now - this.last;
      // A tab that was backgrounded produces a single enormous gap, which is a fact about the tab and
      // not about the renderer. Dropped rather than allowed to poison the window.
      if (delta > 0 && delta < 1000) {
        this.durations.push(delta);
        if (this.durations.length > this.window) this.durations.shift();
        this.dropped = 0;
      } else {
        this.dropped += 1;
      }
    }
    this.last = now;
  }

  /** Frames per second, or null until enough frames have been seen to say anything. */
  get median(): number | null {
    if (this.durations.length < 10) return null;
    const sorted = [...this.durations].sort((a, b) => a - b);
    const middle = sorted[Math.floor(sorted.length / 2)]!;
    return middle > 0 ? 1000 / middle : null;
  }

  /**
   * What to say about the rate, including the case where there is nothing to say.
   *
   * A browser throttles `requestAnimationFrame` in a tab nobody is looking at, so every gap exceeds
   * the window and every sample is dropped — correct behaviour, and it left the readout saying
   * "measuring…" forever. That is the wrong sentence: it implies a measurement is coming. `throttled`
   * says the renderer is not being asked to draw, which is a different fact from a slow renderer and
   * from one that has not been timed yet.
   */
  get status(): { kind: "measuring" } | { kind: "throttled" } | { kind: "measured"; fps: number } {
    const median = this.median;
    if (median !== null) return { kind: "measured", fps: median };
    // Three consecutive gaps past a second is not a slow frame, it is a tab that is not being drawn.
    return this.dropped >= 3 ? { kind: "throttled" } : { kind: "measuring" };
  }

  reset(): void {
    this.durations.length = 0;
    this.last = null;
    this.dropped = 0;
  }
}

/**
 * Which parts of a scene to draw at a given distance.
 *
 * Not an optimisation dressed up: at survey overview the individual triangles of a fault are smaller
 * than a pixel, so drawing all of them costs the frame budget and shows nothing. The rule is stated
 * in terms of what is legible rather than in terms of a triangle count, because the reason to drop
 * detail is that it cannot be seen.
 */
export function detailFor(distance: number): { surfaces: "full" | "decimated"; wells: boolean; fieldStride: number } {
  if (distance <= 1.2) return { surfaces: "full", wells: true, fieldStride: 1 };
  if (distance <= 3) return { surfaces: "full", wells: true, fieldStride: 2 };
  return { surfaces: "decimated", wells: true, fieldStride: 4 };
}

/** What a click found, with enough to say where it is and where it came from. */
export interface Pick {
  kind: "surface" | "well" | "field";
  id: string;
  label: string;
  /** In the scene's own units, so the readout is in metres or milliseconds and never in box units. */
  at: ScenePoint;
  /** The value under the cursor and its unit, when the picked thing carries one. */
  value: { amount: number; unit: string } | null;
  evidenceIDs: readonly string[];
}

/** A one-line description of a pick, in the frame's units, with the vertical named for what it is. */
export function describePick(pick: Pick, scene: GeoScene): string {
  const unit = scene.frame.horizontalUnit;
  const verticalName = scene.frame.vertical === "twt_ms" ? "TWT" : tt("geoscience.depth");
  const verticalUnit = scene.frame.vertical === "twt_ms" ? "ms" : "m";
  const where =
    `${pick.at.x.toFixed(0)} ${unit} E · ${pick.at.y.toFixed(0)} ${unit} N · ` +
    `${verticalName} ${pick.at.z.toFixed(0)} ${verticalUnit}`;
  const value = pick.value ? ` · ${pick.value.amount.toPrecision(4)} ${pick.value.unit}` : "";
  return `${pick.label} — ${where}${value}`;
}

/**
 * Sample a field at a physical position, or say why not.
 *
 * Nearest-neighbour rather than interpolated. An interpolated value between two posterior cells is a
 * number the posterior never produced, and this readout is used to check the picture against the
 * source arrays — where an invented intermediate value would defeat the whole purpose.
 */
export function sampleField(
  field: SceneField,
  values: Float32Array,
  support: Uint8Array | null,
  at: ScenePoint,
): { amount: number; supported: boolean } | null {
  const index = (v: number, origin: number, spacing: number, n: number): number | null => {
    const i = Math.round((v - origin) / spacing);
    return i >= 0 && i < n ? i : null;
  };
  const i = index(at.x, field.origin[0], field.spacing[0], field.shape[0]);
  const j = index(at.y, field.origin[1], field.spacing[1], field.shape[1]);
  const k = index(at.z, field.origin[2], field.spacing[2], field.shape[2]);
  if (i === null || j === null || k === null) return null;
  const flat = (i * field.shape[1] + j) * field.shape[2] + k;
  const amount = values[flat];
  if (amount === undefined || !Number.isFinite(amount)) return null;
  // No support array means support was not recorded, which is not the same as unsupported everywhere.
  return { amount, supported: support === null ? true : support[flat] !== 0 };
}

/** Low and high for a field's colour scale, ignoring anything the support mask excludes. */
export function fieldRange(values: Float32Array, support: Uint8Array | null): { low: number; high: number } | null {
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < values.length; i += 1) {
    if (support !== null && support[i] === 0) continue;
    const v = values[i]!;
    if (!Number.isFinite(v)) continue;
    if (v < low) low = v;
    if (v > high) high = v;
  }
  return low <= high ? { low, high } : null;
}

/** Everything a scene declares it does not contain, plus what the reader can work out for themselves. */
export function limitsOf(scene: GeoScene): string[] {
  const capability = capabilityOf(scene);
  const said = [...scene.limits];
  if (capability.timeDomain) {
    said.push("Vertical axis: two-way time; no depth conversion available.");
  }
  if (!capability.uncertainty && capability.uncertaintyBecause) said.push(capability.uncertaintyBecause);
  if (capability.constructedWells > 0) {
    said.push(
      `${capability.constructedWells} of ${scene.wells.length} well paths were constructed from a surface ` +
      `location and a depth rather than a deviation survey, and are drawn as sticks to say so.`,
    );
  }
  if (capability.alternatives.length > 1) {
    said.push(`${capability.alternatives.length} structural interpretations are present; only one is shown at a time.`);
  }
  return said;
}

/**
 * Where along a well path a marker at a given depth sits.
 *
 * Interpolated between the two survey stations that bracket it, because a marker is picked at a depth
 * and a path is sampled at stations — snapping to the nearest station would put a top tens of metres
 * from where it was picked in a deviated well, which is exactly the error the depth was recorded to
 * avoid.
 *
 * Returns null when the depth is outside the path. A marker below total depth is a data problem and
 * clamping it to the shoe would draw it as though the well reached it.
 */
export function markerPosition(
  path: Float32Array,
  depth: number,
  verticalIncreasesDownward: boolean,
): ScenePoint | null {
  const points = path.length / 3;
  if (points < 2) return null;
  const verticalAt = (i: number): number => path[i * 3 + 2]!;
  const deeper = (a: number, b: number): boolean => (verticalIncreasesDownward ? a <= b : a >= b);
  for (let i = 0; i < points - 1; i += 1) {
    const a = verticalAt(i);
    const b = verticalAt(i + 1);
    if (!deeper(a, depth) || !deeper(depth, b)) continue;
    const span = b - a;
    const t = span === 0 ? 0 : (depth - a) / span;
    return {
      x: path[i * 3]! + (path[(i + 1) * 3]! - path[i * 3]!) * t,
      y: path[i * 3 + 1]! + (path[(i + 1) * 3 + 1]! - path[i * 3 + 1]!) * t,
      z: depth,
    };
  }
  return null;
}

/** Surfaces belonging to one interpretation, or all of them when no alternative is chosen. */
export function surfacesFor(scene: GeoScene, alternative: string | null): SceneSurface[] {
  if (alternative === null) return [...scene.surfaces];
  return scene.surfaces.filter((s) => s.alternativeOf === alternative || s.alternativeOf === null);
}

/** Wells sorted so the readout is stable between renders rather than following manifest order. */
export function orderedWells(scene: GeoScene): SceneWell[] {
  return [...scene.wells].sort((a, b) => a.label.localeCompare(b.label));
}
