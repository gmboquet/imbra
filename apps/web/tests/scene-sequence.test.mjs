import assert from "node:assert/strict";
import test from "node:test";

import { readGeoScenes } from "../dist/src/geo-scene-data.js";
import {
  cameraHeldStill,
  sequenceSeconds,
  sequencesFor,
  staleAgainst,
  stateAt,
} from "../dist/src/scene-sequence.js";

/*
 * The three decisive sequences of §8.2, as data rather than as a recording.
 *
 * They are specified as film, but each is a claim about the reconstruction that has to hold in the
 * live workbench first — the plan requires the demonstration to be actual GUI interaction and the
 * exported frames to match the native geometry. Holding them as data is what lets a sequence be
 * replayed against a changed scene and report that the geometry moved.
 */

const digest = (n) => String(n).padStart(64, "0").replace(/[^0-9a-f]/g, "0");
const array = (dtype, elements, seed = 1) => ({
  url: `./a/${seed}.bin`, sha256: digest(seed),
  bytes: elements * (dtype === "float32" ? 4 : dtype === "uint16" ? 2 : 1), dtype,
});
const surface = (id, kind) => ({
  surfaceID: id, label: id, kind, vertexCount: 4, triangleCount: 2,
  positions: array("float32", 12, 2), indices: array("uint16", 6, 3), evidenceIDs: [`call-${id}`],
});
const scene = (over = {}) => readGeoScenes({
  scenes: [{
    sceneID: "s", revision: 1, label: "s",
    frame: { crs: "EPSG:26720", vertical: "twt_ms", verticalIncreasesDownward: true,
             extent: [0, 0, 0, 1000, 1000, 4000], horizontalUnit: "m", datum: "MSL" },
    surfaces: [surface("h1", "horizon"), surface("h2", "horizon"), surface("f1", "fault")],
    wells: [{ wellID: "w", label: "L-30", pointCount: 2, path: array("float32", 6, 4), markers: [], evidenceIDs: ["well-l30"] }],
    fields: [], volumes: [], limits: [], source: "test",
    ...over,
  }],
})[0];

test("all three sequences are built, each naming the requirement it exists for", () => {
  const built = sequencesFor(scene());
  assert.deepEqual(built.map((s) => s.sequenceID), [
    "observation-to-subsurface", "what-the-data-constrain", "what-new-evidence-changes",
  ]);
  for (const s of built) assert.ok(s.requirement.length > 40, `${s.sequenceID} has no stated requirement`);
});

test("the comparison sequence holds its camera absolutely still", () => {
  /*
   * The scientific point of that shot: a camera that moves between two states invites the eye to
   * attribute the difference to the move. A drift of one degree makes the argument false while still
   * looking correct, which is the kind of error nobody catches by watching.
   */
  const compare = sequencesFor(scene()).find((s) => s.sequenceID === "what-the-data-constrain");
  assert.equal(compare.cameraMayMove, false);
  assert.equal(cameraHeldStill(compare), true);

  const drifted = { ...compare, steps: compare.steps.map((s, i) => (i === 1 ? { ...s, camera: { ...s.camera, azimuth: s.camera.azimuth + 0.02 } } : s)) };
  assert.equal(cameraHeldStill(drifted), false, "a drift must be caught, not tolerated");
});

test("a sequence that is allowed to move is not held to stillness", () => {
  const reveal = sequencesFor(scene()).find((s) => s.sequenceID === "observation-to-subsurface");
  assert.equal(reveal.cameraMayMove, true);
  assert.equal(cameraHeldStill(reveal), true, "permission to move is not a failure");
});

test("the first sequence starts with nothing interpreted and adds one thing at a time", () => {
  // "Each revealed object corresponds to an actual admitted artifact" — so the first frame must not
  // already contain the interpretation the sequence exists to build up.
  const reveal = sequencesFor(scene()).find((s) => s.sequenceID === "observation-to-subsurface");
  assert.deepEqual(reveal.steps[0].state.surfaces, []);
  assert.equal(reveal.steps[0].state.wells, false);
  assert.deepEqual(reveal.steps[0].revealsEvidence, [], "the opening frame reveals nothing");

  assert.deepEqual(stateAt(reveal, 2).surfaces, ["h1", "h2"], "horizons before the fault");
  assert.deepEqual(stateAt(reveal, 3).surfaces, ["h1", "h2", "f1"]);
  assert.equal(stateAt(reveal, 3).wells, true);
});

test("every revealed step names the artifacts it is showing", () => {
  // "What am I looking at" has to have an answer, or the shot is an assertion.
  for (const sequence of sequencesFor(scene())) {
    for (const [i, step] of sequence.steps.entries()) {
      if (i === 0) continue;
      assert.ok(step.says.length > 10, `${sequence.sequenceID} step ${i} says nothing`);
    }
  }
  const reveal = sequencesFor(scene()).find((s) => s.sequenceID === "observation-to-subsurface");
  assert.deepEqual(reveal.steps[2].revealsEvidence, ["call-h1", "call-h2"]);
  assert.ok(reveal.steps[3].revealsEvidence.includes("well-l30"));
});

test("sequences are built from the scene, not written down", () => {
  /*
   * A hard-coded shot list would keep revealing "Top reservoir" after a rename, and would reveal
   * nothing at all on a scene with different geology.
   */
  const renamed = scene({ surfaces: [surface("marker-a", "horizon"), surface("splay", "fault")] });
  const reveal = sequencesFor(renamed).find((s) => s.sequenceID === "observation-to-subsurface");
  assert.deepEqual(stateAt(reveal, 3).surfaces, ["marker-a", "splay"]);
});

test("a scene with no surfaces produces sequences that reveal nothing rather than crashing", () => {
  const bare = scene({ surfaces: [], wells: [] });
  const built = sequencesFor(bare);
  assert.equal(built.length, 3);
  assert.deepEqual(stateAt(built[0], 3).surfaces, []);
});

test("a sequence knows when the geometry moved out from under it", () => {
  /*
   * Replaying it anyway would produce a shot list that silently reveals less than it says it does.
   * The missing ids come back rather than a boolean, because "which faults vanished" is the question
   * somebody will actually have.
   */
  const sequence = sequencesFor(scene())[0];
  assert.deepEqual(staleAgainst(sequence, scene()), []);
  const reworked = scene({ surfaces: [surface("h1", "horizon")] });
  assert.deepEqual(staleAgainst(sequence, reworked), ["f1", "h2"]);
});

test("a sequence reports its own running time", () => {
  const built = sequencesFor(scene());
  assert.equal(sequenceSeconds(built[0]), 9);
  for (const s of built) assert.ok(sequenceSeconds(s) > 0, `${s.sequenceID} takes no time`);
  assert.equal(built[0].steps[0].seconds, 0, "the opening frame is a cut, not a move");
});

test("folded state carries a step's changes forward and leaves the rest alone", () => {
  // A step says only what it changes, so the export path and the live player must fold identically —
  // or the frames a film uses are not the frames the workbench showed.
  const compare = sequencesFor(scene()).find((s) => s.sequenceID === "what-the-data-constrain");
  assert.equal(stateAt(compare, 0).prior, true);
  assert.equal(stateAt(compare, 1).prior, false);
  assert.equal(stateAt(compare, 1).field, true, "unchanged keys survive the fold");
  assert.equal(stateAt(compare, 2).uncertainty, true);
  assert.equal(stateAt(compare, 2).cut, 0.5, "set once in step one, still set in step three");
});
