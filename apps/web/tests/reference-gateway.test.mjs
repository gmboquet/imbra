import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { ReferenceGateway } from "../dist/mocks/reference-gateway.js";

const fixtureURL = new URL("../../reference-fixtures/application-workbench.valid.json", import.meta.url);
const fixture = JSON.parse(await readFile(fixtureURL, "utf8"));

test("reference gateway deduplicates problem commands", async () => {
  const gateway = new ReferenceGateway(fixture);
  const command = {
    command_id: "command-test-1",
    idempotency_key: "problem.submit:test-1",
    payload: {
      objective: "Compute a bounded posterior.",
      acceptance: { requires_evidence: true },
      wall_seconds: 30,
    },
  };
  const first = await gateway.submitProblem(command);
  const second = await gateway.submitProblem({ ...command, command_id: "different" });
  assert.deepEqual(second, first);
});

test("approval decisions remove exactly one pending request", async () => {
  const gateway = new ReferenceGateway(fixture);
  const before = await gateway.getWorkbench();
  await gateway.decideApproval({
    decision_id: "decision-test-1",
    approval_id: before.approvals[0].approval_id,
    state: "denied",
  });
  const after = await gateway.getWorkbench();
  assert.equal(after.approvals.length, before.approvals.length - 1);
});

test("cursor replay does not return an already observed event", async () => {
  const gateway = new ReferenceGateway(fixture);
  const initial = await gateway.replayEvents(null);
  assert.equal(initial.events.length, 1);
  const replay = await gateway.replayEvents(initial.next_cursor);
  assert.deepEqual(replay.events, []);
  assert.equal(replay.has_more, false);
});
