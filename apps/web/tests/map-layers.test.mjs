import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  areaOf,
  atCurrentSample,
  hitLayer,
  toWorld,
  framesOf,
  intersects,
  layersOf,
  legendOf,
  lonLatToUTM,
  outOfBand,
  placeInFrame,
  pointInRing,
  projectionError,
  PROJECTION_TOLERANCE_M,
  readCRS,
  readMapLayers,
  registrationOf,
  representationOf,
  scrubFrom,
  scrubsIn,
  utmToLonLat,
} from "../dist/src/map-layers.js";
import { readResearchRun } from "../dist/src/research-run.js";

const FIXTURE = join(
  dirname(dirname(fileURLToPath(import.meta.url))),
  "..",
  "reference-fixtures",
  "research-run.reference.json",
);
const run = readResearchRun(JSON.parse(readFileSync(FIXTURE, "utf8")), "run-reference");
const layers = layersOf(run);
const frames = framesOf(layers);
const layer = (id) => layers.find((item) => item.layerID === id);
const inFirstFrame = () =>
  layers.filter((item) => frames[0].layerIDs.includes(item.layerID) || item.bounds === null);

/* ------------------------------------------------------------------------------- the projection */

test("the inverse projection is measured rather than believed", () => {
  /*
   * The check §7.8.2 says was missing the first time. A scalar-only inverse was fed arrays and the
   * result interpolated from a shape nobody tested; the fix that worked was an assertion against a
   * direct call. A round trip is that assertion: forward then inverse has to come back where it
   * started, and this reports the residual instead of trusting the formula's shape.
   */
  const [easting, northing] = [336160, 3112960];
  assert.ok(projectionError(easting, northing, 45, true) < 1e-3);
  const [lon, lat] = utmToLonLat(easting, northing, 45, true);
  // Zone 45N's central meridian is 87°E, and 336 km east of it at 3 113 km north is western Nepal.
  assert.ok(Math.abs(lon - 85.33) < 0.05, `got ${lon}`);
  assert.ok(Math.abs(lat - 28.13) < 0.05, `got ${lat}`);
  const [backE, backN] = lonLatToUTM(lon, lat, 45, true);
  assert.ok(Math.hypot(backE - easting, backN - northing) < PROJECTION_TOLERANCE_M);
});

test("a CRS is read or refused, never guessed", () => {
  assert.deepEqual(readCRS("EPSG:4326"), { kind: "wgs84" });
  assert.deepEqual(readCRS("EPSG:32645"), { kind: "utm", zone: 45, north: true });
  assert.deepEqual(readCRS("EPSG:32745"), { kind: "utm", zone: 45, north: false });
  // The form the run's own tile header uses.
  assert.deepEqual(readCRS("WGS 84 / UTM zone 45N|WGS 84"), { kind: "utm", zone: 45, north: true });
  // A CRS this view cannot project from makes the layer unplaceable rather than plausibly placed.
  assert.equal(readCRS("EPSG:27700"), null);
  assert.equal(readCRS(null), null);
});

test("a raster with bounds and no CRS is in unknown units, not in degrees", () => {
  /*
   * Defaulting the CRS is how a tile in metres gets indexed into a tile in degrees, which is one of
   * the two errors this panel exists because of. `null` is what makes it unplaceable.
   */
  const nowhere = placeInFrame({ ...layer("stations"), crs: null });
  assert.match(nowhere.why, /no CRS recorded/);
  const unknown = placeInFrame({ ...layer("stations"), crs: "EPSG:27700" });
  assert.match(unknown.why, /cannot project from/);
});

/* --------------------------------------------------------------------------------- the layers */

test("the run's own georeferencing produces the awkward cases without inventing any", () => {
  // A DEM with real bounds, a similarity grid with none, a tile header in another projection, and
  // stations scattered over a thousand kilometres. Every case §7.8 is about, from one synthetic run.
  assert.ok(layers.length >= 6);
  const dem = layer("terrain-cobalt_basin:hillshade");
  assert.equal(dem.kind, "hillshade");
  assert.equal(dem.crs, "EPSG:4326");
  assert.deepEqual(dem.bounds.map((n) => Number(n.toFixed(2))), [18, -147.2, 18.35, -146.8]);
  assert.equal(dem.callID, "call-7");

  assert.equal(layer("embedding-similarity").bounds, null, "recorded no bounds, so it has none here");
  assert.equal(layer("embedding-tile").crs, "WGS 84 / UTM zone 6N|WGS 84");
  assert.equal(layer("stations").geometry.length, 26);
});

