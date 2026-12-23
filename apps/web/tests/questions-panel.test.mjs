import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { questionsPanel } = await import("../dist/src/panel-questions.js");
const { readQuestions } = await import("../dist/src/question-records.js");

function textOf(node) {
  if (node === undefined || node === null) return "";
  const own = node.textContent ?? "";
  return [own, ...(node.children ?? []).map(textOf)].join(" ");
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function mount({ routes = {}, problemID = "case-penobscot" } = {}) {
  const body = document.createElement("div");
  const handle = questionsPanel.mount(body, {
    instanceID: "questions-under-test",
    params: { questions: routes, problemID },
    run: null,
    bus: { selection: null, subscribe: () => () => {}, publish() {} },
    setParams() {},
    reveal() {},
  });
  return { body, handle };
}

const assessment = (over = {}) => ({
  assessmentId: "a1", text: "No: held-out calibration failed.", supports: [], challenges: [],
  snapshot: { snapshotId: "knowledge-1", at: null }, recordedAt: "2026-09-14T00:00:00Z", ...over,
});
const question = (over = {}) => ({
  questionId: "q1", text: "Is the L-30 flank worth the next commitment?", problemId: "case-penobscot",
  state: "open", assessments: [assessment()], askedAt: "",
  standing: { state: "open", current: assessment(), superseded: 0, assessedOnOldEvidence: false, because: "still on it" },
  ...over,
});

test("a gateway with no question route says so, rather than showing an empty list", async () => {
  const { body } = mount({ routes: {} });
  await settle();
  assert.match(textOf(body), /cannot record questions/);
  assert.doesNotMatch(textOf(body), /No questions recorded/);
});

test("a question nobody has assessed is not shown as an unknown answer", async () => {
  /*
   * The distinction this panel exists to keep. An empty record and a finding of ignorance are
   * different things, and showing the first as the second invents work nobody did.
   */
  const { body } = mount({
    routes: { list: async () => ({ questions: [question({
      assessments: [],
      standing: { state: "open", current: null, superseded: 0, assessedOnOldEvidence: false, because: "nobody has" },
    })] }) },
  });
  await settle();
  assert.match(textOf(body), /Nobody has assessed this/);
  assert.match(textOf(body), /not the same as the answer being unknown/);
});

test("an assessment made on superseded evidence is flagged", async () => {
  const { body } = mount({
    routes: { list: async () => ({ questions: [question({
      standing: { state: "open", current: assessment(), superseded: 0, assessedOnOldEvidence: true, because: "moved to knowledge-9" },
    })] }) },
  });
  await settle();
  assert.match(textOf(body), /evidence the workspace has moved past/);
});

test("earlier assessments are kept and reachable, not overwritten", async () => {
  const older = assessment({ assessmentId: "a0", text: "Probably: the inversion supports it." });
  const { body } = mount({
    routes: { list: async () => ({ questions: [question({
      assessments: [older, assessment()],
      standing: { state: "open", current: assessment(), superseded: 1, assessedOnOldEvidence: false, because: "ok" },
    })] }) },
  });
  await settle();
  assert.match(textOf(body), /1 earlier assessments kept/);
  const toggle = body.querySelectorAll("button").find((b) => b.className?.includes("question-history"));
  toggle.dispatch("click");
  assert.match(textOf(body), /Probably: the inversion supports it/);
});

test("the newest assessment is not repeated inside its own history", async () => {
  const older = assessment({ assessmentId: "a0", text: "older one" });
  const { body } = mount({
    routes: { list: async () => ({ questions: [question({
      assessments: [older, assessment()],
      standing: { state: "open", current: assessment(), superseded: 1, assessedOnOldEvidence: false, because: "ok" },
    })] }) },
  });
  await settle();
  body.querySelectorAll("button").find((b) => b.className?.includes("question-history")).dispatch("click");
  const past = body.querySelectorAll("li").filter((li) => li.className?.includes("question-past-item"));
  assert.equal(past.length, 1);
  assert.equal(past[0].textContent, "older one");
});

test("recording an assessment appends through the route and does not send a snapshot", async () => {
  const sent = [];
  const { body } = mount({
    routes: {
      list: async () => ({ questions: [question()] }),
      assess: async (input) => { sent.push(input); return { question: question() }; },
    },
  });
  await settle();
  body.querySelectorAll("button").find((b) => b.className?.includes("question-assess")).dispatch("click");
  const field = body.querySelectorAll("input").at(-1);
  field.value = "Now: the channel explains it.";
  body.querySelectorAll("button").find((b) => b.className?.includes("wb-button") && b.textContent?.includes("believed")).dispatch("click");
  await settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].assessment, "Now: the channel explains it.");
  assert.equal("snapshot" in sent[0], false, "no snapshot may travel from the client");
});

