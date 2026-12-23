import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();
const { WorkbenchApp } = await import("../dist/src/app.js");

const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const text = (node) => (node.textContent ?? "") + (node.children ?? []).map(text).join(" ");
const report = { root: "/data/survey", indexed: 3, passages: 12, unchanged: 0, awaitingVision: [], failed: [], skipped: [], summary: "3 files read into 12 passages." };

/*
 * Adding a folder in the Library.
 *
 * It was one request held open for the whole read: the button stayed disabled for as long as the folder
 * took, the read never appeared under "Reading in the background", and after ten minutes the line said
 * the gateway had not answered while the daemon went on reading.
 */
test("adding a folder queues it, frees the button at once, and shows the report when the read finishes", async () => {
  const root = new FakeElement("main");
  const hub = new FakeElement("section");
  const local = new FakeElement("div"); local.id = "library-local";
  const zone = new FakeElement("div"); zone.id = "folder-drop";
  const field = new FakeElement("input"); field.id = "folder-path"; field.value = "/data/survey";
  const button = new FakeElement("button"); button.id = "add-folder";
  const line = new FakeElement("p"); line.id = "folder-report";
  zone.append(field, button);
  hub.append(local, zone, line);
  root.append(hub);

  let finish = () => undefined;
  const reading = new Promise((resolve) => { finish = resolve; });
  const asked = [];
  let rendered = 0;
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    root,
    renderKnowledge: () => { rendered += 1; },
    showConnection: () => {},
    announce: () => {},
    gateway: {
      indexFolder: async (path, vision, options) => {
        asked.push({ path, vision, options: Object.keys(options ?? {}) });
        options?.onQueued?.({ jobId: "index-1", path, state: "queued", startedAt: "2026-09-27T01:00:00Z", endedAt: null, report: null, error: null });
        await reading;
        return report;
      },
      listIndexJobs: async () => [],
      stopIndexJob: async () => {},
      listAddedFolders: async () => [],
      removeAddedFolder: async () => ({ forgot: [], passagesKept: 0, because: "" }),
      getWorkbench: async () => ({ knowledge: { claims: [] } }),
    },
  });
  app.wireAddFolder();
  assert.ok(root.querySelector("#library-jobs"), "what is being read is shown beside the files");
  assert.ok(root.querySelector("#library-folders"), "and the folders kept up to date beside that");

  button.dispatch("click");
  await settle();
  assert.deepEqual(asked, [{ path: "/data/survey", vision: undefined, options: ["onQueued"] }], "no pace asked for: a Library folder is read politely");
  assert.equal(button.disabled, false, "another folder can be added while this one is read");
  assert.match(line.textContent, /Reading \/data\/survey in the background/);

  finish();
  await settle();
  assert.equal(line.textContent, report.summary);
  assert.equal(rendered, 1, "the claims it read are shown");
  assert.doesNotMatch(text(root), /did not answer/);
});
