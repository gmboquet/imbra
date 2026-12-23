import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();
const { WorkbenchApp } = await import("../dist/src/app.js");

/*
 * The poll, while a run this page did not send is going.
 *
 * The heartbeat skipped every read while the last one said a run was going, on the reasoning that a run
 * has its own poll — only one this page sent does. An approval answered in another tab went on reading
 * "1 waiting" for twenty-five seconds and more, and after the daemon went idle, twenty-two seconds passed
 * with no read at all.
 */

function beating(state, sending = false) {
  const intervals = [];
  const originalSet = globalThis.window.setInterval;
  globalThis.window.setInterval = (run, ms) => { intervals.push({ run, ms }); return intervals.length; };
  const app = Object.create(WorkbenchApp.prototype);
  let reads = 0;
  Object.assign(app, { state, sending, refresh: async () => { reads += 1; } });
  try {
    app.beat();
  } finally {
    globalThis.window.setInterval = originalSet;
  }
  return { tick: () => intervals.forEach(({ run }) => run()), reads: () => reads };
}

test("the workbench is read again while a run is going, unless this page is sending", () => {
  globalThis.window ??= {};
  globalThis.window.setInterval ??= () => 0;
  const running = beating({ execution: { status: "running", run_id: "run-from-the-cli" } });
  running.tick();
  running.tick();
  assert.equal(running.reads(), 2, "a run this page did not send froze the page on its last read");

  const sending = beating({ execution: { status: "running", run_id: "run-mine" } }, true);
  sending.tick();
  assert.equal(sending.reads(), 0, "a send has its own poll, and the two raced");
});