test("a DEM is both relief and a field, because they answer different questions", () => {
  // Shaded relief is the shape; the ramp is the values. Either alone is the wrong one half the time.
  assert.equal(layer("terrain-cobalt_basin:hillshade").kind, "hillshade");
  assert.equal(layer("terrain-cobalt_basin").kind, "raster");
  // And only one of them is on by default, or the ramp hides the relief it sits over.
  assert.equal(layer("terrain-cobalt_basin:hillshade").visible, true);
  assert.equal(layer("terrain-cobalt_basin").visible, false);
});

/* ------------------------------------------------------------------------------ supplied layers */

test("a run's own layer is read as strictly as a derived one, never trusted further", () => {
  /*
   * §7.8.7: a supplied layer with bounds and no CRS is unplaceable exactly as a derived one is, and a
   * supplied layer with a derivationID and no validation is hatched and UNVALIDATED exactly as the
   * embedding layer is. A fixture must not be able to buy credibility a call could not.
   */
  const [unplaceable] = readMapLayers({
    map_layers: [
      { layerID: "corridor", kind: "mask", label: "1 km corridor", bounds: [1, 2, 3, 4] },
    ],
  });
  assert.equal(unplaceable.crs, null);
  assert.match(placeInFrame(unplaceable).why, /no CRS recorded/);

  const [unscored] = readMapLayers({
    map_layers: [
      { layerID: "runout", kind: "polyline", label: "Traced runout", derivationID: "call-90" },
    ],
  });
  assert.equal(unscored.validation, null);
  assert.equal(representationOf(unscored), "hatched");

  // A validation supplied whole is read exactly as a derived one's would be.
  const [scored] = readMapLayers({
    map_layers: [
      {
        layerID: "ice",
        kind: "mask",
        label: "Glacier inventory",
        derivationID: "call-91",
        validation: { against: "the ice inventory", metric: "precision@p90", value: 0.9, baseline: 0.1 },
      },
    ],
  });
  assert.equal(representationOf(scored), "mask");
});

test("a layer missing its identity, its legend text or a kind this model can draw is not passed along", () => {
  const layers = readMapLayers({
    map_layers: [
      { kind: "vector", label: "no id" },
      { layerID: "no-label", kind: "vector" },
      { layerID: "no-kind", label: "unrecognised", kind: "orthophoto" },
      { layerID: "fine", kind: "vector", label: "Fine" },
    ],
  });
  assert.equal(layers.length, 1);
  assert.equal(layers[0].layerID, "fine");
  // Not an object at all, and not an array of layers: both come back empty rather than throwing.
  assert.deepEqual(readMapLayers({ map_layers: "not an array" }), []);
  assert.deepEqual(readMapLayers(null), []);
});

test("bounds and rings are read whole or not at all, never a shape quietly missing a vertex", () => {
  const malformedBounds = readMapLayers({
    map_layers: [{ layerID: "a", kind: "vector", label: "a", bounds: [1, 2, 3] }],
  })[0];
  assert.equal(malformedBounds.bounds, null, "three numbers are not four, so there is no honest default");

  const [glacier] = readMapLayers({
    map_layers: [
      {
        layerID: "glacier-1",
        kind: "vector",
        label: "Glacier",
        rings: [
          [[85.1, 28.2], [85.2, 28.2], [85.2, 28.3], [85.1, 28.2]],
          [[85.4, 28.2], [85.5, 28.2], [85.5, 28.3], [85.4, 28.2]],
        ],
      },
    ],
  });
  assert.equal(glacier.rings.length, 2, "both disjoint pieces of the glacier, not just the largest");

  // One malformed point drops the whole ring rather than closing a polygon over the gap.
  const brokenRing = readMapLayers({
    map_layers: [
      {
        layerID: "b",
        kind: "vector",
        label: "b",
        rings: [[[85.1, 28.2], ["not", "a point"], [85.2, 28.3]]],
      },
    ],
  })[0];
  assert.equal(brokenRing.rings, null);
});

test("a supplied layer is appended after the derived ones and cannot displace one by reusing its id", () => {
  const run = readResearchRun({
    ...JSON.parse(readFileSync(FIXTURE, "utf8")),
    map_layers: [
      // Reuses the id of a layer the hardcoded reader already built from this exact run.
      { layerID: "stations", kind: "vector", label: "an impostor" },
      { layerID: "glacier-inventory", kind: "vector", label: "Glacier inventory", geometry: [[85.1, 28.2]] },
    ],
  });
  const combined = layersOf(run);
  assert.equal(combined.find((item) => item.layerID === "stations").label, "Seismic stations");
  const supplied = combined.find((item) => item.layerID === "glacier-inventory");
  assert.ok(supplied, "the layer with no colliding id is appended");
  assert.equal(combined.indexOf(supplied), combined.length - 1, "after every derived layer");
});

