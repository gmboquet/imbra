import assert from "node:assert/strict";
import test from "node:test";

import { WorkbenchApp } from "../dist/src/app.js";
import { installFakeDOM } from "./dom-fixture.mjs";
import { installExecutionFixture } from "./execution-fixture.mjs";

/*
 * The model and approval lists under the composer.
 *
 * Found by using it: the lists sat in the composer's flow, so opening one grew the box upward and moved
 * the button that opened it 220px up, with "chat-k2.6" landing where the button had been. A second click
 * on the same spot switched the chat's model. They float above the composer now, lined up with their
 * button, and close on Escape or a click anywhere else.
 */

const box = (left, width) => () => ({ left, top: 0, width, height: 30, right: left + width, bottom: 30 });

function composer() {
  installFakeDOM();
  const heard = { click: [], keydown: [] };
  document.addEventListener = (type, handler) => heard[type]?.push(handler);
  const root = document.createElement("main");
  const form = document.createElement("form");
  form.id = "messenger-composer";
  form.clientLeft = 1;
  form.getBoundingClientRect = box(100, 800);
  const input = document.createElement("textarea");
  input.id = "messenger-input";
  const pick = document.createElement("button");
  pick.id = "route-pick";
  pick.getBoundingClientRect = box(360, 120);
  const approval = document.createElement("button");
  approval.id = "approval-pick";
  approval.getBoundingClientRect = box(490, 120);
  const routes = document.createElement("ul");
  routes.id = "route-options";
  routes.hidden = true;
  routes.getBoundingClientRect = box(0, 300);
  const approvals = document.createElement("ul");
  approvals.id = "approval-options";
  approvals.hidden = true;
  approvals.getBoundingClientRect = box(0, 300);
  form.append(input, pick, approval, routes, approvals);
  root.append(form);
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    root, chosenModel: "cheap", activeConversation: null, approvalMode: "manual", stored: { conversations: [] }, unsavedPolicy: {},
    state: { session: { extensions: {} } }, questionExecutionProfile: "host",
    routeCandidates: () => [
      { name: "cheap", where: "chosen-for-you", capabilities: [] },
      { name: "fast", where: "chosen-for-you", capabilities: [] },
      { name: "chat-k2.6", where: "remote", capabilities: [], canAnswer: true, detail: "Configured provider. Not verified by this directory." },
    ],
    announce() {}, showRoute() {}, showApprovalMode() {},
  });
  installExecutionFixture(app);
  app.bindRoutePicker();
  app.bindApprovalPicker();
  const fire = (type, event) => { for (const handler of heard[type]) handler({ preventDefault() {}, ...event }); };
  return { app, pick, approval, routes, approvals, fire };
}

test("the model list opens lined up with its button, naming the modes as the button does", () => {
  const { pick, routes } = composer();
  pick.dispatch("click");
  assert.equal(routes.hidden, false);
  assert.equal(pick.getAttribute("aria-expanded"), "true");
  // The button's left edge, measured inside the composer's border.
  assert.equal(routes.style.left, "259px");
  const names = routes.querySelectorAll(".route-option-name").map((name) => name.textContent);
  assert.deepEqual(names, ["Auto · lowest cost", "Auto · fastest", "chat-k2.6"]);
  assert.equal(routes.querySelectorAll(".route-option").find((option) => option.focused)?.dataset.model, "cheap",
    "the current choice takes focus");
  assert.doesNotMatch(routes.querySelectorAll(".muted").map((aside) => aside.textContent).join(" "), /\.,/);
});

test("a list that would run past the composer's right edge is pulled back inside it", () => {
  const { approval, approvals } = composer();
  approval.getBoundingClientRect = box(760, 120);
  approval.dispatch("click");
  assert.equal(approvals.style.left, "498px", "798px of room less the list's 300px");
});

