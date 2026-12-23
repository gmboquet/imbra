import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();
await import("./i18n-fixture.mjs");
const {
  mergePage, emptyGraph, InfoLayout, nodeAt, matches, neighbours, boundsOf, runOfNode, kindOf, rankMatches, filePathFor, withoutNode, fitView,
  folderOf, IN_CHATS, foldFolders, FOLD_AT, CROWDED_FILES, CROWDED_FOLD_AT, labelPlacer, spotsAround,
} = await import("../dist/src/info-graph.js");
const { mountInfoView, runOfEvidence, displayLabel, quotedFact } = await import("../dist/src/info-view.js");
const { mountKnowledgeExplorer } = await import("../dist/src/panel-explorer.js");
const { claimsToItems } = await import("../dist/src/knowledge-explorer.js");
const { readNavigation } = await import("../dist/src/workspace-navigation.js");

/*
 * Info: what the app knows from the chats and files it was given, in one place — drawn as a graph,
 * listed as facts, and browsed as files. It was three things scattered through the Library, and the
 * graph the daemon served was drawn by nothing.
 */

const node = (id, kind, extra = {}) => ({
  id, kind, label: extra.label ?? id, modality: "text", availability: kind === "gap" ? "missing" : "recorded", reading: "indexed",
  detail: extra.detail ?? "", artifact: null,
  locator: { work: null, upload: null, path: extra.path ?? null, ordinal: null, location: {} },
  provenance: { schema_id: null, schema_version: null, producer: null, model: null, transform: null, fidelity: null },
});
const edge = (source, target, kind, status = "in_scope") => ({ id: `${source}->${target}`, source, target, kind, predicate: null, basis: "decoded", target_status: status });
const page = (nodes, edges, next = null, revision = "0") => ({
  schema_version: "1.0.0", scope: { kind: "workspace", account: "local", sources: ["knowledge"], excluded: [] }, revision,
  nodes, edges, counts: { nodes: nodes.length, edges: edges.length, files: 0, parts: 0, unread: 0, issues: 0 },
  next_cursor: next, complete: next === null, extensions: {},
});

const TURN_A = "mixle-agent://run/run-abc123#assistant_text:1";
const TURN_B = "mixle-agent://run/run-abc123#assistant_text:9";
const store = () => page([
  node("f1", "knowledge", { label: "Recharge peaks in March", path: "survey/well-logs.csv" }),
  node("f2", "knowledge", { label: "The solver needs revision" }),
  node("f3", "knowledge", { label: "The model was tuned twice" }),
  node("file:survey/well-logs.csv", "artifact", { label: "well-logs.csv", path: "survey/well-logs.csv" }),
  node(TURN_A, "gap"), node(TURN_B, "gap"),
  node("agent://runtime:indexer", "gap"),
  node("doc:never-held", "gap"),
], [
  edge("f1", "file:survey/well-logs.csv", "derived_from"),
  edge("f1", "agent://runtime:indexer", "evidenced_by", "unavailable"),
  edge("f1", "doc:never-held", "evidenced_by", "unavailable"),
  edge("f2", TURN_A, "evidenced_by", "unavailable"),
  edge("f3", TURN_B, "evidenced_by", "unavailable"),
]);

test("chats and the agents that recorded a reading are told apart from sources the store does not hold", () => {
  const graph = mergePage(emptyGraph(), store());
  const kinds = Object.fromEntries(graph.nodes.map((n) => [n.id, n.kind]));
  assert.equal(kinds["f1"], "fact");
  assert.equal(kinds["file:survey/well-logs.csv"], "file");
  assert.equal(kinds["agent://runtime:indexer"], "agent");
  assert.equal(kinds["doc:never-held"], "missing");
  // Two turns of one chat are one chat, with both facts it produced around it.
  assert.equal(kinds["chat:run-abc123"], "chat");
  assert.equal(graph.nodes.filter((n) => n.kind === "chat").length, 1);
  assert.equal(graph.byId.get("chat:run-abc123").degree, 2);
  assert.equal(runOfNode(graph.byId.get("chat:run-abc123")), "run-abc123");
  assert.deepEqual(graph.counts, { facts: 3, files: 1, chats: 1, agents: 1, missing: 1, people: 0 });
  // Only what cannot be followed is drawn as missing.
  const missing = Object.fromEntries(graph.edges.map((e) => [e.target, e.missing]));
  assert.equal(missing["chat:run-abc123"], false);
  assert.equal(missing["agent://runtime:indexer"], false);
  assert.equal(missing["doc:never-held"], true);
});

test("drawing more never moves what is already drawn, and grows out of what it links to", () => {
  const first = mergePage(emptyGraph(), store());
  const before = new Map(first.nodes.map((n) => [n.id, [n.x, n.y]]));
  const more = mergePage(first, page([node("f4", "knowledge", { label: "Recharge fell in 2019", path: "survey/well-logs.csv" })],
    [edge("f4", "file:survey/well-logs.csv", "derived_from")]));
  for (const [id, [x, y]] of before) assert.deepEqual([more.byId.get(id).x, more.byId.get(id).y], [x, y], `${id} moved`);
  const file = more.byId.get("file:survey/well-logs.csv");
  const added = more.byId.get("f4");
  assert.ok(Math.hypot(added.x - file.x, added.y - file.y) <= 45, "a new fact starts beside the file it was read from");
  assert.equal(file.degree, 2);
});

test("the layout is the same on every machine and every reload, and it settles", () => {
  const settle = () => {
    const graph = mergePage(emptyGraph(), store());
    const layout = new InfoLayout(graph);
    let steps = 0;
    while (!layout.settled && steps < 1000) { layout.step(); steps += 1; }
    return { graph, steps };
  };
  const a = settle();
  const b = settle();
  assert.ok(a.steps < 1000, "it stops moving");
  for (const n of a.graph.nodes) {
    assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y), `${n.id} left the plane`);
    const twin = b.graph.byId.get(n.id);
    assert.deepEqual([twin.x, twin.y], [n.x, n.y], `${n.id} landed somewhere else the second time`);
  }
  // Linked things end nearer each other than unlinked ones.
  const fact = a.graph.byId.get("f1"), file = a.graph.byId.get("file:survey/well-logs.csv"), other = a.graph.byId.get("f3");
  assert.ok(Math.hypot(fact.x - file.x, fact.y - file.y) < Math.hypot(other.x - file.x, other.y - file.y));
});

test("finding and picking: by words or path, the node under a point, and what it links to", () => {
  const graph = mergePage(emptyGraph(), store());
  const hits = graph.nodes.filter((n) => matches(n, "well-logs")).map((n) => n.id).sort();
  assert.deepEqual(hits, ["f1", "file:survey/well-logs.csv"]);
  const target = graph.byId.get("f2");
  assert.equal(nodeAt(graph, target.x + 1, target.y, 2).id, "f2");
  assert.equal(nodeAt(graph, target.x + 500, target.y + 500, 2), null);
  assert.deepEqual(neighbours(graph, "f1").map((n) => n.node.id).sort(), ["agent://runtime:indexer", "doc:never-held", "file:survey/well-logs.csv"]);
  assert.ok(boundsOf(graph));
  assert.equal(boundsOf(emptyGraph()), null);
});

test("a node is named as a reader would say it, and a fact names the chat it came from", () => {
  const graph = mergePage(emptyGraph(), store());
  // A fact that is a grid's cut line of numbers is named as its card says it.
  const grid = mergePage(emptyGraph(), page([node("g", "knowledge", { label: "DSAA 60 40 -60.2 -59.9 44.1 44.3 -129.589 -70.008 -80.000…" })], []));
  assert.equal(displayLabel(grid.byId.get("g")), "A 60×40 grid of numbers");
  assert.equal(displayLabel(graph.byId.get("chat:run-abc123")), "Chat abc123");
  assert.equal(displayLabel(graph.byId.get("agent://runtime:indexer")), "Recorded by indexer");
  assert.equal(displayLabel(graph.byId.get("f1")), "Recharge peaks in March");
  assert.equal(runOfEvidence(["agent://runtime:indexer", TURN_A]), "run-abc123");
  assert.equal(runOfEvidence(["agent://runtime:indexer"]), null);
});

