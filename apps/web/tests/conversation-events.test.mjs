import { installExecutionFixture } from "./execution-fixture.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { WorkbenchApp } from "../dist/src/app.js";
import { bindConversationEvents, postsForConversation, subjectsForCommand } from "../dist/src/conversation-events.js";
import { readStored, storedKey } from "../dist/src/conversation-store.js";
import { archiveKey, readArchive } from "../dist/src/transcript-archive.js";
import { installFakeDOM } from "./dom-fixture.mjs";

const conversation = (id, commandIds = []) => ({
  id, commandIds, title: id, participants: [], projectIds: [],
  updatedAt: "2026-09-08T00:00:00Z", unread: 0, waiting: 0,
});
const event = (sequence, type, command = "command-a", run = "run-a", payload = {}) => ({
  schema_version: "1.0.0", event_id: `e${sequence}`, stream_id: "stream-a", sequence,
  event_type: type, subject_id: run, subject_revision: sequence,
  occurred_at: `2026-09-08T00:00:${String(sequence).padStart(2, "0")}Z`,
  causation_id: command, correlation_id: null, payload, artifacts: [], extensions: {},
});
const events = () => [
  event(1, "problem.submitted", "command-a", "run-a", { problem_id: "problem-a", objective: "Question A" }),
  event(2, "assistant_text", "command-a", "run-a", { text: "Answer A" }),
  event(3, "problem.submitted", "command-b", "run-b", { problem_id: "problem-b", objective: "Question B" }),
  event(4, "assistant_text", "command-b", "run-b", { text: "Answer B" }),
];
const textOf = node => String(node.textContent ?? "") + (node.children ?? []).map(textOf).join(" ");

function appFixture() {
  const { FakeElement } = installFakeDOM();
  globalThis.window = { localStorage: globalThis.localStorage };
  const root = new FakeElement("main"), stream = new FakeElement("div"), heading = new FakeElement("h2");
  stream.id = "messenger-stream";
  root.append(stream, heading);
  const lookup = root.querySelector.bind(root);
  root.querySelector = selector => selector === ".messenger-header h2" ? heading : lookup(selector);
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    root, stored: { conversations: [conversation("a", ["command-a"]), conversation("b", ["command-b"])], projects: [] },
    archive: {}, activeConversation: "b", live: new Map(), pending: null, experienceMode: "simple",
    state: { event_page: { events: events() }, approvals: [], session: { extensions: {}, authority: { writable_scopes: ["project:test"] } },
      problem: { problem_id: "problem-unrelated", objective: "Other work", budget: {}, acceptance: {} },
      execution: { run_id: "run-unrelated", status: "completed" }, program: { revision: 1 } },
    parameters: { costLimit: 0 }, sending: false, announcements: [],
    gateway: { workspace: "http://example.invalid", artifactUrl: id => id },
    roster: () => [], delegationDepth: () => null, renderPlanPosts() {}, renderConversations() {}, busy() {},
    announce(text) { this.announcements.push(text); },
  });
  installExecutionFixture(app);
  return { app, stream };
}

test("exact command causation binds both run and problem and never infers from matching text", () => {
  const stored = { conversations: [conversation("a", ["command-a"])], projects: [] };
  const bound = bindConversationEvents(stored, events());
  assert.deepEqual(new Set(bound.conversations[0].problemIds), new Set(["run-a", "problem-a"]));
  assert.equal(bindConversationEvents(bound, events()), bound, "replaying a page is idempotent");
  assert.equal(bindConversationEvents(stored, events().map(e => ({ ...e, causation_id: null }))), stored);
  assert.deepEqual([...subjectsForCommand(events(), "unknown")], []);
});

test("ambiguous local command ownership and unscoped posts are not copied into chats", () => {
  const stored = { conversations: [conversation("a", ["same"]), conversation("b", ["same"])], projects: [] };
  assert.equal(bindConversationEvents(stored, [event(1, "assistant_text", "same")]), stored);
  assert.deepEqual(postsForConversation({ ...conversation("a"), problemIds: ["run-a"] }, [
    { postId: "a", problemId: "run-a" }, { postId: "other", problemId: "run-b" }, { postId: "unscoped", problemId: null },
  ]).map(p => p.postId), ["a"]);
});

