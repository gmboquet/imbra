import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();

const { mountKnowledgeExplorer } = await import("../dist/src/panel-explorer.js");
const { claimsToItems } = await import("../dist/src/knowledge-explorer.js");

/*
 * The Library's counts, beside the size of what they count.
 *
 * Live: the Type row read "claim 500" over a store holding 14,758, and nothing on the page said the
 * index was the newest page of it. The number was true and the reading of it was not.
 */

const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const text = (node) => every(node).map((n) => n.textContent ?? "").join(" ");
const claim = (i) => ({
  claim_id: `claim-${i}`, statement: `Recharge peaks in month ${i}.`, state: "supported", confidence: 0.8, evidence_ids: [],
});

function mount(held, withMeaning = true) {
  const root = new FakeElement("div");
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => { try { return find(selector); } catch { return null; } };
  const items = claimsToItems(Array.from({ length: 3 }, (_, i) => claim(i)));
  const handle = mountKnowledgeExplorer(root, {
    items: () => items,
    artifactHref: () => null,
    onDrop() {},
    onOpenConversation() {},
    announce() {},
    claimsHeld: () => held,
    ...(withMeaning ? { searchByMeaning: async () => ({ claims: [], matches: [], model: null, indexed: 0, pending: 0, searched: 0, because: "" }) } : {}),
  });
  return { root, handle };
}

test("the pane says its claims are the newest page of a bigger store", () => {
  const { root, handle } = mount(14758);
  assert.match(text(root), /The claims here are 3 of 14,758 stored, the newest from each source in turn\. Searching by meaning reaches all of them\./);
  // Beside the count, where it is read: under Filters, which is closed, "501 shown" read as the whole store.
  const note = every(root).find((n) => n.className === "kx-held muted");
  assert.ok(note, "said");
  assert.ok(!every(root).some((n) => n.tagName === "details" && every(n).includes(note)), "not folded away under Filters");
  assert.ok(every(root).some((n) => n.className === "kx-selection" && every(n).includes(note)), "said with the count of what is shown");
  handle.destroy();
});

test("a store no bigger than what is loaded, or one that does not say, adds nothing", () => {
  for (const held of [3, null]) {
    const { root, handle } = mount(held);
    assert.doesNotMatch(text(root), /of [\d,]+ stored, the newest from each source/);
    handle.destroy();
  }
});

test("where there is no search of the whole store, the pane does not promise one", () => {
  const { root, handle } = mount(14758, false);
  assert.match(text(root), /of 14,758 stored, the newest from each source in turn\./);
  assert.doesNotMatch(text(root), /Searching by meaning/);
  handle.destroy();
});

test("the Library lists archived conversations, marked, and says 'yet' only when there are none", async () => {
  const { conversationsToItems } = await import("../dist/src/knowledge-explorer.js");
  // Archived ones were left out of the Library entirely, so it said "No conversations yet. Start one in
  // Chat." about a workspace whose conversations were all archived.
  const items = conversationsToItems([{ id: "c1", title: "Porosity from the east bank", archivedAt: "2026-09-08T00:00:00.000Z" }]);
  assert.equal(items.length, 1);
  assert.equal(items[0].modality, "archived conversation");
  const root = new FakeElement("div");
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => { try { return find(selector); } catch { return null; } };
  const handle = mountKnowledgeExplorer(root, { items: () => items, artifactHref: () => null, onDrop() {}, onOpenConversation() {}, announce() {} });
  const tabs = every(root).filter((n) => n.tagName === "button" && n.textContent === "Conversations");
  assert.ok(tabs.length > 0, "no Conversations view to open");
  for (const run of tabs[0].listeners.get("click") ?? []) run({});
  assert.match(text(root), /Porosity from the east bank/);
  assert.doesNotMatch(text(root), /No conversations yet/);
  handle.destroy();
});

