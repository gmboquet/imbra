import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();
globalThis.window ??= {};
globalThis.window.localStorage ??= globalThis.localStorage;

const { WorkbenchApp } = await import("../dist/src/app.js");
const { merge } = await import("../dist/src/transcript-archive.js");

/*
 * What the conversation list says about the conversations nobody is reading.
 *
 * The list sorts a conversation waiting on a person to the top, marks it "1 waiting", and badges unread
 * news — and nothing set either number. Seeded in the demo with the fixture's pending approval: the
 * transcript said "This is waiting for you…", Activity counted 1, and the row had no mark and sorted
 * under a newer idle conversation.
 */

const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const conv = (id, title, extra = {}) => ({
  id, title, projectIds: [], participants: [], unread: 0, waiting: 0, updatedAt: "2026-09-07T00:00:00.000Z", ...extra,
});

function listApp({ conversations, approvals = [], active = null }) {
  const root = new FakeElement("main");
  const list = new FakeElement("div");
  list.id = "conversation-list";
  root.append(list);
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    root, stored: { conversations, projects: [] }, conversationFilter: {}, activeConversation: active, archive: {},
    state: { approvals },
    gateway: { workspace: `arrivals-${Math.random()}` },
  });
  return { app, list };
}

const rows = (list) => every(list).filter((n) => n.dataset?.conversationId);

test("a conversation whose run is held on a decision says so, and is listed first", () => {
  const { app, list } = listApp({
    conversations: [
      conv("idle", "Newer and idle", { updatedAt: "2026-09-12T00:00:00.000Z" }),
      conv("held", "Older and blocked", { updatedAt: "2026-09-01T00:00:00.000Z", problemIds: ["run-held"] }),
    ],
    approvals: [{ approval_id: "approval-1", command_id: "run-held" }],
  });
  app.renderConversations();
  const [first] = rows(list);
  assert.equal(first.dataset.conversationId, "held", "the blocked conversation sorted under an idle one");
  assert.match(every(first).map((n) => n.textContent).join(" "), /1 waiting/);
  // Derived for the drawing, not written down: a stored count is stale the moment it is answered elsewhere.
  assert.equal(app.stored.conversations.find((c) => c.id === "held").waiting, 0);

  app.state = { approvals: [] };
  app.renderConversations();
  assert.doesNotMatch(every(list).map((n) => n.textContent).join(" "), /waiting/, "still waiting after it was answered");
});

const post = (id, author, at, summary = "Chile.") => ({
  postId: id, author, kind: "utterance", eventType: author === "you" ? "problem.submitted" : "assistant_text",
  summary, occurredAt: at, problemId: "run-1", parentProblemId: null, addressedTo: null,
});

test("an answer arriving in a conversation that is not open raises its unread count once", () => {
  const { app } = listApp({ conversations: [conv("elsewhere", "Atacama"), conv("open", "Budget")], active: "open" });
  const before = app.archive;
  app.archive = merge(before, "elsewhere", [
    post("q", "you", "2026-09-13T09:00:00Z", "Which country?"),
    post("assistant:run-1", "assistant", "2026-09-13T09:00:05Z"),
  ]);
  app.archive = merge(app.archive, "open", [post("assistant:run-2", "assistant", "2026-09-13T09:01:00Z", "Yes.")]);
  app.noteArrivals(before);
  const elsewhere = app.stored.conversations.find((c) => c.id === "elsewhere");
  assert.equal(elsewhere.unread, 1, "the question the person asked counted as news, or the answer did not");
  assert.equal(elsewhere.updatedAt, "2026-09-13T09:00:05Z", "it did not move up with the answer");
  assert.equal(app.stored.conversations.find((c) => c.id === "open").unread, 0, "the conversation being read gained unread");

  // The same window read again, and a reply that grew, are not new messages.
  const again = app.archive;
  app.archive = merge(again, "elsewhere", [post("assistant:run-1", "assistant", "2026-09-13T09:00:05Z", "Chile, in Antofagasta.")]);
  app.noteArrivals(again);
  assert.equal(app.stored.conversations.find((c) => c.id === "elsewhere").unread, 1);
});

test("drawing the transcript is what raises the count, for an answer to a conversation left open elsewhere", () => {
  // Through `renderMessenger`, the path every refresh takes, so the count cannot be computed and then
  // never asked for.
  const root = new FakeElement("main");
  const stream = new FakeElement("div");
  stream.id = "messenger-stream";
  const list = new FakeElement("div");
  list.id = "conversation-list";
  root.append(stream, list);
  // The header and a few chrome lookups use selectors beyond the fixture; none of them are what is tested.
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => { try { return find(selector); } catch { return null; } };
  const findAll = root.querySelectorAll.bind(root);
  root.querySelectorAll = (selector) => { try { return findAll(selector); } catch { return []; } };
  const event = (id, sequence, type, payload) => ({
    schema_version: "1.0.0", event_id: id, stream_id: "run-1", sequence, event_type: type, subject_id: "run-1",
    subject_revision: sequence, occurred_at: `2026-09-13T09:00:0${sequence}Z`, payload, artifacts: [],
    causation_id: "command-1", correlation_id: null,
  });
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    root, archive: {}, live: new Map(), planPosts: [], experienceMode: "simple", showAgentTraffic: false,
    stored: {
      conversations: [
        conv("elsewhere", "Atacama", { commandIds: ["command-1"], problemIds: ["run-1"] }),
        conv("open", "Budget"),
      ],
      projects: [],
    },
    activeConversation: "open", conversationFilter: {}, pending: null, startingNew: false,
    gateway: { workspace: `arrivals-${Math.random()}`, artifactUrl: (id) => id },
    state: {
      session: { principal_id: "you", extensions: {} }, approvals: [],
      execution: { run_id: "run-1", status: "running" },
      event_page: { events: [
        event("e1", 1, "problem.submitted", { objective: "Which country?", problem_id: "problem-1" }),
        event("e2", 2, "assistant_text", { text: "Chile." }),
      ] },
    },
    roster: () => [],
  });
  app.renderMessenger();
  assert.equal(app.stored.conversations.find((c) => c.id === "elsewhere").unread, 1);
  app.renderMessenger();
  assert.equal(app.stored.conversations.find((c) => c.id === "elsewhere").unread, 1, "a redraw of the same events counted again");
});

test("unread and waiting show on the Chat tab, the window title and All, even with the list filtered away", () => {
  const { app, list } = listApp({
    conversations: [
      conv("budget", "Budget", { projectIds: ["t1"] }),
      conv("atacama", "Atacama", { unread: 1 }),
    ],
  });
  app.stored.projects = [{ id: "t1", name: "Fieldwork" }];
  app.conversationFilter = { projectId: "t1" };
  const tab = new FakeElement("button");
  tab.id = "tab-messenger";
  app.root.append(tab);
  document.title = "Imbra";
  app.renderConversations();
  const all = every(list).find((n) => n.dataset?.project === "");
  assert.match(all.textContent, /1 unread/, "a reply outside the topic left no mark on the list");
  const badge = every(tab).find((n) => n.className === "nav-badge");
  assert.equal(badge?.textContent, "1", "no mark on the Chat tab");
  assert.equal(document.title, "(1) Imbra");

  app.stored.conversations = app.stored.conversations.map((c) => ({ ...c, unread: 0 }));
  app.renderConversations();
  assert.equal(every(tab).filter((n) => n.className === "nav-badge").length, 0);
  assert.equal(document.title, "Imbra");
});
