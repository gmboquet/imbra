import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();
const { readRunTurn } = await import("../dist/src/run-turn.js");
const { showRunTurn } = await import("../dist/src/run-turn-view.js");
const { WorkbenchApp } = await import("../dist/src/app.js");
const { ClientGateway, GatewayError } = await import("../dist/src/gateway.js");

/*
 * "Open the chat" on a fact remembered from a chat opened only a chat this window had saved; every
 * other one said "The chat this came from is not saved in this window", while the daemon holds the
 * run. `GET v1/runs/{id}/turn` answers with the turn, and it is shown read-only.
 */

const every = (n) => [n, ...(n.children ?? []).flatMap(every)];
const words = (n) => every(n).map((x) => x.textContent ?? "").join(" ");
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const TURN = {
  run_id: "run-00000000-0000-4000-8000-000000000007",
  objective: "Is the sample grid reader ready to integrate?",
  reply: "Not yet: the sample grid reader requires **revision** before integration.",
  at: "2026-01-01T14:02:00Z",
  model: "chat-k2.6",
};

test("a turn is read under the names the route may use, and refused when it holds nothing", () => {
  assert.deepEqual(readRunTurn(TURN, "run-x"), {
    runId: TURN.run_id, objective: TURN.objective, reply: TURN.reply, at: TURN.at, model: TURN.model,
  });
  assert.deepEqual(readRunTurn({ turn: { question: "Why?", reply_text: "Because.", finished_at: "2026-01-01", model_id: "m" } }, "run-y"), {
    runId: "run-y", objective: "Why?", reply: "Because.", at: "2026-01-01", model: "m",
  });
  assert.throws(() => readRunTurn({ run_id: "run-z" }, "run-z"), /did not return the chat's turn/);
  assert.throws(() => readRunTurn(null, "run-z"), /did not return the chat's turn/);
  // As the daemon writes it (`turnFrom`): the time it was asked is `asked_at`, which was not read.
  assert.equal(readRunTurn({ run_id: "run-d", objective: "Why?", asked_at: "2026-09-29T08:00:00Z", replied_at: "2026-09-29T08:02:00Z" }, "run-d").at,
    "2026-09-29T08:00:00Z");
});

test("a stopped historical turn keeps the saved words under partial work", () => {
  const turn = readRunTurn({ ...TURN, outcome: "aborted", reply: "I'll inspect the image." }, TURN.run_id);
  assert.equal(turn.outcome, "aborted");
  const panel = showRunTurn(new FakeElement("main"), turn);
  assert.match(words(panel), /Partial work/);
  assert.match(words(panel), /I'll inspect the image/);
  assert.doesNotMatch(words(panel), /Answered/);
});

test("the turn is shown read-only: what was asked, what was answered, by whom, and that it cannot go on", () => {
  const root = new FakeElement("main");
  const panel = showRunTurn(root, readRunTurn(TURN, TURN.run_id));
  assert.equal(panel.getAttribute("role"), "dialog");
  const said = words(panel);
  assert.match(said, /Chat 00000000/);
  assert.match(said, /Read-only\. This chat is not saved in this window/);
  assert.match(said, /Asked Is the sample grid reader ready to integrate\?/);
  assert.match(said, /by chat-k2\.6/);
  // The reply as the chat draws a model's prose: emphasis as an element, never as markup.
  assert.ok(every(panel).some((n) => n.tagName === "strong" && n.textContent === "revision"));
  assert.equal(globalThis.document.activeElement?.className, "info-card-close");

  // A second replaces the first rather than stacking, and closing hides it.
  showRunTurn(root, readRunTurn({ ...TURN, objective: "Something else?" }, TURN.run_id));
  assert.equal(every(root).filter((n) => n.className === "run-turn").length, 1);
  assert.match(words(root), /Something else\?/);
  every(panel).find((n) => n.className === "info-card-close").dispatch("click");
  assert.equal(panel.hidden, true);
});

function app(gateway) {
  const said = [];
  const opened = [];
  const it = Object.create(WorkbenchApp.prototype);
  Object.assign(it, {
    root: new FakeElement("main"), gateway, stored: { conversations: [{ id: "c1", problemIds: ["run-saved"] }] },
    announce: (line, alert) => said.push({ line, alert }),
    openConversation: (id) => opened.push(id), showView: (view) => opened.push(view),
  });
  return { it, said, opened };
}

test("Open the chat opens a saved chat, and otherwise the daemon's turn", async () => {
  const asked = [];
  const gateway = Object.create(ClientGateway.prototype);
  gateway.runTurn = async (runId) => { asked.push(runId); return readRunTurn(TURN, runId); };
  const { it, opened } = app(gateway);
  assert.equal(it.openRun("run-saved"), true);
  assert.deepEqual(opened, ["c1", "messenger"]);
  assert.equal(it.openRun(TURN.run_id), true);
  await settle();
  assert.deepEqual(asked, [TURN.run_id]);
  assert.match(words(it.root), /Is the sample grid reader ready to integrate\?/);
});

test("where the turn cannot be had, it is said as a missing chat always was", async () => {
  const gateway = Object.create(ClientGateway.prototype);
  gateway.runTurn = async () => { throw new GatewayError("no route for GET /v1/runs/run-q/turn", { status: 404, code: "not_found" }); };
  const { it, said } = app(gateway);
  assert.equal(it.openRun("run-q"), true);
  await settle();
  assert.deepEqual(said, [{ line: "The chat this came from is not saved in this window.", alert: true }]);
  assert.equal(every(it.root).filter((n) => n.className === "run-turn").length, 0);

  // A gateway with no such route at all answers false at once, and the caller says the same.
  const { it: bare } = app(Object.create(ClientGateway.prototype));
  assert.equal(bare.openRun("run-q"), false);
});
