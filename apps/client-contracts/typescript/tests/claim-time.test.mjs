import test from "node:test";
import assert from "node:assert/strict";
import { claimTimeOf, decodeClaimTime } from "../dist/index.js";

/*
 * The bi-temporal fields the daemon has always sent and no contract described.
 *
 * The failure this guards is not a crash. A client that cannot see valid time falls back to
 * `recorded_at`, draws an imported 2019 transcript at the moment it was imported, and looks
 * completely correct while being years wrong.
 */

const stated = {
  valid_from: "2024-03-03", valid_to: "2024-03-03", valid_basis: "stated",
  valid_evidence: "Field notes taken 3 March 2024", valid_ambiguous: false,
  valid_confidence: 0.92, valid_because: "The passage states the date.",
};

test("a claim's own time survives the round trip", () => {
  assert.deepEqual(decodeClaimTime(stated), stated);
});

test("an undated claim is a valid answer, not a decode failure", () => {
  // `none` is what an undated passage honestly reports. Refusing it would push every such claim
  // onto its recorded date, which is the exact conflation this contract exists to prevent.
  const undated = { ...stated, valid_from: null, valid_to: null, valid_basis: "none", valid_evidence: null, valid_confidence: null, valid_because: null };
  assert.equal(decodeClaimTime(undated).valid_basis, "none");
});

test("an open end is not the same as today", () => {
  // Nothing bounds it on that side. A renderer that reads null as `now` invents a fact.
  const open = { ...stated, valid_to: null };
  assert.equal(decodeClaimTime(open).valid_to, null);
});

test("an interval that runs backwards is refused", () => {
  // Not a wide interval — a broken one. A bar of negative width draws as nothing, and the claim
  // leaves the timeline without anything saying so.
  assert.throws(() => decodeClaimTime({ ...stated, valid_from: "2024-05-01", valid_to: "2024-03-03" }), /after/);
});

test("out-of-range confidence and unknown bases fail closed", () => {
  for (const change of [
    (v) => (v.valid_confidence = 1.4),
    (v) => (v.valid_confidence = -0.1),
    (v) => (v.valid_basis = "guessed"),
    (v) => (v.valid_ambiguous = "yes"),
    (v) => (v.invented_field = true),
  ]) {
    const value = structuredClone(stated);
    change(value);
    assert.throws(() => decodeClaimTime(value), `${JSON.stringify(value)} was accepted`);
  }
});

test("a claim from a daemon that never computed valid time reads as absent, not as undated", () => {
  /*
   * The distinction the whole store is built on. "Nobody looked" and "looked and found nothing"
   * are different facts, and collapsing them would report every pre-bitemporal claim as one whose
   * date was searched for and honestly not found.
   */
  assert.equal(claimTimeOf({ claim_id: "c1", statement: "older daemon" }), null);
  assert.equal(claimTimeOf(null), null);
  assert.equal(claimTimeOf(claimOf({ valid_basis: "none" })).valid_basis, "none");
});

/** A claim row as the daemon sends it, with the bi-temporal fields defaulted. */
function claimOf(over) {
  return { claim_id: "c1", statement: "s", ...{ valid_from: null, valid_to: null, valid_basis: "none", valid_evidence: null, valid_ambiguous: false, valid_confidence: null, valid_because: null }, ...over };
}

test("one corrupt date costs its own claim, not the whole list", () => {
  /*
   * The strict decoder is right to refuse a backwards interval. The reader a rendering path uses
   * must not: one throwing row blanks the pane, which reads as "the store is empty" — the most
   * misleading thing this codebase can show.
   */
  const broken = claimTimeOf(claimOf({ valid_basis: "stated", valid_from: "2024-05-01", valid_to: "2024-03-03" }));
  assert.equal(broken.valid_basis, "none", "a corrupt row should not vanish");
  assert.match(broken.valid_because, /could not be read/);

  // And it stays distinguishable from a claim that genuinely has no date.
  assert.equal(claimTimeOf(claimOf({})).valid_because, null);
});
