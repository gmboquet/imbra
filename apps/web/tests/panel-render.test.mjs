import assert from "node:assert/strict";
import test from "node:test";

import {
  bandPass,
  cellPosition,
  decimationFor,
  frameOf,
  minMaxDecimate,
  project,
  ramp,
} from "../dist/src/panel-render.js";
import { SelectionBus, describeSelection, expresses, sameSelection } from "../dist/src/selection.js";
import {
  budgetLines,
  budgetRequest,
  costSplit,
  readTeam,
  unattributedSeconds,
} from "../dist/src/project-model.js";

/* -------------------------------------------------------------------------------- drawing numbers */

test("decimation keeps the peak instead of dropping it", () => {
  /*
   * Every nth sample of a seismogram loses the peak — the one feature the trace exists to show — and
   * loses it silently, so a station whose true peak is 470 counts renders as a quiet wiggle. Each
   * output pixel keeps the highest and lowest sample in its bucket, so the envelope survives.
   */
  const samples = [0, 0, 470, 0, 0, 0, -300, 0];
  const buckets = minMaxDecimate(samples, 2);
  assert.deepEqual(buckets, [[0, 470], [-300, 0]]);
  // A plain stride would have taken indices 0 and 4, both zero.
  assert.equal(samples.filter((_, index) => index % 4 === 0).some((value) => value !== 0), false);
});

test("two pixels per sample is where drawing more draws nothing", () => {
  assert.equal(decimationFor(1600, 400, 2), 2);
  assert.equal(decimationFor(200, 400, 2), 1);
  assert.equal(decimationFor(1000, 0), 1);
});

test("a band-pass at the wrong rate would move the corner, so the rate is required", () => {
  const samples = Array.from({ length: 256 }, (_, index) => Math.sin(index / 2) + 5);
  // A high-pass removes the constant offset; nothing else about the shape is asserted, because this
  // is a reading aid rather than a designed filter and pretending otherwise would be the wrong claim.
  const filtered = bandPass(samples, 20, 0.5, 0);
  const mean = filtered.reduce((total, value) => total + value, 0) / filtered.length;
  assert.ok(Math.abs(mean) < 1, `offset should be removed, mean was ${mean}`);
  // A rate that makes no sense leaves the samples alone rather than producing nonsense.
  assert.deepEqual(bandPass(samples, 0, 1, 2), samples);
});

test("a ramp clamps rather than wrapping", () => {
  assert.deepEqual(ramp("viridis", -1), ramp("viridis", 0));
  assert.deepEqual(ramp("viridis", 2), ramp("viridis", 1));
  assert.notDeepEqual(ramp("terrain", 0), ramp("terrain", 1));
});

test("a grid with no bounds has no position, rather than an invented one", () => {
  const unframed = { width: 4, height: 4, values: [], min: 0, max: 1, bounds: null, crs: null, units: null, decimation: 1 };
  assert.equal(cellPosition(unframed, 0, 0), null);
  const framed = { ...unframed, bounds: [28, 85, 29, 86], crs: "EPSG:4326" };
  const at = cellPosition(framed, 0, 0);
  assert.ok(at.lat < 29 && at.lat > 28 && at.lon > 85 && at.lon < 86);
});

test("points get a padded frame, or the raster's own when one is docked", () => {
  const points = [{ lat: 28.2, lon: 85.5 }, { lat: 28.4, lon: 85.7 }];
  const padded = frameOf(points, null);
  assert.ok(padded.south < 28.2 && padded.north > 28.4);
  const grid = { bounds: [27, 84, 30, 87] };
  assert.deepEqual(frameOf(points, grid), { south: 27, west: 84, north: 30, east: 87 });
  assert.equal(frameOf([], null), null);
  const at = project({ south: 0, west: 0, north: 10, east: 10 }, 10, 0, 100, 100);
  assert.deepEqual([at.x, at.y], [0, 0]);
});

/* -------------------------------------------------------------------------------- one selection */

test("a panel that cannot express the selection dims; nothing dims for no selection", () => {
  // Clearing would assert that nothing here relates to the selection, which is a claim about the data.
  assert.equal(expresses(null, []), true);
  assert.equal(expresses({ kind: "call", callID: "call-1" }, ["claim"]), false);
  assert.equal(expresses({ kind: "call", callID: "call-1" }, ["call"]), true);
});

