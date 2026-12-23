import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();
const { setLocale, MESSAGES } = await import("./i18n-fixture.mjs");
const { routeLine, routeLabel } = await import("../dist/src/routing-line.js");
const { readModelCatalog } = await import("../dist/src/model-catalog.js");
const { mountModelCatalog } = await import("../dist/src/model-catalog-view.js");

function inLocale(code, body) {
  setLocale(code);
  try { return body(); } finally { setLocale("en"); }
}
const zh = (key, values = {}) => Object.entries(values).reduce((s, [k, v]) => s.replace(`{${k}}`, v), MESSAGES[key]["zh-Hans"]);

/*
 * The model button's tooltip, the notices the composer shows and the Resources group headings were
 * written in English into the code, so a person reading the interface in Chinese met them in English.
 */
test("the model button says what will answer in the reader's language", () => {
  const standard = { provider: "external", model: "", usable: false, because: null };
  inLocale("zh-Hans", () => {
    assert.equal(routeLine({ chosen: "external" }, null), zh("chat.routeOn", { model: "external" }));
    assert.equal(routeLine({ chosen: "cheap" }, null), zh("chat.routeCheapest"));
    assert.equal(routeLine({}, null), zh("chat.routeRuntimePicks"));
    assert.equal(routeLine({}, null, standard), zh("chat.routeBlocked", { reason: zh("chat.routeProviderNotUsable", { provider: "external" }) }));
    assert.equal(routeLabel({ chosen: "cheap" }, null), MESSAGES["chat.autoLowestCost"]["zh-Hans"]);
    for (const line of [routeLine({ addressed: "fast" }, null), routeLine({ addressed: "base", addressedKind: "model" }, null)]) {
      assert.doesNotMatch(line, /Will run|Will not run/);
    }
  });
  // And back in English once the language is changed back, rather than fixed at whichever loaded first.
  assert.equal(routeLine({ chosen: "cheap" }, null), "Will run on the cheapest model that can do it.");
});

test("the Resources group headings and purpose filter are translated", async () => {
  const entry = { catalog_id: "runtime/text", label: "Local text", model: "local-text", origin: "local_runtime", source: { kind: "local_runtime", id: "local-text", revision: null, path: null }, protocol: "ollama", local: true, roles: ["text"], capabilities: { input_modalities: ["text"], output_modalities: ["text"], tools: true, embeddings: false, context_window: null, basis: "runtime_reported" }, readiness: { state: "available", basis: "runtime", summary: "" }, available_actions: [{ operation: "chat", selection: { model: "local-text" } }], editable_connection: null, related_catalog_ids: [] };
  setLocale("zh-Hans");
  try {
    const root = document.createElement("section");
    mountModelCatalog(root, { list: async () => readModelCatalog({ schema_version: "1.0.0", models: [entry], sources: [] }), add() {}, manage() {}, changed() {}, use() {}, chatAvailable: () => true });
    for (let i = 0; i < 10; i++) await Promise.resolve();
    const headings = root.querySelectorAll("h4").map((h) => h.textContent);
    assert.deepEqual(headings, [zh("connections.purposeCount", { purpose: zh("connections.purposeChat"), count: "1" })]);
    assert.ok(root.querySelectorAll("option").some((o) => o.textContent === zh("connections.allModels")));
  } finally { setLocale("en"); }
});

test("the composer's notices are read from the catalogue, not written into the code", () => {
  const composer = readFileSync(new URL("../src/app/composer.ts", import.meta.url), "utf8");
  assert.deepEqual(composer.match(/announce\("[A-Z][^"]+"/g) ?? [], []);
  const pickers = readFileSync(new URL("../src/app/pickers.ts", import.meta.url), "utf8");
  assert.doesNotMatch(pickers, /"Model connection|Each answers independently|· connection revision/);
});
