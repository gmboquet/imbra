import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";
import { mountConnections } from "../dist/src/connections-view.js";

// The model editor opens beside the button that was pressed -- the directory's heading, or the row being
// managed -- rather than in the connection section a screen further down.
const now = "2026-09-27T00:00:00Z";
const protocols = [{ protocol: "openai", category: "model", label: "Chat Completions compatible", operations: ["test", "list"], credential_fields: ["api_key"], option_fields: [] }];
const saved = { connection_id: "model-a", revision: 3, label: "Model A", category: "model", protocol: "openai", endpoint: "http://127.0.0.1:8955/v1", local: true, enabled: true, allow_insecure_http: false,
  auth_type: "none", model: "m", capabilities: { input_modalities: ["text"], output_modalities: ["text"], tools: false, embeddings: false, context_window: null }, options: {},
  created_at: now, updated_at: now, origin: "managed", read_only: false, credential_status: "not_required", credential_fields: [], last_check: null };
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const button = (root, label) => { const found = root.querySelectorAll("button").find(item => item.textContent === label); assert.ok(found, `missing button: ${label}`); return found; };

async function setup() {
  installFakeDOM();
  const root = document.createElement("div");
  const section = document.createElement("section"); section.id = "connection-model"; root.append(section);
  const slot = document.createElement("div"); root.append(slot);
  const handle = mountConnections(root, { list: async () => ({ schema_version: "1.0.0", connections: [saved], protocols }), save: async () => saved, remove: async () => {},
    operate: async () => { throw new Error("not configured"); }, useModel() {}, changed() {}, navigate() {} });
  await settle();
  return { root, section, slot, handle };
}

test("a new model's form opens where the directory asked, and closes from there", async () => {
  const { section, slot, handle } = await setup();
  handle.editModel({}, slot);
  assert.ok(slot.querySelector(".connection-form"), "the form is in the directory's slot");
  assert.equal(section.querySelector(".connection-form"), null, "and not in the section below");
  button(slot, "Cancel").dispatch("click");
  assert.equal(slot.querySelector(".connection-form"), null);
});

test("managing a saved model opens its editor in that model's row, and a second editor replaces the first", async () => {
  const { section, slot, handle } = await setup();
  const row = document.createElement("div");
  handle.editExistingModel("model-a", 3, row);
  assert.ok(row.querySelector(".connection-form"), "the editor is in the row");
  handle.editModel({}, slot);
  assert.equal(row.querySelector(".connection-form"), null, "an unchanged editor gives way to the next one");
  assert.ok(slot.querySelector(".connection-form"));
  assert.equal(section.querySelector(".connection-form"), null);
});

test("a saved model is removed from its own editor, after the same confirmation its card asks for", async () => {
  installFakeDOM();
  const root = document.createElement("div");
  const section = document.createElement("section"); section.id = "connection-model"; root.append(section);
  const removed = [];
  let rows = [saved];
  const handle = mountConnections(root, { list: async () => ({ schema_version: "1.0.0", connections: rows, protocols }), save: async () => saved,
    remove: async (id, revision) => { removed.push([id, revision]); rows = []; }, operate: async () => { throw new Error("not configured"); }, useModel() {}, changed() {}, navigate() {} });
  await settle();
  const row = document.createElement("div");
  handle.editExistingModel("model-a", 3, row);
  button(row, "Remove").dispatch("click");
  assert.deepEqual(removed, [], "nothing is removed before it is confirmed");
  button(row.querySelector(".connection-remove-confirm"), "Cancel").dispatch("click");
  assert.ok(row.querySelector(".connection-form"), "cancelling the confirmation keeps the editor");
  assert.equal(row.querySelector(".connection-remove-confirm"), null);
  button(row, "Remove").dispatch("click");
  button(row.querySelector(".connection-remove-confirm"), "Remove connection").dispatch("click"); await settle();
  assert.deepEqual(removed, [["model-a", 3]]);
  assert.equal(row.querySelector(".connection-form"), null, "the editor closes with the connection");
});

test("Find models asks the unsaved endpoint with the key typed for it, this machine's runtime when none is typed, and choosing fills the exact name", async () => {
  installFakeDOM();
  const root = document.createElement("div");
  const section = document.createElement("section"); section.id = "connection-model"; root.append(section);
  const asked = [];
  const handle = mountConnections(root, { list: async () => ({ schema_version: "1.0.0", connections: [], protocols }), save: async () => saved, remove: async () => {},
    operate: async () => { throw new Error("not configured"); }, useModel() {}, changed() {}, navigate() {},
    probe: async (value) => { asked.push(value); return { summary: "2 models", items: [{ id: "model-one", label: "model-one" }, { id: "model-two", label: "Model Two" }], truncated: false }; } });
  await settle();
  const slot = document.createElement("div");
  handle.editModel({}, slot);
  const field = (label) => slot.querySelector(`[aria-label="${label}"]`);
  // Left as it looked, the endpoint field shows this machine's runtime, and that is what is asked.
  button(slot, "Find models").dispatch("click"); await settle();
  assert.equal(asked.length, 1);
  assert.equal(asked[0].endpoint, "http://127.0.0.1:11434/v1");
  assert.equal(field("Endpoint").value, "http://127.0.0.1:11434/v1", "the field says which endpoint was asked");
  field("Endpoint").value = "https://models.example/v1";
  field("Authentication").value = "api_key";
  field("API key").value = "typed-key";
  button(slot, "Find models").dispatch("click"); await settle();
  assert.equal(asked.length, 2);
  assert.equal(asked[1].endpoint, "https://models.example/v1");
  assert.deepEqual(asked[1].credentials, { api_key: "typed-key" });
  assert.equal("expected_revision" in asked[1], false, "an unsaved connection has no revision to send");
  const pick = slot.querySelector(".connection-model-pick");
  assert.equal(pick.hidden, false);
  pick.value = "model-two"; pick.dispatch("change");
  assert.equal(field("Serving model name").value, "model-two");
  assert.equal(field("Name").value, "model-two", "an empty name takes the model's");
});

test("the saved model connections have no Add of their own: the directory's Add is the one way to add a model", async () => {
  installFakeDOM();
  const root = document.createElement("div");
  for (const category of ["model", "knowledge"]) { const section = document.createElement("section"); section.id = `connection-${category}`; root.append(section); }
  const knowledge = { protocol: "local-knowledge", category: "knowledge", label: "Local knowledge", operations: ["test"], credential_fields: [], option_fields: ["path"] };
  const handle = mountConnections(root, { list: async () => ({ schema_version: "1.0.0", connections: [saved], protocols: [...protocols, knowledge] }), save: async () => saved, remove: async () => {},
    operate: async () => { throw new Error("not configured"); }, useModel() {}, changed() {}, navigate() {} });
  await settle();
  const models = root.querySelector("#connection-model");
  const heading = models.querySelector(".catalog-heading");
  assert.deepEqual(heading.querySelectorAll("button").map((b) => b.getAttribute("aria-label") ?? b.textContent), ["Refresh Saved model connections"], "only its refresh");
  assert.ok(models.querySelector('[data-connection-id="model-a"]'), "the saved connection is still listed there");
  assert.ok(button(root.querySelector("#connection-knowledge"), "Add knowledge store"), "other kinds keep theirs");
  // The form the directory's "A service (endpoint)" opens is this section's form, drawn where the directory asks.
  const slot = document.createElement("div"); root.append(slot);
  handle.editModel({}, slot);
  assert.ok(slot.querySelector(".connection-form"));
  button(slot, "Cancel").dispatch("click");
  assert.equal(slot.querySelector(".connection-form"), null);
});
