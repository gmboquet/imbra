import assert from "node:assert/strict";
import test from "node:test";

import { gateStatus, readCapabilityRecords, summarise } from "../dist/src/capability-record.js";

/*
 * Where a tool came from, when a model wrote it.
 *
 * The release gate says a substantive analysis tool must be authored in an actual model call,
 * independently qualified, registered and used — and that "merely asking a model to describe code
 * does not satisfy" it. Every clause of that is a provenance claim, and the client had nowhere to put
 * any of it: `capability_id` appeared in `decomposition.ts` as a string read for a label, and that was
 * the whole of the tool-provenance surface.
 *
 * These tests are mostly about refusing to round up. A record that showed a tick for a tool whose
 * tests were written by its own author would be worse than no record at all.
 */

const record = (over = {}) => ({
  capabilityID: "T20",
  label: "analyze_prospect_compartments",
  need: "Closure and spill geometry across alternative fault interpretations.",
  author: { model: "chat-k3-0711", requestID: "req_88f1", at: "2026-09-08T11:02:00Z", usage: { input: 4210, output: 9330 } },
  review: { reviewer: "gb", changed: 12, at: "2026-09-08T14:40:00Z" },
  tests: [
    { name: "tilted closure spill point", outcome: "passed", independent: true },
    { name: "fault splitting a surface", outcome: "passed", independent: true },
  ],
  usedBy: ["run-3312"],
  sourceSHA256: "a".repeat(64),
  registeredAt: "2026-09-08T15:00:00Z",
  ...over,
});
const one = (over = {}) => readCapabilityRecords({ capabilities: [record(over)] })[0];

/* ---------------------------------------------------------------------------------- the reading */

test("a complete record reads back whole", () => {
  const r = one();
  assert.equal(r.author.model, "chat-k3-0711");
  assert.equal(r.author.requestID, "req_88f1");
  assert.equal(r.review.changed, 12);
  assert.equal(r.tests.length, 2);
  assert.deepEqual(r.usedBy, ["run-3312"]);
});

test("a record with no need is not a record", () => {
  // "Why was this tool needed" is the first thing the gate asks for and the first thing a reader
  // wants. A capability that cannot say why it exists is a code drop.
  assert.deepEqual(readCapabilityRecords({ capabilities: [record({ need: "" })] }), []);
});

test("the author is the model the provider reported, not the one that was asked for", () => {
  // A record echoing the requested name would say "base" for a call that silently fell back to
  // something else — the one thing this field exists to catch.
  assert.equal(one({ author: { at: "2026-09-08T11:02:00Z" } }).author, null, "no reported model is no author");
});

/* ----------------------------------------------------------------------- the distinctions that matter */

test("no tests recorded and no tests existing are different answers", () => {
  /*
   * `null` is nobody looked. `[]` is somebody looked and there are none. Collapsing them would let a
   * tool that was never examined read the same as one examined and found bare.
   */
  assert.equal(one({ tests: undefined }).tests, null);
  assert.deepEqual(one({ tests: [] }).tests, []);

  assert.match(gateStatus(one({ tests: undefined })).outstanding.join(" "), /nobody looked/);
  assert.match(gateStatus(one({ tests: [] })).outstanding.join(" "), /checked for tests and has none/);
});

test("a test is not independent unless it says so", () => {
  // Defaulting the other way would let a record acquire credibility by omission.
  const r = one({ tests: [{ name: "round trip", outcome: "passed" }] });
  assert.equal(r.tests[0].independent, false);
});

test("tests the author also wrote do not qualify a tool", () => {
  /*
   * The distinction the whole gate turns on. A model writing its own tests and passing them shows the
   * code is self-consistent; it is not evidence that the code is right.
   */
  const selfChecked = one({
    tests: [
      { name: "a", outcome: "passed", independent: false },
      { name: "b", outcome: "passed", independent: false },
    ],
  });
  const status = gateStatus(selfChecked);
  assert.equal(status.met, false, "two green ticks must not be a qualification");
  assert.match(status.outstanding.join(" "), /self-consistency rather than correctness/);
});

test("a failing test is named, not counted away", () => {
  const status = gateStatus(one({
    tests: [
      { name: "tilted closure spill point", outcome: "passed", independent: true },
      { name: "coordinate transform", outcome: "failed", independent: true },
    ],
  }));
  assert.equal(status.met, false);
  assert.match(status.outstanding.join(" "), /coordinate transform/);
});

/* ------------------------------------------------------------------------------- partial states */

test("each missing requirement is its own sentence, in the plan's order", () => {
  // The interesting state is almost always partial, and one badge would render "authored but never
  // reviewed, never run" identically to a finished tool.
  const bare = one({ author: undefined, review: undefined, tests: undefined, usedBy: [], sourceSHA256: undefined });
  const status = gateStatus(bare);
  assert.equal(status.met, false);
  assert.equal(status.established.length, 0);
  assert.equal(status.outstanding.length, 5, status.outstanding.join(" | "));
  const joined = status.outstanding.join(" ");
  for (const expected of [/No author is recorded/, /Nobody is recorded as having reviewed/, /nobody looked/, /has not been run/, /No source digest/]) {
    assert.match(joined, expected);
  }
});

