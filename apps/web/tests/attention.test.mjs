import assert from "node:assert/strict";
import test from "node:test";

/*
 * A run that stops for an approval waits until somebody answers. Found on 2026-09-29: the desktop host's
 * `notify` only printed and nothing called it, so a person who switched away came back to a run that had
 * waited the whole time.
 */

const calls = [];
globalThis.__TAURI__ = { core: { invoke: async (command, args) => { calls.push([command, args]); return null; } } };
const { waitingOnYou } = await import("../dist/src/attention.js");

test("the Dock carries how many approvals wait, and bounces once for each new one while the window is not in front", () => {
  const a1 = { approval_id: "approval-1", action: "awk '{print $4}' /data/stacking-velocities.txt" };
  const a2 = { approval_id: "approval-2", action: "find . -name stacking-velocities.txt" };
  waitingOnYou([], true);
  assert.deepEqual(calls, [], "nothing waiting, nothing said");

  waitingOnYou([a1], true);
  assert.deepEqual(calls, [["set_waiting", { count: 1 }]], "in front: counted, not bounced");

  calls.length = 0;
  waitingOnYou([a1, a2], false);
  assert.deepEqual(calls.map(([command]) => command), ["set_waiting", "notify"]);
  assert.equal(calls[0][1].count, 2);
  const intent = calls[1][1].intent;
  assert.deepEqual([intent.notification_id, intent.route, intent.subject_id], ["approval-2", "approval", "approval-2"], "only the new one");
  assert.equal(intent.body, a2.action);

  calls.length = 0;
  waitingOnYou([a2], false);
  assert.deepEqual(calls, [["set_waiting", { count: 1 }]], "an approval already said is not said again");
  calls.length = 0;
  waitingOnYou([], false);
  assert.deepEqual(calls, [["set_waiting", { count: 0 }]], "and the Dock is cleared when none wait");
});
