import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";
installFakeDOM();
globalThis.window = new EventTarget();
const { mountSketch } = await import("../dist/src/mockup-view.js");
const nodes = (node) => [node, ...(node.children ?? []).flatMap(nodes)];
const region = { boxID: "box-1", label: "Before", kind: "none", x: 0, y: 0, w: 400, h: 400 };
const press = (body, name) => nodes(body).find((n) => n.tagName === "button" && n.textContent === name).dispatch("click");
const select = (body) => nodes(body).find((n) => n.classList?.contains("wb-sketch-box")).dispatch("click", { stopPropagation() {} });

test("a sketch label waits for the inline question and applies the explicit answer", async () => {
  const body = document.createElement("div"); let resolve; let changes = [];
  mountSketch(body, [region], { kinds: ["none"], onChange(next) { changes.push(next); }, onRemoved() {},
    ask: () => new Promise((r) => { resolve = r; }) });
  select(body); press(body, "label"); assert.equal(changes.length, 0);
  resolve("Interpretation area"); await Promise.resolve();
  assert.equal(changes.at(-1)[0].label, "Interpretation area");
});

test("a cancelled sketch question or a deleted target cannot resurrect a region", async () => {
  const body = document.createElement("div"); let resolve; let changes = [];
  mountSketch(body, [region], { kinds: ["none"], onChange(next) { changes.push(next); }, onRemoved() {},
    ask: () => new Promise((r) => { resolve = r; }) });
  select(body); press(body, "label"); resolve(null); await Promise.resolve(); assert.equal(changes.length, 0);
  press(body, "label"); press(body, "remove"); resolve("Too late"); await Promise.resolve();
  assert.equal(changes.length, 1); assert.deepEqual(changes[0], []);
});
