import assert from "node:assert/strict";
import test from "node:test";
import { WorkbenchApp } from "../dist/src/app.js";
import { applyCompletion, candidatesFrom } from "../dist/src/completion.js";
import { EMPTY } from "../dist/src/completion-view.js";
import { installFakeDOM } from "./dom-fixture.mjs";

function composer(mode) {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("main");
  const form = new FakeElement("form");
  form.id = "messenger-composer";
  const input = new FakeElement("textarea");
  input.id = "messenger-input";
  input.maxLength = 4000;
  const hint = new FakeElement("p");
  hint.id = "messenger-hint";
  const box = new FakeElement("div");
  box.id = "completion-box";
  box.hidden = true;
  form.append(input, hint, box);
  root.append(form);
  const app = Object.create(WorkbenchApp.prototype);
  app.root = root;
  app.experienceMode = mode;
  app.completion = EMPTY;
  app.attachments = [];
  app.addressable = candidatesFrom({
    agents: [{ id: "researcher", name: "researcher", description: "Reviews evidence" }],
    localModels: [{ name: "local-test", sizeBytes: 1024 }],
    remoteModels: [],
  });
  app.roster = () => [];
  app.handlePlanLine = () => false;
  // No plan is open, so only `plan:` would read as an edit; the hint asks this while typing.
  app.openProject = () => null;
  let routes = 0;
  app.showRoute = () => { routes += 1; };
  const notices = [];
  app.announce = (text) => notices.push(text);
  app.submitProblem = () => assert.fail("An unknown participant must not fall through to the default model");
  // An accidental submit is a failure even if a disconnected runtime would later refuse it.
  form.dispatchEvent = () => assert.fail("Choosing or dismissing a mention must not submit");
  app.bindComposer();
  const type = (value) => {
    input.value = value;
    input.setSelectionRange(value.length, value.length);
    input.dispatch("input");
  };
  const key = (value, extra = {}) => {
    let prevented = false;
    input.dispatch("keydown", {
      key: value, preventDefault() { prevented = true; }, ...extra,
    });
    return prevented;
  };
  return { app, input, box, form, notices, type, key, routes: () => routes };
}

