import assert from "node:assert/strict";
import { test } from "node:test";
import {
  needsYou,
  parseAddress,
  postsFrom,
  routeByDescription,
  threadsFrom,
} from "../dist/src/space-model.js";

const roster = [
  {
    agentId: "runner",
    displayName: "Runner",
    description: "carry out one narrow mechanical subtask and report what happened",
    capabilities: ["edit", "write"],
    maxConcurrency: 2,
  },
  {
    agentId: "modeling",
    displayName: "Modeling",
    description: "fit certify and quantify uncertainty for probabilistic models",
    capabilities: ["python"],
    maxConcurrency: 1,
  },
];

test("an unaddressed post goes to the participant whose description fits", () => {
  assert.equal(routeByDescription("fit a model and quantify uncertainty", roster), "modeling");
  assert.equal(routeByDescription("edit this file, one narrow subtask", roster), "runner");
});

// A post nobody obviously owns should be addressed by a human, not assigned to whoever sorted first.
test("a post nothing matches is routed to nobody rather than to the first participant", () => {
  assert.equal(routeByDescription("what is the weather in Lisbon", roster), null);
  assert.equal(routeByDescription("", roster), null);
});

test("addressing a participant by name is a routing hint, not a different action", () => {
  assert.deepEqual(parseAddress("@modeling fit this", roster), { to: "modeling", body: "fit this" });
  assert.deepEqual(parseAddress("@Runner do the thing", roster), { to: "runner", body: "do the thing" });
});

// Swallowing an unknown name would change what the author said.
test("an unknown name stays part of the message", () => {
  const { to, body } = parseAddress("@nobody please help", roster);
  assert.equal(to, null);
  assert.equal(body, "@nobody please help");
});

test("a post with no address is left unaddressed", () => {
  assert.deepEqual(parseAddress("just a message", roster), { to: null, body: "just a message" });
});

const entry = (over = {}) => ({
  eventID: "e1",
  sequence: 1,
  revision: 1,
  occurredAt: "2026-01-01T00:00:00.000Z",
  kind: "execution.step",
  summary: "did a thing",
  status: null,
  artifacts: [],
  ...over,
});

test("events project into posts, keeping the sanitised summary", () => {
  const posts = postsFrom([entry({ kind: "approval.requested", summary: "send the email?" })], () => ({
    problemId: "p1",
    parentProblemId: null,
  }));
  assert.equal(posts.length, 1);
  assert.equal(posts[0].kind, "approval");
  assert.equal(posts[0].summary, "send the email?");
  assert.equal(posts[0].problemId, "p1");
});

test("a client event is authored by you; a platform one is not", () => {
  const mine = postsFrom([entry({ kind: "client.command.submitted" })], () => ({ problemId: null, parentProblemId: null }));
  const theirs = postsFrom([entry({ kind: "execution.step" })], () => ({ problemId: null, parentProblemId: null }));
  assert.equal(mine[0].author, "you");
  assert.equal(theirs[0].author, "platform");
});

// A thread is a child problem, so the hierarchy is the platform's rather than one the client invented.
test("replies nest under the problem they are children of", () => {
  const posts = [
    { postId: "a", author: "you", kind: "utterance", summary: "root", occurredAt: "", problemId: "p1", parentProblemId: null, addressedTo: null, status: null },
    { postId: "b", author: "platform", kind: "progress", summary: "child", occurredAt: "", problemId: "p2", parentProblemId: "p1", addressedTo: null, status: null },
  ];
  const threads = threadsFrom(posts);
  assert.equal(threads.length, 1, "one root");
  assert.equal(threads[0].problemId, "p1");
  assert.equal(threads[0].replies.length, 1);
  assert.equal(threads[0].replies[0].problemId, "p2");
});

// A page boundary must not make work disappear.
test("a reply whose parent is not on this page stays visible at the top level", () => {
  const posts = [
    { postId: "b", author: "platform", kind: "progress", summary: "orphan", occurredAt: "", problemId: "p2", parentProblemId: "p-elsewhere", addressedTo: null, status: null },
  ];
  const threads = threadsFrom(posts);
  assert.equal(threads.length, 1);
  assert.equal(threads[0].problemId, "p2", "hidden under an absent parent would be worse than unnested");
});