test("the real messenger archives background replies and reloads them after the event window rolls", () => {
  const { app, stream } = appFixture();
  app.renderMessenger();
  assert.match(textOf(stream), /Answer B/);
  assert.doesNotMatch(textOf(stream), /Answer A/);
  assert.deepEqual(app.archive.a.map(p => p.summary), ["Question A", "Answer A"]);
  const stored = readStored(window.localStorage, storedKey(app.gateway.workspace));
  const archive = readArchive(window.localStorage, archiveKey(app.gateway.workspace));
  const reloaded = appFixture();
  reloaded.app.stored = stored;
  reloaded.app.archive = archive;
  reloaded.app.activeConversation = "a";
  reloaded.app.state.event_page.events = [event(20, "assistant_text", "unrelated", "run-other", { text: "Other answer" })];
  reloaded.app.renderMessenger();
  assert.match(textOf(reloaded.stream), /Question A/);
  assert.match(textOf(reloaded.stream), /Answer A/);
  assert.doesNotMatch(textOf(reloaded.stream), /Other answer/);
});

test("new-chat view still saves an answer arriving for another conversation", () => {
  const { app, stream } = appFixture();
  app.activeConversation = null;
  app.startingNew = true;
  app.renderMessenger();
  assert.match(textOf(stream), /What would you like to work on/);
  assert.doesNotMatch(textOf(stream), /Answer A/);
  assert.equal(app.archive.a.length, 2);
  assert.equal(app.archive.b.length, 2);
});

test("a request identity is saved before transport; refusal propagates without claiming another run", async () => {
  const { app } = appFixture();
  let submitted;
  app.gateway.submitProblem = async command => {
    submitted = command;
    const saved = readStored(window.localStorage, storedKey(app.gateway.workspace));
    assert.ok(saved.conversations[0].commandIds.includes(command.command_id));
    throw new Error("refused by gateway");
  };
  const form = new FormData();
  form.set("objective", "New request");
  form.set("wall_seconds", "30");
  form.set("confidence_target", "0.9");
  await assert.rejects(app.submitProblem(form, "a"), /refused by gateway/);
  assert.ok(submitted);
  assert.equal(app.state.problem.objective, "Other work");
  assert.ok(!app.announcements.some(text => text.startsWith("Sent.")));
  app.attributeProblemToConversation();
  assert.ok(!app.stored.conversations[0].problemIds.includes("run-unrelated"));
});

/*
 * "No limit" used to be sent as wall_seconds: 0, which the daemon refuses, so the only way to run
 * without a limit was to have none in the form at all. A limit travels only when there is one.
 */
test("a request with no time limit carries none, and one with a limit carries it", async () => {
  const { app } = appFixture();
  const sent = [];
  app.gateway.submitProblem = async command => { sent.push(command); throw new Error("refused by gateway"); };
  const unlimited = new FormData();
  unlimited.set("objective", "No clock on this"); unlimited.set("wall_seconds", ""); unlimited.set("confidence_target", "0.9");
  await assert.rejects(app.submitProblem(unlimited, "a"), /refused by gateway/);
  assert.equal("wall_seconds" in sent[0].payload, false, "no limit is no field");
  const limited = new FormData();
  limited.set("objective", "Half a minute"); limited.set("wall_seconds", "30"); limited.set("confidence_target", "0.9");
  await assert.rejects(app.submitProblem(limited, "a"), /refused by gateway/);
  assert.equal(sent[1].payload.wall_seconds, 30);
});

test("mismatched or rejected receipts are not confirmation that this message was accepted", async () => {
  const { app } = appFixture();
  const form = new FormData();
  form.set("objective", "New request");
  for (const receipt of [
    command => ({ command_id: "someone-elses-command", state: "accepted" }),
    command => ({ command_id: command.command_id, state: "rejected" }),
    command => ({ command_id: command.command_id, state: "accepted", idempotency_key: "another-key" }),
  ]) {
    app.gateway.submitProblem = async command => receipt(command);
    await assert.rejects(app.submitProblem(form, "a"), /did not confirm/);
  }
  app.gateway.submitProblem = async command => ({ command_id: command.command_id, state: "accepted", idempotency_key: command.idempotency_key });
  const id = await app.submitProblem(form, "a");
  assert.ok(app.stored.conversations[0].commandIds.includes(id));
});

