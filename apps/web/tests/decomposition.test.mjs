import assert from "node:assert/strict";
import test from "node:test";

import { layout, operationOf, shapeOf } from "../dist/src/decomposition.js";

const node = (id, over = {}) => ({
  node_id: id,
  operation: id,
  capability: null,
  dependencies: [],
  child_problem: null,
  ...over,
});

test("depth is how far in a piece sits, so the plan can be read as a shape", () => {
  // The program has always carried this and the screen threw it away, rendering a flat numbered list —
  // so a run that broke a question into six pieces looked exactly like a run that did one thing.
  const rows = layout([
    node("write", { dependencies: ["analyse"] }),
    node("gather"),
    node("analyse", { dependencies: ["gather"] }),
  ]);

  assert.deepEqual(rows.map((r) => [r.node.node_id, r.depth]), [
    ["gather", 0],
    ["analyse", 1],
    ["write", 2],
  ]);
  assert.deepEqual(rows[2].waitsFor, ["analyse"]);
});

test("a node that opened a problem of its own is marked as where the work went", () => {
  const rows = layout([node("research", { child_problem: "problem-77" }), node("reply")]);
  assert.equal(rows.find((r) => r.node.node_id === "research").delegated, true);
  assert.equal(rows.find((r) => r.node.node_id === "reply").delegated, false);
});

test("a dependency on a node outside this program is a page boundary, not a parent", () => {
  // Treating it as a parent would bury the node under something the reader cannot see.
  const rows = layout([node("only", { dependencies: ["from-another-program"] })]);
  assert.equal(rows[0].depth, 0);
  assert.deepEqual(rows[0].waitsFor, []);
});

test("a cycle is survived rather than hung on", () => {
  // It cannot arise from a validated program, but showing the plan wrongly beats showing nothing.
  const rows = layout([node("a", { dependencies: ["b"] }), node("b", { dependencies: ["a"] })]);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => Number.isFinite(r.depth)));
});


// The disagreement that made every one of these tests pass while the running app showed the opposite:
// the generated contract says child_problem is a Problem object, and this view's own type said it was
// a string. Every test here passed a string, so `delegated` was true in tests and false in the app —
// for every node, in every program, since the view was written.
test("a delegation is recognised in the shape the daemon actually sends", () => {
  const asObject = layout([node("only", { child_problem: { problem_id: "problem-1/t1" } })]);
  assert.equal(asObject[0].delegated, true, "the daemon sends the whole Problem, not its id");

  const asString = layout([node("only", { child_problem: "problem-1" })]);
  assert.equal(asString[0].delegated, true, "an id-only document is still a delegation");

  assert.equal(layout([node("only")])[0].delegated, false);
  assert.equal(layout([node("only", { child_problem: null })])[0].delegated, false);
  assert.equal(layout([node("only", { child_problem: "" })])[0].delegated, false, "empty is not a delegation");
  assert.equal(layout([node("only", { child_problem: {} })])[0].delegated, false, "nor an object with no id");
});

test("one step is not dressed up as a decomposition", () => {
  // Most runs answer directly, and a screen announcing "1 step, 0 delegated" over every reply is noise
  // pretending to be insight.
  assert.equal(shapeOf(layout([node("respond")])), "Plan: respond directly, without breaking the question up.");
  assert.equal(shapeOf([]), "Nothing planned yet.");

  // Found in the running app: a run whose only piece went to a frontier model on a paid provider was
  // described as answering directly, with the row beneath it reading "delegate". One piece is still
  // not a decomposition, but it is also not a direct answer, and the difference is which model ran.
  assert.equal(
    shapeOf(layout([node("only", { child_problem: { problem_id: "problem-1/t1" } })])),
    "Plan: one piece, assigned to another agent.",
  );

  const staged = layout([node("gather"), node("analyse", { dependencies: ["gather"] })]);
  assert.equal(shapeOf(staged), "Plan: 2 pieces, scheduled in 2 stages.");

  const handed = layout([
    node("gather", { child_problem: "problem-1" }),
    node("analyse", { dependencies: ["gather"] }),
  ]);
  assert.equal(shapeOf(handed), "Plan: 2 pieces, scheduled in 2 stages; 1 assigned to another agent.");
});

test("a node with no capability says what it is rather than nothing", () => {
  assert.equal(operationOf(node("respond")), "deterministic synthesis");
  assert.equal(operationOf(node("x", { capability: { capability_id: "search.web" } })), "search.web");
});
