import assert from "node:assert/strict";
import test from "node:test";
import { knowledgeGraph } from "../dist/src/knowledge-graph.js";

const item = (id, callID) => ({itemID:id,shortID:id,schema:null,modality:null,payloadBytes:10,writtenByCallID:callID,readByCallIDs:[],writeCallIDs:[callID],unchanged:false,references:[]});
test("imported global call numbers do not hide knowledge at the end of a local run", () => {
  const calls = [26,32,35].map(sequence=>({callID:`call-${sequence}`,sequence}));
  const graph = knowledgeGraph({runID:"subset",calls,byCallID:new Map(calls.map(c=>[c.callID,c])),knowledgeItems:[item("old","call-32"),item("corrected","call-35")]});
  assert.deepEqual(graph.writeWindow,{firstAt:2,lastAt:3,ofCalls:3});
  assert.deepEqual(graph.nodes.map(n=>n.wroteAt),[2,3]);
  assert.ok(graph.nodes.every(n=>n.wroteAt<=graph.writeWindow.ofCalls));
});

test("a write outside the imported run remains visible as pre-existing knowledge", () => {
  const graph = knowledgeGraph({runID:"outside",calls:[],byCallID:new Map(),knowledgeItems:[item("prior","call-900")]});
  assert.equal(graph.nodes[0].wroteAt,null);
  assert.equal(graph.writeWindow.firstAt,null);
});