/* ------------------------------------------------------------------------------------ the view */

function panes() {
  const make = () => { const pane = new FakeElement("div"); pane.hidden = true; return pane; };
  return { graph: make(), facts: make(), files: make() };
}
const every = (n) => [n, ...(n.children ?? []).flatMap(every)];
const words = (n) => every(n).map((x) => x.textContent ?? "").join(" ");
const options = (over = {}) => ({
  totalFacts: () => 3, factDetail: () => null, showFile: () => true, openRun: () => true, showInFacts() {}, announce() {}, ...over,
});

test("the three views are tabs, one pane showing at a time, and the last one chosen is where it opens", () => {
  const root = new FakeElement("div");
  const held = panes();
  const saved = new Map();
  const storage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) };
  const view = mountInfoView(root, held, options({ storage }));
  const tabs = every(root).filter((n) => n.dataset?.infoTab);
  assert.deepEqual(tabs.map((n) => n.dataset.infoTab), ["graph", "facts", "files"]);
  assert.deepEqual([held.graph.hidden, held.facts.hidden, held.files.hidden], [false, true, true], "it starts on the graph");
  for (const run of tabs[1].listeners.get("click") ?? []) run({});
  assert.deepEqual([held.graph.hidden, held.facts.hidden, held.files.hidden], [true, false, true]);
  assert.equal(tabs[1].getAttribute("aria-selected"), "true");
  view.destroy();
  const again = panes();
  mountInfoView(new FakeElement("div"), again, options({ storage }));
  assert.equal(again.facts.hidden, false, "reopened where it was left");
});

test("where the graph cannot be drawn, it says so and the other views still work", () => {
  const noRoute = panes();
  mountInfoView(new FakeElement("div"), noRoute, options());
  assert.match(words(noRoute.graph), /does not serve a knowledge graph/);
  const noCanvas = panes();
  mountInfoView(new FakeElement("div"), noCanvas, options({ graphPage: async () => store() }));
  assert.match(words(noCanvas.graph), /cannot be drawn here/);
});

/* -------------------------------------------------------------------------------- files, found */

test("a file can be shown by its path: the file view, its folders open, the file selected", () => {
  const root = new FakeElement("div");
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => { try { return find(selector); } catch { return null; } };
  const handle = mountKnowledgeExplorer(root, {
    items: () => claimsToItems([
      { claim_id: "c1", statement: "Recharge peaks in March.", state: "supported", confidence: 0.8, evidence_ids: [], source_path: "/Users/me/survey/well-logs.csv" },
      { claim_id: "c2", statement: "The pumps ran twice.", state: "supported", confidence: 0.8, evidence_ids: [], source_path: "/Users/me/ops/pumps.json" },
    ]),
    artifactHref: () => null, onDrop() {}, onOpenConversation() {}, announce() {},
  });
  assert.equal(handle.reveal("/Users/me/ops/pumps.json"), true);
  const detail = every(root).find((n) => String(n.className).includes("kx-detail"));
  assert.match(words(detail), /The pumps ran twice/);
  // What the graph knows a file by: where it sits, not the whole path.
  assert.equal(handle.reveal("survey/well-logs.csv"), true);
  assert.match(words(detail), /Recharge peaks in March/);
  assert.equal(handle.reveal("/Users/me/nowhere.txt"), false);
  handle.destroy();
});

/* ------------------------------------------------------------------------------- the markup */

const section = (html, id) => {
  const start = html.indexOf(`<section id="${id}"`);
  assert.ok(start >= 0, `no ${id}`);
  let depth = 0;
  const tag = /<section\b|<\/section>/g;
  tag.lastIndex = start;
  for (let found = tag.exec(html); found; found = tag.exec(html)) {
    depth += found[0] === "</section>" ? -1 : 1;
    if (depth === 0) return html.slice(start, found.index);
  }
  throw new Error(`${id} never closes`);
};

test("the knowledge left the Library for Info, on every page, and the Library kept adding files", () => {
  for (const name of ["index.html", "local.html", "production.html", "demo.html"]) {
    const html = readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
    assert.match(html, /id="tab-info"[^>]*data-view-target="info"/, `${name}: no Info tab`);
    const info = section(html, "panel-info");
    const library = section(html, "panel-knowledge");
    for (const id of ["knowledge-explorer", "claim-list", "claim-search", "gap-list", "knowledge-ontology", "info-view"]) {
      assert.match(info, new RegExp(`id="${id}"`), `${name}: ${id} is not in Info`);
      assert.doesNotMatch(library, new RegExp(`id="${id}"`), `${name}: ${id} is still in the Library`);
    }
    assert.match(library, /id="add-folder-panel"/, `${name}: adding files left the Library`);
  }
  assert.equal(readNavigation({ getItem: () => JSON.stringify({ view: "info" }), setItem() {} }, "k").view, "info", "a remembered Info view is restored");
});

/* ------------------------------------------------------------------ what the audit found, fixed */

test("only the indexer is a recorder; a persona a fact cites is drawn, as cited and not held", () => {
  assert.equal(kindOf("gap", "agent://runtime:indexer"), "agent");
  assert.equal(kindOf("gap", "agent://persona:lead:mid"), "missing");
  const graph = mergePage(emptyGraph(), page(
    [node("penobscot-l30", "knowledge", { label: "The L-30 log runs from 1140 to 13950 feet." }), node("agent://persona:lead:mid", "gap")],
    [edge("penobscot-l30", "agent://persona:lead:mid", "evidenced_by", "unavailable")],
  ));
  assert.equal(graph.byId.get("agent://persona:lead:mid").kind, "missing", "shown by default, beside the fact that cites it");
  assert.deepEqual(graph.counts, { facts: 1, files: 0, chats: 0, agents: 0, missing: 1, people: 0 });
});

test("a file's name typed into the find box finds the file before the facts read from it", () => {
  const graph = mergePage(emptyGraph(), store());
  assert.deepEqual(rankMatches(graph.nodes, "well-logs").map((n) => n.id), ["file:survey/well-logs.csv", "f1"]);
  assert.deepEqual(rankMatches(graph.nodes, "well-logs.csv")[0].id, "file:survey/well-logs.csv");
  // A fact that says the word comes before one that only sits in a matching path.
  assert.deepEqual(rankMatches(graph.nodes, "recharge").map((n) => n.id), ["f1"]);
  assert.deepEqual(rankMatches(graph.nodes, ""), []);
});

test("a file node follows its own path once it is a real one, and borrows a fact's only until then", () => {
  const grouped = { path: "7f6e97b03075a818/porosity.csv", label: "porosity.csv" };
  assert.equal(filePathFor(grouped, [null, "/Users/me/data/porosity.csv"]), "/Users/me/data/porosity.csv");
  // A neighbour's path for a different file with the same ending is not taken.
  assert.equal(filePathFor(grouped, ["/Users/me/data/xporosity.csv"]), "7f6e97b03075a818/porosity.csv");
  assert.equal(filePathFor({ path: "/Volumes/survey/porosity.csv", label: "porosity.csv" }, ["/Users/me/data/porosity.csv"]), "/Volumes/survey/porosity.csv");
  assert.equal(filePathFor({ path: "C:\\survey\\porosity.csv", label: "porosity.csv" }, ["/Users/me/data/porosity.csv"]), "C:\\survey\\porosity.csv");
  assert.equal(filePathFor({ path: null, label: "porosity.csv" }, ["/Users/me/data/porosity.csv"]), "/Users/me/data/porosity.csv");
});

