import assert from "node:assert/strict";
import test from "node:test";

import {
  ALWAYS_ASKS, CHEAPEST, DEFAULT_APPROVAL_MODE, DEFAULT_MODEL_CHOICE, STANDABLE_TOOLS,
  availabilityFor, behaviourFor, decodeApprovalMode, decodeModelChoice, encodeModelChoice,
  resolvePolicy, routingFor, standPayloadFor,
} from "../dist/src/chat-policy.js";

/*
 * Who answers a conversation, and how much it asks before it acts.
 *
 * Both of these reach a daemon that can spend money and change files, so most of what is asserted
 * here is about refusing to do more than was asked: a malformed stored value must not travel onward
 * as a model name, and no approval mode may claim to skip an approval the daemon will insist on.
 */

/* ------------------------------------------------------------------------------ who answers */

test("the default is cheapest, and cheapest is a rule rather than a model", () => {
  assert.deepEqual(DEFAULT_MODEL_CHOICE, CHEAPEST);
  assert.deepEqual(routingFor(CHEAPEST), { route: "cheap" });
});

test("the stored spelling is the picker's own, not a second vocabulary", () => {
  /*
   * `cheap` / `fast` / `local-only` / a bare name are what #route-pick already puts on `chosenModel`
   * and what the submit path already turns into route, must_stay_local and model. A second spelling
   * would need a translation, and a missing case in that translation is precisely what sent `@fast`
   * out as `model=fast` for months.
   */
  assert.equal(encodeModelChoice(CHEAPEST), "cheap");
  assert.equal(encodeModelChoice({ kind: "fastest" }), "fast");
  assert.equal(encodeModelChoice({ kind: "local" }), "local-only");
  assert.equal(encodeModelChoice({ kind: "named", model: "open5" }), "open5");
});

test("locality travels as a constraint, never as a model name", () => {
  // Sending it as a name asks the daemon to run a model called "local-only".
  const local = routingFor({ kind: "local" });
  assert.deepEqual(local, { must_stay_local: true });
  assert.equal("model" in local, false);
});

test("a routing fragment omits keys rather than nulling them", () => {
  /*
   * The daemon spreads this into a payload and reads `route` and `model`. A key present with a null
   * value is not an absent key — and this payload has already lost three fields to being set on a
   * form and never read out, so an absent field must be genuinely absent.
   */
  const cheap = routingFor(CHEAPEST);
  assert.equal("model" in cheap, false);
  const named = routingFor({ kind: "named", model: "base3.8:27b-mlx" });
  assert.equal("route" in named, false);
  assert.equal(named.model, "base3.8:27b-mlx");
  assert.deepEqual(routingFor({ kind: "fastest" }), { route: "fast" });
});

test("a choice survives a round trip through storage", () => {
  for (const choice of [CHEAPEST, { kind: "fastest" }, { kind: "local" }, { kind: "named", model: "open5" }]) {
    assert.deepEqual(decodeModelChoice(encodeModelChoice(choice)), choice);
  }
});

test("a malformed stored value becomes the default, never a model name", () => {
  // The failure this prevents: a corrupted record passed through as `model: "<garbage>"`, which the
  // daemon then refuses — turning a storage problem into a run that will not start.
  for (const bad of [null, undefined, 42, {}, "", "   ", "-leading-dash", "has space", "a".repeat(200)]) {
    assert.deepEqual(decodeModelChoice(bad), DEFAULT_MODEL_CHOICE, `${JSON.stringify(bad)} fell through`);
  }
  // A plausible name is kept, because refusing real model names would make the picker useless.
  assert.deepEqual(decodeModelChoice("base3.8:27b-mlx"), { kind: "named", model: "base3.8:27b-mlx" });
});

/* --------------------------------------------------------------------------- how much it asks */

test("the default asks about everything", () => {
  assert.equal(DEFAULT_APPROVAL_MODE, "manual");
  const manual = behaviourFor("manual");
  assert.equal(manual.standAtStart, false);
  assert.equal(manual.standOnFirstRequest, false);
});

