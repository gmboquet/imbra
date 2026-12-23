import { datumComparisonLabel, datumsAgree } from "../dist/src/well-log.js";
import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";
import { mountConnections } from "../dist/src/connections-view.js";
import { connectionChoice, connectionRouting, connectionStatus, canChatWith, readConnectionCatalog } from "../dist/src/connections.js";
import { mountTeamPeople } from "../dist/src/team-people-view.js";
import { modelConnectionReceipt, renderModelConnectionReceipt } from "../dist/src/model-connection-receipt.js";
import { merge } from "../dist/src/transcript-archive.js";
import { mountStructuredPreview } from "../dist/src/resource-preview-view.js";

// Synthetic UI/transport checks. Native pixels, provider access and scientific validity are reviewed separately.
const now = "2026-09-13T00:00:00Z";
const connection = (overrides = {}) => ({ connection_id: "model-a", revision: 2, label: "Model A", category: "model", protocol: "openai", endpoint: "http://127.0.0.1:8955/v1", local: true, enabled: true, auth_type: "none", model: "synthetic-model", capabilities: { input_modalities: ["text"], output_modalities: ["text"], tools: false, embeddings: false, context_window: null }, options: {}, created_at: now, updated_at: now, origin: "managed", read_only: false, credential_status: "not_required", credential_fields: [], last_check: null, ...overrides });
const protocols = [{ protocol: "openai", category: "model", label: "Chat Completions compatible", operations: ["test", "list"], credential_fields: ["api_key"], option_fields: [] }, { protocol: "qdrant", category: "vector", label: "Qdrant", operations: ["test", "query"], credential_fields: ["api_key"], option_fields: ["collection"] }];
const catalog = (connections = [], extra = {}) => ({ schema_version: "1.0.0", connections, protocols, ...extra });
const text = node => (node.textContent ?? "") + (node.children ?? []).map(text).join(" ");
const byLabel = (root, label) => { const found = root.querySelector(`[aria-label="${label}"]`); assert.ok(found, `missing field: ${label}`); return found; };
// A button is found by what it says, or by its name when it is drawn as an icon.
const button = (root, label) => { const found = root.querySelectorAll("button").find(item => item.textContent === label || item.getAttribute?.("aria-label") === label); assert.ok(found, `missing button: ${label}`); return found; };
const click = (root, label) => button(root, label).dispatch("click");
// Where the directory's Add draws the endpoint form ("A service (endpoint)"), inside the page.
const serviceSlot = (root) => { const slot = document.createElement("div"); root.append(slot); return slot; };
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
function dom() { const fixture = installFakeDOM(); return document.createElement("div"); }
async function setupConnections(rows, overrides = {}) {
  const root = dom();
  for (const name of ["model", "knowledge", "vector", "compute", "credentials"]) { const host = document.createElement("section"); host.id = `connection-${name}`; root.append(host); }
  const actions = { list: async () => catalog(rows), save: async (id, value) => connection({ ...value, connection_id: id, revision: value.expected_revision + 1 }), remove: async () => {}, operate: async () => { throw new Error("not configured"); }, useModel() {}, changed() {}, navigate() {}, ...overrides };
  const handle = mountConnections(root, actions); await settle(); return { root, handle, actions };
}

test("exact model revision is required and embedding-only models cannot become chat targets", () => {
  const row = connection(); assert.deepEqual(connectionRouting(connectionChoice(row), catalog([row])), { model_connection_id: "model-a", model_connection_revision: 2 });
  for (const next of [connection({ revision: 3 }), connection({ enabled: false }), connection({ credential_status: "missing" })]) assert.throws(() => connectionRouting(connectionChoice(row), catalog([next])), /changed or is unavailable/);
  assert.equal(canChatWith(connection({ capabilities: { ...row.capabilities, output_modalities: [], embeddings: true } })), false);
  assert.throws(() => connectionRouting("connection/model-a/nope", catalog([row])), /invalid/);
  assert.equal(connectionRouting("legacy-model", catalog([row])), null);
});

test("connection checks belong to the checked revision and configured models contain no capability guesses", () => {
  assert.equal(connectionStatus(connection({ last_check: { connection_revision: 1, status: "ok" } })), "Not checked");
  const configured = { source_provider_id: "local-server", origin: "environment_or_file", read_only: true, protocol: "openai", endpoint: "http://127.0.0.1:8955/v1", local: true, model: "serving-name", credential_status: "configured" };
  const decoded = readConnectionCatalog(catalog([], { configured_models: [configured] })); assert.deepEqual(decoded.configured_models, [{ ...configured, removable: false }], "not removable where the daemon does not say"); assert.equal(decoded.configured_models[0].capabilities, undefined);
  assert.throws(() => readConnectionCatalog(catalog([connection({ credentials: { api_key: "private" } })])), /private credentials/);
});

