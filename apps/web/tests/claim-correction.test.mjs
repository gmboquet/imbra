import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();

const { WorkbenchApp } = await import("../dist/src/app.js");

/*
 * Correcting a claim the search found in the store, not in the window the workbench carries.
 *
 * Live: Library, search "groundwater", "12 of 14,758 stored match", press Correct on one. The editor
 * opened empty, and "It is already right" sent nothing and said nothing — both handlers looked the
 * claim up in the five hundred newest claims only.
 */

const deep = { claim_id: "claim-deep", statement: "Groundwater recharge peaks in March.", state: "supported", confidence: 0.8, evidence_ids: [] };

function claimsList({ storeHits, windowClaims = [] }) {
  const root = new FakeElement("main");
  const list = new FakeElement("ul");
  list.id = "claim-list";
  root.append(list);
  const row = new FakeElement("li");
  list.append(row);
  const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
  row.querySelector = (selector) => {
    if (selector === "[data-correction]") return every(row).find((n) => n.dataset?.correction !== undefined) ?? null;
    if (selector.startsWith("[data-correction-for=")) return every(row).find((n) => n.tagName === "textarea") ?? null;
    if (selector === "textarea") return every(row).find((n) => n.tagName === "textarea") ?? null;
    return null;
  };
  const sent = [];
  const said = [];
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    root,
    state: { knowledge: { claims: windowClaims } },
    storeHits,
    announce: (line, alert) => said.push({ line, alert }),
    adminCommand: async (type, payload) => { sent.push([type, payload]); },
    showCorrectedPage: async () => {},
    renderKnowledge() {},
  });
  app.bindClaims();
  const press = (dataset) => {
    const button = new FakeElement("button");
    Object.assign(button.dataset, dataset);
    button.closest = (selector) => {
      if (selector === "li") return row;
      const key = /^\[data-([a-z-]+)\]$/.exec(selector)?.[1]?.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      return key && button.dataset[key] !== undefined ? button : null;
    };
    list.dispatch("click", { target: button });
  };
  return { press, row, sent, said, every };
}

test("Correct on a claim the store search found opens with that claim's words", () => {
  const { press, row, every } = claimsList({ storeHits: { query: "groundwater", claims: [deep], searched: 14758 } });
  press({ correctClaim: "claim-deep" });
  const field = every(row).find((n) => n.tagName === "textarea");
  assert.ok(field, "no editor opened");
  assert.match(field.value, /Groundwater recharge peaks in March\./, "the editor opened empty");
});

test("It is already right, on a claim the store search found, records it", () => {
  const { press, sent } = claimsList({ storeHits: { query: "groundwater", claims: [deep], searched: 14758 } });
  press({ confirmClaim: "claim-deep" });
  assert.deepEqual(sent, [["knowledge.correct", { item_id: "claim-deep", text: "Groundwater recharge peaks in March." }]]);
});

test("a claim no longer held is said to be gone rather than edited blank or confirmed as nothing", () => {
  const { press, row, sent, said, every } = claimsList({ storeHits: null });
  press({ correctClaim: "claim-deep" });
  assert.equal(every(row).filter((n) => n.tagName === "textarea").length, 0, "an empty editor opened");
  press({ confirmClaim: "claim-deep" });
  assert.deepEqual(sent, []);
  assert.equal(said.length, 2);
  assert.ok(said.every((s) => /no longer loaded here/.test(s.line) && s.alert === true));
});

/*
 * The same guarantees where correcting now happens only.
 *
 * Settings bound its correction buttons after each render, to whatever was on the page: the editor's own
 * Save was created after that binding and did nothing until the next redraw, after which one press sent
 * the correction twice; "It is already right" was never bound there at all; and Correct looked only in
 * the five hundred newest claims. Settings no longer lists the facts, so these hold for the Facts list,
 * whose handlers are delegated once.
 */
test("Facts corrects a claim from the store search, saves once, and confirms with its own words", () => {
  const { press, row, sent, every } = claimsList({ storeHits: { query: "groundwater", claims: [deep], searched: 14758 } });
  press({ correctClaim: "claim-deep" });
  const field = every(row).find((n) => n.tagName === "textarea");
  assert.ok(field, "Correct opened no editor for a claim outside the newest five hundred");
  assert.match(field.value, /Groundwater recharge peaks in March\./);

  field.value = "Groundwater recharge peaks in April.";
  press({ saveCorrection: "claim-deep" });
  assert.deepEqual(sent, [["knowledge.correct", { item_id: "claim-deep", text: "Groundwater recharge peaks in April." }]]);

  press({ confirmClaim: "claim-deep" });
  assert.equal(sent.length, 2, "It is already right did nothing");
  assert.deepEqual(sent[1][1], { item_id: "claim-deep", text: "Groundwater recharge peaks in March." });
});

test("Settings no longer answers a correction press: the one list of facts is Info › Facts", () => {
  const root = new FakeElement("main");
  const stored = new FakeElement("div");
  stored.id = "admin-stored";
  root.append(stored);
  const sent = [];
  const opened = [];
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    root, state: { knowledge: { claims: [deep] } }, storeHits: null,
    announce() {}, adminCommand: async (type, payload) => { sent.push([type, payload]); },
    openFacts: () => opened.push("facts"), renderKnowledge() {},
  });
  app.bindClaims();
  const button = new FakeElement("button");
  button.dataset.openFacts = "true";
  button.closest = (selector) => (selector === "[data-open-facts]" ? button : null);
  stored.dispatch("click", { target: button });
  assert.deepEqual(opened, ["facts"]);
  assert.deepEqual(sent, []);
});
