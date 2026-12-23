import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();

const { mountKnowledgeExplorer } = await import("../dist/src/panel-explorer.js");
const { claimsToItems, peopleToItems, resolveLinks, withMentions } = await import("../dist/src/knowledge-explorer.js");

const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const text = (node) => every(node).map((n) => n.textContent ?? "").join(" ");

/*
 * Found on 2026-09-30: a person's page read "media type: not recorded", "size: not recorded" and "This
 * is a file of unrecorded type, and nothing here recognises it", fields and a viewer for things read.
 */
test("a person's page gives their kind and other names, not the fields and viewer of a file", () => {
  const root = new FakeElement("div");
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => { try { return find(selector); } catch { return null; } };
  const items = resolveLinks(withMentions([
    ...claimsToItems([{ claim_id: "c1", statement: "Dana checked the weir at K-60.", evidence_ids: [] }]),
    ...peopleToItems([{ id: "dana", name: "Dana", aliases: ["D. Ruiz"] }]),
  ]));
  const handle = mountKnowledgeExplorer(root, { items: () => items, artifactHref: () => null, onDrop() {}, onOpenConversation() {}, announce() {} });
  const open = (id) => {
    const line = every(root).find((n) => n.dataset?.id === id);
    every(line).find((n) => n.className === "kx-open").dispatch("click");
  };
  const view = (label) => every(root).find((n) => n.tagName === "button" && n.textContent === label).dispatch("click");
  // People are listed By person, not By source.
  view("By person");
  open("person:dana");
  const facts = every(root).find((n) => n.className === "kx-facts");
  assert.match(text(facts), /kind\s+person/);
  assert.match(text(facts), /also known as\s+D\. Ruiz/);
  assert.doesNotMatch(text(facts), /media type|size|basis/);
  assert.ok(!every(root).some((n) => n.className === "kx-viewer"), "no viewer for a person");
  assert.match(text(root), /mentions ← Dana checked the weir/);
  // A claim keeps its fields.
  view("By source");
  open("c1");
  assert.match(text(every(root).find((n) => n.className === "kx-facts")), /basis/);
  handle.destroy();
});

/*
 * Found on 2026-10-01: every passage read from a file ended its panel with "derived from →
 * agent://runtime:indexer · not in this store", a broken link on every file, when the indexer is who read it.
 */
test("the reader that read a passage is not listed as a connection that went missing", () => {
  const root = new FakeElement("div");
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => { try { return find(selector); } catch { return null; } };
  const items = resolveLinks(withMentions(claimsToItems([
    { claim_id: "c1", statement: "The K-77 gauge read 0.42 m.", evidence_ids: ["agent://runtime:indexer", "file:gone#r23.0"], source_path: "/notes/k77.md" },
  ])));
  const handle = mountKnowledgeExplorer(root, { items: () => items, artifactHref: () => null, onDrop() {}, onOpenConversation() {}, announce() {} });
  every(every(root).find((n) => n.dataset?.id === "c1")).find((n) => n.className === "kx-open").dispatch("click");
  const rows = every(root).filter((n) => n.className === "kx-link-row").map((n) => n.textContent);
  assert.deepEqual(rows, ["derived from → file:gone#r23.0 · not in this store"], "evidence that is missing is still named");
  assert.match(text(root), /Context connections \(1\)/);
  handle.destroy();
});

// Found on 2026-10-01: "and Morgan, R., 2006" in a report's reference list was drawn as naming the Morgan of the stand-ups.
test("a name written as a paper's author does not point at the person; the name in prose does", () => {
  const items = resolveLinks(withMentions([
    ...claimsToItems([
      { claim_id: "ref", statement: "Briggs, S.E., Cartwright, J.A., and Morgan, R., 2006, Petroleum Geology.", evidence_ids: [] },
      { claim_id: "etal", statement: "As Morgan et al. (2006) showed, the fan is thick.", evidence_ids: [] },
      { claim_id: "said", statement: "Recognised by voice: Speaker 1 is Morgan, Speaker 2 is Lee.", evidence_ids: [] },
    ]),
    ...peopleToItems([{ id: "morgan", name: "Morgan" }]),
  ]));
  const naming = items.filter((item) => item.links.some((link) => link.targetId === "person:morgan")).map((item) => item.id);
  assert.deepEqual(naming, ["said"]);
});

test("a name that is part of another name on its line does not point at the person", () => {
  const items = resolveLinks(withMentions([
    ...claimsToItems([
      { claim_id: "bank", statement: "Morgan Stanley raised its forecast.", evidence_ids: [] },
      { claim_id: "monday", statement: "Ask Morgan Monday about the pump.", evidence_ids: [] },
    ]),
    ...peopleToItems([{ id: "morgan", name: "Morgan" }]),
  ]));
  const naming = items.filter((item) => item.links.some((link) => link.targetId === "person:morgan")).map((item) => item.id);
  assert.deepEqual(naming, ["monday"], "a weekday after the name is not another name");
});

// Found on 2026-10-01: most of a real store, and most of its meetings, are Mandarin, and "今天王伟说" never named 王伟.
test("a name inside unspaced words points at the person, unless it straddles two words or is part of a longer name", () => {
  const items = resolveLinks(withMentions([
    ...claimsToItems([
      { claim_id: "said", statement: "今天王伟说我们要完成评测。", evidence_ids: [] },
      { claim_id: "mixed", statement: "下午和Morgan讨论了数据闭环。", evidence_ids: [] },
      { claim_id: "tomorrow", statement: "老李明天来开会。", evidence_ids: [] },
      { claim_id: "longer", statement: "那我是李明坚，然后讲一下进展。", evidence_ids: [] },
      { claim_id: "cited", statement: "[3] 王伟, 李娜. 致密砂岩储层评价[J]. 石油学报, 2020.", evidence_ids: [] },
    ]),
    ...peopleToItems([{ id: "wang", name: "王伟" }, { id: "morgan", name: "Morgan" }, { id: "li", name: "李明" }, { id: "lmj", name: "李明坚" }]),
  ]));
  const naming = (person) => items.filter((item) => item.links.some((link) => link.targetId === person)).map((item) => item.id);
  assert.deepEqual(naming("person:wang"), ["said"], "not as the author of a paper in the standard's reference form");
  assert.deepEqual(naming("person:morgan"), ["mixed"]);
  assert.deepEqual(naming("person:li"), [], "李 then 明天 is Li and tomorrow; 李明坚 is somebody else");
  assert.deepEqual(naming("person:lmj"), ["longer"]);
});

// Found on 2026-10-01: a Chinese panel counted its links as "3 inferred", in English.
test("a panel counts how sure its links are in the reader's language", async () => {
  const { setLocale } = await import("./i18n-fixture.mjs");
  const root = new FakeElement("div");
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => { try { return find(selector); } catch { return null; } };
  const items = resolveLinks(withMentions([
    ...claimsToItems([{ claim_id: "c1", statement: "Dana checked the weir at K-60.", evidence_ids: [] }]),
    ...peopleToItems([{ id: "dana", name: "Dana" }]),
  ]));
  setLocale("zh-Hans");
  try {
    const handle = mountKnowledgeExplorer(root, { items: () => items, artifactHref: () => null, onDrop() {}, onOpenConversation() {} });
    every(every(root).find((n) => n.dataset?.id === "c1")).find((n) => n.className === "kx-open").dispatch("click");
    assert.match(text(root), /1 条推断/);
    assert.doesNotMatch(text(root), /1 inferred/);
    handle.destroy();
  } finally {
    setLocale("en");
  }
});
