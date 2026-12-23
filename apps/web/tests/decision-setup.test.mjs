import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const {
  boundsProblem,
  describeBounds,
  contractStatus,
  decisionSetupPanel,
  mountDecisionSetup,
  readDecisionContract,
  readDecisionContracts,
  writeDecisionContract,
} = await import("../dist/src/panel-decision-setup.js");
const { SelectionBus } = await import("../dist/src/selection.js");

/*
 * The decision contract, and the clause that shapes the whole panel: no form demands every parameter
 * up front.
 *
 * A form that refuses to render until every box is filled makes somebody type a capital limit they
 * were never given, and that invented number then travels into the action comparison wearing the same
 * clothes as a real one. So a partly specified contract is valid here, and these tests are mostly
 * about the states in between: unset is not declined, not-assessed is not infeasible, and an action
 * ruled out with no recorded reason is a ruling nobody can check.
 */

const contract = (over = {}) => ({
  caseID: "penobscot",
  question: "Is the L-30 flank worth the next commitment?",
  targetArea: { name: "Penobscot L-30 flank", bbox: [44.2, -60.1, 44.5, -59.6], crs: "EPSG:4326" },
  decisionDate: "2026-10-15",
  actions: [
    { actionID: "commit", label: "Commit", feasible: true },
    { actionID: "survey", label: "Acquire 3D survey", feasible: false, because: "a four-month survey does not fit a two-week bid window" },
  ],
  capitalLimit: { amount: 12000000, currency: "USD" },
  successCriterion: "A commercial flow test within 18 months.",
  evidenceCutoff: "2026-09-01",
  assumptions: [{ text: "Rig day rate of 340,000 USD", acceptedBy: "gb", at: "2026-09-05", basis: "day rate" }],
  savedAt: "2026-09-08T10:00:00Z",
  ...over,
});
const one = (over = {}) => readDecisionContract(contract(over));

function textOf(node) {
  if (!node || typeof node !== "object") return "";
  const own = typeof node.textContent === "string" ? node.textContent : "";
  return [own, ...(node.children ?? [])?.map(textOf)].join(" ");
}

function mount(raw = contract(), params = {}) {
  const body = document.createElement("div");
  const saved = [];
  const revealed = [];
  const context = {
    instanceID: "decision-under-test",
    params,
    run: null,
    bus: new SelectionBus(),
    setParams(next) { saved.push(next); },
    reveal(type, p) { revealed.push({ type, params: p }); },
  };
  const handle = mountDecisionSetup(body, raw === null ? null : readDecisionContract(raw), context);
  return { body, handle, saved, revealed, context };
}

/*
 * What the panel persisted for a case, read the way the panel reads it back.
 *
 * These tests read `saved[0].decisionContract`, the single slot every case used to share. That slot was
 * the defect — editing a second case overwrote the first — so edits now live under their own case.
 * Reading through this keeps the tests about the behaviour, "an edit persists and reads back", rather
 * than about which key holds it.
 */
const persistedFor = (saved, caseID = "penobscot") =>
  readDecisionContract(saved.at(-1)?.decisionContracts?.[caseID] ?? null);

/* ---------------------------------------------------------------------------------- the reading */

test("a contract with nothing but a case and a question is a contract", () => {
  /*
   * The clause the acceptance row turns on. If this returned null the panel would refuse to render
   * until somebody invented five more values, which is the failure the requirement exists to prevent.
   */
  const bare = readDecisionContract({ caseID: "cobalt", question: "Where next?" });
  assert.notEqual(bare, null);
  assert.equal(bare.caseID, "cobalt");
  assert.equal(bare.targetArea.state, "unset");
  assert.equal(bare.capitalLimit.state, "unset");
  assert.equal(bare.actions, null);
  assert.equal(bare.assumptions, null);
});

test("a document with no case at all is not a contract", () => {
  assert.equal(readDecisionContract({}), null);
  assert.equal(readDecisionContract(null), null);
  assert.equal(readDecisionContract("penobscot"), null);
});

