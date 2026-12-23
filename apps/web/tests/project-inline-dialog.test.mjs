import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";
import { answerProjectQuestion, projectNodes as nodes } from "./project-question-fixture.mjs";
installFakeDOM();
const events = new EventTarget();
globalThis.window = events;
globalThis.prompt = () => { throw new Error("Native browser prompts are unavailable"); };
const { projectPanel } = await import("../dist/src/panel-project.js");
const { conversationScope, indexKey, projectKey, readIndex, emptyProject, exportProject } = await import("../dist/src/project-store.js");
const allText = (body) => nodes(body).map((n) => n.textContent).join(" ");
const button = (body, text) => nodes(body).find((n) => n.tagName === "button" && n.textContent === text);
const dialog = (body) => nodes(body).find((n) => n.getAttribute?.("role") === "dialog");
const CONVERSATION = "conv-inline";
const SCOPE = conversationScope("inline", CONVERSATION);
const mount = (extra = {}, conversationId = CONVERSATION) => {
  const requested = [];
  let params = {
    conversationId,
    project: {
      workspace: "inline", principalID: "me", modalities: [], view: { tasks: [], budget: [], principals: [], team: [] },
      request: (text) => { requested.push(text); return true; },
      ...extra,
    },
  };
  const body = document.createElement("div");
  const handle = projectPanel.mount(body, { instanceID: "local", get params() { return params; }, run: null,
    bus: { publish() {}, subscribe() { return () => {}; }, selection: null }, setParams(p) { params = p; }, reveal() {} });
  return { body, handle, requested };
};
const stored = () => { const entry = readIndex(localStorage.getItem(indexKey(SCOPE)))[0]; return JSON.parse(localStorage.getItem(projectKey(SCOPE, entry.projectID))); };

test("the workspace editor supports a local project before a conversation exists without mixing scopes", () => {
  localStorage.clear();let attachments=0,submissions=0;
  const opened=mount({attachProject:()=>attachments++,submit:async()=>{submissions++;return {ok:true,why:""};}},null);
  assert.equal(localStorage.length,0);
  button(opened.body,"new").dispatch("click");answerProjectQuestion(opened.body,"Workspace study");
  assert.equal(readIndex(localStorage.getItem(indexKey("inline")))[0].name,"Workspace study");
  assert.equal(readIndex(localStorage.getItem(indexKey(SCOPE))).length,0);
  assert.equal(attachments,0);assert.equal(submissions,0);opened.handle.destroy();
  const reopened=mount({},null);assert.match(reopened.handle.subtitle(),/Workspace study/);reopened.handle.destroy();
  const conversation=mount();assert.doesNotMatch(conversation.handle.subtitle(),/Workspace study/);conversation.handle.destroy();
});

test("native-compatible New validates, creates a stored local draft and keeps submission separate", () => {
  localStorage.clear(); let submitted = 0;
  const { body, handle } = mount({ submit: async () => { submitted++; return { ok: true, why: "" }; } });
  const opener = button(body, "new"); opener.dispatch("click");
  assert.equal(dialog(body).getAttribute("aria-modal"), "false");
  const { field } = answerProjectQuestion(body, "   ");
  assert.equal(field.getAttribute("aria-invalid"), "true"); assert.equal(document.activeElement, field);
  assert.equal(localStorage.length, 0);
  answerProjectQuestion(body, "  Seismic study  ");
  assert.equal(stored().name, "Seismic study"); assert.equal(submitted, 0);
  assert.equal(dialog(body), undefined); assert.equal(document.activeElement, opener);
  assert.match(allText(body), /local draft.*No work was dispatched/);
  handle.destroy();
  const reopened = mount(); assert.match(reopened.handle.subtitle(), /Seismic study/); reopened.handle.destroy();
});

test("Cancel and Escape leave storage untouched and restore the opener", () => {
  localStorage.clear(); const { body, handle } = mount(); const opener = button(body, "new");
  opener.dispatch("click"); button(dialog(body), "Cancel").dispatch("click");
  assert.equal(document.activeElement, opener); assert.equal(localStorage.length, 0);
  opener.dispatch("click"); let stopped = false;
  dialog(body).dispatch("keydown", { key: "Escape", stopPropagation() { stopped = true; } });
  assert.equal(stopped, true); assert.equal(dialog(body), undefined); assert.equal(localStorage.length, 0);
  handle.destroy();
});

test("unavailable actions are disabled with a visible reason, and rename stores the new name", () => {
  // No composer to put an export in, on purpose — the case the default `mount()` request doesn't cover.
  localStorage.clear(); const { body, handle } = mount({ request: undefined });
  for (const name of ["rename", "archive", "export"]) {
    assert.equal(button(body, name).disabled, true); assert.ok(button(body, name).getAttribute("aria-describedby"));
  }
  assert.match(allText(body), /Choose or create a project/);
  button(body, "new").dispatch("click"); answerProjectQuestion(body, "Original");
  assert.equal(button(body, "rename").disabled, false);
  assert.equal(button(body, "export").disabled, true); assert.match(allText(body), /no composer connection/);
  button(body, "rename").dispatch("click"); answerProjectQuestion(body, "Renamed");
  assert.equal(stored().name, "Renamed"); handle.destroy();
});

test("storage refusal stays visible and never claims the local project was saved", () => {
  localStorage.clear(); const original = localStorage.setItem;
  localStorage.setItem = () => { throw new Error("quota"); };
  const { body, handle } = mount();
  try {
    button(body, "new").dispatch("click"); answerProjectQuestion(body, "Unsaved draft");
    assert.match(allText(body), /refused to save/); assert.match(handle.subtitle(), /Unsaved draft/);
    assert.doesNotMatch(allText(body), /created as a local draft/);
  } finally { localStorage.setItem = original; handle.destroy(); }
});

test("Import keeps malformed text editable and imports a valid draft without native prompts", () => {
  localStorage.clear(); const { body, handle } = mount();
  button(body, "import").dispatch("click"); const { field } = answerProjectQuestion(body, "{bad");
  assert.equal(field.value, "{bad"); assert.match(allText(body), /not a project this workspace can read/);
  answerProjectQuestion(body, exportProject(emptyProject("Imported", "2026-09-13T00:00:00Z")));
  assert.equal(stored().name, "Imported"); handle.destroy();
});

test("asking for a draft fills the real composer instead of opening a review dialog", () => {
  /*
   * The real chat is the one place drafting is reviewed and sent now — this panel has no chat of its
   * own any more. Asking from a field calls `input.request`, which `app.ts` wires to the actual
   * composer; what happens after that (the tool schema, the model's reply, applying a validated call)
   * is `conversation-project.ts`'s job, tested there, not this panel's.
   */
  localStorage.clear();
  const { body, handle, requested } = mount();
  button(body, "new").dispatch("click"); answerProjectQuestion(body, "Study");
  const specTab = nodes(body).find((n) => n.getAttribute?.("role") === "tab" && n.textContent === "spec");
  for (const handler of specTab.listeners.get("click") ?? []) handler({});
  button(body, "ask for a draft").dispatch("click");
  assert.equal(dialog(body), undefined, "asking for a draft opened a review dialog");
  assert.equal(requested.length, 1, "the request never reached the composer");
  assert.ok(requested[0].length > 0, "an empty request was put in the composer");
  handle.destroy();
});
