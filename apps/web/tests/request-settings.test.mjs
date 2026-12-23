import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();
const { WorkbenchApp } = await import("../dist/src/app.js");
const { PreferenceStore } = await import("../dist/src/preferences.js");

function settings() {
  const root = document.createElement("main");
  const app = Object.assign(Object.create(WorkbenchApp.prototype), {
    root, stored: { conversations: [] }, preferences: new PreferenceStore(localStorage),
    showRoute() {}, announce() {},
  });
  const add = (tag, id) => {
    const element = document.createElement(tag);
    element.id = id;
    root.append(element);
    return element;
  };
  return { app, add };
}

test("changing a chat default preserves choices from another tab, including the local-only route", () => {
  localStorage.clear();
  const { app, add } = settings();
  const model = add("select", "default-model");
  const approval = add("select", "default-approval");
  const status = add("p", "chat-defaults-status");
  app.bindChatDefaults();
  app.preferences.save({ ...app.preferences.load(), defaultModel: "local-only", language: "zh-Hant" });
  approval.value = "auto";
  approval.dispatch("change");
  assert.equal(model.value, "local-only");
  assert.equal(app.chosenModel, "local-only");
  assert.equal(app.preferences.load().language, "zh-Hant");
  assert.equal(app.preferences.load().defaultApprovalMode, "auto");
  app.preferences.save({ ...app.preferences.load(), defaultApprovalMode: "manual" });
  model.value = "fast";
  model.dispatch("change");
  assert.equal(app.approvalMode, "manual");
  assert.equal(approval.value, "manual");
  assert.match(status.textContent, /Saved/);
});

test("a refused write restores both chat defaults and the active conversation's policy", () => {
  const { app, add } = settings();
  const model = add("select", "default-model");
  const approval = add("select", "default-approval");
  const status = add("p", "chat-defaults-status");
  const saved = JSON.stringify({ defaultModel: "local-only", defaultApprovalMode: "manual" });
  app.preferences = new PreferenceStore({ getItem: () => saved, setItem() {}, removeItem() {} });
  app.bindChatDefaults();
  approval.value = "bypass";
  approval.dispatch("change");
  assert.equal(approval.value, "manual");
  assert.equal(app.approvalMode, "manual");
  assert.equal(model.value, "local-only");
  assert.match(status.textContent, /could not be saved/);
});

test("language changes revert without reloading when preferences cannot be written", () => {
  const { app, add } = settings();
  const picker = add("select", "language-pick");
  const note = add("p", "language-note");
  app.preferences = new PreferenceStore({ getItem: () => null, setItem() {}, removeItem() {} });
  app.bindLanguage();
  picker.value = "zh-Hans";
  picker.dispatch("change");
  assert.equal(picker.value, "system");
  assert.match(note.textContent, /could not be saved/);
});

test("knowledge store retries preserve typed paths and submit only once while saving", async () => {
  const { app, add } = settings();
  const form = add("form", "knowledge-store-form");
  const input = add("input", "knowledge-store-root");
  const save = add("button", "knowledge-store-save");
  const retry = add("button", "knowledge-store-retry");
  const note = add("p", "knowledge-store-note");
  const read = Promise.withResolvers();
  const write = Promise.withResolvers();
  const roots = [];
  let attempts = 0;
  app.gateway = {
    workspaceLocation() { return attempts++ === 0 ? Promise.reject(new Error("offline")) : read.promise; },
    setWorkspaceRoot(path) { roots.push(path); return write.promise; },
  };
  input.value = "";
  app.bindKnowledgeStore();
  await Promise.resolve();
  assert.equal(retry.hidden, false);
  assert.equal(save.disabled, true);
  assert.match(note.textContent, /retry/);
  retry.dispatch("click");
  input.value = "/new";
  input.dispatch("input");
  assert.equal(save.disabled, true);
  read.resolve({ root: "/old", store: "/old/store", because: "Ready" });
  await read.promise;
  assert.equal(retry.hidden, true);
  assert.equal(input.value, "/new");
  assert.equal(save.disabled, false);
  form.dispatch("submit");
  form.dispatch("submit");
  assert.deepEqual(roots, ["/new"]);
  input.value = "/next";
  input.dispatch("input");
  write.resolve({ root: "/new", store: "/new/store", because: "Saved" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(input.value, "/next");
  assert.equal(save.disabled, false);
  assert.match(note.textContent, /new\/store/);
});
