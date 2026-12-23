import assert from "node:assert/strict";
import test from "node:test";
import { readFolderDrop } from "../dist/src/dropped-files.js";
import { WorkbenchApp } from "../dist/src/app.js";
import { installFakeDOM } from "./dom-fixture.mjs";

const file = (name) => ({ name, isFile: true, isDirectory: false,
  file(done) { done({ name, size: 1, arrayBuffer: async () => new Uint8Array([42]).buffer }); } });
const folder = (name, pages) => ({ name, isFile: false, isDirectory: true, createReader() {
  let index = 0;
  return { readEntries(done) { done(pages[index++] ?? []); } };
} });
const transfer = (...entries) => ({ items: entries.map((entry) => ({ webkitGetAsEntry: () => entry })) });

test("directory drops read every page, every root, and nested files without reading bytes", async () => {
  const first = Array.from({ length: 100 }, (_, i) => file(`paper-${i}.pdf`));
  const result = await readFolderDrop(transfer(folder("Research", [first, [folder("实验", [[file("data.h5")]])]]), folder("Slides", [[file("figures.pptx")]])));
  assert.equal(result.carried.length, 102);
  assert.equal(result.carried[100].relativePath, "Research/实验/data.h5");
  assert.equal(result.carried[101].relativePath, "Slides/figures.pptx");
  assert.deepEqual(result.issues, []);
  assert.equal(new Uint8Array(await result.carried[101].arrayBuffer())[0], 42);
});

test("inaccessible subfolders report their own failure and preserve readable siblings", async () => {
  const denied = { name: "private", isDirectory: true, isFile: false,
    createReader: () => ({ readEntries(_done, fail) { fail(new Error("Access denied")); } }) };
  const result = await readFolderDrop(transfer(folder("Research", [[denied, file("good.csv")]])));
  assert.equal(result.carried.length, 1);
  assert.deepEqual(result.issues, [{ path: "Research/private", message: "Access denied" }]);
});

test("discovery limits stop cleanly and cancellation interrupts an unresponsive directory", async () => {
  const result = await readFolderDrop(transfer(folder("Big", [[file("one"), file("two"), file("three")]])), { maxEntries: 3 });
  assert.equal(result.carried.length, 2);
  assert.match(result.issues[0].message, /stopped at 3/);
  const controller = new AbortController();
  const hanging = { name: "offline", isDirectory: true, isFile: false, createReader: () => ({ readEntries() {} }) };
  const pending = readFolderDrop(transfer(hanging), { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
});

test("handles are captured before the drop event loses its data store", async () => {
  let readable = true;
  const pending = readFolderDrop({ items: [{ webkitGetAsEntry() {
    assert.equal(readable, true);
    return folder("root", [[file("a.txt")]]);
  } }] });
  readable = false;
  assert.equal((await pending).carried.length, 1);
});

test("Library drop dispatches all native roots, preserving failures alongside successes", async () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  const results = new FakeElement("ul"); results.id = "folder-file-results"; root.append(results);
  const calls = [];
  const app = new WorkbenchApp(root, {
    workspace: "test", indexFolder: async (path) => {
      calls.push(path);
      if (path === "/bad") throw new Error("Cannot read bad folder");
      return { summary: `Read ${path}`, failed: [] };
    }, getWorkbench: async () => ({}),
  });
  app.announce = () => {};
  app.showView = () => {};
  app.renderKnowledge = () => {};
  app.queueBrowserDrop({ files: [{ path: "/first" }, { path: "/bad" }, { path: "/last" }] }, "index");
  await app.importQueue;
  assert.deepEqual(calls, ["/first", "/bad", "/last"]);
  assert.equal(results.children.length, 3);
  assert.equal(results.children[1].dataset.state, "failed");
  assert.equal(results.children[2].dataset.state, "processed");
});

test("oversize browser files are rejected before allocating their contents", async () => {
  const { FakeElement } = installFakeDOM();
  const app = new WorkbenchApp(new FakeElement("div"), { getWorkbench: async () => ({}) });
  app.announce = () => {};
  app.showView = () => {};
  app.renderKnowledge = () => {};
  let opened = false;
  await app.sendDropped({ paths: [], names: ["large.h5"], carried: [{ name: "large.h5", size: 100 * 1024 * 1024,
    arrayBuffer: async () => { opened = true; return new ArrayBuffer(0); } }] }, "index");
  assert.equal(opened, false);
});
