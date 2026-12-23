import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { readCaseState, mountCaseBar, ABSENCE_LABEL } = await import("../dist/src/case-bar.js");
const { SelectionBus } = await import("../dist/src/selection.js");

/*
 * The case bar, checked where a reader would be misled.
 *
 * Almost every test here is about a field that is *not* set, because that is the only part of this
 * strip that can lie. A question that is present renders as itself and there is nothing to get wrong;
 * a question that is missing can be rendered four different ways, three of which are false, and the
 * bar is the first thing anybody reads before believing the rest of the screen.
 */

/** Every string anywhere under a node, so a test can ask what a reader would see. */
function textOf(node) {
  if (!node || typeof node !== "object") return "";
  const own = typeof node.textContent === "string" ? node.textContent : "";
  return [own, ...(node.children ?? []).map(textOf)].join(" ");
}

function mount(state, options = {}) {
  const host = document.createElement("div");
  const bus = options.bus ?? new SelectionBus();
  const published = [];
  bus.subscribe((selection, origin) => published.push({ selection, origin }));
  const handle = mountCaseBar(host, state, {
    instanceID: "case-bar-under-test",
    params: {},
    run: options.run ?? null,
    bus,
    setParams() {},
    reveal() {},
  });
  return { host, handle, bus, published, text: () => textOf(host) };
}

const fieldText = (host, className) => textOf(host.querySelector(`.${className}`));

const record = (over = {}) => ({
  caseID: "case-7",
  question: "Does the Longmaxi shale thin north of the fault?",
  studyArea: { label: "Weiyuan block", bbox: [104.1, 29.2, 105.0, 29.9], crs: "EPSG:4326" },
  evidenceRevision: ["D0", "D1"],
  execution: "running",
  scenarios: [{ scenarioID: "base", label: "Base case" }, { scenarioID: "high", label: "High case" }],
  scenario: "base",
  ...over,
});

/* ------------------------------------------------------------------------------- no case at all */

test("null means there is no case, and never means a case with nothing in it", () => {
  /*
   * The distinction the whole reader depends on. "No case is loaded" sends somebody to open one;
   * "this case has no question" sends them to fill one in. Returning null for a case that exists and
   * is empty would send every reader to the wrong place.
   */
  assert.equal(readCaseState(null), null);
  assert.equal(readCaseState("a case"), null);
  assert.equal(readCaseState({}), null, "an object describing no case is no case");

  const sparse = readCaseState({ question: "" });
  assert.notEqual(sparse, null, "a case with one blank field is still a case");
  assert.equal(sparse.question.known, false);
});

test("a bar with no case says so instead of rendering empty chips", () => {
  const bar = mount(null);
  assert.match(bar.text(), /No case is loaded/);
  assert.equal(bar.host.querySelectorAll(".case-bar-field").length, 0, "no field may be drawn blank");
  assert.equal(bar.host.querySelectorAll(".case-bar-absence").length, 0);
});

test("a case is read through its wrapper or on its own", () => {
  assert.equal(readCaseState({ case: record() }).caseID, "case-7");
  assert.equal(readCaseState(record()).caseID, "case-7");
});

test("an unnamed case says it is unidentified rather than sharing a blank id", () => {
  // Two unnamed cases with "" for an id are the same case as far as anything keyed on it is
  // concerned, which is how one case's bookmark comes to point at another.
  assert.equal(readCaseState({ execution: "queued" }).caseID, "unidentified case");
  assert.equal(readCaseState({ question: "Where is the pinch-out?" }).caseID, "Where is the pinch-out?");
});

/* ----------------------------------------------------------------- the four kinds of not-known */

test("not set and set to nothing are different findings", () => {
  /*
   * The single requirement this file exists for. A record that never carried a question and a record
   * that carries a blank one are different states of the work: nobody has written the question yet,
   * versus somebody opened the field and left it. A bar that renders both as an empty slot has
   * deleted the difference.
   */
  const never = readCaseState({ execution: "queued" }).question;
  const blank = readCaseState({ question: "   " }).question;
  assert.equal(never.known, false);
  assert.equal(blank.known, false);
  assert.notEqual(never.absence, blank.absence);
  assert.equal(never.absence, "unrecorded");
  assert.equal(blank.absence, "empty");
  assert.notEqual(ABSENCE_LABEL[never.absence], ABSENCE_LABEL[blank.absence]);
});

test("an absent field is only ever absent because the record said so", () => {
  // "not done" is a decision somebody recorded. Inferring it from a missing key would put a decision
  // on screen that nobody made.
  assert.equal(readCaseState({ question: "absent" }).question.absence, "not-done");
  assert.equal(readCaseState({ question: null }).question.absence, "unrecorded");
  assert.equal(readCaseState({ scenario: "absent", scenarios: [] }).scenario.absence, "not-done");
});

