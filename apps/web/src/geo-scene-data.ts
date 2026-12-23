import { largestOf } from "./extent.js";
/**
 * A reconstructed geological scene, as the client is allowed to believe it.
 *
 * The existing volume panel renders an index-space cube: `等索引尺度，无深度转换`, said plainly in its
 * own footer. That is honest and it is also the reason it cannot carry the reconstruction requirement,
 * because every question the audience will ask — how deep is that, how far apart are those wells, is
 * this closure above or below that one — is a question about physical space.
 *
 * So this contract is in physical coordinates or it refuses to be a scene. A frame with no CRS, no
 * vertical axis or no extent is rejected here rather than rendered in whatever units happened to
 * arrive, because a picture drawn to the wrong scale does not look wrong; it looks like an answer.
 *
 * **Absence has kinds and they are kept apart**, which is the rule the whole product turns on:
 *
 * | | means |
 * |---|---|
 * | `null` | nobody measured, or nobody looked |
 * | `[]` | somebody looked and there was nothing |
 * | `unsupported` | the reconstruction does not carry this at all |
 *
 * A surface with `null` uncertainty is not a certain surface. A scene with `[]` wells was searched
 * and had none. Collapsing those into "no data" is the failure this file exists to prevent, so the
 * readers below never substitute one for the other and never invent a default.
 */

export class GeoSceneError extends Error {}

/** Where a number lives. Named because a scene without one is not a scene, it is a picture. */
export interface SpatialFrame {
  /** The horizontal coordinate reference system, as an authority code. Never guessed. */
  crs: string;
  /**
   * What the vertical axis is.
   *
   * `twt` is two-way time in milliseconds and is **not** depth. A scene in time may not be labelled
   * with depths, and a closure volume computed from it is not a volume in metres — the plan refuses
   * depth-based closure when the conversion is unsupported, and this is where that refusal starts.
   */
  vertical: "twt_ms" | "tvdss_m" | "md_m";
  /** Down is positive for depth, and for time. Recorded so the sign is never assumed. */
  verticalIncreasesDownward: boolean;
  /** [minX, minY, minZ, maxX, maxY, maxZ] in the frame's own units. */
  extent: readonly [number, number, number, number, number, number];
  /** Horizontal units, so a metre is never silently a foot. */
  horizontalUnit: "m" | "ft";
  /** The vertical datum, or null when the source did not record one. */
  datum: string | null;
}

/** One numeric array the scene points at, verified before it is believed. */
export interface SceneArray {
  url: string;
  sha256: string;
  bytes: number;
  dtype: "float32" | "uint8" | "uint16";
}

/**
 * A reconstructed surface: a horizon, a fault, or one alternative of either.
 *
 * `alternativeOf` is what keeps competing interpretations competing. The plan requires alternative
 * structural interpretations to survive all the way through the calculation and into the picture, and
 * a scene that flattened them into one mesh would have made that impossible in the client no matter
 * what the backend preserved.
 */
export interface SceneSurface {
  surfaceID: string;
  label: string;
  kind: "horizon" | "fault";
  /** Vertex positions and triangle indices, in the scene frame. */
  positions: SceneArray;
  indices: SceneArray;
  /**
   * Per-vertex uncertainty in the frame's vertical unit, or null when none was computed.
   *
   * Null renders as *unshaded*, never as zero. A surface drawn with no uncertainty band because none
   * was computed must not look like a surface whose uncertainty was computed and found to be small.
   */
  uncertainty: SceneArray | null;
  /** Which interpretation this belongs to; surfaces sharing it are one coherent reading. */
  alternativeOf: string | null;
  /** Posterior weight of that interpretation, or null when the ensemble is unweighted. */
  weight: number | null;
  /** Artifact and call ids this surface came from, so the picture can be traced back. */
  evidenceIDs: readonly string[];
}

/**
 * A well path.
 *
 * `surveyed` is the honest half. The plan says do not invent well paths: where only a surface
 * location and a total depth exist, the client must show the documented limited representation
 * rather than a plausible curve. So a vertical stick built from two points says so, and is drawn
 * differently.
 */
