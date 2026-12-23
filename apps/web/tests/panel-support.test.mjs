import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();
// The panel clears its canvas when there is no field; the fixture has no canvas to clear.
const create = document.createElement;
document.createElement = (tag) => Object.assign(create(tag), tag === "canvas" ? { getContext: () => null } : {});

const { mountSupport, readSupportReply } = await import("../dist/src/panel-support.js");

/*
 * The support panel, against replies that leave out their coordinate system or their field.
 *
 * Read raw, an omitted `crs` was undefined — neither a system nor null — so it slipped past the
 * "no coordinate system is recorded" refusal and threw on `.trim()` when a region was brushed. An
 * omitted `field` slipped past `=== null` and threw reading its footprint, and the panel then said
 * "Support could not be computed" about a reply that had only left something out.
 */

const context = { instanceID: "support", params: {}, run: null, bus: { publish() {}, subscribe() { return () => {}; }, selection: null }, setParams() {}, reveal() {} };
const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const read = (node) => every(node).map((n) => n.textContent ?? "").join(" ").replace(/\s+/g, " ");
const settle = async () => { for (let i = 0; i < 8; i += 1) await new Promise((r) => setTimeout(r, 0)); };
const field = {
  cells: ["measured", "drawn", "between", "measured"], width: 2, height: 2, counts: {},
  scale: { spacing: 10, footprint: [0, 0, 100, 100], n: 3, because: "" }, says: "",
};

test("an omitted system and an omitted field are read as absent, and say which", () => {
  const noSystem = readSupportReply({ field, leftOut: [], because: "" });
  assert.equal(noSystem.crs, null, "an omitted crs was not read as no system");
  const noField = readSupportReply({ crs: "EPSG:32631", leftOut: [], because: "" });
  assert.equal(noField.field, null);
  assert.equal(noField.fieldAbsence, "omitted");
  const broken = readSupportReply({ crs: "EPSG:32631", field: { cells: ["measured"], width: 2, height: 2, scale: {} } });
  assert.equal(broken.field, null);
  assert.equal(broken.fieldAbsence, "unreadable");
  // A field the daemon says is absent keeps the daemon's reason.
  assert.equal(readSupportReply({ crs: null, field: null, because: "No observations fall in that extent." }).fieldAbsence, "stated");
});

test("brushing a region over observations whose reply named no system is refused in words, not thrown", async () => {
  const body = document.createElement("div");
  const handle = mountSupport(body, { supportOver: async () => ({ field, leftOut: [], because: "" }) }, context);
  await settle();
  assert.doesNotThrow(() => handle.react({ kind: "region", bbox: [10, 10, 20, 20], crs: "EPSG:32631" }, "map"));
  await settle();
  assert.match(read(body), /no coordinate system is recorded for these observations/);
  assert.doesNotMatch(read(body), /could not be computed/);
  handle.destroy();
});

test("a reply that omits its field says so rather than calling the computation failed", async () => {
  const body = document.createElement("div");
  const handle = mountSupport(body, { supportOver: async () => ({ crs: "EPSG:32631", leftOut: [], because: "" }) }, context);
  await settle();
  assert.doesNotMatch(read(body), /could not be computed/, "an omitted field was reported as a failed request");
  assert.match(read(body), /The reply carried no field for that extent\./);
  assert.equal(handle.subtitle(), "no field returned", "the title bar said no observations about an omitted field");
  handle.destroy();
});