test("not found is kept apart from not there", () => {
  /*
   * 未检索到 must never be written as 没有. A search that failed is a fact about the search; it leaves
   * open that the thing exists and somebody else can find it.
   */
  const state = readCaseState({
    studyArea: { state: "not-found", why: "the area index has no entry for WY-3" },
  });
  assert.equal(state.studyArea.absence, "not-found");
  assert.equal(state.studyArea.note, "the area index has no entry for WY-3");
  assert.match(ABSENCE_LABEL["not-found"], /NOT FOUND/);
  assert.notEqual(ABSENCE_LABEL["not-found"], ABSENCE_LABEL["empty"]);
});

test("the four absences carry four different words on screen", () => {
  const words = new Set(Object.values(ABSENCE_LABEL));
  assert.equal(words.size, 4, "collapsing any two of them is the failure this bar prevents");
});

test("no absence chip appears without the sentence that explains it", () => {
  // A chip alone reads as decoration. The reason is what tells a reader whether to go and look, go
  // and fill it in, or accept it as recorded.
  const bar = mount(
    readCaseState({
      question: "",
      studyArea: null,
      evidenceRevision: [],
      execution: { state: "absent", why: "this case is a desk study" },
      scenarios: [],
    }),
  );
  // Every one of the eight fields is missing, and every one is still named, on the line for its kind of absence.
  const named = bar.host.querySelectorAll(".case-bar-missing-name").map((name) => textOf(name).trim());
  for (const expected of ["question", "study area", "evidence", "outputs", "may do", "waiting on", "execution", "scenario"]) {
    assert.ok(named.some((name) => name.startsWith(expected)), `${expected} is missing and not named`);
  }
  const lines = bar.host.querySelectorAll(".case-bar-missing");
  assert.equal(bar.host.querySelectorAll(".case-bar-absence").length, lines.length, "one chip per kind of absence");
  for (const line of lines) {
    const why = line.querySelector(".case-bar-why");
    assert.notEqual(why, null, `${textOf(line)} has a chip and no reason`);
    assert.ok(textOf(why).trim().length > 10, `the reason on ${textOf(line)} is not a sentence`);
  }
  // A reason the record gave for a decision is written out, not left to a tooltip.
  assert.match(bar.text(), /execution — this case is a desk study/);
});

/* ------------------------------------------------------------------------------- the study area */

test("an extent with no CRS is four numbers, and the control says so rather than greying out", () => {
  /*
   * A disabled control with no explanation is indistinguishable from a broken one, and the reader's
   * next move depends entirely on which it is. Here it is neither: the extent is real and cannot be
   * placed, and the sentence next to the button is the whole difference.
   */
  const bar = mount(readCaseState({ studyArea: { label: "Weiyuan block", bbox: [104, 29, 105, 30] } }));
  const button = bar.host.querySelector(".case-bar-area-link");
  assert.equal(button.disabled, true);
  assert.match(fieldText(bar.host, "case-bar-area"), /no CRS/);
  assert.match(fieldText(bar.host, "case-bar-area"), /not yet a place/);
  assert.equal(bar.published.length, 0);
});

test("an area with no extent says there is nothing to send, not that there is no area", () => {
  const bar = mount(readCaseState({ studyArea: { label: "Weiyuan block" } }));
  const area = fieldText(bar.host, "case-bar-area");
  assert.match(area, /Weiyuan block/, "the area is named and stays named");
  assert.match(area, /no extent was recorded/);
  assert.equal(bar.host.querySelector(".case-bar-area-link").disabled, true);
});

test("a placeable area publishes the extent it displays, in the bus's axis order", () => {
  /*
   * The record carries the daemon's study area, which is OGC order — longitude first. The selection
   * bus is latitude first, as the Selection type states and as the map brush, the grid brush, the
   * decision setup and the coverage matrix all assume.
   *
   * This asserted the box was republished unchanged, which is what the code did and was the bug:
   * every other publisher fills the bus latitude-first, so a study area arriving longitude-first was
   * transposed on the way out. Nothing downstream can catch that — swapping the axes of a rectangle
   * gives another valid rectangle — so the decision panel refused a good area for having a latitude
   * of 104, and a support query would have answered about the wrong hemisphere without a word.
   */
  const bar = mount(readCaseState(record()));
  const button = bar.host.querySelector(".case-bar-area-link");
  assert.notEqual(button.disabled, true);
  button.dispatch("click");
  assert.deepEqual(bar.published[0].selection, {
    kind: "region",
    bbox: [29.2, 104.1, 29.9, 105.0],
    crs: "EPSG:4326",
    /*
     * The extent travels with the evidence it was read under and the conversion applied to it.
     *
     * Four numbers alone are a place, not a reading of one: a target area adopted into a decision
     * under D0 and the same box under D0+D1 are the same numbers and two different scientific
     * statements. The conversion is named here for the reason the axis order is asserted above — a
     * transposed box is still a valid box, so the swap has to be visible to be checkable.
     */
    source: {
      artifactID: "case-7",
      revision: "D0+D1",
      through: ["study area as recorded", "OGC longitude-first to latitude-first"],
    },
  });
  assert.equal(bar.published[0].origin, "case-bar-under-test");
});

