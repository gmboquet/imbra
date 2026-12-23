import assert from "node:assert/strict";
import test from "node:test";

const { withAskedQuestions } = await import("../dist/src/asked-questions.js");

/*
 * Found on 2026-09-29: with no conversation open, a stand-up answer was on screen with nothing above it.
 * Its reasoning model had streamed thousands of events, and the question had left the window.
 */

const post = (postId, eventType, subjectId, summary = postId) => ({ postId, eventType, subjectId, summary, author: eventType === "problem.submitted" ? "you" : "agent",
  kind: "utterance", occurredAt: "2026-09-29T08:05:00Z", problemId: `problem-${subjectId}`, parentProblemId: null, addressedTo: null });

test("a reply whose question left the window is put back under the question the daemon kept", () => {
  const posts = [post("q1", "problem.submitted", "run-1"), post("a1", "assistant_text", "run-1"), post("u2", "usage", "run-2"),
    post("a2", "assistant_text", "run-2"), post("a2b", "assistant.completed", "run-2")];
  const first = withAskedQuestions(posts, new Map());
  assert.deepEqual(first.missing, ["run-2"], "only the run with no question is asked about, once");
  assert.deepEqual(first.posts.map((p) => p.postId), ["q1", "a1", "u2", "a2", "a2b"], "nothing is invented before the daemon says");

  const turns = new Map([["run-2", { runId: "run-2", objective: "Who reviews the L30 tie?", reply: null, at: "2026-09-29T08:00:00Z", model: null }]]);
  const second = withAskedQuestions(posts, turns);
  assert.deepEqual(second.missing, []);
  assert.deepEqual(second.posts.map((p) => p.postId), ["q1", "a1", "asked:run-2", "u2", "a2", "a2b"], "before the run's first post, whatever it is");
  const asked = second.posts[2];
  assert.deepEqual([asked.author, asked.eventType, asked.summary, asked.occurredAt, asked.subjectId, asked.problemId],
    ["you", "problem.submitted", "Who reviews the L30 tie?", "2026-09-29T08:00:00Z", "run-2", "problem-run-2"], "in the run's own thread");
});

test("a run the daemon could not place is left as it was, and not asked about again", () => {
  const posts = [post("a1", "assistant_text", "run-1")];
  const found = withAskedQuestions(posts, new Map([["run-1", null]]));
  assert.deepEqual(found.missing, []);
  assert.deepEqual(found.posts.map((p) => p.postId), ["a1"]);
});
