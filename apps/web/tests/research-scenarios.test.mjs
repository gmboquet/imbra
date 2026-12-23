import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

/*
 * Synthetic gateway cases cover composer routing, activity, transcript and
 * research views. Each case supplies a command, an ordered event stream and
 * the final workbench. Run node tools/research-scenarios.mjs to rebuild them.
 */

const { FakeElement } = installFakeDOM();
globalThis.window = { localStorage: globalThis.localStorage, addEventListener() {}, removeEventListener() {} };
const { WorkbenchApp } = await import("../dist/src/app.js");
const { GatewayError } = await import("../dist/src/gateway.js");
const { DEFAULT_PARAMETERS, parseRequest } = await import("../dist/src/request-parameters.js");
const { activityFrom } = await import("../dist/src/activity.js");
const { toolCalls } = await import("../dist/src/tool-call.js");
const { researchRunFromCalls } = await import("../dist/src/research-run.js");
const { journeyFacts, runShape } = await import("../dist/src/research-journey-model.js");
const { mountResearchJourney } = await import("../dist/src/research-journey.js");
const { runReply } = await import("../dist/src/run-reply.js");
const { SelectionBus } = await import("../dist/src/selection.js");

const folder = new URL("./fixtures/research-scenarios/", import.meta.url);
const recordings = readdirSync(folder).filter((name) => name.endsWith(".json")).sort()
  .map((name) => JSON.parse(readFileSync(new URL(name, folder), "utf8")));

const words = (node) => [node.textContent ?? "", ...(node.children ?? []).map(words)].join(" ").replace(/\s+/g, " ").trim();
const settle = () => new Promise((resolve) => setImmediate(resolve));

// A synthetic model entry allows the composer to route an image request by name.
const ROSTER = {
  entries: [{ role: "image_generation", model: "synthetic-plotter", served_by: "mlx",
    path: "synthetic/plotter", revision: "1", why: null, python: "/synthetic/bin/python",
    available: true, because: "Synthetic picture model." }],
  says: "", path: null, because: null,
};

