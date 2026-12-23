import assert from "node:assert/strict";
import test from "node:test";

import {
  TITLE_LIMIT,
  archived,
  asJson,
  asMarkdown,
  deleted,
  deletionEffect,
  exportName,
  forgotten,
  groupedIntoNewTopic,
  renamed,
  toggledTopic,
} from "../dist/src/conversation-actions.js";

/*
 * What a reader can do to a conversation from the list.
 *
 * Every one of these was reachable from nothing before. `removeFromProject` had no callers, so a
 * conversation could be filed and never unfiled; `archivedAt` was in the model and nothing ever set
 * it; and there was no rename, no delete and no export at all. The model half is tested here because
 * it is the half that decides what happens — the menu is a way of calling it.
 */

const convo = (over = {}) => ({
  id: "c1",
  title: "Cobalt basin logs",
  participants: [{ kind: "agent", id: "a1", displayName: "@analyst", source: "agent" }],
  projectIds: [],
  updatedAt: "2026-03-04T09:00:00.000Z",
  unread: 0,
  waiting: 0,
  ...over,
});
const stored = (over = {}) => ({ conversations: [convo()], projects: [], ...over });
const post = (over = {}) => ({
  postId: "p1",
  eventType: "assistant_text",
  author: "@analyst",
  kind: "utterance",
  summary: "The upper interval thins to the north-east.",
  occurredAt: "2026-03-04T09:01:00.000Z",
  problemId: null,
  parentProblemId: null,
  addressedTo: null,
  status: null,
  ...over,
});

/* ---------------------------------------------------------------------------------------- rename */

test("renaming replaces the title and leaves everything else alone", () => {
  const next = renamed(stored(), "c1", "  Well   correlation  ");
  const one = next.conversations[0];
  assert.equal(one.title, "Well correlation", "whitespace should collapse, not survive");
  assert.equal(one.id, "c1");
  assert.deepEqual(one.participants, convo().participants);
});

test("a blank rename is a cancel, not a title", () => {
  // An empty box and Enter is somebody changing their mind. Applying it leaves a row with nothing to
  // click on, which is worse than the name they were trying to improve.
  for (const attempt of ["", "   ", "\n\t"]) {
    assert.equal(renamed(stored(), "c1", attempt).conversations[0].title, "Cobalt basin logs");
  }
});

test("a pasted paragraph becomes a title rather than being refused", () => {
  const long = "x".repeat(400);
  assert.equal(renamed(stored(), "c1", long).conversations[0].title.length, TITLE_LIMIT);
});

test("renaming a conversation that is not there changes nothing", () => {
  const before = stored();
  assert.equal(renamed(before, "nope", "anything"), before, "the object should be untouched");
});

/* ---------------------------------------------------------------------------------------- topics */

test("one gesture files and unfiles, because a checkbox has one meaning", () => {
  const base = stored({ projects: [{ id: "p-basin", name: "Basin" }] });
  const filed = toggledTopic(base, "c1", "p-basin");
  assert.deepEqual(filed.conversations[0].projectIds, ["p-basin"]);
  const unfiled = toggledTopic(filed, "c1", "p-basin");
  assert.deepEqual(unfiled.conversations[0].projectIds, [], "unfiling had no caller at all before this");
});

test("grouping into a new topic takes the conversation being read with it", () => {
  // Found on 2026-09-30: the new topic was made empty and filtered to, so the conversation being read
  // vanished from the list, which said "Nothing in this topic yet".
  const made = groupedIntoNewTopic(stored(), "Stations", "c1");
  assert.equal(made.filed, true);
  assert.deepEqual(made.stored.projects.map((p) => p.name), ["Stations"]);
  assert.deepEqual(made.stored.conversations[0].projectIds, [made.project.id]);
  // With nothing open, the topic is made and nothing is filed.
  const empty = groupedIntoNewTopic(stored(), "Later", null);
  assert.equal(empty.filed, false);
  assert.deepEqual(empty.stored.conversations[0].projectIds, []);
  assert.equal(groupedIntoNewTopic(stored(), "Gone", "no-such").filed, false);
});

test("a conversation can be in several topics at once", () => {
  // Many-to-many on purpose: a piece of work belongs to a client and to a quarter and to a person,
  // and being made to choose one of those is what makes folders wrong for this.
  let s = stored({ projects: [{ id: "a", name: "Client" }, { id: "b", name: "Q1" }] });
  s = toggledTopic(s, "c1", "a");
  s = toggledTopic(s, "c1", "b");
  assert.deepEqual(s.conversations[0].projectIds, ["a", "b"]);
  s = toggledTopic(s, "c1", "a");
  assert.deepEqual(s.conversations[0].projectIds, ["b"], "removing one must leave the other");
});

/* --------------------------------------------------------------------------------------- archive */

