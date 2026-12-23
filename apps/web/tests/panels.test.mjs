import { answerProjectQuestion } from "./project-question-fixture.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { readResearchRun } = await import("../dist/src/research-run.js");
const { SelectionBus } = await import("../dist/src/selection.js");
const { reasoningPanel } = await import("../dist/src/panel-reasoning.js");
const { chainPanel, callsPanel } = await import("../dist/src/panel-chain.js");
const { knowledgePanel } = await import("../dist/src/panel-knowledge.js");
const { mapPanel, footerLines, readValue } = await import("../dist/src/panel-map.js");
const { computationPanel } = await import("../dist/src/panel-computation.js");
const { evidencePanel } = await import("../dist/src/panel-evidence.js");
const { progressPanel } = await import("../dist/src/panel-progress.js");
const { projectPanel } = await import("../dist/src/panel-project.js");
const { projectView } = await import("../dist/src/project-model.js");

/**
 * The honesty markers, asserted where they actually land.
 *
 * `research-run.ts` decides that sixteen claims are unsupported and three planned steps never ran;
 * these assert that a reader looking at the panel sees it. The distinction matters, because every
 * defect this repository keeps rediscovering is a correct module whose output never reached a screen.
 *
 * The fake DOM has no canvas and no layout, so the drawn parts of the chain draw nothing here. What
 * it can check is everything made of elements — chips, verdicts, reasons, links — which is exactly
 * where the claims are.
 */

const FIXTURE = join(
  dirname(dirname(fileURLToPath(import.meta.url))),
  "..",
  "reference-fixtures",
  "research-run.reference.json",
);
const run = readResearchRun(JSON.parse(readFileSync(FIXTURE, "utf8")), "run-reference");

/** Every string anywhere under a node, so a test can ask what a reader would see. */
function textOf(node) {
  if (!node || typeof node !== "object") return "";
  const own = typeof node.textContent === "string" ? node.textContent : "";
  return [own, ...(node.children ?? []).map(textOf)].join(" ");
}

function classesUnder(node, wanted) {
  const found = [];
  const visit = (item) => {
    if (String(item?.className ?? "").split(/\s+/).includes(wanted)) found.push(item);
    for (const child of item?.children ?? []) visit(child);
  };
  visit(node);
  return found;
}

function mount(definition, params = {}, options = {}) {
  const body = document.createElement("div");
  const bus = options.bus ?? new SelectionBus();
  const published = [];
  bus.subscribe((selection, origin) => published.push({ selection, origin }));
  const handle = definition.mount(body, {
    instanceID: `${definition.type}-under-test`,
    params,
    run: options.run === undefined ? run : options.run,
    bus,
    setParams() {},
    reveal() {},
  });
  return { body, handle, bus, published, text: () => textOf(body) };
}

/* ----------------------------------------------------------------------------------- the verdict */

test("a rejected run cannot be mistaken for a successful one", () => {
  const panel = mount(reasoningPanel, { tab: "answer" });
  const verdict = classesUnder(panel.body, "wb-verdict")[0];
  assert.ok(verdict, "the verdict must be on the page");
  // Outside the tabs, so a reader who only ever opens the answer still sees it.
  assert.ok(verdict.classList.contains("is-rejected"));
  assert.match(textOf(verdict), /REJECTED/);
  assert.match(textOf(verdict), /verifier_rejected/);
  assert.match(textOf(verdict), /figures in the answer reach no call/);
});

test("a run nobody judged is not coloured as one that passed", () => {
  const unjudged = readResearchRun({ chain: [{ n: 1, tool: "t" }], reasoning: { answer: "done" } });
  const panel = mount(reasoningPanel, { tab: "answer" }, { run: unjudged });
  const verdict = classesUnder(panel.body, "wb-verdict")[0];
  assert.equal(verdict.classList.contains("is-passed"), false);
  assert.match(textOf(verdict), /NO VERDICT/);
});

/* ------------------------------------------------------------------------------------ the answer */

test("a figure with no call behind it is marked where it sits", () => {
  const panel = mount(reasoningPanel, { tab: "answer" });
  const figures = classesUnder(panel.body, "wb-figure");
  const unsupported = figures.filter((node) => node.classList.contains("is-unsupported"));
  assert.ok(figures.length > 100, "every quantitative figure should be underlined");
  assert.ok(unsupported.length > 0, "a rejected run must show its unsupported figures");
  // The method is printed above the text, because the two binding methods are not equally strong.
  assert.match(panel.text(), /matching the printed value against the numbers inside recorded results/);
});

test("clicking a supported figure publishes the call it reaches", () => {
  const panel = mount(reasoningPanel, { tab: "answer" });
  const supported = classesUnder(panel.body, "wb-figure").find(
    (node) => !node.classList.contains("is-unsupported"),
  );
  supported.dispatch("click");
  assert.equal(panel.published.at(-1).selection.kind, "call");
  assert.match(panel.published.at(-1).selection.callID, /^call-\d+$/);
});

test("a negative or absent answer is never rendered as an empty state without a reason", () => {
  const negative = readResearchRun({
    chain: [{ n: 1, tool: "fetch_weather_series" }],
    reasoning: { answer: "Rain does not explain this failure." },
  });
  const panel = mount(reasoningPanel, { tab: "answer" }, { run: negative });
  // "Rain does not explain this" is an output, not an absence, and a screen that renders it as
  // nothing has deleted a result.
  assert.match(panel.text(), /Rain does not explain this failure/);
});

/* -------------------------------------------------------------------------------------- the plan */

