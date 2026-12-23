import assert from "node:assert/strict";
import test from "node:test";

import { readGeoScenes, refusedCounts, sceneAspect } from "../dist/src/geo-scene-data.js";
import {
  DEFAULT_CAMERA,
  DISTANCE_RANGE,
  ELEVATION_LIMIT,
  FrameRate,
  bookmarkMatches,
  cameraPosition,
  capabilityOf,
  describePick,
  amplitudeColour,
  amplitudeLegend,
  detailFor,
  dolly,
  explodedOffset,
  legendStops,
  levelFor,
  fieldRange,
  fromBox,
  limitsOf,
  markerPosition,
  orbit,
  pan,
  rampColour,
  sampleField,
  surfacesFor,
  toBox,
} from "../dist/src/geo-scene-view.js";

/*
 * The reconstructed scene, checked where it can be checked.
 *
 * All of this is arithmetic — where a survey coordinate lands in the drawing box, what an orbit does
 * to a camera, whether a colour says "unobserved" — and none of it needs a GPU. That is the reason it
 * is in its own module: the existing volume panel holds the same kind of arithmetic inside an
 * 876-character line alongside its WebGL calls, so it can only be exercised by looking at it.
 */

const digest = (n) => String(n).padStart(64, "0").replace(/[^0-9a-f]/g, "0");
const array = (dtype, elements, seed = 1) => ({
  url: `./arrays/${seed}.bin`,
  sha256: digest(seed),
  bytes: elements * (dtype === "float32" ? 4 : dtype === "uint16" ? 2 : 1),
  dtype,
});

const frame = (over = {}) => ({
  crs: "EPSG:32620",
  vertical: "twt_ms",
  verticalIncreasesDownward: true,
  extent: [730000, 4850000, 0, 742000, 4862000, 4000],
  horizontalUnit: "m",
  datum: "MSL",
  ...over,
});

const manifest = (over = {}) => ({
  scenes: [{
    sceneID: "penobscot-1",
    revision: 3,
    label: "Penobscot target",
    frame: frame(),
    surfaces: [],
    wells: [],
    fields: [],
    limits: [],
    source: "audit fixture",
    ...over,
  }],
});

const surface = (over = {}) => ({
  surfaceID: "h-1",
  label: "Top reservoir",
  kind: "horizon",
  vertexCount: 4,
  triangleCount: 2,
  positions: array("float32", 12, 2),
  indices: array("uint16", 6, 3),
  evidenceIDs: ["call-7"],
  ...over,
});

/* -------------------------------------------------------------------------------- the frame gate */

test("a scene without a usable coordinate frame is refused entirely", () => {
  /*
   * The asymmetry that matters. A malformed surface is dropped and the scene survives, because a
   * reconstruction missing one fault is still worth looking at. A malformed frame takes the scene
   * with it, because everything else is only meaningful inside it — and a picture drawn to the wrong
   * scale does not look wrong, it looks like an answer.
   */
  for (const bad of [
    { crs: "WGS84" },                                  // not an authority code; says no projection
    { crs: "EPSG:32620", vertical: "metres" },         // not one of the three the client understands
    { horizontalUnit: "furlong" },
    { extent: [0, 0, 0, 0, 100, 100] },                // zero-width X: a degenerate box
    { extent: [0, 0, 0, 1, 1] },                       // five numbers
  ]) {
    assert.deepEqual(readGeoScenes(manifest({ frame: frame(bad) })), [], JSON.stringify(bad));
  }
});

test("a good frame is read without inventing anything", () => {
  const [scene] = readGeoScenes(manifest());
  assert.equal(scene.frame.crs, "EPSG:32620");
  assert.equal(scene.frame.datum, "MSL");
  assert.equal(scene.revision, 3);
});

test("a missing datum stays null rather than becoming a plausible default", () => {
  const [scene] = readGeoScenes(manifest({ frame: frame({ datum: undefined }) }));
  assert.equal(scene.frame.datum, null);
});

/* ------------------------------------------------------------------------------ physical shape */

test("the box is the survey's shape, not a cube", () => {
  // 12 km by 12 km by 4000 ms. The existing viewer normalises all three axes independently, which
  // makes this a cube — after which every dip, throw and apparent thickness is wrong.
  const a = sceneAspect(frame());
  assert.equal(a.x, 1);
  assert.equal(a.y, 1);
  assert.ok(Math.abs(a.z - 4000 / 12000) < 1e-9, `vertical came out ${a.z}`);
});