for (const mode of ["simple", "expert"]) {
  test(`${mode}: unavailable mentions keep the draft and never run the default model`, () => {
    const { app, input, form, notices, type } = composer(mode);
    for (const candidates of [[], app.addressable]) {
      app.addressable = candidates;
      type("@missing-model Review these results");
      form.dispatch("submit");
      assert.equal(input.value, "@missing-model Review these results");
      assert.match(notices.at(-1), /Choose a name from the @ menu/);
      assert.equal(input.focused, true);
    }
  });

  test(`${mode}: a mention typed before discovery opens when model metadata arrives`, () => {
    const { app, input, box, type, key } = composer(mode);
    app.addressable = [];
    type("Please ask @Geo");
    assert.equal(box.hidden, true);
    app.state = { session: { extensions: {
      "imbra.app:credentials": [{ provider: "provider-a", default_model: "GeoLens-VL", configured: true, local: false }],
    } } };
    app.refreshAddressable();
    assert.equal(box.hidden, false);
    assert.equal(input.getAttribute("aria-expanded"), "true");
    assert.equal(app.completion.candidates[0].displayName, "GeoLens-VL");
    assert.equal(key("Enter"), true);
    assert.equal(input.value, "Please ask @GeoLens-VL ");
    assert.equal(box.hidden, true);
    app.refreshAddressable();
    assert.equal(box.hidden, true, "a completed selection stays closed");
  });

  test(`${mode}: late inventory does not reopen a dismissed or abandoned mention`, () => {
    for (const abandon of ["Escape", "blur", "move caret"]) {
      const { app, input, box, type, key } = composer(mode);
      app.addressable = [];
      type("@Geo");
      if (abandon === "Escape") assert.equal(key("Escape"), true);
      else if (abandon === "blur") input.dispatch("blur");
      else input.setSelectionRange(0, 0);
      app.state = { session: { extensions: {
        "imbra.app:credentials": [{ provider: "provider-a", default_model: "GeoLens-VL", configured: true }],
      } } };
      app.refreshAddressable();
      assert.equal(box.hidden, true, abandon);
      assert.equal(input.value, "@Geo", abandon);
    }
  });

  test(`${mode}: live participant refresh preserves the highlighted person and respects Escape`, () => {
    const { app, box, type, key } = composer(mode);
    let participants = app.addressable;
    app.durableChat = { enabled: () => true, candidates: () => participants };
    type("@");
    key("ArrowDown");
    const chosen = app.completion.candidates[app.completion.active];
    app.refreshAddressable();
    assert.equal(app.completion.candidates[app.completion.active].id, chosen.id);
    participants = [...participants, { id: "analyst", displayName: "Analyst", kind: "agent", source: "workspace", detail: "In this conversation" }];
    app.refreshAddressable();
    assert.ok(app.completion.candidates.some((candidate) => candidate.id === "analyst"));
    assert.equal(app.completion.candidates[app.completion.active].id, chosen.id);
    assert.equal(key("Escape"), true);
    participants = participants.slice(1);
    app.refreshAddressable();
    assert.equal(box.hidden, true);
  });

  test(`${mode}: @ opens the composer picker, filters, and Enter selects without sending`, () => {
    const { app, input, box, type, key, routes } = composer(mode);
    type("@");
    assert.equal(box.hidden, false);
    assert.equal(input.getAttribute("aria-expanded"), "true");
    assert.ok(box.querySelectorAll("[data-index]").length > 1);
    assert.equal(key("ArrowDown"), true);
    assert.equal(app.completion.active, 1);
    assert.equal(input.getAttribute("aria-activedescendant"), "completion-1");
    type("@rese");
    assert.equal(app.completion.candidates.length, 1);
    assert.equal(app.completion.candidates[0].id, "researcher");
    const before = routes();
    assert.equal(key("Enter"), true);
    assert.equal(input.value, "@researcher ");
    assert.equal(input.selectionStart, input.value.length);
    assert.equal(input.focused, true);
    assert.equal(box.hidden, true);
    assert.equal(input.getAttribute("aria-expanded"), "false");
    assert.equal(input.getAttribute("aria-activedescendant"), null);
    assert.equal(routes(), before + 1);
  });

  test(`${mode}: Escape preserves the draft; email, finished mentions, and no match close the picker`, () => {
    const { input, box, type, key } = composer(mode);
    type("Please ask @rese");
    assert.equal(box.hidden, false);
    assert.equal(key("Escape"), true);
    assert.equal(input.value, "Please ask @rese");
    assert.equal(box.hidden, true);
    for (const text of ["contact@example.org", "@researcher review this", "@missing-name"]) {
      type("@");
      assert.equal(box.hidden, false);
      type(text);
      assert.equal(box.hidden, true, text);
      assert.equal(input.getAttribute("aria-expanded"), "false");
    }
  });
}

test("an IME Enter commits composition without choosing a mention or sending", () => {
  const { input, box, type, key } = composer("simple");
  type("@rese");
  assert.equal(key("Enter", { isComposing: true }), false);
  assert.equal(input.value, "@rese");
  assert.equal(box.hidden, false);
  assert.equal(key("Tab"), true);
  assert.equal(input.value, "@researcher ");
  assert.equal(box.hidden, true);
});

