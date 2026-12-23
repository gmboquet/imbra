import assert from "node:assert/strict";
import test from "node:test";
import { rasterWidthKilometres } from "../dist/src/raster-scale.js";

test("Synthetic UTM raster has a positive 12.01 km grid width", () => {
  const bounds = [2000000, 490000, 2007000, 502010];
  assert.equal(rasterWidthKilometres({bounds, crs: "EPSG:32647"}), 12.01);
  assert.equal(rasterWidthKilometres({bounds, crs: "EPSG:32747"}), 12.01);
  assert.equal(rasterWidthKilometres({bounds, crs: "EPSG:4326"}), null);
});

test("geographic scale uses latitude; unsupported or invalid coordinates omit it", () => {
  assert.ok(Math.abs(rasterWidthKilometres({bounds: [-1, 0, 1, 1], crs: "EPSG:4326"}) - 111.32) < 1e-8);
  for (const grid of [
    {bounds: null, crs: "EPSG:4326"},
    {bounds: [0, 0, 1, 1], crs: null},
    {bounds: [0, 0, 1, 1], crs: "EPSG:99999"},
    {bounds: [0, 1, 1, 0], crs: "EPSG:4326"},
    {bounds: [0, 0, 1, NaN], crs: "EPSG:4326"},
    {bounds: [0, 0, 1, 1], crs: "EPSG:32600"},
  ]) assert.equal(rasterWidthKilometres(grid), null);
});
