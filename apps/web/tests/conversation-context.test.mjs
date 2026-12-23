import { installExecutionFixture } from "./execution-fixture.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { conversationContextPayload } from "../dist/src/conversation-events.js";
import { WorkbenchApp } from "../dist/src/app.js";

test("chat context includes only bound run identities and explicitly bounds older history", () => {
  assert.deepEqual(conversationContextPayload(undefined), {});
  assert.deepEqual(conversationContextPayload({ problemIds: ["problem-one", "run-a", "run-a", "run-b"] }), { conversation_run_ids: ["run-a", "run-b"] });
  const context = conversationContextPayload({ problemIds: Array.from({ length: 70 }, (_, i) => `run-${i}`) });
  assert.equal(context.conversation_run_ids.length, 64); assert.equal(context.conversation_run_ids[0], "run-6");
  assert.equal(context.conversation_omitted_runs, 6);
});

test("actual submit sends selected chat references, not the open workspace's unrelated run", async () => {
  const app = Object.create(WorkbenchApp.prototype), sent = [];
  Object.assign(app, { parameters: { costLimit: 0 }, stored: { projects: [], conversations: [
    { id: "picture-chat", commandIds: [], problemIds: ["problem-picture", "run-picture", "run-followup"] },
    { id: "other-chat", commandIds: [], problemIds: ["run-private"] },
  ] }, state: { session: { authority: { writable_scopes: ["workspace:test"] } }, problem: { problem_id: "problem-other" }, program: { revision: 1 } },
    gateway: { workspace: "context-test", submitProblem: async c => { sent.push(c); return { command_id: c.command_id, state: "accepted" }; } },
    busy() {}, announce() {}, persistConversations() {}, projectViewNow: () => ({ projects: [], activeProjectId: null }),
  });
  installExecutionFixture(app);
  const form = new FormData(); form.set("objective", "I said struggling"); form.set("wall_seconds", "60");
  await app.submitProblem(form, "picture-chat");
  assert.deepEqual(sent[0].payload.conversation_run_ids, ["run-picture", "run-followup"]);
  assert.equal(sent[0].payload.objective, "I said struggling"); assert.doesNotMatch(JSON.stringify(sent[0].payload), /run-private/);
  await app.submitProblem(form);
  assert.equal(sent[1].payload.conversation_run_ids, undefined);
});