for (const [platform, modifier] of [["MacIntel", "metaKey"], ["Win32", "ctrlKey"]]) {
  test(`${platform}: the send shortcut changes live and keeps composition, new lines and completions intact`, () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", { value: { platform }, configurable: true });
    try {
      const { app, input, form, type, key } = composer("simple");
      let sent = 0;
      form.dispatchEvent = event => { assert.equal(event.type, "submit"); sent++; return true; };
      type("First line");
      assert.equal(key("Enter"), true);
      assert.equal(key("Enter", { shiftKey: true }), false);
      assert.equal(sent, 1);
      app.workspaceLayout = { sendShortcut: "modifier" };
      const shortcut = { [modifier]: true };
      assert.equal(key("Enter"), false, "plain Enter is a new line");
      assert.equal(key("Enter", { [modifier === "ctrlKey" ? "metaKey" : "ctrlKey"]: true }), false);
      for (const extra of [{ shiftKey: true }, { altKey: true }, { isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }]) {
        assert.equal(key("Enter", { ...shortcut, ...extra }), false);
      }
      type("@rese");
      assert.equal(key("Enter"), true);
      assert.equal(input.value, "@researcher ");
      assert.equal(sent, 1);
      assert.equal(key("Enter", shortcut), true);
      assert.equal(sent, 2);
    } finally {
      if (previous) Object.defineProperty(globalThis, "navigator", previous);
      else delete globalThis.navigator;
    }
  });
}

// A selection must leave the caret ready for the request, including mid-sentence edits.
test("mention selection separates the following request without duplicating whitespace", () => {
  const candidate = { id: "researcher", displayName: "researcher", kind: "agent" };
  for (const [text, expected, caret] of [
    ["@rese", "@researcher ", 12],
    ["@rese check results", "@researcher check results", 12],
    ["@rese\ncheck results", "@researcher\ncheck results", 12],
    ["@rese, check results", "@researcher , check results", 12],
  ]) {
    const completion = applyCompletion(text, { start: 0, query: "rese" }, candidate);
    assert.deepEqual(completion, { text: expected, caret });
    const continued = completion.text.slice(0, completion.caret) + "Compare " + completion.text.slice(completion.caret);
    assert.ok(continued.startsWith("@researcher ") || continued.startsWith("@researcher\n"));
  }
});

test("composer grows for multiline text, caps its height and shrinks without changing the draft", () => {
  const { input, type } = composer("simple");
  input.scrollHeight = 900; type("A long draft"); assert.equal(input.style.height, "140px"); assert.equal(input.value, "A long draft");
  input.scrollHeight = 82; type("Two lines\nof text"); assert.equal(input.style.height, "82px");
  input.scrollHeight = 20; type(""); assert.equal(input.style.height, "44px");
});

/*
 * Found in the sandbox, 2026-09-30: "@" listed base2.5-coder:1.5b twice, once as its saved connection (which
 * would have gone into the message as "@connection/…/1"), each under the directory's sentence about how its
 * readiness was known. One entry a model, named as a person types it, in the model picker's words.
 */
test("a model reached two ways is one @ entry, named by its own name, in the picker's words", async () => {
  const { readModelCatalog } = await import("../dist/src/model-catalog.js");
  const { app } = composer("simple");
  const base = { protocol: "openai", local: true, roles: ["text"], editable_connection: null, related_catalog_ids: [],
    capabilities: { input_modalities: ["text"], output_modalities: ["text"], tools: true, embeddings: false, context_window: null, basis: "runtime_reported" },
    readiness: { state: "available", basis: "runtime_discovery", summary: "Listed by the local runtime in the last workbench observation. Capabilities are runtime reports, not an inference test." } };
  app.modelCatalog = readModelCatalog({ schema_version: "1.0.0", sources: [], models: [
    { ...base, catalog_id: "runtime/coder", label: "base2.5-coder:1.5b", model: "base2.5-coder:1.5b", origin: "local_runtime", source: { kind: "local_runtime", id: "coder", revision: null, path: null },
      related_catalog_ids: ["saved/coder"], available_actions: [{ operation: "chat", selection: { model: "base2.5-coder:1.5b" } }] },
    { ...base, catalog_id: "saved/coder", label: "base2.5-coder:1.5b", model: "base2.5-coder:1.5b", origin: "managed_connection", source: { kind: "managed_connection", id: "c1", revision: 1, path: null },
      related_catalog_ids: ["runtime/coder"], editable_connection: { connection_id: "c1", revision: 1 },
      available_actions: [{ operation: "chat", selection: { model_connection_id: "c1", model_connection_revision: 1 } }] },
    { ...base, catalog_id: "runtime/vl", label: "base2.5-vl:7b", model: "base2.5-vl:7b", origin: "local_runtime", source: { kind: "local_runtime", id: "vl", revision: null, path: null },
      capabilities: { ...base.capabilities, input_modalities: ["text", "image"] }, available_actions: [{ operation: "chat", selection: { model: "base2.5-vl:7b" } }] },
  ] });
  app.state = { session: { extensions: {} } };
  app.refreshAddressable();
  const models = app.addressable.filter((c) => c.kind === "model" && c.displayName.startsWith("base"));
  assert.deepEqual(models.map((c) => [c.mention, c.detail]), [
    ["base2.5-coder:1.5b", "on this machine, free"],
    ["base2.5-vl:7b", "on this machine, free, can see"],
  ]);
});

