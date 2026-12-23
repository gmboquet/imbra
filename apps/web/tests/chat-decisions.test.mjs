import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();

const { WorkbenchApp } = await import("../dist/src/app.js");

/*
 * The conversation's approval card now offers what Activity offers, Narrow included. The handler
 * behind it took only "approved" and "denied", so Narrow there would have been a button that did
 * nothing at all.
 */
test("Narrow pressed in the conversation is carried to the decision", () => {
  const root = new FakeElement("div");
  const stream = new FakeElement("div");
  stream.id = "messenger-stream";
  const button = new FakeElement("button");
  button.dataset.decide = "narrowed";
  button.dataset.approvalId = "approval-1";
  button.closest = (selector) => (selector === "[data-decide]" ? button : null);
  stream.append(button);
  root.append(stream);

  const decided = [];
  const approval = { approval_id: "approval-1" };
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    root,
    state: { approvals: [approval] },
    announce() {},
    refresh: async () => {},
    decideApproval: async (which, state) => { decided.push([which.approval_id, state]); },
  });
  app.bindBlockingDecisions();
  stream.dispatch("click", { target: button });
  assert.deepEqual(decided, [["approval-1", "narrowed"]]);
});
