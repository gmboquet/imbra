import assert from "node:assert/strict";
import test from "node:test";

import {
  archiveKey, ARCHIVE_LIMIT, lastAsked, merge, readArchive, transcript } from "../dist/src/transcript-archive.js";

const post = (id, at, summary) => ({
  postId: id,
  author: "assistant",
  kind: "system",
  eventType: "assistant_text",
  summary,
  occurredAt: at,
  problemId: null,
  parentProblemId: null,
  addressedTo: null,
  status: null,
});

test("a conversation keeps what it has shown, so a rolled event window does not erase it", () => {
  const first = merge({}, "c1", [post("a", "2026-01-01T00:00:00Z", "hello")]);
  // The daemon's window has moved on and no longer carries "a"; only "b" is visible now.
  const second = merge(first, "c1", [post("b", "2026-01-01T00:01:00Z", "goodbye")]);

  assert.deepEqual(
    transcript(second, "c1").map((p) => p.summary),
    ["hello", "goodbye"],
    "the earlier message must survive its events ageing out",
  );
});

test("re-reading the same events does not duplicate a message", () => {
  const once = merge({}, "c1", [post("a", "2026-01-01T00:00:00Z", "hello")]);
  const twice = merge(once, "c1", [post("a", "2026-01-01T00:00:00Z", "hello")]);

  assert.equal(transcript(twice, "c1").length, 1);
});

test("a message that grew is replaced by the longer version", () => {
  // A streamed reply arrives in chunks and is coalesced; the later read is the fuller sentence.
  const partial = merge({}, "c1", [post("a", "2026-01-01T00:00:00Z", "The capital")]);
  const whole = merge(partial, "c1", [post("a", "2026-01-01T00:00:00Z", "The capital is Lincoln.")]);

  assert.equal(transcript(whole, "c1")[0].summary, "The capital is Lincoln.");
});

test("conversations do not bleed into each other", () => {
  let archive = merge({}, "c1", [post("a", "2026-01-01T00:00:00Z", "mine")]);
  archive = merge(archive, "c2", [post("b", "2026-01-01T00:00:00Z", "yours")]);

  assert.deepEqual(transcript(archive, "c1").map((p) => p.summary), ["mine"]);
  assert.deepEqual(transcript(archive, "c2").map((p) => p.summary), ["yours"]);
});

test("an archive is bounded, and drops the oldest first", () => {
  const many = Array.from({ length: ARCHIVE_LIMIT + 50 }, (_, i) =>
    post(`p${i}`, `2026-01-01T00:${String(i % 60).padStart(2, "0")}:00Z`, `m${i}`),
  );
  const archive = merge({}, "c1", many);

  // Browser storage is small, and an archive that grows without limit eventually refuses to save
  // anything — including the conversation list itself.
  assert.equal(transcript(archive, "c1").length, ARCHIVE_LIMIT);
});

test("one unreadable conversation does not cost the others theirs", () => {
  const storage = {
    getItem: () => JSON.stringify({ good: [post("a", "2026-01-01T00:00:00Z", "kept")], bad: "not an array" }),
  };

  const archive = readArchive(storage);

  assert.deepEqual(transcript(archive, "good").map((p) => p.summary), ["kept"]);
  assert.deepEqual(transcript(archive, "bad"), []);
});

test("an archive written before the fix repairs itself", () => {
  // Every partial read of one streamed reply, kept under a different id — the exact shape the defect
  // produced: the same answer six times, each copy missing more words off the front.
  const whole = "No, I don't think I'll do that. Is there something else?";
  const archive = merge({}, "c1", [
    post("a", "2026-01-01T00:00:00Z", whole),
    post("b", "2026-01-01T00:00:01Z", "I'll do that. Is there something else?"),
    post("c", "2026-01-01T00:00:02Z", "Is there something else?"),
    post("d", "2026-01-01T00:00:03Z", "something else?"),
  ]);

  assert.deepEqual(transcript(archive, "c1").map((p) => p.summary), [whole]);
});

test("a genuinely short reply is not swallowed by a longer one", () => {
  const archive = merge({}, "c1", [
    post("a", "2026-01-01T00:00:00Z", "The capital of Nebraska is Lincoln."),
    post("b", "2026-01-01T00:00:01Z", "Yes."),
  ]);

  // Only an exact character-for-character tail is removed, which "Yes." is not.
  assert.equal(transcript(archive, "c1").length, 2);
});

test("the same message read twice is one message", () => {
  // The same author, the same words, the same instant — one reply read under two ids, not two replies.
  const archive = merge({}, "c1", [
    post("a", "2026-01-01T00:00:00.000Z", "Chile."),
    post("b", "2026-01-01T00:00:00.000Z", "Chile."),
  ]);

  assert.equal(transcript(archive, "c1").length, 1);
});