test("Escape anywhere closes an open list and gives focus back to its button", () => {
  const { pick, routes, fire } = composer();
  pick.dispatch("click");
  fire("keydown", { key: "Escape" });
  assert.equal(routes.hidden, true);
  assert.equal(pick.getAttribute("aria-expanded"), "false");
  assert.equal(pick.focused, true);
});

test("a click outside closes the list, and pressing its button again closes it too", () => {
  const { pick, approval, routes, approvals, fire } = composer();
  pick.dispatch("click");
  fire("click", { target: { closest: () => null } });
  assert.equal(routes.hidden, true, "a click elsewhere closes it");
  approval.dispatch("click");
  assert.equal(approvals.hidden, false);
  approval.dispatch("click");
  assert.equal(approvals.hidden, true, "the button that opened it closes it");
  fire("keydown", { key: "Escape" });
  assert.equal(approval.focused, false, "Escape does nothing to a list that is already closed");
});

test("before a conversation has a run, each approval mode still says what it does", () => {
  const { approval, approvals } = composer();
  approval.dispatch("click");
  const said = (mode) => approvals.children.find((row) => row.dataset?.mode === mode)?.children[1]?.textContent ?? "";
  assert.match(said("auto"), /Asks once per run about writing files/);
  assert.match(said("manual"), /[Aa]sks.*each|[Aa]sk.*before/);
  assert.deepEqual(approvals.children.filter(row => row.dataset?.mode).map(row => row.dataset.mode), ["manual", "auto"]);
  assert.notEqual(said("manual"), said("auto"), "the two supported modes can be told apart");
});

test("sandbox approval selection announces the same policy as the menu and tooltip", () => {
  const { app, approval, approvals } = composer();
  app.questionExecutionProfile = "native";
  delete app.showApprovalMode;
  const announcements = [];
  app.announce = text => announcements.push(text);
  for (const mode of ["auto", "manual"]) {
    approval.dispatch("click");
    const row = approvals.children.find(r => r.dataset?.mode === mode);
    const description = row.children[1].textContent;
    approvals.dispatch("click", { target: { closest: () => row } });
    assert.equal(app.unsavedPolicy.approvalMode, mode);
    assert.equal(approval.title, description);
    assert.ok(announcements.at(-1).endsWith(description));
    assert.doesNotMatch(announcements.at(-1), /Asks once|stops asking|Never asks/);
    assert.match(description, mode === "auto" ? /automatically/ : /Ask before code runs/);
  }
});

test("computer access keeps its distinct approval announcement", () => {
  const { app, approval, approvals } = composer();
  let announcement = "";
  app.announce = text => { announcement = text; };
  approval.dispatch("click");
  const row = approvals.children.find(r => r.dataset?.mode === "auto");
  approvals.dispatch("click", { target: { closest: () => row } });
  assert.match(announcement, /Asks once per run about writing files/);
  assert.match(announcement, /outside the workspace still asks/);
  assert.doesNotMatch(announcement, /Approve code and file work inside the selected environment automatically/);
});

test("the approval picker lets an explicit new-chat choice follow the default again", () => {
  const { app, approval, approvals } = composer();
  app.unsavedPolicy = { approvalMode: "auto", model: "local-only" };
  app.approvalMode = "auto";
  approval.dispatch("click");
  const inherit = approvals.children.find(r => r.dataset?.mode === "default");
  assert.ok(inherit);
  approvals.dispatch("click", { target: { closest: () => inherit } });
  assert.equal(app.approvalMode, "manual");
  assert.deepEqual(app.unsavedPolicy, { model: "local-only" });
});

test("an approval menu opened in a different chat cannot apply its selection", () => {
  const { app, approval, approvals } = composer();
  approval.dispatch("click");
  const row = approvals.children.find(r => r.dataset?.mode === "auto");
  app.activeConversation = "second";
  app.stored.conversations.push({ id: "second" });
  approvals.dispatch("click", { target: { closest: () => row } });
  assert.equal(app.approvalMode, "manual");
  assert.equal(app.stored.conversations[0].approvalMode, undefined);
});
