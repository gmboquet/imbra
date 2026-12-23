import assert from "node:assert/strict";
import test from "node:test";
import { WorkbenchApp } from "../dist/src/app.js";
import { installFakeDOM } from "./dom-fixture.mjs";

/*
 * A picture asked for in a conversation, from the daemon's events to the transcript.
 *
 * The events are the ones the daemon wrote when `@DRAW.2-small-4B` was addressed on the machine this
 * was built on, with the payloads as they were. What is under test is the whole path a person sees:
 * the progress line while it draws, the reply carrying the picture rather than naming it, and the
 * picture's reference kept in the archive so the conversation still shows it after a reload.
 */

const PICTURE = "273d36fea95597ed3783504c5564f982d7a2b4aa5f6c276a43b7fef54f85990d";
const LABEL = "a-watercolour-of-a-fault-scarp-in-a-desert-at.png";

const event = (sequence, type, payload = {}, artifacts = []) => ({
  schema_version: "1.0.0", event_id: `e${sequence}`, stream_id: "daemon", sequence,
  event_type: type, subject_id: "run-picture", subject_revision: sequence,
  occurred_at: `2026-09-13T08:36:${String(sequence).padStart(2, "0")}Z`,
  causation_id: "command-picture", correlation_id: null, payload, artifacts, extensions: {},
});

const events = () => [
  event(1, "problem.submitted", { problem_id: "problem-picture", objective: "A watercolour of a fault scarp in a desert at dawn", persona: null }),
  event(2, "model_selected", { provider: "local", model: "DRAW.2-small-4B", because: "you asked for it by name, and it makes pictures on this machine" }),
  event(3, "image.progress", { summary: "Drawing with DRAW.2-small-4B: 1024 × 1024, 4 steps, seed 404253183." }),
  event(4, "assistant.completed", {
    text: "Made on this machine by DRAW.2-small-4B in 14.7 s: 1024 × 1024, 4 steps, guidance 1, seed 404253183.",
    artifact_labels: { [PICTURE]: LABEL },
  }, [{
    artifact_id: PICTURE, schema_id: "mixle-agent://image/generated/1", schema_version: "1.0.0",
    content_sha256: PICTURE, media_type: "image/png", revision: 1, size_bytes: 1666666,
  }]),
  event(5, "run.finished", { terminal: "done", status: "satisfied" }),
];

const collect = (node, predicate, found = []) => {
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) collect(child, predicate, found);
  return found;
};
const textOf = node => String(node.textContent ?? "") + (node.children ?? []).map(textOf).join(" ");

function appFixture() {
  const { FakeElement } = installFakeDOM();
  globalThis.window = { localStorage: globalThis.localStorage };
  const root = new FakeElement("main"), stream = new FakeElement("div"), heading = new FakeElement("h2");
  stream.id = "messenger-stream";
  root.append(stream, heading);
  const lookup = root.querySelector.bind(root);
  root.querySelector = selector => selector === ".messenger-header h2" ? heading : lookup(selector);
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    root,
    stored: { conversations: [{ id: "c", commandIds: ["command-picture"], title: "c", participants: [], projectIds: [], updatedAt: "2026-09-13T08:36:00Z", unread: 0, waiting: 0 }], projects: [] },
    archive: {}, activeConversation: "c", live: new Map(), pending: null, experienceMode: "simple",
    state: { event_page: { events: events() }, approvals: [], session: { extensions: {}, authority: { writable_scopes: [] } },
      problem: { problem_id: "problem-picture", objective: "A watercolour", budget: {}, acceptance: {} },
      execution: { run_id: "run-picture", status: "done" }, program: { revision: 1 } },
    parameters: { costLimit: 0 }, sending: false, announcements: [],
    gateway: { workspace: "http://127.0.0.1:8732", artifactUrl: id => `http://127.0.0.1:8732/v1/artifacts/${id}` },
    roster: () => [], delegationDepth: () => null, renderPlanPosts() {}, renderConversations() {}, busy() {},
    announce(text) { this.announcements.push(text); },
  });
  return { app, stream };
}