test("shared-chat boundary is visible before clicking Use in chat", async () => {
  let settings = 0, used = 0;
  const { root } = await setupConnections([connection()], { chatAvailable: () => false, openChatSettings: () => settings++, useModel: () => used++ });
  assert.equal(button(root, "Use in chat").disabled, true); assert.match(text(root), /Shared chat uses its own model directory/);
  click(root, "Chat connection settings"); assert.equal(settings, 1); assert.equal(used, 0);
});

test("new connection uses actual loopback locality and permits unknown context size", async () => {
  let saved;
  const { root, handle } = await setupConnections([], { save: async (id, value) => { saved = value; return connection({ ...value, connection_id: id, revision: 1 }); } });
  // The directory's Add › A service (endpoint) opens this form in its slot; the section has no Add of its own.
  handle.editModel({}, serviceSlot(root)); byLabel(root, "Name").value = "Test model"; byLabel(root, "Endpoint").value = "http://127.0.0.1:8955/v1"; byLabel(root, "Serving model name").value = "exact-model";
  root.querySelector(".connection-form").dispatch("submit"); await settle();
  assert.equal(saved.expected_revision, 0); assert.equal(saved.local, true); assert.equal(saved.capabilities.context_window, null); assert.equal(saved.allow_insecure_http, false); assert.equal(saved.model, "exact-model");
});

test("saving public edits retains credentials by omission and failed saves keep and redact the private draft", async () => {
  let saved, fail = false;
  const row = connection({ auth_type: "api_key", credential_status: "configured", credential_fields: ["api_key"] });
  const { root } = await setupConnections([row], { save: async (id, value) => { saved = value; if (fail) throw new Error(`synthetic error ${value.credentials.api_key}`); return connection({ ...value, connection_id: id, revision: 3 }); } });
  click(root, "Edit"); byLabel(root, "Name").value = "Updated"; root.querySelector(".connection-form").dispatch("submit"); await settle(); assert.equal("credentials" in saved, false);
  fail = true; click(root, "Edit"); byLabel(root, "Name").value = "Retain this"; byLabel(root, "Saved credentials").value = "replace"; byLabel(root, "Saved credentials").dispatch("change"); byLabel(root, "API key").value = "synthetic-private-key";
  root.querySelector(".connection-form").dispatch("submit"); await settle(); assert.equal(byLabel(root, "Name").value, "Retain this"); assert.equal(byLabel(root, "API key").value, "synthetic-private-key"); assert.doesNotMatch(text(root), /synthetic-private-key/); assert.match(text(root), /redacted/);
});

test("text vector lookup requires an explicit embedding revision and preserves query text after failure", async () => {
  const embed = connection({ capabilities: { ...connection().capabilities, output_modalities: [], embeddings: true } }), vector = connection({ connection_id: "vector-a", category: "vector", protocol: "qdrant", model: null, capabilities: null });
  let sent;
  const { root } = await setupConnections([embed, vector], { operate: async (id, operation, value) => { sent = { id, operation, value }; throw new Error("Synthetic service failure"); } });
  click(root, "Query"); byLabel(root, "Knowledge query").value = "Which observations support this?";
  root.querySelector(".connection-query").dispatch("submit"); assert.equal(sent, undefined); assert.match(text(root), /Choose a current embedding model/);
  byLabel(root, "Embedding model").value = connectionChoice(embed); byLabel(root, "Embedding model").dispatch("change"); root.querySelector(".connection-query").dispatch("submit"); await settle();
  assert.deepEqual(sent.value, { expected_revision: 2, limit: 50, query: "Which observations support this?", embedding_connection_id: "model-a", embedding_connection_revision: 2 });
  assert.equal(byLabel(root, "Knowledge query").value, "Which observations support this?"); assert.match(text(root), /Synthetic service failure/); assert.equal("vector" in sent.value, false);
});

test("a stale connection save retains the draft until the new revision is explicitly chosen", async () => {
  let listed = connection(), captured;
  const { root } = await setupConnections([], { list: async () => catalog([listed]), save: async (id, value) => { captured = value; if (value.expected_revision === 2) { listed = connection({ revision: 3 }); throw Object.assign(new Error("This connection changed."), { code: "stale_connection" }); } return connection({ ...value, connection_id: id, revision: 4 }); } });
  click(root, "Edit"); byLabel(root, "Name").value = "My retained change"; root.querySelector(".connection-form").dispatch("submit"); await settle(); assert.equal(byLabel(root, "Name").value, "My retained change");
  click(root, "Keep draft and use revision 3"); root.querySelector(".connection-form").dispatch("submit"); await settle(); assert.equal(captured.expected_revision, 3); assert.equal(captured.label, "My retained change");
});