test("an author call with no request identifier is recorded and flagged", () => {
  // It is still an author. It is just an author nobody can find in the provider's records.
  const status = gateStatus(one({ author: { model: "chat-k3-0711", at: "2026-09-08T11:02:00Z" } }));
  assert.match(status.established.join(" "), /though no request identifier was kept/);
  assert.match(status.outstanding.join(" "), /cannot be found in the provider's records/);
});

test("a tool nobody ran is not qualified, however well tested", () => {
  // "used in the run" is one of the five, because a tool no result depends on has not been shown to
  // matter to the decision.
  const status = gateStatus(one({ usedBy: [] }));
  assert.equal(status.met, false);
  assert.match(status.outstanding.join(" "), /no result depends on it/);
});

test("a record that meets every part says so, and only then", () => {
  const status = gateStatus(one());
  assert.deepEqual(status.outstanding, []);
  assert.equal(status.met, true);
  assert.match(status.established.join(" "), /Written by chat-k3-0711 in call req_88f1/);
  assert.match(status.established.join(" "), /2 of 2 tests had expectations fixed independently/);
});

/* ---------------------------------------------------------------------------------- the summary */

test("the one-line summary never rounds a partial state up", () => {
  assert.equal(summarise(one()), "Authored, reviewed, independently tested and used.");
  assert.match(summarise(one({ author: undefined })), /No recorded author/);
  assert.match(summarise(one({ tests: undefined })), /not qualified/);
  const selfChecked = summarise(one({
    tests: [{ name: "a", outcome: "passed", independent: false }],
    usedBy: [],
  }));
  assert.match(selfChecked, /1\/1 tests passed, 0 independently set/);
  assert.match(selfChecked, /unused/);
});

test("a malformed digest is dropped rather than shown as a hash", () => {
  // A truncated or invented digest cannot be compared against what was reviewed, and displaying one
  // that looks like a hash is worse than displaying none.
  assert.equal(one({ sourceSHA256: "abc123" }).sourceSHA256, null);
  assert.equal(one({ sourceSHA256: "A".repeat(64) }).sourceSHA256, null, "uppercase is not the recorded form");
  assert.equal(one().sourceSHA256, "a".repeat(64));
});

test("no capabilities at all is a statement, not an omission", () => {
  assert.deepEqual(readCapabilityRecords({ capabilities: [] }), []);
  assert.deepEqual(readCapabilityRecords({}), []);
  assert.deepEqual(readCapabilityRecords(null), []);
});

test("what a record leaves out is said to be unrecorded, never read as the worse or the better fact", () => {
  /*
   * Three omissions the verification pass found reading wrong: a test with no outcome was dropped, so
   * a record with an unknown result read "Authored, reviewed, independently tested and used"; an
   * omitted `usedBy` said "It has not been run in this case"; and an author with no `at` said "No author
   * is recorded".
   */
  const base = {
    capabilityID: "cap-1", label: "Porosity from density", need: "porosity",
    author: { model: "example-model", requestID: "req-1", at: "2026-09-01T00:00:00Z" },
    review: { reviewer: "morgan", changed: 0, at: "2026-09-02T00:00:00Z" },
    tests: [{ name: "known well", outcome: "passed", independent: true }],
    usedBy: ["call-5"],
    sourceSHA256: "a".repeat(64),
  };
  const [complete] = readCapabilityRecords({ capabilities: [base] });
  assert.equal(gateStatus(complete).met, true, "the complete record no longer meets the gate; this test proves nothing");

  const [unknownResult] = readCapabilityRecords({ capabilities: [{ ...base, tests: [...base.tests, { name: "edge case", independent: true }, null] }] });
  const unknown = gateStatus(unknownResult);
  assert.equal(unknown.met, false, "a test with no recorded outcome let the record meet the gate");
  assert.ok(unknown.outstanding.some((line) => /2 of 3 tests have no recorded outcome: edge case, an entry that is not a test/.test(line)),
    unknown.outstanding.join(" | "));
  assert.notEqual(summarise(unknownResult), "Authored, reviewed, independently tested and used.");

  const { usedBy: _gone, ...withoutUse } = base;
  const [notSaid] = readCapabilityRecords({ capabilities: [withoutUse] });
  assert.equal(notSaid.usedBy, null);
  assert.ok(gateStatus(notSaid).outstanding.includes("Nothing records whether it has been run in this case."));
  assert.ok(!gateStatus(notSaid).outstanding.some((line) => /has not been run/.test(line)));

  const [undated] = readCapabilityRecords({ capabilities: [{ ...base, author: { model: "example-model", requestID: "req-1" } }] });
  assert.notEqual(undated.author, null, "an author with no time was read as no author");
  const undatedStatus = gateStatus(undated);
  assert.ok(!undatedStatus.outstanding.some((line) => /No author is recorded/.test(line)));
  assert.ok(undatedStatus.established.some((line) => line === "Written by example-model in call req-1."));
  assert.ok(undatedStatus.outstanding.some((line) => /carries no time/.test(line)));
});