test("an unrelated completed run cannot stop polling for the request that is still answering", async () => {
  const { app } = appFixture();
  let reads = 0;
  app.refresh = async () => {
    reads += 1;
    assert.ok(reads <= 2, "polling must stop on the matching terminal event");
    if (reads === 2) app.state.event_page.events.push(event(5, "run.finished"));
  };
  const original = globalThis.setTimeout;
  globalThis.setTimeout = (callback, delay) => { assert.equal(delay, 1500); queueMicrotask(callback); return 0; };
  try { await app.awaitAnswer("command-a"); }
  finally { globalThis.setTimeout = original; }
  assert.equal(reads, 2);
});

test("the optimistic echo matches request identity, including two identical questions in the same second", () => {
  const { app, stream } = appFixture();
  app.activeConversation = "a";
  app.pending = { conversationId: "a", text: "Question A", at: "2026-09-08T00:00:01Z", commandId: "command-new" };
  app.renderMessenger();
  assert.equal((textOf(stream).match(/Question A/g) ?? []).length, 2, "the previous request is not this optimistic echo");
  app.pending.commandId = "command-a";
  app.renderMessenger();
  assert.equal((textOf(stream).match(/Question A/g) ?? []).length, 1);
  assert.equal(app.archive.a[0].commandId, "command-a");
});

test("a saved conversation renders offline without reading the current session", () => {
  const { app, stream } = appFixture();
  app.renderMessenger();
  app.state = undefined;
  app.renderMessenger();
  assert.match(textOf(stream), /Answer B/);
  assert.doesNotMatch(textOf(stream), /Answer A/);
});

test("the bound composer restores a refused message with its attachment and does not poll an unrelated run", async () => {
  const { app } = appFixture();
  const form = document.createElement("form"), input = document.createElement("textarea"), hint = document.createElement("p");
  const send = document.createElement("button");
  form.id = "messenger-composer"; input.id = "messenger-input"; hint.id = "messenger-hint";
  form.append(input, hint, send); app.root.append(form);
  const lookup = app.root.querySelector.bind(app.root);
  app.root.querySelector = selector => selector === "#messenger-composer button[type=submit]" ? send : lookup(selector);
  const attached = { path: "/synthetic/report.pdf", name: "report.pdf", state: "ready" };
  Object.assign(app, {
    connected: true, addressable: [], attachments: [attached], conversationFilter: {},
    parameters: { costLimit: 0, confidenceTarget: 0.9, wallSeconds: 30, requiresEvidence: false },
    handlePlanLine: () => false, renderAttachments() {},
    refresh: async () => assert.fail("A refused submission must not start answer polling"),
  });
  app.gateway.submitProblem = async command => {
    assert.equal(command.payload.objective, "Please review the attached report");
    assert.deepEqual(command.payload.attachments, [attached.path]);
    throw new Error("The gateway refused this request");
  };
  app.questionExecutionProfile = "host";
  app.bindComposer();
  input.value = "Please review the attached report";
  form.dispatch("submit");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(input.value, "Please review the attached report");
  assert.equal(app.questionExecutionProfile, "host", "refusal keeps the question override");
  assert.equal(app.sending, false);
  assert.equal(app.pending, null);
  assert.deepEqual(app.attachments, [attached]);
  assert.ok(app.announcements.some(text => text.includes("Your draft is back")));

  // Failure after acceptance is a refresh problem, not a reason to restore the request for resending.
  app.gateway.submitProblem = async command => ({ command_id: command.command_id, state: "accepted" });
  app.awaitAnswer = async () => { throw new Error("refresh failed"); };
  form.dispatch("submit");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(input.value, "");
  assert.equal(app.sending, false);
  assert.deepEqual(app.attachments, []);
  assert.ok(app.announcements.at(-1).includes("was accepted"));
});


