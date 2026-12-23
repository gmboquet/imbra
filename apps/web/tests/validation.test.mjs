import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const {
  dossier,
  dossierJSON,
  mountValidation,
  readValidation,
  scoreFrozen,
  validationPanel,
} = await import("../dist/src/panel-validation.js");
const { SelectionBus } = await import("../dist/src/selection.js");

/*
 * Freeze, reveal, score, export.
 *
 * Three clauses in the acceptance row and each of them is a way this normally goes wrong: the
 * evaluation must use the frozen version, failures must remain visible, and exported numbers must
 * match displayed results. The last is the quietest — a dossier assembled by a second code path is a
 * second opinion, and the two diverge without anybody noticing.
 *
 * Most of these tests are about the third outcome. "Inconclusive" is not a softened failure: a
 * prediction whose quantity was searched for and not found has not failed, the search did, and a
 * prediction stated with no tolerance cannot be decided either way without making, after the answer
 * arrives, the judgement the prediction declined to make before it.
 */

const state = (over = {}) => ({
  caseID: "penobscot",
  currentRevision: "r7",
  frozen: {
    revision: "r5",
    at: "2026-09-08T09:00:00Z",
    sha256: "b".repeat(64),
    statements: [
      { statementID: "s1", text: "Net pay at L-30 is 24 m", predicted: 24, unit: "m", tolerance: 4, fromCallIDs: ["call-31"] },
      { statementID: "s2", text: "Porosity is 18 percent", predicted: 18, unit: "%", tolerance: 1 },
      { statementID: "s3", text: "Top reservoir at 2410 m", predicted: 2410, unit: "m" },
      { statementID: "s4", text: "The interval is oil-bearing rather than gas", predicted: null },
      { statementID: "s5", text: "Water saturation is 35 percent", predicted: 35, unit: "%", tolerance: 5 },
    ],
  },
  heldOut: {
    name: "D2 / L-30",
    revealed: true,
    observations: [
      { statementID: "s1", observed: 26, unit: "m" },
      { statementID: "s2", observed: 21.5, unit: "%" },
      { statementID: "s3", observed: 2412, unit: "m" },
      { statementID: "s5", observed: null, searched: "the L-30 completion report" },
    ],
  },
  ...over,
});
const one = (over = {}) => readValidation(state(over));

function textOf(node) {
  if (!node || typeof node !== "object") return "";
  const own = typeof node.textContent === "string" ? node.textContent : "";
  return [own, ...(node.children ?? [])?.map(textOf)].join(" ");
}

function mount(raw = state(), params = {}) {
  const body = document.createElement("div");
  const saved = [];
  const bus = new SelectionBus();
  const handle = mountValidation(body, raw === null ? null : readValidation(raw), {
    instanceID: "validation-under-test",
    params,
    run: null,
    bus,
    setParams(next) { saved.push(next); },
    reveal() {},
  });
  return { body, handle, saved };
}

const lineFor = (score, id) => score.lines.find((line) => line.statementID === id);

/* ---------------------------------------------------------------------------------- the reading */

test("a validation state needs a case to be about", () => {
  assert.equal(readValidation({}), null);
  assert.equal(readValidation(null), null);
  assert.notEqual(readValidation({ caseID: "penobscot" }), null);
});

test("a freeze with no revision cannot be pointed at, so it is not a freeze", () => {
  // "The evaluation used the frozen version" is the claim this panel exists to make good on, and a
  // freeze nobody can name makes it uncheckable.
  assert.equal(one({ frozen: { statements: [] } }).frozen, null);
});

test("a malformed digest is dropped rather than shown as a hash", () => {
  assert.equal(one({ frozen: { ...state().frozen, sha256: "abc" } }).frozen.sha256, null);
  assert.equal(one().frozen.sha256, "b".repeat(64));
});

test("a negative tolerance is not a band, and reads as none stated", () => {
  const read = one({ frozen: { ...state().frozen, statements: [{ statementID: "s", text: "x", predicted: 1, tolerance: -2 }] } });
  assert.equal(read.frozen.statements[0].tolerance, null);
});

