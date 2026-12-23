import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decodeKnowledgeGraph } from "../dist/knowledge-graph.js";
const fixture = JSON.parse(readFileSync(new URL("../../../../contracts/upstream/imbra/v1/fixtures/knowledge-graph/workspace-page.json", import.meta.url)));

test("workspace graph preserves mixed modalities, unread originals, and explicit people/segment references", () => {
  const graph = decodeKnowledgeGraph(fixture);
  assert.deepEqual(graph, fixture);
  assert.ok(graph.nodes.some(node => node.kind === "person"));
  assert.ok(graph.nodes.some(node => node.modality === "image" && node.reading !== "indexed"));
  assert.ok(graph.edges.some(edge => edge.kind === "evidenced_by"));
});
test("graph rejects incompatible schema, invalid reading states and fabricated complete page shape", () => {
  assert.throws(() => decodeKnowledgeGraph({ ...fixture, schema_version: "2.0.0" }));
  assert.throws(() => decodeKnowledgeGraph({ ...fixture, nodes: [{ ...fixture.nodes[0], reading: "verified_true" }] }));
  assert.throws(() => decodeKnowledgeGraph({ ...fixture, counts: { ...fixture.counts, unread: -1 } }));
});