test("vertical exaggeration scales only the vertical axis", () => {
  const a = sceneAspect(frame(), 3);
  assert.equal(a.x, 1);
  assert.ok(Math.abs(a.z - 1) < 1e-9, "3x on 4000 of 12000 should fill the box");
});

test("a physical position and its box position round-trip", () => {
  const [scene] = readGeoScenes(manifest());
  const at = { x: 733000, y: 4855000, z: 1200 };
  const back = fromBox(scene, toBox(scene, at), 1);
  for (const k of ["x", "y", "z"]) {
    assert.ok(Math.abs(back[k] - at[k]) < 1e-6, `${k} drifted: ${back[k]} vs ${at[k]}`);
  }
});

test("down is down: a deeper point draws lower", () => {
  /*
   * Not cosmetic. Depth and two-way time both increase downwards while a renderer's Y increases
   * upwards, so a scene drawn without the flip is upside down — the shallowest horizon sits at the
   * bottom and every structural high reads as a low.
   */
  const [scene] = readGeoScenes(manifest());
  const shallow = toBox(scene, { x: 736000, y: 4856000, z: 500 });
  const deep = toBox(scene, { x: 736000, y: 4856000, z: 3500 });
  assert.ok(deep.y < shallow.y, "the deeper sample must render below the shallower one");
});

test("a frame whose vertical increases upward is not flipped", () => {
  const [scene] = readGeoScenes(manifest({ frame: frame({ verticalIncreasesDownward: false }) }));
  const low = toBox(scene, { x: 736000, y: 4856000, z: 500 });
  const high = toBox(scene, { x: 736000, y: 4856000, z: 3500 });
  assert.ok(high.y > low.y, "an elevation axis must not be flipped as though it were a depth");
});

/* ------------------------------------------------------------------------------------- surfaces */

test("a surface is read with its evidence and its interpretation", () => {
  const [scene] = readGeoScenes(manifest({
    surfaces: [surface({ alternativeOf: "interpretation-a", weight: 0.6 })],
  }));
  assert.equal(scene.surfaces.length, 1);
  assert.equal(scene.surfaces[0].alternativeOf, "interpretation-a");
  assert.equal(scene.surfaces[0].weight, 0.6);
  assert.deepEqual(scene.surfaces[0].evidenceIDs, ["call-7"]);
});

test("a surface with no uncertainty carries null, which is not zero", () => {
  const [scene] = readGeoScenes(manifest({ surfaces: [surface()] }));
  assert.equal(scene.surfaces[0].uncertainty, null);
  // and the scene says so out loud rather than leaving it to be inferred from an unshaded surface
  assert.match(limitsOf(scene).join(" "), /not the same as an uncertainty of zero/);
});

test("a malformed surface is dropped and counted, not silently lost", () => {
  /*
   * Dropping it quietly would leave a reader looking at one fault where the reconstruction has two,
   * with nothing on screen to suggest a difference.
   */
  const raw = manifest({ surfaces: [surface(), surface({ surfaceID: "h-2", positions: array("float32", 99, 9) })] });
  const [scene] = readGeoScenes(raw);
  assert.equal(scene.surfaces.length, 1);
  assert.equal(refusedCounts(raw, scene).surfaces, 1);
});

test("an array served from somewhere else is refused", () => {
  // Arrays come through the artifact host. A manifest is data, and data must not choose a hostname.
  for (const url of ["https://elsewhere.test/a.bin", "../../etc/passwd", ".\\a.bin"]) {
    const raw = manifest({ surfaces: [surface({ positions: { ...array("float32", 12, 2), url } })] });
    assert.equal(readGeoScenes(raw)[0].surfaces.length, 0, url);
  }
});

test("a truncated array is refused before it is drawn", () => {
  const raw = manifest({ surfaces: [surface({ positions: { ...array("float32", 12, 2), bytes: 8 } })] });
  assert.equal(readGeoScenes(raw)[0].surfaces.length, 0);
});

