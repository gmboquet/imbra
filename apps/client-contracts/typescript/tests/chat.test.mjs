import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decodeWorkspace } from "../dist/workspace.js";

const fixtures = JSON.parse(readFileSync(new URL("../../../../contracts/upstream/imbra/v1/fixtures/workspace/chat.json", import.meta.url), "utf8"));
const replies = JSON.parse(readFileSync(new URL("../../../../contracts/upstream/imbra/v1/fixtures/workspace/chat-replies.json", import.meta.url), "utf8"));
const executions = JSON.parse(readFileSync(new URL("../../../../contracts/upstream/imbra/v1/fixtures/workspace/chat-execution.json", import.meta.url), "utf8"));

test("durable submissions retain the exact question and reject inconsistent completion states", () => {
  for (const [name, value] of Object.entries(executions)) assert.deepEqual(decodeWorkspace(value, name), value);
  const queued = executions.chat_submission_result;
  assert.equal(queued.execution.message, queued.message.id);
  assert.equal(queued.execution.state, "queued");
  assert.equal(executions.chat_execution.state, "published");
  assert.equal(executions.chat_execution.message, queued.message.id);
  for (const patch of [
    value => { value.state = "unknown"; },
    value => { value.reply = null; },
    value => { value.state = "active"; },
    value => { value.schema_version = "2.0.0"; },
    value => { value.provider_transcript = "private"; },
  ]) {
    const value = structuredClone(executions.chat_execution); patch(value);
    assert.throws(() => decodeWorkspace(value, "chat_execution"));
  }
  const forged = structuredClone(queued); forged.message.author_kind = "model";
  assert.throws(() => decodeWorkspace(forged, "chat_submission_result"));
});

test("public replies retain the exact question, deployment, native artifacts and unevaluated status", () => {
  for (const [name, value] of Object.entries(replies)) assert.deepEqual(decodeWorkspace(value, name), value);
  const [question, reply] = decodeWorkspace(replies.chat_message_page, "chat_message_page").items;
  assert.equal(reply.kind, "reply");
  assert.equal(reply.reply_to, question.id);
  assert.equal(reply.provenance.identity.name, "Research");
  assert.equal(reply.provenance.quality_status, "not_evaluated");
  assert.equal(reply.provenance.output.schema_id, "imbra.content.text");
  for (const patch of [
    value => { delete value.provenance; },
    value => { value.author_kind = "human"; },
    value => { value.schema_version = "1.0.0"; },
    value => { value.schema_version = "2.0.0"; },
    value => { value.recipient = "someone-else"; },
    value => { value.provenance.quality_status = "verified"; },
    value => { value.provenance.work_sha256 = "unverified"; },
  ]) {
    const value = structuredClone(reply); patch(value);
    assert.throws(() => decodeWorkspace(value, "chat_statement"));
  }
});

test("typed chats preserve real storage receipts, participants and reply bindings", () => {
  for (const [name, value] of Object.entries(fixtures)) assert.deepEqual(decodeWorkspace(value, name), value);
  assert.equal(fixtures.chat_message_page.items[0].author_kind, "human");
  assert.equal(fixtures.chat_message_page.items[0].participants.length, 2);
  assert.equal(fixtures.chat_detail.members.length, 1);
});

test("chat transport rejects caller-selected authors and oversized or ambiguous membership", () => {
  for (const [name, patch] of [
    ["chat_send", value => { value.author = "model"; }],
    ["chat_send", value => { value.reasoning = "provider internals"; }],
    ["chat_send", value => { value.schema_version = "2.0.0"; }],
    ["chat_send", value => { value.text = "x".repeat(65537); }],
    ["chat_create", value => { value.members = ["imbra", "imbra"]; }],
    ["chat_create", value => { value.members = []; }],
    ["chat_update", value => { value.expected_revision = true; }],
    ["chat_messages_request", value => { value.limit = 101; }],
    ["chat_message_result", value => { value.message.author_kind = "model"; }],
  ]) {
    const value = structuredClone(fixtures[name]); patch(value);
    assert.throws(() => decodeWorkspace(value, name), undefined, name);
  }
});

test("Library sources retain native provenance and require matching message versions", () => {
  const values = JSON.parse(readFileSync(new URL("../../../../contracts/upstream/imbra/v1/fixtures/workspace/chat-sources.valid.json", import.meta.url), "utf8"));
  for (const [name, value] of Object.entries(values)) assert.deepEqual(decodeWorkspace(value, name), value);
  const question = values.chat_human_statement;
  assert.equal(question.source.id, values.chat_send.source);
  assert.ok(question.source.files[0].parts.some(part => part.kind === "image" && part.artifact.content_sha256));
  for (const [name, patch] of [
    ["chat_send", v => { v.schema_version = "1.0.0"; }],
    ["chat_send", v => { delete v.source; }],
    ["chat_human_statement", v => { v.schema_version = "1.0.0"; }],
    ["chat_human_statement", v => { delete v.source; }],
    ["chat_source_prepare", v => { v.works.push(v.works[0]); }],
    ["chat_source_detail", v => { v.files[0].parts[0].fidelity = "scientifically-verified"; }],
  ]) {
    const value = structuredClone(values[name]); patch(value);
    assert.throws(() => decodeWorkspace(value, name));
  }
});