export interface SceneWell {
  wellID: string;
  label: string;
  /** Points along the path, in the scene frame. */
  path: SceneArray;
  /** True only when the points came from a deviation survey. False means a constructed stick. */
  surveyed: boolean;
  /** Named intervals along the path. Empty means the wellbore was searched and had none recorded. */
  markers: ReadonlyArray<{ label: string; depth: number; evidenceID: string | null }>;
  evidenceIDs: readonly string[];
}

/**
 * A 3D property field, such as an inverted impedance posterior.
 *
 * `mean` and `uncertainty` are separate arrays on purpose. The plan forbids substituting a MAP
 * surface with translucent padding for a credible interval, and the only structural way to keep that
 * honest is to make the uncertainty a thing the scene either has or does not have.
 */
export interface SceneField {
  fieldID: string;
  label: string;
  /** Physical unit of the mean, e.g. "kg/m^2/s". Never blank: an unlabelled colour scale is a lie. */
  unit: string;
  shape: readonly [number, number, number];
  /** Where the field's own grid sits in the scene frame. */
  origin: readonly [number, number, number];
  spacing: readonly [number, number, number];
  mean: SceneArray;
  /** Standard deviation on the same grid, or null when the result carried none. */
  uncertainty: SceneArray | null;
  /**
   * A mask of where the field is actually constrained, or null when none was supplied.
   *
   * Unobserved regions must stay apparent. A posterior mean extrapolated into a corner nothing
   * measured looks exactly like one the data supported, and that is the difference between a
   * reconstruction and a rendering.
   */
  support: SceneArray | null;
  evidenceIDs: readonly string[];
}

/**
 * The seismic amplitudes, as a volume the scene can cut through.
 *
 * Distinct from `SceneField` and deliberately not a special case of it. A field is a posterior: it has
 * a physical unit, it may carry uncertainty, and its values are a result. Amplitudes are the
 * observation the result was derived from — relative unless the processing preserved them and
 * somebody said so, displayed through a transfer function rather than a physical colour scale, and
 * never to be given a credible interval. Folding the two together would let a reader put an impedance
 * legend on a seismic cube.
 *
 * `levels` is the multiresolution pyramid, coarsest first. Each level is a whole grid at its own
 * spacing, so a distant camera reads one small array instead of striding through a large one. That is
 * the difference between a survey overview that renders and one that stalls the frame: Penobscot's
 * post-stack cube is 601 x 482 x 1501, which is 435 million samples and not something to sample from
 * at full resolution while somebody is dragging.
 */
export interface SceneVolume {
  volumeID: string;
  label: string;
  /** Coarsest first. One level is legal and means no pyramid was built. */
  levels: ReadonlyArray<{
    shape: readonly [number, number, number];
    origin: readonly [number, number, number];
    spacing: readonly [number, number, number];
    amplitudes: SceneArray;
  }>;
  /**
   * What one amplitude unit is, when anybody recorded it.
   *
   * Usually null, and that is the honest answer for a migrated post-stack cube with AGC applied — the
   * Penobscot volume is exactly that. A scene that invented a unit here would invite a reader to
   * treat a display gain as a measurement.
   */
  unit: string | null;
  evidenceIDs: readonly string[];
}

export interface GeoScene {
  sceneID: string;
  /** Bumped whenever the reconstruction changes, so a bookmark cannot silently point at new geometry. */
  revision: number;
  label: string;
  frame: SpatialFrame;
  surfaces: readonly SceneSurface[];
  wells: readonly SceneWell[];
  fields: readonly SceneField[];
  volumes: readonly SceneVolume[];
  /** What this scene does not contain, said outright rather than left as an absence to interpret. */
  limits: readonly string[];
  source: string;
}

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

/**
 * Read an array reference, or refuse.
 *
 * Same rule the volume panel already applies: the URL is app-relative, the digest is a full SHA-256,
 * and the byte count is declared so a truncated download is caught before it is drawn rather than
 * after somebody has interpreted it. Arrays are served through the artifact host, never an arbitrary
 * credentialed external URL.
 */