test("the same words said at different times are two messages", () => {
  const archive = merge({}, "c1", [
    post("a", "2026-01-01T00:00:00.000Z", "Chile."),
    post("b", "2026-01-01T00:05:00.000Z", "Chile."),
  ]);

  // Somebody asking the same question twice has said two things, and a transcript that hides the second
  // is lying about what happened.
  assert.equal(transcript(archive, "c1").length, 2);
});

test("the context packet survives being archived again", () => {
  // The packet arrives on its own event, after the message it belongs to, so the copy archived first
  // has no manifest — and re-archiving the message replaced the annotated version with the bare one.
  // Every stored post came back with nothing to open, and the events it was derived from are gone from
  // the daemon's window within the hour, so this loses "what the model was given here" permanently.
  const bare = { postId: "p1", author: "you", summary: "what is 2 + 2?", occurredAt: "2026-09-05T01:00:00.000Z" };
  const annotated = { ...bare, manifest: "Context: 0 → 4 tokens (+4)" };

  let archive = merge({}, "c1", [bare]);
  archive = merge(archive, "c1", [annotated]);
  assert.equal(transcript(archive, "c1")[0].manifest, "Context: 0 → 4 tokens (+4)");

  // And it is not lost when the bare version is seen again afterwards, which is what a rolling window
  // guarantees will happen.
  archive = merge(archive, "c1", [bare]);
  assert.equal(transcript(archive, "c1")[0].manifest, "Context: 0 → 4 tokens (+4)");
});

test("the first chunk of a reply does not survive beside the whole of it", () => {
  // A reply is rendered the instant its first chunk lands, and that render is archived. Under its own
  // event id the lone fragment was kept as a message in its own right, and every later read — carrying
  // the run-keyed id — was kept beside it: "I" sitting above "I was not the idea…" forever.
  const at = "2026-09-05T02:17:20.000Z";
  const archive = merge({}, "c1", [
    { postId: "raw-event", author: "assistant", summary: "I", occurredAt: at },
    { postId: "assistant:run-1", author: "assistant", summary: "I was not the idea.", occurredAt: at },
  ]);

  assert.deepEqual(transcript(archive, "c1").map((p) => p.summary), ["I was not the idea."]);
});

test("a short message that merely starts like a later one is left alone", () => {
  // Only a fragment of the *same* moment is a fragment. Somebody saying "yes" and later saying
  // "yes, and here is why" has said two things.
  const archive = merge({}, "c1", [
    { postId: "a", author: "you", summary: "yes", occurredAt: "2026-09-05T02:00:00.000Z" },
    { postId: "b", author: "you", summary: "yes, and here is why", occurredAt: "2026-09-05T02:05:00.000Z" },
  ]);
  assert.equal(transcript(archive, "c1").length, 2);
});

test("an earlier answer is not deleted because a later one ends the same way", () => {
  /*
   * Found in the running app's saved history. "Chile." answered the first question; minutes later
   * "Antofagasta, Chile." answered the second. "Chile." is a tail of the second answer, and the repair
   * for chopped streaming reads removed it from storage permanently -- so the first question read as
   * one nobody had answered. A piece of a reply cannot begin before the reply did.
   */
  const said = (id, author, summary, at) => ({ ...post(id, at, summary), author, problemId: "run-1" });
  let archive = merge({}, "c", [
    said("e1", "you", "Which country is the Atacama survey in?", "2026-09-13T09:00:00Z"),
    said("e2", "assistant", "Chile.", "2026-09-13T09:00:05Z"),
  ]);
  archive = merge(archive, "c", [
    said("e3", "you", "And the capital of the region?", "2026-09-13T09:05:00Z"),
    said("e4", "assistant", "Antofagasta, Chile.", "2026-09-13T09:05:04Z"),
  ]);
  assert.deepEqual(transcript(archive, "c").map((p) => p.summary), [
    "Which country is the Atacama survey in?", "Chile.", "And the capital of the region?", "Antofagasta, Chile.",
  ]);
});

test("what a person says is never treated as a piece of something else they said", () => {
  // A person's message arrives whole. "thanks" was removed because "no thanks" came later.
  const you = (id, summary, at) => ({ ...post(id, at, summary), author: "you", eventType: "problem.submitted" });
  let archive = merge({}, "c", [you("e5", "thanks", "2026-09-13T09:06:00Z")]);
  archive = merge(archive, "c", [you("e6", "no thanks", "2026-09-13T09:09:00Z")]);
  // Even at the same instant, which is the other shape the repair accepts.
  archive = merge(archive, "c", [
    you("e7", "yes", "2026-09-13T09:10:00Z"),
    you("e8", "yes please", "2026-09-13T09:10:00Z"),
  ]);
  assert.deepEqual(transcript(archive, "c").map((p) => p.summary), ["thanks", "no thanks", "yes", "yes please"]);
});