test("only one interpretation is shown at a time, and shared surfaces stay", () => {
  const [scene] = readGeoScenes(manifest({
    surfaces: [
      surface({ surfaceID: "a", alternativeOf: "one" }),
      surface({ surfaceID: "b", alternativeOf: "two" }),
      surface({ surfaceID: "shared", alternativeOf: undefined }),
    ],
  }));
  assert.deepEqual(surfacesFor(scene, "one").map((s) => s.surfaceID), ["a", "shared"]);
  assert.deepEqual(surfacesFor(scene, null).map((s) => s.surfaceID), ["a", "b", "shared"]);
  assert.deepEqual(capabilityOf(scene).alternatives, ["one", "two"]);
});

/* ---------------------------------------------------------------------------------------- wells */

test("a constructed well path is not passed off as a surveyed one", () => {
  /*
   * The plan says do not invent well paths. A stick built from a surface location and a total depth
   * is a documented limited representation, and the only way it stays one is if the client can tell.
   */
  const [scene] = readGeoScenes(manifest({
    wells: [
      { wellID: "w1", label: "L-30", pointCount: 2, path: array("float32", 6, 4), markers: [] },
      { wellID: "w2", label: "B-41", pointCount: 40, path: array("float32", 120, 5), surveyed: true, markers: [] },
    ],
  }));
  assert.equal(scene.wells.find((w) => w.wellID === "w1").surveyed, false, "unstated must mean constructed");
  assert.equal(scene.wells.find((w) => w.wellID === "w2").surveyed, true);
  assert.match(limitsOf(scene).join(" "), /1 of 2 well paths were constructed/);
});

/* --------------------------------------------------------------------------------------- fields */

test("a field must name its unit, because an unlabelled colour scale is unreadable", () => {
  const base = {
    fieldID: "impedance", label: "Acoustic impedance", shape: [4, 4, 4],
    origin: [0, 0, 0], spacing: [10, 10, 10], mean: array("float32", 64, 6),
  };
  assert.equal(readGeoScenes(manifest({ fields: [base] }))[0].fields.length, 0, "no unit");
  assert.equal(readGeoScenes(manifest({ fields: [{ ...base, unit: "kg/m^2/s" }] }))[0].fields.length, 1);
});

test("uncertainty and support are separate from the mean, and absent when absent", () => {
  const [scene] = readGeoScenes(manifest({
    fields: [{
      fieldID: "impedance", label: "Acoustic impedance", unit: "kg/m^2/s", shape: [4, 4, 4],
      origin: [0, 0, 0], spacing: [10, 10, 10], mean: array("float32", 64, 6),
    }],
  }));
  assert.equal(scene.fields[0].uncertainty, null);
  assert.equal(scene.fields[0].support, null);
});