test("structured context survives late arrival, bare refresh and actual messenger storage/reopen", () => {
  const { app } = appFixture();
  app.renderMessenger();
  const payload = { receiving_model: "recorded-model", total_tokens: 21, budget_tokens: 1000,
    total_tokens_estimated: true, token_accounting_note: "Only selected material is counted; provider framing is excluded.",
    included: [{ kind: "instruction", label: "Skill /review, revision 2", tokens: 21, content_hash: "abc123", transformation: "approximate" }], excluded: [] };
  // The submitted message is already archived and absent from the current page.
  app.state.event_page.events = [event(15, "context_manifest", "command-a", "run-a", payload)];
  app.renderMessenger();
  assert.deepEqual(app.archive.a[0].contextReceipt, { type: "snapshot", payload, recordedEvent: { id: "e15", streamId: "stream-a", sequence: 15 } });
  assert.equal(app.archive.b[0].contextReceipt, undefined, "another run must not acquire this receipt");
  // Re-reading the submitted event without its context cannot downgrade what was recorded.
  app.state.event_page.events = [events()[0], event(16, "context_change", "command-a", "run-a", { tokens_before: 20, tokens_after: 21 })];
  app.renderMessenger();
  const stored = readStored(window.localStorage, storedKey(app.gateway.workspace));
  const archive = readArchive(window.localStorage, archiveKey(app.gateway.workspace));
  const reloaded = appFixture();
  reloaded.app.stored = stored; reloaded.app.archive = archive; reloaded.app.activeConversation = "a";
  reloaded.app.state.event_page.events = [];
  reloaded.app.renderMessenger();
  assert.deepEqual(reloaded.app.archive.a[0].contextReceipt, { type: "snapshot", payload, recordedEvent: { id: "e15", streamId: "stream-a", sequence: 15 } });
  assert.match(textOf(reloaded.stream), /Estimated 21 tokens/);
  assert.ok(textOf(reloaded.stream).includes(payload.token_accounting_note));
  assert.match(textOf(reloaded.stream), /Skill \/review, revision 2/);
});


test("opening a bare archived chat automatically restores context from paged history for its exact run", async () => {
  const { app, stream } = appFixture();
  app.activeConversation = "a";
  app.renderMessenger();
  app.archive.a[0].manifest = "Old context text";
  app.state.event_page.events = [];
  app.connected = true;
  const payload = { total_tokens: 25, total_tokens_estimated: true,
    token_accounting_note: "Selected instructions only; framing excluded.", included: [] };
  const calls = [];
  app.gateway.replayEvents = async (cursor, size) => {
    calls.push([cursor, size]);
    return { schema_version: "1.0.0", events: cursor === null
      ? [event(10, "context_manifest", "other", "run-other", { included: [{ label: "UNRELATED" }] })]
      : [event(11, "context_manifest", "command-a", "run-a", payload)],
      next_cursor: cursor === null ? "opaque-first" : "opaque-last", has_more: cursor === null };
  };
  app.renderMessenger();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [[null, 500], ["opaque-first", 500]]);
  assert.equal(app.contextHistory.get("a").status, "complete");
  assert.match(textOf(stream), /Estimated 25 tokens/);
  assert.doesNotMatch(textOf(stream), /UNRELATED/);
  assert.equal(app.archive.b[0].contextReceipt, undefined);
  const restored = readArchive(window.localStorage, archiveKey(app.gateway.workspace));
  assert.deepEqual(restored.a[0].contextReceipt.payload, payload);
  app.renderMessenger();
  assert.equal(calls.length, 2, "a passive refresh must not repeat the migration");
});

test("context-history failure leaves the saved chat readable and offers a bounded retry", async () => {
  const { app, stream } = appFixture();
  app.activeConversation = "a"; app.renderMessenger(); app.archive.a[0].manifest = "Saved prose";
  app.state.event_page.events = []; app.connected = true;
  let reads = 0;
  app.gateway.replayEvents = async () => { reads++; throw new Error("offline"); };
  app.renderMessenger(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 1);
  assert.match(textOf(stream), /Question A/);
  assert.equal(app.archive.a[0].manifest, "Saved prose");
  const status = app.root.querySelector("#conversation-context-status");
  assert.match(textOf(status), /could not be loaded/);
  assert.match(textOf(status), /Retry/);
  app.renderMessenger(); assert.equal(reads, 1);
});