test("a record that is not here and a record that is empty are different", () => {
  /*
   * `observations: null` says the reserved record is not in this run at all. `[]` says it is here and
   * carries nothing. One is a missing input; the other is a finding.
   */
  assert.equal(one({ heldOut: { name: "D2", revealed: true } }).heldOut.observations, null);
  assert.deepEqual(one({ heldOut: { name: "D2", revealed: true, observations: [] } }).heldOut.observations, []);
});

/* ---------------------------------------------------------------------------------- the scoring */

test("nothing frozen is a statement, not an empty score", () => {
  const score = scoreFrozen(one({ frozen: undefined }));
  assert.deepEqual(score.lines, []);
  assert.match(score.because, /Nothing has been frozen, so there is no prediction to score/);
  assert.equal(score.againstRevision, null);
});

test("a freeze that states no predictions says so and names the revision", () => {
  const score = scoreFrozen(one({ frozen: { revision: "r5", statements: [] } }));
  assert.match(score.because, /Revision r5 was frozen and states no predictions/);
});

test("before the reveal every statement is inconclusive, and every statement is still listed", () => {
  /*
   * Hiding unscored predictions until the reveal would let somebody trim the list in between, and the
   * whole value of a frozen prediction is that its contents were fixed before the answer.
   */
  const score = scoreFrozen(one({ heldOut: { ...state().heldOut, revealed: false, because: "sealed until the prediction is frozen" } }));
  assert.equal(score.lines.length, 5);
  assert.equal(score.inconclusive, 5);
  assert.equal(score.passed + score.failed, 0);
  assert.match(lineFor(score, "s1").because, /D2 \/ L-30 has not been revealed — sealed until the prediction is frozen/);
});

test("a prediction inside its stated tolerance passes and one outside it fails", () => {
  const score = scoreFrozen(one());
  assert.equal(lineFor(score, "s1").outcome, "pass");
  assert.equal(lineFor(score, "s1").difference, 2);
  assert.equal(lineFor(score, "s2").outcome, "fail");
  assert.equal(lineFor(score, "s2").difference, 3.5);
  assert.match(lineFor(score, "s2").because, /3\.5 from the predicted 18, against a stated tolerance of 1/);
});

test("a prediction with no stated tolerance cannot be decided, however close it lands", () => {
  /*
   * The one place a pass would be easiest and is refused. 2412 against a predicted 2410 is close by
   * any ordinary standard — but "close enough" fixed after seeing the answer is the judgement the
   * prediction was supposed to make in advance.
   */
  const score = scoreFrozen(one());
  const line = lineFor(score, "s3");
  assert.equal(line.outcome, "inconclusive");
  assert.equal(line.difference, 2);
  assert.equal(line.tolerance, null);
  assert.match(line.because, /stated no tolerance, so agreement cannot be decided/);
});

test("a quantity the reserved record does not carry is not-found, not a measurement of zero", () => {
  const score = scoreFrozen(one());
  assert.equal(lineFor(score, "s4").outcome, "inconclusive");
  assert.match(lineFor(score, "s4").because, /searched and carries no entry for this prediction. That is a search that found nothing, not a measurement of zero/);
});

test("an entry with no value says which search did not find it", () => {
  // 未检索到 is not 没有: this search did not find it, which is not a finding that it is absent.
  const line = lineFor(scoreFrozen(one()), "s5");
  assert.equal(line.outcome, "inconclusive");
  assert.equal(line.observed, null);
  assert.match(line.because, /Not found in the L-30 completion report. This search did not find it, which is not a finding that it is absent/);
});

test("a qualitative prediction is kept and counted, not silently dropped", () => {
  const score = scoreFrozen(one({
    heldOut: { ...state().heldOut, observations: [...state().heldOut.observations, { statementID: "s4", observed: 1 }] },
  }));
  const line = lineFor(score, "s4");
  assert.equal(line.outcome, "inconclusive");
  assert.match(line.because, /states no figure, so the measured 1 cannot be scored against it numerically/);
});

test("the three outcomes are counted apart from each other", () => {
  const score = scoreFrozen(one());
  assert.equal(score.passed, 1);
  assert.equal(score.failed, 1);
  assert.equal(score.inconclusive, 3);
  assert.equal(score.lines.length, 5, "every frozen statement produces a line, whatever it scored");
});