function readArray(raw: unknown, dtype: SceneArray["dtype"], elements: number): SceneArray | null {
  if (!object(raw)) return null;
  if (raw["dtype"] !== dtype) return null;
  const url = raw["url"];
  if (typeof url !== "string" || !url.startsWith("./") || url.includes("..") || url.includes("\\")) return null;
  if (!/^[a-f0-9]{64}$/.test(String(raw["sha256"]))) return null;
  const width = dtype === "float32" ? 4 : dtype === "uint16" ? 2 : 1;
  if (raw["bytes"] !== elements * width) return null;
  return { url, sha256: String(raw["sha256"]), bytes: elements * width, dtype };
}

/** The frame, or nothing. A scene whose coordinates cannot be trusted is not rendered at all. */
function readFrame(raw: unknown): SpatialFrame | null {
  if (!object(raw)) return null;
  const crs = raw["crs"];
  // A CRS is an authority code, not a free-text hope. "WGS84" alone does not say which projection.
  if (typeof crs !== "string" || !/^[A-Za-z]+:[0-9]+$/.test(crs)) return null;
  const vertical = raw["vertical"];
  if (vertical !== "twt_ms" && vertical !== "tvdss_m" && vertical !== "md_m") return null;
  const unit = raw["horizontalUnit"];
  if (unit !== "m" && unit !== "ft") return null;
  const extent = raw["extent"];
  if (!Array.isArray(extent) || extent.length !== 6 || !extent.every(finite)) return null;
  const [x0, y0, z0, x1, y1, z1] = extent as number[];
  // A zero-width axis is a degenerate box, and it would divide by zero in every normalisation below.
  if (!(x1! > x0!) || !(y1! > y0!) || !(z1! > z0!)) return null;
  return {
    crs,
    vertical,
    verticalIncreasesDownward: raw["verticalIncreasesDownward"] !== false,
    extent: [x0!, y0!, z0!, x1!, y1!, z1!],
    horizontalUnit: unit,
    datum: typeof raw["datum"] === "string" ? raw["datum"] : null,
  };
}

function readSurface(raw: unknown): SceneSurface | null {
  if (!object(raw)) return null;
  const kind = raw["kind"];
  if (kind !== "horizon" && kind !== "fault") return null;
  if (typeof raw["label"] !== "string" || raw["label"] === "") return null;
  const vertices = raw["vertexCount"];
  const triangles = raw["triangleCount"];
  if (!Number.isInteger(vertices) || !Number.isInteger(triangles)) return null;
  if ((vertices as number) < 3 || (triangles as number) < 1) return null;
  // Bounded so a malformed manifest cannot ask the browser for a gigabyte before anything checks it.
  if ((vertices as number) > 8_000_000 || (triangles as number) > 16_000_000) return null;
  const positions = readArray(raw["positions"], "float32", (vertices as number) * 3);
  const indices = readArray(raw["indices"], "uint16", (triangles as number) * 3)
    ?? readArray(raw["indices"], "float32", (triangles as number) * 3);
  if (!positions || !indices) return null;
  return {
    surfaceID: String(raw["surfaceID"] ?? raw["label"]),
    label: raw["label"],
    kind,
    positions,
    indices,
    // Absent and null are the same answer here — nobody computed it — and both must reach the
    // renderer as null so it can decline to shade rather than shade with zero.
    uncertainty: readArray(raw["uncertainty"], "float32", vertices as number),
    alternativeOf: typeof raw["alternativeOf"] === "string" ? raw["alternativeOf"] : null,
    weight: finite(raw["weight"]) && raw["weight"] >= 0 ? raw["weight"] : null,
    evidenceIDs: strings(raw["evidenceIDs"]),
  };
}

