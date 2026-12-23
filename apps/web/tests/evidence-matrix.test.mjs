import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  completed,
  EVIDENCE_LABEL,
  readMatrices,
  tally,
  unsupported,
} from "../dist/src/evidence-matrix.js";

const FIXTURE = join(
  dirname(dirname(fileURLToPath(import.meta.url))),
  "..",
  "reference-fixtures",
  "well-logs.reference.json",
);
const raw = JSON.parse(readFileSync(FIXTURE, "utf8"));
const matrices = readMatrices(raw);
const wells = matrices[0];
const claims = matrices[1];

test("a cell the source skipped is filled in, never left blank", () => {
  const bare = claims.rows.find((row) => row.rowID === "SYN-UNSUPPORTED");
  assert.deepEqual(bare.cells, {}, "the fixture records nothing for this statement");
  const filled = completed(claims).find((row) => row.rowID === "SYN-UNSUPPORTED");
  assert.equal(Object.keys(filled.cells).length, claims.columns.length);
  for (const column of claims.columns) {
    assert.equal(filled.cells[column].state, "not-found");
    // With where it was looked for, because a not-found without a scope is an assertion nobody can
    // check — and reads as "there is none".
    assert.match(filled.cells[column].source, /not found in/);
    assert.match(filled.cells[column].source, /Synthetic core table/);
  }
});

test("a matrix with no stated scope says so rather than implying one", () => {
  // A not-found only means something against a stated search scope. Without one, the fill-in says
  // that instead of naming libraries nobody searched.
  const scopeless = readMatrices({
    matrices: [{ title: "t", columns: ["a"], rows: [{ label: "r" }] }],
  })[0];
  assert.deepEqual(scopeless.searched, []);
  assert.match(completed(scopeless)[0].cells["a"].source, /no search scope was recorded/);
});

test("the three states are counted apart and never summed into missing", () => {
  const counted = tally(wells);
  assert.equal(counted.total, wells.rows.length * wells.columns.length);
  assert.equal(counted.held, 6);
  assert.equal(counted.absent, 1);
  assert.equal(counted.notFound, 5);
  assert.equal(counted.held + counted.absent + counted.notFound, counted.total);
  // A column a row skipped counts as not found, not as an empty space: the matrix declared the
  // column, so something was expected there.
  const sparse = readMatrices({
    matrices: [{ title: "t", columns: ["a", "b"], rows: [{ label: "r", cells: { a: { state: "held" } } }] }],
  })[0];
  assert.deepEqual(tally(sparse), { held: 1, absent: 0, notFound: 1, extracted: 0, total: 2 });
});

test("how a value came to be known is carried, because it changes what it is worth", () => {
  const s1 = claims.rows.find((row) => row.rowID === "SYN-PLUG-1");
  assert.equal(s1.cells["Porosity"].kind, "cited");
  const s2 = claims.rows.find((row) => row.rowID === "SYN-PLUG-2");
  assert.equal(s2.cells["Porosity"].kind, "measured");
  assert.notEqual(EVIDENCE_LABEL.measured, EVIDENCE_LABEL.cited);
  // A kind the file does not state is `unstated` rather than assumed to be a measurement.
  assert.equal(completed(claims)[0].cells["Permeability"].kind, "unstated");
});

test("a state the reader does not recognise is not-found, not held", () => {
  // The state that must never be inferred away. A record this reader could not understand has not
  // been successfully found, and calling it held would invent evidence.
  const odd = readMatrices({
    matrices: [{ title: "t", columns: ["a"], rows: [{ label: "r", cells: { a: { state: "probably" } } }] }],
  })[0];
  assert.equal(odd.rows[0].cells["a"].state, "not-found");
  assert.equal(odd.rows[0].cells["a"].source, "source not recorded");
});

test("the gaps are their own list, derived from the same cells", () => {
  const gaps = unsupported(wells);
  assert.equal(gaps.length, 2, "every well is missing something");
  const wellB = gaps.find((gap) => gap.rowID === "SYN-B");
  assert.equal(wellB.columns.length, 4);
  assert.ok(wellB.columns.includes("Array sonic"));

  // A statement nothing supports appears with every column named.
  const bare = unsupported(claims).find((gap) => gap.rowID === "SYN-UNSUPPORTED");
  assert.deepEqual(bare.columns, claims.columns);

  // A complete matrix has no gap list rather than an empty heading somebody has to read past.
  const full = readMatrices({
    matrices: [{ title: "t", columns: ["a"], searched: ["x"], rows: [{ label: "r", cells: { a: { state: "held", value: "v", source: "s" } } }] }],
  })[0];
  assert.deepEqual(unsupported(full), []);
});

test("a matrix with no columns is not a matrix", () => {
  assert.deepEqual(readMatrices({ matrices: [{ title: "t", columns: [] }] }), []);
  assert.deepEqual(readMatrices({ matrices: [{ columns: ["a"] }] }), [], "and one with no title is not one either");
  assert.deepEqual(readMatrices({}), []);
});