const person = { revision: "a".repeat(64), personId: "person-a", displayName: "Researcher", aliases: ["R"], handles: ["@research"], notes: "Original notes", voiceprintId: "voice-a" };
const peopleOptions = (overrides = {}) => ({ list: async () => [person], add: async () => {}, merge: async () => {}, forget: async () => {}, voiceSamples: async () => ({ samples: [], because: "No samples in fixture" }), clipUrl: () => null, verifyVoice: async () => ({ because: "Checked" }), announce() {}, ...overrides });
test("People edit saves the same identity and explicit field clearing without replacing its voiceprint", async () => {
  const root = dom(); let saved;
  mountTeamPeople(root, peopleOptions({ add: async value => { saved = value; } })); await settle(); click(root, "Edit"); byLabel(root, "Person name").value = "Revised researcher"; byLabel(root, "Aliases (one per line)").value = ""; byLabel(root, "Notes").value = "";
  root.querySelector(".team-people-add").dispatch("submit"); await settle(); assert.deepEqual(saved, { personId: "person-a", expectedRevision: person.revision, displayName: "Revised researcher", aliases: [], handles: ["@research"], notes: "" }); assert.equal("voiceprintId" in saved, false);
});
// Found on 2026-10-01: choosing a name in "Merge into…" merged at once, and nothing parts two people again.
test("merging one person into another asks first, and Cancel merges nobody", async () => {
  const root = dom(); const merged = [];
  const other = { ...person, revision: "b".repeat(64), personId: "person-b", displayName: "Field lead", aliases: [], handles: [], notes: null, voiceprintId: null };
  mountTeamPeople(root, peopleOptions({ list: async () => [person, other], merge: async (from, into) => { merged.push([from, into]); } })); await settle();
  const into = byLabel(root, "Merge Researcher into someone else");
  into.value = "person-b"; into.dispatch("change"); await settle();
  assert.deepEqual(merged, [], "choosing a name merges nobody yet");
  assert.match(text(root), /Merge Researcher into Field lead\?/);
  assert.match(text(root), /Field lead keeps their name, and Researcher becomes another name they are known by/);
  const asked = (label) => root.querySelector(".team-merge").querySelector(".person-forget-confirm").querySelectorAll("button").find((item) => item.textContent === label).dispatch("click");
  asked("Cancel"); await settle();
  assert.deepEqual(merged, []);
  const again = byLabel(root, "Merge Researcher into someone else");
  again.value = "person-b"; again.dispatch("change"); await settle();
  asked("Merge"); await settle();
  assert.deepEqual(merged, [["person-a", "person-b"]]);
});
// Found on 2026-10-01: every card said "No voice enrolled…" about a thing the app offers no way to do.
test("a person with no enrolled voice has no line about voices on their card", async () => {
  const root = dom();
  const plain = { ...person, personId: "person-p", displayName: "Plain", voiceprintId: null };
  mountTeamPeople(root, peopleOptions({ list: async () => [plain] })); await settle();
  assert.match(text(root), /Plain/);
  assert.doesNotMatch(text(root), /voice/i);
});
// Found on 2026-09-29: the empty list went on to repeat, in other words, the section's own line above it.
test("an empty People list says only what the section's line above it does not", async () => {
  const root = dom();
  mountTeamPeople(root, peopleOptions({ list: async () => [] })); await settle();
  assert.match(text(root), /Nobody yet — people are not added on their own\./);
  assert.doesNotMatch(text(root), /meetings, tasks and mentions|voice is enrolled/);
});
test("People failed saves and passive refresh preserve the edit form", async () => {
  const root = dom(); const handle = mountTeamPeople(root, peopleOptions({ add: async () => { throw new Error("Synthetic person failure"); } })); await settle(); click(root, "Edit"); byLabel(root, "Notes").value = "Keep this draft";
  root.querySelector(".team-people-add").dispatch("submit"); await settle(); handle.refresh(); await settle(); assert.equal(byLabel(root, "Notes").value, "Keep this draft"); assert.match(text(root), /Synthetic person failure/); assert.equal(button(root, "Save person").disabled, false);
});
test("People initial connection failure stops loading and has a working retry", async () => {
  const root = dom(); let fail = true;
  mountTeamPeople(root, peopleOptions({ list: async () => { if (fail) throw new Error("offline"); return [person]; } })); await settle(); assert.doesNotMatch(text(root), /Looking for people/); fail = false; click(root, "Retry people"); await settle(); assert.match(text(root), /Researcher/);
});