function readWell(raw: unknown): SceneWell | null {
  if (!object(raw)) return null;
  if (typeof raw["label"] !== "string" || raw["label"] === "") return null;
  const points = raw["pointCount"];
  if (!Number.isInteger(points) || (points as number) < 2 || (points as number) > 200_000) return null;
  const path = readArray(raw["path"], "float32", (points as number) * 3);
  if (!path) return null;
  const markers = Array.isArray(raw["markers"])
    ? raw["markers"].flatMap((m) =>
        object(m) && typeof m["label"] === "string" && finite(m["depth"])
          ? [{
              label: m["label"],
              depth: m["depth"],
              evidenceID: typeof m["evidenceID"] === "string" ? m["evidenceID"] : null,
            }]
          : [],
      )
    : [];
  return {
    wellID: String(raw["wellID"] ?? raw["label"]),
    label: raw["label"],
    path,
    // Defaults to false. A path is a constructed stick unless the manifest says a survey produced it,
    // because the failure that matters is drawing an invented trajectory as a measured one.
    surveyed: raw["surveyed"] === true,
    markers,
    evidenceIDs: strings(raw["evidenceIDs"]),
  };
}

function readField(raw: unknown): SceneField | null {
  if (!object(raw)) return null;
  if (typeof raw["label"] !== "string" || raw["label"] === "") return null;
  // An unlabelled colour scale is a picture of numbers nobody can read, so a unit is mandatory.
  if (typeof raw["unit"] !== "string" || raw["unit"] === "") return null;
  const shape = raw["shape"];
  if (!Array.isArray(shape) || shape.length !== 3) return null;
  if (!shape.every((n) => Number.isInteger(n) && n > 1 && n <= 2048)) return null;
  const count = (shape as number[]).reduce((a, b) => a * b, 1);
  if (count > 134_217_728) return null;
  const origin = raw["origin"];
  const spacing = raw["spacing"];
  if (!Array.isArray(origin) || origin.length !== 3 || !origin.every(finite)) return null;
  if (!Array.isArray(spacing) || spacing.length !== 3 || !spacing.every(finite)) return null;
  if (!(spacing as number[]).every((s) => s > 0)) return null;
  const mean = readArray(raw["mean"], "float32", count);
  if (!mean) return null;
  return {
    fieldID: String(raw["fieldID"] ?? raw["label"]),
    label: raw["label"],
    unit: raw["unit"],
    shape: shape as [number, number, number],
    origin: origin as [number, number, number],
    spacing: spacing as [number, number, number],
    mean,
    uncertainty: readArray(raw["uncertainty"], "float32", count),
    support: readArray(raw["support"], "uint8", count),
    evidenceIDs: strings(raw["evidenceIDs"]),
  };
}

/**
 * Read a seismic volume and its pyramid.
 *
 * The levels are sorted coarsest first here rather than trusted to arrive that way, because the level
 * chosen for a distance is chosen by index and a manifest that listed them the other way round would
 * silently pick the largest array for the furthest camera — the exact inversion of the point.
 */
function readVolume(raw: unknown): SceneVolume | null {
  if (!object(raw)) return null;
  if (typeof raw["label"] !== "string" || raw["label"] === "") return null;
  if (!Array.isArray(raw["levels"]) || raw["levels"].length === 0) return null;
  const levels = raw["levels"].flatMap((l): SceneVolume["levels"][number][] => {
    if (!object(l)) return [];
    const shape = l["shape"];
    if (!Array.isArray(shape) || shape.length !== 3) return [];
    if (!shape.every((n) => Number.isInteger(n) && n > 1 && n <= 4096)) return [];
    const count = (shape as number[]).reduce((a, b) => a * b, 1);
    if (count > 268_435_456) return [];
    const origin = l["origin"];
    const spacing = l["spacing"];
    if (!Array.isArray(origin) || origin.length !== 3 || !origin.every(finite)) return [];
    if (!Array.isArray(spacing) || spacing.length !== 3 || !spacing.every(finite)) return [];
    if (!(spacing as number[]).every((v) => v > 0)) return [];
    // uint8 is the ordinary case: a display cube quantised for the wire, which is what a transfer
    // function reads. float32 is allowed for a volume nobody has quantised yet.
    const amplitudes = readArray(l["amplitudes"], "uint8", count) ?? readArray(l["amplitudes"], "float32", count);
    if (!amplitudes) return [];
    return [{
      shape: shape as [number, number, number],
      origin: origin as [number, number, number],
      spacing: spacing as [number, number, number],
      amplitudes,
    }];
  });
  if (levels.length === 0) return null;
  levels.sort((a, b) => a.shape[0] * a.shape[1] * a.shape[2] - b.shape[0] * b.shape[1] * b.shape[2]);
  return {
    volumeID: String(raw["volumeID"] ?? raw["label"]),
    label: raw["label"],
    levels,
    unit: typeof raw["unit"] === "string" && raw["unit"] !== "" ? raw["unit"] : null,
    evidenceIDs: strings(raw["evidenceIDs"]),
  };
}

