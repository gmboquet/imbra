import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";
installFakeDOM();
const { channelSummary, readChannels, renderChannels } = await import("../dist/src/channels.js");

function collect(node, found = []) {
  found.push(node);
  for (const child of node.children ?? []) collect(child, found);
  return found;
}
const textOf = (root) => collect(root).map((n) => n.textContent).join(" ");

const OPEN = {
  channel: "telegram", conversation_id: "chat-42", principal: "user:morgan",
  effects: ["pure", "read"], senders: 1, requires_mention: true, revoked_at: null,
};

/*
 * A bridge is the one thing here that talks to somebody else's server and lets a remote person start
 * work on this machine. Nothing published it and nothing could close it — `revokedAt` was in the shape
 * with no code setting it, so withdrawing consent meant editing a file.
 */
test("an open bridge says what it may do and offers to close it", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderChannels(root, readChannels([OPEN]));
  const said = textOf(root);
  assert.match(said, /1 conversation can reach this machine over a messaging service/);
  // What it may do is the whole of what somebody is consenting to.
  assert.match(said, /may pure, read/);
  assert.match(said, /must name the bot/);
  const close = collect(root).find((n) => n.dataset?.revokeChannel !== undefined);
  assert.equal(close?.dataset.revokeChannel, "telegram:chat-42");
});

// Marked, not deleted: "this was open until Tuesday" is a different fact from "never open", and only
// one of them survives a deletion.
test("a closed bridge stays on the list, and offers no button", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderChannels(root, readChannels([{ ...OPEN, revoked_at: "2026-09-07T12:00:00.000Z" }]));
  const said = textOf(root);
  assert.match(said, /Closed 2026-09-07/);
  assert.match(said, /No conversation is bridged now; 1 was and has been closed/);
  assert.equal(collect(root).find((n) => n.dataset?.revokeChannel !== undefined), undefined);
});

/*
 * The empty state says what the absence means rather than showing an empty list: "nothing is bridged"
 * is a fact somebody checking their privacy wants stated, not inferred from a blank.
 */
test("a machine with no bridge says so plainly", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderChannels(root, readChannels([]));
  assert.match(textOf(root), /No conversation is bridged to a messaging service/);
  assert.equal(channelSummary([]), "No conversation is bridged to a messaging service. Nothing here can be reached from one.");
});

test("a malformed row is dropped rather than rendered blank", () => {
  assert.deepEqual(readChannels([{ channel: "telegram" }, null, 7, "x"]), []);
  assert.deepEqual(readChannels(undefined), []);
});