test("a confirmed long-running request remains watched beyond five minutes", async () => {
  const { app } = appFixture();
  let reads = 0, now = 0;
  app.state.execution = { run_id: "run-a", status: "running" };
  app.refresh = async () => { reads++; now += 6 * 60_000; if (reads === 3) app.state.execution.status = "done"; assert.ok(reads <= 3); };
  const originalTimer = globalThis.setTimeout, originalNow = Date.now;
  globalThis.setTimeout = callback => { queueMicrotask(callback); return 0; };
  Date.now = () => now;
  try { await app.awaitAnswer("command-a"); }
  finally { globalThis.setTimeout = originalTimer; Date.now = originalNow; }
  assert.equal(reads, 3);
  assert.ok(!app.announcements.some(text => /not confirmed/.test(text)));
});


test("the composer retains an explicit recipient while that submission runs and releases it for the next draft", () => {
  const { app } = appFixture();
  const route = document.createElement("button"), input = document.createElement("textarea");
  route.id = "route-pick"; input.id = "messenger-input"; input.value = ""; app.root.append(route, input);
  Object.assign(app, { chosenModel: "cheap", addressable: [], sending: true,
    inFlightAddress: { conversationId: "b", id: "vision-local", kind: "model" },
    showApprovalMode() {}, routeCandidates: () => [], selectedModelTargets: () => [],
  });
  app.showRoute();
  assert.equal(route.textContent, "This run: vision-local"); assert.equal(route.disabled, true);
  app.sending = false; app.showRoute();
  assert.notEqual(route.textContent, "This run: vision-local"); assert.equal(route.disabled, false);
  app.sending = true; app.activeConversation = "a"; app.showRoute();
  assert.notEqual(route.textContent, "This run: vision-local", "another conversation never inherits the in-flight recipient");
});


test("saved preview-length questions recover the full immutable objective even with a cached context receipt", async () => {
  const { app, stream } = appFixture();
  const objective = "Examine these independent observations. ".repeat(35) + "FINAL CHECK: retain the uncertainty.";
  app.connected = true;
  app.activeConversation = "a";
  app.state.event_page.events = [];
  app.stored.conversations[0].problemIds = ["run-a", "problem-a"];
  app.archive.a = [{ postId: "e1", subjectId: "run-a", eventType: "problem.submitted", author: "you",
    kind: "draft_problem", summary: objective.slice(0, 500), occurredAt: "2026-09-08T00:00:01Z",
    problemId: "problem-a", parentProblemId: null, addressedTo: null, status: null,
    manifest: "old manifest", contextReceipt: { type: "snapshot", payload: { included: [], excluded: [] } } }];
  let calls = 0;
  app.gateway.replayEvents = async () => {
    calls++;
    return { schema_version: "1.0.0", events: [event(1, "problem.submitted", "command-a", "run-a",
      { objective, summary: objective.slice(0, 500), problem_id: "problem-a" })], next_cursor: "tip", has_more: false };
  };
  app.renderMessenger();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(app.archive.a[0].summary, objective);
  assert.equal(app.archive.a[0].completeMessage, true);
  assert.match(textOf(stream), /FINAL CHECK: retain the uncertainty/);
  app.renderMessenger();
  assert.equal(calls, 1, "a recovered history is not replayed on every redraw");
});

/*
 * A satisfied run ends with a bare `run.finished`, which the transcript rightly does not show. The
 * archive did not keep it either, and an open conversation is rendered from the archive — so no clean
 * run ever counted as closed there, and "Did this answer you?" and "Track this plan" appeared only under
 * runs that were stopped or ran out of time, whose endings had words. Found on 2026-09-23 under the
 * first six-stage research programme, which had no Track row while its replay through the same renderer
 * did.
 */
