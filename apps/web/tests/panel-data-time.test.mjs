import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { dataPanel } = await import("../dist/src/panel-data.js");

/*
 * `selection.ts` has said since it was written that brushing a time range on a waveform filters the
 * catalogue to scenes in that range. Nothing did: brush 02:54–03:01 and the optical scene table beside
 * it kept listing all nine scenes. A date with no time of day is the whole of that day.
 */
const mount = (rows) => {
  const body = document.createElement("div");
  const run = { renderables: [{ id: "t", kind: "table", label: "Scenes", fromCallIDs: [], columns: Object.keys(rows[0]), rows }], absences: {} };
  const context = { instanceID: "p", params: { view: "table" }, bus: { publish() {}, subscribe() { return () => {}; }, selection: null }, run, setParams() {}, reveal() {} };
  return dataPanel.mount(body, context);
};
const brush = { kind: "timeRange", startISO: "2026-08-26T02:54:00Z", endISO: "2026-08-26T03:01:00Z" };

test("a brushed time range narrows a dated table, and clearing lifts it", () => {
  const handle = mount([
    { id: "s-25", date: "2026-08-25" },
    { id: "s-26", date: "2026-08-26" },
    { id: "s-27", date: "2026-08-27" },
  ]);
  assert.equal(handle.subtitle(), "3 rows");
  handle.react(brush);
  assert.equal(handle.subtitle(), "1 of 3 rows in the brushed time range",
    "a scene dated the day of the brush is in it, and the days either side are not");
  handle.react(null);
  assert.equal(handle.subtitle(), "3 rows", "clearing the selection did not lift the filter");
});

test("an event with a time of day is an instant, not a whole day", () => {
  const handle = mount([
    { id: "e-in", time: "2026-08-26T02:58:00Z" },
    { id: "e-out", time: "2026-08-26T09:00:00Z" },
  ]);
  handle.react(brush);
  assert.equal(handle.subtitle(), "1 of 2 rows in the brushed time range");
});

test("a table with no date column is left alone by a time range", () => {
  const handle = mount([{ id: "a", depth: 1 }, { id: "b", depth: 2 }]);
  handle.react(brush);
  assert.equal(handle.subtitle(), "2 rows", "a table that cannot place its rows in time was filtered anyway");
});

test("switching the source away and back keeps the brush that still stands", () => {
  /*
   * A renderer learns the selection by hearing it change, and a new one built for a different source
   * heard nothing: after a brush the table said "1 of 3 rows", and switching source away and back said
   * "3 rows" while the bus still held the range.
   */
  const body = document.createElement("div");
  const scenes = { id: "t", kind: "table", label: "Scenes", fromCallIDs: [], columns: ["id", "date"],
    rows: [{ id: "s-25", date: "2026-08-25" }, { id: "s-26", date: "2026-08-26" }, { id: "s-27", date: "2026-08-27" }] };
  const wells = { id: "w", kind: "table", label: "Wells", fromCallIDs: [], columns: ["id"], rows: [{ id: "w-1" }] };
  const bus = { publish() {}, subscribe() { return () => {}; }, selection: brush };
  const context = { instanceID: "p", params: {}, bus, run: { renderables: [scenes, wells], absences: {} }, setParams() {}, reveal() {} };
  const handle = dataPanel.mount(body, context);
  const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
  const picker = every(body).find((n) => n.tagName === "select");
  const choose = (id) => {
    picker.value = id;
    for (const run of picker.listeners.get("change") ?? []) run({});
  };
  choose("t");
  assert.equal(handle.subtitle(), "1 of 3 rows in the brushed time range", "the first build did not see the standing brush");
  choose("w");
  choose("t");
  assert.equal(handle.subtitle(), "1 of 3 rows in the brushed time range", "switching source lost the brush");
});