// Highlighting everything would highlight nothing; deciding is the human's job in the space.
test("only an undecided approval asks for a person", () => {
  const post = (over) => ({ postId: "x", author: "platform", kind: "approval", summary: "", occurredAt: "", problemId: null, parentProblemId: null, addressedTo: null, status: null, ...over });
  assert.equal(needsYou(post({})), true);
  assert.equal(needsYou(post({ status: "decided" })), false);
  assert.equal(needsYou(post({ kind: "progress" })), false);
  assert.equal(needsYou(post({ kind: "result" })), false);
});

/** One streamed reply, as the daemon actually emits it: one event per chunk, spaces leading. */
const streamedChunks = ["The", " capital", " of", " Nebraska", " is", " **", "Lincoln", "**."];

const streamEntry = (i, kind, summary, subjectId) => ({
  eventID: `event-${i}`,
  sequence: i,
  revision: 1,
  occurredAt: "2026-09-03T00:00:00Z",
  kind,
  summary,
  status: null,
  artifacts: [],
  subjectId,
});

const noProblem = () => ({ problemId: null, parentProblemId: null });

test("a streamed reply is one message, not one per chunk", () => {
  const entries = streamedChunks.map((c, i) => streamEntry(i, "assistant_text", c, "run-1"));

  const posts = postsFrom(entries, noProblem);

  assert.equal(posts.length, 1, "eight chunks must not become eight chat bubbles");
  // The spaces live at the START of each chunk, so trimming per chunk yields "ThecapitalofNebraska".
  assert.equal(posts[0].summary, "The capital of Nebraska is **Lincoln**.");
  // Identity is the run and the event the reply began on — neither depends on what else the window
  // holds. A later read that begins part-way through gets a later id, and the archive removes that tail
  // beside the whole reply (see transcript-archive.test.mjs).
  assert.equal(posts[0].postId, "assistant:run-1@event-0");
});

test("a reply keeps its identity when the reply before it leaves the window", () => {
  /*
   * Replies were numbered within the window, `assistant:<run>` and then `#2`. Once the first had rolled
   * out, the second was numbered first, took the first one's id, and the archive kept the longer of the
   * two: ["First answer.", "Second answer, which is longer."] became the second alone.
   */
  const first = streamEntry(3, "assistant_text", "First answer.", "run-1");
  const step = streamEntry(4, "step", "2", "run-1");
  const second = streamEntry(5, "assistant_text", "Second answer, which is longer.", "run-1");
  const whole = postsFrom([first, step, second], noProblem).map((p) => p.postId);
  const rolled = postsFrom([step, second], noProblem).map((p) => p.postId);
  assert.equal(whole.length, 2);
  assert.notEqual(whole[0], whole[1]);
  assert.deepEqual(rolled, [whole[1]], "the second reply took another id once the first had gone");
});

test("a run's completed text stands in for chunks the window does not hold, and only then", () => {
  const chunks = [
    streamEntry(1, "assistant_text", "Two", "run-1"),
    streamEntry(2, "step", "2", "run-1"),
    streamEntry(3, "assistant_text", " answers.", "run-1"),
  ];
  const done = { ...streamEntry(4, "assistant.completed", "Two answers.", "run-1") };
  // Every chunk is here: the replies keep their own boundaries, and the completed text adds nothing.
  assert.deepEqual(postsFrom([...chunks, done], noProblem).map((p) => p.summary), ["Two", "answers."]);
  // The chunks were missed: the completed text is the reply, under an id of its own.
  const repaired = postsFrom([chunks[2], done], noProblem);
  assert.deepEqual(repaired.map((p) => [p.postId, p.summary]), [["assistant:run-1@completed", "Two answers."]]);
});

/*
 * Found in the sandbox, 2026-09-30: a seismic answer opened with "Let me read the velocity table in full"
 * and "Let me read the table directly", written before the model's tool calls. A streamed turn followed by
 * a tool call is working; a reply restored from the finished run is parted where its answer begins.
 */