test("a retired fact leaves the drawing with what only it cited, and nothing else moves", () => {
  const graph = mergePage(emptyGraph(), store());
  const before = new Map(graph.nodes.map((n) => [n.id, [n.x, n.y]]));
  const after = withoutNode(graph, "f1");
  assert.equal(after.byId.has("f1"), false);
  assert.equal(after.byId.has("doc:never-held"), false, "cited only by the retired fact");
  assert.equal(after.byId.has("agent://runtime:indexer"), false);
  assert.equal(after.byId.has("file:survey/well-logs.csv"), true, "a file stays, read from or not");
  assert.equal(after.byId.has("chat:run-abc123"), true, "still cited by the other facts");
  assert.deepEqual(after.counts, { facts: 2, files: 1, chats: 1, agents: 0, missing: 0, people: 0 });
  for (const n of after.nodes) assert.deepEqual([n.x, n.y], before.get(n.id), `${n.id} moved`);
  assert.equal(withoutNode(after, "nothing-by-this-id"), after);
});

test("facts drawn by id do not end or restart the walk through the store's pages", () => {
  const first = mergePage(emptyGraph(), page([node("f1", "knowledge")], [], "cursor-2", "rev-1"));
  const byId = mergePage(first, page([node("f9", "knowledge")], [], null, "rev-1"), { paging: false });
  assert.equal(byId.byId.has("f9"), true);
  assert.equal(byId.complete, false);
  assert.equal(byId.nextCursor, "cursor-2");
  assert.equal(byId.moved, false);
  // A next page from another revision of the store is a drawing of two states.
  const moved = mergePage(first, page([node("f2", "knowledge")], [], null, "rev-2"));
  assert.equal(moved.moved, true);
  assert.equal(mergePage(first, page([node("f2", "knowledge")], [], null, "rev-1")).moved, false);
});

test("Fit leaves room for the names drawn beside nodes, so none is cut off at the edge", () => {
  const items = [
    { x: -200, y: 0, radius: 7, label: 0, labelFrom: Infinity },
    { x: 200, y: 40, radius: 7, label: 180, labelFrom: 0.45 },
    { x: 0, y: -60, radius: 4, label: 0, labelFrom: Infinity },
  ];
  const width = 800, height = 520, pad = 24;
  const view = fitView(items, width, height, { pad, min: 0.05, max: 2.2 });
  const right = items[1].x * view.scale + view.x + items[1].radius * Math.min(1.6, Math.max(0.55, view.scale)) + 6 + items[1].label;
  assert.ok(view.scale > 0.45, "near enough for the file's name to be drawn");
  assert.ok(right <= width - pad + 0.5, `the name ends at ${right}, past the edge`);
  const left = items[0].x * view.scale + view.x;
  assert.ok(left >= pad - 0.5);
  // Fitted to the nodes alone, the same name ran off the canvas.
  const bare = fitView(items.map((i) => ({ ...i, label: 0 })), width, height, { pad, min: 0.05, max: 2.2 });
  assert.ok(items[1].x * bare.scale + bare.x + 7 * 1.6 + 6 + 180 > width, "the old fit put it off the edge");
  assert.deepEqual(fitView([], 800, 520, { pad, min: 0.05, max: 2.2 }), { scale: 1, x: 400, y: 260 });
});

/*
 * Found on 2026-09-29: names kept clear of other names and never of the nodes around them, so in a
 * folder's small cluster "q35.md" was written across the square of q33.md and "q36.md" across q34.md.
 */
const cross = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
const square = (x, y, r = 5) => ({ box: [x - r - 1, y - r - 1, x + r + 1, y + r + 1] });
const dot = (x, y, r = 3) => ({ box: [x - r - 1, y - r - 1, x + r + 1, y + r + 1], small: true });

test("names in a folder's small cluster are placed clear of each other and of every node but their own", () => {
  // corpus/drop-0929 as it was drawn at 1024 by 680: four files thirty pixels apart.
  const files = [["q35.md", 252, 366], ["q33.md", 281, 373], ["q36.md", 246, 396], ["q34.md", 275, 398]];
  const nodes = files.map(([, x, y]) => square(x, y));
  const place = labelPlacer({ width: 926, height: 447, nodes });
  const named = files.map(([name, x, y], i) => place({ spots: spotsAround(x, y, 5), width: name.length * 6, node: i }));
  // Written at its first spot, as every name was, "q35.md" ran across the square of q33.md.
  const first = spotsAround(252, 366, 5)[0];
  assert.ok(cross([first.x - 2, first.y - 6.5, first.x + 38, first.y + 6.5], nodes[1].box), "the old spot crossed its neighbour");
  named.forEach((at, i) => {
    assert.ok(at, `${files[i][0]} is named`);
    nodes.forEach((other, j) => { if (j !== i) assert.ok(!cross(at.box, other.box), `${files[i][0]} crosses ${files[j][0]}`); });
    named.forEach((near, j) => { if (j !== i) assert.ok(!cross(at.box, near.box), `${files[i][0]} and ${files[j][0]} overlap`); });
  });
  assert.equal(named[0].align, "right", "q35.md moves to the left of its node, off the square of q33.md");

  // A spot off the canvas is not free: a file at the right-hand edge is named on its left.
  const edge = labelPlacer({ width: 300, height: 200, nodes: [square(290, 100)] })({ spots: spotsAround(290, 100, 5), width: 60, node: 0 });
  assert.equal(edge.align, "right");
  assert.ok(edge.box[0] >= 0 && edge.box[2] <= 300);
  // And no spot covers the node it names, whatever its size.
  for (const r of [2, 5, 9, 18]) {
    for (const spot of spotsAround(100, 100, r)) {
      const x0 = spot.align === "left" ? spot.x : spot.align === "right" ? spot.x - 30 : spot.x - 15;
      assert.ok(!cross([x0 - 2, spot.y - 6.5, x0 + 32, spot.y + 6.5], [100 - r, 100 - r, 100 + r, 100 + r]), `a spot covers its own node at r=${r}`);
    }
  }
});

test("a name covers a fact's dot only where there is nowhere else, and never a file's square or another name", () => {
  // A file inside the ring of its own facts' dots, as a file forty facts came from is drawn.
  const ring = Array.from({ length: 12 }, (_, i) => dot(200 + 40 * Math.cos((i * Math.PI) / 6), 150 + 40 * Math.sin((i * Math.PI) / 6)));
  const nodes = [square(200, 150, 7), ...ring];
  const request = { spots: spotsAround(200, 150, 7), width: 90, node: 0 };
  const over = labelPlacer({ width: 400, height: 300, nodes })(request);
  assert.ok(over, "named over the dots, rather than not at all");
  // Over as little of them as any spot allows.
  const least = Math.min(...request.spots.map((spot) => {
    const x0 = spot.align === "left" ? spot.x : spot.align === "right" ? spot.x - 90 : spot.x - 45;
    const box = [x0 - 2, spot.y - 6.5, x0 + 92, spot.y + 6.5];
    return ring.reduce((sum, { box: b }) => sum + Math.max(0, Math.min(box[2], b[2]) - Math.max(box[0], b[0])) * Math.max(0, Math.min(box[3], b[3]) - Math.max(box[1], b[1])), 0);
  }));
  assert.ok(least > 0, "every spot covers a dot");
  const covered = ring.reduce((sum, { box: b }) => sum + Math.max(0, Math.min(over.box[2], b[2]) - Math.max(over.box[0], b[0])) * Math.max(0, Math.min(over.box[3], b[3]) - Math.max(over.box[1], b[1])), 0);
  assert.equal(covered, least);
  // The same ring of files' squares leaves it nowhere.
  assert.equal(labelPlacer({ width: 400, height: 300, nodes: nodes.map(({ box }) => ({ box })) })(request), null);
  // Nor another name: once a name sits on the only free spot, a second one there is left out.
  const place = labelPlacer({ width: 400, height: 300, nodes: [] });
  assert.ok(place({ spots: [{ x: 10, y: 20, align: "left" }], width: 100 }));
  assert.equal(place({ spots: [{ x: 50, y: 24, align: "left" }], width: 100 }), null);
  // A folder's name on its plate may sit over its files and their dots, but never over a name.
  assert.ok(place({ spots: [{ x: 200, y: 150, align: "center" }], width: 100, height: 16, pad: 3, over: "nodes" }));
  assert.ok(labelPlacer({ width: 400, height: 300, nodes })({ spots: [{ x: 200, y: 150, align: "center" }], width: 100, height: 16, pad: 3, over: "nodes" }));
  assert.equal(place({ spots: [{ x: 40, y: 22, align: "left" }], width: 60, height: 16, pad: 3, over: "nodes" }), null);
});