test("a full contract reads back whole", () => {
  const read = one();
  assert.equal(read.targetArea.state, "set");
  assert.deepEqual(read.targetArea.value.bbox, [44.2, -60.1, 44.5, -59.6]);
  assert.equal(read.capitalLimit.value.amount, 12000000);
  assert.equal(read.actions.length, 2);
  assert.equal(read.assumptions.length, 1);
});

/* ------------------------------------------------------------- the distinctions that must not collapse */

test("unset and deliberately-left-out are different states", () => {
  /*
   * A blank capital limit because nobody has been told the budget, and a blank one because this
   * decision is explicitly not capital-constrained, are different facts about the case. A single "—"
   * renders them identically and a single "incomplete" badge counts them the same.
   */
  const unset = one({ capitalLimit: undefined });
  const declined = one({ capitalLimit: { declined: "this decision is not capital-constrained" } });

  assert.equal(unset.capitalLimit.state, "unset");
  assert.equal(declined.capitalLimit.state, "declined");
  assert.match(contractStatus(unset).outstanding.join(" "), /No capital limit is set/);
  assert.equal(contractStatus(declined).outstanding.join(" ").includes("No capital limit"), false);
  assert.match(contractStatus(declined).declined.join(" "), /not capital-constrained/);
});

test("a declination with no reason is not a decision, so it falls back to unset", () => {
  // "We are deliberately not setting this" without a why is a blank with a confident tone, and it
  // would otherwise vanish from the outstanding list on nobody's authority.
  const read = one({ successCriterion: { declined: "" } });
  assert.equal(read.successCriterion.state, "unset");
  assert.match(contractStatus(read).outstanding.join(" "), /No success criterion is set/);
});

test("no actions listed and no actions existing are different answers", () => {
  assert.equal(one({ actions: undefined }).actions, null);
  assert.deepEqual(one({ actions: [] }).actions, []);
  assert.match(
    contractStatus(one({ actions: undefined })).outstanding.join(" "),
    /Nobody has enumerated them/,
  );
  assert.match(
    contractStatus(one({ actions: [] })).outstanding.join(" "),
    /enumerated and there are none/,
  );
});

test("an action nobody assessed is not an action that was ruled out", () => {
  const read = one({ actions: [{ actionID: "farm-out", label: "Farm out" }] });
  assert.equal(read.actions[0].feasible, null);
  assert.match(contractStatus(read).outstanding.join(" "), /Unassessed is not infeasible/);
});

test("an action ruled out with no recorded reason is named as uncheckable", () => {
  /*
   * The narrowed list is what the rest of the case argues over, so every removal from it is doing
   * work. "A four-month survey does not fit a two-week bid window" is a constraint a reader can check
   * and revisit if the window moves; a blank is a choice nobody can audit.
   */
  const read = one({ actions: [{ actionID: "survey", label: "Acquire 3D survey", feasible: false }] });
  const status = contractStatus(read);
  assert.equal(status.complete, false);
  assert.match(
    status.outstanding.join(" "),
    /No reason is recorded for 1 ruled-out action, so the ruling cannot be checked: Acquire 3D survey/,
  );
});

test("an action ruled out with a reason is established, not outstanding", () => {
  const status = contractStatus(one());
  assert.match(status.established.join(" "), /2 actions listed: 1 feasible, 1 ruled out/);
  assert.equal(status.outstanding.join(" ").includes("cannot be checked"), false);
});

test("no assumptions recorded and none accepted are different answers", () => {
  assert.equal(one({ assumptions: undefined }).assumptions, null);
  assert.match(contractStatus(one({ assumptions: undefined })).outstanding.join(" "), /Nobody looked/);
  assert.match(
    contractStatus(one({ assumptions: [] })).established.join(" "),
    /Checked for accepted assumptions, and this contract carries none/,
  );
});

test("an assumption nobody accepted does not read as an agreed one", () => {
  const read = one({ assumptions: [{ text: "Oil price of 70 USD/bbl" }] });
  assert.equal(read.assumptions[0].acceptedBy, null);
  assert.match(contractStatus(read).outstanding.join(" "), /No approver is recorded for 1 assumption, so nothing here says it was agreed/);
});

/* ------------------------------------------------------------------------------------- the bounds */

