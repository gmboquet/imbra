import assert from "node:assert/strict";
import test from "node:test";
import { readOperationalHealth, connectionSummary, publicError, submissionNotice, recoveryAdvice } from "../dist/src/operational-health.js";

const receipt = (over = {}) => ({
  schema_version: "1.0.0", checked_at: "2026-09-13T00:00:00Z",
  history: { state: "ready", code: "ok", message: "History is readable.", recovery_action: "none", cursor_epoch: "cursor-2" },
  submission: { state: "ready" }, ...over,
});

test("absent, unsupported and malformed health never imply durable readiness", () => {
  for (const raw of [undefined, null, [], "ready", 1, {}, receipt({ schema_version: "2.0.0" }),
    receipt({ history: { state: ["ready"] }, submission: { state: ["ready"] } }),
    receipt({ history: { state: true }, submission: { state: 1 } }),
    receipt({ history: { state: "available" }, submission: { state: "available" } })]) {
    const health = readOperationalHealth(raw);
    assert.equal(health.history, "unchecked");
    assert.equal(health.submission, "unchecked");
    assert.match(connectionSummary(true, "this machine", health), /has not been checked/);
    assert.doesNotMatch(connectionSummary(true, "this machine", health), /are ready/);
  }
});

test("only explicit supported readiness produces a ready connection summary", () => {
  const health = readOperationalHealth(receipt());
  assert.equal(health.history, "ready");
  assert.equal(health.submission, "ready");
  assert.equal(health.checkedAt, "2026-09-13T00:00:00Z");
  assert.equal(health.cursorEpoch, "cursor-2");
  assert.match(connectionSummary(true, "this machine", health), /Chat history and submission are ready/);
  const incomplete = readOperationalHealth(receipt({ submission: {} }));
  assert.equal(incomplete.submission, "unchecked");
  assert.match(connectionSummary(true, "this machine", incomplete), /has not been checked/);
});

test("degraded history blocks submission even if the submission field says ready", () => {
  const health = readOperationalHealth(receipt({ history: { state: "degraded", code: "event_sequence_conflict", recovery_action: "repair_history" } }));
  assert.equal(health.submission, "blocked");
  assert.equal(health.code, "event_sequence_conflict");
  assert.match(connectionSummary(true, "this machine", health), /chat submission is blocked/);
  assert.match(recoveryAdvice(health), /read-only.*will not repair, delete or resend/);
  assert.match(connectionSummary(false, "this machine", health), /Not connected.*drafts are kept/);
  assert.match(connectionSummary(false, "this machine", health, true), /did not answer in time.*last loaded state/);
});

test("public errors hide internal paths while keeping a concrete recovery step", () => {
  const log = publicError("/Users/private-name/.mixle-agent/daemon/events.jsonl is out of sequence at line 43027");
  assert.doesNotMatch(log, /Users|private-name|events\.jsonl|43027/);
  assert.match(log, /Chat history needs attention.*draft is kept.*Connection details/);
  for (const path of ["/Users/private-name/secrets", "/private/tmp/worker/file", "/home/private-name/file", String.raw`C:\Users\private-name\file`]) {
    const message = publicError(`Could not read ${path}`);
    assert.doesNotMatch(message, /private-name|worker\/file|Users/);
    assert.match(message, /diagnostic details.*retry/i);
  }
  assert.equal(publicError("The service returned 503; retry shortly."), "The service returned 503; retry shortly.");
});

test("failed preacceptance submission keeps the prior run separate from the failed attempt", () => {
  for (const run_id of [undefined, null]) {
    const notice = submissionNotice({ state: "failed", run_id, message: "events.jsonl is out of sequence" });
    assert.match(notice, /not accepted/);
    assert.match(notice, /draft is kept/);
    assert.match(notice, /Existing run results are kept under their original run/);
    assert.doesNotMatch(notice, /submitted run failed|events\.jsonl/);
  }
  assert.match(submissionNotice({ state: "failed", run_id: "run-123", message: "Model unavailable" }), /submitted run failed.*Model unavailable/);
  for (const raw of [null, {}, { state: "pending" }, { state: "succeeded" }]) assert.equal(submissionNotice(raw), null);
});

test("recovery suggestions distinguish read-only recheck, cursor replay and uncertain acceptance", () => {
  const health = (recovery_action) => readOperationalHealth(receipt({ history: { state: "ready", recovery_action } }));
  assert.match(recoveryAdvice(health("replay_events")), /replay events by identity.*keep your conversations/);
  assert.match(recoveryAdvice(health("retry")), /acceptance is uncertain/);
  assert.match(recoveryAdvice(readOperationalHealth(null)), /successful read alone does not confirm chat readiness/);
  assert.equal(health(["repair_history"]).action, "none");
});


test("reference and legacy workspaces without an address still have a usable connection label",()=>{
 const health=readOperationalHealth(null);
 assert.match(connectionSummary(true,"",health),/Connected to this workspace \(address not reported\)/);
 assert.match(connectionSummary(false,"   ",health),/Not connected to this workspace/);
 assert.doesNotMatch(connectionSummary(true,"",health),/Connected to \./);
});