/* ---------------------------------------------------------------------------------- the frames */

test("layers group into the frames they actually share", () => {
  /*
   * Two DEMs 1,300 km apart. Composited over one extent they are two specks at opposite corners of a
   * frame containing nothing; as two frames they are two maps, which is what they are.
   */
  assert.equal(frames.length, 2);
  assert.match(frames[0].label, /cobalt/);
  assert.match(frames[1].label, /amber/);
  assert.equal(intersects(frames[0].bounds, frames[1].bounds), false);
});

test("a scatter of points does not get to set the extent", () => {
  /*
   * The twenty-six stations reach from 19°N to 41°N — the run took anything that recorded the event,
   * including instruments a thousand kilometres away. Letting them set the frame put a 1,500 km² DEM
   * into a frame twenty degrees tall, where it is a speck.
   */
  assert.deepEqual(frames[0].bounds.map((n) => Number(n.toFixed(2))), [18, -147.2, 18.35, -146.8]);
  assert.ok(frames[0].layerIDs.includes("stations"), "and they still belong to it");
  assert.ok(areaOf(frames[0].bounds) > 1000 && areaOf(frames[0].bounds) < 2000);
});

/* ---------------------------------------------------------------------------- the registration */

test("registration is stated, and unchecked is a real answer", () => {
  /*
   * Something on this frame could not be placed, so compositing the rest and calling it registered
   * would be a claim about the layer that is missing from the claim.
   */
  const registration = registrationOf(inFirstFrame(), frames[0].bounds);
  assert.equal(registration.state, "unchecked");
  assert.equal(registration.line, "REGISTRATION UNCHECKED");
  assert.equal(registration.crsCount, 2);
  // What is composited, not what exists: registration is a statement about the picture being drawn.
  // The legend lists every layer either way, placed or not.
  assert.equal(registration.unplaceable.length, 1);
  assert.match(registration.unplaceable[0].why, /no bounds recorded/);
  assert.equal(
    legendOf(inFirstFrame(), frames[0].bounds).filter((entry) => entry.marks.includes("NOT PLACED")).length,
    2,
  );
});

test("a reprojection is performed here and reported, not assumed to have happened upstream", () => {
  const registration = registrationOf(inFirstFrame(), frames[0].bounds);
  const tile = registration.reprojected.find((item) => item.from.includes("UTM zone 6N"));
  assert.ok(tile, "the tile is in another CRS and had to be brought into the frame");
  assert.ok(tile.errorMetres < PROJECTION_TOLERANCE_M);
});

test("everything placeable and registered says so, with the CRS count", () => {
  const only = layers.filter((item) => item.layerID.startsWith("terrain-cobalt"));
  const registration = registrationOf(only, frames[0].bounds);
  assert.equal(registration.state, "registered");
  assert.equal(registration.line, "1 CRS · registered");
  assert.deepEqual(registration.unplaceable, []);
});

/* ------------------------------------------------------------------------------- the sanity band */

test("a DEM whose samples leave its own declared range is refused, with the range shown", () => {
  // Cheap, and it catches the class outright: a grid read into the wrong extent produces elevations
  // that are not elevations, and shaded relief of them looks like terrain either way.
  const grid = layer("terrain-cobalt_basin").grid;
  assert.equal(outOfBand(grid), null, "the run's own DEM is within its declared range");
  const wrong = { ...grid, values: [[grid.min - 5000, grid.max + 5000]] };
  assert.match(outOfBand(wrong), /against a declared/);
});

/* ----------------------------------------------------------------------------- the legend */

test("every layer is in the legend, including the ones that could not be drawn", () => {
  /*
   * A layer absent from the legend is a bug, not a style choice: the legend is the only place a
   * reader can check that what they are looking at is what they think it is.
   */
  const entries = legendOf(inFirstFrame(), frames[0].bounds);
  assert.equal(entries.length, inFirstFrame().length);
  const similarity = entries.find((entry) => entry.label === "Embedding similarity");
  assert.ok(similarity.marks.includes("NOT PLACED"));
  assert.match(similarity.extent, /no bounds recorded/);
  const tile = entries.find((entry) => entry.label.includes("tile"));
  assert.ok(tile.marks.includes("REPROJECTED"));
});

test("a points layer says how many of its points are actually here", () => {
  /*
   * Every one of the twenty-six stations is outside the terrain tile the run analysed. "26 stations"
   * on a map showing none of them is a caption about a different picture.
   */
  const stations = legendOf(inFirstFrame(), frames[0].bounds).find((entry) => entry.kind === "points");
  assert.equal(stations.extent, "26 total · 0 in this extent");
  assert.ok(stations.marks.includes("OUTSIDE THIS EXTENT"));
});

