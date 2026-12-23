import assert from "node:assert/strict";
import test from "node:test";

import {
  InteractionController,
  PermissionError,
} from "../dist/src/interaction-controller.js";

const authority = {
  principals: ["person-1"],
  readable_scopes: ["project:1"],
  writable_scopes: ["project:1"],
  allowed_effects: ["pure", "read"],
  approvals: [],
};
const session = {
  schema_version: "1.0.0",
  session_id: "session-1",
  principal_id: "person-1",
  created_at: "2026-07-17T00:00:00Z",
  expires_at: "2099-01-01T00:00:00Z",
  authority,
  event_cursor: null,
  extensions: {},
};

test("interaction commands cannot widen authority and resume returns only new events", async () => {
  let replay = 0;
  const gateway = {
    submitCommand: async (command) => ({ command_id: command.command_id, state: "accepted", revision: 1 }),
    replayEvents: async () => ({
      schema_version: "1.0.0",
      events: replay++ === 0 ? [{
        schema_version: "1.0.0",
        event_id: "event-1",
        stream_id: "run-1",
        sequence: 1,
        event_type: "work.updated",
        subject_id: "work-1",
        subject_revision: 1,
        occurred_at: "2026-07-17T00:00:00Z",
        payload: { summary: "started" },
        artifacts: [],
        causation_id: null,
        correlation_id: null,
        extensions: {},
      }] : [],
      next_cursor: `cursor-${replay}`,
      has_more: false,
    }),
  };
  const controller = new InteractionController(gateway, session);
  await assert.rejects(
    () => controller.submit("work.start", "work-1", {}, {
      scope: "project:1",
      authority: { ...authority, allowed_effects: [...authority.allowed_effects, "write"] },
    }),
    PermissionError,
  );
  assert.equal((await controller.resume()).length, 1);
  assert.equal((await controller.resume()).length, 0);
});
