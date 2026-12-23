import assert from "node:assert/strict";
import test from "node:test";

import { choiceOf, engineSave, moved, readWebSearch, settingFor, withSetting } from "../dist/src/websearch.js";
import { mountWebSearchSettings } from "../dist/src/websearch-settings.js";
import { installFakeDOM } from "./dom-fixture.mjs";

/*
 * Settings › Web search, drawn from what the daemon publishes and changed only through it.
 *
 * The actions stand in for the daemon's routes and record what the section sent; the document they
 * return has the shape `GET /v1/web-search` answers with.
 */

const KEY = "synthetic-brave-key-in-a-form";
const kinds = [
  ["wikipedia", "Wikipedia", false, [], "https://en.wikipedia.org", "Wikimedia Foundation"],
  ["searxng", "SearXNG", false, [], null, null],
  ["brave-search", "Brave Search", true, [], "https://api.search.brave.com", "Brave Software"],
  ["tavily", "Tavily", true, [], "https://api.tavily.com", "Tavily"],
  ["kagi", "Kagi", true, [], "https://kagi.com", "Kagi"],
  ["exa", "Exa", true, [], "https://api.exa.ai", "Exa"],
  ["serper", "Serper", true, [], "https://google.serper.dev", "Serper, which asks Google"],
  ["google-cse", "Google Programmable Search", true, ["cx"], "https://www.googleapis.com", "Google"],
  ["browser", "Browser", false, [], "https://duckduckgo.com", null],
].map(([protocol, name, key, option_fields, endpoint, company]) => ({ protocol, name, label: `${name} (daemon label)`, key, option_fields, endpoint, company }));

const engine = (id, label, protocol, over = {}) => ({
  connection_id: id, label, category: "search", protocol, endpoint: "https://example.test", local: false, enabled: true, auth_type: "none", model: null, capabilities: null,
  options: {}, revision: 1, created_at: "2026-09-29T00:00:00Z", updated_at: "2026-09-29T00:00:00Z", origin: "managed", read_only: false,
  credential_status: "not_required", credential_fields: [], last_check: null, sends_to: `${label.toLowerCase()}.test (${label} Inc.)`, ...over,
});

function documentWith(over = {}) {
  return {
    schema_version: "1.0.0",
    kinds,
    engines: [
      engine("wiki", "Wikipedia", "wikipedia", { sends_to: "en.wikipedia.org (Wikimedia Foundation)", last_check: { connection_revision: 1, operation: "test", status: "ok", checked_at: "2026-09-29T00:00:00Z", summary: "A test search answered with 6 results." } }),
      engine("brave", "Brave Search", "brave-search", { auth_type: "api_key", credential_status: "configured", credential_fields: ["api_key"], sends_to: "api.search.brave.com (Brave Software)" }),
    ],
    policy: { version: 1, revision: 3, updated_at: null, order: ["wiki", "brave"], default: { search: true, engines: null }, models: { "onsite:quiet:7b": { search: false, engines: null } } },
    models: [
      { key: "onsite:base3.6:27b", provider: "onsite", model: "base3.6:27b", local: true, label: "base3.6:27b (onsite, on this machine)" },
      { key: "external:standard-chat", provider: "external", model: "standard-chat", local: false, label: "standard-chat (external)" },
    ],
    ...over,
  };
}

function collect(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) collect(child, predicate, found);
  return found;
}
const textOf = (node) => [node.textContent ?? "", ...(node.children ?? []).map(textOf)].join(" ").replace(/\s+/g, " ").trim();
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve)); };

function fakeDaemon(start = documentWith()) {
  let held = structuredClone(start);
  const sent = { policies: [], engines: [], removed: [], tested: [], loads: 0 };
  return {
    sent,
    set(next) { held = structuredClone(next); },
    actions: {
      load: async () => { sent.loads += 1; return structuredClone(held); },
      savePolicy: async (body) => {
        sent.policies.push(structuredClone(body));
        held.policy = { ...held.policy, revision: held.policy.revision + 1, order: body.order, default: body.default, models: body.models };
        return structuredClone(held);
      },
      saveEngine: async (id, body) => { sent.engines.push({ id, body: structuredClone(body) }); return { connection_id: id }; },
      removeEngine: async (id, revision) => { sent.removed.push([id, revision]); },
      testEngine: async (id, revision) => { sent.tested.push([id, revision]); return { summary: `A test search sent to ${id} answered with 3 results.` }; },
    },
  };
}

