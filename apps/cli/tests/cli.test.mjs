import assert from "node:assert/strict";
import test from "node:test";

import { DeviceAuthenticator, MemoryCredentialStore } from "../dist/src/auth.js";
import { runCLI } from "../dist/src/cli.js";
import { renderEventPage, renderResult } from "../dist/src/render.js";

const session = {
  schema_version: "1.0.0",
  session_id: "session-1",
  principal_id: "principal-1",
  created_at: "2026-07-17T00:00:00Z",
  expires_at: "2099-01-01T00:00:00Z",
  authority: {
    principals: ["principal-1"],
    readable_scopes: ["project:1"],
    writable_scopes: ["project:1"],
    allowed_effects: ["pure", "read", "write"],
    approvals: [],
  },
  event_cursor: null,
  extensions: {},
};

const dependencies = (isTTY = true) => {
  const stdout = [];
  const stderr = [];
  const commands = [];
  const approvals = [];
  const store = new MemoryCredentialStore();
  const authClient = {
    startDeviceAuthorization: async () => ({
      device_code: "device-1",
      user_code: "ABCD",
      verification_uri: "https://login.example.test",
      expires_in: 60,
      interval: 1,
    }),
    pollDeviceAuthorization: async () => ({ state: "authorized", access_token: "secret" }),
  };
  const client = {
    ...authClient,
    session: async () => session,
    command: async (value) => {
      commands.push(value);
      return { command_id: value.command_id, state: "accepted", revision: 2 };
    },
    events: async () => ({ schema_version: "1.0.0", events: [], next_cursor: "cursor-1", has_more: false }),
    approvals: async () => [{
      approval_id: "approval-1", expires_at: "2099-01-01T00:00:00Z",
      requested_authority: { ...session.authority, allowed_effects: ["write"], approvals: ["approval-1"] },
    }],
    approval: async (value) => {
      approvals.push(value);
      return { state: value.state };
    },
    result: async (problemID) => ({
      schema_version: "1.0.0",
      problem_id: problemID,
      status: "partial",
      output: null,
      evidence: [],
      limitations: ["bounded reference"],
      unresolved: ["more data"],
      run_id: "run-1",
    }),
    artifact: async (artifactID) => ({
      artifact_id: artifactID,
      schema_id: "imbra://schema/example/1",
      schema_version: "1.0.0",
      content_sha256: "a".repeat(64),
      media_type: "application/json",
      revision: 1,
      size_bytes: 42,
    }),
  };
  return {
    value: {
      client,
      authenticator: new DeviceAuthenticator(authClient, store, {
        wait: async () => {},
      }),
      io: {
        stdout: (value) => stdout.push(value),
        stderr: (value) => stderr.push(value),
        isTTY,
      },
      now: () => new Date("2026-07-17T00:00:00Z"),
      randomID: (() => {
        let id = 0;
        return () => String(++id);
      })(),
    },
    stdout,
    stderr,
    commands,
    approvals,
  };
};

test("submit and cancellation are typed gateway commands", async () => {
  const fixture = dependencies();
  assert.equal(await runCLI([
    "submit", "--scope", "project:1", "--problem", "problem-1", "--objective", "Estimate porosity",
  ], fixture.value), 0);
  assert.equal(fixture.commands[0].command_type, "problem.submit");
  assert.equal(fixture.commands[0].authority, session.authority);
  assert.equal(await runCLI([
    "cancel", "--scope", "project:1", "--target", "run-1", "--revision", "2",
  ], fixture.value), 0);
  assert.equal(fixture.commands[1].command_type, "run.stop");
  assert.equal(fixture.commands[1].expected_revision, 2);
  // The target has to reach `stopRun` where it reads it. Sent without a run id it stops everything
  // running, which is not what naming one means.
  assert.equal(fixture.commands[1].payload.run_id, "run-1");
});

test("headless mode never infers approval", async () => {
  const fixture = dependencies(false);
  assert.equal(await runCLI([
    "approve", "--scope", "project:1", "--id", "approval-1", "--state", "approved",
  ], fixture.value), 64);
  assert.equal(fixture.approvals.length, 0);
  assert.match(fixture.stderr[0], /explicit-headless-approval/);
  assert.equal(await runCLI([
    "approve", "--scope", "project:1", "--id", "approval-1", "--state", "denied",
    "--explicit-headless-approval",
  ], fixture.value), 0);
  assert.equal(fixture.approvals[0].state, "denied");
});