test("a picture comes back into the conversation as a picture, after a line saying what is being drawn", async () => {
  const oldFetch = globalThis.fetch, oldReader = globalThis.FileReader;
  const fetched = [];
  globalThis.fetch = async url => { fetched.push(String(url)); return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/png" } }); };
  globalThis.FileReader = class { readAsDataURL() { this.result = "data:image/png;base64,AQID"; queueMicrotask(() => this.onload()); } };
  try {
    const { app, stream } = appFixture();
    app.renderMessenger();
    const shown = textOf(stream);
    assert.match(shown, /A watercolour of a fault scarp in a desert at dawn/);
    assert.match(shown, /Using DRAW\.2-small-4B — you asked for it by name, and it makes pictures on this machine\./);
    assert.match(shown, /Drawing with DRAW\.2-small-4B: 1024 × 1024, 4 steps, seed 404253183\./);
    assert.match(shown, /Made on this machine by DRAW\.2-small-4B in 14\.7 s/);

    const pictures = collect(stream, n => n.tagName === "img");
    assert.equal(pictures.length, 1, "the reply shows the picture once");
    assert.equal(pictures[0].alt, LABEL, "named by what it shows rather than by its hash");
    for (let i = 0; i < 30 && !pictures[0].src; i++) await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(fetched, [`http://127.0.0.1:8732/v1/artifacts/${PICTURE}`]);

    // Kept with the conversation, so the picture is still in it after the event window has moved on.
    const reply = app.archive.c.find(post => post.artifacts?.length);
    assert.deepEqual(reply.artifacts, [{ id: PICTURE, mediaType: "image/png", label: LABEL }]);
  } finally {
    globalThis.fetch = oldFetch;
    globalThis.FileReader = oldReader;
  }
});

test("the roster the daemon publishes reaches the models tab, and its ready picture models reach @", () => {
  installFakeDOM();
  const shown = { roster: null, inventory: null };
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    addressable: [],
    state: { session: { extensions: {
      "imbra.app:local_models": [{ name: "base3.8:27b-mlx", size_bytes: 18_200_000_000, capabilities: ["tools"], can_answer: true }],
      "imbra.app:model_roster": {
        says: "8 of 8 roles filled.", path: "/models/roster.json", because: "Read from /models/roster.json.",
        entries: [
          { role: "image_generation", model: "DRAW.2-small-4B", served_by: "mlx", available: true, python: "/envs/images/bin/python", because: "Weights present." },
          { role: "image_generation", model: "Base-Image-2512", served_by: "mlx", available: false, because: "A shard is not there." },
        ],
      },
    } } },
    roster: () => [],
    workspaceHubs: { setRoster(roster) { shown.roster = roster; }, setInventory(candidates) { shown.inventory = candidates; } },
  });
  app.refreshAddressable();
  assert.deepEqual(shown.roster.roles.map(r => [r.role, r.model, r.availability]), [
    ["image_generation", "DRAW.2-small-4B", "filled"], ["image_generation", "Base-Image-2512", "empty"],
  ]);
  const offered = app.addressable.filter(c => c.detail === "makes a picture on this machine").map(c => c.id);
  assert.deepEqual(offered, ["DRAW.2-small-4B"], "the ready picture model is offered and the broken one is not");
  assert.ok(shown.inventory.some(c => c.id === "DRAW.2-small-4B"), "and the models tab lists it with the others");
});


test("an image generated by a chat tool remains inline beside the final text and survives archive replay", () => {
  const { app, stream } = appFixture();
  const rows = events();
  rows[3] = { ...rows[3], event_type: "image.generated", payload: { ...rows[3].payload, prompt: "A revised scene", model: "DRAW.2-small-4B", review_status: "unreviewed" } };
  rows.splice(4, 0, event(6, "assistant.completed", { text: "Here is the revised picture." }));
  app.state.event_page.events = rows;
  app.renderMessenger();
  assert.equal(collect(stream, n => n.tagName === "img").length, 1);
  assert.match(textOf(stream), /Here is the revised picture/);
  assert.ok(app.archive.c.some(p => p.eventType === "image.generated" && p.artifacts?.[0].id === PICTURE));
  app.state.event_page.events = []; app.renderMessenger();
  assert.equal(collect(stream, n => n.tagName === "img").length, 1);
  assert.match(textOf(stream), /Here is the revised picture/);
});
