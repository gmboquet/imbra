import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";
import { mountConnections } from "../dist/src/connections-view.js";
import { readConnectionCatalog } from "../dist/src/connections.js";

// A tool server is added in Resources as a command, its arguments and its environment -- not an endpoint and a key.
const now = "2026-09-27T00:00:00Z";
const protocols = [
  { protocol: "openai", category: "model", label: "Chat Completions compatible", operations: ["test", "list"], credential_fields: ["api_key"], option_fields: [] },
  { protocol: "mcp-stdio", category: "tool", label: "MCP server (a command on this machine)", operations: ["test", "list"], credential_fields: ["env"], option_fields: ["args", "cwd"] },
];
const row = (overrides = {}) => ({ connection_id: "tool-a", revision: 1, label: "Files", category: "tool", protocol: "mcp-stdio", endpoint: "npx", local: true, enabled: true, allow_insecure_http: false,
  auth_type: "api_key", model: null, capabilities: null, options: { args: "-y server-files /data" }, created_at: now, updated_at: now, origin: "managed", read_only: false,
  credential_status: "configured", credential_fields: ["env"], last_check: null, ...overrides });
const byLabel = (root, label) => { const found = root.querySelector(`[aria-label="${label}"]`); assert.ok(found, `missing field: ${label}`); return found; };
const button = (root, label) => { const found = root.querySelectorAll("button").find(item => item.textContent === label || item.getAttribute?.("aria-label") === label); assert.ok(found, `missing button: ${label}`); return found; };
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const text = node => (node.textContent ?? "") + (node.children ?? []).map(text).join(" ");

async function setup(rows, save) {
  installFakeDOM();
  const root = document.createElement("div");
  for (const name of ["model", "tool"]) { const host = document.createElement("section"); host.id = `connection-${name}`; root.append(host); }
  mountConnections(root, { list: async () => ({ schema_version: "1.0.0", connections: rows, protocols }), save, remove: async () => {}, operate: async () => { throw new Error("not configured"); }, useModel() {}, changed() {}, navigate() {} });
  await settle();
  return root;
}

test("a tool server is saved as a command on this machine, with its environment as its one secret", async () => {
  let saved;
  const root = await setup([], async (id, value) => { saved = value; return row({ ...value, connection_id: id, revision: 1 }); });
  const tools = root.querySelector("#connection-tool");
  assert.match(text(tools), /every tool call asks you first/);
  button(tools, "Add tool server").dispatch("click");
  byLabel(tools, "Name").value = "Files";
  byLabel(tools, "Command").value = "npx";
  byLabel(tools, "Arguments").value = "-y server-files /data";
  byLabel(tools, "Environment (optional)").value = "API_TOKEN=abc\n";
  tools.querySelector(".connection-form").dispatch("submit"); await settle();
  assert.equal(saved.category, "tool");
  assert.equal(saved.local, true, "a program on this machine is local without an address to prove it");
  assert.equal(saved.allow_insecure_http, false);
  assert.equal(saved.auth_type, "api_key");
  assert.deepEqual(saved.credentials, { env: "API_TOKEN=abc" });
  assert.deepEqual(saved.options, { args: "-y server-files /data" });
  assert.equal(saved.model, null); assert.equal(saved.capabilities, null);
});

test("a tool server with nothing in its environment has no secrets to keep", async () => {
  let saved;
  const root = await setup([], async (id, value) => { saved = value; return row({ ...value, connection_id: id, revision: 1 }); });
  const tools = root.querySelector("#connection-tool");
  button(tools, "Add tool server").dispatch("click");
  byLabel(tools, "Name").value = "Echo"; byLabel(tools, "Command").value = "python3";
  tools.querySelector(".connection-form").dispatch("submit"); await settle();
  assert.equal(saved.auth_type, "none"); assert.equal(saved.credentials, null); assert.deepEqual(saved.options, {});
});

test("a saved environment is kept by omission, and a changed command does not inherit it", async () => {
  let saved = null;
  const root = await setup([row()], async (id, value) => { saved = value; return row({ ...value, connection_id: id, revision: 2 }); });
  const tools = root.querySelector("#connection-tool");
  assert.match(text(tools), /npx -y server-files \/data/, "the card says how the server is started");
  button(tools, "List tools");
  button(tools, "Edit").dispatch("click");
  byLabel(tools, "Name").value = "My files";
  tools.querySelector(".connection-form").dispatch("submit"); await settle();
  assert.equal(saved.auth_type, "api_key"); assert.equal("credentials" in saved, false, "kept by omission, never sent back");

  saved = null;
  button(tools, "Edit").dispatch("click");
  byLabel(tools, "Command").value = "/usr/local/bin/other-server";
  tools.querySelector(".connection-form").dispatch("submit"); await settle();
  assert.equal(saved, null);
  assert.match(text(tools), /does not inherit the saved environment/);
});