test("what is picked or hovered is named even where nothing is free, over as little as it can", () => {
  const place = labelPlacer({ width: 400, height: 300, nodes: [square(100, 100)] });
  // Names already placed on every side of the node, none of them over it.
  const around = [
    { spots: [{ x: 110, y: 100, align: "left" }], width: 80, height: 40 },
    { spots: [{ x: 90, y: 100, align: "right" }], width: 80, height: 40 },
    { spots: [{ x: 100, y: 81, align: "center" }], width: 10, height: 22 },
    { spots: [{ x: 100, y: 119, align: "center" }], width: 10, height: 22 },
  ].map((request) => place(request));
  assert.ok(around.every(Boolean));
  const spots = spotsAround(100, 100, 5);
  assert.equal(place({ spots, width: 40, node: 0 }), null, "an ordinary name waits for the reader to hover or zoom in");
  assert.equal(place({ spots, width: 40, node: 0, over: "nodes" }), null, "one that may cover nodes still gives way to another name");
  const kept = place({ spots, width: 40, node: 0, over: "anything" });
  assert.ok(kept, "the picked or hovered one is drawn");
  const onNames = (box) => around.reduce((sum, { box: b }) => sum + Math.max(0, Math.min(box[2], b[2]) - Math.max(box[0], b[0])) * Math.max(0, Math.min(box[3], b[3]) - Math.max(box[1], b[1])), 0);
  const least = Math.min(...spots.map((spot) => {
    const x0 = spot.align === "left" ? spot.x : spot.align === "right" ? spot.x - 40 : spot.x - 20;
    return onNames([x0 - 2, spot.y - 6.5, x0 + 42, spot.y + 6.5]);
  }));
  assert.ok(least > 0);
  assert.equal(onNames(kept.box), least, "where it covers the least of the other names");
});

/* ------------------------------------------------------------------------ the graph, mounted */