test("the daemon's section is read whole, a key never is, and a check of an older revision says nothing", () => {
  const read = readWebSearch(documentWith());
  assert.deepEqual(read.engines.map((one) => [one.id, one.credential, one.sendsTo]), [
    ["wiki", "not_required", "en.wikipedia.org (Wikimedia Foundation)"], ["brave", "configured", "api.search.brave.com (Brave Software)"]]);
  assert.equal(read.engines[0].check.ok, true);
  assert.equal(read.kinds.find((kind) => kind.protocol === "google-cse").options[0], "cx");
  assert.equal(readWebSearch(documentWith({ engines: [engine("old", "Old", "wikipedia", { revision: 2, last_check: { connection_revision: 1, status: "failed", summary: "stale" } })] })).engines[0].check, null);
  assert.throws(() => readWebSearch(documentWith({ engines: [{ ...engine("x", "X", "brave-search"), credentials: { api_key: KEY } }] })), /private credentials/);
  assert.throws(() => readWebSearch({ schema_version: "2.0.0", engines: [], kinds: [] }), /compatible daemon/);
});

test("the choices a row can make become the setting the daemon keeps", () => {
  const policy = readWebSearch(documentWith()).policy;
  const engines = readWebSearch(documentWith()).engines;
  assert.equal(choiceOf(undefined), "inherit");
  assert.equal(choiceOf({ search: false, engines: null }), "off");
  assert.equal(choiceOf({ search: true, engines: ["wiki"] }), "some");
  assert.deepEqual(settingFor("some", engines, { search: true, engines: null }), { search: true, engines: ["wiki", "brave"] }, "only some starts from every engine");
  assert.deepEqual(withSetting(policy, "external:standard-chat", { search: false, engines: null }).models["external:standard-chat"], { search: false, engines: null });
  assert.equal(withSetting(policy, "onsite:quiet:7b", null).models["onsite:quiet:7b"], undefined, "as all models takes a model's own setting away");
  assert.deepEqual(moved(engines, "brave", -1), ["brave", "wiki"]);
  assert.deepEqual(moved(engines, "brave", 1), ["wiki", "brave"], "the last cannot move down");
  const brave = kinds.find((kind) => kind.protocol === "brave-search");
  assert.equal(engineSave({ ...brave, options: [] }, { key: " " }).problem, "websearch.needsKey");
  assert.equal(engineSave({ protocol: "searxng", name: "SearXNG", key: false, options: [], endpoint: null }, { address: "searx" }).problem, "websearch.needsAddress");
});

test("Settings lists the engines in order with where each sends, says once where a search goes, and asks each kind only for what it needs", async () => {
  installFakeDOM();
  const host = document.createElement("div");
  const daemon = fakeDaemon();
  mountWebSearchSettings(host, daemon.actions);
  await settle();
  const cards = collect(host, (n) => String(n.className).split(/\s+/).includes("websearch-engine"));
  assert.deepEqual(cards.map((card) => card.dataset.engineId), ["wiki", "brave"]);
  assert.match(textOf(cards[0]), /Wikipedia Checked en\.wikipedia\.org \(Wikimedia Foundation\) · no key A test search answered with 6 results\./);
  assert.match(textOf(cards[1]), /Brave Search Not checked api\.search\.brave\.com \(Brave Software\) · key saved/);
  assert.ok(!textOf(host).includes(KEY));
  const lead = collect(host, (n) => String(n.className).includes("websearch-lead"));
  assert.equal(lead.length, 1);
  assert.match(lead[0].textContent, /A search sent to an API engine goes to that company\./);

  const kind = host.querySelector(".websearch-kind");
  assert.deepEqual(kind.children.map((o) => o.textContent), ["Wikipedia (no key)", "SearXNG server (no key)", "Brave Search", "Tavily", "Kagi", "Exa",
    "Serper (Google results)", "Google Programmable Search", "Browser on this machine (often blocked by bot checks)"]);
  const shown = () => ["websearch-key", "websearch-cx", "websearch-address", "websearch-site"].filter((name) => !host.querySelector(`.${name}`).parentElement.hidden);
  kind.value = "wikipedia"; kind.dispatch("change");
  assert.deepEqual(shown(), ["websearch-address"]);
  assert.equal(host.querySelector(".websearch-address").value, "https://en.wikipedia.org", "Wikipedia's address is filled in");
  kind.value = "brave-search"; kind.dispatch("change");
  assert.deepEqual(shown(), ["websearch-key"]);
  kind.value = "google-cse"; kind.dispatch("change");
  assert.deepEqual(shown(), ["websearch-key", "websearch-cx"]);
  kind.value = "searxng"; kind.dispatch("change");
  assert.deepEqual(shown(), ["websearch-address"]);
  assert.equal(host.querySelector(".websearch-address").value, "", "Wikipedia's address is not left for a SearXNG server");
  host.querySelector(".websearch-address").value = "http://127.0.0.1:8888";
  kind.value = "wikipedia"; kind.dispatch("change");
  assert.equal(host.querySelector(".websearch-address").value, "https://en.wikipedia.org", "nor a SearXNG server's address for Wikipedia");
  kind.value = "browser"; kind.dispatch("change");
  assert.deepEqual(shown(), ["websearch-site"]);
});