test("four numbers with no frame are not a place", () => {
  // The same refusal `map-layers.ts` makes: a box in an unstated projection can be plotted anywhere,
  // and a target area in the wrong place is worse than one with no box at all.
  const read = one({ targetArea: { name: "L-30 flank", bbox: [44.2, -60.1, 44.5, -59.6] } });
  assert.equal(read.targetArea.state, "set");
  assert.equal(read.targetArea.value.bbox, null);
  assert.equal(read.targetArea.value.name, "L-30 flank");
});

test("a box says which number is which edge", () => {
  /*
   * Four bare numbers invite the reader to assume the order they last saw somewhere else, which is how
   * a box gets transcribed into another tool transposed.
   */
  assert.equal(describeBounds([44.2, -60.1, 44.5, -59.6], "EPSG:4326"), "south 44.2, west -60.1, north 44.5, east -59.6, in EPSG:4326");
  assert.match(describeBounds([44.2, -60.1, 44.5, -59.6], null), /in an unstated frame$/);
  // A letter after a signed value reads as the hemisphere: "-34.1 S, 18.45 W" says north and west.
  assert.doesNotMatch(describeBounds([-34.1, 18.45, -33.95, 18.7], "EPSG:4326"), /\d [SWNE]\b/);
});

test("a box across the 180° meridian is a box, and swapped edges are still refused", () => {
  // Amchitka Pass: from 178.5 east across the meridian to −178.
  const amchitka = [50.5, 178.5, 52.5, -178];
  assert.equal(boundsProblem(amchitka), null, "a real box across the meridian could not be entered");
  assert.match(describeBounds(amchitka, "EPSG:4326"), /crossing the 180° meridian/);
  const read = one({ targetArea: { name: "Amchitka Pass", bbox: amchitka, crs: "EPSG:4326" } });
  assert.deepEqual(read.targetArea.value.bbox, amchitka, "and one read from a record was dropped");
  assert.match(boundsProblem([44.2, -59.6, 44.5, -60.1]), /swapped edges/);
  assert.match(boundsProblem([44.2, 10, 44.5, 10]), /no width/);
});

test("an inverted or out-of-range box is refused with the reason", () => {
  assert.equal(boundsProblem([44.2, -60.1, 44.5, -59.6]), null);
  assert.match(boundsProblem([44.5, -60.1, 44.2, -59.6]), /south bound must be below/);
  assert.match(boundsProblem([-91, -60.1, 44.5, -59.6]), /Latitudes must lie/);
  assert.match(boundsProblem([44.2, -181, 44.5, -59.6]), /Longitudes must lie/);
  // And a bad box does not sneak in through the reader: the name survives, the box does not.
  const read = one({ targetArea: { name: "L-30 flank", bbox: [44.5, -60.1, 44.2, -59.6], crs: "EPSG:4326" } });
  assert.equal(read.targetArea.value.bbox, null);
});

/* ---------------------------------------------------------------------------------- the round trip */

test("a contract written and read back keeps which parts are unset", () => {
  /*
   * "Validated contract persists" is the acceptance clause. Serialising an unset field as an empty
   * string would quietly convert "nobody has decided" into "decided to be nothing" on every save.
   */
  const before = one({ capitalLimit: undefined, evidenceCutoff: { declined: "the case has no cutoff" }, actions: [] });
  const after = readDecisionContract(writeDecisionContract(before));
  assert.equal(after.capitalLimit.state, "unset");
  assert.equal(after.evidenceCutoff.state, "declined");
  assert.equal(after.evidenceCutoff.because, "the case has no cutoff");
  assert.deepEqual(after.actions, []);
  assert.deepEqual(contractStatus(after).outstanding, contractStatus(before).outstanding);
});

test("many cases are read for the picker, and one is read alone", () => {
  const many = readDecisionContracts({ decisionCases: [contract(), contract({ caseID: "sable" })] });
  assert.deepEqual(many.map((c) => c.caseID), ["penobscot", "sable"]);
  assert.deepEqual(readDecisionContracts({ decisionContract: contract() }).map((c) => c.caseID), ["penobscot"]);
  assert.deepEqual(readDecisionContracts({}), []);
});

/* -------------------------------------------------------------------------------------- the panel */

