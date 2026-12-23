import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { mountSpatial } = await import("../dist/src/panel-spatial.js");

/*
 * The spatial panel, against replies that leave details out of what they found.
 *
 * A place found with no `distance` was filtered out, so three found places read NOTHING RETURNED;
 * places inside a shape with their `point` omitted were filtered out, so five inside read "0 OF 5";
 * and a move whose `zone` was null printed "in zone null".
 */

const context = { instanceID: "spatial", params: {}, run: null, bus: { publish() {}, subscribe() { return () => {}; }, selection: null }, setParams() {}, reveal() {} };
const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const read = (node) => every(node).map((n) => n.textContent ?? n.value ?? "").join(" ").replace(/\s+/g, " ");
const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0)); };

function panel(options) {
  const body = document.createElement("div");
  const handle = mountSpatial(body, { near: async () => ({ found: [], because: "" }), ...options }, context);
  const inputs = every(body).filter((n) => n.tagName === "input");
  const byPlaceholder = (text) => inputs.find((n) => (n.placeholder ?? "").startsWith(text) || (n.getAttribute?.("aria-label") ?? "").startsWith(text));
  const click = (text) => {
    const button = every(body).find((n) => n.tagName === "button" && n.textContent === text);
    for (const run of button.listeners.get("click") ?? []) run({});
  };
  const submit = () => {
    const form = every(body).find((n) => n.tagName === "form");
    for (const run of form.listeners.get("submit") ?? []) run({ preventDefault() {} });
  };
  return { body, handle, byPlaceholder, click, submit };
}

test("places found at an unstated distance are still found", async () => {
  const { body, handle, byPlaceholder, submit } = panel({
    near: async () => ({ crs: "EPSG:32611", unit: "m", because: "nearest three",
      found: [{ id: "well-1" }, { id: "well-2", distance: 120 }, { distance: 300 }] }),
  });
  byPlaceholder("the system").value = "EPSG:32611";
  submit();
  await settle();
  const shown = read(body);
  assert.doesNotMatch(shown, /NOTHING RETURNED/);
  assert.match(shown, /3 NEAREST/);
  assert.match(shown, /well-1 distance not stated/);
  assert.match(shown, /an unnamed place 300 m/);
  assert.equal(handle.subtitle(), "3 near");
});

test("places inside a shape are counted whether or not their position came back", async () => {
  const { body, handle, byPlaceholder, click, submit } = panel({
    inside: async () => ({ crs: "EPSG:32611", considered: 5, because: "",
      inside: [{ id: "a" }, { id: "b", point: { x: 10 } }, { id: "c", point: { x: 1, y: 2 } }] }),
  });
  click("What is inside a shape");
  byPlaceholder("the system").value = "EPSG:32611";
  submit();
  await settle();
  const shown = read(body);
  assert.match(shown, /3 OF 5/, "places without positions were counted out");
  assert.match(shown, /a position not stated/);
  assert.match(shown, /c 1, 2/);
  assert.equal(handle.subtitle(), "3 of 5 inside");
});

test("a move with no zone says nothing about a zone", async () => {
  const { body, byPlaceholder, click, submit } = panel({
    reproject: async () => ({ easting: 500000, northing: 3263000, zone: null,
      path: [{ from: "WGS 84", to: "UTM 11N", method: "projection", accuracyM: 0, because: "exact" }] }),
  });
  click("Move a point");
  byPlaceholder("the system").value = "WGS 84";
  byPlaceholder("x /").value = "-117";
  byPlaceholder("y /").value = "29.5";
  submit();
  await settle();
  const shown = read(body);
  assert.match(shown, /500,000, 3,263,000/, "the move never rendered, so this proves nothing");
  assert.doesNotMatch(shown, /zone null/);
});