/** A 2D context that draws nothing and measures eleven-pixel text roughly, so the view can run. */
const context2d = () => new Proxy({ measureText: (text) => ({ width: String(text).length * 6 }) }, {
  get: (target, key) => (key in target ? target[key] : () => {}),
  set: (target, key, value) => { target[key] = value; return true; },
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const factsPage = (from, count, next) => page(
  Array.from({ length: count }, (_, i) => node(`fact-${from + i}`, "knowledge", { label: `Fact number ${from + i}` })), [], next);

function mountGraph(over = {}, make = context2d) {
  FakeElement.prototype.getContext = function getContext() { return this.tagName === "canvas" ? make() : null; };
  try {
    const held = panes();
    const view = mountInfoView(new FakeElement("div"), held, options(over));
    view.visible(true);
    return { held, view };
  } finally {
    delete FakeElement.prototype.getContext;
  }
}

test("the graph keeps reading pages in the background, saying how far it has got, up to about a thousand facts", async () => {
  const asked = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { held, view } = mountGraph({
    totalFacts: () => 5000,
    graphPage: async (cursor) => {
      asked.push(cursor);
      if (cursor === "400") await gate;
      const at = cursor === null ? 0 : Number(cursor);
      return factsPage(at, 400, String(at + 400));
    },
  });
  const footer = () => every(held.graph).find((n) => n.className === "info-graph-footer");
  const more = () => footer().children.find((n) => n.textContent === "Draw more facts");
  await settle();
  assert.equal(footer().children[0].textContent, "Drawing 400 of 5,000 facts…", "the count shows while it reads");
  assert.equal(more().hidden, true, "nothing to press while it is reading by itself");
  release();
  for (let i = 0; i < 10; i += 1) await settle();
  assert.deepEqual(asked, [null, "400", "800"], "three pages of four hundred reach a thousand, and it stops");
  assert.equal(footer().children[0].textContent, "1,200 of 5,000 facts drawn");
  assert.equal(more().hidden, false, "past that, drawing more is a choice");
  view.destroy();
});

test("a store that ends before the cap is drawn whole, and says so", async () => {
  const { held, view } = mountGraph({
    totalFacts: () => 3,
    graphPage: async (cursor) => (cursor === null ? factsPage(0, 2, "2") : factsPage(2, 1, null)),
  });
  for (let i = 0; i < 6; i += 1) await settle();
  assert.equal(every(held.graph).find((n) => n.className === "info-graph-footer").children[0].textContent, "All 3 facts drawn");
  view.destroy();
});

test("a page that names itself as the next one ends the walk instead of repeating it", async () => {
  const asked = [];
  const { view } = mountGraph({ graphPage: async (cursor) => { asked.push(cursor); return factsPage(0, 3, "3"); } });
  for (let i = 0; i < 6; i += 1) await settle();
  assert.deepEqual(asked, [null, "3"]);
  view.destroy();
});

test("the find box also asks the store, and draws what it found that is not drawn", async () => {
  const fetched = [];
  const { held, view } = mountGraph({
    graphPage: async (cursor) => (cursor === null ? factsPage(0, 3, "3") : factsPage(3, 1, null)),
    searchFacts: async (query) => ({ ids: query === "vibroseis" ? ["fact-0", "fact-77"] : [], searched: 90 }),
    graphNodes: async (ids) => { fetched.push(ids); return page([node("fact-77", "knowledge", { label: "A vibroseis sweep of 8 to 80 Hz" })], []); },
  });
  await settle();
  const search = every(held.graph).find((n) => n.className === "info-graph-search");
  search.value = "vibroseis";
  search.dispatch("input");
  await new Promise((resolve) => setTimeout(resolve, 300));
  const drawThem = every(held.graph).find((n) => /not drawn — draw it/.test(n.textContent ?? ""));
  assert.ok(drawThem, `offered: ${words(held.graph)}`);
  assert.match(drawThem.textContent, /^1 match in the store is not drawn — draw it$/);
  drawThem.dispatch("click");
  for (let i = 0; i < 4; i += 1) await settle();
  assert.deepEqual(fetched, [["fact-77"]]);
  // What the store found that is drawn counts too: fact-0 is drawn under a line without the word.
  assert.match(words(held.graph), /2 matches — Enter goes to the first/);
  /*
   * Found on 2026-09-30: drawing them opened the first, which lit only its neighbourhood, and the box said
   * "75 matches" over a graph that showed one. Both stay lit, with no card over them.
   */
  const card = every(held.graph).find((n) => n.className === "info-graph-card");
  assert.equal(card.hidden, true, "no card: the matches are what is shown");
  view.destroy();
});

test("a find of one that was not drawn is drawn and opened", async () => {
  const { held, view } = mountGraph({
    graphPage: async (cursor) => (cursor === null ? factsPage(0, 3, "3") : factsPage(3, 1, null)),
    searchFacts: async (query) => ({ ids: query === "vibroseis" ? ["fact-77"] : [], searched: 90 }),
    graphNodes: async () => page([node("fact-77", "knowledge", { label: "A vibroseis sweep of 8 to 80 Hz" })], []),
  });
  await settle();
  const search = every(held.graph).find((n) => n.className === "info-graph-search");
  search.value = "vibroseis";
  search.dispatch("input");
  await new Promise((resolve) => setTimeout(resolve, 300));
  every(held.graph).find((n) => /not drawn — draw it/.test(n.textContent ?? "")).dispatch("click");
  for (let i = 0; i < 4; i += 1) await settle();
  const card = every(held.graph).find((n) => n.className === "info-graph-card");
  assert.ok(card && !card.hidden, "the one match is opened");
  assert.match(words(card), /A vibroseis sweep of 8 to 80 Hz/);
  view.destroy();
});

/*
 * Found on 2026-09-29: "K-7" found 58 facts not drawn, and drawing them drew 50 — a page holds at most a
 * hundred nodes, and each fact came with its file — so the box offered "8 matches … draw them" again.
 */
test("drawing what the find box found asks again for what one page could not carry", async () => {
  const fetched = [];
  const ids = Array.from({ length: 6 }, (_, i) => `fact-${100 + i}`);
  const { held, view } = mountGraph({
    graphPage: async () => factsPage(0, 3, null),
    searchFacts: async () => ({ ids, searched: 90 }),
    // Four facts a page, as the daemon's hundred-node bound cuts them.
    graphNodes: async (asked) => { fetched.push(asked); return page(asked.slice(0, 4).map((id) => node(id, "knowledge", { label: `Fact ${id}` })), []); },
  });
  await settle();
  const search = every(held.graph).find((n) => n.className === "info-graph-search");
  search.value = "fact";
  search.dispatch("input");
  await new Promise((resolve) => setTimeout(resolve, 300));
  every(held.graph).find((n) => /not drawn — draw them/.test(n.textContent ?? "")).dispatch("click");
  for (let i = 0; i < 6; i += 1) await settle();
  assert.deepEqual(fetched, [ids, ids.slice(4)], "the second ask is for the two the first page left out");
  assert.doesNotMatch(words(held.graph), /not drawn/, "nothing is left to offer");
  view.destroy();
});

test("without the route by id, the find box pages on until what it found is drawn", async () => {
  const pages = [];
  const { held, view } = mountGraph({
    totalFacts: () => 2000,
    graphPage: async (cursor) => {
      pages.push(cursor);
      if (cursor === null) return factsPage(0, 1000, "1000");
      const at = Number(cursor);
      return factsPage(at, 2, String(at + 2));
    },
    searchFacts: async () => ({ ids: ["fact-1003"], searched: 2000 }),
    graphNodes: async () => { throw new Error("no route for GET /v1/knowledge/graph"); },
  });
  await settle();
  assert.deepEqual(pages, [null], "a thousand facts is where the background walk stops");
  const search = every(held.graph).find((n) => n.className === "info-graph-search");
  search.value = "number 1003";
  search.dispatch("input");
  await new Promise((resolve) => setTimeout(resolve, 300));
  const status = every(held.graph).find((n) => n.className === "info-graph-status muted");
  assert.equal(words(status).replace(/\s+/g, " ").trim(), "Nothing drawn matches “number 1003”. 1 match in the store is not drawn — draw it");
  every(status).find((n) => n.tagName === "button").dispatch("click");
  for (let i = 0; i < 10; i += 1) await settle();
  assert.deepEqual(pages, [null, "1000", "1002"], "paged on until it was drawn, and no further");
  assert.equal(every(held.graph).find((n) => n.className === "info-card-text").textContent, "Fact number 1003");
  view.destroy();
});

test("a fact's card offers Retire beside Correct's way in, and forgets the fact once the store has", async () => {
  let armed = null;
  const pressed = [];
  const { held, view } = mountGraph({
    graphPage: async () => page([node("f1", "knowledge", { label: "Recharge peaks in March" }), node("f2", "knowledge", { label: "The solver needs revision" })], []),
    retireFact: (id) => { pressed.push(id); if (armed !== id) { armed = id; return null; } armed = null; return Promise.resolve(true); },
    armedFact: () => armed,
  });
  await settle();
  const search = every(held.graph).find((n) => n.className === "info-graph-search");
  search.value = "Recharge";
  search.dispatch("input");
  search.dispatch("keydown", { key: "Enter" });
  const card = every(held.graph).find((n) => n.className === "info-graph-card");
  assert.equal(card.hidden, false);
  const actions = every(card).find((n) => n.className === "info-card-actions");
  assert.deepEqual(actions.children.map((n) => n.textContent), ["Show in Facts", "Retire"]);
  const retire = actions.children[1];
  retire.dispatch("click");
  assert.equal(retire.textContent, "Confirm retire? (click again)");
  retire.dispatch("click");
  await settle();
  assert.deepEqual(pressed, ["f1", "f1"]);
  assert.equal(card.hidden, true);
  assert.match(words(held.graph), /1 fact\b/, "the drawing forgot it");
  view.destroy();
});

test("the card sits beside the stage rather than inside it, so a phone can put it under the graph", () => {
  const { held, view } = mountGraph({ graphPage: async () => store() });
  const frame = every(held.graph).find((n) => n.className === "info-graph-frame");
  assert.deepEqual(frame.children.map((n) => n.className), ["info-graph-stage", "info-graph-card"]);
  const css = readFileSync(new URL("../styles/info.css", import.meta.url), "utf8");
  assert.match(css, /@media \(max-width: 600px\) \{\s*\.info-graph-card \{\s*position: static;/);
  view.destroy();
});

test("a fact's card says a grid in one line, with the numbers folded under it", async () => {
  const statement = "DSAA\n60 40\n-60.2 -59.9\n44.1 44.3\n-129.589 -70.008\n-80.000 -78.576";
  const { held, view } = mountGraph({
    graphPage: async () => page([node("g1", "knowledge", { label: "DSAA 60 40 -60.2 -59.9 44.1 44.3 -129.589 -70.008 -80.000…", path: "9460d7a3e36a7ce4/bathymetry.grd" })], []),
    factDetail: (id) => (id === "g1" ? { statement, source: "bathymetry.grd", sourcePath: "/Users/me/bathymetry.grd", runId: null } : null),
  });
  await settle();
  const search = every(held.graph).find((n) => n.className === "info-graph-search");
  search.value = "DSAA";
  search.dispatch("input");
  search.dispatch("keydown", { key: "Enter" });
  const card = every(held.graph).find((n) => n.className === "info-graph-card");
  assert.equal(every(card).find((n) => n.className === "info-card-text").textContent, "A 60×40 grid of numbers");
  assert.equal(every(card).find((n) => n.tagName === "pre").textContent, statement);
  assert.equal(every(card).find((n) => n.className === "info-card-meta muted").textContent, "read from bathymetry.grd");
  view.destroy();
});

test("By link reads on past its first page, and counts what it has read", async () => {
  const root = new FakeElement("div");
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => { try { return find(selector); } catch { return null; } };
  // Pages whose counts are the daemon's: of that page alone.
  const linksPage = (nodes, edges, next) => ({
    ...page(nodes, edges, next),
    counts: {
      nodes: nodes.length, edges: edges.length, files: nodes.filter((n) => n.kind === "artifact").length,
      parts: nodes.filter((n) => n.kind === "knowledge").length, unread: 0, issues: edges.filter((e) => e.target_status !== "in_scope").length,
    },
  });
  const pages = {
    start: linksPage([node("f1", "knowledge", { label: "Read from a file" }), node("file:a.csv", "artifact")], [edge("f1", "file:a.csv", "derived_from")], "1"),
    1: linksPage([node("f2", "knowledge", { label: "Also read from it" }), node("file:a.csv", "artifact")], [edge("f2", "file:a.csv", "derived_from")], "2"),
    2: linksPage([node("f3", "knowledge", { label: "Remembered from a chat" }), node(TURN_A, "gap")], [edge("f3", TURN_A, "evidenced_by", "unavailable")], null),
  };
  const cursors = [];
  const handle = mountKnowledgeExplorer(root, {
    items: () => [], artifactHref: () => null, onDrop() {}, onOpenConversation() {}, announce() {},
    graphOf: async ({ cursor }) => { cursors.push(cursor ?? null); return pages[cursor ?? "start"]; },
  });
  const settleAll = async () => { for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 0)); };
  const next = () => every(root).find((n) => n.tagName === "button" && n.textContent === "Read the next page of links");
  every(root).find((n) => n.textContent === "By link").dispatch("click");
  await settleAll();
  assert.match(words(root), /1 claims, read from 1 files, with 1 links \(first page\)\./);
  next().dispatch("click");
  await settleAll();
  // A file on two pages is one file.
  assert.match(words(root), /2 claims, read from 1 files, with 2 links \(the first 2 pages\)\./);
  next().dispatch("click");
  await settleAll();
  assert.deepEqual(cursors, [null, "1", "2"]);
  assert.match(words(root), /3 claims, read from 1 files, with 3 links\./);
  assert.match(words(root), /Remembered from a chat/);
  assert.equal(next(), undefined, "nothing more to read");
  handle.destroy();
});

test("a fact the store finds is a match where it is drawn, though its line is too short to show the word", async () => {
  const tops = "Well Horizon Depth (m) TWT (ms) Picked by L-30 Base Tertiary 780 620 GB L-30 Top Abenaki 1650 1180 GB L-30 Top M…";
  const { held, view } = mountGraph({
    graphPage: async () => page([node("tops", "knowledge", { label: tops }), node("f2", "knowledge", { label: "Recharge peaks in March" })], []),
    searchFacts: async (query) => ({ ids: query === "Mississauga" ? ["tops"] : [], searched: 2 }),
  });
  await settle();
  const search = every(held.graph).find((n) => n.className === "info-graph-search");
  const status = () => words(every(held.graph).find((n) => n.className === "info-graph-status muted")).replace(/\s+/g, " ").trim();
  search.value = "Mississauga";
  search.dispatch("input");
  assert.equal(status(), "Nothing drawn matches “Mississauga”.", "what is drawn is searched at once");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(status(), "1 match — Enter goes to it", "and the store's answer counts the drawn fact, with nothing to draw");
  search.dispatch("keydown", { key: "Enter" });
  assert.equal(every(held.graph).find((n) => n.className === "info-card-text").textContent, tops);
  view.destroy();
});

test("a chat this window holds is named by its title, and one it does not keeps its run's id", () => {
  const graph = mergePage(emptyGraph(), store());
  const chat = graph.byId.get("chat:run-abc123");
  mountInfoView(new FakeElement("div"), panes(), options({
    chatTitle: (runId) => (runId === "run-abc123" ? "Tie the L-30 log to the section and name the faults near the well" : null),
  }));
  assert.equal(displayLabel(chat), "Tie the L-30 log to the section and nam…", "cut to fit beside its node");
  mountInfoView(new FakeElement("div"), panes(), options({ chatTitle: () => null }));
  assert.equal(displayLabel(chat), "Chat abc123");
  mountInfoView(new FakeElement("div"), panes(), options());
  assert.equal(displayLabel(chat), "Chat abc123", "a view mounted without titles does not keep an earlier one's");

  // A chat another window held, named by the question the daemon says was asked in it.
  const asked = mergePage(emptyGraph(), page([node("mixle-agent://run/run-def456#assistant_text:9", "gap", { label: "What porosity was measured in well L-30 at 2100 m?" })], []));
  assert.equal(displayLabel(asked.byId.get("chat:run-def456")), "What porosity was measured in well L-30…");
});

test("a file dropped into a chat is said to be from one, and its facts are listed without its name", async () => {
  const dropped = "/Users/me/.mixle-agent/daemon/dropped/aaaaaaaaaaaaaaaaaaaaaaaa/well-tops.xlsx";
  const { held, view } = mountGraph({
    graphPage: async () => page([
      node(`file:${dropped}`, "artifact", { label: "well-tops.xlsx", path: dropped }),
      node("t2", "knowledge", { label: "well-tops.xlsx, sheet Tops, row 2: Well L-30, Horizon H1", path: dropped }),
      node("t3", "knowledge", { label: "well-tops.xlsx, sheet Tops, row 3: Well B-41, Horizon H2", path: dropped }),
    ], [edge("t2", `file:${dropped}`, "derived_from"), edge("t3", `file:${dropped}`, "derived_from")]),
  });
  await settle();
  const search = every(held.graph).find((n) => n.className === "info-graph-search");
  search.value = "well-tops.xlsx";
  search.dispatch("input");
  search.dispatch("keydown", { key: "Enter" });
  const card = every(held.graph).find((n) => n.className === "info-graph-card");
  const meta = every(card).find((n) => n.className === "info-card-meta muted");
  assert.equal(meta.textContent, "added in a chat");
  assert.equal(meta.title, dropped, "the whole path is still there to be read");
  const links = every(card).filter((n) => n.className === "info-card-link").map(words);
  assert.equal(links.length, 2);
  for (const link of links) assert.doesNotMatch(link, /well-tops\.xlsx/);
  assert.ok(links.some((link) => /sheet Tops, row 2: Well L-30/.test(link)));
  view.destroy();
});

test("a person the workspace knows is drawn and counted, and their card says which facts name them", async () => {
  // Found on 2026-09-30: facts naming Dana in three files were three unconnected islands.
  const shown = [];
  const mentions = (fact) => ({ ...edge(fact, "person:dana", "references"), predicate: "mentions" });
  const { held, view } = mountGraph({
    showInFacts: (query) => shown.push(query),
    graphPage: async () => page([
      node("k60", "knowledge", { label: "Dana checked the weir at K-60." }),
      node("k63", "knowledge", { label: "Dana measured 0.9 litres per second at K-63." }),
      { ...node("person:dana", "person", { label: "Dana", detail: "A person this workspace knows." }), modality: "person", reading: "unknown" },
    ], [mentions("k60"), mentions("k63")]),
  });
  await settle();
  assert.equal(kindOf("person"), "person");
  const chip = every(held.graph).find((n) => n.className === "info-kind info-kind-person");
  assert.equal(chip.textContent, "1 person");
  assert.equal(chip.hidden, false);
  const search = every(held.graph).find((n) => n.className === "info-graph-search");
  search.value = "Dana";
  search.dispatch("input");
  search.dispatch("keydown", { key: "Enter" });
  const card = every(held.graph).find((n) => n.className === "info-graph-card");
  assert.match(words(card), /Person/);
  const links = every(card).filter((n) => n.className === "info-card-link").map(words);
  assert.equal(links.length, 2);
  assert.ok(links.every((link) => /^\s*named in · Dana/.test(link)), JSON.stringify(links));
  every(card).find((n) => n.tagName === "button" && n.textContent === "Show in Facts").dispatch("click");
  assert.deepEqual(shown, ["Dana"]);
  view.destroy();
});

test("people changing is a reason to draw the graph again, at once when it was out of sight", async () => {
  // Found on 2026-09-30: Lee, added in Team, was missing from the graph until the page was reloaded.
  let people = "dana";
  let pages = 0;
  const { held, view } = mountGraph({
    peopleKey: () => people,
    graphPage: async () => { pages += 1; return page([node("k61", "knowledge", { label: "Lee cleared the K-61 intake." })], []); },
  });
  await settle();
  const redraw = () => every(held.graph).find((n) => n.tagName === "button" && /redraw$/.test(n.textContent ?? ""));
  assert.equal(pages, 1);
  view.refresh();
  assert.equal(redraw().hidden, true, "nothing has changed");
  people = "dana|lee";
  view.refresh();
  assert.equal(redraw().hidden, false, "on screen, it is offered");
  view.visible(false);
  view.visible(true);
  await settle();
  assert.equal(pages, 2, "coming back to it, it is drawn again");
  view.refresh();
  assert.equal(redraw().hidden, true);
  view.destroy();
});

test("a file or a fact found in the graph can start a question about it in chat", async () => {
  const asked = [];
  const { held, view } = mountGraph({
    askAbout: (opening) => asked.push(opening),
    graphPage: async () => page([
      node("file:/Users/me/data/porosity.csv", "artifact", { label: "porosity.csv", path: "/Users/me/data/porosity.csv" }),
      node("p1", "knowledge", { label: "porosity.csv, line 2: well L-30, depth 2100, porosity 0.18", path: "/Users/me/data/porosity.csv" }),
    ], [edge("p1", "file:/Users/me/data/porosity.csv", "derived_from")]),
    factDetail: (id) => (id === "p1" ? { statement: "porosity.csv, line 2: well L-30, depth 2100, porosity 0.18", source: "porosity.csv", sourcePath: "/Users/me/data/porosity.csv", runId: null } : null),
  });
  await settle();
  const search = every(held.graph).find((n) => n.className === "info-graph-search");
  const pick = (text) => { search.value = text; search.dispatch("input"); search.dispatch("keydown", { key: "Enter" }); };
  const askButton = () => every(held.graph).find((n) => n.tagName === "button" && n.textContent === "Ask about this");
  pick("porosity.csv");
  askButton().dispatch("click");
  pick("depth 2100");
  askButton().dispatch("click");
  assert.equal(asked[0], "About porosity.csv: ");
  assert.match(asked[1], /^About “.*L-30.*” from porosity\.csv: $/);
  view.destroy();
});

test("a fact is quoted in a question by its first sentence or whole words, never a word cut in two", () => {
  // Found on 2026-09-29: "…the stacking velocity model b” from standup-0925.wav".
  const standup = "Morning stand-up, September 25th. Dana will finish the stacking velocity model by Friday. Lee will review the L30 well tie tomorrow.";
  assert.equal(quotedFact(standup), "Morning stand-up, September 25th.");
  const long = "Porosity from the density log averages eighteen percent across the reservoir interval between the two markers";
  const quoted = quotedFact(long);
  assert.ok(quoted.endsWith("…") && quoted.length <= 81);
  assert.ok(long.startsWith(quoted.slice(0, -1)) && long[quoted.length - 1] === " ", "cut where a word ends");
  assert.equal(quotedFact("  Short   fact. "), "Short fact.");
});

test("an empty store is said in one sentence, without a search, counts or zoom around it", async () => {
  const { held, view } = mountGraph({ graphPage: async () => page([], []) });
  await settle();
  const toolbar = every(held.graph).find((n) => n.className === "info-graph-toolbar");
  assert.equal(toolbar.hidden, true);
  assert.match(words(held.graph), /Nothing has been read into this workspace yet/);
  assert.equal(every(held.graph).find((n) => n.className === "info-graph-footer").children[0].textContent, "", "not \"All 0 facts drawn\"");
  view.destroy();
});

test("an empty store offers the way to the Library it tells you to add files in", async () => {
  // Found on 2026-09-30: the line said "Add files in the Library" with nothing beside it to press.
  let opened = 0;
  const { held, view } = mountGraph({ graphPage: async () => page([], []), openLibrary: () => { opened += 1; } });
  await settle();
  const open = every(held.graph).find((n) => n.tagName === "button" && n.textContent === "Open the Library");
  assert.ok(open, "the button is there");
  open.dispatch("click");
  assert.equal(opened, 1);
  view.destroy();
});

test("a fact's card offers what other files say like it, by meaning, and not its own file's other facts", async () => {
  const asked = [];
  const { held, view } = mountGraph({
    similarTo: async (text) => { asked.push(text); return [
      { id: "k1", score: 0.99 }, { id: "k2", score: 0.91 }, { id: "n1", score: 0.82 }, { id: "n2", score: 0.41 },
    ]; },
    graphPage: async () => page([
      node("file:/data/logs/l30.csv", "artifact", { label: "l30.csv", path: "/data/logs/l30.csv" }),
      node("file:/data/notes/field.md", "artifact", { label: "field.md", path: "/data/notes/field.md" }),
      node("k1", "knowledge", { label: "l30.csv, line 2: well L-30, depth 2100, porosity 0.18", path: "/data/logs/l30.csv" }),
      node("k2", "knowledge", { label: "l30.csv, line 3: well L-30, depth 2250, porosity 0.12", path: "/data/logs/l30.csv" }),
      node("n1", "knowledge", { label: "The core plug at 2100 m in L-30 read 18% porosity.", path: "/data/notes/field.md" }),
      node("n2", "knowledge", { label: "The crew changed shifts at noon.", path: "/data/notes/field.md" }),
    ], [
      edge("k1", "file:/data/logs/l30.csv", "derived_from"), edge("k2", "file:/data/logs/l30.csv", "derived_from"),
      edge("n1", "file:/data/notes/field.md", "derived_from"), edge("n2", "file:/data/notes/field.md", "derived_from"),
    ]),
    factDetail: (id) => (id === "k1" ? { statement: "l30.csv, line 2: well L-30, depth 2100, porosity 0.18", source: "l30.csv", sourcePath: "/data/logs/l30.csv", runId: null } : null),
  });
  await settle();
  const search = every(held.graph).find((n) => n.className === "info-graph-search");
  search.value = "depth 2100, porosity 0.18"; search.dispatch("input"); search.dispatch("keydown", { key: "Enter" });
  await settle();
  const card = every(held.graph).find((n) => n.className === "info-graph-card");
  const related = every(card).find((n) => n.className === "info-card-related");
  assert.equal(asked.length, 1, "asked once the card opened");
  assert.match(words(related), /Like this, in other files/);
  assert.match(words(related), /core plug at 2100 m/, "another file's fact about the same thing");
  assert.doesNotMatch(words(related), /line 3/, "not a sibling from its own file");
  assert.doesNotMatch(words(related), /changed shifts/, "nor a weak match");
  view.destroy();
});

/*
 * Found on 2026-09-28: a sandbox of 2,314 facts, each note a file with one fact, drew as a disc of dots
 * with nothing to read in it. Files now gather by folder, and a folder is named over its files.
 */
test("files gather by the folder they came from, and what was added in chats is one group", () => {
  assert.equal(folderOf({ kind: "file", path: "/data/wells/l30.las" }), "/data/wells");
  assert.equal(folderOf({ kind: "file", path: "/Users/a/.mixle-agent/daemon/dropped/aaaaaaaa/well-tops.xlsx" }), IN_CHATS);
  assert.equal(folderOf({ kind: "fact", path: "/data/wells/l30.las" }), null, "a fact follows its file, not a folder of its own");
  assert.equal(folderOf({ kind: "file", path: "7f6e97b0/porosity.csv" }), null, "a place in an upload group is not a folder on a disk");

  const files = (folder, count) => Array.from({ length: count }, (_, i) => node(`file:${folder}/${i}`, "artifact", { path: `${folder}/n${i}.md` }));
  const facts = (folder, count) => Array.from({ length: count }, (_, i) => node(`k:${folder}/${i}`, "knowledge", { path: `${folder}/n${i}.md` }));
  const links = (folder, count) => Array.from({ length: count }, (_, i) => edge(`k:${folder}/${i}`, `file:${folder}/${i}`, "derived_from"));
  let graph = mergePage(emptyGraph(), page(
    [...files("/data/wells", 12), ...facts("/data/wells", 12), ...files("/data/maps", 12), ...facts("/data/maps", 12)],
    [...links("/data/wells", 12), ...links("/data/maps", 12)],
  ));
  const centre = (prefix) => {
    const kept = graph.nodes.filter((n) => n.kind === "file" && n.id.startsWith(`file:${prefix}`));
    return [kept.reduce((a, n) => a + n.x, 0) / kept.length, kept.reduce((a, n) => a + n.y, 0) / kept.length];
  };
  const fact = graph.byId.get("k:/data/wells/3");
  const itsFile = graph.byId.get("file:/data/wells/3");
  assert.ok(Math.hypot(fact.x - itsFile.x, fact.y - itsFile.y) < 60, "a fact starts beside the file it was read from");

  const layout = new InfoLayout(graph);
  for (let i = 0; i < 300; i += 1) layout.step();
  const spread = (prefix) => {
    const [cx, cy] = centre(prefix);
    const kept = graph.nodes.filter((n) => n.kind === "file" && n.id.startsWith(`file:${prefix}`));
    return Math.max(...kept.map((n) => Math.hypot(n.x - cx, n.y - cy)));
  };
  const [wx, wy] = centre("/data/wells");
  const [mx, my] = centre("/data/maps");
  assert.ok(Math.hypot(wx - mx, wy - my) > Math.max(spread("/data/wells"), spread("/data/maps")),
    "two folders settle apart, each tighter than the distance between them");
});

/*
 * Grouped by folder, two thousand notes in one folder were still a disc of two thousand dots: named, and
 * no easier to find anything in. A large folder is one node until it is opened, and a search opens the
 * folders holding what it found.
 */
test("a large folder is one node until opened, and a search opens the folder holding what it found", () => {
  const count = FOLD_AT + 5;
  const files = Array.from({ length: count }, (_, i) => node(`file:/data/notes/n${i}.md`, "artifact", { path: `/data/notes/n${i}.md` }));
  const facts = Array.from({ length: count }, (_, i) => node(`k${i}`, "knowledge", { label: i === 7 ? "Well K-7 porosity 0.18" : `note ${i}`, path: `/data/notes/n${i}.md` }));
  const links = Array.from({ length: count }, (_, i) => edge(`k${i}`, `file:/data/notes/n${i}.md`, "derived_from"));
  const small = [node("file:/data/maps/a.png", "artifact", { path: "/data/maps/a.png" }), node("m1", "knowledge", { label: "a map", path: "/data/maps/a.png" })];
  const graph = mergePage(emptyGraph(), page([...files, ...facts, ...small], [...links, edge("m1", "file:/data/maps/a.png", "derived_from")]));
  const hubs = new Map();
  const name = (folder, n) => `${folder.split("/").pop()} · ${n} files`;

  const folded = foldFolders(graph, { opened: new Set(), hubs, name });
  const hub = folded.nodes.find((n) => n.kind === "folder");
  assert.equal(hub?.label, `notes · ${count} files`);
  assert.equal(hub?.open, false);
  assert.equal(folded.nodes.filter((n) => n.path?.startsWith("/data/notes/")).length, 0, "its files and their facts are folded away");
  assert.ok(folded.byId.has("file:/data/maps/a.png") && folded.byId.has("m1"), "a small folder is drawn as before");

  const open = foldFolders(graph, { opened: new Set(["/data/notes"]), hubs, name });
  assert.equal(open.nodes.find((n) => n.kind === "folder"), hub, "the same node, so it keeps its place");
  assert.equal(hub.open, true);
  assert.equal(open.edges.filter((e) => e.kind === "contains").length, count, "its files hang from it");
  assert.ok(open.byId.has("k7"));

  const searched = foldFolders(graph, { opened: new Set(), hubs, name, sought: (n) => /K-7/.test(n.label) });
  assert.ok(searched.byId.has("k7"), "what a search found is never folded away");
});

/*
 * Found on 2026-09-30: 667 files in thirty folders of 4 to 51 drew as one cloud, only the two past forty
 * folded. In a crowded drawing a folder folds at a few files; in a small store it is drawn whole.
 */
test("in a crowded drawing small folders fold too, and in a small store they are drawn whole", () => {
  const store = (folders, each) => {
    const nodes = [], edges = [];
    for (let f = 0; f < folders; f += 1) for (let i = 0; i < each; i += 1) {
      const path = `/data/f${f}/n${i}.md`;
      nodes.push(node(`file:${path}`, "artifact", { path }), node(`k${f}-${i}`, "knowledge", { label: `note ${f}-${i}`, path }));
      edges.push(edge(`k${f}-${i}`, `file:${path}`, "derived_from"));
    }
    return mergePage(emptyGraph(), page(nodes, edges));
  };
  const name = (folder, n) => `${folder.split("/").pop()} · ${n} files`;
  const each = CROWDED_FOLD_AT + 2;
  const crowded = foldFolders(store(Math.ceil((CROWDED_FILES + 1) / each), each), { opened: new Set(), hubs: new Map(), name });
  assert.ok(crowded.nodes.every((n) => n.kind === "folder"), "every folder a plate, and nothing loose beside them");
  const small = foldFolders(store(3, each), { opened: new Set(), hubs: new Map(), name });
  assert.equal(small.nodes.filter((n) => n.kind === "folder").length, 0, "a small store is drawn as it is");
});

/*
 * The same, as the view draws it. Settled and fitted the way the pane draws a store, every name written
 * is checked against every other name and every file's square, and what the find box found is named.
 */
test("every name the graph draws is clear of every other name and every file's square", async () => {
  // Five folders of four files, each with two facts: drawn whole, a folder's files sit closer than their names are wide.
  const nodes = [];
  const edges = [];
  for (const folder of ["drop-0929", "stress-0929", "stress-v2", "notes", "logs"]) {
    for (let i = 0; i < 4; i += 1) {
      const path = `/data/corpus/${folder}/${folder.slice(0, 2)}${30 + i}-notes.md`;
      nodes.push(node(`file:${path}`, "artifact", { label: path.split("/").pop(), path }));
      for (let k = 0; k < 2; k += 1) {
        nodes.push(node(`k:${path}#${k}`, "knowledge", { label: `Reading ${k} of ${path.split("/").pop()}`, path }));
        edges.push(edge(`k:${path}#${k}`, `file:${path}`, "derived_from"));
      }
    }
  }
  // A context that keeps the last frame: the files' squares, and each name with the box it was written in.
  const frame = { squares: [], names: [] };
  const recording = () => {
    const target = {
      measureText: (text) => ({ width: String(text).length * 6 }),
      clearRect: () => { frame.squares = []; frame.names = []; },
      // Only a square drawn in full: a search fades what it did not find, and a faded node is no obstacle.
      rect: (x, y, w, h) => { if (target.globalAlpha > 0.5) frame.squares.push([x, y, x + w, y + h]); },
      fillText: (text, x, y) => {
        const w = String(text).length * 6;
        const x0 = target.textAlign === "right" ? x - w : target.textAlign === "center" ? x - w / 2 : x;
        frame.names.push({ text, box: [x0, y - 6, x0 + w, y + 6], folder: /600/.test(target.font) });
      },
    };
    return new Proxy(target, { get: (t, key) => (key in t ? t[key] : () => {}), set: (t, key, value) => { t[key] = value; return true; } });
  };
  const frames = [];
  globalThis.requestAnimationFrame = (run) => frames.push(run);
  globalThis.cancelAnimationFrame = () => {};
  try {
    const { held, view } = mountGraph({ graphPage: async () => page(nodes, edges) }, recording);
    const canvas = every(held.graph).find((n) => n.className === "info-graph-canvas");
    Object.assign(canvas, { clientWidth: 1342, clientHeight: 592 });
    for (let i = 0; i < 4; i += 1) await settle();
    for (let i = 0; i < 2000 && frames.length > 0; i += 1) frames.shift()();
    const clear = () => {
      const names = frame.names.filter((name) => !name.folder);
      for (const name of names) {
        for (const square of frame.squares) assert.ok(!cross(name.box, square), `"${name.text}" is written across a file's square`);
        for (const other of names) if (other !== name) assert.ok(!cross(name.box, other.box), `"${name.text}" and "${other.text}" overlap`);
      }
      return names.map((name) => name.text);
    };
    const named = clear();
    assert.ok(named.length >= 16, `most of the twenty files are named, not ${named.length}`);
    assert.equal(frame.names.filter((name) => name.folder).length, 5, "and each folder over its files");

    // What the find box found is named, whatever else has to wait.
    const search = every(held.graph).find((n) => n.className === "info-graph-search");
    search.value = "stress-0929";
    search.dispatch("input");
    const found = clear();
    for (let i = 0; i < 4; i += 1) assert.ok(found.includes(`st${30 + i}-notes.md`), `st${30 + i}-notes.md is named while it is found`);
    view.destroy();
  } finally {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  }
});