test("no contract at all says nobody wrote one, rather than opening a blank form", () => {
  const { body, handle } = mount(null);
  assert.match(textOf(body), /nobody has written one/);
  assert.equal(textOf(body).includes("Apply bounds"), false);
  assert.equal(handle.subtitle(), "no contract");
});

test("a partly specified contract renders and lists what is still open", () => {
  const { body } = mount({ caseID: "cobalt", question: "Where next?" });
  const shown = textOf(body);
  assert.match(shown, /usable as it stands/);
  assert.match(shown, /No capital limit is set/);
  assert.match(shown, /Nobody has enumerated the actions/);
  // And it still offers the editors, rather than refusing until the form is full.
  assert.notEqual(body.querySelector(".decision-bounds-grid"), null);
});

test("an infeasible action's control is disabled and says why on the same line", () => {
  /*
   * A greyed-out control with no explanation is read as a bug, and the reader's next move is to look
   * for the thing they did wrong. The reason an action is unavailable is part of the decision.
   */
  const { body } = mount();
  const rows = body.querySelectorAll(".decision-action");
  assert.equal(rows.length, 2);
  const [commit, survey] = rows;
  assert.notEqual(commit.querySelector(".decision-carry").disabled, true);
  assert.equal(survey.querySelector(".decision-carry").disabled, true);
  assert.equal(survey.querySelector(".decision-carry").getAttribute("aria-disabled"), "true");
  assert.match(textOf(survey), /four-month survey does not fit a two-week bid window/);
});

test("an action ruled out with no reason still says so where the control is", () => {
  const { body } = mount(contract({ actions: [{ actionID: "survey", label: "Acquire 3D survey", feasible: false }] }));
  assert.match(textOf(body.querySelector(".decision-action")), /no recorded reason, so the ruling cannot be checked/);
});

test("an unassessed action is chipped apart from a ruled-out one", () => {
  const { body } = mount(contract({ actions: [{ actionID: "farm-out", label: "Farm out" }] }));
  const row = body.querySelector(".decision-action");
  assert.match(textOf(row), /NOT ASSESSED/);
  assert.match(textOf(row), /Not assessed, so it cannot be compared yet. This is not a refusal/);
  assert.equal(textOf(row).includes("RULED OUT"), false);
});

test("a feasible action carries into the comparison panel", () => {
  const { body, revealed } = mount();
  body.querySelectorAll(".decision-action")[0].querySelector(".decision-carry").dispatch("click");
  assert.deepEqual(revealed, [{ type: "action-comparison", params: { actionID: "commit" } }]);
});

test("applying bounds validates first, and a bad box is refused out loud", () => {
  const { body, saved } = mount();
  const inputs = body.querySelector(".decision-bounds-grid").querySelectorAll("input");
  inputs[0].value = "45.0"; // south above north
  inputs[1].value = "-60.1";
  inputs[2].value = "44.5";
  inputs[3].value = "-59.6";
  inputs[4].value = "EPSG:4326";
  body.querySelector(".decision-apply").dispatch("click");
  assert.equal(saved.length, 0, "nothing may persist from a box that is not a box");
  assert.match(textOf(body.querySelector(".decision-error")), /south bound must be below the north bound/);
});

test("applying bounds with no frame is refused, and says why", () => {
  const { body, saved } = mount();
  const inputs = body.querySelector(".decision-bounds-grid").querySelectorAll("input");
  inputs[4].value = "";
  body.querySelector(".decision-apply").dispatch("click");
  assert.equal(saved.length, 0);
  assert.match(textOf(body.querySelector(".decision-error")), /four numbers with no frame are not a place/);
});

test("a good bounds edit persists a contract that reads back", () => {
  const { body, saved } = mount();
  const inputs = body.querySelector(".decision-bounds-grid").querySelectorAll("input");
  inputs[0].value = "43.9";
  inputs[1].value = "-60.4";
  inputs[2].value = "44.4";
  inputs[3].value = "-59.9";
  inputs[4].value = "EPSG:4326";
  body.querySelector(".decision-apply").dispatch("click");
  assert.equal(saved.length, 1);
  const persisted = persistedFor(saved);
  assert.deepEqual(persisted.targetArea.value.bbox, [43.9, -60.4, 44.4, -59.9]);
  assert.notEqual(persisted.savedAt, null, "a saved contract records that it was saved");
});

