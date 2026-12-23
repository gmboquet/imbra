import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { mountWorkspaceGraph } from "../dist/src/workspace-graph-view.js";
import { mountMeetingWorkspace } from "../dist/src/meeting-workspace-view.js";
import { installFakeDOM } from "./dom-fixture.mjs";
const graph = JSON.parse(readFileSync(new URL("../../../contracts/upstream/imbra/v1/fixtures/knowledge-graph/workspace-page.json", import.meta.url)));
const meetings = JSON.parse(readFileSync(new URL("../../../contracts/upstream/imbra/v1/fixtures/meeting/roundtrip.json", import.meta.url)));
const text = node => [node.textContent, ...(node.children ?? []).map(text)].join(" ");
const tick = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

test("workspace graph ignores stale account responses and clears old source content on reconnect", async () => {
  const { FakeElement } = installFakeDOM(), root = new FakeElement("section");
  let resolve;
  const view = mountWorkspaceGraph(root, () => {});
  view.setConnection({ serviceRequest: async () => new Promise(done => { resolve = done; }) });
  view.setConnection(null); resolve(graph); await tick();
  assert.doesNotMatch(text(root), new RegExp(graph.nodes[0].label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(text(root), /Connect a workspace/);
});
test("graph uses explicit edges, distinguishes another page from unavailable evidence, and opens the real source", async () => {
  const { FakeElement } = installFakeDOM(), root = new FakeElement("section"); let opened;
  const view = mountWorkspaceGraph(root, work => { opened = work; });
  view.setConnection({ serviceRequest: async (_, decode) => decode(graph) }); await tick();
  assert.match(text(root), /Links show recorded relationships/);
  const workNode = graph.nodes.find(node => node.locator.work);
  root.querySelector(`[data-node-id="${workNode.id}"]`).dispatch("click");
  root.querySelectorAll("button").find(button => button.textContent === "Open source in Library").dispatch("click");
  assert.equal(opened, workNode.locator.work);
});
test("small graphs automatically load Library, meeting and edge-only pages without extra clicks", async () => {
  const { FakeElement } = installFakeDOM(), root = new FakeElement("section"); let calls = 0;
  const view = mountWorkspaceGraph(root, () => {});
  view.setConnection({ serviceRequest: async (_, decode) => decode(++calls === 1
    ? { ...graph, nodes: graph.nodes.slice(0, 2), edges: [], next_cursor: "meeting-page", complete: false }
    : calls === 2 ? { ...graph, nodes: graph.nodes.slice(2), edges: [], next_cursor: "edges-page", complete: false }
    : { ...graph, nodes: [], next_cursor: null, complete: true }) });
  await tick(); assert.equal(calls, 3); assert.match(text(root), /24 of 24 nodes loaded/); assert.match(text(root), /All pages loaded/);
});
test("meeting workspace does not retain an old account's transcript after disconnect during read", async () => {
  const { FakeElement } = installFakeDOM(), root = new FakeElement("section");
  let finishRead;
  const fixture = meetings.meeting_page;
  const transport = { serviceRequest: async (path, decode) => {
    if (path.endsWith("/policy")) return decode(meetings.meeting_policy);
    if (path.includes("/people?")) return decode(meetings.meeting_people);
    if (path.includes("?limit=")) return decode(fixture);
    if (path.endsWith("/read")) return new Promise(resolve => { finishRead = () => resolve(meetings.meeting_result); });
    throw new Error(path);
  } };
  const view = mountMeetingWorkspace(root, () => {}, () => {});
  view.setConnection(transport, { can_manage: true, extensions: { "imbra.workspace:capabilities": ["durable-meetings"] } }); await tick();
  root.querySelectorAll("button").find(button => button.className === "meeting-history-row").dispatch("click"); await tick();
  view.setConnection(null, null); finishRead(); await tick();
  assert.equal(root.hidden, true); assert.equal(root.querySelector(".meeting-workspace-detail").children.length, 0);
});

test("meeting graph navigation uses canonical source locators for transcripts and person history", async () => {
  const { FakeElement } = installFakeDOM(), root = new FakeElement("section"); let meeting, person;
  const view = mountWorkspaceGraph(root, () => {}, { meeting: id => { meeting = id; }, person: id => { person = id; } });
  view.setConnection({ serviceRequest: async (_, decode) => decode(graph) }); await tick();
  const segment = graph.nodes.find(node => node.kind === "segment");
  root.querySelector(`[data-node-id="${segment.id}"]`).dispatch("click");
  root.querySelectorAll("button").find(node => node.textContent === "Open meeting and transcript").dispatch("click");
  assert.equal(meeting, segment.locator.location.meeting_id);
  const profile = graph.nodes.find(node => node.kind === "person");
  root.querySelector(`[data-node-id="${profile.id}"]`).dispatch("click");
  root.querySelectorAll("button").find(node => node.textContent === "Open person’s meeting history").dispatch("click");
  assert.equal(person, profile.locator.location.person_id);
});
