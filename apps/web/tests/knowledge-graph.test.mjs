import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { edgesOf, knowledgeGraph, radiusOf, schemaLabel } from "../dist/src/knowledge-graph.js";
import { readResearchRun } from "../dist/src/research-run.js";

const FIXTURE = join(
  dirname(dirname(fileURLToPath(import.meta.url))),
  "..",
  "reference-fixtures",
  "research-run.reference.json",
);
const raw = JSON.parse(readFileSync(FIXTURE, "utf8"));
const run = readResearchRun(raw, "run-reference");
const graph = knowledgeGraph(run);

test("the conclusion's references are edges, and they resolve", () => {
  /*
   * The one relation the store actually records, and the reason a graph beats a list here:
   * `final_hazard_judgment` names the eight findings its conclusion rests on. A list shows eight
   * hex strings in a payload; a graph shows a conclusion with eight things under it.
   */
  const references = graph.edges.filter((edge) => edge.kind === "reference");
  assert.equal(references.length, 8);
  const from = new Set(references.map((edge) => edge.from));
  assert.equal(from.size, 1, "all eight come off the same conclusion");
  const ids = new Set(graph.nodes.map((node) => node.itemID));
  assert.ok(references.every((edge) => ids.has(edge.to)), "and every one lands on a node in the store");
});

test("a reference to an item the store does not hold is not an edge to nowhere", () => {
  // Drawn to a node that is not there it would be a dangling line; invented as a node it would be an
  // item nobody stored. It is simply not an edge.
  const dangling = readResearchRun({
    knowledge: {
      items: [{ full_id: "aaaa0000", payload: {}, references: ["bbbb1111", "aaaa0000"] }],
      writes: [],
      reads: [],
    },
  });
  assert.deepEqual(edgesOf(dangling.knowledgeItems), [], "and an item does not reference itself");
});

test("two items written from overlapping calls are dashed, and never confused with a reference", () => {
  const shared = readResearchRun({
    knowledge: {
      items: [{ full_id: "aaaa0000" }, { full_id: "bbbb1111" }],
      // Both read back by the same call: overlapping provenance, which is an inference and not a record.
      writes: [{ n: 1, id: "aaaa0000" }, { n: 2, id: "bbbb1111" }],
      reads: [{ n: 5, id: "aaaa0000" }, { n: 5, id: "bbbb1111" }],
    },
  });
  const edges = edgesOf(shared.knowledgeItems);
  assert.equal(edges.length, 1);
  assert.equal(edges[0].kind, "co-derivation");
  assert.equal(edges[0].shared, 1);
});

test("a reference already says the stronger thing, so no second line is drawn", () => {
  // Two lines between one pair reads as two relations.
  const both = readResearchRun({
    knowledge: {
      items: [{ full_id: "aaaa0000", references: ["bbbb1111"] }, { full_id: "bbbb1111" }],
      writes: [{ n: 1, id: "aaaa0000" }, { n: 2, id: "bbbb1111" }],
      reads: [{ n: 5, id: "aaaa0000" }, { n: 5, id: "bbbb1111" }],
    },
  });
  const edges = edgesOf(both.knowledgeItems);
  assert.equal(edges.length, 1);
  assert.equal(edges[0].kind, "reference");
});

test("sharing a schema is never an arrow", () => {
  /*
   * "These are the same kind of thing" is not a claim that one rests on the other, and an arrow says
   * it does. The layout expresses kinship by proximity instead. Nine items in this run share the
   * basin-finding schema and none of that produces an edge.
   */
  const kin = graph.nodes.filter((node) => node.schema === "imbra://synthetic/basin-finding/1");
  assert.equal(kin.length, 9);
  const between = new Set(kin.map((node) => node.itemID));
  const drawn = graph.edges.filter(
    (edge) => edge.kind === "co-derivation" && between.has(edge.from) && between.has(edge.to),
  );
  assert.equal(drawn.length, 0);
});

test("a round trip through the store is found and named", () => {
  /*
   * The laundering pattern. A value the model computed, stored, and read back carries the store's
   * authority from that point on — and as two unrelated rows it is invisible. The reference run does
   * it twice.
   */
  assert.equal(graph.cycles.length, 2);
  for (const cycle of graph.cycles) {
    assert.match(cycle.writtenByCallID, /^call-\d+$/);
    assert.ok(cycle.readByCallIDs.length > 0);
    // Written before it was read, or it is not a round trip.
    const wrote = Number(cycle.writtenByCallID.slice(5));
    assert.ok(cycle.readByCallIDs.every((id) => Number(id.slice(5)) > wrote));
  }
});

