import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();
const { setLocale } = await import("./i18n-fixture.mjs");
const { heldFor, labelIcon, drawIcon, noteDeliveries, readRunControl, runControlView, steerId, PAUSE_ICON, RESUME_ICON } =
  await import("../dist/src/run-control.js");
const { projectInteraction } = await import("../dist/src/interaction-model.js");
const { postsFrom } = await import("../dist/src/space-model.js");
const { renderMessengerView, worthShowing } = await import("../dist/src/messenger-view.js");
const { REPEATABLE_COMMANDS } = await import("../dist/src/app.js");

/*
 * The composer said "Sending…" for as long as a run lasted, while the model was plainly doing
 * something else, and the only thing anybody could do to the run was stop it. The daemon now publishes
 * what a run can do and what it is doing (`imbra.app:run_control`); these read it.
 */

const published = (over = {}) => ({ run_id: "run-1", kind: "text", pause: "running", can_pause: true, can_steer: true, waiting: 0, ...over });

test("the published controls are read defensively, and nothing published means nothing running", () => {
  assert.equal(readRunControl(null), null);
  assert.equal(readRunControl({ pause: "paused" }), null, "without a run there is nothing to control");
  assert.deepEqual(readRunControl(published({ pause: "sideways", kind: "novel", waiting: -2 })), {
    runId: "run-1", kind: "text", pause: "running", canPause: true, canSteer: true, waiting: 0,
  });
});

test("while the message travels only stop is offered, and Sending… is true only then", () => {
  const view = runControlView(readRunControl(published()), { mine: true, submitting: true, requested: null });
  assert.equal(view.stop, true);
  assert.equal(view.pause, null);
  assert.equal(view.send, "message");
});

test("a working run offers pause and stop, and the box adds to it", () => {
  const view = runControlView(readRunControl(published()), { mine: true, submitting: false, requested: null });
  assert.equal(view.pause?.action, "pause");
  assert.equal(view.stop, true);
  assert.equal(view.send, "steer");
  assert.equal(view.state, null, "nothing to say that the buttons do not already say");
  assert.match(view.placeholder, /next step/);
});

test("a pause is shown as asked for until the run has actually parked, then as in effect", () => {
  const asked = runControlView(readRunControl(published()), { mine: true, submitting: false, requested: "pause" });
  assert.equal(asked.state, "Pausing after this step…");
  assert.equal(asked.pause?.busy, true, "not pressable twice while the first press is on its way");
  const pausing = runControlView(readRunControl(published({ pause: "pausing" })), { mine: true, submitting: false, requested: null });
  assert.equal(pausing.state, "Pausing after this step…");
  assert.equal(pausing.pause?.action, "resume", "a pause on its way can be taken back");
  assert.match(pausing.placeholder, /next step/, "not called paused while the model is still working");
  const paused = runControlView(readRunControl(published({ pause: "paused" })), { mine: true, submitting: false, requested: null });
  assert.equal(paused.state, "Paused");
  assert.equal(paused.pause?.action, "resume");
  assert.match(paused.placeholder, /resumes/);
});

test("a run that cannot be added to says why instead of taking the words and losing them", () => {
  const comparison = runControlView(readRunControl(published({ kind: "comparison", can_steer: false })), { mine: true, submitting: false, requested: null });
  assert.equal(comparison.send, "blocked");
  assert.match(comparison.blockedBecause, /comparison/);
  assert.equal(comparison.pause?.action, "pause", "a comparison can still be held between models");
  const picture = runControlView(readRunControl(published({ kind: "picture", can_pause: false, can_steer: false })), { mine: true, submitting: false, requested: null });
  assert.equal(picture.pause, null, "a picture has no steps to hold between");
  assert.equal(picture.stop, true);
  assert.match(picture.blockedBecause, /picture/);
});

test("another conversation's run gets no controls here", () => {
  const view = runControlView(readRunControl(published()), { mine: false, submitting: false, requested: null });
  assert.deepEqual([view.pause, view.stop, view.send], [null, false, "message"]);
});

test("a message seen arriving stays arrived, even after its event leaves the window", () => {
  const pending = [{ id: "s1", text: "a", conversationId: "c", runId: "run-1", at: "", delivered: false },
    { id: "s2", text: "b", conversationId: "c", runId: "run-1", at: "", delivered: false }];
  assert.equal(noteDeliveries(pending, [{ event_type: "assistant_text", payload: {} }]), pending, "unchanged means the same array");
  const seen = noteDeliveries(pending, [{ event_type: "steered", payload: { id: "s1", text: "a" } }]);
  assert.deepEqual(seen.map((s) => s.delivered), [true, false]);
  assert.deepEqual(noteDeliveries(seen, []).map((s) => s.delivered), [true, false]);
  assert.match(steerId(), /^steer-[a-z0-9]+-[a-z0-9]+$/, "an id the daemon accepts");
});