test("historical connection receipt survives current catalog changes and bare transcript refresh", () => {
  dom(); const row = connection(), receipt = modelConnectionReceipt(row, "run-a"), original = JSON.stringify(receipt); row.label = "Changed today"; assert.equal(JSON.stringify(receipt), original);
  const post = { postId: "p", subjectId: "run-a", author: "you", occurredAt: now, summary: "Question", eventType: "problem.submitted", modelConnectionReceipt: receipt };
  const held = merge({}, "chat-a", [post]), bare = { ...post }; delete bare.modelConnectionReceipt;
  assert.deepEqual(merge(held, "chat-a", [bare])["chat-a"][0].modelConnectionReceipt, receipt);
  const rendered = renderModelConnectionReceipt(receipt); assert.match(text(rendered), /revision 2/); assert.doesNotMatch(text(rendered), /Changed today/);
  const invalid = modelConnectionReceipt({ credentials: { api_key: "private" } }, "run-b"); assert.match(text(renderModelConnectionReceipt(invalid)), /could not be read/); assert.doesNotMatch(text(renderModelConnectionReceipt(invalid)), /private/);
});

test("document preview navigation is bounded and destroyed async replies cannot render", async () => {
  const root = dom(); let resolve;
  const held = mountStructuredPreview(root, () => new Promise(done => { resolve = done; })); held.destroy(); resolve({ schema_version: "1.0.0", source: { path: "doc", bytes: 1, modified_at: now }, limits: [], preview: { kind: "document", format: "pdf", sections: [{ label: "Must not arrive", text: "late", images: [] }] } }); await settle(); assert.doesNotMatch(text(root), /Must not arrive/);
  const view = mountStructuredPreview(root, async () => ({ schema_version: "1.0.0", source: { path: "doc", bytes: 1, modified_at: now }, limits: ["Extracted content"], preview: { kind: "document", format: "pptx", sections: [{ label: "One", text: "first", images: [] }, { label: "Two", text: "second", images: [] }] } })); await settle(); assert.equal(button(root, "Previous").disabled, true); click(root, "Next"); assert.equal(button(root, "Next").disabled, true); assert.match(text(root), /second/); view.destroy();
});


test("unknown depth reference has distinct wording without upgrading comparability", () => {
  const unknown = { kind: "unstated", elevationM: null, note: null }, incomplete = { kind: "ground", elevationM: null, note: null }, ground = { kind: "ground", elevationM: 4, note: null };
  assert.equal(datumComparisonLabel(unknown, unknown), "Datum not recorded"); assert.equal(datumsAgree(unknown, unknown).agree, false);
  assert.equal(datumComparisonLabel(incomplete, ground), "Alignment not verified"); assert.equal(datumsAgree(incomplete, ground).agree, false);
  assert.equal(datumComparisonLabel(ground, { ...ground, kind: "kelly-bushing" }), "Different datums");
  assert.equal(datumComparisonLabel(ground, ground), "Same datum");
});


test("a blank People name refuses the save and focuses the field while retaining other edits", async () => {
  const root = dom(); let saved = 0;
  mountTeamPeople(root, peopleOptions({ add: async () => { saved++; } })); await settle(); click(root, "Edit");
  const name = byLabel(root, "Person name"); name.value = "   "; byLabel(root, "Notes").value = "Retain these notes";
  root.querySelector(".team-people-add").dispatch("submit"); await settle();
  assert.equal(saved, 0); assert.equal(document.activeElement, name); assert.equal(byLabel(root, "Notes").value, "Retain these notes"); assert.match(text(root), /Enter a name/);
});