test("an extent read under no stated revision says so rather than looking current", () => {
  /*
   * The failure being avoided: a selection with no revision reading as one taken at the current
   * revision. Unstated and "D0+D1" are different things to adopt into a decision, and only one of
   * them was checked against anything.
   */
  const bar = mount(readCaseState({ ...record(), evidenceRevision: undefined }));
  bar.host.querySelector(".case-bar-area-link").dispatch("click");
  assert.equal(bar.published[0].selection.source.revision, null);
  assert.equal(bar.published[0].selection.source.artifactID, "case-7");
});

test("an area with an extent and no name is not given one", () => {
  const state = readCaseState({ studyArea: { bbox: [1, 2, 3, 4], crs: "EPSG:4326" } });
  assert.equal(state.studyArea.value.label, null);
  const bar = mount(state);
  assert.match(fieldText(bar.host, "case-bar-area"), /extent only, never named/);
});

test("a study area with neither a name nor an extent was still written by somebody", () => {
  const state = readCaseState({ studyArea: { crs: "EPSG:4326" } });
  assert.equal(state.studyArea.absence, "empty", "the field exists; it is not unrecorded");
});

/* -------------------------------------------------------------------------- the evidence revision */

test("the revision label is written from the deltas rather than copied", () => {
  const state = readCaseState({ evidenceRevision: ["D0", "D1"] });
  assert.equal(state.evidenceRevision.value.label, "D0+D1");
  assert.deepEqual(state.evidenceRevision.value.deltas, ["D0", "D1"]);
});

test("a revision written as a string keeps its parts", () => {
  const state = readCaseState({ evidenceRevision: "D0+D1+D2" });
  assert.deepEqual(state.evidenceRevision.value.deltas, ["D0", "D1", "D2"]);
  assert.equal(state.evidenceRevision.value.label, "D0+D1+D2");
});

test("an empty delta list is a compiled list, not a missing one", () => {
  const compiled = readCaseState({ evidenceRevision: [] }).evidenceRevision;
  const absent = readCaseState({ question: "x" }).evidenceRevision;
  assert.equal(compiled.absence, "empty");
  assert.equal(absent.absence, "unrecorded");
  assert.match(compiled.note, /the list is empty/);
});

/* ------------------------------------------------------------------------------ the execution state */

test("a state this bar does not know is shown as written, never as the nearest one it does", () => {
  /*
   * The failure being avoided: a case reported `AWAITING_REVIEW` appearing as "running", which is how
   * a case that is waiting for a person is read as a case that is waiting for a machine.
   */
  const state = readCaseState({ execution: "AWAITING_REVIEW" });
  assert.equal(state.execution.value.phase, null);
  assert.equal(state.execution.value.reported, "AWAITING_REVIEW");
  const bar = mount(state);
  const text = fieldText(bar.host, "case-bar-execution");
  assert.match(text, /AWAITING_REVIEW/);
  assert.equal(bar.host.querySelectorAll(".case-bar-phase").length, 0, "it must not be given a phase");
  // Marked as unread, with the reason on the chip rather than spelled out beside it: the sentence
  // about this bar's own vocabulary does not belong in the header of every run that trips it.
  const mark = bar.host.querySelector(".case-bar-unrecognised");
  assert.ok(mark, "the state must be marked as one this bar does not know");
  assert.match(mark.getAttribute("title") ?? "", /does not recognise/);
});

test("the six states this bar knows survive their spelling", () => {
  for (const [written, phase] of [
    ["running", "running"],
    ["NOT_STARTED", "not-started"],
    ["Completed", "completed"],
    ["failed", "failed"],
    ["blocked", "blocked"],
    ["queued", "queued"],
  ]) {
    assert.equal(readCaseState({ execution: written }).execution.value.phase, phase, written);
  }
});

test("a failed case is not coloured like a finished one", () => {
  const failed = mount(readCaseState({ execution: "failed" }));
  const completed = mount(readCaseState({ execution: "completed" }));
  assert.notEqual(
    failed.host.querySelector(".case-bar-phase").className,
    completed.host.querySelector(".case-bar-phase").className,
  );
});