test("a later, shorter answer is its own reply once the person has spoken in between", () => {
  // The model saying "Chile." after being asked again is an answer, not a chopped read of the first.
  const archive = merge({}, "c", [
    post("a", "2026-09-13T09:00:00Z", "The Atacama survey is in Chile."),
    { ...post("q", "2026-09-13T09:01:00Z", "Which country again?"), author: "you" },
    post("b", "2026-09-13T09:01:03Z", "Chile."),
  ]);
  assert.equal(transcript(archive, "c").length, 3);
});

test("a shorter reply from a different run is not a piece of this one", () => {
  const archive = merge({}, "c", [
    { ...post("a", "2026-09-13T09:00:00Z", "The Atacama survey is in Chile."), subjectId: "run-1" },
    { ...post("b", "2026-09-13T09:00:02Z", "in Chile."), subjectId: "run-2" },
  ]);
  assert.equal(transcript(archive, "c").length, 2);
});

// -------------------------------------------------------------- what came before, for the re-ask signal

const asked = (id, at, summary) => ({ ...post(id, at, summary), author: "you", eventType: "user_message" });

test("the previous question is the person's own last message, not the model's reply", () => {
  const archive = merge({}, "c1", [
    asked("a", "2026-01-01T00:00:00Z", "how do I change the deployment timeout"),
    post("b", "2026-01-01T00:00:30Z", "Set MIXLE_TIMEOUT."),
  ]);
  assert.equal(lastAsked(archive, "c1"), "how do I change the deployment timeout");
});

test("a question in another conversation is not a re-ask of this one", () => {
  // Scoping is the whole safety property here. Reading across conversations would manufacture a
  // correction out of somebody simply starting a new subject.
  const archive = merge(merge({}, "c1", [asked("a", "2026-01-01T00:00:00Z", "how do I rotate the key")]), "c2", []);
  assert.equal(lastAsked(archive, "c2"), undefined);
  assert.equal(lastAsked(archive, null), undefined);
});

test("a conversation with nothing said in it yet has no previous question", () => {
  const archive = merge({}, "c1", [post("b", "2026-01-01T00:00:30Z", "Welcome.")]);
  assert.equal(lastAsked(archive, "c1"), undefined);
});

test("an archive is scoped to the daemon it came from", () => {
  // A transcript from one workspace must not be shown while connected to another.
  assert.notEqual(archiveKey("http://127.0.0.1:8732"), archiveKey("http://127.0.0.1:8746"));
  assert.equal(archiveKey(""), "imbra.transcripts");
});

/* --------------------------------------------------------- replies across a moving window, and two tabs */

const { postsFrom } = await import("../dist/src/space-model.js");
const chunk = (sequence, kind, summary, subjectId = "run-7") => ({
  eventID: `event-${sequence}`, sequence, revision: 1, occurredAt: `2026-09-13T00:00:${String(sequence).padStart(2, "0")}Z`,
  kind, summary, status: null, artifacts: [], subjectId,
});
const unproblematic = () => ({ problemId: null, parentProblemId: null });

test("a run that answered twice keeps both answers after the first leaves the window", () => {
  const first = chunk(1, "assistant_text", "First answer.");
  const step = chunk(2, "step", "2");
  const second = chunk(3, "assistant_text", "Second answer, which is longer.");
  let archive = merge({}, "c1", postsFrom([first, step, second], unproblematic));
  archive = merge(archive, "c1", postsFrom([step, second], unproblematic));
  assert.deepEqual(
    transcript(archive, "c1").map((p) => p.summary),
    ["First answer.", "Second answer, which is longer."],
    "the first answer was replaced by the second",
  );
  // And a reload in the middle, which starts reading from nothing, changes nothing either.
  archive = merge(JSON.parse(JSON.stringify(archive)), "c1", postsFrom([second], unproblematic));
  assert.equal(transcript(archive, "c1").length, 2);
});

test("a read that began part-way through a reply is removed beside the whole of it", () => {
  const whole = postsFrom([chunk(1, "assistant_text", "The capital"), chunk(2, "assistant_text", " is Lincoln.")], unproblematic);
  const tail = postsFrom([chunk(2, "assistant_text", " is Lincoln.")], unproblematic);
  const archive = merge(merge({}, "c1", whole), "c1", tail);
  assert.deepEqual(transcript(archive, "c1").map((p) => p.summary), ["The capital is Lincoln."]);
});

