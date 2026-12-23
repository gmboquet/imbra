import assert from "node:assert/strict";
import test from "node:test";

import { renderInteractionView } from "../dist/src/interaction-view.js";
import { installFakeDOM } from "./dom-fixture.mjs";

test("interaction view retains event identity and focuses an explicit event", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderInteractionView(root, [{
    eventID: "event-1",
    sequence: 2,
    revision: 3,
    occurredAt: "2026-07-17T00:00:00Z",
    kind: "work.updated",
    summary: "Completed safely",
    status: "completed",
    artifacts: [],
  }], { focusEventID: "event-1" });
  const row = root.querySelector('[data-event-id="event-1"]');
  assert.equal(row.dataset.revision, "3");
  assert.equal(row.focused, true);
});