test("publishing the same selection twice does not wake every panel again", () => {
  const bus = new SelectionBus();
  let woken = 0;
  bus.subscribe(() => {
    woken += 1;
  });
  bus.publish({ kind: "call", callID: "call-1" }, "chain");
  bus.publish({ kind: "call", callID: "call-1" }, "chain");
  assert.equal(woken, 1);
});

test("the publisher is told it was the publisher, so it does not fight its own click", () => {
  const bus = new SelectionBus();
  const seen = [];
  bus.subscribe((selection, origin) => seen.push(origin));
  bus.publish({ kind: "kbItem", itemID: "item-1" }, "store-panel");
  assert.deepEqual(seen, ["store-panel"]);
});

test("selections compare by value, including a region's box", () => {
  const a = { kind: "region", bbox: [1, 2, 3, 4], crs: "EPSG:4326" };
  assert.equal(sameSelection(a, { ...a, bbox: [1, 2, 3, 4] }), true);
  assert.equal(sameSelection(a, { ...a, bbox: [1, 2, 3, 5] }), false);
  assert.equal(sameSelection(null, null), true);
  assert.ok(describeSelection({ kind: "call", callID: "call-9" }).includes("call-9"));
});

/* ------------------------------------------------------------------------------------ the project */

test("a budget line nobody measured says so rather than sitting at zero", () => {
  // A progress bar at zero against twenty thousand tokens is a claim that the run used none.
  const budget = { tokens: 20000, cost: 25, wall_seconds: 900, cpu_seconds: 3600, accelerator_seconds: 0, memory_bytes: 0, storage_bytes: 0, network_bytes: 0, child_depth: 3 };
  const lines = budgetLines(budget, { elapsedSeconds: 1049.9, toolSeconds: null });
  const tokens = lines.find((line) => line.key === "tokens");
  assert.equal(tokens.limit, 20000);
  assert.equal(tokens.used, null);
  assert.equal(tokens.measuredBy, null);
  const wall = lines.find((line) => line.key === "wall_seconds");
  assert.equal(Math.round(wall.used), 1050);
  assert.match(wall.measuredBy, /clock/);
  // A zero from the platform is unset, not a limit of nothing.
  assert.equal(lines.find((line) => line.key === "accelerator_seconds").limit, null);
});

test("seconds inside tools are not called CPU seconds", () => {
  const lines = budgetLines(null, { elapsedSeconds: 100, toolSeconds: 40 });
  const cpu = lines.find((line) => line.key === "cpu_seconds");
  assert.equal(cpu.used, 40);
  assert.match(cpu.measuredBy, /not the same as CPU time/);
});

test("the gap between wall clock and tool time is the model, and it is stated", () => {
  assert.equal(unattributedSeconds({ elapsedSeconds: 100, toolSeconds: 38 }), 62);
  // Two absent numbers do not make a derived one.
  assert.equal(unattributedSeconds({ elapsedSeconds: null, toolSeconds: 38 }), null);
  assert.equal(unattributedSeconds(null), null);
});

test("the team says who bills and who does not, and keeps the unreachable visible", () => {
  const team = readTeam(["user:scientist"], [
    { name: "base3", kind: "model", where: "local", detail: "free" },
    { name: "open5", kind: "model", where: "remote", detail: "$15/Mtok" },
    { name: "modeling", kind: "agent", where: "local", available: false, reason: "no key" },
  ]);
  assert.equal(team[0].kind, "person");
  assert.deepEqual(costSplit(team), { local: 2, remote: 1, unknown: 0 });
  // A capability nobody can find does not exist, and a shortage nobody can see cannot be fixed.
  const blocked = team.find((member) => member.name === "modeling");
  assert.equal(blocked.available, false);
  assert.equal(blocked.reason, "no key");
});

test("a budget change is a sentence to send, not a control that changes it", () => {
  const line = { key: "tokens", label: "Tokens", units: "tokens", limit: 20000, used: null, measuredBy: null };
  assert.match(budgetRequest(line, 40000), /raise the tokens budget from 20000 tokens to 40000 tokens/);
});