test("a run's bare ending is archived unseen, so the open conversation knows the run has closed", () => {
  const { app, stream } = appFixture();
  app.state.event_page.events = [...events(), event(5, "run.finished", "command-a", "run-a", { status: "satisfied", terminal: "done" })];
  app.activeConversation = "a";
  app.renderMessenger();
  assert.ok(app.archive.a.some((post) => post.eventType === "run.finished"), "the ending is kept");
  assert.deepEqual(app.archive.a.filter((post) => post.eventType !== "run.finished").map((post) => post.summary), ["Question A", "Answer A"]);
  const shown = textOf(stream);
  assert.doesNotMatch(shown, /run\.finished/, "kept, not shown");
  assert.match(shown, /Answered/, "the reply of a closed run can be judged");
});


test("reopened chat restores its own saved tools without borrowing the current unrelated run", async () => {
  const { app, stream } = appFixture();
  app.state.event_page.events = [...events(), event(5, "run.finished", "command-a", "run-a", { status: "done" })];
  app.renderMessenger();
  app.state.event_page.events = [];
  app.activeConversation = "a"; app.connected = true;
  const requested = [];
  app.gateway.getResearchRun = async run => { requested.push(run); return { run_id: run, chain: [{ call_id: "d1/c1", tool: "data › read", tool_name: "read", persona: "data", model: "GeoLens-VL", args: { path: "metrics.json" }, result: "observed evidence", ok: true }] }; };
  app.scheduleMessengerRender = () => {};
  app.renderMessenger();
  await new Promise(resolve => setImmediate(resolve));
  app.renderMessenger();
  assert.deepEqual(requested, ["run-a"]);
  const activity = stream.querySelectorAll("details").find(node => node.dataset.disclosureKey === "activity");
  assert.equal(activity.open, false);
  activity.open = true; activity.dispatch("toggle");
  assert.match(textOf(stream), /metrics.json/);
  assert.match(textOf(stream), /GeoLens-VL/);
  assert.match(textOf(stream), /Recorded output excerpt/);
  app.connected = false;
  app.renderMessenger();
  assert.match(textOf(stream), /observed evidence/, "loaded history remains visible if the connection drops");
  assert.doesNotMatch(textOf(stream), /Other answer/);
});

function tabSession(storage, workspace = "local") {
  const { app } = appFixture();
  const input = document.createElement("textarea");
  input.id = "messenger-input";
  input.dispatchEvent = event => input.dispatch(event.type);
  app.root.append(input);
  app.gateway.workspace = workspace;
  app.stored.conversations[1].updatedAt = "2026-09-09T00:00:00Z";
  Object.assign(app, {
    attachments: [], loadPlanPosts() {}, renderPlanBanner() {}, renderAttachments() {}, showRoute() {},
    restoreExecutionEnvironment() {}, renderMessenger() {},
  });
  const events = {};
  window.sessionStorage = storage;
  window.addEventListener = (type, fn) => { events[type] = fn; };
  app.restoreConversationSelection();
  return { app, input, reload: () => { events.pagehide(); return tabSession(storage, workspace); } };
}

test("a tab restores its selected conversation and unsent drafts without moving files to another chat", () => {
  installFakeDOM();
  const storage = globalThis.localStorage;
  const { app, input, reload } = tabSession(storage);
  assert.equal(app.activeConversation, "b");
  input.value = "First draft";
  const attachment = { path: "/synthetic/survey.txt", name: "survey.txt", state: "ready" };
  app.attachments.push(attachment);
  app.openConversation(null);
  assert.equal(input.value, "");
  assert.deepEqual(app.attachments, []);
  input.value = "New chat draft";
  app.openConversation("b");
  assert.equal(input.value, "First draft");
  assert.deepEqual(app.attachments, [attachment]);
  app.openConversation("a");
  assert.equal(input.value, "");
  input.value = "  Second draft\n";
  const returned = reload();
  assert.equal(returned.app.activeConversation, "a");
  assert.equal(returned.input.value, "  Second draft\n");
  assert.doesNotMatch(storage.getItem(storedKey("local")), /survey/);
  returned.app.openConversation(null);
  assert.equal(returned.input.value, "New chat draft");
  returned.app.openConversation("b");
  assert.equal(returned.input.value, "First draft");
  const separate = tabSession(storage, "other");
  assert.equal(separate.app.activeConversation, "b");
  assert.equal(separate.input.value, "");
});

