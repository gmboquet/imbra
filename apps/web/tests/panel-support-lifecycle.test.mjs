import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";
installFakeDOM();
const create = document.createElement;
document.createElement = (tag) => Object.assign(create(tag), tag === "canvas" ? { getContext: () => null,
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) } : {});
globalThis.window = new EventTarget();
const { mountSupport, SUPPORT_READ_DEADLINE_MS } = await import("../dist/src/panel-support.js");
const { mountWaveform } = await import("../dist/src/panel-waveform.js");
const { boundedPanelRead, PanelReadEnded } = await import("../dist/src/bounded-panel-read.js");
const context = { instanceID: "bounded", params: {}, run: null, bus: { publish() {}, subscribe() { return () => {}; }, selection: null }, setParams() {}, reveal() {} };
const nodes = (node) => [node, ...(node.children ?? []).flatMap(nodes)];
const text = (node) => nodes(node).map((n) => n.textContent ?? "").join(" ");
const button = (body, label) => nodes(body).find((n) => n.tagName === "button" && n.textContent === label);
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const field = { cells: ["constrained", "interpolated", "extrapolated", "constrained"], width: 2, height: 2, counts: {},
  scale: { spacing: 10, footprint: [0, 0, 100, 100], n: 3, because: "" }, says: "" };
const reply = { field, crs: "EPSG:32631", leftOut: [], because: "Observed workspace footprint" };
const empty = { field: null, crs: "EPSG:32631", leftOut: [], because: "No observations fall in that extent." };

test("bounded producer read reaches a deadline and passes cancellation to the transport", async () => {
  let signal;
  const request = boundedPanelRead((s) => { signal = s; return new Promise(() => {}); }, 5);
  await assert.rejects(request.promise, (e) => e instanceof PanelReadEnded && e.reason === "deadline");
  assert.equal(signal.aborted, true);
});

test("support still reads workspace observations when the current run has no layers", async () => {
  const body = document.createElement("div"); const grids = [];
  const handle = mountSupport(body, { supportOver: async (grid) => { grids.push(grid); return reply; } }, context);
  await settle();
  assert.equal(grids.length, 2); assert.equal(grids[1].west, -10);
  assert.equal(handle.subtitle(), "50% measured");
  assert.match(text(body), /Workspace observations/); assert.match(text(body), /not mean.*supplied to the current answer/);
  assert.equal(button(body, "Cancel read").disabled, true); handle.destroy();
});

test("confirmed empty support explains its data prerequisite without fabricating a result", async () => {
  const body = document.createElement("div"); let reads = 0;
  const handle = mountSupport(body, { supportOver: async () => { reads++; return empty; } }, context);
  await settle(); assert.equal(reads, 1); assert.match(text(body), /add observations with locations and a recorded coordinate system/);
  assert.equal(handle.subtitle(), "no observations"); handle.destroy();
});

test("cancellation is terminal, aborts the read, ignores late data and allows a new read", async () => {
  const body = document.createElement("div"); let resolve, signal, reads = 0;
  const handle = mountSupport(body, { supportOver: (_grid, s) => { reads++; signal = s;
    return reads === 1 ? new Promise((r) => { resolve = r; }) : Promise.resolve(empty); } }, context);
  await settle(); button(body, "Cancel read").dispatch("click"); await settle();
  assert.equal(signal.aborted, true); assert.equal(handle.subtitle(), "read cancelled"); assert.match(text(body), /Stopped waiting/);
  resolve(reply); await settle(); assert.equal(reads, 1, "cancelled footprint must not start a second request");
  assert.equal(handle.subtitle(), "read cancelled");
  button(body, "Read workspace support").dispatch("click"); await settle(); assert.equal(reads, 2);
  assert.equal(handle.subtitle(), "no observations"); handle.destroy();
});

test("the complete initial support read times out and a later response cannot repaint it", async () => {
  const original = globalThis.setTimeout;
  globalThis.setTimeout = (callback, ms, ...args) => original(callback, ms === SUPPORT_READ_DEADLINE_MS ? 5 : ms, ...args);
  const body = document.createElement("div"); let resolve;
  const handle = mountSupport(body, { supportOver: () => new Promise((r) => { resolve = r; }) }, context);
  try {
    await new Promise((r) => original(r, 15));
    assert.equal(handle.subtitle(), "read timed out"); assert.match(text(body), /within 15 seconds/);
    resolve(reply); await settle(); assert.equal(handle.subtitle(), "read timed out");
    assert.equal(button(body, "Read workspace support").disabled, false);
  } finally { globalThis.setTimeout = original; handle.destroy(); }
});

test("a failed support read exposes retry, and destroy aborts without a stale second request", async () => {
  const body = document.createElement("div"); let reads = 0, resolve, signal;
  const handle = mountSupport(body, { supportOver: (_grid, s) => {
    reads++; signal = s; return reads === 1 ? Promise.reject(new Error("unavailable")) : new Promise((r) => { resolve = r; });
  } }, context);
  await settle(); assert.match(text(body), /could not be computed.*Try Read workspace support/);
  button(body, "Read workspace support").dispatch("click"); await settle();
  handle.destroy(); assert.equal(signal.aborted, true); resolve(reply); await settle();
  assert.equal(reads, 2); assert.equal(body.children.length, 0);
});

test("recording whitespace path validates and focuses the field without dispatching a read", async () => {
  const body = document.createElement("div"); let received;
  const handle = mountWaveform(body, { envelopeOf: async (path) => { received = path; return { code: "not_found", message: "Recording not found." }; } }, context);
  const form = nodes(body).find((n) => n.tagName === "form");
  const path = nodes(body).find((n) => n.tagName === "input");
  path.value = "   "; form.dispatch("submit");
  assert.equal(received, undefined); assert.equal(path.getAttribute("aria-invalid"), "true");
  assert.equal(document.activeElement, path); assert.match(text(body), /Enter the path to a recording/);
  path.value = " /data/recording.wav "; path.dispatch("input"); form.dispatch("submit"); await settle();
  assert.equal(received, "/data/recording.wav"); assert.equal(path.getAttribute("aria-invalid"), null);
  assert.match(text(body), /Recording not found/); handle.destroy();
});
