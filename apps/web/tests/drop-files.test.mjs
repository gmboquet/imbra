import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();
globalThis.URL.createObjectURL ??= () => "blob:x";

const { WorkbenchApp } = await import("../dist/src/app.js");
const { GatewayError } = await import("../dist/src/gateway.js");

/*
 * A drop with one bad file in it.
 *
 * An empty file uploads no chunk, so the daemon's read of it answered 404 `artifact_not_found` — and any
 * 404 was taken for a daemon too old to have the upload route. Dropping `field-notes.txt` (0 B) beside
 * `rain-report.txt` made both chips vanish and asked "Which folder are those 2 files in?", and
 * `rain-report.txt` was never uploaded or read.
 */

function composerApp() {
  const root = new FakeElement("div");
  const app = new WorkbenchApp(root, { workspace: `drop-${Math.random()}`, getWorkbench: async () => ({}) });
  const asked = [];
  const staged = [];
  Object.assign(app, {
    announce() {}, showView() {}, renderKnowledge() {}, renderAttachments() {},
    askFolderAccess: (names) => asked.push(names),
  });
  return { app, asked, staged };
}
const file = (name, content) => ({ name, size: content.length, arrayBuffer: async () => new TextEncoder().encode(content).buffer });
const report = (path) => ({ path, root: "/staged", indexed: 1, passages: 3, unchanged: 0, awaitingVision: [], failed: [], skipped: [], summary: "Read." });

test("an empty file is refused on its own, and the file beside it is still read", async () => {
  const { app, asked, staged } = composerApp();
  app.stageDropped = async (_bytes, name) => { staged.push(name); return report(`/staged/${name}`); };
  const dropped = [file("field-notes.txt", ""), file("rain-report.txt", "Rain: 42 mm")];
  await app.sendDropped({ names: dropped.map((f) => f.name), carried: dropped, paths: [] }, "attach");
  assert.deepEqual(asked, [], "the whole drop was abandoned for the folder question");
  assert.deepEqual(staged, ["rain-report.txt"]);
  const byName = Object.fromEntries(app.attachments.map((a) => [a.name, a]));
  assert.equal(byName["field-notes.txt"].state, "failed");
  assert.match(byName["field-notes.txt"].detail, /is empty/);
  assert.equal(byName["rain-report.txt"].state, "ready");
});

test("a 404 about the file is a failed file; only a missing route falls back to the folder question", async () => {
  const notFound = composerApp();
  notFound.app.stageDropped = async () => {
    throw new GatewayError("artifact drop-abc was not found", { status: 404, code: "artifact_not_found" });
  };
  await notFound.app.sendDropped({ names: ["a.txt"], carried: [file("a.txt", "x")], paths: [] }, "attach");
  assert.deepEqual(notFound.asked, []);
  assert.equal(notFound.app.attachments[0].state, "failed");

  const oldDaemon = composerApp();
  oldDaemon.app.stageDropped = async () => {
    throw new GatewayError("no route for POST /v1/artifacts/uploads", { status: 404, code: "not_found" });
  };
  await oldDaemon.app.sendDropped({ names: ["a.txt"], carried: [file("a.txt", "x")], paths: [] }, "attach");
  assert.deepEqual(oldDaemon.asked, [["a.txt"]], "a daemon without the route no longer gets the folder question");
  assert.deepEqual(oldDaemon.app.attachments, []);
});