/* --------------------------------------------------------------------------------- the scenario */

test("no scenario selected has four different reasons and the bar says which", () => {
  /*
   * These are four different states of the work and one empty slot. A case that defines none cannot
   * be compared; a case that defines two and has chosen neither is waiting on a person; a case that
   * never mentioned scenarios is not scenario-based; and a case that names one it does not define has
   * a broken record.
   */
  const none = readCaseState({ scenarios: [], question: "x" }).scenario;
  assert.equal(none.absence, "empty");
  assert.match(none.note, /defines none/);

  const unchosen = readCaseState({
    scenarios: [{ scenarioID: "a", label: "A" }, { scenarioID: "b", label: "B" }],
    question: "x",
  }).scenario;
  assert.equal(unchosen.absence, "unrecorded");
  assert.match(unchosen.note, /2 scenarios defined; none is selected/);

  const unmentioned = readCaseState({ question: "x" }).scenario;
  assert.equal(unmentioned.absence, "unrecorded");
  assert.match(unmentioned.note, /records none to choose from/);
  assert.notEqual(unmentioned.note, unchosen.note, "these two must not read the same");

  const dangling = readCaseState({
    scenarios: [{ scenarioID: "a", label: "A" }],
    scenario: "ghost",
  }).scenario;
  assert.equal(dangling.absence, "not-found", "the selection exists; this lookup failed");
  assert.match(dangling.note, /"ghost"/);
});

test("a selected scenario is resolved against the list the case defines", () => {
  const state = readCaseState(record());
  assert.equal(state.scenario.known, true);
  assert.equal(state.scenario.value.label, "Base case");
});

test("a selected scenario stands on its own when the case lists none", () => {
  // No list is not the same as an empty list, so the selection is not looked up and not refused.
  const state = readCaseState({ scenario: { scenarioID: "high", label: "High case" } });
  assert.equal(state.scenario.value.label, "High case");
  assert.equal(state.scenarios, null);
});

/* ---------------------------------------------------------------------------------- the mounting */

test("a complete case renders every field, including the three it usually cannot fill", () => {
  /*
   * Eight, not five. A case is "objective, selected population or region, outputs, permitted
   * operations and unresolved prerequisites" — three of those were absent from this bar entirely, so
   * it looked complete while missing most of what makes a case explicit. They are rendered whatever
   * their state, which is the point: a reader can now tell a case that declares no outputs from a
   * case nobody asked about outputs.
   */
  const bar = mount(readCaseState(record()));
  // The five this record fills are fields; the three it does not are named on one line, after them.
  assert.equal(bar.host.querySelectorAll(".case-bar-field").length, 5);
  assert.deepEqual(bar.host.querySelectorAll(".case-bar-missing-name").map((name) => textOf(name).trim()), ["outputs", "may do", "waiting on"]);
  const text = bar.text();
  for (const expected of [
    "question", "study area", "evidence", "outputs", "may do", "waiting on", "execution", "scenario",
  ]) {
    assert.match(text, new RegExp(expected));
  }
  assert.match(text, /Longmaxi/);
  assert.match(text, /D0\+D1/);
  assert.match(text, /RUNNING/);
  assert.match(text, /Base case/);
});

test("update swaps the case, and losing a field is visible as a loss", () => {
  const bar = mount(readCaseState(record()));
  assert.match(bar.text(), /Base case/);
  bar.handle.update(readCaseState({ ...record(), scenario: null, scenarios: [] }));
  assert.doesNotMatch(bar.text(), /Base case/);
  const lost = bar.host.querySelectorAll(".case-bar-missing-name").find((name) => textOf(name).startsWith("scenario"));
  assert.ok(lost, "the scenario that was lost is not named");
  assert.match(lost.getAttribute("title"), /defines none/);
  bar.handle.update(null);
  assert.match(bar.text(), /No case is loaded/);
});

test("destroy takes the bar off the page", () => {
  const bar = mount(readCaseState(record()));
  assert.equal(bar.host.children.length, 1);
  bar.handle.destroy();
  assert.equal(bar.host.children.length, 0);
});


test("the gateway done terminal state is completed while the original report remains inspectable",()=>{
 for(const execution of ["done",{state:"done"}]){
  const state=readCaseState({execution});assert.equal(state.execution.value.phase,"completed");
  assert.equal(state.execution.value.reported,"done");const bar=mount(state);
  assert.match(fieldText(bar.host,"case-bar-execution"),/COMPLETED/);
  assert.doesNotMatch(fieldText(bar.host,"case-bar-execution"),/does not recognise/);
 }
 assert.equal(readCaseState({execution:"AWAITING_REVIEW"}).execution.value.phase,null);
});