test("ticking a result the whole-store search found selects it, so it can be exported", async () => {
  const deep = { claim_id: "claim-deep", statement: "Groundwater recharge peaks in March.", state: "supported", confidence: 0.8, evidence_ids: [] };
  const { root, handle } = (() => {
    const root = new FakeElement("div");
    const find = root.querySelector.bind(root);
    root.querySelector = (selector) => { try { return find(selector); } catch { return null; } };
    const items = claimsToItems([claim(1)]);
    const handle = mountKnowledgeExplorer(root, {
      items: () => items, artifactHref: () => null, onDrop() {}, onOpenConversation() {}, announce() {},
      searchByMeaning: async () => ({ claims: [deep], matches: [{ id: "claim-deep", score: 0.9 }], model: "embed", indexed: 1, pending: 0, searched: 14758, because: "Closest by meaning." }),
    });
    return { root, handle };
  })();
  const search = every(root).find((n) => n.className === "kx-search");
  search.value = "groundwater";
  search.dispatch("input", { target: search });
  await new Promise((r) => setTimeout(r, 400));
  await new Promise((r) => setTimeout(r, 0));
  const tick = every(root).find((n) => n.tagName === "input" && n.getAttribute?.("aria-label") === "Select Groundwater recharge peaks in March.");
  assert.ok(tick, "the meaning result was not listed, so this proves nothing");
  tick.checked = true;
  tick.dispatch("change", { target: tick });
  assert.doesNotMatch(text(root), /0 shown/, "the tick left the bar reading 0 shown");
  assert.ok(every(root).some((n) => n.tagName === "button" && n.textContent === "Export json"), "nothing selected could be exported");
  handle.destroy();
});

test("a folder deep in the disk is named by its last two segments, with the whole path on it", () => {
  const root = new FakeElement("div");
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => { try { return find(selector); } catch { return null; } };
  const items = claimsToItems([
    { claim_id: "a", statement: "At 1391 m in well Z-44.", state: "supported", confidence: 0.9, evidence_ids: [], source_path: "/private/tmp/scratch/session/bg/big/note-150.md" },
    { claim_id: "b", statement: "At 2100 m in well L-30.", state: "supported", confidence: 0.9, evidence_ids: [], source_path: "/private/tmp/scratch/session/bg/big/note-151.md" },
  ]);
  mountKnowledgeExplorer(root, { items: () => items, artifactHref: () => null, onDrop() {}, onOpenConversation() {}, announce() {}, claimsHeld: () => ({ held: 2, total: 2 }) });
  const folder = every(root).find((n) => n.className === "kx-folder" && /big/.test(n.textContent ?? ""));
  assert.ok(folder, "the folder row is drawn");
  assert.match(folder.textContent, /^▾ …\/bg\/big/);
  assert.equal(folder.title, "private/tmp/scratch/session/bg/big");
});

/*
 * "claimed 12" in the Basis row, and nothing said those were sentences kept from earlier replies without
 * being checked: the ones somebody cleaning up the store is looking for.
 */
test("a basis chip says what its basis means, and what a reply said unchecked is marked like a model's assertion", () => {
  const root = new FakeElement("div");
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => { try { return find(selector); } catch { return null; } };
  const items = claimsToItems([
    { claim_id: "a", statement: "The retention is set to 37 days.", state: "supported", confidence: 0.5, evidence_ids: [], basis: "claimed" },
    { claim_id: "b", statement: "Recharge peaks in May.", state: "supported", confidence: 0.8, evidence_ids: [], basis: "decoded" },
  ]);
  const handle = mountKnowledgeExplorer(root, { items: () => items, artifactHref: () => null, onDrop() {}, onOpenConversation() {}, announce() {} });
  const chips = every(root).filter((node) => String(node.tagName).toUpperCase() === "BUTTON" && /^(claimed|decoded) \d/.test(node.textContent ?? ""));
  const claimed = chips.find((chip) => chip.textContent.startsWith("claimed"));
  const decoded = chips.find((chip) => chip.textContent.startsWith("decoded"));
  assert.match(claimed?.title ?? "", /earlier reply and kept without being checked/);
  assert.equal(claimed?.dataset?.warn, "true");
  assert.match(decoded?.title ?? "", /file's own bytes/);
  assert.equal(decoded?.dataset?.warn, undefined);
  handle.destroy();
});

// Found on 2026-10-01: "standup-k91" was answered by meaning with "pump P-9 serviced", a note that shares only a code's shape.
test("one code or file name is found by its words, not asked of the store by meaning", async () => {
  const { askedByMeaning } = await import("../dist/src/panel-explorer.js");
  for (const code of ["standup-k91", "K-12", "k77-note.md", "2026", "ab"]) assert.equal(askedByMeaning(code), false, code);
  for (const words of ["pump", "weir gauge", "jetting crew K-7"]) assert.equal(askedByMeaning(words), true, words);
});
