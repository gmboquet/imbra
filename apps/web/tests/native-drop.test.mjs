import assert from "node:assert/strict";
import test from "node:test";
import { nativeDrop } from "../dist/src/native-drop.js";
import { WorkbenchApp } from "../dist/src/app.js";
import { EMPTY } from "../dist/src/completion-view.js";
import { installFakeDOM } from "./dom-fixture.mjs";

const artifact = (size = 4) => ({ handle: "h-selected", display_name: "map.jpeg", media_type: "image/jpeg", size_bytes: size });
const payload = (over = {}) => ({ artifacts: [artifact()], directories: [], issues: [], ...over });

test("native file bytes are read in bounded chunks through handles, then released", async () => {
  const source = new Uint8Array(1024 * 1024 + 7).fill(43);
  const calls = [];
  const batch = nativeDrop(payload({ artifacts: [artifact(source.length)] }), async (command, args) => {
    calls.push([command, args]);
    if (command === "release_artifact") return;
    assert.equal(args.options.handle, "h-selected");
    assert.ok(args.options.length <= 1024 * 1024);
    return Array.from(source.slice(args.options.offset, args.options.offset + args.options.length));
  });
  assert.deepEqual(batch.dropped.paths, []);
  assert.deepEqual(new Uint8Array(await batch.dropped.carried[0].arrayBuffer()), source);
  await batch.release();
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2], ["release_artifact", { handle: "h-selected" }]);
});

test("raw paths and incomplete native reads never become uploaded file contents", async () => {
  assert.throws(() => nativeDrop({ paths: ["/private/unselected"] }, async () => assert.fail()), /could not deliver/);
  for (const reply of [[], [1, 2, 999], [1, 2, 3, 4, 5]]) {
    const batch = nativeDrop(payload(), async () => reply);
    await assert.rejects(batch.dropped.carried[0].arrayBuffer(), /could not be read completely/);
  }
});

function setup(t, { readFailure, indexFailure } = {}) {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("main");
  const chat = new FakeElement("section"); chat.dataset.view = "messenger"; chat.hidden = false;
  const form = new FakeElement("form"); form.id = "messenger-composer";
  const input = new FakeElement("textarea"); input.id = "messenger-input"; input.value = "What is this map about?";
  const chips = new FakeElement("ul"); chips.id = "composer-attachments";
  form.append(input, chips); chat.append(form); root.append(chat);
  const listeners = new Map(), calls = [], uploads = [], notices = [];
  const previous = globalThis.__TAURI__;
  t.after(() => { globalThis.__TAURI__ = previous; });
  globalThis.__TAURI__ = {
    event: { listen: async (name, handler) => { listeners.set(name, handler); return () => {}; } },
    core: { invoke: async (name, args) => {
      calls.push([name, args]);
      if (name === "release_artifact") return;
      assert.equal(name, "read_artifact_range");
      if (readFailure) throw new Error("File permission denied");
      return [1, 2, 3, 4];
    } },
  };
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    root, attachments: [], importQueue: Promise.resolve(), pendingImports: 0, activeImport: null,
    completion: EMPTY, addressable: [], experienceMode: "simple", roster: () => [],
    handlePlanLine: () => false, showRoute: () => {}, announce: (text) => notices.push(text),
    gateway: {
      uploadArtifactChunk: async (upload, bytes) => {
        uploads.push(Array.from(bytes));
        return { upload_id: upload.upload_id, artifact_id: upload.artifact.artifact_id,
          accepted_offset: upload.offset, next_offset: upload.offset + bytes.byteLength, complete: true };
      },
      indexArtifact: async (_id, name) => {
        if (indexFailure) throw new Error("Image indexing failed");
        return { path: `/staged/${name}`, summary: "Image read", passages: 1, failed: [], skipped: [], awaitingVision: [], unchanged: 0 };
      },
      indexFolder: async () => assert.fail("A native file drop must not send its original path to the daemon"),
      getWorkbench: async () => { throw new Error("Refresh outside this test"); },
    },
  });
  app.bindShellDrop(); app.bindComposer();
  return { app, input, form, chips, calls, uploads, notices, listeners };
}