test("clearing bounds takes two presses and says what clearing means", () => {
  /*
   * Two presses on the same button rather than a dialog: a Tauri webview implements no `WKUIDelegate`,
   * so `confirm` there returns without asking anybody anything and the guard is no guard at all.
   */
  const { body, saved } = mount();
  assert.match(textOf(body), /not the same as deciding the case has no area/);
  body.querySelector(".decision-clear").dispatch("click");
  assert.equal(saved.length, 0, "the first press must not destroy anything");
  assert.match(textOf(body.querySelector(".decision-clear")), /Press again to clear/);
  body.querySelector(".decision-clear").dispatch("click");
  assert.equal(saved.length, 1);
  assert.equal(persistedFor(saved).targetArea.state, "unset");
  // And once there is nothing to clear the control is gone, rather than sitting there doing nothing.
  assert.equal(body.querySelector(".decision-clear"), null);
});

test("removing an assumption takes two presses", () => {
  const { body, saved } = mount();
  body.querySelector(".decision-remove").dispatch("click");
  assert.equal(saved.length, 0);
  assert.match(textOf(body.querySelector(".decision-remove")), /Press again to remove/);
  body.querySelector(".decision-remove").dispatch("click");
  assert.deepEqual(persistedFor(saved).assumptions, []);
});

test("an assumption accepted here records no approver, and the panel says so", () => {
  // Stamping the case owner's name on an assumption they did not accept would manufacture exactly
  // the agreement the field exists to record.
  const { body, saved } = mount(contract({ assumptions: [] }));
  const input = body.querySelector(".decision-add").querySelector("input");
  input.value = "Oil price of 70 USD/bbl";
  body.querySelector(".decision-accept").dispatch("click");
  const persisted = persistedFor(saved);
  assert.equal(persisted.assumptions.length, 1);
  assert.equal(persisted.assumptions[0].acceptedBy, null);
  assert.match(textOf(body), /nobody is recorded as having accepted this/);
});

test("the chip counting what is open is not written PARTs", () => {
  // `count` appends a lowercase "s", which an uppercase chip has to override. Only visible on screen.
  const { body } = mount(contract({ capitalLimit: undefined, evidenceCutoff: undefined }));
  assert.match(textOf(body), /2 PARTS STILL OPEN/);
  assert.match(textOf(mount(contract({ capitalLimit: undefined })).body), /1 PART STILL OPEN/);
});

test("an unsaved contract is chipped as unsaved", () => {
  const { body } = mount(contract({ savedAt: undefined }));
  assert.match(textOf(body), /UNSAVED/);
  assert.match(textOf(body), /never been saved, so nothing has persisted it/);
});

test("a region selected elsewhere is offered into the boxes, not applied", () => {
  const { body, handle, saved } = mount();
  handle.react({ kind: "region", bbox: [10, 20, 30, 40], crs: "EPSG:4326" }, "map");
  const inputs = body.querySelector(".decision-bounds-grid").querySelectorAll("input");
  assert.deepEqual(inputs.slice(0, 4).map((i) => i.value), ["10", "20", "30", "40"]);
  assert.equal(saved.length, 0, "following a link must not silently change the contract");
});

test("offered bounds say which evidence revision they were read under", () => {
  /*
   * A target area is checked against evidence, so the revision belongs beside the numbers. Without
   * it, bounds checked against D0 and bounds checked against D0+D1 are adopted as the same four
   * numbers and the decision reads as though either had been verified.
   */
  const { body, handle } = mount();
  handle.react({
    kind: "region", bbox: [10, 20, 30, 40], crs: "EPSG:4326",
    source: { artifactID: "case-7", revision: "D0+D1", through: ["OGC longitude-first to latitude-first"] },
  }, "case-bar");
  const note = body.querySelector(".decision-bounds-origin");
  assert.match(textOf(note), /came from the workspace selection/);
  assert.match(textOf(note), /Selected at D0\+D1/);
  // The conversions ride on the title, where a reader checking a suspicious extent can find them.
  assert.match(note.getAttribute("title"), /longitude-first/);
});