test("a planned step that never ran is on the page with a NOT RUN chip and a reason", () => {
  const panel = mount(reasoningPanel, { tab: "plan" });
  const rows = classesUnder(panel.body, "wb-plan-row").filter((node) =>
    node.classList.contains("is-not-run"),
  );
  assert.ok(rows.length >= 2, `expected the abandoned steps, found ${rows.length}`);
  assert.match(textOf(rows[0]), /NOT RUN/);
  assert.match(textOf(rows[0]), /which no call in this run used/);
  // Silence reads as "done", so the steps nobody can classify say that too.
  assert.match(panel.text(), /name no tool, so whether they ran cannot be told from the trace/);
});

/* ------------------------------------------------------------------------------------- the audit */

test("the audit lists the verifier's own claims and can be narrowed to the unsupported", () => {
  const panel = mount(reasoningPanel, { tab: "audit" });
  assert.ok(classesUnder(panel.body, "wb-claim").length > 30);
  assert.match(panel.text(), /UNSUPPORTED/);
  // No claim-to-call binding was recorded, and that is a different finding from an empty binding.
  assert.match(panel.text(), /no call binding recorded/);
});

test("the confidence is marked as the model's own", () => {
  const panel = mount(reasoningPanel, { tab: "audit" });
  const decision = classesUnder(panel.body, "wb-decision")[0];
  assert.match(textOf(decision), /REVIEW_SIMULATION/);
  assert.match(textOf(decision), /0\.68/);
  // The verifier does not check it, and a reader has no way of knowing that from the number.
  assert.match(textOf(decision), /SELF-ASSESSED/);
});

/* ------------------------------------------------------------------------------------- the calls */

test("failed calls stay visible, and their retry is named", () => {
  const panel = mount(callsPanel);
  const failed = classesUnder(panel.body, "wb-call-row").filter((node) =>
    textOf(node).includes("FAILED"),
  );
  // Hiding them hides the retry, which is part of what happened.
  assert.equal(failed.length, 5);
  assert.match(panel.handle.subtitle(), /5 failed/);
});

test("a filter that matches nothing says which nothing it is", () => {
  const panel = mount(callsPanel, {}, { run: readResearchRun({ chain: [{ n: 1, tool: "t", ok: true }] }) });
  const checkbox = classesUnder(panel.body, "wb-field")[0].children.find((c) => c.type === "checkbox");
  checkbox.checked = true;
  checkbox.dispatch("change");
  assert.match(panel.text(), /No call in this run failed/);
});

test("selecting a call elsewhere highlights its row without rebuilding the list", () => {
  const panel = mount(callsPanel);
  const before = classesUnder(panel.body, "wb-call-row").length;
  panel.handle.react({ kind: "call", callID: "call-3" }, "chain");
  const selected = classesUnder(panel.body, "wb-call-row").filter((node) =>
    node.classList.contains("is-selected"),
  );
  assert.equal(selected.length, 1);
  assert.equal(classesUnder(panel.body, "wb-call-row").length, before, "the list must not be rebuilt");
});

/* ------------------------------------------------------------------------------------- the store */

test("the store names the call that wrote each item and every call that read it back", () => {
  // The list, asked for by name: forty-three items is enough shape that the panel opens on the graph.
  const panel = mount(knowledgePanel, { mode: "list" });
  const rows = classesUnder(panel.body, "wb-store-row");
  // The store accumulates across runs; ten of its items were written by this one.
  assert.ok(rows.length >= 10);
  assert.equal(rows.filter((node) => /call-\d+/.test(textOf(node))).length, 10);
  /*
   * One of the eleven has no write against it, and the row says "write not recorded" rather than
   * leaving the column blank. Blank reads as "no writer"; the truth is that nobody recorded one, and
   * an item in a content-addressed store whose provenance is unknown is exactly the case worth
   * marking.
   */
  assert.match(panel.text(), /write not recorded/);
  assert.match(panel.text(), /READ ×/);
  const written = rows.find((node) => /call-\d+/.test(textOf(node)));
  written.dispatch("click");
  // Written by, then read back by, in that order and always both: that sequence is the laundering
  // pattern the panel exists to expose.
  assert.match(panel.text(), /written by/);
  assert.match(panel.text(), /read back by/);
  assert.equal(panel.published.at(-1).selection.kind, "kbItem");
});

test("selecting a call marks the items it touched without closing what is open", () => {
  const panel = mount(knowledgePanel, { mode: "list" });
  const rows = classesUnder(panel.body, "wb-store-row");
  const written = run.knowledgeItems.find((item) => item.writtenByCallID !== null);
  panel.handle.react({ kind: "call", callID: written.writtenByCallID }, "chain");
  const linked = rows.filter((node) => node.classList.contains("is-linked"));
  assert.equal(linked.length, 1);
});

/* ------------------------------------------------------------------------------------- the chain */

test("the chain says which definition of an edge produced its count", () => {
  const panel = mount(chainPanel);
  assert.match(panel.handle.subtitle(), /cross-modal transitions \(execution order\)/);
  assert.match(panel.text(), /counts a modality switch, not a dependency/);
  // The reference run timed nothing, and the panel says so rather than drawing bars.
  assert.match(panel.handle.subtitle(), /no call was timed/);
});

test("a run with no calls says why, rather than showing an empty picture", () => {
  const panel = mount(chainPanel, {}, { run: readResearchRun({}) });
  assert.match(panel.text(), /published no tool calls/);
});

/* ----------------------------------------------------------------------------------- the project */