test("local knowledge hides embedding controls and saves a default or explicit folder", async () => {
  const local = connection({ connection_id: "local-store", category: "knowledge", protocol: "local-knowledge", endpoint: "workspace", model: null, capabilities: null });
  const localProtocols = [...protocols, { protocol: "local-knowledge", category: "knowledge", label: "Local knowledge", operations: ["query", "list"], credential_fields: [], option_fields: ["path"] }]; let saved;
  const { root } = await setupConnections([local], { list: async () => catalog([local], { protocols: localProtocols }), save: async (id, value) => { saved = value; return { ...local, ...value, connection_id: id, revision: 3 }; } });
  click(root, "Query"); assert.equal(byLabel(root, "Embedding model").hidden, true);
  assert.equal(root.querySelectorAll("p").find(node => node.textContent.startsWith("Your query is sent")).hidden, true);
  click(root, "Edit"); assert.equal(root.querySelector('[aria-label="Endpoint"]'), null); byLabel(root, "Store folder (optional)").value = "/actual/store";
  root.querySelector(".connection-form").dispatch("submit"); await settle(); assert.equal(saved.endpoint, "workspace"); assert.equal(saved.options.path, "/actual/store"); assert.equal(saved.auth_type, "none");
});
test("partial local searches retain prior matches, bind the cursor, and reset on a new query", async () => {
  const local = connection({ connection_id: "local-store", category: "knowledge", protocol: "local-knowledge", endpoint: "workspace", model: null, capabilities: null });
  const localProtocols = [{ protocol: "local-knowledge", category: "knowledge", label: "Local knowledge", operations: ["query"], credential_fields: [], option_fields: ["path"] }], sent = [];
  const { root } = await setupConnections([local], { list: async () => catalog([local], { protocols: localProtocols }), operate: async (id, operation, input) => {
    sent.push(input); const second = !!input.cursor;
    return { schema_version: "1.0.0", connection_id: id, connection_revision: 2, operation, status: "ok", summary: second ? "Complete lexical search" : "Partial lexical search", checked_at: now,
      items: [{ id: second ? "two" : "one", label: second ? "Later evidence" : "Earlier evidence" }], truncated: !second, next_cursor: second ? null : "cursor-one",
      coverage: { scope: "live_file_store", files_scanned: 50, total_files: 100, start_index: second ? 50 : 0, next_index: second ? 100 : 50, bytes_read: 200, complete: second } };
  } });
  click(root, "Query"); const field = byLabel(root, "Knowledge query"); field.value = "shell"; field.dispatch("input"); root.querySelector(".connection-query").dispatch("submit"); await settle();
  assert.match(text(root), /50 of 100 facts searched so far/); click(root, "Search next portion"); await settle(); assert.equal(sent[1].cursor, "cursor-one"); assert.equal(sent[1].query, "shell");
  assert.match(text(root), /Earlier evidence/); assert.match(text(root), /Later evidence/); assert.doesNotMatch(text(root), /searched so far/, "a search that finished says so in its summary");
  const nextField = byLabel(root, "Knowledge query"); nextField.value = "new query"; nextField.dispatch("input"); root.querySelector(".connection-query").dispatch("submit"); await settle(); assert.equal(sent[2].cursor, undefined); assert.equal(sent[2].query, "new query"); assert.doesNotMatch(text(root), /Later evidence/);
  byLabel(root, "Knowledge query").value = "changed again"; byLabel(root, "Knowledge query").dispatch("input"); assert.equal(button(root, "Search next portion").disabled, true);
});
// Found on 2026-10-01: removing a knowledge store said its "models, data and cloud machines are kept".
test("removing a knowledge store says what it keeps in a store's own words", async () => {
  const local = connection({ connection_id: "local-store", category: "knowledge", protocol: "local-knowledge", endpoint: "workspace", model: null, capabilities: null });
  const localProtocols = [{ protocol: "local-knowledge", category: "knowledge", label: "Local knowledge", operations: ["query"], credential_fields: [], option_fields: ["path"] }];
  const { root } = await setupConnections([local], { list: async () => catalog([local], { protocols: localProtocols }) });
  click(root, "Remove"); await settle();
  assert.match(text(root), /The store's files stay where they are; chats stop drawing on it\./);
  assert.doesNotMatch(text(root), /cloud machines/);
});
test("a store test shows its summary and nothing about items", async () => {
  const local = connection({ connection_id: "local-store", category: "knowledge", protocol: "local-knowledge", endpoint: "workspace", model: null, capabilities: null });
  const { root } = await setupConnections([local], { list: async () => catalog([local], { protocols: [{ protocol: "local-knowledge", category: "knowledge", label: "Local knowledge", operations: ["test"], credential_fields: [], option_fields: [] }] }),
    operate: async (id, operation) => ({ schema_version: "1.0.0", connection_id: id, connection_revision: 2, operation, status: "ok", summary: "The store opens and holds 2 facts.", checked_at: now, items: [] }) });
  click(root, "Test connection"); await settle();
  assert.match(text(root), /The store opens and holds 2 facts\./); assert.doesNotMatch(text(root), /returned no items/);
});
test("failed continuation keeps earlier matches and a retry control", async () => {
  const local = connection({ connection_id: "local-store", category: "knowledge", protocol: "local-knowledge", endpoint: "workspace", model: null, capabilities: null });
  const { root } = await setupConnections([local], { list: async () => catalog([local], { protocols: [{ protocol: "local-knowledge", category: "knowledge", label: "Local knowledge", operations: ["list"], credential_fields: [], option_fields: [] }] }), operate: async (id, operation, input) => {
    if (input.cursor) throw new Error("Synthetic connection lost"); return { schema_version: "1.0.0", connection_id: id, connection_revision: 2, operation, status: "ok", summary: "Partial inventory", checked_at: now, items: [{ id: "one", label: "Retain this match" }], next_cursor: "next", truncated: true, coverage: { scope: "live_file_store", files_scanned: 1, start_index: 0, next_index: 1, total_files: 2, bytes_read: 20, complete: false } };
  } });
  click(root, "Browse"); await settle(); click(root, "Load next portion"); await settle(); assert.match(text(root), /Retain this match/); assert.match(text(root), /Synthetic connection lost/); assert.equal(button(root, "Load next portion").disabled, false);
});

test("switching model editors preserves changed public and credential fields",async()=>{
 const {root}=await setupConnections([connection({auth_type:"api_key",credential_fields:["api_key"],credential_status:"configured"}),connection({connection_id:"model-b",label:"Model B"})]);click(root,"Edit");byLabel(root,"Name").value="Unsaved model A";byLabel(root,"Saved credentials").value="replace";byLabel(root,"Saved credentials").dispatch("change");byLabel(root,"API key").value="synthetic-draft-key";const form=root.querySelector(".connection-form");const second=root.querySelectorAll("button").filter(b=>b.textContent==="Edit")[1];second.dispatch("click");assert.equal(root.querySelector(".connection-form"),form);assert.equal(byLabel(root,"API key").value,"synthetic-draft-key");assert.match(text(root),/current changes are kept/);click(root,"Cancel");second.dispatch("click");assert.equal(byLabel(root,"Name").value,"Model B");
});
test("switching People cannot discard a new person draft and exposes Cancel",async()=>{
 const root=dom();mountTeamPeople(root,peopleOptions());await settle();byLabel(root,"Name of the person to add").value="New unsaved person";click(root,"Edit");assert.equal(byLabel(root,"Name of the person to add").value,"New unsaved person");assert.equal(button(root,"Cancel").hidden,false);click(root,"Cancel");click(root,"Edit");assert.equal(byLabel(root,"Person name").value,person.displayName);
});


test("People edits retain their original revision across refresh and conflict, until cancel and reopen", async () => {
  const root = dom(), calls = []; let current = structuredClone(person);
  const handle = mountTeamPeople(root, peopleOptions({ list: async () => [structuredClone(current)], add: async input => {
    calls.push(structuredClone(input));
    if (input.expectedRevision !== current.revision) throw Object.assign(new Error("stale_person: This person changed"), { status: 409 });
  } }));
  await settle(); click(root, "Edit"); byLabel(root, "Notes").value = "My notes";
  current = { ...current, revision: "b".repeat(64), notes: "Another person's edit" };
  handle.refresh(); await settle(); root.querySelector("form").dispatch("submit"); await settle();
  assert.equal(calls[0].expectedRevision, person.revision);
  assert.equal(byLabel(root, "Notes").value, "My notes"); assert.match(text(root), /stale_person/);
  click(root, "Refresh people"); await settle(); root.querySelector("form").dispatch("submit"); await settle();
  assert.equal(calls[1].expectedRevision, person.revision, "refresh cannot silently rebase retained fields");
  click(root, "Cancel"); click(root, "Refresh people"); await settle(); click(root, "Edit");
  assert.equal(byLabel(root, "Notes").value, current.notes);
  root.querySelector("form").dispatch("submit"); await settle(); assert.equal(calls[2].expectedRevision, current.revision);
});
test("People without a public revision remain readable but cannot be edited or forgotten", async () => {
  const root = dom(), notices = []; const legacy = { ...person }; delete legacy.revision;
  mountTeamPeople(root, peopleOptions({ list: async () => [legacy], add: async () => assert.fail(), forget: async () => assert.fail(), announce: m => notices.push(m) }));
  await settle(); click(root, "Edit"); assert.match(text(root), /updated workspace/); click(root, "Forget"); assert.match(notices.at(-1), /updated workspace/);
});


// Expected authentication modes from the runtime managed-connection contract, not client inference.
const authenticationContract = [
  ["openai", "model", ["none", "api_key"]], ["anthropic", "model", ["api_key"]],
  ["mixle-knowledge", "knowledge", ["none", "api_key"]], ["local-knowledge", "knowledge", ["none"]],
  ["qdrant", "vector", ["none", "api_key"]], ["chroma", "vector", ["none", "api_key"]],
  ["aws-ec2", "compute", ["access_key"]], ["aliyun-ecs", "compute", ["access_key"]],
  ["vast", "compute", ["api_key"]], ["azure-compute", "compute", ["api_key"]], ["gcp-compute", "compute", ["api_key"]],
  ["digitalocean", "compute", ["api_key"]], ["compute-http", "compute", ["none", "api_key"]],
];
const authProtocols = authenticationContract.map(([protocol, category]) => ({ protocol, category, label: protocol, operations: ["test"],
  credential_fields: protocol === "local-knowledge" ? [] : protocol === "aws-ec2" ? ["access_key_id", "secret_access_key"] : protocol === "aliyun-ecs" ? ["access_key_id", "access_key_secret"] : ["azure-compute", "gcp-compute"].includes(protocol) ? ["access_token"] : ["api_key"], option_fields: [] }));
test("Add forms show only each provider's accepted authentication modes and select a valid default", async () => {
  for (const [protocol, category, modes] of authenticationContract) {
    const { root, handle } = await setupConnections([], { list: async () => catalog([], { protocols: authProtocols.filter(p => p.protocol === protocol) }) });
    if (category === "model") handle.editModel({}, serviceSlot(root));
    else click(root, { knowledge: "Add knowledge store", vector: "Add vector store", compute: "Add compute connection" }[category]);
    const auth = byLabel(root, "Authentication"); assert.deepEqual(auth.children.map(option => option.value), modes, protocol); assert.equal(auth.value, modes[0], protocol);
    if (["azure-compute", "gcp-compute"].includes(protocol)) { assert.equal(byLabel(root, "Access token").type, "password"); assert.equal(root.querySelector('[aria-label="API key"]'), null); }
  }
});
test("an invalid authentication selection refuses before save and retains entered fields", async () => {
  let saved = 0; const { root, handle } = await setupConnections([], { save: async () => { saved++; } });
  handle.editModel({}, serviceSlot(root)); byLabel(root, "Name").value = "Retain my endpoint"; byLabel(root, "Endpoint").value = "https://example.test/v1"; byLabel(root, "Serving model name").value = "test-model";
  byLabel(root, "Authentication").value = "access_key"; root.querySelector(".connection-form").dispatch("submit"); await settle();
  assert.equal(saved, 0); assert.match(text(root), /authentication method supported/); assert.equal(byLabel(root, "Name").value, "Retain my endpoint");
});
test("changing provider retains common draft fields, normalizes auth and requires fresh credentials", async () => {
  const row = connection({ auth_type: "api_key", credential_status: "configured", credential_fields: ["api_key"] });
  const { root } = await setupConnections([row], { list: async () => catalog([row], { protocols: authProtocols.filter(p => p.category === "model") }) });
  click(root, "Edit"); byLabel(root, "Name").value = "My specialist"; byLabel(root, "Serving model name").value = "serving-name"; byLabel(root, "Image input").checked = true;
  byLabel(root, "Saved credentials").value = "replace"; byLabel(root, "Saved credentials").dispatch("change"); byLabel(root, "API key").value = "synthetic-old-provider-key";
  byLabel(root, "Connection type").value = "anthropic"; byLabel(root, "Connection type").dispatch("change");
  assert.equal(byLabel(root, "Name").value, "My specialist"); assert.equal(byLabel(root, "Serving model name").value, "serving-name"); assert.equal(byLabel(root, "Image input").checked, true);
  assert.equal(byLabel(root, "Authentication").value, "api_key"); assert.deepEqual(byLabel(root, "Authentication").children.map(option => option.value), ["api_key"]);
  assert.equal(byLabel(root, "Saved credentials").value, "replace"); assert.equal(byLabel(root, "API key").value, ""); assert.equal(byLabel(root, "Endpoint").value, "");
});
test("generation-only declarations explain their unavailable action without claiming enabled generation", async () => {
  const row = connection({ capabilities: { input_modalities: ["text"], output_modalities: ["image", "audio"], tools: false, embeddings: false, context_window: null } });
  const { root } = await setupConnections([row]); assert.match(text(root), /Declared capabilities/); assert.match(text(root), /Image output/); assert.match(text(root), /Audio output/); assert.match(text(root), /Unavailable through this saved connection: image generation, audio generation/);
  assert.equal(root.querySelectorAll("button").some(button => ["Use in chat", "Make a picture"].includes(button.textContent)), false);
});

test("unsupported managed input and embedding declarations identify their unavailable actions", async () => {
  const row = connection({ protocol: "anthropic", capabilities: { input_modalities: ["text", "audio", "video"], output_modalities: ["text"], tools: false, embeddings: true, context_window: null } });
  const { root } = await setupConnections([row], { list: async () => catalog([row], { protocols: authProtocols.filter(p => p.category === "model") }) });
  assert.match(text(root), /Unavailable through this saved connection: audio input, video input, embeddings/); assert.ok(button(root, "Use in chat"));
});

test("vector query offers only supported text embeddings while retaining other declared capabilities", async () => {
  const embedded = { input_modalities: ["text"], output_modalities: [], tools: false, embeddings: true, context_window: null };
  const supported = connection({ connection_id: "embedding-supported", capabilities: embedded });
  const unsupported = connection({ connection_id: "embedding-unsupported", protocol: "anthropic", capabilities: embedded });
  const vector = connection({ connection_id: "vector-a", category: "vector", protocol: "qdrant", model: null, capabilities: null });
  let queries = 0; const { root } = await setupConnections([supported, unsupported, vector], { operate: async () => { queries++; } });
  click(root, "Query"); const choices = byLabel(root, "Embedding model").children.map(o => o.value);
  assert.ok(choices.includes(connectionChoice(supported))); assert.ok(!choices.includes(connectionChoice(unsupported))); assert.match(text(root), /Unavailable through this saved connection: embeddings/);
  byLabel(root, "Knowledge query").value = "Retain this query"; byLabel(root, "Embedding model").value = connectionChoice(unsupported); root.querySelector(".connection-query").dispatch("submit"); await settle();
  assert.equal(queries, 0); assert.equal(byLabel(root, "Knowledge query").value, "Retain this query"); assert.match(text(root), /Choose a current embedding model/);
});

test("People toolbar opens a compact editor and Add cannot replace an existing draft", async () => {
  const root = dom(); mountTeamPeople(root, peopleOptions()); await settle();
  const form = root.querySelector(".team-people-add"); assert.equal(form.hidden, true);
  click(root, "Add person"); assert.equal(form.hidden, false);
  assert.equal(byLabel(root, "Aliases (one per line)").rows, 1);
  assert.equal(byLabel(root, "Handles (one per line)").rows, 1);
  assert.equal(byLabel(root, "Notes").rows, 2);
  byLabel(root, "Name of the person to add").value = "Keep new draft";
  click(root, "Add person"); assert.equal(byLabel(root, "Name of the person to add").value, "Keep new draft");
  click(root, "Cancel"); assert.equal(form.hidden, true); assert.equal(button(root, "Add person").focused, true);
  click(root, "Edit"); byLabel(root, "Notes").value = "Retain existing edit";
  click(root, "Add person"); assert.equal(byLabel(root, "Notes").value, "Retain existing edit"); assert.equal(Boolean(button(root, "Save person").hidden), false);
  const aliases = byLabel(root, "Aliases (one per line)"); aliases.value = "one\ntwo\nthree\nfour\nfive"; aliases.dispatch("input"); assert.equal(aliases.rows, 4);
  aliases.value = "one"; aliases.dispatch("input"); assert.equal(aliases.rows, 1);
});

/*
 * A model added from a chat was written to the machine's configuration file, and Resources listed it
 * under "Models from existing configuration" with nothing to press: removing it meant a text editor.
 */
test("a model the machine's configuration file declares can be removed from Resources, after a confirmation", async () => {
  const removed = [];
  const configured = (id, removable) => ({ source_provider_id: id, origin: "environment_or_file", read_only: true, protocol: "openai", endpoint: `https://${id}.example/v1`, local: false, model: `${id}-model`, credential_status: "configured", removable });
  const { root } = await setupConnections([], {
    list: async () => catalog([], { configured_models: [configured("base", true), configured("fromenv", false)] }),
    removeConfigured: async (id) => { removed.push(id); },
  });
  const removes = () => root.querySelectorAll("button").filter((b) => b.textContent === "Remove");
  assert.equal(removes().length, 1, "only the one the file declares");
  removes()[0].dispatch("click");
  assert.match(text(root), /Remove base from this machine's configuration\? Its key stays where it is\./);
  assert.deepEqual(removed, [], "nothing is removed before it is confirmed");
  click(root, "Remove connection"); await settle();
  assert.deepEqual(removed, ["base"]);
});