test("the joined completed text and the replies it was joined from are not both kept", () => {
  const replies = postsFrom([chunk(1, "assistant_text", "Two"), chunk(2, "step", "2"), chunk(3, "assistant_text", " answers.")], unproblematic);
  const completed = postsFrom([chunk(3, "assistant_text", " answers."), chunk(4, "assistant.completed", "Two answers.")], unproblematic);
  const archive = merge(merge({}, "c1", replies), "c1", completed);
  assert.deepEqual(transcript(archive, "c1").map((p) => p.summary), ["Two", "answers."], "the joined text was kept beside its replies");

  // Where only the later reply was ever seen, the joined text is the fuller record and stands alone.
  const late = merge(merge({}, "c2", postsFrom([chunk(3, "assistant_text", " answers.")], unproblematic)), "c2", completed);
  assert.deepEqual(transcript(late, "c2").map((p) => p.summary), ["Two answers."]);
});

test("folding in what is already held returns the same archive, so nothing is written for it", () => {
  const posts = postsFrom([chunk(1, "assistant_text", "Held.")], unproblematic);
  const archive = merge({}, "c1", posts);
  assert.equal(merge(archive, "c1", posts), archive, "an unchanged archive came back as a new object");
  assert.equal(merge(archive, "c1", postsFrom([chunk(1, "assistant_text", "Held.")], unproblematic)), archive);
  assert.notEqual(merge(archive, "c1", postsFrom([chunk(1, "assistant_text", "Held, and more.")], unproblematic)), archive);
});


test("replaying older context cannot replace a newer recorded receipt or its display", () => {
  const bare = { ...post("submitted", "2026-09-13T00:00:00Z", "Question"), author: "you" };
  const context = (sequence, total) => ({ type: "snapshot", payload: { total_tokens: total },
    recordedEvent: { id: `event-${sequence}`, streamId: "same-stream", sequence } });
  const current = { ...bare, manifest: "Newer context", contextReceipt: context(100, 50) };
  let archive = merge({}, "c", [current]);
  archive = merge(archive, "c", [{ ...bare, manifest: "Older context", contextReceipt: context(50, 20) }]);
  assert.deepEqual(archive.c[0].contextReceipt, current.contextReceipt);
  assert.equal(archive.c[0].manifest, "Newer context");
});


test("hundreds of rolling windows remain one reply with every original token", () => {
  const chunks = Array.from({length: 420}, (_, i) => chunk(i + 1, "assistant_text", `word${i} `));
  let archive = {};
  for (let end = 1; end <= chunks.length; end++) {
    archive = merge(archive, "c", postsFrom(chunks.slice(Math.max(0, end - 30), end), unproblematic));
    assert.equal(archive.c.length, 1);
  }
  assert.equal(archive.c[0].summary, chunks.map(c => c.summary).join("").trim());
  archive = merge(JSON.parse(JSON.stringify(archive)), "c", postsFrom(chunks.slice(-20), unproblematic));
  assert.equal(archive.c.length, 1);
  assert.equal(archive.c[0].summary, chunks.map(c => c.summary).join("").trim());
});

test("a complete receipt repairs damaged historical fragments without deleting other runs", () => {
  let archive = merge({}, "c", [
    {...post("assistant:run-x@old", "2026-09-13T00:00:01Z", "Incomplete garbled fragment"), subjectId: "run-x"},
    {...post("assistant:run-y@old", "2026-09-13T00:00:02Z", "Another answer"), subjectId: "run-y"},
  ]);
  archive = merge(archive, "c", [{...post("assistant:run-x@completed", "2026-09-13T00:00:03Z", "Complete recorded answer."), subjectId: "run-x"}]);
  assert.deepEqual(archive.c.map(p => p.summary), ["Another answer", "Complete recorded answer."]);
});

/*
 * A reply restored from a finished run keeps what the model wrote before its last tool call apart
 * (`working`). The turns streamed earlier still make up that whole, so they are what is kept.
 */
test("a restored reply's working counts toward the whole its streamed turns are compared with", () => {
  let archive = merge({}, "c", [
    {...post("assistant:run-w", "2026-09-30T00:00:01Z", "Let me read the table."), subjectId: "run-w", workingNote: true},
    {...post("assistant:run-w#2", "2026-09-30T00:00:03Z", "The pick at 2.001 s is 2553 m/s."), subjectId: "run-w"},
  ]);
  archive = merge(archive, "c", [{...post("assistant:run-w@completed", "2026-09-30T00:00:04Z", "The pick at 2.001 s is 2553 m/s."), subjectId: "run-w", working: "Let me read the table."}]);
  assert.deepEqual(archive.c.map(p => [p.postId, p.workingNote === true]), [["assistant:run-w", true], ["assistant:run-w#2", false]],
    "the streamed turns made up the whole, working and all, so the restored copy is the one dropped");
});
