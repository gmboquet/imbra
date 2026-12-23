// Opt-in. This submits one local arithmetic question to a disposable test workspace.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/imbra.mjs", import.meta.url));
const origin = process.env.IMBRA_GATEWAY;

function invoke(...args) {
  const result = spawnSync(process.execPath, [cli, ...args, "--json"], {
    encoding: "utf8",
    timeout: 35_000,
    env: { IMBRA_GATEWAY: origin },
  });
  assert.ifError(result.error);
  const valid = args[0] === "result" ? [0, 2, 3] : [0];
  assert.ok(valid.includes(result.status), `${args[0]} failed: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

test("CLI submits a question and verifies the returned answer bytes", async () => {
  assert.match(origin ?? "", /^http:\/\/127\.0\.0\.1:\d+\/?$/,
    "Set IMBRA_GATEWAY to an explicit loopback port for a disposable test workspace.");
  const { authority } = invoke("whoami");
  const scope = authority.writable_scopes[0];
  assert.ok(scope, "The test workspace must be writable.");
  const initial = invoke("status");
  assert.equal(initial.has_more, false, "Use a fresh test workspace.");
  assert.deepEqual(invoke("approvals"), [], "Use a test workspace without outstanding approvals.");
  const objective = "What is 17 + 25?";
  const target = `problem-${crypto.randomUUID()}`;
  const receipt = invoke("submit", "--local", "--scope", scope, "--problem", target, "--objective", objective);
  assert.match(receipt.state, /^(accepted|applied)$/);
  const deadline = Date.now() + 120_000;
  let current;
  do {
    const { events } = invoke("status", "--cursor", initial.next_cursor);
    const submitted = events.find(event => event.causation_id === receipt.command_id ||
      event.payload.objective === objective || event.payload.problem_id === target);
    if (submitted) {
      current = invoke("result");
      if (current.output && (current.problem_id === target ||
          current.problem_id === submitted.payload.problem_id || current.run_id === submitted.subject_id)) break;
    }
    current = undefined;
    await wait(500);
  } while (Date.now() < deadline);
  assert.ok(current?.output, "Expected a fresh answer artifact tied to the submitted command.");
  const { output } = invoke("result", "--problem", current.problem_id);
  const answer = invoke("artifact", "--id", output.artifact_id, "--sha256", output.content_sha256);
  assert.equal(answer.content_sha256, output.content_sha256);
  assert.match(answer.text, /\b42\b/);
});