test("a revealed record with no observations at all is its own reason", () => {
  const score = scoreFrozen(one({ heldOut: { name: "D2 / L-30", revealed: true } }));
  assert.match(lineFor(score, "s1").because, /marked revealed but carries no observations in this run/);
});

test("no reserved record at all is a different reason from an unrevealed one", () => {
  const score = scoreFrozen(one({ heldOut: undefined }));
  assert.match(lineFor(score, "s1").because, /No held-out record is attached to this case/);
});

/* -------------------------------------------------------------------------- the frozen version */

test("the score is against the frozen revision even when the case has moved on", () => {
  /*
   * The acceptance clause. Scoring the current version instead would be the exact failure it names:
   * evaluating a prediction that was allowed to move after the answer arrived.
   */
  const score = scoreFrozen(one());
  assert.equal(score.againstRevision, "r5");
  assert.equal(score.caseMovedOn, true);
  assert.equal(scoreFrozen(one({ currentRevision: "r5" })).caseMovedOn, false);
});

/* -------------------------------------------------------------------------------------- the export */

test("the exported numbers are the displayed numbers, because there is one of them", () => {
  const now = one();
  const score = scoreFrozen(now);
  const written = JSON.parse(dossierJSON(now));
  assert.equal(written.score.passed, score.passed);
  assert.equal(written.score.failed, score.failed);
  assert.equal(written.score.inconclusive, score.inconclusive);
  assert.deepEqual(written.score.lines.map((line) => line.outcome), score.lines.map((line) => line.outcome));
  assert.deepEqual(written.score.lines.map((line) => line.difference), score.lines.map((line) => line.difference));
});

test("the export carries the failure, not a summary that omits it", () => {
  const written = JSON.parse(dossierJSON(one()));
  const failed = written.score.lines.filter((line) => line.outcome === "fail");
  assert.equal(failed.length, 1);
  assert.equal(failed[0].text, "Porosity is 18 percent");
  assert.equal(failed[0].observed, 21.5);
});

test("the export says which revision it is behind, and by how much", () => {
  const written = dossier(one());
  assert.equal(written.evaluatedAgainstRevision, "r5");
  assert.equal(written.currentRevision, "r7");
  assert.equal(written.caseMovedOnSinceFreeze, true);
});

test("the export keeps null and empty apart, so a round trip does not lose the distinction", () => {
  assert.equal(dossier(one({ heldOut: { name: "D2", revealed: true } })).heldOut.observations, null);
  assert.equal(dossier(one({ heldOut: { name: "D2", revealed: true, observations: [] } })).heldOut.observations, 0);
});

/* -------------------------------------------------------------------------------------- the panel */

test("no validation state at all says nothing was frozen or reserved", () => {
  const { body, handle } = mount(null);
  assert.match(textOf(body), /Nothing has been frozen and nothing has been reserved/);
  assert.equal(handle.subtitle(), "no validation");
});

test("the panel shows the frozen revision, its digest and that the case has moved on", () => {
  const { body, handle } = mount();
  const shown = textOf(body);
  assert.match(shown, /FROZEN AT r5/);
  assert.match(shown, /sha-256 bbbbbbbbbbbbbbbb…/);
  assert.match(shown, /CASE HAS MOVED ON/);
  assert.match(shown, /The case is now at r7. Everything below is scored against r5, deliberately/);
  assert.match(handle.subtitle(), /1\/5 passed · 1 failed · 3 inconclusive/);
});

test("a freeze with no digest says what cannot be checked", () => {
  const { body } = mount(state({ frozen: { ...state().frozen, sha256: undefined } }));
  assert.match(textOf(body), /no digest was kept, so what is scored cannot be checked against what was frozen/);
});

test("the failed statement is on screen and there is no filter to hide it", () => {
  const { body } = mount();
  const outcomes = body.querySelectorAll(".validation-line").map((line) => line.dataset.outcome);
  assert.deepEqual(outcomes, ["pass", "fail", "inconclusive", "inconclusive", "inconclusive"]);
  assert.match(textOf(body), /1 FAILED/);
  assert.match(textOf(body), /There is no filter here/);
  assert.match(textOf(body), /Porosity is 18 percent/);
});

