import { test } from "node:test";
import assert from "node:assert/strict";
import { readCoverage } from "../dist/src/panel-sources.js";

test("a row with no source or no date is not a coverage record", () => {
  // A pass with no date cannot make a gap stale, which is most of what recording a pass is for.
  assert.deepEqual(readCoverage({ sources: [{ source: "/a" }, { lastSeen: "2026-01-01" }] }), []);
  assert.deepEqual(readCoverage(null), []);
});

test("the counts are read apart, because they mean different things", () => {
  const [row] = readCoverage({ sources: [{
    source: "/data/wells", kind: "folder", lastSeen: "2026-09-01T00:00:00Z",
    passes: 2, admitted: 412, declined: 3, defeated: 1, deferred: 5, says: "…",
  }] });
  // Pooling these into one "problems" count is how a reader stops being able to tell an unreadable
  // file from a missing decoder from a deliberate filter.
  assert.equal(row.admitted, 412);
  assert.equal(row.defeated, 1);
  assert.equal(row.deferred, 5);
  assert.equal(row.declined, 3);
});

test("an unfamiliar or missing kind is not stated, rather than filled in as a folder", () => {
  // Filling it in is inventing it: FOLDER on a row that named a service, or named nothing.
  const [unknown] = readCoverage({ sources: [{ source: "/a", kind: "wormhole", lastSeen: "2026-01-01T00:00:00Z" }] });
  assert.equal(unknown.kind, null);
  const [named] = readCoverage({ sources: [{ source: "/a", kind: "folder", lastSeen: "2026-01-01T00:00:00Z" }] });
  assert.equal(named.kind, "folder");
});

test("a missing count is absent, not zero", () => {
  // Zero is a claim that a pass read nothing from the source. A row that omits the count has made no
  // claim, and "0 READ" put one on screen for it.
  const [row] = readCoverage({ sources: [{ source: "/a", lastSeen: "2026-01-01T00:00:00Z" }] });
  assert.equal(row.admitted, null);
  assert.equal(row.passes, null);
});

test("the panel says a count and a kind were not stated, and counts the rows it could not list", async () => {
  const { installFakeDOM } = await import("./dom-fixture.mjs");
  installFakeDOM();
  const { mountSources, unlistedCoverage } = await import("../dist/src/panel-sources.js");
  const context = { instanceID: "sources", params: {}, run: null, bus: { publish() {}, subscribe() { return () => {}; }, selection: null }, setParams() {}, reveal() {} };
  const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
  const read = (node) => every(node).map((n) => n.textContent ?? "").join(" ").replace(/\s+/g, " ");
  const settle = async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0)); };

  const inventory = { because: "Two passes over the data folder.", sources: [
    { source: "/data/wells", lastSeen: "2026-09-01T00:00:00Z", defeated: 0, deferred: 0, declined: 0 },
    { source: "/data/logs" },
    { lastSeen: "2026-09-01T00:00:00Z" },
  ] };
  assert.equal(unlistedCoverage(inventory), 2);
  const body = document.createElement("div");
  const handle = mountSources(body, { sources: async () => inventory }, context);
  await settle();
  const shown = read(body);
  assert.doesNotMatch(shown, /\b0 READ\b/, "an omitted read count was shown as zero");
  assert.match(shown, /READ COUNT NOT STATED/);
  assert.match(shown, /KIND NOT STATED/);
  assert.doesNotMatch(shown, /FOLDER/);
  assert.match(shown, /2 rows in the inventory had no source or no date, and are not listed\./);
  assert.equal(handle.subtitle(), "1 source");

  const onlyBroken = document.createElement("div");
  const broken = mountSources(onlyBroken, { sources: async () => ({ because: "", sources: [{ source: "/x" }, {}] }) }, context);
  await settle();
  assert.equal(broken.subtitle(), "2 unreadable rows", "an inventory of unreadable rows was called empty");
});