test("archiving sets the mark and unarchiving takes it off entirely", () => {
  const away = archived(stored(), "c1", "2026-03-05T00:00:00.000Z");
  assert.equal(away.conversations[0].archivedAt, "2026-03-05T00:00:00.000Z");
  const back = archived(away, "c1", null);
  assert.ok(
    !("archivedAt" in back.conversations[0]),
    "absent, not undefined: the filter tests `!== undefined` and a present key would still be truthy in JSON",
  );
});

/* ---------------------------------------------------------------------------------------- delete */

test("deleting removes the row and the messages, which live in different stores", () => {
  const next = deleted(stored(), "c1");
  assert.deepEqual(next.conversations, []);
  const archive = forgotten({ c1: [post()], c2: [post()] }, "c1");
  assert.deepEqual(Object.keys(archive), ["c2"], "the transcript has to go with the row");
  // Leaving it behind would keep the bytes of a conversation somebody asked to be rid of, under a
  // key nothing can name again.
});

test("forgetting a conversation with no transcript is not an error", () => {
  const archive = { c2: [post()] };
  assert.equal(forgotten(archive, "c1"), archive, "nothing held, nothing rebuilt");
});

test("the warning says how much goes, and says something different when nothing does", () => {
  const held = deletionEffect(convo(), [post(), post()]);
  assert.match(held, /2 messages/);
  assert.match(held, /cannot be undone/);
  assert.match(held, /export first, or archive instead/, "a way out belongs in the warning");

  // An older conversation whose messages predate the archive has nothing to lose but the row, and
  // "and its 0 messages" would be both wrong and alarming.
  const empty = deletionEffect(convo(), []);
  assert.match(empty, /already gone/);
  assert.ok(!/0 message/.test(empty));
});

test("the warning counts one message as one message", () => {
  assert.match(deletionEffect(convo(), [post()]), /the 1 message kept/);
});

/* ---------------------------------------------------------------------------------------- export */

test("a filename says which conversation it was", () => {
  assert.equal(exportName(convo(), "md"), "cobalt-basin-logs.md");
});

test("a title with nothing usable in it still produces a filename", () => {
  assert.equal(exportName(convo({ title: "***" }), "json"), "conversation.json");
  assert.equal(exportName(convo({ title: "   " }), "md"), "conversation.md");
});

test("a non-Latin title survives into the filename rather than being erased", () => {
  // `\w` would have reduced this to "-.md". The app ships twelve locales; a Chinese title is ordinary.
  assert.equal(exportName(convo({ title: "四川盆地 测井" }), "md"), "四川盆地-测井.md");
});

test("the export carries who, when and under what, not only the words", () => {
  const at = new Date("2026-03-06T12:00:00.000Z");
  const text = asMarkdown(
    convo({ projectIds: ["p1"] }),
    [post()],
    [{ id: "p1", name: "Basin" }],
    at,
  );
  assert.match(text, /^# Cobalt basin logs/);
  assert.match(text, /Participants: @analyst/);
  assert.match(text, /Topics: Basin/);
  assert.match(text, /Messages held: 1/);
  assert.match(text, /2026-03-06T12:00:00\.000Z/);
  assert.match(text, /The upper interval thins/);
});

test("an export of a conversation with no messages says so instead of looking complete", () => {
  const text = asMarkdown(convo(), [], []);
  assert.match(text, /Messages held: 0/);
  assert.match(text, /nothing to export but this heading/);
});

test("posts that are not plain speech are kept and labelled, not dropped", () => {
  // An export that quietly kept only the utterances would be a different conversation from the one
  // on screen.
  const text = asMarkdown(convo(), [post({ kind: "handoff", summary: "passed to @cartographer" })], []);
  assert.match(text, /## @analyst · handoff/);
  assert.match(text, /passed to @cartographer/);
});

test("attachments are named, since a hash tells a reader nothing", () => {
  const text = asMarkdown(
    convo(),
    [post({ artifacts: [{ id: "73475cb4", mediaType: "image/png", label: "seismic line" }] })],
    [],
  );
  assert.match(text, /attachment: seismic line \(image\/png\)/);
});

test("the JSON export is parseable and keeps the fields a script would need", () => {
  const parsed = JSON.parse(asJson(convo({ projectIds: ["p1"] }), [post()], [{ id: "p1", name: "Basin" }]));
  assert.equal(parsed.format, "imbra.conversation-export/1");
  assert.equal(parsed.conversation.id, "c1");
  assert.deepEqual(parsed.conversation.topics, ["Basin"]);
  assert.equal(parsed.messagesHeld, 1);
  assert.equal(parsed.messages[0].problemId, null, "the ids go out whole, not reduced to author and text");
  assert.equal(parsed.messages[0].occurredAt, "2026-03-04T09:01:00.000Z");
});

test("an unnamed topic id does not become the word undefined in an export", () => {
  // Projects and conversations are separate records and a stale id is reachable; printing it as
  // "undefined" would put a fake topic in a file somebody keeps.
  const text = asMarkdown(convo({ projectIds: ["ghost"] }), [], []);
  assert.match(text, /Topics: none/);
  assert.deepEqual(JSON.parse(asJson(convo({ projectIds: ["ghost"] }), [], [])).conversation.topics, []);
});