test("an inconclusive line spells out that no tolerance was stated in advance", () => {
  const { body } = mount();
  const line = body.querySelectorAll(".validation-line")[2];
  assert.match(textOf(line), /none was stated in advance/);
  assert.match(textOf(line), /INCONCLUSIVE/);
});

test("the reveal is refused when nothing is frozen, and says why on the same line", () => {
  /*
   * Three different refusals, and they are not interchangeable. A single disabled button says none of
   * them, and the reader's next move is to look for the thing they did wrong.
   */
  const { body } = mount(state({ frozen: undefined, heldOut: { ...state().heldOut, revealed: false } }));
  const button = body.querySelector(".validation-reveal-button");
  assert.equal(button.disabled, true);
  assert.match(textOf(body), /Nothing is frozen, so revealing the reserved record would leave nothing for it to test/);
});

test("the reveal is refused when the reserved record is not in this run", () => {
  const { body } = mount(state({ heldOut: { name: "D2 / L-30", revealed: false } }));
  assert.equal(body.querySelector(".validation-reveal-button").disabled, true);
  assert.match(textOf(body), /is named but is not in this run, so there is nothing here to reveal/);
});

test("revealing takes two presses on the same button", () => {
  /*
   * A Tauri webview implements no WKUIDelegate, so `confirm` there returns without asking anybody
   * anything. The guard is two presses on one button, with the warning between them.
   */
  const { body, saved, handle } = mount(state({ heldOut: { ...state().heldOut, revealed: false } }));
  assert.match(handle.subtitle(), /0\/5 passed · 0 failed · 5 inconclusive/);

  body.querySelector(".validation-reveal-button").dispatch("click");
  assert.equal(saved.length, 0, "the first press must not end the blind test");
  assert.match(textOf(body.querySelector(".validation-reveal-button")), /Press again to reveal/);
  assert.match(textOf(body), /Revealing ends the blind test/);

  body.querySelector(".validation-reveal-button").dispatch("click");
  assert.deepEqual(saved.at(-1), { revealHeldOut: true });
  assert.match(handle.subtitle(), /1\/5 passed · 1 failed · 3 inconclusive/);
  assert.equal(body.querySelector(".validation-reveal-button").disabled, true);
  assert.match(textOf(body), /Already revealed. This cannot be undone from here/);
});

test("pressing export puts the exact bytes on screen, and they match the table", () => {
  /*
   * A download in an embedded webview may be silently discarded, and a reader who has to trust that
   * the file matched the table has been given nothing. There is no anchor click in this fixture, so
   * this also checks the panel says so rather than claiming a file was written.
   */
  const { body } = mount();
  body.querySelector(".validation-export-button").dispatch("click");
  const shown = body.querySelector(".validation-exported").textContent;
  const written = JSON.parse(shown);
  assert.equal(written.score.failed, 1);
  assert.deepEqual(written.score.lines.map((line) => line.outcome), scoreFrozen(one()).lines.map((l) => l.outcome));
  assert.match(textOf(body), /no file download|Wrote penobscot-dossier\.json/);
});

test("the panel definition is what the dock expects", () => {
  assert.equal(validationPanel.type, "validation");
  assert.equal(validationPanel.name, "Validation and export");
  assert.deepEqual(validationPanel.expresses, ["call"]);
  const body = document.createElement("div");
  const handle = validationPanel.mount(body, {
    instanceID: "v", params: { validation: state() }, run: null,
    bus: new SelectionBus(), setParams() {}, reveal() {},
  });
  assert.match(handle.compact(), /Frozen at r5: 1 passed, 1 failed, 3 inconclusive/);
});

test("a selected call highlights the statement it fed, without rebuilding", () => {
  const { body, handle } = mount();
  handle.react({ kind: "call", callID: "call-31" }, "chain");
  const marked = body.querySelectorAll(".validation-line").filter((line) => line.dataset.active === "true");
  assert.deepEqual(marked.map((line) => line.dataset.statementId), ["s1"]);
});

test("no browser dialog is used anywhere in this module", () => {
  const source = readFileSync(new URL("../dist/src/panel-validation.js", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\b(?:window\.)?(?:prompt|confirm|alert)\s*\(/);
});
