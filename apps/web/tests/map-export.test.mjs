import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { readResearchRun } = await import("../dist/src/research-run.js");
const { SelectionBus } = await import("../dist/src/selection.js");
const { mapPanel } = await import("../dist/src/panel-map.js");
const { t } = await import("../dist/src/i18n.js");

/*
 * Saving the map as a picture, when the picture cannot be made.
 *
 * `exportPNG` returns null when the browser cannot give it a drawing context, and the save button's
 * answer to that was to publish an empty selection — clearing whatever the reader had selected across
 * the whole workspace, with nothing said about the save.
 */

const run = readResearchRun(JSON.parse(readFileSync(new URL("../../reference-fixtures/research-run.reference.json", import.meta.url), "utf8")), "run-reference");
const every = (node) => [node, ...(node.children ?? []).flatMap(every)];

test("a save that cannot draw says so and leaves the selection alone", () => {
  const body = document.createElement("div");
  const bus = new SelectionBus();
  const selected = { kind: "call", callID: "call-1" };
  bus.publish(selected, "chain");
  mapPanel.mount(body, { instanceID: "map", params: {}, run, bus, setParams() {}, reveal() {} });
  const save = every(body).find((n) => n.tagName === "button" && n.textContent === t("map.export"));
  assert.ok(save, "no save button, so nothing is tested");
  // The fixture's canvas has no drawing context, which is exactly the case exportPNG cannot serve.
  for (const handler of save.listeners.get("click") ?? []) handler({});
  assert.deepEqual(bus.selection, selected, "a failed save cleared the workspace selection");
  const note = every(body).find((n) => String(n.className).includes("wb-map-save-note"));
  assert.equal(note?.hidden, false, "nothing said the save did not happen");
  assert.equal(note.textContent, t("map.exportFailed"));
});