test("a field is sampled at the nearest cell, never interpolated", () => {
  // An interpolated value between two posterior cells is a number the posterior never produced, and
  // this readout exists so the picture can be checked against the source arrays.
  const field = {
    fieldID: "f", label: "Acoustic impedance", unit: "u", shape: [2, 2, 2],
    origin: [0, 0, 0], spacing: [10, 10, 10],
  };
  const values = Float32Array.from([1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(sampleField(field, values, null, { x: 0, y: 0, z: 0 }).amount, 1);
  assert.equal(sampleField(field, values, null, { x: 10, y: 10, z: 10 }).amount, 8);
  assert.equal(sampleField(field, values, null, { x: 4, y: 4, z: 4 }).amount, 1, "nearest, not blended");
  assert.equal(sampleField(field, values, null, { x: 300, y: 0, z: 0 }), null, "outside is not clamped");
});

test("an unsupported cell says so instead of returning a confident number", () => {
  const field = { fieldID: "f", label: "Acoustic impedance", unit: "u", shape: [2, 1, 1], origin: [0, 0, 0], spacing: [1, 1, 1] };
  const values = Float32Array.from([5, 6]);
  const support = Uint8Array.from([1, 0]);
  assert.equal(sampleField(field, values, support, { x: 0, y: 0, z: 0 }).supported, true);
  assert.equal(sampleField(field, values, support, { x: 1, y: 0, z: 0 }).supported, false);
  // no mask at all is "support was not recorded", which is not "unsupported everywhere"
  assert.equal(sampleField(field, values, null, { x: 1, y: 0, z: 0 }).supported, true);
});

test("the colour scale ignores unsupported cells when it picks its range", () => {
  // Otherwise one extrapolated outlier sets the scale and every real value collapses into one colour.
  const values = Float32Array.from([10, 11, 12, 900]);
  assert.deepEqual(fieldRange(values, null), { low: 10, high: 900 });
  assert.deepEqual(fieldRange(values, Uint8Array.from([1, 1, 1, 0])), { low: 10, high: 12 });
});

test("unobserved regions are grey, not a ramp colour", () => {
  const observed = rampColour(5, 0, 10, true);
  const unobserved = rampColour(5, 0, 10, false);
  assert.notDeepEqual(observed, unobserved);
  assert.deepEqual(unobserved, rampColour(9, 0, 10, false), "every unobserved cell reads the same");
});

test("a degenerate colour range does not produce a confident colour", () => {
  assert.deepEqual(rampColour(5, 3, 3), rampColour(99, 3, 3));
  assert.deepEqual(rampColour(Number.NaN, 0, 1), rampColour(5, 3, 3));
});

/* --------------------------------------------------------------------------------------- camera */

test("the camera cannot be driven through the pole", () => {
  /*
   * At the pole the azimuth stops meaning anything and the view rolls as it crosses, which reads to
   * somebody dragging as the model spinning on its own. The existing viewer's hand-rolled rotation
   * has no such limit.
   */
  let camera = DEFAULT_CAMERA;
  for (let i = 0; i < 50; i += 1) camera = orbit(camera, 0, 0.2);
  assert.ok(camera.elevation <= ELEVATION_LIMIT, `elevation reached ${camera.elevation}`);
  for (let i = 0; i < 100; i += 1) camera = orbit(camera, 0, -0.2);
  assert.ok(camera.elevation >= -ELEVATION_LIMIT);
});

test("zoom is bounded at both ends", () => {
  let camera = DEFAULT_CAMERA;
  for (let i = 0; i < 40; i += 1) camera = dolly(camera, 0.8);
  assert.equal(camera.distance, DISTANCE_RANGE[0], "must not end up inside the geology");
  for (let i = 0; i < 80; i += 1) camera = dolly(camera, 1.25);
  assert.equal(camera.distance, DISTANCE_RANGE[1]);
});

test("panning follows the screen, not the world", () => {
  // A pan implemented on world axes reverses itself as soon as the view passes ninety degrees.
  const facing = { ...DEFAULT_CAMERA, azimuth: 0, elevation: 0 };
  const right = pan(facing, 1, 0).target;
  assert.ok(Math.abs(right.x - 1) < 1e-9 && Math.abs(right.z) < 1e-9);

  const turned = { ...DEFAULT_CAMERA, azimuth: Math.PI / 2, elevation: 0 };
  const alsoRight = pan(turned, 1, 0).target;
  assert.ok(Math.abs(alsoRight.z + 1) < 1e-9, "right must stay right after a quarter turn");
});

test("the camera position matches the orbit it describes", () => {
  const overhead = cameraPosition({ ...DEFAULT_CAMERA, elevation: ELEVATION_LIMIT, distance: 2 });
  assert.ok(overhead.y > 1.9, "near-vertical elevation should put the camera above");
  const level = cameraPosition({ azimuth: 0, elevation: 0, distance: 3, target: { x: 0, y: 0, z: 0 } });
  assert.ok(Math.abs(level.y) < 1e-9 && Math.abs(level.z - 3) < 1e-9);
});

test("a bookmark says when the geometry moved under it", () => {
  /*
   * A reviewer who saved "the view that shows the spill point" needs to be told when the spill point
   * has been recomputed, not shown the new one from the same angle as though nothing happened.
   */
  const [scene] = readGeoScenes(manifest());
  const saved = { label: "spill", sceneID: "penobscot-1", revision: 3, camera: DEFAULT_CAMERA };
  assert.equal(bookmarkMatches(saved, scene), "same");
  assert.equal(bookmarkMatches({ ...saved, revision: 2 }, scene), "restructured");
  assert.equal(bookmarkMatches({ ...saved, sceneID: "other" }, scene), "other-scene");
});

/* ---------------------------------------------------------------------------------- performance */

test("frame rate is a median, and says nothing until it can", () => {
  const rate = new FrameRate();
  assert.equal(rate.median, null, "an estimate from three frames is not an estimate");
  let now = 0;
  for (let i = 0; i < 30; i += 1) { now += 16.7; rate.sample(now); }
  assert.ok(Math.abs(rate.median - 60) < 2, `got ${rate.median}`);
});

test("one stalled frame does not become the reported rate", () => {
  const rate = new FrameRate();
  let now = 0;
  for (let i = 0; i < 30; i += 1) { now += 16.7; rate.sample(now); }
  now += 400; rate.sample(now);            // a texture upload
  assert.ok(rate.median > 50, `a median should shrug this off, got ${rate.median}`);
  now += 90_000; rate.sample(now);         // the tab was in the background
  assert.ok(rate.median > 50, "a backgrounded tab is a fact about the tab, not the renderer");
});

test("detail drops with distance, and wells never do", () => {
  // Wells stay because they are the anchor between the picture and the wellbore data; at overview a
  // fault's triangles are smaller than a pixel and cost the frame budget to show nothing.
  assert.equal(detailFor(1).surfaces, "full");
  assert.equal(detailFor(6).surfaces, "decimated");
  assert.ok(detailFor(6).fieldStride > detailFor(1).fieldStride);
  for (const d of [0.5, 2, 8]) assert.equal(detailFor(d).wells, true);
});

/* -------------------------------------------------------------------------------------- honesty */

test("a time-domain scene refuses to be described in depths", () => {
  const [scene] = readGeoScenes(manifest());
  assert.equal(capabilityOf(scene).timeDomain, true);
  assert.match(limitsOf(scene).join(" "), /two-way time; no depth conversion available/);
  const pick = {
    kind: "surface", id: "h", label: "Top reservoir",
    at: { x: 733000, y: 4855000, z: 1240 }, value: null, evidenceIDs: [],
  };
  assert.match(describePick(pick, scene), /TWT 1240 ms/);
  assert.ok(!/depth/.test(describePick(pick, scene)));
});

test("a depth-domain scene is described in depths", () => {
  const [scene] = readGeoScenes(manifest({ frame: frame({ vertical: "tvdss_m" }) }));
  const pick = { kind: "well", id: "w", label: "L-30", at: { x: 733000, y: 4855000, z: 2100 }, value: null, evidenceIDs: [] };
  assert.match(describePick(pick, scene), /depth 2100 m/);
});

test("a value in a pick carries its unit", () => {
  const [scene] = readGeoScenes(manifest());
  const pick = {
    kind: "field", id: "impedance", label: "Acoustic impedance",
    at: { x: 733000, y: 4855000, z: 1240 },
    value: { amount: 7412.5, unit: "kg/m^2/s" }, evidenceIDs: ["job-3"],
  };
  // Four significant figures: enough to check against the array, short enough to sit in a readout.
  assert.match(describePick(pick, scene), /7413 kg\/m\^2\/s/);
});

test("a hidden pane is reported as not drawing, not as a pending measurement", () => {
  /*
   * A browser throttles `requestAnimationFrame` in a tab nobody is looking at, so every gap exceeds
   * the window and every sample is dropped. That is correct behaviour and it left the readout saying
   * "measuring…" forever, which implies a measurement is coming. Three states, not two.
   */
  const rate = new FrameRate();
  assert.equal(rate.status.kind, "measuring", "nothing seen yet is not the same as throttled");

  let now = 0;
  for (let i = 0; i < 4; i += 1) { now += 5000; rate.sample(now); }
  assert.equal(rate.status.kind, "throttled");

  // and it recovers the moment real frames arrive again
  for (let i = 0; i < 20; i += 1) { now += 16.7; rate.sample(now); }
  const status = rate.status;
  assert.equal(status.kind, "measured");
  assert.ok(Math.abs(status.fps - 60) < 2, `got ${status.fps}`);
});

test("one slow frame is not a throttled pane", () => {
  // The difference matters: a 1.2-second frame is a renderer struggling, and saying "this pane is
  // hidden" about it would send somebody to look in the wrong place.
  const rate = new FrameRate();
  let now = 0;
  for (let i = 0; i < 20; i += 1) { now += 16.7; rate.sample(now); }
  now += 1200; rate.sample(now);
  assert.equal(rate.status.kind, "measured", "a single dropped sample must not read as throttled");
});

/* ------------------------------------------------------- amplitudes, legends, exploded, levels */

test("amplitudes get a symmetric scale centred on zero, not the property ramp", () => {
  /*
   * A trough is not a small peak. Amplitudes are signed and their zero is meaningful, so running them
   * through the sequential property ramp would put "high impedance" colours on a positive reflection
   * coefficient and imply a physical reading a migrated cube does not carry.
   */
  const peak = amplitudeColour(1);
  const trough = amplitudeColour(-1);
  const zero = amplitudeColour(0);
  assert.notDeepEqual(peak, trough, "the two polarities must not look the same");
  assert.deepEqual(zero, amplitudeColour(-0), "zero is one colour whichever side it is approached from");
  // and zero sits between them rather than at one end, which is what "centred" means
  assert.ok(zero[0] > Math.min(peak[0], trough[0]) && zero[0] < Math.max(peak[0], trough[0]));
  assert.notDeepEqual(peak, rampColour(1, -1, 1), "amplitudes must not share the property ramp");
});

test("amplitude gain clips rather than wrapping", () => {
  // A display gain that wrapped would turn a strong peak into a trough, which is the one thing a
  // seismic display must never do.
  assert.deepEqual(amplitudeColour(4, 1), amplitudeColour(1, 1));
  assert.deepEqual(amplitudeColour(-4, 1), amplitudeColour(-1, 1));
  assert.deepEqual(amplitudeColour(0.5, 2), amplitudeColour(1, 1), "gain scales before the clip");
});

test("a legend exists for both scales, and refuses a degenerate range", () => {
  // "Physical units and color scales are visible" is a requirement; until this the unit reached the
  // reader only when they clicked something.
  const stops = legendStops(6000, 9000, 6);
  assert.equal(stops.length, 6);
  assert.equal(stops[0].value, 6000);
  assert.equal(stops[5].value, 9000);
  assert.notDeepEqual(stops[0].colour, stops[5].colour);
  assert.deepEqual(legendStops(5, 5), [], "a zero-width range has no legend to draw");

  const amplitude = amplitudeLegend(1, 5);
  assert.equal(amplitude.length, 5);
  assert.equal(amplitude[2].value, 0, "the middle stop of a symmetric scale is zero");
});

test("the coarsest pyramid level is used furthest away, and a single level always resolves", () => {
  assert.equal(levelFor(8, 3), 0, "the furthest camera gets the smallest array");
  assert.equal(levelFor(0.5, 3), 2, "close up gets the finest");
  for (const d of [0.1, 1, 5, 40]) {
    assert.equal(levelFor(d, 1), 0, "a volume with one level must never index past it");
    assert.ok(levelFor(d, 4) >= 0 && levelFor(d, 4) < 4);
  }
});

test("an exploded view is centred, and zero means not exploded", () => {
  /*
   * A separated stack of horizons is a picture of geology that does not exist. Zero has to be exactly
   * zero so the unexploded state is the real geometry rather than a small lie.
   */
  assert.equal(explodedOffset(0, 4, 0), 0);
  assert.equal(explodedOffset(3, 4, 0), 0);
  assert.equal(explodedOffset(0, 1, 0.5), 0, "one layer cannot be exploded away from itself");
  const offsets = [0, 1, 2, 3].map((i) => explodedOffset(i, 4, 0.2));
  assert.ok(Math.abs(offsets.reduce((a, b) => a + b, 0)) < 1e-9, "the stack must expand about its middle");
  assert.ok(offsets[0] < offsets[3], "and stay in order");
});

test("prior comparison is offered only when there is a prior paired with its posterior", () => {
  const field = (id, over = {}) => ({
    fieldID: id, label: id, unit: "u", shape: [2, 2, 2],
    origin: [0, 0, 0], spacing: [1, 1, 1], mean: array("float32", 8, 7), ...over,
  });
  const none = readGeoScenes(manifest({ fields: [field("velocity")] }))[0];
  assert.equal(capabilityOf(none).priorComparison, false);
  assert.match(capabilityOf(none).priorBecause, /carries no prior field/);

  // a prior with nothing to compare against is a different failure, and says so
  const orphan = readGeoScenes(manifest({ fields: [field("velocity:prior")] }))[0];
  assert.equal(capabilityOf(orphan).priorComparison, false);
  assert.match(capabilityOf(orphan).priorBecause, /the posterior it belongs to is not/);

  const paired = readGeoScenes(manifest({ fields: [field("velocity"), field("velocity:prior")] }))[0];
  assert.equal(capabilityOf(paired).priorComparison, true);
  assert.equal(capabilityOf(paired).priorBecause, null);
});

test("a volume is read with its pyramid sorted coarsest first", () => {
  /*
   * Sorted here rather than trusted to arrive that way: the level for a distance is chosen by index,
   * so a manifest listing them the other way round would silently hand the largest array to the
   * furthest camera — the exact inversion of the point.
   */
  const level = (n, seed) => ({
    shape: [n, n, n], origin: [0, 0, 0], spacing: [10, 10, 10],
    amplitudes: array("uint8", n * n * n, seed),
  });
  const [scene] = readGeoScenes(manifest({
    volumes: [{ volumeID: "v", label: "PSTM stack", levels: [level(8, 11), level(4, 12)], evidenceIDs: ["seis-1"] }],
  }));
  assert.equal(scene.volumes.length, 1);
  assert.deepEqual(scene.volumes[0].levels.map((l) => l.shape[0]), [4, 8]);
  assert.equal(capabilityOf(scene).volume, true);
});

test("a migrated cube with no recorded unit says null rather than inventing one", () => {
  // Amplitudes are relative unless the processing preserved them and somebody said so. Penobscot's
  // volume is PSTM with AGC applied, which is exactly the case that has no unit.
  const level = { shape: [4, 4, 4], origin: [0, 0, 0], spacing: [1, 1, 1], amplitudes: array("uint8", 64, 13) };
  const [scene] = readGeoScenes(manifest({ volumes: [{ label: "PSTM stack agc", levels: [level] }] }));
  assert.equal(scene.volumes[0].unit, null);
});

test("a volume with no usable level is dropped rather than half-read", () => {
  const [scene] = readGeoScenes(manifest({
    volumes: [{ label: "broken", levels: [{ shape: [4, 4, 4], origin: [0, 0, 0], spacing: [1, 1, 1], amplitudes: array("uint8", 9, 14) }] }],
  }));
  assert.deepEqual(scene.volumes, []);
  assert.equal(capabilityOf(scene).volume, false);
});

/* ---------------------------------------------------------------------------- markers on a path */

test("a marker sits where its depth puts it, interpolated between stations", () => {
  /*
   * Snapping to the nearest station would put a top tens of metres from where it was picked in a
   * deviated well — exactly the error the depth was recorded to avoid.
   */
  const path = Float32Array.from([100, 200, 0, 140, 260, 1000, 200, 300, 2000]);
  const at = markerPosition(path, 500, true);
  assert.ok(at);
  assert.equal(at.z, 500);
  assert.ok(Math.abs(at.x - 120) < 1e-6, `x came out ${at.x}`);
  assert.ok(Math.abs(at.y - 230) < 1e-6, `y came out ${at.y}`);
});

test("a marker below total depth is refused rather than drawn at the shoe", () => {
  // Clamping would draw it as though the well reached it, which is a claim about the wellbore.
  const path = Float32Array.from([0, 0, 0, 0, 0, 1000]);
  assert.equal(markerPosition(path, 4000, true), null);
  assert.equal(markerPosition(path, -50, true), null);
  assert.equal(markerPosition(Float32Array.from([0, 0, 0]), 10, true), null, "one point is not a path");
});

test("a marker lands on a station exactly when the depth is one", () => {
  const path = Float32Array.from([10, 20, 0, 50, 60, 900]);
  const at = markerPosition(path, 900, true);
  assert.ok(at);
  assert.ok(Math.abs(at.x - 50) < 1e-6 && Math.abs(at.y - 60) < 1e-6);
});

test("an upward vertical axis is walked in its own direction", () => {
  // An elevation axis decreases with depth; a search written for depth would find nothing on it.
  const path = Float32Array.from([0, 0, 500, 10, 10, -500]);
  const at = markerPosition(path, 0, false);
  assert.ok(at, "a scene in elevation must still place its markers");
  assert.ok(Math.abs(at.x - 5) < 1e-6);
});
