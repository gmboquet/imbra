import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { WorkspaceGateway } from "../dist/src/workspace-gateway.js";

const fixtures = JSON.parse(readFileSync(new URL("../../../contracts/upstream/imbra/v1/fixtures/workspace/chat-execution.json", import.meta.url), "utf8"));
const response = (value, status = 200) => new Response(JSON.stringify(value), { status });
const send = gateway => {
  const value = fixtures.chat_send;
  return gateway.submitChat(value.chat, value.request, value.text, value.recipient, value.reply_to);
};

test("submission retries retain the original question identity and execution controls use exact selectors", async () => {
  const seen = [];
  const gateway = new WorkspaceGateway("http://localhost:8099/__imbra/workspace/", () => "test-only-marker", async (url, init) => {
    seen.push({ path: url.pathname, body: JSON.parse(init.body) });
    return response(url.pathname.endsWith("submit") ? fixtures.chat_submission_result : fixtures.chat_execution);
  });
  assert.deepEqual(await send(gateway), fixtures.chat_submission_result);
  await send(gateway);
  assert.deepEqual(seen[0].body, seen[1].body);
  assert.deepEqual(seen[0].body, fixtures.chat_send);
  const { chat, message } = fixtures.chat_execution_request;
  for (const method of ["chatExecution", "stopChatReply", "retryChatReply"]) {
    assert.deepEqual(await gateway[method](chat, message), fixtures.chat_execution);
    assert.deepEqual(seen.at(-1).body, fixtures.chat_execution_request);
  }
  assert.deepEqual(seen.map(item => item.path.split("/").at(-1)), ["submit", "submit", "read", "cancel", "retry"]);
});

test("the client rejects replies and status bound to another conversation or question", async () => {
  for (const patch of [
    value => { value.message.chat = "other:chat"; },
    value => { value.message.text = "A different question"; },
    value => { value.execution.message = "other:message"; },
    value => { value.execution.identity = "imbra"; },
  ]) {
    const value = structuredClone(fixtures.chat_submission_result); patch(value);
    const gateway = new WorkspaceGateway("https://workspace.example", () => "token", async () => response(value));
    await assert.rejects(send(gateway), /different question/);
  }
  const gateway = new WorkspaceGateway("https://workspace.example", () => "token", async () => response({ ...fixtures.chat_execution, chat: "other:chat" }));
  const { chat, message } = fixtures.chat_execution_request;
  await assert.rejects(gateway.chatExecution(chat, message), /different question/);
});

test("an uncertain submission never silently retries or falls back to a second send", async () => {
  let calls = 0;
  const gateway = new WorkspaceGateway("https://workspace.example", () => "token", async () => {
    calls++;
    return response({ error: { code: "temporarily_unavailable", message: "Recover using the same request." } }, 503);
  });
  await assert.rejects(send(gateway), error => error.status === 503);
  assert.equal(calls, 1);
  const { chat, message } = fixtures.chat_execution_request;
  await assert.rejects(gateway.chatExecution(chat, message, AbortSignal.abort()), error => error.name === "AbortError");
  assert.equal(calls, 1);
  await assert.rejects(gateway.submitChat(chat, "request", ""));
});

test("source submissions and preparation bind to the exact selected files", async () => {
  const sources = JSON.parse(readFileSync(new URL("../../../contracts/upstream/imbra/v1/fixtures/workspace/chat-sources.valid.json", import.meta.url)));
  const request = sources.chat_send;
  const result = { ...fixtures.chat_submission_result, message: sources.chat_human_statement,
    execution: { ...fixtures.chat_submission_result.execution, chat: request.chat, message: sources.chat_human_statement.id, identity: "imbra" } };
  let body;
  const gateway = new WorkspaceGateway("https://workspace.example", () => "fixture", async (url, init) => {
    body = JSON.parse(init.body);
    return response(url.pathname.endsWith("prepare") ? sources.chat_source_detail : result);
  });
  await gateway.prepareChatSources(sources.chat_source_prepare.works);
  await gateway.submitChat(request.chat, request.request, request.text, null, null, undefined, request.source);
  assert.deepEqual(body, request);
  result.message = structuredClone(result.message); result.message.source.id = "chat-source:different";
  await assert.rejects(gateway.submitChat(request.chat, request.request, request.text, null, null, undefined, request.source), /different question/);
  sources.chat_source_detail.files[0].work = "different:work";
  await assert.rejects(gateway.prepareChatSources(sources.chat_source_prepare.works), /different source selection/);
});