test("production native event binding uploads bytes, renders the attachment, and gates Send while importing", async (t) => {
  const s = setup(t);
  s.listeners.get("tauri://drag-drop")({ payload: { paths: ["/Users/x/Downloads/map.jpeg"] } });
  assert.equal(s.app.pendingImports, 0, "raw path events cannot authorize reads or duplicate uploads");
  s.listeners.get("imbra://artifacts-dropped")({ payload: payload() });
  assert.equal(s.app.pendingImports, 1);
  s.form.dispatch("submit");
  // Held, not refused: the press said "send this", and it goes as soon as the file is read.
  assert.match(s.notices.at(-1), /still being read/);
  assert.equal(s.input.value, "What is this map about?");
  let sent = null;
  s.app.durableChat = { enabled: () => true, send: (text, attached) => { sent = { text, attached }; } };
  await s.app.importQueue;
  assert.deepEqual(s.uploads, [[1, 2, 3, 4]]);
  assert.equal(s.app.attachments[0].state, "ready");
  assert.equal(s.app.attachments[0].path, "/staged/map.jpeg");
  assert.equal(s.chips.hidden, false);
  assert.equal(s.app.pendingImports, 0);
  assert.equal(s.calls.at(-1)[0], "release_artifact");
  assert.deepEqual(sent, { text: "What is this map about?", attached: true }, "the held message went by itself once the file was read");
});

for (const failure of ["readFailure", "indexFailure", "nativeFailure"]) {
  test(`${failure}: failed native attachments stay visible and cannot silently send an unrelated question`, async (t) => {
    const s = setup(t, { [failure]: true });
    s.listeners.get("imbra://artifacts-dropped")({ payload: failure === "nativeFailure"
      ? payload({ artifacts: [], issues: [{ name: "map.jpeg", message: "The desktop could not open this image" }] }) : payload() });
    await s.app.importQueue;
    assert.equal(s.app.attachments.length, 1);
    assert.equal(s.app.attachments[0].name, "map.jpeg");
    assert.equal(s.app.attachments[0].state, "failed");
    assert.equal(s.chips.hidden, false);
    s.app.durableChat = { enabled: () => true, send: () => assert.fail("Cannot send without the dropped image") };
    s.form.dispatch("submit");
    assert.match(s.notices.at(-1), /attachment could not be read/);
    assert.equal(s.input.value, "What is this map about?");
    if (failure !== "indexFailure") assert.deepEqual(s.uploads, []);
  });
}


test("an uploaded file remains previewable after indexing fails, while Send stays blocked", async (t) => {
  const s = setup(t, { indexFailure: true }); let preview;
  s.app.resourcePreview = { open: value => { preview = value; } };
  s.app.gateway.artifactUrl = id => `http://127.0.0.1:8732/v1/artifacts/${id}`;
  s.listeners.get("imbra://artifacts-dropped")({ payload: payload() }); await s.app.importQueue;
  const attachment = s.app.attachments[0]; assert.match(attachment.artifactId, /^drop-[a-f0-9]{64}$/); assert.equal(attachment.state, "failed");
  const open = s.chips.querySelectorAll("button").find(button => button.getAttribute("aria-label") === "Preview map.jpeg"); assert.ok(open); open.dispatch("click");
  assert.equal(preview.artifactId, attachment.artifactId); assert.equal(preview.label, "map.jpeg"); assert.equal(preview.path, undefined); assert.equal(preview.kind, "image");
  s.app.durableChat = { enabled: () => true, send: () => assert.fail("Preview availability cannot admit an unread attachment") }; s.form.dispatch("submit"); assert.match(s.notices.at(-1), /attachment could not be read/);
});

