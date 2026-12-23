import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";
import { mountModelFolder, mountModelSources } from "../dist/src/model-sources-view.js";
import { readJobs, readListing, removalTarget, secondsLeft, sizeText } from "../dist/src/model-sources.js";
import { mountModelCatalog } from "../dist/src/model-catalog-view.js";

// Resources › Models: one Add with its sources, downloads the daemon runs, and one Remove that says
// which of its two outcomes it will have.
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const text = (node) => [node.textContent ?? "", ...(node.children ?? []).map(text)].join(" ");
const buttons = (root) => root.querySelectorAll("button");
const button = (root, label) => { const found = buttons(root).find((b) => b.textContent === label || b.getAttribute("aria-label") === label); assert.ok(found, `missing button: ${label}`); return found; };

function fakeGateway(over = {}) {
  const calls = [];
  const gateway = {
    calls,
    jobsNow: [],
    jobs: async () => gateway.jobsNow,
    // As the daemon does, a started job is in the list from then on.
    start: async (request) => { calls.push(["start", request]); const job = { jobId: "model-job-1", source: request.source, model: request.name ?? `hf.co/${request.repo}:${request.quant}`, state: "queued", received: 0, total: null, rate: null, error: null, reused: null, finishedAt: null }; gateway.jobsNow = [...gateway.jobsNow, job]; return job; },
    resume: async (id) => { calls.push(["resume", id]); },
    cancel: async (id) => { calls.push(["cancel", id]); return 120_000_000; },
    ollamaCheck: async (name) => { calls.push(["check", name]); return name === "compact2:135m" ? { name, onMachine: true, size: 270_000_000, reachable: true } : { name, onMachine: false, size: 5_200_000_000, reachable: true }; },
    search: async (query, publisher) => { calls.push(["search", query, publisher]); return [{ repo: "unsloth/Base3-8B-GGUF", downloads: 1_234_567, updated: "2026-08-20T12:04:25.000Z", gated: false }]; },
    listing: async (repo) => { calls.push(["listing", repo]); return readListing({ listing: { repo, gated: false, signed_in: false, preferred: "Q4_K_M", projector: null,
      quants: [{ quant: "Q3_K_M", size: 4_100_000_000, files: [{}] }, { quant: "Q4_K_M", size: 5_000_000_000, files: [{}] }, { quant: "Q8_0", size: 8_700_000_000, files: [{}] }, { quant: "BF16", size: 16_000_000_000, files: [{}, {}] }],
      on_machine: { Q8_0: "hub_cache", Q3_K_M: "added" } } }); },
    found: async () => ({ runtimeModels: 3, reachable: true, files: [{ path: "/Users/me/models/Mine-7B-Q5_K_M.gguf", size: 5_100_000_000, where: "folder", model: "mine-7b:Q5_K_M" }] }),
    runtime: async () => ({ reachable: true, runtime: "http://127.0.0.1:11434", models: [
      { name: "base3:8b", size: 5_200_000_000, frees: 5_200_000_000, sharedWith: [], keptFile: null },
      { name: "base3:latest", size: 5_200_000_000, frees: 0, sharedWith: ["base3:8b"], keptFile: null },
      { name: "mine-7b:Q5_K_M", size: 5_100_000_000, frees: 5_100_000_000, sharedWith: [], keptFile: "/Users/me/models/Mine-7B-Q5_K_M.gguf" },
    ] }),
    deleteFromMachine: async (model) => { calls.push(["delete", model]); return { model, freed: 5_200_000_000 }; },
    folder: async () => ({ folder: "/home/me/.mixle-agent/models", chosen: null, defaultFolder: "/home/me/.mixle-agent/models", hubCache: "/home/me/.cache/huggingface/hub", freeBytes: 120_000_000_000, hubToken: gateway.token }),
    setFolder: async (folder) => { calls.push(["folder", folder]); return { folder: folder ?? "/home/me/.mixle-agent/models", chosen: folder, defaultFolder: "/home/me/.mixle-agent/models", hubCache: "", freeBytes: 80_000_000_000, hubToken: gateway.token }; },
    token: null,
    setHubToken: async (token) => { calls.push(["token", token]); gateway.token = token === null ? null : "saved"; return { folder: "/home/me/.mixle-agent/models", chosen: null, defaultFolder: "/home/me/.mixle-agent/models", hubCache: "", freeBytes: 80_000_000_000, hubToken: gateway.token }; },
    ...over,
  };
  return gateway;
}

