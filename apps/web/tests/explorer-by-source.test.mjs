import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();

const { mountKnowledgeExplorer } = await import("../dist/src/panel-explorer.js");
const { agentsToItems, claimsToItems, modelsToItems, peopleToItems } = await import("../dist/src/knowledge-explorer.js");

/*
 * Found on 2026-09-29: Info › Files "By source", which is what was given to the app by where it came
 * from, listed the built-in agents (lead, modeling, data, reader…) under "Not from a file".
 */

const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const text = (node) => every(node).map((n) => n.textContent ?? "").join(" ");

test("By source lists what was given to the app, not the built-in agents", () => {
  const root = new FakeElement("div");
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => { try { return find(selector); } catch { return null; } };
  const items = [
    ...claimsToItems([{ claim_id: "c1", statement: "K-12 was dry on 28 September.", state: "asserted", confidence: 0.9, evidence_ids: [], source_path: "/data/notes/k12.md" }]),
    ...agentsToItems([{ agent_id: "lead", display_name: "lead-agent", description: "Routes work." }]),
    ...modelsToItems([{ name: "base3.8:27b-mlx", capabilities: ["completion"] }], []),
    ...peopleToItems([{ id: "dana", name: "Dana Ruiz" }]),
  ];
  const handle = mountKnowledgeExplorer(root, { items: () => items, artifactHref: () => null, onDrop() {}, onOpenConversation() {}, announce() {} });
  const said = text(root);
  assert.match(said, /k12\.md|notes/, "the file is listed by where it came from");
  assert.doesNotMatch(said, /lead-agent/, "an agent is the Team's, not something given to the app");
  assert.doesNotMatch(said, /base3\.8/, "nor is a model the runtime lists");
  assert.doesNotMatch(said, /Dana Ruiz/, "nor a person somebody added, who has By person (2026-09-30)");
  handle.destroy();
});