test("what the model wrote before its tool calls is working, kept apart from the answer", () => {
  const streamed = postsFrom([
    streamEntry(1, "assistant_text", "Let me read the table.", "run-1"),
    streamEntry(2, "tool_call", "read", "run-1"),
    streamEntry(3, "step", "2", "run-1"),
    streamEntry(4, "assistant_text", "The pick at 2.001 s is 2553 m/s.", "run-1"),
  ], noProblem).filter((p) => p.eventType === "assistant_text");
  assert.deepEqual(streamed.map((p) => [p.summary, p.workingNote === true]), [["Let me read the table.", true], ["The pick at 2.001 s is 2553 m/s.", false]]);
  // The turn still streaming is not working yet: nothing has been called after it.
  const live = postsFrom([streamEntry(1, "assistant_text", "Let me read the table.", "run-1")], noProblem);
  assert.equal(live[0].workingNote, undefined);

  const text = "Let me read the table.\n\nThe pick at 2.001 s is 2553 m/s.";
  const restored = postsFrom([{ ...streamEntry(9, "assistant.completed", text, "run-2"), workedTo: "Let me read the table.".length }], noProblem);
  assert.deepEqual(restored.map((p) => [p.summary, p.working]), [["The pick at 2.001 s is 2553 m/s.", "Let me read the table."]]);
  // Nothing to part: the text stands whole.
  const whole = postsFrom([{ ...streamEntry(9, "assistant.completed", text, "run-3"), workedTo: text.length }], noProblem);
  assert.deepEqual(whole.map((p) => [p.summary, p.working]), [[text, undefined]]);
});

test("replies from different runs stay separate messages", () => {
  const posts = postsFrom(
    [
      streamEntry(1, "assistant_text", "42", "run-1"),
      streamEntry(2, "assistant_text", "Lincoln", "run-2"),
    ],
    noProblem,
  );

  assert.equal(posts.length, 2, "two runs are two answers, however adjacent");
});

test("a reply interrupted by another event is not glued to the next one", () => {
  const posts = postsFrom(
    [
      streamEntry(1, "assistant_text", "42", "run-1"),
      streamEntry(2, "problem.submitted", "next question", "run-1"),
      streamEntry(3, "assistant_text", "Lincoln", "run-1"),
    ],
    noProblem,
  );

  assert.deepEqual(
    posts.map((p) => p.summary),
    ["42", "next question", "Lincoln"],
  );
});

test("an agent's reply is attributed to the agent, not to the platform", () => {
  const [post] = postsFrom([streamEntry(1, "assistant_text", "42", "run-1")], noProblem);

  // "platform" is not a word a reader recognises as their counterpart in a conversation.
  assert.equal(post.author, "assistant");
  assert.notEqual(post.author, "platform");
});

test("a reply interrupted by another event is still one message", () => {
  // Joining only neighbouring chunks meant any other event landing mid-reply cut the answer in two:
  // "12 times 12 is 144." arrived as a message reading "12" followed by a message reading the whole
  // sentence — the same answer twice, once mangled.
  const entry = (over) => ({
    eventID: "e", kind: "assistant_text", subjectId: "run-1", summary: "", occurredAt: "2026-09-05T02:17:20.000Z",
    status: null, artifacts: [], ...over,
  });
  const posts = postsFrom(
    [
      entry({ eventID: "a1", summary: "12" }),
      entry({ eventID: "u1", kind: "usage", summary: "" }),
      entry({ eventID: "a2", summary: " times 12 is 144." }),
    ],
    () => ({ problemId: null, parentProblemId: null }),
  );

  const said = posts.filter((p) => p.eventType === "assistant_text");
  assert.equal(said.length, 1, `expected one reply, got ${said.map((p) => p.summary)}`);
  assert.equal(said[0].summary, "12 times 12 is 144.");
  // Keyed by the run and the chunk it began on, so a later read of the same reply is the same message.
  assert.equal(said[0].postId, "assistant:run-1@a1");
});

test("two runs are two messages however close together they are", () => {
  const entry = (id, run, text) => ({
    eventID: id, kind: "assistant_text", subjectId: run, summary: text,
    occurredAt: "2026-09-05T02:17:20.000Z", status: null, artifacts: [],
  });
  const posts = postsFrom(
    [entry("a", "run-1", "first answer"), entry("b", "run-2", "second answer")],
    () => ({ problemId: null, parentProblemId: null }),
  );
  assert.deepEqual(posts.map((p) => p.summary), ["first answer", "second answer"]);
});

/*
 * Two turns are two messages, however close together.
 *
 * Everything between chunks of a streaming reply -- a usage counter, a tool call, a result --
 * happens during that reply and must not cut it in half. A `step` is the runtime beginning another
 * turn, and nothing treated it differently, so a run that answered, acted, and answered again glued
 * both answers into one.
 *
 * Watched on "Reply with exactly: two": the model answered "two", a rescued call ran, the model
 * answered "two" again, and the transcript rendered "twotwo" -- a reply nobody wrote, in a shape that
 * reads as a stutter rather than as two turns.
 */
