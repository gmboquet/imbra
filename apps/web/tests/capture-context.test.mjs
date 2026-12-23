import test from "node:test";
import assert from "node:assert/strict";
import { MeetingCapture, meetingFilename } from "../dist/src/meeting-capture.js";
import { renderContextReceipt } from "../dist/src/context-view.js";
import { installFakeDOM } from "./dom-fixture.mjs";
import { WorkbenchApp } from "../dist/src/app.js";

function fixture({ deny = false, storageFailure = false } = {}) {
  let now = 0, saved = null, released = 0;
  class Recorder extends EventTarget {
    mimeType = "audio/webm;codecs=opus"; state = "inactive";
    start() { this.state = "recording"; }
    pause() { this.state = "paused"; }
    resume() { this.state = "recording"; }
    stop() {
      this.state = "inactive";
      const data = new Event("dataavailable"); data.data = new Blob(["audio"]); this.dispatchEvent(data);
      this.dispatchEvent(new Event("stop"));
    }
  }
  const recorder = new Recorder(), track = Object.assign(new EventTarget(), { stop() { released++; } });
  const store = { load: async () => saved, save: async draft => { if (storageFailure) throw new Error("quota"); saved = structuredClone(draft); } };
  const host = { now: () => now, stream: async () => { if (deny) throw new DOMException("Denied", "NotAllowedError"); return { getTracks: () => [track] }; }, recorder: () => recorder };
  const capture = new MeetingCapture(store, host, () => {});
  return { capture, store, recorder, tick: ms => { now += ms; }, saved: () => saved, released: () => released, track };
}
test("meeting capture excludes paused time, saves final audio and notes, and releases the microphone", async () => {
  const f = fixture(); await f.capture.start("Weekly review"); f.tick(4000); f.capture.pause(); f.tick(9000);
  assert.equal(f.capture.durationMs, 4000); f.capture.resume(); f.tick(2000); f.capture.addNote("Mira will review the draft");
  f.capture.stop(); await f.capture.flushed();
  assert.equal(f.saved().durationMs, 6000); assert.equal(f.saved().chunks.length, 1);
  assert.deepEqual(f.saved().notes, [{ atMs: 6000, text: "Mira will review the draft" }]);
  assert.equal(f.saved().state, "saved"); assert.equal(f.released(), 1); assert.equal(f.capture.active, false);
  const recovered = new MeetingCapture(f.store, {}, () => {}); await recovered.restore();
  assert.equal(await recovered.draft.chunks[0].text(), "audio");
  assert.match(meetingFilename(recovered.draft), /^Weekly review-.*\.webm$/);
});
test("denied microphone and failed autosave remain actionable without claiming success", async () => {
  const denied = fixture({ deny: true }); await denied.capture.start("Meeting");
  assert.equal(denied.capture.draft, null); assert.match(denied.capture.error, /access was not allowed/);
  const full = fixture({ storageFailure: true }); await full.capture.start("Meeting"); full.capture.stop(); await full.capture.flushed();
  assert.match(full.capture.error, /Autosave failed/); assert.equal(full.capture.draft.chunks.length, 1);
});
test("disconnected microphone preserves the recording and releases resources", async () => {
  const f = fixture(); await f.capture.start("Meeting"); f.tick(1000); f.track.dispatchEvent(new Event("ended")); await f.capture.flushed();
  assert.equal(f.capture.active, false); assert.match(f.capture.error, /disconnected/); assert.equal(f.saved().chunks.length, 1);
});
function text(node) { return [node.textContent, ...(node.children ?? []).map(text)].join(" "); }
test("context separates missing images from delivered text without inventing completeness", () => {
  installFakeDOM();
  const root = renderContextReceipt({ type: "snapshot", payload: { included: [{ kind: "text", label: "Field notes", transformation: "passed whole" }],
    excluded: [{ label: "Core image", because: "image format unsupported" }], total_tokens: 500, budget_tokens: 6000 } });
  const content = text(root);
  assert.match(content, /1 left out/); assert.match(content, /Core image/); assert.match(content, /image format unsupported/);
  assert.match(content, /does not measure whether there is enough evidence/);
  assert.doesNotMatch(content, /100%|complete coverage/);
});
test("a file's passages are one row with how many, and the heading still counts each", () => {
  // Found on 2026-09-30: a three-row table's four passages were four identical rows in a list of eight.
  installFakeDOM();
  const passage = { kind: "knowledge", label: "gauges.csv (read from the file)", transformation: "passed whole" };
  const root = renderContextReceipt({ type: "snapshot", payload: { included: [passage, passage, { kind: "instruction", label: "your message", transformation: "passed whole" }, passage, passage] } });
  const rows = [];
  const walk = (node) => { if (node.className === "context-source") rows.push(text(node)); (node.children ?? []).forEach(walk); };
  walk(root);
  assert.equal(rows.length, 2);
  assert.match(rows[0], /gauges\.csv \(read from the file\) ×4/);
  assert.match(text(root), /· 5/);
});
test("partial change receipts and invalid accounting stay explicitly unknown", () => {
  installFakeDOM();
  const root = renderContextReceipt({ type: "change", payload: { entered: [null, 4, { label: "A new source" }], tokens_after: -1, retreated: 2 } });
  assert.match(text(root), /complete set of available sources was not reported/);
  assert.match(text(root), /Size not reported/); assert.match(text(root), /2 pieces were summarized/);
});
test("Simple Library uses the local import route when the optional workspace is disconnected and can retry a failed file", async () => {
  const { FakeElement } = installFakeDOM(); const root = new FakeElement("div");
  const results = new FakeElement("ul"); results.id = "folder-file-results"; root.append(results);
  const app = new WorkbenchApp(root, { workspace: "test", getWorkbench: async () => ({}) });
  app.experienceMode = "simple"; app.libraryWorkspace = { ready: () => false, importFiles: () => { throw new Error("Must not open a disconnected workspace"); } };
  app.announce = app.showView = app.renderKnowledge = () => {};
  let attempts = 0;
  app.stageDropped = async () => { if (++attempts === 1) throw new Error("Gateway unavailable"); return { path: "/fixture.txt", summary: "Indexed", failed: [], passages: 1 }; };
  const file = { name: "fixture.txt", size: 1, arrayBuffer: async () => new Uint8Array([1]).buffer };
  await app.sendDropped({ names: [file.name], carried: [file], paths: [] }, "index");
  assert.equal(attempts, 1); assert.match(results.children[0].textContent, /Gateway unavailable/);
  results.children[0].querySelector("button").dispatch("click"); await app.importQueue;
  assert.equal(attempts, 2); assert.equal(results.children[1].dataset.state, "processed");
});
test("corrupt recovery metadata reports an error without exposing a broken draft", async () => {
  const capture = new MeetingCapture({ load: async () => ({ chunks: null }), save: async () => {} }, {}, () => {});
  await capture.restore(); assert.equal(capture.draft, null); assert.match(capture.error, /recovery storage is unavailable/);
});
test("opening an existing recording preserves bytes and reviewed timing, and rejects invalid duration before replacing it", async () => {
  const f = fixture();
  const audio = new File(["public synthetic audio fixture"], "meeting.wav", { type: "audio/wav" });
  await f.capture.importRecording(audio, "Imported meeting", "2026-09-08T09:30:00Z", 6463);
  assert.equal(f.saved().durationMs, 6463); assert.equal(f.saved().startedAt, "2026-09-08T09:30:00.000Z");
  assert.equal(await f.saved().chunks[0].text(), await audio.text());
  assert.match(meetingFilename(f.capture.draft), /\.wav$/);
  const id = f.capture.draft.id;
  await assert.rejects(f.capture.importRecording(audio, "Bad duration", "2026-09-08T09:30:00Z", 0), /duration/);
  assert.equal(f.capture.draft.id, id);
});