function companionFiles() { return ["cube.hdr", "cube.bsq"].map((name, i) => ({ name, relativePath: `survey/${name}`, size: 4, arrayBuffer: async () => new Uint8Array([i + 1, 2, 3, 4]).buffer })); }
function groupStub(files) { const path = "/verified-group"; return { schema_version: "1.0.0", group_id: "c".repeat(64), path, status: "staged", files: files.map(file => ({ ...file, revision: 1, path: `${path}/${file.filename}` })) }; }
test("multi-file imports stage all companions before indexing; failed indexing keeps group-path previews", async t => {
  const s = setup(t), files = companionFiles(), indexed = []; let preview;
  s.app.resourcePreview = { open: source => { preview = source; } }; s.app.gateway.artifactUrl = id => `/artifact/${id}`;
  s.app.gateway.stageArtifactGroup = async values => { assert.equal(s.uploads.length, 2); assert.deepEqual(values.map(file => file.filename), ["survey/cube.hdr", "survey/cube.bsq"]); return groupStub(values); };
  s.app.gateway.indexFolder = async path => {
    assert.ok(s.app.attachments.every(file => file.previewPath?.startsWith("/verified-group/")), "retain all paths before any parser runs");
    indexed.push(path); throw new Error("Synthetic scientific parser failure");
  };
  await s.app.sendDropped({ carried: files, paths: [], names: files.map(file => file.name) }, "attach");
  assert.deepEqual(indexed, ["/verified-group/survey/cube.hdr", "/verified-group/survey/cube.bsq"]);
  assert.ok(s.app.attachments.every(file => file.state === "failed" && file.artifactId && file.previewPath === file.path));
  s.chips.querySelectorAll("button").find(button => button.getAttribute("aria-label") === "Preview cube.hdr").dispatch("click");
  let requested; s.app.gateway.resourcePreview = async (path, band) => { requested = { path, band }; return {}; };
  await preview.preview(2); assert.deepEqual(requested, { path: "/verified-group/survey/cube.hdr", band: 2 });
  s.app.durableChat = { enabled: () => true, send: () => assert.fail("An available preview does not mean indexing succeeded") }; s.form.dispatch("submit"); assert.match(s.notices.at(-1), /attachment could not be read/);
});
test("a failed companion upload stops grouping and indexing while retaining earlier upload identity", async t => {
  const s = setup(t), files = companionFiles(); files[1].arrayBuffer = async () => { throw new Error("Disk read failed"); };
  s.app.gateway.stageArtifactGroup = async () => assert.fail("Cannot stage a partial group");
  await s.app.sendDropped({ carried: files, paths: [], names: files.map(file => file.name) }, "attach");
  assert.equal(s.uploads.length, 1); assert.ok(s.app.attachments[0].artifactId); assert.ok(s.app.attachments.every(file => file.state === "failed"));
});
test("cancelling after staging leaves all companions previewable and starts no indexing", async t => {
  const s = setup(t), files = companionFiles(), controller = new AbortController();
  s.app.gateway.stageArtifactGroup = async values => { controller.abort(); return groupStub(values); };
  await s.app.sendDropped({ carried: files, paths: [], names: files.map(file => file.name) }, "attach", controller.signal);
  assert.ok(s.app.attachments.every(file => file.previewPath && file.state === "failed")); assert.match(s.notices.at(-1), /^Stopped:/);
});


test("each grouped import clears its reading label on completion while later files remain pending", async t => {
  const s = setup(t), files = companionFiles(); let releaseLast, secondStarted;
  const last = new Promise(resolve => { releaseLast = resolve; });
  const started = new Promise(resolve => { secondStarted = resolve; });
  s.app.gateway.stageArtifactGroup = async values => groupStub(values);
  s.app.gateway.artifactUrl = id => `/artifact/${id}`;
  s.app.gateway.indexFolder = async path => {
    if (path.endsWith("cube.bsq")) { secondStarted(); await last; }
    return { root: path, summary: "File read", indexed: 1, passages: 1, unchanged: 0, failed: [], skipped: [], awaitingVision: [] };
  };
  const pending = s.app.sendDropped({ carried: files, paths: [], names: files.map(file => file.name) }, "attach");
  await started;
  assert.equal(s.app.attachments[0].state, "ready");
  assert.equal(s.app.attachments[0].detail, undefined);
  assert.equal(s.app.attachments[1].state, "reading");
  assert.equal(s.app.attachments[1].detail, "Reading file…");
  assert.equal(s.chips.children[0].querySelectorAll("span").some(node => /reading/i.test(node.textContent)), false);
  releaseLast(); await pending;
  assert.ok(s.app.attachments.every(file => file.state === "ready" && file.detail === undefined));
  assert.equal(s.chips.querySelectorAll("span").some(node => /reading/i.test(node.textContent)), false);
  s.app.setAttachment(s.app.attachments[0].path, { state: "ready", detail: "Source inspected; ready for analysis" });
  assert.equal(s.app.attachments[0].detail, "Source inspected; ready for analysis");
  s.app.setAttachment(s.app.attachments[0].path, { thumbnail: "blob:preview" });
  assert.equal(s.app.attachments[0].detail, "Source inspected; ready for analysis", "preview updates preserve the current readiness explanation");
});