// A view polls while a download is under way; each test's views stop when the test does.
const mounted = [];
test.afterEach(() => { for (const view of mounted.splice(0)) view.destroy(); });

function mount(gateway, over = {}) {
  const downloads = document.createElement("div");
  const said = [], changed = [], removed = [];
  const view = mountModelSources(downloads, {
    gateway, pollMs: 20, connectService: (slot) => { const form = document.createElement("form"); form.className = "connection-form"; slot.append(form); },
    changed: () => changed.push(true), use: () => true, announce: (message, error) => said.push([message, !!error]),
    removeConnection: async (id, revision) => { removed.push(["connection", id, revision]); }, removeProvider: async (id) => { removed.push(["provider", id]); }, ...over,
  });
  mounted.push(view);
  return { view, downloads, said, changed, removed };
}

test("sizes are written as the publishers write them, and time left follows the rate", () => {
  assert.equal(sizeText(5_027_784_224), "5.0 GB");
  assert.equal(sizeText(16_388_044_064), "16 GB");
  assert.equal(sizeText(105_454_144), "105 MB");
  assert.equal(secondsLeft({ state: "downloading", received: 1_000_000_000, total: 5_000_000_000, rate: 40_000_000 }), 100);
  assert.equal(secondsLeft({ state: "importing", received: 0, total: 10, rate: null }), null);
  assert.deepEqual(readJobs({ jobs: [{ job_id: "a", model: "m", state: "done", source: "ollama" }, { job_id: "b", state: "weird", model: "m", source: "ollama" }] }).map((job) => job.jobId), ["a"]);
});

test("Add offers every source in one list, and a publisher lists its models before anything is typed", async () => {
  installFakeDOM();
  const gateway = fakeGateway();
  const { view } = mount(gateway);
  const slot = document.createElement("div");
  view.open(slot);
  const select = slot.querySelector("select");
  assert.deepEqual(select.children.map((option) => option.textContent), ["Ollama library", "Hugging Face", "Unsloth", "bartowski", "LM Studio community", "Already on this machine", "A service (endpoint)"]);
  assert.equal(select.value, "ollama", "the Ollama library first");
  select.value = "unsloth";
  select.dispatch("change");
  await settle();
  assert.deepEqual(gateway.calls.at(-1), ["search", "", "unsloth"]);
  assert.match(text(slot), /unsloth\/Base3-8B-GGUF/);
  assert.match(text(slot), /1\.2M downloads/);
  assert.equal(localStorage.getItem("imbra.model_add_source"), "unsloth", "the last source is where the next Add opens");
  view.open(slot);
  assert.equal(slot.querySelector(".model-add"), null, "pressing Add again closes it");
  view.open(slot);
  assert.equal(slot.querySelector("select").value, "unsloth");
});