/**
 * Read a scene manifest, keeping only what checks out.
 *
 * A surface that fails is dropped and the scene survives, because a reconstruction missing one fault
 * is still worth looking at. A *frame* that fails takes the whole scene with it, because everything
 * else is only meaningful inside it. That asymmetry is the point: the parts are optional and the
 * coordinate system is not.
 */
export function readGeoScenes(raw: unknown): GeoScene[] {
  if (!object(raw) || !Array.isArray(raw["scenes"])) return [];
  return raw["scenes"].flatMap((s): GeoScene[] => {
    if (!object(s) || typeof s["label"] !== "string") return [];
    const frame = readFrame(s["frame"]);
    if (!frame) return [];
    const surfaces = Array.isArray(s["surfaces"])
      ? s["surfaces"].flatMap((x) => { const r = readSurface(x); return r ? [r] : []; })
      : [];
    const wells = Array.isArray(s["wells"])
      ? s["wells"].flatMap((x) => { const r = readWell(x); return r ? [r] : []; })
      : [];
    const fields = Array.isArray(s["fields"])
      ? s["fields"].flatMap((x) => { const r = readField(x); return r ? [r] : []; })
      : [];
    const volumes = Array.isArray(s["volumes"])
      ? s["volumes"].flatMap((x) => { const r = readVolume(x); return r ? [r] : []; })
      : [];
    const revision = Number.isInteger(s["revision"]) ? (s["revision"] as number) : 1;
    return [{
      sceneID: String(s["sceneID"] ?? s["label"]),
      revision,
      label: s["label"],
      frame,
      surfaces,
      wells,
      fields,
      volumes,
      limits: strings(s["limits"]),
      source: typeof s["source"] === "string" ? s["source"] : "Source not recorded",
    }];
  });
}

/**
 * How many of a scene's declared parts were refused, so the panel can say so.
 *
 * Silently dropping a malformed surface would leave a reader looking at four faults where the
 * reconstruction has five, with nothing on screen to suggest a difference. Counting the shortfall is
 * what turns that into a statement.
 */
export function refusedCounts(raw: unknown, scene: GeoScene): { surfaces: number; wells: number; fields: number } {
  const declared = (key: string): number => {
    if (!object(raw) || !Array.isArray(raw["scenes"])) return 0;
    const match = raw["scenes"].find((s) => object(s) && String(s["sceneID"] ?? s["label"]) === scene.sceneID);
    return object(match) && Array.isArray(match[key]) ? (match[key] as unknown[]).length : 0;
  };
  return {
    surfaces: declared("surfaces") - scene.surfaces.length,
    wells: declared("wells") - scene.wells.length,
    fields: declared("fields") - scene.fields.length,
  };
}

/**
 * The scene's own aspect, so it is drawn to shape rather than to a cube.
 *
 * The existing viewer normalises all three axes to a unit box, which makes a 12 km survey over 4 km of
 * section look like a cube — the single most misleading thing a subsurface picture can do, because
 * every dip, every fault throw and every apparent thickness is then wrong by whatever the aspect
 * happened to be.
 *
 * `exaggeration` is applied to the vertical axis only, and the panel shows its value, because
 * vertical exaggeration is normal in this field and undeclared exaggeration is not.
 */
export function sceneAspect(frame: SpatialFrame, exaggeration = 1): { x: number; y: number; z: number } {
  const [x0, y0, z0, x1, y1, z1] = frame.extent;
  const widths = [x1 - x0, y1 - y0, (z1 - z0) * exaggeration];
  const largest = largestOf(widths) ?? 0;
  return { x: widths[0]! / largest, y: widths[1]! / largest, z: widths[2]! / largest };
}