test("a layer with no producing call says so rather than showing an empty column", () => {
  const orphan = legendOf([{ ...layer("stations"), callID: null }], frames[0].bounds)[0];
  assert.ok(orphan.marks.includes("NO CALL"));
});

/* -------------------------------------------------------------------------- how a layer renders */

test("a derived layer with no score is hatched and chipped, not drawn as a measurement", () => {
  /*
   * §7.8.3. An unvalidated layer that looks like a measured one is the failure with none of the
   * evidence, so the representation is decided from the score rather than left to whoever draws it.
   */
  const similarity = layer("embedding-similarity");
  assert.notEqual(similarity.derivationID, null, "a similarity field is the output of an operator");
  assert.equal(similarity.validation, null);
  assert.equal(representationOf(similarity), "hatched");
});

test("a layer that ranks well and delineates badly defaults to a ramp, not a mask", () => {
  /*
   * The ice layer scores AUC 0.814 against the inventory — well above chance — and precision 0.249
   * at p90 against a 6.08% base rate. It ranks ice; it does not delineate it. As a filled mask
   * beside real outlines it reads as an ice map and three of every four painted pixels are wrong.
   */
  const ranks = {
    ...layer("embedding-similarity"),
    validation: { against: "the ice inventory", metric: "precision@p90", value: 0.249, baseline: 0.0608 },
  };
  assert.equal(representationOf(ranks), "ramp");

  // A layer that does delineate it may be painted.
  const delineates = { ...ranks, validation: { ...ranks.validation, value: 0.82 } };
  assert.equal(representationOf(delineates), "mask");
});

/* ------------------------------------------------------------------------------- the scrub axis */

test("the axis snaps to the samples that were computed", () => {
  /*
   * The lake between two computed levels was never calculated. Snapping to the samples is the
   * difference between moving through a result and animating a guess.
   */
  const axes = scrubsIn(run);
  assert.equal(axes.length, 2);
  const cobalt = axes[0];
  assert.equal(cobalt.parameter, "water level");
  assert.equal(cobalt.unit, "m");
  assert.deepEqual(cobalt.samples.map((s) => s.at), [1850, 1900, 2000, 2100, 2200]);
  assert.deepEqual(cobalt.samples[1].readout, [{ label: "volume", value: 400, unit: "Mm³" }]);
  // Each sample reaches the call that produced it, so the readout is not a number without a source.
  assert.ok(cobalt.samples.every((s) => s.callIDs.length > 0));
});

test("an axis with no geometry says the map does not move", () => {
  // This sweep recorded a volume and an area at each step and no outline for any of them. A shape
  // interpolated to fill the frame would be five lakes nobody computed.
  assert.match(scrubsIn(run)[0].geometryNote, /moves the readout and not the map/);
});

const fakeSweep = (geometries) => ({
  tool: "compute_impoundment · x",
  parameter: "water level",
  parameterUnit: "m",
  resultLabel: "volume",
  resultUnit: "Mm³",
  monotonic: true,
  calls: geometries.length,
  points: geometries.map((geometry, index) => ({
    x: 1900 + index * 100,
    y: index,
    callIDs: [`call-${index}`],
    disagrees: false,
    values: [],
    geometry,
  })),
});

test("the geometry note is written from what the samples actually carry, in three states", () => {
  /*
   * §7.8.7: null once every sample has an outline, the present sentence when none does, and — the
   * state that did not exist before — which samples when only some do. Fixed at "no outline for any of
   * them" this sentence would still be reciting the reference run after a tool started tracing shapes.
   */
  const ring = [[85, 28], [85.1, 28], [85, 28.1]];
  assert.match(scrubFrom(fakeSweep([null, null, null])).geometryNote, /no outline for any of them/);
  assert.equal(scrubFrom(fakeSweep([ring, ring, ring])).geometryNote, null);
  const partial = scrubFrom(fakeSweep([ring, null, ring, null]));
  assert.equal(partial.geometryNote, "Outlines for 2 of 4 samples; the rest move the readout only.");
  assert.deepEqual(partial.samples[0].geometry, ring);
  assert.equal(partial.samples[1].geometry, null);
});

test("a run with no georeferenced anything yields nothing rather than an empty frame", () => {
  const bare = readResearchRun({ chain: [{ n: 1, tool: "t", ok: true, result: {} }] });
  assert.deepEqual(layersOf(bare), []);
  assert.deepEqual(framesOf([]), []);
});