test("a Hugging Face repository opens on the recommended size, with the others folded and what is here already said", async () => {
  installFakeDOM();
  const gateway = fakeGateway();
  const { view, downloads } = mount(gateway);
  const slot = document.createElement("div");
  localStorage.setItem("imbra.model_add_source", "huggingface");
  view.open(slot);
  const input = slot.querySelector("input");
  assert.equal(input.placeholder, "Search GGUF models by name");
  input.value = "base3";
  slot.querySelector("form").dispatch("submit");
  await settle();
  assert.deepEqual(gateway.calls.at(-1), ["search", "base3", null]);
  button(slot, "unsloth/Base3-8B-GGUF").dispatch("click");
  await settle();
  const rows = slot.querySelectorAll(".model-add-quant");
  assert.deepEqual(rows.map((row) => row.children[0].textContent), ["Q4_K_M", "Q3_K_M", "Q8_0", "BF16"], "Q4_K_M first, the rest in size order");
  assert.equal(rows[0].children[1].textContent, "5.0 GB");
  assert.match(text(slot.querySelector(".model-add-more")), /Other sizes \(3\)/);
  assert.equal(rows[1].querySelector("button").textContent, "Added");
  assert.equal(rows[1].querySelector("button").disabled, true);
  assert.equal(rows[2].querySelector("button").textContent, "Add, no download", "the bytes are in the Hugging Face cache");
  assert.equal(rows[3].children[1].textContent, "16 GB · 2 files");
  rows[0].querySelector("button").dispatch("click");
  await settle();
  assert.deepEqual(gateway.calls.find((call) => call[0] === "start"), ["start", { source: "huggingface", repo: "unsloth/Base3-8B-GGUF", quant: "Q4_K_M" }]);
  assert.equal(rows[0].querySelector("button").textContent, "Downloading");
  assert.equal(rows[0].querySelector("button").disabled, true);
  assert.match(text(downloads), /hf\.co\/unsloth\/Base3-8B-GGUF:Q4_K_M/, "its progress is the downloads line, at once");
  // Cancelled from the downloads line, the size can be downloaded again from the same button.
  gateway.jobsNow = [];
  await view.refresh();
  assert.equal(rows[0].querySelector("button").textContent, "Download");
  assert.equal(rows[0].querySelector("button").disabled, false);

});

test("an Ollama library name says its size on the button, or that it is here already, and a press downloads it", async () => {
  installFakeDOM();
  const gateway = fakeGateway();
  const { view } = mount(gateway);
  const slot = document.createElement("div");
  localStorage.setItem("imbra.model_add_source", "ollama");
  view.open(slot);
  const input = slot.querySelector("input");
  const go = slot.querySelector("form").querySelector("button");
  input.value = "compact2:135m";
  input.dispatch("input");
  await wait(560); await settle();
  assert.equal(go.disabled, true);
  assert.match(text(slot), /compact2:135m is already on this machine, in the list below\./);
  input.value = "base3:8b";
  input.dispatch("input");
  await wait(560); await settle();
  assert.equal(go.textContent, "Download 5.2 GB");
  assert.equal(go.disabled, false);
  slot.querySelector("form").dispatch("submit");
  await settle();
  assert.deepEqual(gateway.calls.filter((call) => call[0] === "start"), [["start", { source: "ollama", name: "base3:8b" }]]);
  assert.equal(input.value, "", "ready for the next one");
});