test("an icon button is relabelled without losing its drawing", () => {
  const button = document.createElement("button");
  drawIcon(button, PAUSE_ICON);
  labelIcon(button, "Pause this run");
  assert.equal(button.getAttribute("aria-label"), "Pause this run");
  assert.equal(button.getAttribute("title"), "Pause this run");
  assert.equal(button.children.length, 1, "the icon is still there");
  drawIcon(button, RESUME_ICON);
  assert.equal(button.children.length, 1, "redrawn, not stacked");
  assert.equal(button.dataset.icon, RESUME_ICON);
});

test("a stop is sent afresh every time, so the daemon cannot answer it with an earlier run's receipt", () => {
  assert.ok(REPEATABLE_COMMANDS.has("run.stop"));
});

/* --------------------------------------------------------------------------- in the conversation */

const event = (event_type, payload, sequence = 1) => ({
  event_id: `e${sequence}`, stream_id: "s", sequence, subject_id: "run-1", subject_revision: sequence,
  occurred_at: "2026-09-22T10:00:00Z", event_type, payload, artifacts: [], causation_id: null,
});
const project = (events) => postsFrom(events.map(projectInteraction), () => ({ problemId: null, parentProblemId: null }));

test("a line added to a running run is the person's own message, in full, where it reached the model", () => {
  const long = "use the 2019 survey instead ".repeat(300).trim();
  const [added] = project([event("steered", { type: "steered", id: "s1", text: long })]);
  assert.equal(added.author, "you");
  assert.equal(added.summary, long, "not clipped like a status line");
  assert.equal(added.completeMessage, true);
  assert.equal(worthShowing(added), true);
});

test("a line added mid-answer splits the answer, so two replies are not glued into one", () => {
  const posts = project([
    event("assistant_text", { type: "assistant_text", text: "Reading the " }, 1),
    event("steered", { type: "steered", id: "s1", text: "skip 2018" }, 2),
    event("assistant_text", { type: "assistant_text", text: "Skipping 2018." }, 3),
  ]);
  assert.deepEqual(posts.map((p) => [p.author, p.summary]), [["assistant", "Reading the"], ["you", "skip 2018"], ["assistant", "Skipping 2018."]]);
});

test("a pause, its end, and words that never arrived are each a line in the conversation", () => {
  const [paused, resumed, lost] = project([
    event("paused", { type: "paused" }, 1),
    event("resumed", { type: "resumed", heldMs: 125_000 }, 2),
    event("steer_undelivered", { type: "steer_undelivered", messages: [{ id: "s1", text: "a" }, { id: "s2", text: "b" }] }, 3),
  ]);
  assert.equal(paused.summary, "Paused.");
  assert.equal(resumed.summary, "Resumed after 2 minutes.");
  assert.match(lost.summary, /2 messages added to this run never reached the model/);
  for (const post of [paused, resumed, lost]) assert.equal(worthShowing(post), true);
});

test("the lines read in the reader's language", () => {
  setLocale("zh-Hans");
  try {
    assert.equal(project([event("paused", { type: "paused" })])[0].summary, "已暂停。");
    assert.equal(heldFor(30_000), "30 秒");
  } finally {
    setLocale("en");
  }
  assert.equal(heldFor(1_000), "1 second");
  assert.equal(heldFor(90 * 60_000), "1.5 hours");
});

test("a message waiting for the model's next step says so on the message", () => {
  const root = document.createElement("div");
  const waiting = { postId: "steer:s1", author: "you", kind: "utterance", eventType: "steered", summary: "skip 2018",
    occurredAt: "2026-09-22T10:00:00Z", problemId: null, parentProblemId: null, addressedTo: null, status: "waiting" };
  renderMessengerView(root, [{ problemId: null, posts: [waiting], replies: [] }], [], { me: "you" });
  const all = [];
  const walk = (node) => { all.push(node); for (const child of node.children ?? []) walk(child); };
  walk(root);
  const row = all.find((n) => n.dataset?.postId === "steer:s1");
  assert.equal(row?.dataset.pending, "true");
  assert.ok(all.some((n) => n.textContent === "Waiting for the model's next step"));
});

test("under a run that already said Stopped, the session's Aborted. is not a second ending", async () => {
  const { onlyOnce } = await import("../dist/src/messenger-view.js");
  const line = (eventType, summary, problemId = "prob-1") => ({ postId: `${eventType}-${problemId}`, author: "platform", kind: "system", eventType, summary,
    occurredAt: "2026-09-22T10:00:00Z", problemId, parentProblemId: null, addressedTo: null, status: null });
  const stopped = onlyOnce([line("run.stopped", "Stopped. What it had already done is kept; it was not asked to undo anything."), line("error", "Aborted.")]);
  assert.deepEqual(stopped.map((p) => p.eventType), ["run.stopped"]);
  const aborted = onlyOnce([line("error", "Aborted.", "prob-2")]);
  assert.deepEqual(aborted.map((p) => p.summary), ["Aborted."], "with no stop of its own, it is the only word on why the run ended");
});

test("a verdict is sent afresh every time, so changing your mind back is recorded rather than answered with the first receipt", () => {
  assert.ok(REPEATABLE_COMMANDS.has("feedback.verdict"));
});
