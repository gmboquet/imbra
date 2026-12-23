import assert from "node:assert/strict";
import test from "node:test";

import { decodePreferences, PreferenceStore } from "../dist/src/preferences.js";
import { decodeServiceStatus } from "../dist/src/service-status.js";

test("preferences are allowlisted and health state fails closed", () => {
  const decoded = decodePreferences({
    lowBandwidth: true,
    locale: "x".repeat(100),
    apiKey: "secret",
    autoApprove: true,
  });
  assert.deepEqual(decoded, {
    lowBandwidth: true,
    reducedMotion: false,
    highContrast: false,
    language: "system",
    // The chat defaults are part of the allowlist now, and cheapest-and-ask is what an unwritten
    // preference file means.
    defaultModel: "cheap",
    defaultApprovalMode: "manual",
    defaultExecutionProfile: "",
  });
  /*
   * The point of the `autoApprove: true` above, which matters more now than when it was written.
   *
   * There is a real approval preference in this object today. A stored file that says `autoApprove`
   * is not saying anything this app reads, and it must not be allowed to become one by sitting next
   * to a key that is spelled almost the same — a preference file is not a place from which to
   * acquire a standing permission.
   */
  assert.equal(decoded.defaultApprovalMode, "manual");
  assert.equal("autoApprove" in decoded, false);
  assert.equal("apiKey" in decoded, false);

  // And a stored approval mode that is not one of the three is the cautious one, not the last one.
  assert.equal(decodePreferences({ defaultApprovalMode: "off" }).defaultApprovalMode, "manual");
  assert.equal(decodePreferences({ defaultApprovalMode: "bypass" }).defaultApprovalMode, "bypass");
  // A model preference that cannot be read becomes the default rather than travelling to the daemon.
  assert.equal(decodePreferences({ defaultModel: "has space" }).defaultModel, "cheap");
  assert.throws(() => decodeServiceStatus({ state: "fine", checked_at: "now" }));
});



test("execution profile preferences retain valid identifiers and reject malformed values", () => {
  assert.equal(decodePreferences({ defaultExecutionProfile: "local-research_2" }).defaultExecutionProfile, "local-research_2");
  for (const value of [null, 42, "../workspace", "has space", "UPPER", "a".repeat(65)]) {
    assert.equal(decodePreferences({ defaultExecutionProfile: value }).defaultExecutionProfile, "");
  }
});

test("unavailable preference storage falls back safely and a discarded write never reports success", () => {
  const store = new PreferenceStore({ getItem() { throw new Error("blocked"); }, setItem() {}, removeItem() {} });
  assert.equal(store.load().defaultApprovalMode, "manual");
  const readOnly = new PreferenceStore({ getItem: () => null, setItem() {}, removeItem() {} });
  assert.throws(() => readOnly.save({ ...readOnly.load(), language: "zh-Hans" }), /not stored/);
});