test("the same store lays out the same way, twice running", () => {
  /*
   * A requirement, not an optimisation. Two people looking at one run have to be able to say "the node
   * at the top left" and mean the same node, and a layout seeded from `Math.random` makes that
   * sentence meaningless.
   */
  const again = knowledgeGraph(readResearchRun(raw, "run-reference"));
  assert.deepEqual(
    again.nodes.map((node) => [node.itemID, node.x, node.y]),
    graph.nodes.map((node) => [node.itemID, node.x, node.y]),
  );
  // And every node lands somewhere on the canvas rather than off the edge of it.
  for (const node of graph.nodes) {
    assert.ok(node.x >= 20 && node.x <= 980, `x ${node.x}`);
    assert.ok(node.y >= 20 && node.y <= 980, `y ${node.y}`);
  }
  // A different store gets its own arrangement rather than inheriting this one.
  const other = knowledgeGraph(
    readResearchRun({ knowledge: { items: [{ full_id: "zzzz9999" }, { full_id: "yyyy8888" }], writes: [], reads: [] } }),
  );
  assert.notDeepEqual(other.nodes.map((n) => [n.x, n.y]), graph.nodes.slice(0, 2).map((n) => [n.x, n.y]));
});

test("nodes are sized by payload, on a scale where area is what tracks the size", () => {
  // A one-line fact must not look like a whole finding. Square root, so twice the bytes is twice the
  // ink rather than four times it.
  const smallest = graph.nodes.reduce((least, node) => (node.bytes < least.bytes ? node : least));
  const largest = graph.nodes.reduce((most, node) => (node.bytes > most.bytes ? node : most));
  // The JSON's own byte length: `{"what":"smoke test"}` against a whole hazard judgment.
  assert.equal(smallest.bytes, 17);
  assert.equal(largest.bytes, 623);
  assert.ok(largest.radius > smallest.radius * 2);
  // An empty store does not divide by zero into a node of no size.
  assert.ok(radiusOf(0, 0) > 0);
  assert.ok(radiusOf(100, 100) > radiusOf(25, 100));
});

test("a node is labelled by its schema and identified by its id", () => {
  /*
   * The label is a name and the id is the identity — this store is content-addressed, and two items
   * can share a schema and be different facts.
   */
  assert.equal(schemaLabel("https://mixle.org/schema/v1/impoundment"), "impoundment");
  assert.equal(schemaLabel("https://mixle.org/schema/v1/hazard_judgment"), "hazard_judgment");
  // A trailing version is not a name.
  assert.equal(schemaLabel("imbra://synthetic/basin-finding/1"), "basin-finding");
  assert.equal(schemaLabel("mixle://schema/disaster-finding/1"), "disaster-finding");
  assert.equal(schemaLabel(null), "no schema");
  assert.equal(schemaLabel(""), "no schema");
  assert.ok(graph.nodes.every((node) => node.shortID.length === 12));
});

test("every write is remembered, so a re-store can be a second arrow and not a second node", () => {
  const restored = readResearchRun({
    knowledge: {
      items: [{ full_id: "aaaa000011112222", payload: { v: 1 } }],
      writes: [
        { n: 3, id: "aaaa00001111", already: false },
        { n: 9, id: "aaaa00001111", already: true },
      ],
      reads: [],
    },
  });
  const one = knowledgeGraph(restored);
  assert.equal(one.nodes.length, 1, "the store did not grow");
  assert.deepEqual(one.nodes[0].writeCallIDs, ["call-3", "call-9"], "and the model wrote twice");
  assert.equal(one.nodes[0].writtenByCallID, "call-3", "the first write is the one that made it");
  assert.equal(one.nodes[0].unchanged, true);
});

test("when the run wrote is carried, because when it wrote is a finding", () => {
  /*
   * Every fact this run stored was stored in the last twelve per cent of it: the first write lands at
   * call 121 of 137. That is a fact about how the model works — it reasons, then records — and a list
   * cannot show it at all.
   */
  assert.equal(graph.writes, 10);
  assert.equal(graph.writeWindow.firstAt, 121);
  assert.equal(graph.writeWindow.lastAt, 137);
  assert.equal(graph.writeWindow.ofCalls, 137);
  // Items the store already held, which this run did not write, have no place on the scrubber.
  assert.ok(graph.nodes.some((node) => node.wroteAt === null));
  assert.equal(graph.nodes.filter((node) => node.wroteAt !== null).length, 10);
});

test("an empty store is a graph with nothing in it, not a crash", () => {
  const nothing = knowledgeGraph(readResearchRun({}));
  assert.deepEqual(nothing.nodes, []);
  assert.deepEqual(nothing.edges, []);
  assert.deepEqual(nothing.cycles, []);
  assert.equal(nothing.writeWindow.firstAt, null);
  // And one item is placed in the middle rather than wherever the seed happened to drop it.
  const one = knowledgeGraph(readResearchRun({ knowledge: { items: [{ full_id: "a" }], writes: [], reads: [] } }));
  assert.equal(one.nodes[0].x, 500);
  assert.equal(one.nodes[0].y, 500);
});
