import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { pairByDepth } = await import("../dist/src/panel-crossplot.js");

/*
 * Pairing two curves by depth, against the scan it replaced.
 *
 * The scan was replaced by a sorted binary search for speed, and was claimed identical. It was not: the
 * search broke ties by depth order where the scan broke them by array order, and on curves with repeated
 * depths the two disagreed on 11,550 of 20,000 random pairs. The scan is kept here as the reference, so
 * "identical" is something this file checks rather than something a commit message says.
 */
function scan(x, y, tolerance = 0.5) {
  const points = [];
  for (const [i, depth] of x.depths.entries()) {
    const xv = x.values[i];
    if (xv === null || xv === undefined) continue;
    let best = null;
    for (const [j, other] of y.depths.entries()) {
      const yv = y.values[j];
      if (yv === null || yv === undefined) continue;
      const apart = Math.abs(other - depth);
      if (apart > tolerance) continue;
      if (best === null || apart < best.apart) best = { value: yv, apart };
    }
    if (best !== null) points.push({ x: xv, y: best.value, depth, apartM: best.apart });
  }
  return points;
}
const curve = (depths, values) => ({ mnemonic: "C", depths, values, datum: { kind: "KB", elevationM: 0 }, candidates: [], source: "log" });

test("a tie goes to the reading that comes first in the curve, as the scan chose", () => {
  // A sample at 99.5 between two readings both at 99: the scan kept the first.
  assert.equal(pairByDepth(curve([99.5], [1]), curve([99, 99], [10, 20])).points[0].y, 10);
  // Equally near above and below, listed deeper-first: the scan kept the one it met first.
  assert.equal(pairByDepth(curve([100], [1]), curve([100.5, 99.5], [10, 20])).points[0].y, 10);
});

test("pairings match the scan on curves full of exact ties", () => {
  let seed = 7;
  const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  for (let k = 0; k < 4000; k += 1) {
    const depth = () => Math.round(random() * 40) / 4;           // a quarter-metre grid: ties everywhere
    const value = () => (random() < 0.15 ? null : random());
    const n = 1 + Math.floor(random() * 6);
    const m = 1 + Math.floor(random() * 6);
    const x = curve(Array.from({ length: n }, depth), Array.from({ length: n }, value));
    const y = curve(Array.from({ length: m }, depth), Array.from({ length: m }, value));
    assert.deepEqual(pairByDepth(x, y).points, scan(x, y), `pair ${k} differs from the scan`);
  }
});