/* ---------------------------------------------------------------------------------- hit testing */

test("a pixel maps through the drawn box, not through the pane around it", () => {
  /*
   * The frame is letterboxed to its true shape, so the pane has grey either side of it. Mapping a
   * click through the whole canvas treats that grey as ground and puts every selection a little to
   * one side of what it is pointing at.
   */
  const frame = [28.1, 85.3, 28.45, 85.7];
  const box = { left: 100, top: 0, w: 200, h: 200 };
  assert.deepEqual(toWorld(box, frame, 100, 0), [85.3, 28.45], "top left of the box is north-west");
  assert.deepEqual(toWorld(box, frame, 300, 200), [85.7, 28.1], "bottom right is south-east");
  const [lon, lat] = toWorld(box, frame, 200, 100);
  assert.ok(Math.abs(lon - 85.5) < 1e-9 && Math.abs(lat - 28.275) < 1e-9, "and the middle is the middle");
  // A point in the grey maps outside the frame rather than being clamped into it, which is what
  // lets the caller tell "you clicked beside the map" from "you clicked its western edge".
  assert.ok(toWorld(box, frame, 0, 100)[0] < 85.3);
});

test("a scattered layer is hit on its points, not on the box around them", () => {
  /*
   * Found by clicking the middle of the terrain and being handed the station layer: the twenty-six
   * stations span 19°N to 41°N, so their bounding box covers the whole map while not one of them is
   * on it.
   */
  const dem = layer("terrain-cobalt_basin:hillshade");
  const stations = layer("stations");
  assert.equal(hitLayer([dem, stations], -147, 18.17, 0.01).layerID, dem.layerID);
  // And a click on a station does select the stations, topmost first.
  const [lon, lat] = stations.geometry[0];
  assert.equal(hitLayer([dem, stations], lon, lat, 0.01).layerID, "stations");
  // Nothing under the pointer is a real answer, and it is `null` rather than the bottom layer.
  assert.equal(hitLayer([dem, stations], 10, 10, 0.01), null);
});

test("a layer that is turned off is not under the pointer", () => {
  const dem = layer("terrain-cobalt_basin:hillshade");
  assert.equal(hitLayer([{ ...dem, visible: false }], -147, 18.17, 0.01), null);
});

test("a point is inside a ring by its shape, not by the box around it", () => {
  const square = [[0, 0], [0, 10], [10, 10], [10, 0]];
  assert.equal(pointInRing(square, 5, 5), true);
  assert.equal(pointInRing(square, 15, 5), false);
});

test("a multi-ring layer is hit on whichever ring the point is actually inside", () => {
  /*
   * The same failure the stations test already caught, for the shape 207 disjoint glacier polygons
   * take instead of a scatter of points: a bounding box around two rings far apart covers the empty
   * ground between them, and a hit test answering "the box is under you" would call a click in that
   * gap a click on the glacier.
   */
  const dem = layer("terrain-cobalt_basin:hillshade");
  const glaciers = {
    ...dem,
    layerID: "glaciers",
    geometry: null,
    rings: [
      [[85.30, 28.10], [85.32, 28.10], [85.32, 28.12], [85.30, 28.12]],
      [[85.60, 28.35], [85.65, 28.35], [85.65, 28.40], [85.60, 28.40]],
    ],
  };
  assert.equal(hitLayer([glaciers], 85.31, 28.11, 0.01).layerID, "glaciers", "inside the first ring");
  assert.equal(hitLayer([glaciers], 85.62, 28.37, 0.01).layerID, "glaciers", "inside the second, disjoint ring");
  // Between the two rings but well inside their shared bounding box: not on the glacier at all.
  assert.equal(hitLayer([glaciers], 85.45, 28.25, 0.01), null);
});

/* ------------------------------------------------------------------------------ the scrub binding */

test("a layer bound to a scrub position belongs at its own value and nowhere else", () => {
  /*
   * The lake at one stage is a picture of that stage. §7.8.7's flagship example — the impounded lake,
   * one layer per stage — is unusable as anything but overlapping paint on the canvas without this.
   */
  const staged = { ...layer("stations"), at: 2100 };
  assert.equal(atCurrentSample(staged, 2100), true);
  assert.equal(atCurrentSample(staged, 1900), false);
  // Static under the scrub: always belongs, which is every layer before a run could supply its own.
  assert.equal(atCurrentSample(layer("stations"), 1900), true);
  // With no current sample to compare against, a staged layer is left visible rather than suppressed
  // for a reason nobody looking at the map could check.
  assert.equal(atCurrentSample(staged, null), true);
});