test("offered bounds with no stated revision say that, rather than reading as current", () => {
  const { body, handle } = mount();
  handle.react({ kind: "region", bbox: [10, 20, 30, 40], crs: "EPSG:4326" }, "map");
  const note = body.querySelector(".decision-bounds-origin");
  assert.match(textOf(note), /stated no evidence revision/);
  assert.doesNotMatch(textOf(note), /Selected at/);
});

test("the panel definition is what the dock expects", () => {
  assert.equal(decisionSetupPanel.type, "decision-setup");
  assert.equal(decisionSetupPanel.name, "Decision setup");
  assert.deepEqual(decisionSetupPanel.expresses, ["region"]);
  const body = document.createElement("div");
  const handle = decisionSetupPanel.mount(body, {
    instanceID: "d", params: { decisionContract: contract() }, run: null,
    bus: new SelectionBus(), setParams() {}, reveal() {},
  });
  assert.match(handle.subtitle(), /penobscot/);
  assert.match(handle.compact(), /Decision contract for penobscot/);
});

test("no browser dialog is used anywhere in this module", () => {
  // `window.prompt`, `confirm` and `alert` are silent no-ops in a Tauri webview, which implements no
  // WKUIDelegate. A destructive action guarded by one is a destructive action guarded by nothing.
  const source = readFileSync(new URL("../dist/src/panel-decision-setup.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\b(?:window\.)?(?:prompt|confirm|alert)\s*\(/);
});

/* ------------------------------------------------------------------------- edits across several cases */

/*
 * A workspace with more than one case, edited in more than one.
 *
 * Edits were written to one `decisionContract` slot every case shared, so editing bravo and then alpha
 * stored alpha and discarded bravo's edit. And a case switch reopened the copy captured when the panel
 * mounted, so editing bravo, switching to alpha and back showed bravo without the edit — and the next
 * edit then wrote over the one that had been saved.
 */
function workspace() {
  const body = document.createElement("div");
  let params = {};
  const context = {
    instanceID: "decision-cases",
    get params() { return params; },
    run: { decisionCases: [contract({ caseID: "alpha", assumptions: [] }), contract({ caseID: "bravo", assumptions: [] })] },
    bus: new SelectionBus(),
    setParams(next) { params = next; },
    reveal() {},
  };
  const handle = decisionSetupPanel.mount(body, context);
  return { body, handle, context, stored: () => params };
}
const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const pressCase = (body, caseID) => {
  const button = every(body).find((n) => n.tagName === "button" && n.className === "decision-case" && n.textContent === caseID);
  assert.ok(button, `no case button for ${caseID}`);
  for (const run of button.listeners.get("click") ?? []) run({});
};
const accept = (body, words) => {
  const entry = every(body).find((n) => n.className === "decision-add");
  const input = every(entry).find((n) => n.tagName === "input");
  const button = every(entry).find((n) => n.tagName === "button");
  input.value = words;
  for (const run of button.listeners.get("click") ?? []) run({});
};
const assumptionsOf = (params, caseID) => {
  const map = params.decisionContracts ?? {};
  const read = map[caseID] === undefined ? null : readDecisionContract(map[caseID]);
  return read === null ? [] : (read.assumptions ?? []).map((a) => a.text);
};

test("an edit to one case survives an edit to another", () => {
  const { body, stored } = workspace();
  pressCase(body, "bravo");
  accept(body, "first at bravo");
  pressCase(body, "alpha");
  accept(body, "first at alpha");
  assert.deepEqual(assumptionsOf(stored(), "bravo"), ["first at bravo"], "bravo's edit was discarded by alpha's");
  assert.deepEqual(assumptionsOf(stored(), "alpha"), ["first at alpha"]);
});

test("switching away from a case and back keeps the edit made to it", () => {
  const { body, stored } = workspace();
  pressCase(body, "bravo");
  accept(body, "first at bravo");
  pressCase(body, "alpha");
  pressCase(body, "bravo");
  accept(body, "second at bravo");
  assert.deepEqual(assumptionsOf(stored(), "bravo"), ["first at bravo", "second at bravo"],
    "switching back reopened bravo as it was at mount, and the next edit wrote over the saved one");
});
