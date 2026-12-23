import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";
installFakeDOM();
const { scientificDraft } = await import("../dist/src/scientific-draft.js");
const { mountHypotheses } = await import("../dist/src/panel-hypotheses.js");
const { mountRules } = await import("../dist/src/panel-rules.js");
const { mountCoupled } = await import("../dist/src/panel-coupled.js");
const { mountInversion } = await import("../dist/src/panel-inversion.js");
const { mountStandards } = await import("../dist/src/panel-standards.js");
const every = node => [node, ...(node.children ?? []).flatMap(every)];
const read = node => every(node).map(n => n.textContent ?? "").join(" ");
const fire = (node, type) => { for (const fn of node.listeners.get(type) ?? []) fn({ preventDefault() {} }); };
const press = (body, text) => fire(every(body).find(n => n.tagName === "button" && n.textContent === text), "click");
const formOf = body => every(body).find(n => n.tagName === "form");
const inputsOf = body => every(body).filter(n => n.tagName === "textarea" || n.tagName === "input" && n.type !== "checkbox");
const context = { instanceID: "draft", params: {}, run: null, bus: { publish() {}, subscribe() { return () => {}; }, selection: null }, setParams() {}, reveal() {} };
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0)); };

test("example origin survives edits, clear and restore; submitted origin does not follow later inputs", () => {
  const form = document.createElement("form");
  let values = { text: "example" };
  const draft = scientificDraft(form, { exampleName: "test example", read: () => values,
    replace: next => { values = next; }, empty: () => ({ text: "" }) });
  values.text = "edited example";
  fire(form, "input");
  assert.match(read(draft.element), /Edited example draft/);
  draft.submitted();
  const sent = draft.receipt.textContent;
  values.text = "later edit"; fire(form, "input");
  assert.equal(draft.receipt.textContent, sent, "response origin must remain the submitted origin");
  press(draft.element, "Clear inputs");
  assert.equal(values.text, "");
  assert.equal(draft.receipt.hidden, true);
  assert.equal(every(draft.element).find(n => n.tagName === "button" && n.textContent === "Clear inputs").disabled, true);
  press(draft.element, "Clear inputs");
  press(draft.element, "Restore previous draft");
  assert.equal(values.text, "later edit");
  assert.match(read(draft.element), /Edited example draft/);
});

const cases = [
  { name: "hypotheses", mount: mountHypotheses, route: "believe", marker: "observed custom hypothesis",
    values: { rows: [{ id: "own", statement: "observed custom hypothesis", prior: 0.4, predicts: null }],
      evidence: [], quantity: "", unit: "", exhaustive: false } },
  { name: "rules", mount: mountRules, route: "check", marker: "customField",
    values: { field: "customField", comparison: "exists", value: "", why: "User requirement",
      records: '{"source-A":{"customField":42}}', asText: false } },
  { name: "coupled", mount: mountCoupled, route: "check", marker: "customSourceModel",
    values: [{ id: "own", fromModel: "customSourceModel", fromQuantity: "velocity", fromUnit: "m/s", fromCell: "",
      toModel: "customTargetModel", toUnit: "m/s", toCell: "", averaging: "none", iterated: false }] },
  { name: "inversion", mount: mountInversion, route: "fit", marker: "41.234",
    values: { rows: [{ value: "41.234", sigma: "2", sensitivity: "1" }], priorValue: "", priorSigma: "", obsValue: "", obsSigma: "" } },
  { name: "standards", mount: mountStandards, route: "comparable", marker: "customStandard",
    values: { sides: [{ value: "1", formula: "customStandard", version: "1", params: "" },
      { value: "2", formula: "customStandard", version: "1", params: "" }], formula: "" } },
];
for (const item of cases) {
  test(`${item.name}: supplied project inputs survive deliberate example load and restore without dispatch`, async () => {
    const body = document.createElement("div");
    const initial = structuredClone(item.values), original = structuredClone(initial);
    const calls = [];
    const handle = item.mount(body, { [item.route]: async payload => { calls.push(payload); return { code: "fixture", message: "Synthetic response" }; },
      initialDraft: { values: initial, origin: "Project A · measurement input", kind: "project" } }, context);
    assert.match(read(body), /project input draft · Project A/);
    assert.ok(inputsOf(body).some(n => n.value.includes(item.marker)), "project input was replaced by a built-in example on mount");
    press(body, "Load example");
    assert.match(read(body), /example draft · Imbra built-in/);
    assert.ok(!inputsOf(body).some(n => n.value.includes(item.marker)));
    const load = every(body).find(n => n.tagName === "button" && n.textContent === "Load example");
    assert.equal(load.disabled, true, "reloading the same example would overwrite the saved project input");
    press(body, "Load example");
    press(body, "Restore previous draft");
    assert.ok(inputsOf(body).some(n => n.value.includes(item.marker)));
    assert.match(read(body), /project input draft · Project A/);
    assert.deepEqual(initial, original, "editing a form must not mutate the caller's input snapshot");
    assert.equal(calls.length, 0, "loading and restoring are local draft actions");
    fire(formOf(body), "submit"); await settle();
    assert.equal(calls.length, 1);
    assert.match(JSON.stringify(calls[0]), new RegExp(item.marker.replace(".", "\\.")));
    assert.match(read(body), /Last submitted inputs: project input draft · Project A/);
    handle.destroy();
  });
  test(`${item.name}: clear removes all scientific text/numbers and does not submit empty inputs`, async () => {
    const body = document.createElement("div"); let calls = 0;
    const handle = item.mount(body, { [item.route]: async () => { calls++; return { code: "fixture", message: "Synthetic response" }; } }, context);
    assert.match(read(body), /example draft · Imbra built-in/);
    press(body, "Clear inputs");
    assert.ok(inputsOf(body).every(n => n.value === ""), "clearing left an example scientific value behind");
    fire(formOf(body), "submit"); await settle();
    assert.equal(calls, 0);
    assert.match(read(body), /user input draft/);
    handle.destroy();
  });
}

test("clearing a draft invalidates an in-flight response from the previous inputs", async () => {
  const body = document.createElement("div"); let resolve;
  const handle = mountRules(body, { check: () => new Promise(done => { resolve = done; }) }, context);
  fire(formOf(body), "submit");
  press(body, "Clear inputs");
  resolve({ checks: [], clean: true, says: "STALE RESPONSE MUST NOT APPEAR" }); await settle();
  assert.doesNotMatch(read(body), /STALE RESPONSE MUST NOT APPEAR/);
  assert.equal(handle.subtitle(), "draft inputs");
  handle.destroy();
});