test("login uses device flow and result returns a stable partial exit code", async () => {
  const fixture = dependencies();
  assert.equal(await runCLI(["login"], fixture.value), 0);
  assert.match(fixture.stdout[0], /https:\/\/login.example.test/);
  assert.equal(await runCLI(["result", "--problem", "problem-1"], fixture.value), 2);
  assert.match(fixture.stdout.at(-1), /unresolved: more data/);
});

test("terminal rendering is bounded and strips control characters", () => {
  const event = {
    schema_version: "1.0.0",
    event_id: "event-1",
    stream_id: "run-1",
    sequence: 1,
    event_type: "work.updated",
    subject_id: "work-1",
    subject_revision: 1,
    occurred_at: "2026-07-17T00:00:00Z",
    payload: { summary: "unsafe\u0000text" },
    artifacts: [],
    causation_id: null,
    correlation_id: null,
    extensions: {},
  };
  const rendered = renderEventPage({
    schema_version: "1.0.0",
    events: [event],
    next_cursor: "cursor-1",
    has_more: false,
  });
  assert.equal(rendered.includes("\u0000"), false);
  assert.match(rendered, /unsafe�text/);
  const result = renderResult({
    schema_version: "1.0.0",
    problem_id: "problem-1",
    status: "cancelled",
    output: null,
    evidence: [],
    limitations: ["stopped by user"],
    unresolved: [],
    run_id: "run-1",
  }, { maxCharacters: 30 });
  assert.ok(result.length <= 31);
});

test("paired readers decide only an explicit pending approval and cannot submit commands", async () => {
  const fixture = dependencies();
  const reader = {
    ...session,
    authority: { ...session.authority, writable_scopes: [], allowed_effects: ["read"], approvals: ["approval-1"] },
  };
  fixture.value.client.session = async () => reader;
  const args = ["approve", "--scope", "project:1", "--state", "approved", "--id"];
  assert.equal(await runCLI([...args, "approval-2"], fixture.value), 64);
  assert.equal(await runCLI([...args, "approval-1"], fixture.value), 0);
  assert.equal(fixture.approvals.length, 1);
  assert.deepEqual(fixture.approvals[0].effective_authority.approvals, ["approval-1"]);
  assert.deepEqual(fixture.approvals[0].effective_authority.allowed_effects, ["write"]);
  assert.equal(await runCLI(["submit", "--scope", "project:1", "--problem", "p", "--objective", "test"], fixture.value), 64);
  assert.equal(fixture.commands.length, 0);
});

test("invalid flags, expired approvals and broader requests cannot trigger side effects", async () => {
  const fixture = dependencies(false);
  const args = ["approve", "--scope", "project:1", "--state", "approved", "--id", "approval-1", "--explicit-headless-approval"];
  assert.equal(await runCLI([...args, "false"], fixture.value), 64);
  assert.equal(await runCLI([...args, "--id", "approval-2"], fixture.value), 64);
  assert.equal(await runCLI([...args, "--unknown"], fixture.value), 64);
  const [request] = await fixture.value.client.approvals();
  fixture.value.client.approvals = async () => [{ ...request, expires_at: "2001-01-01T00:00:00Z" }];
  assert.equal(await runCLI(args, fixture.value), 64);
  fixture.value.client.approvals = async () => [{
    ...request, requested_authority: { ...request.requested_authority, writable_scopes: ["project:2"] },
  }];
  assert.equal(await runCLI(args, fixture.value), 64);
  assert.equal(fixture.approvals.length, 0);
});

test("local submission requests local-only execution and rejected receipts fail", async () => {
  const fixture = dependencies();
  const args = ["submit", "--scope", "project:1", "--problem", "p", "--objective", "test", "--local"];
  assert.equal(await runCLI(args, fixture.value), 0);
  assert.equal(fixture.commands[0].payload.must_stay_local, true);
  fixture.value.client.command = async () => ({ command_id: "c", state: "refused", revision: 1 });
  assert.equal(await runCLI(args, fixture.value), 1);
});

test("whoami omits administrative extensions while preserving scopes", async () => {
  const fixture = dependencies();
  fixture.value.client.session = async () => ({ ...session, extensions: { "imbra.app:devices": [{ label: "test" }] } });
  assert.equal(await runCLI(["whoami", "--json"], fixture.value), 0);
  const identity = JSON.parse(fixture.stdout[0]);
  assert.deepEqual(identity.extensions, {});
  assert.deepEqual(identity.authority.writable_scopes, ["project:1"]);
});