test("a kind of connection this client does not know is left out, not fatal to the rest", () => {
  const decoded = readConnectionCatalog({ schema_version: "1.0.0", protocols: [...protocols, { protocol: "future", category: "hologram", label: "Future", operations: ["test"], credential_fields: [], option_fields: [] }],
    connections: [row(), { ...row({ connection_id: "holo", category: "hologram", protocol: "future" }) }] });
  assert.deepEqual(decoded.protocols.map(p => p.protocol), ["openai", "mcp-stdio"]);
  assert.deepEqual(decoded.connections.map(c => c.connection_id), ["tool-a"]);
});

/*
 * Found on 2026-09-29: a tool server just added stood as "Not checked" until two more presses, Test
 * connection and List tools, and only those said whether the program started at all. And the same
 * server could be added twice, offering every tool to the model twice under another name.
 */
test("a tool server is checked as it is added, and says what it offers", async () => {
  installFakeDOM();
  const rows = [], asked = [];
  const root = document.createElement("div");
  for (const name of ["model", "tool"]) { const host = document.createElement("section"); host.id = `connection-${name}`; root.append(host); }
  mountConnections(root, {
    list: async () => ({ schema_version: "1.0.0", connections: rows, protocols }),
    save: async (id, value) => { const saved = row({ ...value, connection_id: id, revision: 1 }); rows.push(saved); return saved; },
    remove: async () => {},
    operate: async (id, operation, input) => {
      asked.push(operation);
      return { connection_id: id, connection_revision: input.expected_revision, operation, status: "ok",
        summary: operation === "test" ? "Started and listed 1 tool." : "This server offers 1 tool.",
        ...(operation === "list" ? { items: [{ id: "station_lookup", title: "station_lookup", text: "Look up a survey station." }] } : {}) };
    },
    useModel() {}, changed() {}, navigate() {},
  });
  await settle();
  const tools = root.querySelector("#connection-tool");
  button(tools, "Add tool server").dispatch("click");
  byLabel(tools, "Name").value = "Stations"; byLabel(tools, "Command").value = "python3"; byLabel(tools, "Arguments").value = "station_mcp.py";
  tools.querySelector(".connection-form").dispatch("submit"); await settle(); await settle();
  assert.deepEqual(asked, ["test", "list"], "started once to be checked, then asked what it offers");
  assert.match(text(tools), /This server offers 1 tool/);
});

/*
 * Found on 2026-09-30: a model added at a port nothing listened on read "Status unknown" in Models, the same
 * as one that worked, until a message sent to it failed. One on this machine is checked as it is added; a
 * remote one is not contacted unasked.
 */
test("a model's server on this machine is checked as it is added, and a remote one is not contacted", async () => {
  for (const [endpoint, expected] of [["http://127.0.0.1:9/v1", ["test"]], ["https://models.example.test/v1", []]]) {
    installFakeDOM();
    const rows = [], asked = [];
    const root = document.createElement("div");
    for (const name of ["model", "tool"]) { const host = document.createElement("section"); host.id = `connection-${name}`; root.append(host); }
    const view = mountConnections(root, {
      list: async () => ({ schema_version: "1.0.0", connections: rows, protocols }),
      save: async (id, value) => { const saved = row({ ...value, category: "model", protocol: "openai", connection_id: id, revision: 1, credential_status: "not_required", credential_fields: [] }); rows.push(saved); return saved; },
      remove: async () => {},
      operate: async (id, operation) => { asked.push(operation); throw new Error("connect ECONNREFUSED 127.0.0.1:9"); },
      useModel() {}, changed() {}, navigate() {},
    });
    await settle();
    const place = document.createElement("div"); root.append(place);
    view.editModel({}, place);
    byLabel(place, "Name").value = "Ghost";
    const address = byLabel(place, "Endpoint"); address.value = endpoint; address.dispatch("input");
    byLabel(place, "Serving model name").value = "ghost-model";
    place.querySelector(".connection-form").dispatch("submit"); await settle(); await settle();
    assert.deepEqual(asked, expected, endpoint);
    if (expected.length) assert.match(text(root), /ECONNREFUSED 127\.0\.0\.1:9/, "what the check found is said");
  }
});

test("the same program added a second time is refused, naming the server that already runs it", async () => {
  let saved = null;
  const root = await setup([row()], async (id, value) => { saved = value; return row({ ...value, connection_id: id, revision: 1 }); });
  const tools = root.querySelector("#connection-tool");
  button(tools, "Add tool server").dispatch("click");
  byLabel(tools, "Name").value = "Files again"; byLabel(tools, "Command").value = "npx"; byLabel(tools, "Arguments").value = "-y server-files /data";
  tools.querySelector(".connection-form").dispatch("submit"); await settle();
  assert.equal(saved, null, "nothing was saved");
  assert.match(text(tools), /Files already runs this command/);
  byLabel(tools, "Arguments").value = "-y server-files /other";
  tools.querySelector(".connection-form").dispatch("submit"); await settle();
  assert.equal(saved?.label, "Files again", "another folder is another server");
});