test("the three modes differ in when the grant is asked for, not in what it covers", () => {
  /*
   * The whole distinction. `auto` is asked once per run and then stops; `bypass` is never asked. Both
   * name the same tool, because the tool is the only thing a standing grant can narrow.
   */
  assert.deepEqual(
    [behaviourFor("auto").standOnFirstRequest, behaviourFor("auto").standAtStart],
    [true, false],
  );
  assert.deepEqual(
    [behaviourFor("bypass").standOnFirstRequest, behaviourFor("bypass").standAtStart],
    [false, true],
  );
});

test("no mode can stand anything but writing files", () => {
  // Mirrors the daemon, which refuses a grant for any tool whose effects include "external". If a
  // second tool ever becomes standable it becomes standable in both places or in neither.
  assert.deepEqual([...STANDABLE_TOOLS], ["write"]);
});

test("every mode says plainly that reaching outside the workspace still asks", () => {
  // "Bypass approvals" reads as bypass *all* approvals. Somebody who believes that leaves a run
  // unattended expecting it to finish, and it stops at the first subprocess.
  assert.match(ALWAYS_ASKS, /outside this workspace/);
  assert.match(ALWAYS_ASKS, /still recorded/);
  assert.match(behaviourFor("bypass").says, /outside the workspace still asks/);
  assert.match(behaviourFor("auto").says, /outside the workspace still asks/);
});

test("a grant is never sent with no run or no tools", () => {
  /*
   * Both are refused by the daemon — "Nothing is running" and "Say which tools to stop asking about"
   * — so producing either would turn a chosen setting into an error message.
   */
  assert.equal(standPayloadFor("bypass", "", "run-start"), null);
  assert.equal(standPayloadFor("bypass", "   ", "run-start"), null);
  assert.equal(standPayloadFor("manual", "run-1", "run-start"), null);
  assert.equal(standPayloadFor("manual", "run-1", "first-request"), null);

  // And it is asked for at exactly one moment, not both.
  assert.deepEqual(standPayloadFor("bypass", "run-1", "run-start"), { run_id: "run-1", tools: ["write"] });
  assert.equal(standPayloadFor("bypass", "run-1", "first-request"), null);
  assert.deepEqual(standPayloadFor("auto", "run-1", "first-request"), { run_id: "run-1", tools: ["write"] });
  assert.equal(standPayloadFor("auto", "run-1", "run-start"), null);
});

test("a mode needing a run is unavailable without one, and says why", () => {
  assert.equal(availabilityFor("manual", false).available, true, "asking every time needs nothing");
  const bypass = availabilityFor("bypass", false);
  assert.equal(bypass.available, false);
  assert.match(bypass.because, /next question/);
  assert.equal(availabilityFor("bypass", true).available, true);
});

test("an unrecognised mode is the cautious one", () => {
  for (const bad of [null, undefined, "off", "", 1, {}]) {
    assert.equal(decodeApprovalMode(bad), "manual", `${JSON.stringify(bad)} fell through`);
  }
});

/* ------------------------------------------------------------------------------- inheritance */

test("a conversation with no choice of its own follows the default, and says so", () => {
  const defaults = { model: CHEAPEST, approval: "manual" };
  const inherited = resolvePolicy({}, defaults);
  assert.deepEqual(inherited.model, CHEAPEST);
  assert.equal(inherited.modelInherited, true);
  assert.equal(inherited.approvalInherited, true);

  // Tracked rather than collapsed: a reader who cannot tell an inherited value from a chosen one
  // cannot predict what changing the default will move.
  const chosen = resolvePolicy({ model: "open5", approvalMode: "bypass" }, defaults);
  assert.deepEqual(chosen.model, { kind: "named", model: "open5" });
  assert.equal(chosen.approval, "bypass");
  assert.equal(chosen.modelInherited, false);
  assert.equal(chosen.approvalInherited, false);
});

test("a missing conversation resolves rather than throwing", () => {
  // The list can be read before a conversation is selected, and a control that throws there takes the
  // whole header down with it.
  const resolved = resolvePolicy(null, { model: CHEAPEST, approval: "auto" });
  assert.equal(resolved.approval, "auto");
  assert.equal(resolved.approvalInherited, true);
});

test("a conversation choosing the same value as the default is still a choice", () => {
  // It stops following the default, which matters the moment the default changes.
  const resolved = resolvePolicy({ approvalMode: "manual" }, { model: CHEAPEST, approval: "bypass" });
  assert.equal(resolved.approval, "manual");
  assert.equal(resolved.approvalInherited, false);
});