test("a correction returned after changing chats goes back to its own draft only once", async () => {
  const { app, input } = tabSession(undefined);
  let refuse;
  app.runCommand = () => new Promise((_, reject) => { refuse = reject; });
  input.value = "Correction";
  const posting = app.steer({ runId: "run-b" }, input.value);
  input.value = "Later draft";
  app.openConversation("a");
  input.value = "Unrelated";
  app.returnUndelivered();
  refuse(new Error("Already finished"));
  await posting;
  assert.equal(input.value, "Unrelated");
  app.openConversation("b");
  assert.equal(input.value, "Correction\n\nLater draft");
});

test("a matching streamed finish wakes the pending poll and retires stale run controls", async () => {
  const { app } = appFixture();
  app.state.execution = { run_id: "run-a", status: "running" };
  app.state.session.extensions["imbra.app:run_control"] = { run_id: "run-a", can_steer: true };
  app.streamRedraw = 1;
  let reads = 0;
  app.refresh = async () => { reads++; };
  const pending = app.awaitAnswer("command-a");
  await Promise.resolve();
  assert.equal(typeof app.wakeAnswerPoll, "function");
  app.live.set("e6", event(6, "run.finished", "command-b", "run-b"));
  app.live.set("e7", event(7, "run.finished", "command-a", "run-child", { parent_run_id: "run-a" }));
  app.scheduleMessengerRender();
  await Promise.resolve();
  assert.equal(reads, 1);
  assert.equal(app.liveRun().runId, "run-a");
  app.live.set("e8", event(8, "run.finished"));
  app.scheduleMessengerRender();
  assert.equal(app.liveRun(), null);
  await pending;
  assert.equal(reads, 2);
  assert.equal(app.wakeAnswerPoll, undefined);
});

test("reconnecting re-enables Send without changing the offline draft", () => {
  const { app } = appFixture();
  const form = document.createElement("form"), input = document.createElement("textarea"), send = document.createElement("button");
  input.id = "messenger-input"; form.id = "messenger-composer"; send.type = "submit";
  input.value = "Offline draft";
  form.append(input, send); app.root.append(form);
  app.connected = false; app.renderRunControls();
  assert.equal(send.disabled, true);
  assert.match(send.title, /Connect to send/);
  app.connected = true; app.renderRunControls();
  assert.equal(send.disabled, false);
  assert.equal(input.value, "Offline draft");
});

test("an unthreaded workspace result survives reload until the user starts a new chat", () => {
  installFakeDOM();
  const first = tabSession(globalThis.localStorage);
  first.app.activeConversation = null;
  first.app.startingNew = false;
  const workspace = first.reload();
  assert.equal(workspace.app.activeConversation, null);
  assert.equal(workspace.app.startingNew, false);
  workspace.app.openConversation(null);
  const blank = workspace.reload();
  assert.equal(blank.app.activeConversation, null);
  assert.equal(blank.app.startingNew, true);
});

test("an unsent chat retains reviewed settings across a tab reload, never a folder handle", () => {
  installFakeDOM();
  const storage = globalThis.localStorage;
  const tab = tabSession(storage);
  tab.app.openConversation(null);
  tab.app.unsavedPolicy = { approvalMode: "auto", model: "local-only", executionProfile: "native", knowledge: "none" };
  tab.app.localFolders = new Map([[null, {name:"example-folder"}]]);
  const fresh = tab.reload();
  assert.deepEqual(fresh.app.unsavedPolicy,tab.app.unsavedPolicy);
  assert.equal(fresh.app.localFolders,undefined);
  assert.doesNotMatch(storage.getItem(storedKey("local")), /example-folder/);
  fresh.app.openConversation("a");
  assert.deepEqual(fresh.app.unsavedPolicy,{});
});