test("every research scenario uses synthetic inputs and a consistent run ID", () => {
  assert.equal(recordings.length, 18);
  for (const recording of recordings) {
    assert.match(recording.describes, /^Synthetic /);
    const calls = new Set();
    for (const event of recording.events) {
      assert.equal(event.subject_id, recording.workbench.execution.run_id);
      if (event.event_type === "tool_call") {
        assert.match(event.payload.input.path, /^synthetic\//);
        calls.add(event.payload.id);
      }
      if (event.event_type === "tool_result") {
        assert.ok(calls.delete(event.payload.id), "tool result without a matching call");
        assert.match(event.payload.output, /synthetic/i);
      }
    }
    assert.equal(calls.size, 0, "tool call without a result");
  }
});

/** The calls as the daemon published them, paired by id: what every view below must agree with. */
function publishedCalls(recording) {
  const results = new Map(recording.events.filter((e) => e.event_type === "tool_result").map((e) => [e.payload.id, e.payload]));
  return recording.events.filter((e) => e.event_type === "tool_call")
    .map((e) => ({ tool: e.payload.name, ok: results.get(e.payload.id)?.isError !== true }));
}

function mounted(recording, events = []) {
  localStorage.clear();
  const root = new FakeElement("main"), stream = new FakeElement("div"), heading = new FakeElement("h2");
  stream.id = "messenger-stream";
  const form = new FakeElement("form"), input = new FakeElement("textarea"), hint = new FakeElement("p"), send = new FakeElement("button");
  form.id = "messenger-composer"; input.id = "messenger-input"; hint.id = "messenger-hint";
  form.append(input, hint, send);
  root.append(stream, heading, form);
  const lookup = root.querySelector.bind(root);
  root.querySelector = (selector) =>
    selector === ".messenger-header h2" ? heading : selector === "#messenger-composer button[type=submit]" ? send : lookup(selector);

  const state = structuredClone(recording.workbench);
  state.event_page = { ...state.event_page, events };
  state.session.extensions = { ...state.session.extensions, "imbra.app:model_roster": ROSTER, "imbra.app:local_models": [] };
  const submitted = recording.events.find((e) => e.event_type === "problem.submitted");
  const conversation = { id: recording.scenario, commandIds: submitted ? [submitted.causation_id] : [], title: recording.scenario,
    participants: [], projectIds: [], updatedAt: "2026-01-01T00:00:00Z", unread: 0, waiting: 0 };
  const sent = [];
  const gateway = {
    workspace: "http://scenario.invalid", artifactUrl: (id) => id, getWorkbench: async () => state,
    async submitProblem(command) {
      sent.push(command);
      const refused = recording.outcome.refused;
      if (refused) throw new GatewayError(refused.message, { status: refused.status, code: refused.code });
      return { command_id: command.command_id, state: "accepted", idempotency_key: command.idempotency_key };
    },
  };
  const app = new WorkbenchApp(root, gateway);
  Object.assign(app, {
    state, stored: { conversations: [conversation], projects: [] }, archive: {}, activeConversation: recording.scenario,
    // Full detail includes the routing explanation asserted in the transcript replay.
    experienceMode: "simple", chatDetail: "full", announcements: [], connected: true,
    attachments: [], conversationFilter: {}, addressable: [],
    parameters: { ...DEFAULT_PARAMETERS, ...(recording.client?.parameters ?? {}) },
    chosenModel: recording.client?.chosen ?? null,
    roster: () => [], delegationDepth: () => null, renderPlanPosts() {}, renderConversations() {}, busy() {},
    handlePlanLine: () => false, renderAttachments() {},
    // The recording supplies the completed workbench. No live polling or reconnect is needed.
    refresh: async () => {}, awaitAnswer: async () => {},
    announce(text) { this.announcements.push(text); },
  });
  return { app, stream, input, form, sent };
}

for (const recording of recordings) {
  const id = recording.scenario;
  const submitted = recording.events.find((e) => e.event_type === "problem.submitted");

  if (recording.client) {
    test(`${id}: the composer builds the expected command`, async () => {
      const { app, input, form, sent } = mounted(recording);
      app.refreshAddressable();
      app.bindComposer();
      input.value = recording.client.message;
      form.dispatch("submit");
      await settle();
      assert.equal(sent.length, 1, `nothing was sent: ${app.announcements.join(" | ")}`);
      assert.equal(sent[0].command_type, recording.command.command_type);
      assert.deepEqual(sent[0].payload, recording.command.payload, "unexpected command payload");
      if (recording.outcome.refused) {
        assert.ok(app.announcements.some((text) => text.includes(recording.outcome.refused.message)),
          `the refusal did not reach the person: ${app.announcements.join(" | ")}`);
        assert.equal(input.value, recording.client.message, "a refused message was not given back");
      }
    });
  } else {
    test(`${id}: no message in this client sends it`, async () => {
      // The daemon refuses this command from any caller; this client must not be able to produce it.
      const { app, input, form, sent } = mounted({ ...recording, client: { message: "" } });
      app.refreshAddressable();
      app.bindComposer();
      input.value = `@${recording.command.payload.route} ${recording.command.payload.objective}`;
      form.dispatch("submit");
      await settle();
      assert.deepEqual(sent, [], "an unknown routing mode was sent");
      assert.ok(app.announcements.some((text) => /not available/.test(text)), app.announcements.join(" | "));
    });
  }

  if (!submitted) continue;

  test(`${id}: the transcript says what happened`, () => {
    const { app, stream } = mounted(recording, recording.events);
    app.renderMessenger();
    const shown = words(stream);
    assert.ok(shown.includes(recording.command.payload.objective), "the question is not shown");
    const completed = recording.events.filter((e) => e.event_type === "assistant.completed");
    const said = completed.length ? completed.map((e) => e.payload.text) : recording.events.filter((e) => e.event_type === "assistant_text").map((e) => e.payload.text);
    for (const text of said) assert.ok(shown.includes(text), `the reply is not shown: ${text}`);
    for (const event of recording.events) {
      // The model and the daemon's reason for it, in whatever sentence carries them.
      if (event.event_type === "model_selected") {
        assert.ok(shown.includes(`${event.payload.model} — ${event.payload.because}`), `who answered and why is not said: ${event.payload.model} — ${event.payload.because}`);
      }
      if (event.event_type === "routing.declined") assert.ok(shown.includes(event.payload.because), "why the routing mode was declined is not said");
    }
    const finished = recording.events.findLast((e) => e.event_type === "run.finished");
    if (finished && finished.payload.terminal !== "done" && finished.payload.message) {
      assert.ok(shown.includes(finished.payload.message), `why the run ended is not said: ${finished.payload.message}`);
    }
  });

  test(`${id}: Activity lists each call and whether it failed`, () => {
    const rows = activityFrom(recording.events.filter((e) => e.subject_id === submitted.subject_id)
      .map((e) => ({ eventType: e.event_type, payload: e.payload ?? {}, occurredAt: e.occurred_at })));
    assert.deepEqual(rows.map((row) => [row.tool, row.outcome]), publishedCalls(recording).map((call) => [call.tool, call.ok ? "ok" : "failed"]));
  });

  test(`${id}: the research view shows what the run was`, () => {
    const runID = submitted.subject_id;
    const run = researchRunFromCalls(toolCalls(recording.events, runID), runID);
    const reply = runReply(recording.events, runID, (artifact) => `/artifacts/${artifact}`);
    const root = document.createElement("div");
    const view = mountResearchJourney(root, { run, problem: recording.workbench.problem, bus: new SelectionBus(), panels: [], sharedParams: {}, reply });
    try {
      if (publishedCalls(recording).length) {
        assert.equal(runShape(run, reply), "research");
        assert.ok(root.querySelector('[data-stage="analysis"]'), "the calls are not offered");
        // A run with calls opens on its calls; the reply is on Overview.
        root.querySelector('[data-stage="overview"]').dispatch("click");
      }
      const shown = words(root);
      if (!publishedCalls(recording).length) {
        // A reply retains workspace navigation, without inventing evidence stages or verdicts.
        assert.equal(runShape(run, reply), "reply");
        assert.notEqual(root.querySelector(".rw-toolbar").hidden, true);
        assert.deepEqual(root.querySelectorAll("[data-stage]").map(node => node.dataset.stage), ["overview"]);
        assert.equal(root.classList.contains("rw-context-open"), false);
        assert.doesNotMatch(shown, /NOT SET|No verifier verdict|Result and evidence|No plan published/);
      }
      if (reply?.text) assert.ok(shown.includes(reply.text.slice(0, 40)), `the reply is not shown: ${reply.text.slice(0, 40)}`);
      if (reply?.ended) assert.ok(shown.includes(reply.ended), `why the run ended is not shown: ${reply.ended}`);
      if (reply?.picture) assert.ok(root.querySelector(".artifact-picture"), "the picture is not shown");
      const selected = recording.events.find((e) => e.event_type === "model_selected");
      if (selected) assert.ok(shown.includes(`${selected.payload.model} — ${selected.payload.because}`), "who answered is not said");
    } finally {
      view.destroy();
    }
  });

  test(`${id}: the research workbench receives the same calls`, () => {
    const published = publishedCalls(recording);
    // Scoped to the run, as the app scopes it: the page it reads holds other runs' events too.
    const calls = toolCalls(recording.events, submitted.subject_id);
    assert.deepEqual(calls.map((call) => [call.tool, call.ok]), published.map((call) => [call.tool, call.ok]),
      "the workbench and the daemon disagree about which calls ran");
    const run = researchRunFromCalls(calls, submitted.subject_id);
    const facts = journeyFacts(run);
    assert.equal(facts.calls, published.length);
    assert.equal(facts.failed, published.filter((call) => !call.ok).length);
    if (published.length) assert.equal(run.absences.chain, undefined, `the chain says: ${run.absences.chain}`);
    for (const call of calls) {
      // What the daemon did not state stays unstated, rather than being made up from event timestamps.
      assert.equal(call.durationSeconds, null);
      assert.equal(call.modality, null);
    }
  });
}

test("the time limit the daemon tells a person to type is one this composer reads", () => {
  const stopped = recordings.flatMap((r) => r.events).filter((e) => e.event_type === "run.finished" && e.payload.terminal === "budget_exhausted");
  assert.ok(stopped.length > 0, "no recording ends on its time limit");
  for (const event of stopped) {
    const phrase = /as in "([^"]+)"/.exec(event.payload.message)?.[1];
    assert.ok(phrase, `the stop names no phrase: ${event.payload.message}`);
    const { parameters } = parseRequest(phrase, DEFAULT_PARAMETERS);
    assert.notEqual(parameters.wallSeconds, DEFAULT_PARAMETERS.wallSeconds, `"${phrase}" is not read as a time limit`);
  }
});

test("a stopped run is described in words, not by the runtime's terminal code", () => {
  const recording = recordings.find((r) => r.scenario === "time-limit-stops-run");
  const { app, stream } = mounted(recording, recording.events);
  app.renderMessenger();
  assert.doesNotMatch(words(stream), /budget_exhausted/);
});