test("the project panel keeps a portfolio, and what is written survives being read back", () => {
  const view = projectView({
    problem: {
      problem_id: "problem-1",
      objective: "Estimate the impoundment volume.",
      output_schema: "imbra://science/posterior/1",
      acceptance: { requires_evidence: true, credible_mass: 0.95 },
      evidence: ["observation-set-01"],
      budget: { tokens: 20000, cost: 25, wall_seconds: 900, cpu_seconds: 0, accelerator_seconds: 0, memory_bytes: 0, storage_bytes: 0, network_bytes: 0, child_depth: 3 },
    },
    program: { nodes: [] },
    run,
    principals: ["user:scientist"],
    addressable: [{ name: "base3", kind: "model", where: "local", detail: "free" }],
  });
  const held = {
    view,
    workspace: "test-workspace",
    principalID: "user:scientist",
    modalities: [
      { modality: "seismic", reading: "", formats: [".segy"], by: "obspy", available: true, missingFrom: "machine", missing: null },
      { modality: "video", reading: "", formats: [".mp4"], by: "", available: false, missingFrom: "machine", missing: "Install ffmpeg." },
    ],
    acceptanceKeys: ["requires_evidence", "credible_mass"],
    budgetedWallSeconds: 900,
  };

  globalThis.localStorage.clear();
  const panel = mount(projectPanel, { conversationId: "conv-test", project: held, tab: "spec" });
  // Nothing until somebody makes one: the panel is a portfolio, not a view of the current Problem.
  assert.match(panel.text(), /No projects yet/);

  classesUnder(panel.body, "wb-bar-button").find((b) => b.textContent === "new").dispatch("click");
  answerProjectQuestion(panel.body, "Cobalt impoundment");
  assert.match(panel.handle.subtitle(), /Cobalt impoundment/);
  // Written where the next open will find it.
  const stored = Object.keys(globalThis.localStorage).length === 0
    ? globalThis.localStorage.getItem(globalThis.localStorage.key(0))
    : null;
  assert.ok(globalThis.localStorage.length >= 2, "an index and a project");

  // A second panel over the same conversation sees it, which is the whole point of a portfolio.
  const second = mount(projectPanel, { conversationId: "conv-test", project: held, tab: "spec" });
  assert.match(second.text(), /objective/);
});

test("the budget tab never shows an unmeasured line as zero, and refuses to look like it sets one", () => {
  const view = projectView({
    problem: {
      problem_id: "problem-1",
      objective: "o",
      output_schema: "s",
      acceptance: {},
      evidence: [],
      budget: { tokens: 20000, cost: 25, wall_seconds: 900, cpu_seconds: 0, accelerator_seconds: 0, memory_bytes: 0, storage_bytes: 0, network_bytes: 0, child_depth: 3 },
    },
    program: { nodes: [] },
    run,
    principals: ["user:scientist"],
    addressable: [{ name: "base3", kind: "model", where: "local", detail: "free" }],
  });
  globalThis.localStorage.clear();
  const held = { view, workspace: "budget-workspace", principalID: "you", modalities: [] };
  const panel = mount(projectPanel, { conversationId: "conv-test", project: held, tab: "budget" });
  classesUnder(panel.body, "wb-bar-button").find((b) => b.textContent === "new").dispatch("click");
  answerProjectQuestion(panel.body, "Budgeted");
  assert.match(panel.text(), /not measured/, "an unmetered line must not sit at zero");
  // No currency is invented from nothing: a local model publishes no rate at all.
  assert.match(panel.text(), /no currency in this panel/);
  assert.match(panel.text(), /This project has submitted nothing/);
});

test("an input this machine cannot read says so before any compute is spent", () => {
  const view = projectView({
    problem: null,
    program: null,
    run: null,
    principals: ["you"],
    addressable: [],
  });
  globalThis.localStorage.clear();
  const held = {
    view,
    workspace: "data-workspace",
    principalID: "you",
    modalities: [
      { modality: "video", reading: "", formats: [".mp4"], by: "", available: false, missingFrom: "machine", missing: "Install ffmpeg to sample frames out of a video." },
    ],
  };
  const panel = mount(projectPanel, { conversationId: "conv-test", project: held, tab: "data" });
  classesUnder(panel.body, "wb-bar-button").find((b) => b.textContent === "new").dispatch("click");
  answerProjectQuestion(panel.body, "Formats");
  const form = classesUnder(panel.body, "wb-milestone-form")[0];
  const field = form.children.find((c) => c.type === "text");
  field.value = "the recordings · .mp4 · /data/video";
  form.dispatch("submit");
  assert.match(panel.text(), /CANNOT READ/);
  assert.match(panel.text(), /ffmpeg/);

  field.value = "lidar · .las · /data/lidar";
  form.dispatch("submit");
  // The third state: nothing said either way, which is not the same as a refusal.
  assert.match(panel.text(), /NOT MATCHED/);
});

test("a workspace with no session says so instead of showing an empty portfolio", () => {
  const panel = mount(projectPanel, {});
  assert.match(panel.text(), /has not published a session/);
});

/* ---------------------------------------------------------------------------------- the progress */

test("the progress strip puts the numbers a reader came for on the page", () => {
  const panel = mount(progressPanel);
  const text = panel.text();
  // The one that decides whether an answer is worth reading, and the one nobody shows.
  assert.match(text, /2\s*never attempted/);
  assert.match(text, /79\s*cannot be told from the trace/);
  assert.match(text, /30\s*completed/);
  // This run's own plan count agrees with what it listed, so the disagreement paragraph — covered
  // below, on a run built to disagree — does not appear for it.
  assert.equal(text.includes("steps are listed."), false);
  // A rejected run says so before anything else on the strip.
  const verdict = classesUnder(panel.body, "wb-verdict")[0];
  assert.ok(verdict.classList.contains("is-rejected"));
  assert.match(textOf(verdict), /16 of 38 claims unsupported/);
});

