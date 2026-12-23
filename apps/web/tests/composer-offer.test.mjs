import { answerProjectQuestion } from "./project-question-fixture.mjs";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();

const { WorkbenchApp } = await import("../dist/src/app.js");

/*
 * Words offered to the composer by something other than the person typing.
 *
 * Driven in the running app: a draft typed, Projects opened, "export" pressed. The draft was replaced by
 * the project's JSON, and the status line said "The request is in the composer. Send it when you are
 * ready." The research record's follow-up did the same. Everything else that offers text — starters,
 * context checks, a hub's "message" — already kept a draft.
 */

function app() {
  const root = new FakeElement("main");
  const input = new FakeElement("textarea");
  input.id = "messenger-input";
  root.append(input);
  const said = [];
  const views = [];
  const inputs = [];
  input.addEventListener("input", () => inputs.push(input.value));
  // The fixture dispatches by name; a browser takes an Event.
  input.dispatchEvent = (event) => input.dispatch(event.type, event);
  const it = Object.create(WorkbenchApp.prototype);
  Object.assign(it, {
    root,
    announce: (text) => said.push(text),
    showView: (view) => views.push(view),
  });
  return { it, input, said, views, inputs };
}

test("an offer does not replace what somebody is writing", () => {
  const { it, input, said, views } = app();
  input.value = "Half a question about the east bank";
  it.offerToComposer('{"project":"survey"}', "The request is in the composer. Send it when you are ready.");
  assert.equal(input.value, "Half a question about the east bank");
  assert.match(said.at(-1), /Your draft is kept/);
  assert.doesNotMatch(said.join(" "), /is in the composer/, "it said the request was ready when it was not there");
  // Still taken to the draft, which is where the reason is.
  assert.deepEqual(views, ["messenger"]);
});

test("an offer into an empty box is put there and read by what describes the box", () => {
  const { it, input, said, inputs } = app();
  it.offerToComposer("Ask to raise the budget to 40 hours.", "The request is in the composer. Send it when you are ready.");
  assert.equal(input.value, "Ask to raise the budget to 40 hours.");
  assert.equal(said.at(-1), "The request is in the composer. Send it when you are ready.");
  assert.deepEqual(inputs, ["Ask to raise the budget to 40 hours."], "the hint and route line were not told");
});

test("the project panel's request and the research follow-up both offer rather than assign", () => {
  /*
   * The two callers sit inside mounts that need a whole workbench to run, so their wiring is read
   * rather than driven: each hands its text to `offerToComposer`, and neither writes the box itself.
   */
  // The app is written across app.ts and one file per feature in app/; its wiring is read from all of them.
  const features = new URL("../dist/src/app/", import.meta.url);
  const source = [new URL("../dist/src/app.js", import.meta.url), ...readdirSync(features).filter((name) => name.endsWith(".js")).sort().map((name) => new URL(name, features))]
    .map((file) => readFileSync(file, "utf8")).join("\n");
  const bodyAfter = (marker) => {
    const at = source.indexOf(marker);
    assert.ok(at >= 0, `the caller "${marker}" is gone; this test needs to follow it`);
    return source.slice(at, at + 400);
  };
  for (const marker of ["request: (text) =>", "mountResearchRecordLoader(researchPanel, this.gateway.workspace, (text) =>"]) {
    const body = bodyAfter(marker);
    const end = body.indexOf("}");
    const callback = body.slice(0, end);
    assert.match(callback, /this\.offerToComposer\(text,/, `"${marker}" does not offer its text`);
    assert.doesNotMatch(callback, /\.value = /, `"${marker}" writes the composer directly`);
  }
});

test("files attached to the composer are a draft, and an offer is not put beside them", () => {
  // With field-notes.pdf attached and the box empty, a research follow-up was put beside the attachment,
  // and Send would have sent both as one request.
  const { it, input, said } = app();
  it.attachments = [{ path: "/data/field-notes.pdf", name: "field-notes.pdf", state: "ready" }];
  const placed = it.offerToComposer("Follow up on the calibration.", "The follow-up is in the composer; nothing has been sent.");
  assert.equal(placed, false);
  assert.equal(input.value, "");
  assert.match(said.at(-1), /Your draft is kept/);
  it.attachments = [];
  assert.equal(it.offerToComposer("Follow up on the calibration.", "ready"), true);
});

test("the project editor says its export is in the composer only when it was put there", async () => {
  const { projectPanel } = await import("../dist/src/panel-project.js");
  const run = (placed) => {
    localStorage.clear();
    const body = document.createElement("div");
    let params = { conversationId: "conv-export", project: { view: { tasks: [], budget: [], principals: [], team: [] }, workspace: "ws", principalID: "me", modalities: [] } };
    const handle = projectPanel.mount(body, {
      instanceID: "p", get params() { return params; }, run: null,
      bus: { publish() {}, subscribe() { return () => {}; }, selection: null },
      setParams(next) { params = next; }, reveal() {},
    });
    params.project.request = () => placed;
    const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
    const press = (text) => {
      const button = every(body).find((n) => n.tagName === "button" && n.textContent.trim() === text);
      assert.ok(button, `no "${text}" button`);
      for (const handler of button.listeners.get("click") ?? []) handler({ preventDefault() {} });
    };
    press("new");
    answerProjectQuestion(body, "Survey");
    press("export");
    const shown = every(body).map((n) => n.textContent ?? "").join(" ");
    handle.destroy?.();
    return shown;
  };
  assert.match(run(true), /The project's JSON is in the composer/);
  const kept = run(false);
  assert.doesNotMatch(kept, /JSON is in the composer/, "it said the JSON was in the composer when a draft kept it out");
  assert.match(kept, /Nothing was put in the composer/);
});