const ev = (kind, summary, sequence, subjectId = "run-1") => ({
  eventID: `e${sequence}`, sequence, revision: 1, occurredAt: "2026-09-07T00:00:00Z",
  kind, summary, status: null, artifacts: [], subjectId,
});

test("a run that answers, acts, and answers again shows two replies", () => {
  const posts = postsFrom([
    ev("problem.submitted", "Reply with exactly: two", 1),
    ev("step", "1", 2),
    ev("assistant_text", "two", 3),
    ev("tool_call", "edit", 4),
    ev("tool_result", "edit", 5),
    ev("step", "2", 6),
    ev("assistant_text", "two", 7),
  ], () => ({ problemId: "p1", parentProblemId: null }));
  const replies = posts.filter((p) => p.eventType === "assistant_text");
  assert.equal(replies.length, 2, "two turns are two messages");
  assert.deepEqual(replies.map((r) => r.summary), ["two", "two"]);
  assert.notEqual(replies[0].postId, replies[1].postId, "and they are not the same message");
});

test("one streamed reply is still one message, whatever happens during it", () => {
  const posts = postsFrom([
    ev("problem.submitted", "what is 12 times 12", 1),
    ev("step", "1", 2),
    ev("assistant_text", "12 times", 3),
    ev("usage", "", 4),
    ev("tool_call", "bash", 5),
    ev("tool_result", "144", 6),
    ev("assistant_text", " 12 is 144.", 7),
  ], () => ({ problemId: "p1", parentProblemId: null }));
  const replies = posts.filter((p) => p.eventType === "assistant_text");
  assert.equal(replies.length, 1, "a tool call mid-reply does not cut it in half");
  assert.equal(replies[0].summary, "12 times 12 is 144.");
});

test("a step of its own is not a message", () => {
  const posts = postsFrom([ev("problem.submitted", "hello", 1), ev("step", "1", 2)], () => ({ problemId: "p1", parentProblemId: null }));
  assert.equal(posts.filter((p) => p.eventType === "step").length, 0);
});

// On a well tie the synthetic was drawn, kept and attached to the completed event — whose text the
// window already held, so the event was dropped and the reply on screen still only named a path.
test("the files a run produced ride on the reply that is shown, without the completed event's own copy of the text", () => {
  const png = {
    artifact_id: "f".repeat(64), schema_id: "mixle-agent://tool-file/1", schema_version: "1.0.0",
    content_sha256: "f".repeat(64), media_type: "image/png", revision: 1, size_bytes: 163512,
  };
  const text = {
    artifact_id: "a".repeat(64), schema_id: "mixle-agent://result/text/1", schema_version: "1.0.0",
    content_sha256: "a".repeat(64), media_type: "text/plain", revision: 1, size_bytes: 12,
  };
  const chunks = [
    streamEntry(1, "assistant_text", "Here is the", "run-1"),
    streamEntry(2, "assistant_text", " tie.", "run-1"),
  ];
  const done = {
    ...streamEntry(3, "assistant.completed", "Here is the tie.", "run-1"),
    artifacts: [text, png],
    artifactLabels: { [text.artifact_id]: "Complete response.txt", [png.artifact_id]: "synthetic_tie.png" },
  };
  const [reply] = postsFrom([...chunks, done], noProblem);
  assert.equal(reply.summary, "Here is the tie.");
  assert.deepEqual(reply.artifacts, [{ id: png.artifact_id, mediaType: "image/png", label: "synthetic_tie.png" }]);
  // The chunks were missed — the window holds a hundred events, a reply streams hundreds of chunks —
  // so the completed event is the reply. Its figure stays; its copy of the text printed above it does not.
  const [repaired] = postsFrom([done], noProblem);
  assert.equal(repaired.summary, "Here is the tie.");
  assert.deepEqual(repaired.artifacts, [{ id: png.artifact_id, mediaType: "image/png", label: "synthetic_tie.png" }]);
  // Where the daemon cut the text, the file is the rest of the reply and is offered.
  const cut = { ...done, summary: "Here is the tie.\n[Open the complete response file for the remaining text.]" };
  const [truncated] = postsFrom([cut], noProblem);
  assert.deepEqual(truncated.artifacts.map((a) => a.label), ["Complete response.txt", "synthetic_tie.png"]);
});