/*
 * Found on live, 2026-09-30: the model picker said "Configured provider; answered a check at
 * 2026-09-28T05:13:53.696Z, leaves this machine" beside a remote model, and no model it drew from the
 * directory "can see", its capabilities being left empty.
 */
test("the model picker says what a directory model costs and can do, not how its readiness was known", async () => {
  const { readModelCatalog } = await import("../dist/src/model-catalog.js");
  const { asideFor } = await import("../dist/src/routing-line.js");
  const { app } = composer("simple");
  const model = (id, local, inputs, state, summary) => ({ catalog_id: id, label: id, model: id, origin: local ? "local_runtime" : "configured_provider",
    source: { kind: local ? "local_runtime" : "configured_provider", id, revision: null, path: null }, protocol: "openai", local, roles: ["text"], editable_connection: null, related_catalog_ids: [],
    capabilities: { input_modalities: inputs, output_modalities: ["text"], tools: true, embeddings: false, context_window: null, basis: "declared" },
    readiness: { state, basis: "check", summary }, available_actions: [{ operation: "chat", selection: { model: id } }] });
  app.modelCatalog = readModelCatalog({ schema_version: "1.0.0", sources: [], models: [
    model("standard-flash", false, ["text"], "available", "Configured provider; answered a check at 2026-09-28T05:13:53.696Z."),
    model("GeoLens-VL", false, ["text", "image"], "available", "Configured provider; answered a check at 2026-09-28T05:13:54.320Z."),
    model("base3.8:27b-mlx", true, ["text", "image"], "available", "Listed by the local runtime."),
    model("down-model", false, ["text"], "unavailable", "did not answer a check"),
  ] });
  const said = Object.fromEntries(app.routeCandidates().filter((c) => c.where !== "chosen-for-you").map((c) => [c.name, asideFor(c)]));
  assert.equal(said["standard-flash"], "billed, leaves this machine");
  assert.equal(said["GeoLens-VL"], "billed, leaves this machine, can see");
  assert.equal(said["base3.8:27b-mlx"], "on this machine, free, can see");
  assert.equal(said["down-model"], "Unavailable, leaves this machine");
});

test("settings commands preempt skill suggestions and keep the draft for review", () => {
  const {app, type, input, form} = composer("simple");
  const shown = [];
  app.reviewSecurity = (intent, draft) => { assert.equal(draft,input); shown.push(intent.setting); };
  app.skillComposer = { update() { assert.fail("settings commands are not skills"); }, close() {} };
  for (const text of ["/permissions","/sandbox","/model","/folder"]) {
    type(text);
    form.dispatch("submit");
    assert.equal(input.value,text);
  }
  assert.deepEqual(shown,["approval","environment","model","folder"]);
});