test("a run whose own plan count disagrees with its plan shows both numbers on the strip", () => {
  // The reference run's declared and listed counts happen to agree, which is why this is its own run
  // rather than a line in the test above: the disagreement paragraph needs a run that actually has one.
  const grew = readResearchRun({
    chain: [{ call_id: "a", n: 1, tool: "t", ok: true, result: {} }],
    reasoning: {
      n_plan: 5,
      plan: Array.from({ length: 8 }, (_, index) => ({ n: index + 1, text: `step ${index + 1}` })),
    },
  });
  const panel = mount(progressPanel, {}, { run: grew });
  assert.match(panel.text(), /The run's own plan count says 5, and 8 steps are listed/);
});

test("the strip refuses to draw a time split this run did not measure", () => {
  // 137 calls and not one duration. A bar here would be a picture of a quantity nobody recorded.
  const panel = mount(progressPanel);
  assert.match(panel.text(), /timed none of its 137 calls/);
  assert.match(panel.text(), /Widths follow call count, because this run timed no calls/);

  const timed = readResearchRun({
    chain: [{ call_id: "a", n: 1, tool: "t", modality: "seismic", duration_s: 100, ok: true, result: {} }],
    reasoning: { elapsed_seconds: 400, tool_seconds_total: 100 },
  });
  const measured = mount(progressPanel, {}, { run: timed });
  assert.match(measured.text(), /25\.0%/, "a measured split is drawn as one");
  assert.match(measured.text(), /75\.0%/);
});

test("a failure and a refusal are counted apart on the strip", () => {
  const panel = mount(progressPanel);
  assert.match(panel.text(), /5 of 137 calls failed/);
  // `apparent_velocity` returned an error with `ok` true, and the strip says which kind of event
  // that was rather than adding it to the failures.
  assert.match(panel.text(), /recorded as successful, whose result is an error/);
  assert.match(panel.text(), /apparent_velocity/);
  assert.match(panel.text(), /4 FAILED/);
  assert.match(panel.text(), /1 REFUSED/);
});

test("selecting a call lights it here, including the block it happened in", () => {
  /*
   * This is the test the panel needed and did not have. Its highlight map was read back out of the
   * DOM with `dataset["callID"]`, which the browser writes as `data-call-i-d` — so the query matched
   * nothing, every highlight was dead, and nothing in a green suite said so. A run through the actual
   * panel is what found it.
   */
  const panel = mount(progressPanel);
  panel.handle.react({ kind: "call", callID: "call-30" }, "chain");
  const lit = classesUnder(panel.body, "is-selected");
  assert.ok(lit.length > 0, "a selected call must light something");
  // The failure link for that call, and the phase segment it sits inside — call-30 is not the first
  // call of the seismic block, so a map keyed only on first calls would light nothing here.
  assert.ok(lit.some((node) => String(node.textContent ?? "").includes("call-30")));
  assert.ok(lit.some((node) => node.className.includes("wb-strip-part")));

  panel.handle.react(null, "chain");
  assert.equal(classesUnder(panel.body, "is-selected").length, 0, "clearing clears");
});

test("clicking a failure here says so here as well as everywhere else", () => {
  // The workspace does not deliver a selection back to the panel that published it, so a button that
  // only publishes lights up in every panel except the one somebody pressed.
  const panel = mount(progressPanel);
  const link = classesUnder(panel.body, "wb-progress-link").find((node) =>
    String(node.textContent ?? "").includes("call-5"),
  );
  link.dispatch("click");
  assert.deepEqual(panel.published.at(-1).selection, { kind: "call", callID: "call-5" });
  assert.ok(classesUnder(panel.body, "is-selected").some((node) => node === link));
});

test("a run with nothing in it says why rather than reporting no progress", () => {
  const panel = mount(progressPanel, {}, { run: null });
  assert.match(panel.text(), /No run is loaded/);
});

/* ---------------------------------------------------------------------------------- the evidence */

test("both weight columns are on the page, neither under the other's name", () => {
  /*
   * The reason this panel exists. The tool's `precision_weights` are 1.6 and 0.08 where the
   * precisions stand at 11 to 1, so a panel that prints one column labelled "weights" tells a reader
   * something false about which source drove the answer.
   */
  const panel = mount(evidencePanel);
  const text = panel.text();
  assert.match(text, /WEIGHT REPORTED/);
  assert.match(text, /WEIGHT RECOMPUTED/);
  // A lowercase σ, because the stylesheet used to uppercase it into Σ — the summation sign, which
  // this panel also uses, three lines down, to mean something else.
  assert.match(text, /σ/);
  assert.equal(text.includes("Σ πᵢ"), true, "and Σ still means the sum where a sum is meant");
  assert.match(text, /1\.6/, "the reported weight as reported");
  assert.match(text, /0\.886525/, "the precision share this view computed");
  assert.match(text, /NOT PRECISION WEIGHTS/);
  assert.match(text, /sum to 1\.68/);
  assert.match(text, /none is given for prior/);
  // Marked where they disagree, and marked on both so neither reads as the corrected one.
  assert.equal(classesUnder(panel.body, "is-disagreeing").length, 4);
});

test("the arithmetic is written out and the recomputation is stated", () => {
  const panel = mount(evidencePanel);
  assert.match(panel.text(), /1 \/ 2500/);
  assert.match(panel.text(), /Σ πᵢ/);
  assert.match(panel.text(), /posterior mean/);
  assert.match(panel.text(), /AGREES/);
  assert.match(panel.text(), /786\.723/);
});

test("the prior is a row and says it is one", () => {
  const panel = mount(evidencePanel);
  assert.match(panel.text(), /PRIOR/);
  // And on the axis in outline rather than filled, so it cannot be read as a measurement.
  assert.ok(classesUnder(panel.body, "is-prior").length > 0);
  assert.ok(classesUnder(panel.body, "is-posterior").length > 0);
});

test("a value that reaches no call is marked, not left blank", () => {
  // `scenario_midpoint` came from the task statement, which is the run's own admission. Blank
  // would read as an unfinished panel; NO CALL is the finding.
  const panel = mount(evidencePanel);
  assert.match(panel.text(), /NO CALL/);
  assert.match(panel.text(), /call-89/, "and the one that does reach a call names it");
});

test("selecting a source selects the call behind it", () => {
  const panel = mount(evidencePanel);
  const row = classesUnder(panel.body, "wb-ev-row").find((node) => node.dataset?.callId === "call-89");
  row.dispatch("click");
  assert.deepEqual(panel.published.at(-1).selection, { kind: "call", callID: "call-89" });
  panel.handle.react({ kind: "call", callID: "call-89" }, "chain");
  assert.ok(row.classList.contains("is-selected"));
});

test("the abstain test is shown as a test, with the threshold on it", () => {
  const panel = mount(evidencePanel);
  assert.match(panel.text(), /2\.229 σ apart, threshold 3 σ/);
  assert.match(panel.text(), /WITHIN TOLERANCE/);
  assert.equal(/no fused value/i.test(panel.text()), false, "this run did not abstain");
});

test("an abstained fusion does not put its number on the page at all", () => {
  /*
   * Struck through is not enough: a number on the page is a number somebody selects and pastes, and
   * the tool's own note says this one should not be used.
   */
  const abstained = readResearchRun({
    chain: [
      {
        call_id: "a",
        n: 1,
        tool: "fuse_estimates",
        ok: true,
        args: { values: [10, 900], variances: [1, 1], labels: ["x", "y"] },
        result: {
          fused_mean: 455.5,
          fused_variance: 0.5,
          abstained: true,
          max_pairwise_disagreement_sigma: 629.3,
          abstain_threshold_sigma: 3,
          flagged_pairs: [["x", "y", 629.3]],
        },
      },
    ],
  });
  const panel = mount(evidencePanel, {}, { run: abstained });
  assert.match(panel.text(), /ABSTAINED/);
  assert.match(panel.text(), /No fused value/);
  assert.equal(panel.text().includes("455.5"), false, "the withheld number must not be anywhere");
  // The flagged pair and how far apart it was, which is what a reader does next.
  assert.match(panel.text(), /x ↔ y/);
  assert.match(panel.text(), /629\.3/);
  // And no posterior on the axis, because there is no posterior.
  assert.equal(classesUnder(panel.body, "is-posterior").length, 0);
});

test("a typed variance is answered beside the recorded result, never over it", () => {
  const panel = mount(evidencePanel);
  const fields = classesUnder(panel.body, "wb-ev-whatif-fields")[0];
  const input = fields.children[1].children.find((c) => c.type === "number");
  input.value = "30000";
  input.dispatch("change");
  const text = panel.text();
  assert.match(text, /WHAT-IF/);
  assert.match(text, /Not a result/);
  // Grouped above ten thousand, which is how a reader writes it; four digits stay unbroken so a
  // depth or a water level does not gain a comma.
  assert.match(text, /2500 → 30,000/);
  // Both numbers on screen: the hypothetical is worthless without the one it is being compared to.
  assert.match(text, /against the recorded 786\.723/);
  assert.ok(classesUnder(panel.body, "is-whatif").length > 0, "and drawn distinctly on the axis");

  // Typing the recorded value back clears it rather than pinning a what-if that says nothing.
  input.value = "2500";
  input.dispatch("change");
  assert.equal(/WHAT-IF/.test(panel.text()), false);
  assert.match(panel.text(), /showing what the tool recorded/);
});

test("a run that combined nothing says so rather than showing an empty table", () => {
  const none = readResearchRun({ chain: [{ n: 1, tool: "fetch", ok: true, result: {} }] });
  const panel = mount(evidencePanel, {}, { run: none });
  assert.match(panel.text(), /combined no independent estimates/);
});

/* ------------------------------------------------------------------------------- the computation */

test("a derivation shows operands, operator and result, all three", () => {
  // Not a summary that expands: the three parts are the derivation, and a row showing the result and
  // hiding the rest is the panel this one replaces.
  const panel = mount(computationPanel);
  const text = panel.text();
  // Lowercase in the DOM; the stylesheet uppercases them.
  assert.match(text, /operands/);
  assert.match(text, /operator/);
  assert.match(text, /result/);
  assert.match(text, /least squares/);
  assert.match(text, /t = d\/v, fitted through the origin/);
  assert.match(text, /RECOMPUTED ✓/);
  assert.match(text, /4\.25/);
});

/*
 * "In a language with a decimal comma, an operand list cannot be read as more values than it has" ran
 * the computation panel in German. No language with a decimal comma is offered any more, so the panel
 * cannot be put in one; the rule itself — such languages separate operands with "; " — is still checked
 * where it is decided, by `numberSeparatorIn` in i18n.test.mjs. Bring this back with the language.
 */

test("operands are links to the calls that produced them, with their modality", () => {
  const panel = mount(computationPanel);
  const text = panel.text();
  // Three arrival times from three separate ground-motion measurements: the cross-modal join, at the
  // point it actually happens.
  assert.match(text, /call-36/);
  assert.match(text, /call-37/);
  assert.match(text, /call-63/);
  assert.match(text, /\(seismic\)/);
  /*
   * And the ways of not knowing, each said in its own words. The distances appear in four station
   * listings, so the row says it cannot place them rather than drawing four arrows for one operand.
   */
  assert.match(text, /MATCHES 4 CALLS/);
  assert.match(text, /not distinctive enough to place/);
  assert.match(text, /SOME NOT FOUND/);

  const link = classesUnder(panel.body, "wb-link").find((n) => n.textContent === "call-36");
  link.dispatch("click");
  assert.deepEqual(panel.published.at(-1).selection, { kind: "call", callID: "call-36" });
});

test("a failed derivation stays, marked, with the call that redid it", () => {
  /*
   * Deleting it deletes the reasoning. The velocity fit refused two stations and the model went and
   * found a third 1,311 km away, which is the most interesting thing it did in the whole run.
   */
  const panel = mount(computationPanel);
  assert.match(panel.text(), /need at least 3 stations/);
  assert.match(panel.text(), /SUPERSEDED/);
  assert.match(panel.text(), /redone at call-64/);
  const failed = classesUnder(panel.body, "is-failed");
  assert.ok(failed.length > 0, "and it is marked rather than merely present");
});

test("units are carried and their balance is stated either way", () => {
  const panel = mount(computationPanel);
  assert.match(panel.text(), /UNITS BALANCE/);
  assert.match(panel.text(), /km\/s from the operands/);
  // An operator with no unit algebra says so rather than claiming a balance it did not check.
  assert.match(panel.text(), /UNITS NOT CHECKED/);
});

test("a mismatch would carry both numbers, not a chip with one hidden", () => {
  const wired = readResearchRun({
    chain: [
      {
        call_id: "a",
        n: 1,
        tool: "summarise_series",
        ok: true,
        args: { values: [1, 2, 3] },
        result: { total: 99 },
      },
    ],
  });
  const panel = mount(computationPanel, {}, { run: wired });
  assert.match(panel.text(), /DISAGREES/);
  assert.match(panel.text(), /tool 99/);
  assert.match(panel.text(), /here 6/);
  assert.match(panel.text(), /off by/);
});

test("a sweep is one curve whose points still reach their calls", () => {
  /*
   * Ten calls at ten water levels are a stage–volume curve. As ten rows the shape is invisible, and
   * the shape is the only thing about them a reader can check.
   */
  const panel = mount(computationPanel);
  assert.match(panel.text(), /SWEPT/);
  assert.match(panel.text(), /RISES THROUGHOUT/);
  const dots = classesUnder(panel.body, "wb-comp-dot");
  assert.ok(dots.length >= 4, `expected the sampled levels, found ${dots.length}`);
  dots[0].dispatch("click");
  assert.equal(panel.published.at(-1).selection.kind, "call");
  // And the swept calls are not also listed as rows, which would be the ten rows the curve replaces.
  assert.equal(panel.text().includes("flood fill over the elevation grid"), false);
});

test("a rejected law is greyed and kept, never dropped", () => {
  const law = readResearchRun({
    chain: [
      {
        call_id: "a",
        n: 1,
        tool: "discover_empirical_law",
        ok: true,
        args: { x: [1, 2, 3], y: [2, 4, 6] },
        result: { train_r2: 0.873, holdout_r2: 0.0, passed: false, expression: "y = 2x" },
      },
    ],
  });
  const panel = mount(computationPanel, {}, { run: law });
  assert.match(panel.text(), /REJECTED BY HOLDOUT/);
  assert.match(panel.text(), /train R² 0\.873/);
  assert.match(panel.text(), /holdout R² 0/);
  assert.ok(classesUnder(panel.body, "is-rejected").length > 0);
});

test("a run whose operators this panel cannot read says that, rather than showing nothing", () => {
  const unknown = readResearchRun({ chain: [{ n: 1, tool: "fetch_something", ok: true, result: {} }] });
  const panel = mount(computationPanel, {}, { run: unknown });
  assert.match(panel.text(), /no reader for/);
});

/* --------------------------------------------------------------------------- the knowledge graph */

test("the store opens as a graph once there is a shape to see", () => {
  // Below about six items there is no shape, and a graph of four dots is a worse table.
  const many = mount(knowledgePanel);
  assert.equal(classesUnder(many.body, "wb-graph").length, 1);
  assert.equal(classesUnder(many.body, "wb-graph-node").length, 43);

  const few = readResearchRun({
    knowledge: { items: [{ full_id: "aaaa0000" }, { full_id: "bbbb1111" }], writes: [], reads: [] },
  });
  const small = mount(knowledgePanel, {}, { run: few });
  assert.equal(classesUnder(small.body, "wb-graph").length, 0);
  assert.equal(classesUnder(small.body, "wb-store-row").length, 2);
});

test("a node carries its schema, its id and everything about it that is not on the page", () => {
  /*
   * The label can come off when the graph is crowded; the description never does. So the whole of it
   * — bytes, modality, the call that wrote it, the calls that read it back — lives in the title and
   * the aria-label, which is also what a screen reader gets.
   */
  const panel = mount(knowledgePanel);
  const nodes = classesUnder(panel.body, "wb-graph-node");
  const judgment = nodes.find((n) => n.dataset?.itemId?.startsWith("f886118dc918"));
  assert.match(judgment.title, /basin-finding · f886118dc918/);
  assert.match(judgment.title, /623 bytes/);
  assert.equal(judgment.getAttribute("aria-label"), judgment.title);
  // The id is a separate element from the schema name, so density can take them away in order.
  assert.equal(classesUnder(judgment, "wb-graph-id")[0].textContent, "f886118dc918");
  assert.equal(classesUnder(judgment, "wb-graph-schema")[0].textContent, "basin-finding");
});

test("selecting a node lights what it names and dims what it does not", () => {
  /*
   * The conclusion and its eight findings. Dimmed rather than hidden: a node with no relation to the
   * selection is still in the store, and removing it would say the store is smaller than it is.
   */
  const panel = mount(knowledgePanel);
  const nodes = classesUnder(panel.body, "wb-graph-node");
  nodes.find((n) => n.dataset?.itemId?.startsWith("f886118dc918")).dispatch("click");
  assert.equal(classesUnder(panel.body, "is-selected").filter((n) => n.className.includes("wb-graph-node")).length, 1);
  assert.equal(classesUnder(panel.body, "is-related").length, 8);
  assert.equal(classesUnder(panel.body, "is-dimmed").length, 34);
  // And the payload opens beside it, with the references it rests on.
  assert.match(panel.text(), /REFERENCES/i);
});

test("a round trip through the store is marked on the node it happened to", () => {
  // Written by this run and read back by it. Two rows in a list; a loop in a graph.
  const panel = mount(knowledgePanel);
  const marked = classesUnder(panel.body, "is-roundtrip");
  assert.equal(marked.length, 2);
  assert.match(panel.text(), /2 round trips/);
  assert.match(panel.text(), /carries the store's authority rather than its own provenance/);
});

test("the graph says when the run did its writing, which a list cannot", () => {
  // Every fact was stored in the last twelve per cent of the run: it reasons, then records.
  const panel = mount(knowledgePanel);
  assert.match(panel.text(), /10 writes, the first at call 121 of 137/);
  assert.match(panel.text(), /last 12% of the run/);
  assert.match(panel.text(), /Same-schema items sit near each other and are never joined by a line/);
});

test("the scrubber shows the store as it stood, not as it ended", () => {
  const panel = mount(knowledgePanel);
  const scrub = classesUnder(panel.body, "wb-graph-scrub")[0];
  scrub.value = "120";
  scrub.dispatch("input");
  // Before the first write at call 121: everything this run stored is gone, and what the store
  // already held stays, because the run did not put it there.
  const shown = classesUnder(panel.body, "wb-graph-node").filter((n) => !n.hidden);
  assert.equal(shown.length, 33);
  assert.match(panel.text(), /call 120 — 33 of 43 items/);
});

test("switching to list gives back the table, and remembers the choice", () => {
  const panel = mount(knowledgePanel, { mode: "list" });
  assert.equal(classesUnder(panel.body, "wb-graph").length, 0);
  assert.ok(classesUnder(panel.body, "wb-store-row").length > 0);
});

test("progress pinned as a strip is its own rendering, not the panel squeezed", () => {
  /*
   * Squeezing the panel's blocks into the strip put four full-width sections above the workspace and
   * pushed the panels off the bottom of the screen — a strip taking the room the thing it describes
   * needed. The strip carries the same findings and none of the prose that explains them.
   */
  const strip = mount(progressPanel, { strip: true });
  const text = strip.text();
  assert.match(text, /REJECTED/);
  assert.match(text, /30\/116 done/);
  assert.match(text, /2 NEVER ATTEMPTED/);
  assert.match(text, /9 kinds · 20 switches/);
  assert.match(text, /TOOL TIME NOT MEASURED/);
  assert.match(text, /1 REFUSED/);
  // No paragraphs: every one of them explains the block above it, which is a panel's job.
  assert.equal(classesUnder(strip.body, "wb-note").length, 0);
  assert.equal(classesUnder(strip.body, "wb-progress-block").length, 0);

  // And the docked form still renders the full thing, prose and all.
  const panel = mount(progressPanel);
  assert.ok(classesUnder(panel.body, "wb-progress-block").length >= 4);
  assert.ok(classesUnder(panel.body, "wb-note").length > 0);
});

test("a failure in the strip still selects its call", () => {
  const strip = mount(progressPanel, { strip: true });
  const link = classesUnder(strip.body, "wb-progress-link").find((n) => n.textContent === "call-30");
  link.dispatch("click");
  assert.deepEqual(strip.published.at(-1).selection, { kind: "call", callID: "call-30" });
  assert.ok(link.classList.contains("is-selected"));
});

/* ------------------------------------------------------------------------------------- the map */

test("the map names the call behind every layer, and marks the ones it could not draw", () => {
  /*
   * The whole difference from a PNG. A picture of a map claims the georeferencing was right and
   * nothing in it can be clicked to check; a legend row per layer with the call that produced it can.
   */
  const panel = mount(mapPanel);
  const text = panel.text();
  assert.match(text, /Elevation — cobalt_basin/);
  assert.match(text, /call-7/);
  assert.match(text, /NOT PLACED/);
  assert.match(text, /no bounds recorded/);
  assert.match(text, /REPROJECTED/);
  // Every one of the 26 stations is outside the terrain tile the run analysed.
  assert.match(text, /26 total · 0 in this extent/);
  assert.match(text, /OUTSIDE THIS EXTENT/);
  // A layer that ranks rather than delineates, with nothing scoring it.
  assert.match(text, /UNVALIDATED/);
});

test("the registration verdict is in the title bar, said once", () => {
  const panel = mount(mapPanel);
  assert.match(panel.handle.subtitle(), /REGISTRATION UNCHECKED/);
  // The toolbar carries only what the title bar has no room for: which layer, and the residual of
  // this view's own projection.
  assert.match(panel.text(), /±0\.00 m/);
  assert.equal((panel.text().match(/REGISTRATION UNCHECKED/g) ?? []).length, 0, "not repeated on the page");
});

test("the scrub axis moves the readout and says that is all it moves", () => {
  /*
   * The sweep recorded a volume at each of five water levels and no outline for any of them. A shape
   * interpolated to fill the frame would be five lakes nobody computed.
   */
  const panel = mount(mapPanel);
  assert.match(panel.text(), /water level/);
  assert.match(panel.text(), /2200 m/);
  assert.match(panel.text(), /6400 Mm³/);
  assert.match(panel.text(), /moves the readout and not the map/);
  assert.match(panel.text(), /5 computed samples/);

  // And it snaps to samples: the slider is indexed by sample, not by the parameter's range.
  const slider = classesUnder(panel.body, "wb-map-slider")[0];
  assert.equal(slider.max, "4");
  assert.equal(slider.step, "1");
  slider.value = "1";
  slider.dispatch("input");
  assert.match(panel.text(), /1900 m/);
  assert.match(panel.text(), /400 Mm³/);
});

test("a layer can be turned off, and the legend still lists it", () => {
  // Hiding a layer changes what is composited; it must not change what a reader can check.
  const panel = mount(mapPanel);
  const before = classesUnder(panel.body, "wb-map-layer").length;
  classesUnder(panel.body, "wb-map-eye")[0].dispatch("click");
  assert.equal(classesUnder(panel.body, "wb-map-layer").length, before);
});

test("clicking a layer's call in the legend selects it", () => {
  const panel = mount(mapPanel);
  const link = classesUnder(panel.body, "wb-link").find((n) => n.textContent === "call-7");
  link.dispatch("click");
  assert.deepEqual(panel.published.at(-1).selection, { kind: "call", callID: "call-7" });
  panel.handle.react({ kind: "call", callID: "call-7" }, "chain");
  assert.ok(classesUnder(panel.body, "wb-map-layer").some((r) => r.classList.contains("is-selected")));
});

test("a run with no georeferenced layers says so", () => {
  const bare = readResearchRun({ chain: [{ n: 1, tool: "t", ok: true, result: {} }] });
  const panel = mount(mapPanel, {}, { run: bare });
  assert.match(panel.text(), /No georeferenced layers in this run/);
});

test("an exported map carries its provenance in the image, not beside it", () => {
  /*
   * The moment a picture leaves the workbench is the moment nobody can click it to find out where it
   * came from — which is the matplotlib PNG again, the exact thing this panel replaces. So the run,
   * the extent, the registration verdict, every visible layer with its producing call and every
   * chip are baked into the pixels rather than offered alongside them.
   */
  const lines = footerLines({
    runID: "run-reference",
    frame: "Elevation — cobalt_basin",
    registration: "REGISTRATION UNCHECKED",
    at: "water level 2200 m",
    legend: [
      { label: "Elevation — cobalt_basin · relief", extent: "1527.9 km²", callID: "call-7", marks: [] },
      { label: "Embedding similarity", extent: "no bounds recorded", callID: "call-95", marks: ["NOT PLACED", "UNVALIDATED"] },
      { label: "Traced runout", extent: "57.1 km", callID: null, marks: ["NO CALL"] },
    ],
  });
  assert.match(lines[0], /run run-reference · Elevation — cobalt_basin · water level 2200 m/);
  assert.equal(lines[1], "REGISTRATION UNCHECKED");
  assert.match(lines[2], /1527\.9 km² — call-7/);
  // The chips travel with it: an unvalidated layer must not become a plain one by being exported.
  assert.match(lines[3], /\[NOT PLACED UNVALIDATED\]/);
  // And a layer with no producing call says so rather than leaving the column blank.
  assert.match(lines[4], /— no call \[NO CALL\]/);
});

test("the light is a control, not a constant baked into a render script", () => {
  /*
   * §7.8.5 puts it in the UI on purpose: which way the sun falls decides which ridges read as ridges
   * and which read as valleys, and a reader checking a traced path against terrain has to move it.
   */
  const panel = mount(mapPanel);
  const row = classesUnder(panel.body, "wb-map-sun")[0];
  const inputs = classesUnder(row, "wb-input");
  assert.equal(inputs.length, 3, "azimuth, altitude and vertical exaggeration");
  assert.equal(inputs[0].value, "315");
  assert.equal(inputs[1].value, "45");
  assert.equal(inputs[2].value, "2");

  // A value outside the range is put back rather than clamped silently, so a number somebody typed
  // and a number the panel chose never look the same in the box.
  inputs[1].value = "400";
  inputs[1].dispatch("change");
  assert.equal(classesUnder(panel.body, "wb-map-sun")[0] && inputs[1].value, "45");

  // A value inside it takes, and the map is redrawn from it.
  inputs[0].value = "135";
  inputs[0].dispatch("change");
  assert.equal(classesUnder(panel.body, "wb-map-sun")[0].children.length, 4, "label plus three fields");
  assert.equal(classesUnder(classesUnder(panel.body, "wb-map-sun")[0], "wb-input")[0].value, "135");
});

test("the sun row is hidden when nothing on the frame is relief", () => {
  // A control over nothing teaches somebody it does nothing.
  const flat = readResearchRun({
    terrain: { grids: [] },
    catalogues: { stations: [{ network: "N", station: "S", latitude: 1, longitude: 1 }] },
  });
  const panel = mount(mapPanel, {}, { run: flat });
  const row = classesUnder(panel.body, "wb-map-sun")[0];
  if (row !== undefined) assert.equal(row.hidden, true);
});

test("a hover names the layer its value came from", () => {
  /*
   * Two rasters over one frame have two values at every pixel, and a bare number is a number from
   * whichever of them somebody assumes.
   */
  const grid = {
    width: 2, height: 2, values: [[100, 200], [300, null]], min: 100, max: 300,
    bounds: [0, 0, 2, 2], crs: "EPSG:4326", units: "m", decimation: 1,
  };
  const layer = {
    layerID: "a", kind: "raster", label: "Elevation", callID: "call-1", derivationID: null,
    crs: "EPSG:4326", bounds: [0, 0, 2, 2], pixelSize: null, opacity: 1, visible: true,
    validation: null, extent: null, grid, geometry: null, at: null,
  };
  assert.deepEqual(readValue([layer], 0.5, 1.5), { label: "Elevation", value: 100, unit: "m" });
  assert.deepEqual(readValue([layer], 1.5, 1.5), { label: "Elevation", value: 200, unit: "m" });
  // A cell with no data is not a zero: it falls through to whatever is under it, and to nothing here.
  assert.equal(readValue([layer], 1.5, 0.5), null);
  // Outside the layer is nothing, not the nearest edge.
  assert.equal(readValue([layer], 9, 9), null);
  assert.equal(readValue([{ ...layer, visible: false }], 0.5, 1.5), null);
});
