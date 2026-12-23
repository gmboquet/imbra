import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();
const { WorkbenchApp } = await import("../dist/src/app.js");

/*
 * `/goal` is a change to the workspace, not a question.
 *
 * Sending it as a message would spend a model on a string operation and put "remember this" in the
 * transcript as though somebody had asked it — and the goal would reach no run, which is the state
 * this replaces.
 */
function appWith(goal = null) {
  const app = Object.create(WorkbenchApp.prototype);
  const sent = [], said = [];
  Object.assign(app, {
    connected: true,
    state: {
      session: { authority: { writable_scopes: ["workspace:test"] }, extensions: goal === null ? {} : { "imbra.app:goal": { text: goal } } },
      program: { revision: 3 },
    },
    gateway: {
      submitCommand: async (command) => { sent.push(command); return { state: "accepted", command_id: command.command_id }; },
      getWorkbench: async () => app.state,
    },
    announce(text) { said.push(text); },
    render() {},
  });
  return { app, sent, said };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a goal typed in the composer is sent to the daemon, not asked of a model", async () => {
  const { app, sent, said } = appWith();
  assert.equal(app.handleChatCommand("/goal map the Penobscot channel"), true, "the line never becomes a message");
  await settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].command_type, "goal.set");
  assert.equal(sent[0].payload.text, "map the Penobscot channel");
  assert.match(said.at(-1), /map the Penobscot channel/);
});

test("clearing says so, and asking shows what is held", async () => {
  const clearing = appWith("map the Penobscot channel");
  assert.equal(clearing.app.handleChatCommand("/goal clear"), true);
  await settle();
  assert.equal(clearing.sent[0]?.command_type, "goal.clear");

  const showing = appWith("map the Penobscot channel");
  assert.equal(showing.app.handleChatCommand("/goal"), true);
  assert.equal(showing.sent.length, 0, "showing the goal changes nothing");
  assert.match(showing.said.at(-1), /map the Penobscot channel/);

  const empty = appWith();
  empty.app.handleChatCommand("/goal");
  assert.match(empty.said.at(-1), /\/goal/, "with no goal, the reader is told how to set one");
});

test("an ordinary message is still a message", () => {
  const { app, sent } = appWith();
  assert.equal(app.handleChatCommand("/Users/example/survey.segy is missing a header"), false);
  assert.equal(app.handleChatCommand("what did the survey find?"), false);
  assert.equal(sent.length, 0);
});

test("a goal cannot be set with nowhere to send it", async () => {
  const { app, sent, said } = appWith();
  app.connected = false;
  app.handleChatCommand("/goal map it");
  await settle();
  assert.equal(sent.length, 0);
  assert.match(said.at(-1), /Connect to a workspace/);
});