test("a read that fails says why, rather than reading as an empty workspace", async () => {
  const { body } = mount({ routes: { list: async () => { throw new Error("connection refused"); } } });
  await settle();
  assert.match(textOf(body), /could not be read/);
  assert.match(textOf(body), /connection refused/);
});

test("an unreadable record is dropped, never repaired", () => {
  const read = readQuestions({ questions: [question(), { questionId: "x" }, { text: "no id" }, "nope"] });
  assert.deepEqual(read.map((q) => q.questionID), ["q1"]);
});

test("a payload with no standing does not get one invented", () => {
  const read = readQuestions({ questions: [question({ standing: undefined })] });
  assert.equal(read[0].standing, null);
});

test("the panel definition is what the dock expects", () => {
  assert.equal(questionsPanel.type, "questions");
  // A question is what the selection is looked at *for*, not a view of it.
  assert.deepEqual(questionsPanel.expresses, []);
});

const buttonWith = (body, className) => body.querySelectorAll("button").find(b => b.className?.includes(className));
const type = (field, value) => { field.value = value; field.dispatch("input"); };

test("question and assessment drafts survive reviewing another question", async () => {
  const { body } = mount({ routes: {
    list: async () => ({ questions: [question(), question({ questionId: "q2" })] }),
    ask: async () => ({}), assess: async () => ({}),
  } });
  await settle();
  type(body.querySelectorAll("input")[0], "Unsaved question");
  buttonWith(body, "question-assess").dispatch("click");
  assert.equal(body.querySelectorAll("input")[0].value, "Unsaved question");
  type(body.querySelectorAll("input")[1], "Unsaved assessment");
  buttonWith(body, "question-assess").dispatch("click");
  buttonWith(body, "question-assess").dispatch("click");
  assert.equal(body.querySelectorAll("input")[1].value, "Unsaved assessment");
});

test("a failed assessment keeps the draft, list and retry action", async () => {
  let attempts = 0;
  const { body, handle } = mount({ routes: {
    list: async () => ({ questions: [question()] }),
    assess: async () => { if (++attempts === 1) throw new Error("Save unavailable"); return {}; },
  } });
  await settle();
  buttonWith(body, "question-assess").dispatch("click");
  type(body.querySelectorAll("input")[0], "Keep this evidence assessment");
  buttonWith(body, "wb-button").dispatch("click");
  await settle();
  assert.match(textOf(body), /Save unavailable/);
  assert.equal(handle.subtitle(), "Save unavailable");
  assert.match(textOf(body), /L-30 flank/);
  assert.equal(body.querySelectorAll("input")[0].value, "Keep this evidence assessment");
  assert.equal(buttonWith(body, "wb-button").disabled, false);
  buttonWith(body, "wb-button").dispatch("click");
  await settle();
  assert.equal(attempts, 2);
  assert.doesNotMatch(handle.subtitle(), /Save unavailable/);
  assert.equal(body.querySelectorAll("input").length, 0);
});

test("failed question submission preserves its draft and permits retry", async () => {
  const { body } = mount({ routes: {
    list: async () => ({ questions: [question()] }),
    ask: async () => { throw new Error("Question not saved"); },
  } });
  await settle();
  type(body.querySelectorAll("input")[0], "Keep my question");
  buttonWith(body, "wb-button").dispatch("click");
  await settle();
  assert.equal(body.querySelectorAll("input")[0].value, "Keep my question");
  assert.equal(buttonWith(body, "wb-button").disabled, false);
  assert.match(textOf(body), /Question not saved/);
});

test("pending submission remains disabled across redraws and preserves newer typing", async () => {
  let resolveAsk;
  let calls = 0;
  const { body } = mount({ routes: {
    list: async () => ({ questions: [question()] }),
    ask: () => { calls++; return new Promise(resolve => { resolveAsk = resolve; }); },
    assess: async () => ({}),
  } });
  await settle();
  type(body.querySelectorAll("input")[0], "First question");
  buttonWith(body, "wb-button").dispatch("click");
  type(body.querySelectorAll("input")[0], "Next question");
  buttonWith(body, "question-assess").dispatch("click");
  assert.equal(buttonWith(body, "wb-button").disabled, true);
  buttonWith(body, "wb-button").dispatch("click");
  assert.equal(calls, 1);
  resolveAsk({});
  await settle();
  assert.equal(body.querySelectorAll("input")[0].value, "Next question");
  assert.equal(buttonWith(body, "wb-button").disabled, false);
});