test("adding an engine sends its key once, on its own connection, and the key leaves the form", async () => {
  installFakeDOM();
  const host = document.createElement("div");
  const daemon = fakeDaemon();
  mountWebSearchSettings(host, daemon.actions);
  await settle();
  const kind = host.querySelector(".websearch-kind");
  const form = host.querySelector(".websearch-add");
  const status = host.querySelector(".websearch-status");
  kind.value = "brave-search"; kind.dispatch("change");
  form.dispatch("submit");
  await settle();
  assert.equal(status.textContent, "Enter its API key.");
  assert.equal(daemon.sent.engines.length, 0);

  host.querySelector(".websearch-key").value = KEY;
  form.dispatch("submit");
  await settle();
  assert.equal(daemon.sent.engines.length, 1);
  const { id, body } = daemon.sent.engines[0];
  assert.match(id, /^search-brave-search-[0-9a-f]{8}$/);
  assert.deepEqual(body, { expected_revision: 0, label: "Brave Search", category: "search", protocol: "brave-search", endpoint: "https://api.search.brave.com",
    local: false, enabled: true, auth_type: "api_key", model: null, capabilities: null, options: {}, credentials: { api_key: KEY } });
  assert.equal(host.querySelector(".websearch-key").value, "", "the key is not kept in the page");

  kind.value = "searxng"; kind.dispatch("change");
  host.querySelector(".websearch-address").value = "http://127.0.0.1:8888/";
  form.dispatch("submit");
  await settle();
  assert.deepEqual(daemon.sent.engines[1].body, { expected_revision: 0, label: "SearXNG", category: "search", protocol: "searxng", endpoint: "http://127.0.0.1:8888",
    local: true, enabled: true, auth_type: "none", model: null, capabilities: null, options: {} });
  assert.equal(host.querySelector(".websearch-address").value, "", "the next engine starts from an empty address");

  kind.value = "browser"; kind.dispatch("change");
  host.querySelector(".websearch-site").value = "https://www.bing.com";
  form.dispatch("submit");
  await settle();
  assert.equal(daemon.sent.engines[2].body.label, "Browser (bing.com)");
  assert.equal(daemon.sent.engines[2].body.endpoint, "https://www.bing.com");
});

test("each model has a row: search off, only some engines, or as all models, each saved as the daemon keeps it", async () => {
  installFakeDOM();
  const host = document.createElement("div");
  const daemon = fakeDaemon();
  mountWebSearchSettings(host, daemon.actions);
  await settle();
  const rows = () => collect(host, (n) => String(n.className).split(/\s+/).includes("websearch-model"));
  assert.deepEqual(rows().map((row) => [row.dataset.modelKey, textOf(row.children[0])]), [
    ["", "All models"], ["onsite:base3.6:27b", "base3.6:27b · this machine"], ["external:standard-chat", "standard-chat · external"],
    ["onsite:quiet:7b", "onsite:quiet:7b"],
  ], "a model with a setting of its own that is no longer listed keeps a row, so the setting can be taken away");
  const choice = (key) => host.querySelector(`[data-model-key="${key}"]`).querySelector(".websearch-choice");
  assert.equal(choice("").value, "every");
  assert.deepEqual(choice("").children.map((o) => o.value), ["every", "some", "off"]);
  assert.equal(choice("onsite:base3.6:27b").value, "inherit");
  assert.equal(choice("onsite:quiet:7b").value, "off");

  choice("external:standard-chat").value = "off";
  choice("external:standard-chat").dispatch("change");
  await settle();
  assert.deepEqual(daemon.sent.policies.at(-1), { expected_revision: 3, order: ["wiki", "brave"], default: { search: true, engines: null },
    models: { "onsite:quiet:7b": { search: false, engines: null }, "external:standard-chat": { search: false, engines: null } } });
  assert.equal(host.querySelector(".websearch-status").textContent, "Web search saved.");

  choice("onsite:base3.6:27b").value = "some";
  choice("onsite:base3.6:27b").dispatch("change");
  await settle();
  assert.deepEqual(daemon.sent.policies.at(-1).models["onsite:base3.6:27b"], { search: true, engines: ["wiki", "brave"] });
  const boxes = collect(host.querySelector('[data-model-key="onsite:base3.6:27b"]'), (n) => n.tagName === "input" && n.type === "checkbox");
  assert.deepEqual(boxes.map((box) => [box.dataset.engineId, box.checked]), [["wiki", true], ["brave", true]]);
  boxes[1].checked = false;
  boxes[1].dispatch("change");
  await settle();
  assert.deepEqual(daemon.sent.policies.at(-1).models["onsite:base3.6:27b"], { search: true, engines: ["wiki"] });
  assert.equal(daemon.sent.policies.at(-1).expected_revision, 5, "each save is made from the revision the last one returned");

  choice("onsite:quiet:7b").value = "inherit";
  choice("onsite:quiet:7b").dispatch("change");
  await settle();
  assert.equal(daemon.sent.policies.at(-1).models["onsite:quiet:7b"], undefined);
});