test("already on this machine says there is nothing to add for the runtime's models, and offers files it lacks", async () => {
  installFakeDOM();
  const gateway = fakeGateway();
  const { view } = mount(gateway);
  const slot = document.createElement("div");
  localStorage.setItem("imbra.model_add_source", "machine");
  view.open(slot);
  await settle();
  assert.match(text(slot), /The local runtime's 3 models are listed below; there is nothing to add for them\./);
  assert.match(text(slot), /mine-7b:Q5_K_M/);
  button(slot, "Add").dispatch("click");
  await settle();
  assert.deepEqual(gateway.calls.find((call) => call[0] === "start"), ["start", { source: "file", path: "/Users/me/models/Mine-7B-Q5_K_M.gguf" }]);
  const service = document.createElement("div");
  localStorage.setItem("imbra.model_add_source", "service");
  view.open(service);
  assert.ok(service.querySelector(".connection-form"), "a service is the endpoint form it always was");
  // Saved or cancelled, the form takes itself away, and the dialog closes with it.
  service.querySelector(".model-add-body").replaceChildren();
  await settle();
  assert.equal(service.querySelector(".model-add"), null);
});

test("downloads show progress and a Cancel, survive a reload, and a finished one offers the chat", async () => {
  installFakeDOM();
  const gateway = fakeGateway();
  gateway.jobsNow = readJobs({ jobs: [
    { job_id: "model-job-a", source: "huggingface", model: "hf.co/unsloth/Base3-8B-GGUF:Q4_K_M", state: "downloading", received: 1_200_000_000, total: 5_000_000_000, rate: 38_000_000 },
    { job_id: "model-job-b", source: "ollama", model: "gone:1b", state: "failed", received: 0, total: null, error: "The Ollama library has no model named gone:1b." },
  ] });
  const first = mount(gateway);
  await settle();
  assert.match(text(first.downloads), /Downloading · 1\.2 GB of 5\.0 GB · 38 MB\/s · about 2 minutes left/);
  const bar = first.downloads.querySelector("progress");
  assert.equal(bar.max, 5_000_000_000);
  assert.equal(bar.value, 1_200_000_000);
  assert.match(text(first.downloads), /Not added: The Ollama library has no model named gone:1b\./);
  first.view.destroy();
  // A reload is a new page reading the same jobs from the daemon.
  const second = mount(gateway);
  await settle();
  assert.match(text(second.downloads), /1\.2 GB of 5\.0 GB/);
  button(second.downloads, "Cancel").dispatch("click");
  await settle();
  assert.deepEqual(gateway.calls.filter((call) => call[0] === "cancel"), [["cancel", "model-job-a"]]);
  button(second.downloads, "Retry").dispatch("click");
  await settle();
  assert.deepEqual(gateway.calls.filter((call) => call[0] === "resume"), [["resume", "model-job-b"]]);
  // It finishes while the page watches: the directory is read again, and the chat is offered.
  gateway.jobsNow = readJobs({ jobs: [{ job_id: "model-job-a", source: "huggingface", model: "hf.co/unsloth/Base3-8B-GGUF:Q4_K_M", state: "done", received: 0, total: null, finished_at: new Date().toISOString() }] });
  await wait(60); await settle();
  assert.equal(second.changed.length, 1);
  assert.match(text(second.downloads), /Added/);
  assert.ok(button(second.downloads, "Use in chat"));
  button(second.downloads, "Dismiss").dispatch("click");
  assert.equal(second.downloads.querySelectorAll(".model-job").length, 0);
  second.view.destroy();
});

test("Remove spells out both outcomes when a row has both, and does only the one chosen", async () => {
  installFakeDOM();
  const gateway = fakeGateway();
  const { view, removed, said, changed } = mount(gateway);
  const slot = document.createElement("div");
  view.removal(slot, { label: "base3:8b", runtime: "base3:8b", connection: { id: "saved-base", revision: 2, label: "Base on this machine" }, provider: null });
  await settle();
  const choices = slot.querySelectorAll(".model-remove-choice");
  assert.equal(choices.length, 2);
  assert.match(text(choices[0]), /Stop using it here.*Removes the saved connection “Base on this machine”\. Nothing is deleted from this machine or the service\./s);
  assert.match(text(choices[1]), /Delete it from this machine.*The local runtime deletes it, freeing about 5\.2 GB\./s);
  const confirm = slot.querySelector(".model-remove-confirm");
  assert.equal(confirm.textContent, "Stop using it", "the outcome that deletes nothing is the one chosen first");
  assert.equal(document.activeElement, choices[0].querySelector("input"), "focus is on the choice, not on a button an Enter would press");
  const radio = choices[1].querySelector("input");
  radio.checked = true;
  radio.dispatch("change");
  assert.equal(confirm.textContent, "Delete, freeing 5.2 GB");
  confirm.dispatch("click");
  await settle();
  assert.deepEqual(gateway.calls.filter((call) => call[0] === "delete"), [["delete", "base3:8b"]]);
  assert.deepEqual(removed, [], "the saved connection is kept");
  assert.deepEqual(said, [["Deleted base3:8b; 5.2 GB freed.", false]]);
  assert.equal(changed.length, 1);
  assert.equal(slot.children.length, 0);
});

test("a single outcome is one sentence and one button, and a shared or found file is said so", async () => {
  installFakeDOM();
  const gateway = fakeGateway();
  const { view, removed } = mount(gateway);
  const saved = document.createElement("div");
  view.removal(saved, { label: "Remote model", runtime: null, connection: { id: "remote", revision: 4, label: "Remote model" }, provider: null });
  assert.equal(saved.querySelectorAll("input").length, 0);
  button(saved, "Stop using it").dispatch("click");
  await settle();
  assert.deepEqual(removed, [["connection", "remote", 4]]);
  assert.deepEqual(gateway.calls.filter((call) => call[0] === "delete"), [], "nothing deleted");
  const shared = document.createElement("div");
  view.removal(shared, { label: "base3:latest", runtime: "base3:latest", connection: null, provider: null });
  await settle();
  assert.match(text(shared), /frees nothing: base3:8b uses the same files/);
  assert.equal(document.activeElement.textContent, "Cancel", "a lone deletion is not one Enter away");
  assert.equal(shared.querySelector(".model-remove-confirm").textContent, "Delete from this machine");
  const found = document.createElement("div");
  view.removal(found, { label: "mine-7b:Q5_K_M", runtime: "mine-7b:Q5_K_M", connection: null, provider: null });
  await settle();
  assert.match(text(found), /The file it was added from stays where it is: \/Users\/me\/models\/Mine-7B-Q5_K_M\.gguf/);
  button(found, "Cancel").dispatch("click");
  assert.equal(found.children.length, 0);
});

test("which removals a directory row allows follows the sources that listed it", () => {
  const row = (origin, over = {}) => ({ catalog_id: `${origin}-x`, label: "x", model: "x", origin, source: { kind: origin, id: "x", revision: null, path: null }, protocol: null, local: true, roles: ["text"],
    capabilities: { input_modalities: [], output_modalities: [], tools: null, embeddings: null, context_window: null, basis: "unknown" }, readiness: { state: "available", basis: "", summary: "" },
    available_actions: [], editable_connection: null, related_catalog_ids: [], ...over });
  assert.deepEqual(removalTarget(row("local_runtime"), []), { label: "x", runtime: "x", connection: null, provider: null });
  assert.equal(removalTarget(row("model_roster"), []), null, "a roster entry is removed where it is declared");
  const saved = row("managed_connection", { label: "Saved", editable_connection: { connection_id: "c1", revision: 3 } });
  assert.deepEqual(removalTarget(saved, [saved, row("local_runtime")]), { label: "Saved", runtime: "x", connection: { id: "c1", revision: 3, label: "Saved" }, provider: null });
  assert.deepEqual(removalTarget(row("configured_provider"), [], [{ source_provider_id: "custom", model: "x", removable: true }]).provider, { id: "custom", label: "custom" });
  assert.equal(removalTarget(row("configured_provider"), [], [{ source_provider_id: "env-only", model: "x", removable: false }]), null, "one from the environment is removed there");
});

test("the directory draws Remove on the rows that can be removed, in the row", async () => {
  installFakeDOM();
  const root = document.createElement("section");
  const entry = (id, origin, actions = []) => ({ catalog_id: id, label: id, model: id, origin, source: { kind: origin, id, revision: null, path: null }, protocol: null, local: true, roles: ["text"],
    capabilities: { input_modalities: ["text"], output_modalities: ["text"], tools: null, embeddings: null, context_window: null, basis: "runtime_reported" }, readiness: { state: "available", basis: "", summary: "" },
    available_actions: actions, editable_connection: null, related_catalog_ids: [] });
  const asked = [];
  const view = mountModelCatalog(root, {
    list: async () => ({ schema_version: "1.0.0", models: [entry("base3:8b", "local_runtime", [{ operation: "chat", selection: { model: "base3:8b" } }]), entry("roster-thing", "model_roster", [{ operation: "chat", selection: { model: "roster-thing" } }]),
      entry("chat-k3", "configured_provider", [{ operation: "chat", selection: { model: "chat-k3" } }])], sources: [] }),
    add() {}, manage() {}, use() {}, changed() {}, chatAvailable: () => true,
    removable: (model) => model.origin === "local_runtime", remove: (model, members, slot) => asked.push([model.catalog_id, slot.className]),
  });
  await settle();
  assert.ok(view.downloads, "a place for downloads under the heading");
  const rows = root.querySelectorAll(".model-directory-row");
  const removes = rows.map((row) => row.querySelectorAll("button").some((b) => b.textContent === "Remove"));
  assert.deepEqual(removes, [true, false, false]);
  // One set in a configuration or the daemon's environment says why it has no Remove; a roster entry says nothing.
  const fixed = rows.map((row) => row.querySelector(".model-directory-fixed"));
  assert.equal(fixed[0], null);
  assert.equal(fixed[1], null);
  assert.equal(fixed[2].textContent, "Set outside the app");
  assert.match(fixed[2].title, /Remove it there/);
  button(rows[0], "Remove").dispatch("click");
  assert.deepEqual(asked, [["base3:8b", "model-directory-editor"]]);
});

test("the models folder is a setting, with the default one step back", async () => {
  installFakeDOM();
  const gateway = fakeGateway();
  const host = document.createElement("div");
  mountModelFolder(host, gateway);
  await settle();
  const input = host.querySelector("input");
  assert.equal(input.value, "/home/me/.mixle-agent/models");
  assert.match(text(host), /120 GB free there\./);
  const reset = button(host, "Use the default");
  assert.equal(reset.hidden, true, "nothing to go back to");
  input.value = "/Volumes/Models";
  host.querySelector("form").dispatch("submit");
  await settle();
  assert.deepEqual(gateway.calls.at(-1), ["folder", "/Volumes/Models"]);
  assert.equal(reset.hidden, false);
  assert.match(text(host), /Saved\./);
  reset.dispatch("click");
  await settle();
  assert.deepEqual(gateway.calls.at(-1), ["folder", null]);
});

test("a gated repository says what to do in one sentence, linking its page and the token setting, and opens once a token is saved", async () => {
  installFakeDOM();
  let signedIn = false;
  const gateway = fakeGateway({
    listing: async (repo) => { gateway.calls.push(["listing", repo]); return readListing({ listing: { repo, gated: true, signed_in: signedIn, preferred: "Q4_K_M", projector: null,
      quants: [{ quant: "Q4_K_M", size: 2_500_000_000, files: [{}] }], on_machine: {} } }); },
  });
  let opened = 0;
  const { view } = mount(gateway, { openTokenSetting: () => { opened += 1; } });
  const slot = document.createElement("div");
  localStorage.setItem("imbra.model_add_source", "huggingface");
  view.open(slot);
  slot.querySelector("input").value = "small";
  slot.querySelector("form").dispatch("submit");
  await settle();
  button(slot, "unsloth/Base3-8B-GGUF").dispatch("click");
  await settle();
  const download = slot.querySelector(".model-add-quant").querySelector("button");
  assert.equal(download.disabled, true, "nothing to download without a token");
  const sentence = slot.querySelector(".model-add-gated");
  assert.equal(text(sentence).replace(/\s+/g, " ").trim(),
    "This repository is gated: accept its terms on its Hugging Face page , then save a Hugging Face token in Settings › Credentials .");
  const page = sentence.querySelector("a");
  assert.equal(page.href, "https://huggingface.co/unsloth/Base3-8B-GGUF");
  assert.equal(page.target, "_blank");
  assert.match(page.rel, /noopener/);
  button(sentence, "Settings › Credentials").dispatch("click");
  assert.equal(opened, 1, "the sentence takes the person to the token field");
  // Saved there: the open repository is read again, and its size can be downloaded.
  signedIn = true;
  view.hubTokenChanged();
  await settle();
  assert.equal(gateway.calls.filter((call) => call[0] === "listing").length, 2);
  assert.equal(slot.querySelector(".model-add-quant").querySelector("button").disabled, false);
  assert.equal(slot.querySelector(".model-add-gated"), null);
});

test("in the desktop app the dialog's links to the web open in the person's browser, and in a browser they are new tabs", async () => {
  installFakeDOM();
  const invoked = [];
  globalThis.__TAURI__ = { core: { invoke: async (command, args) => { invoked.push([command, args]); } } };
  try {
    const { view } = mount(fakeGateway());
    const slot = document.createElement("div");
    localStorage.setItem("imbra.model_add_source", "ollama");
    view.open(slot);
    const library = slot.querySelector("a");
    assert.equal(library.textContent, "Browse the Ollama library");
    let prevented = false;
    library.dispatch("click", { preventDefault: () => { prevented = true; } });
    assert.deepEqual(invoked, [["open_in_browser", { url: "https://ollama.com/library" }]]);
    assert.equal(prevented, true, "the window itself goes nowhere");
  } finally {
    delete globalThis.__TAURI__;
  }
  const { view } = mount(fakeGateway());
  const slot = document.createElement("div");
  view.open(slot);
  const library = slot.querySelector("a");
  let prevented = false;
  library.dispatch("click", { preventDefault: () => { prevented = true; } });
  assert.equal(prevented, false, "a browser opens it itself");
  assert.equal(library.target, "_blank");
  assert.equal(invoked.length, 1);
});

test("a download the chat started is listed here without this page having started it", async () => {
  installFakeDOM();
  const gateway = fakeGateway();
  const { downloads } = mount(gateway, { idleMs: 20 });
  await settle();
  assert.equal(downloads.querySelectorAll(".model-job").length, 0);
  gateway.jobsNow = readJobs({ jobs: [{ job_id: "model-job-chat", source: "ollama", model: "base3-vl:8b", state: "downloading", received: 1_000_000_000, total: 6_100_000_000, rate: null, via: "chat" }] });
  await wait(60); await settle();
  assert.match(text(downloads), /base3-vl:8b/);
  assert.ok(button(downloads, "Cancel"), "and can be cancelled here");
});

test("the Hugging Face token is typed once in Settings, never shown again, and removed with one press", async () => {
  installFakeDOM();
  const gateway = fakeGateway();
  const host = document.createElement("div");
  let told = 0;
  mountModelFolder(host, gateway, () => { told += 1; });
  await settle();
  const field = host.querySelectorAll("input").find((each) => each.name === "hf-token");
  assert.equal(field.type, "password");
  assert.match(text(host), /Only gated repositories need one\. It is sent to huggingface\.co and nowhere else\./);
  const remove = button(host, "Remove");
  assert.equal(remove.hidden, true, "nothing saved to remove");
  const form = host.querySelectorAll("form").find((each) => each.className.includes("model-hub-token"));
  form.dispatch("submit");
  assert.deepEqual(gateway.calls.filter((call) => call[0] === "token"), [], "an empty field saves nothing");
  field.value = "  hf_abcdefghijklmnop  ";
  form.dispatch("submit");
  await settle();
  assert.deepEqual(gateway.calls.filter((call) => call[0] === "token"), [["token", "hf_abcdefghijklmnop"]]);
  assert.equal(field.value, "", "out of the page once the daemon has it");
  assert.match(text(host), /A token is saved\./);
  assert.doesNotMatch(text(host), /hf_abcdefghijklmnop/);
  assert.equal(remove.hidden, false);
  assert.equal(told, 1, "an open Add dialog reads its repositories again");
  remove.dispatch("click");
  await settle();
  assert.deepEqual(gateway.calls.filter((call) => call[0] === "token").at(-1), ["token", null]);
  assert.equal(remove.hidden, true);
  assert.equal(told, 2);
  const environment = document.createElement("div");
  mountModelFolder(environment, fakeGateway({ token: "environment" }));
  await settle();
  assert.match(text(environment), /The daemon's HF_TOKEN is used until one is saved here\./);
});