test("engines are moved, tested and removed through the daemon, and a removal is confirmed first", async () => {
  installFakeDOM();
  const host = document.createElement("div");
  const daemon = fakeDaemon();
  mountWebSearchSettings(host, daemon.actions);
  await settle();
  const card = (id) => host.querySelector(`[data-engine-id="${id}"]`);
  const moves = collect(card("wiki"), (n) => String(n.className).includes("websearch-move"));
  assert.equal(moves[0].disabled, true, "the first cannot move up");
  assert.equal(moves[0].getAttribute("aria-label"), "Move Wikipedia up");
  moves[1].dispatch("click");
  await settle();
  assert.deepEqual(daemon.sent.policies.at(-1).order, ["brave", "wiki"]);

  card("brave").querySelector(".websearch-test").dispatch("click");
  await settle();
  assert.deepEqual(daemon.sent.tested, [["brave", 1]]);
  assert.match(textOf(card("brave")), /A test search sent to brave answered with 3 results\./);

  card("brave").querySelector(".websearch-remove").dispatch("click");
  assert.match(textOf(card("brave")), /Remove Brave Search\? Models stop searching with it\./);
  assert.deepEqual(daemon.sent.removed, [], "nothing is removed before it is confirmed");
  card("brave").querySelector(".websearch-remove-confirmed").dispatch("click");
  await settle();
  assert.deepEqual(daemon.sent.removed, [["brave", 1]]);
});

test("with no engine the section says no model can search yet; a daemon without the route is said to be unreadable, and nothing else is drawn", async () => {
  installFakeDOM();
  const host = document.createElement("div");
  const daemon = fakeDaemon(documentWith({ engines: [] }));
  mountWebSearchSettings(host, daemon.actions);
  await settle();
  const empty = host.querySelector(".websearch-empty");
  assert.equal(empty.hidden, false);
  assert.match(empty.textContent, /no model can search the web\. Wikipedia needs no key\./);

  const older = document.createElement("div");
  mountWebSearchSettings(older, { ...daemon.actions, load: async () => { throw new Error("no route for GET /v1/web-search"); } });
  await settle();
  assert.match(older.querySelector(".websearch-status").textContent, /Web search settings could not be read: no route for GET \/v1\/web-search/);
  assert.equal(older.querySelector(".websearch-add").hidden, true);
  assert.equal(older.querySelector(".websearch-models").hidden, true);
});

test("the section is read when it is opened, and again each time, so a model added meanwhile is listed", async () => {
  installFakeDOM();
  const section = document.createElement("details");
  const host = document.createElement("div");
  section.append(host);
  const daemon = fakeDaemon();
  mountWebSearchSettings(host, daemon.actions, section);
  await settle();
  assert.equal(daemon.sent.loads, 0, "closed, it asks nothing");
  section.open = true;
  section.dispatch("toggle");
  await settle();
  assert.equal(daemon.sent.loads, 1);
  daemon.set(documentWith({ models: [...documentWith().models, { key: "pool:chat-k2.6", provider: "pool", model: "chat-k2.6", local: false, label: "pool" }] }));
  section.open = false; section.dispatch("toggle");
  section.open = true; section.dispatch("toggle");
  await settle();
  assert.equal(daemon.sent.loads, 2);
  assert.ok(host.querySelector('[data-model-key="pool:chat-k2.6"]'));
});
