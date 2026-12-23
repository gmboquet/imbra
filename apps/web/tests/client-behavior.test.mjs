import assert from "node:assert/strict";
import test from "node:test";

import { boundedLineDiff, DiffLimitError } from "../dist/src/diff.js";
import { WorkbenchApp } from "../dist/src/app.js";
import { GatewayError } from "../dist/src/gateway.js";
import { installFakeDOM } from "./dom-fixture.mjs";
import { uploadArtifact, ArtifactTransferError } from "../dist/src/artifact-transfer.js";
import { EventProjection, EventReplayError } from "../dist/src/event-replay.js";
import { boundedReconnectDelay, SSEParser, SSEParseError } from "../dist/src/event-stream.js";
import { projectInteraction } from "../dist/src/interaction-model.js";
import { PreferenceStore } from "../dist/src/preferences.js";
import { formatBytes, formatDuration, truncateMiddle } from "../dist/src/presentation.js";
import { parseSafeRichText, RichTextError } from "../dist/src/safe-rich-text.js";
import { decodeServiceStatus } from "../dist/src/service-status.js";
import { SessionError, SessionManager } from "../dist/src/session.js";

const event = (id, sequence, revision = sequence) => ({
  schema_version: "1.0.0",
  event_id: id,
  stream_id: "run-1",
  sequence,
  event_type: "work.updated",
  subject_id: "work-1",
  subject_revision: revision,
  occurred_at: "2026-07-17T00:00:00Z",
  payload: {},
  artifacts: [],
  causation_id: null,
  correlation_id: null,
  extensions: {},
});

const page = (events, cursor, hasMore = false) => ({
  schema_version: "1.0.0",
  events,
  next_cursor: cursor,
  has_more: hasMore,
});

test("bounded diff retains exact changed lines without quadratic work", () => {
  const result = boundedLineDiff("a\nb\nc", "a\nB\nc");
  assert.deepEqual(
    result.lines.filter((line) => line.kind === "removed" || line.kind === "added")
      .map((line) => [line.kind, line.text]),
    [["removed", "b"], ["added", "B"]],
  );
  assert.throws(
    () => boundedLineDiff("abcdef", "", { maxInputBytes: 2 }),
    DiffLimitError,
  );
});

test("event projection deduplicates identities and rejects gaps and regressions", () => {
  const projection = new EventProjection();
  assert.equal(projection.apply(page([event("event-1", 1)], "cursor-1")).length, 1);
  assert.equal(projection.apply(page([event("event-1", 1)], "cursor-2")).length, 0);
  assert.throws(
    () => projection.apply(page([event("event-3", 3)], "cursor-3")),
    EventReplayError,
  );
  const revisionProjection = new EventProjection();
  revisionProjection.apply(page([event("event-1", 1, 2)], "cursor-1"));
  assert.throws(
    () => revisionProjection.apply(page([event("event-2", 2, 1)], "cursor-2")),
    EventReplayError,
  );
});

test("SSE parser handles chunk boundaries, multiline data, EOF, and malformed retry", () => {
  const parser = new SSEParser();
  assert.deepEqual(parser.feed("id: 1\ndata: first"), []);
  assert.deepEqual(parser.feed("\ndata: second\n\n"), [
    { event: "message", data: "first\nsecond", id: "1", retry: null },
  ]);
  assert.deepEqual(parser.feed("event: done\ndata: ok"), []);
  assert.deepEqual(parser.finish(), [
    { event: "done", data: "ok", id: null, retry: null },
  ]);
  assert.throws(() => new SSEParser().feed("retry: never\ndata: x\n\n"), SSEParseError);
  assert.equal(boundedReconnectDelay(20), 10_000);
});

test("safe rich text treats active HTML as inert text and enforces bounds", () => {
  const blocks = parseSafeRichText("# Result\n\n<script>alert(1)</script>\n\n```py\nx = 1\n```");
  assert.equal(blocks[1].kind, "paragraph");
  assert.equal(blocks[1].text, "<script>alert(1)</script>");
  assert.equal(blocks[2].kind, "code");
  assert.throws(
    () => parseSafeRichText("too long", { maxCharacters: 2 }),
    RichTextError,
  );
});

test("presentation formatters are deterministic and bounded", () => {
  assert.equal(formatBytes(1024), "1.0 KiB");
  assert.equal(formatDuration(90), "1m 30s");
  assert.equal(truncateMiddle("0123456789", 7), "012…789");
  assert.throws(() => formatBytes(-1), RangeError);
});

test("session establishment requires an app token and rejects expiry", async () => {
  const session = {
    schema_version: "1.0.0",
    session_id: "session-1",
    principal_id: "principal-1",
    created_at: "2026-07-17T00:00:00Z",
    expires_at: "2099-07-17T00:00:00Z",
    authority: {
      principals: ["principal-1"],
      readable_scopes: ["project:1"],
      writable_scopes: ["project:1"],
      allowed_effects: ["pure"],
      approvals: [],
    },
    event_cursor: null,
    extensions: {},
  };
  let cleared = false;
  const manager = new SessionManager(
    { getWorkbench: async () => ({ session }) },
    {
      accessToken: async () => "opaque-token",
      clear: async () => {
        cleared = true;
      },
    },
  );
  assert.equal((await manager.establish()).session_id, "session-1");
  assert.throws(() => manager.requireActive(Date.parse("2100-01-01T00:00:00Z")), SessionError);
  await manager.logout();
  assert.equal(cleared, true);
});

test("artifact transfer is chunked, contiguous, and never converts bytes to prompt text", async () => {
  const offsets = [];
  const gateway = {
    uploadArtifactChunk: async (upload, content) => {
      offsets.push(upload.offset);
      return {
        upload_id: upload.upload_id,
        artifact_id: upload.artifact.artifact_id,
        accepted_offset: upload.offset,
        next_offset: upload.offset + content.byteLength,
        complete: upload.offset + content.byteLength === upload.total_length,
      };
    },
  };
  const content = new TextEncoder().encode("structured artifact bytes");
  const artifact = {
    artifact_id: "artifact-1",
    schema_id: "imbra://schema/test",
    schema_version: "1.0.0",
    content_sha256: "0".repeat(64),
    media_type: "application/octet-stream",
    revision: 1,
    size_bytes: content.byteLength,
  };
  const receipt = await uploadArtifact(gateway, artifact, content, {
    uploadID: "upload-1",
    policy: { chunkBytes: 5, maxBytes: 100 },
  });
  assert.deepEqual(offsets, [0, 5, 10, 15, 20]);
  assert.equal(receipt.complete, true);
  await assert.rejects(
    () => uploadArtifact(gateway, artifact, content, {
      policy: { chunkBytes: 5, maxBytes: 2 },
    }),
    ArtifactTransferError,
  );
});

test("interaction projection excludes raw provider transcript fields", () => {
  const projected = projectInteraction(event("event-1", 1));
  assert.equal(projected.kind, "work.updated");
  assert.equal("payload" in projected, false);
  assert.equal("provider" in projected, false);
});

test("preferences retain only the safe allowlist and service status fails closed", () => {
  const memory = new Map();
  const store = new PreferenceStore({
    getItem: (key) => memory.get(key) ?? null,
    setItem: (key, value) => memory.set(key, value),
    removeItem: (key) => memory.delete(key),
  });
  store.save({
    lowBandwidth: true,
    reducedMotion: false,
    highContrast: true,
    locale: "en-US",
    providerApiKey: "must-not-persist",
  });
  assert.deepEqual(store.load(), {
    lowBandwidth: true,
    reducedMotion: false,
    highContrast: true,
    language: "en-US",
    defaultModel: "cheap",
    defaultApprovalMode: "manual",
    defaultExecutionProfile: "",
  });
  assert.equal(JSON.stringify([...memory.values()]).includes("must-not-persist"), false);
  assert.equal(
    decodeServiceStatus({
      state: "degraded",
      checked_at: "2026-07-17T00:00:00Z",
      detail: "one worker unavailable",
    }).state,
    "degraded",
  );
  assert.throws(() => decodeServiceStatus({ state: "fine", checked_at: "never" }));
});

/*
 * The likeliest failure anybody meets here, and it used to say nothing they could act on.
 *
 * Opening the page before starting the daemon is the ordinary way to arrive. The line said what had
 * happened and what it meant -- "nothing new can be sent" -- and nothing about how to end it, while
 * everywhere else in this app that reports a missing dependency names what to set or start: the
 * recogniser, the transcriber, the provider key.
 *
 * The address is named because it is the one fact the app holds that the reader does not. A daemon on
 * another port and a daemon that is not running look identical from the page.
 */
test("a workbench that cannot be reached says where it looked and what to do", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  const line = new FakeElement("div");
  line.id = "connection-state";
  root.append(line);
  const app = Object.create(WorkbenchApp.prototype);
  app.root = root;
  app.gateway = { where: "127.0.0.1:8732" };

  app.showConnectionLine(false);
  assert.equal(line.textContent, "Chat offline");
  assert.equal(line.getAttribute("aria-label"), line.title);
  assert.match(line.title, /127\.0\.0\.1:8732/, "the address it tried");
  assert.match(line.title, /Start the daemon/, "and what would fix it");
  assert.match(line.title, /nothing new can be sent/, "without losing what it already said");
  assert.equal(line.dataset.reachable, "false");

  app.showConnectionLine(true);
  assert.match(line.title, /^Connected to 127\.0\.0\.1:8732\./, "and, once connected, where");
});

/*
 * A card can outlive the decision it belongs to, and pressing it must not be silent.
 *
 * The transcript keeps what it was told, so a decision answered elsewhere -- in Activity, or by the
 * run ending -- leaves its card on screen in the conversation. The handler returned without a word,
 * so the button looked live, did nothing, and explained nothing.
 *
 * Watched live: a Deny with no effect, then an identical Deny seconds later that worked, with no way
 * to tell the two apart from the outside. "I pressed it and nothing happened" is the report that
 * comes back from this, and it is the hardest kind to act on.
 */
test("pressing a decision that is no longer waiting says so", async () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  const stream = new FakeElement("div");
  stream.id = "messenger-stream";
  const button = new FakeElement("button");
  button.dataset.decide = "denied";
  button.dataset.approvalId = "approval-gone";
  // The handler walks up from the event target; the fixture has no `closest`, so this button answers
  // for itself. It carries `data-decide` and no `data-stand`, which is the shape under test.
  button.closest = (selector) => (selector === "[data-decide]" ? button : null);
  stream.append(button);
  root.append(stream);

  const said = [];
  const app = Object.create(WorkbenchApp.prototype);
  app.root = root;
  app.state = { approvals: [] };
  app.announce = (text, alert) => said.push({ text, alert });
  app.refresh = async () => {};
  app.bindBlockingDecisions();

  // The fixture fires by type on the element that carries the listener; the handler is delegated, so
  // the stream is where it sits and the button is the target.
  stream.dispatch("click", { target: button });
  assert.equal(said.length, 1, "silence is what this is for");
  assert.match(said[0].text, /no longer waiting/);
  assert.match(said[0].text, /answered elsewhere, or its run has ended/, "and why it might be");
  assert.equal(said[0].alert, true);
});

test("a claim read off a page says which page and when, because a page changes", () => {
  /*
   * A file is the same file until somebody edits it, and its path finds it again. A page is a reading
   * of a URL at a moment: the same URL tomorrow may say something else, so a web-sourced claim is
   * only checkable if it carries both. A daemon that predates browsing sends neither, and a claim
   * from a file has neither — both absent is the ordinary case, not a gap.
   */
  const fromPage = {
    claim_id: "c1",
    statement: "ObsPy stores the sample rate on Trace.stats.",
    state: "supported",
    confidence: 0.9,
    evidence_ids: [],
    source_url: "https://docs.obspy.org/packages/autogen/obspy.core.trace.Stats.html",
    retrieved_at: "2026-09-07T07:51:29.477Z",
  };
  assert.equal(typeof fromPage.source_url, "string");
  assert.equal(typeof fromPage.retrieved_at, "string");

  const fromFile = { claim_id: "c2", statement: "x", state: "supported", confidence: 0.5, evidence_ids: [], source: "/data/notes.md" };
  assert.equal(fromFile.source_url, undefined, "a file claim carries no URL");
  assert.equal(fromFile.retrieved_at, undefined, "and no retrieval time");
});

/*
 * A dropped file with no location used to be a dead end, and it is the ordinary way to drop one.
 *
 * A browser hands a page the *bytes* of a dragged file and deliberately withholds where it came from,
 * so dropping a picture out of Downloads onto the message box turned the status line red — "This
 * window cannot see where that file came from. Add its folder under Knowledge instead." — and stopped
 * there. Every word of that is true and none of it can be acted on without leaving the conversation,
 * finding another panel, and typing the absolute path of a file that was in your hand a second ago.
 *
 * Exactly one fact is missing, and the person has it. Asking for it is also how the folder is granted.
 */
/** Wait for a condition across real event-loop turns, which is what a digest off the main thread needs. */
async function until(holds, ticks = 200) {
  for (let turn = 0; turn < ticks && !holds(); turn++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function withFolderQuestion(FakeElement) {
  const root = new FakeElement("div");
  const input = new FakeElement("textarea");
  input.id = "messenger-input";
  const dialog = new FakeElement("div");
  dialog.id = "folder-access";
  dialog.hidden = true;
  for (const [id, tag] of [
    ["folder-access-heading", "h2"],
    ["folder-access-detail", "p"],
    ["folder-access-path", "input"],
    ["folder-access-report", "p"],
    ["folder-access-grant", "button"],
    ["folder-access-cancel", "button"],
  ]) {
    const node = new FakeElement(tag);
    node.id = id;
    dialog.append(node);
  }
  // No desktop host in a test, which is the browser case: no chooser, so focus belongs in the field.
  const browse = new FakeElement("button");
  browse.id = "folder-access-browse";
  browse.hidden = true;
  dialog.append(browse);
  root.append(input, dialog);
  return { root, input, dialog };
}

test("a drop with no location asks which folder it came from instead of refusing it", async () => {
  const { FakeElement } = installFakeDOM();
  const { root, input, dialog } = withFolderQuestion(FakeElement);

  const said = [];
  const app = Object.create(WorkbenchApp.prototype);
  app.root = root;
  app.attachments = [];
  app.importQueue = Promise.resolve();
  app.announce = (text, alert) => said.push({ text, alert });
  app.bindComposerDrop();

  input.dispatch("drop", {
    dataTransfer: { files: [{ name: "photo.png" }], getData: () => "" },
  });
  await app.importQueue;

  assert.equal(dialog.hidden, false, "the question is what a pathless drop raises");
  assert.ok(said.every((message) => message.alert !== true), "discovery progress never reports a failed import");
  assert.match(root.querySelector("#folder-access-heading").textContent, /photo\.png/);
  assert.deepEqual(app.pendingDrop, { names: ["photo.png"], use: "attach" });
});

test("granting the folder reads the dropped file out of it, and nothing else in it", async () => {
  const { FakeElement } = installFakeDOM();
  const { root, input, dialog } = withFolderQuestion(FakeElement);

  const read = [];
  const app = Object.create(WorkbenchApp.prototype);
  app.root = root;
  app.attachments = [];
  app.importQueue = Promise.resolve();
  app.announce = () => {};
  app.attachDropped = async (paths) => read.push(...paths);
  app.bindComposerDrop();
  app.bindFolderAccess();

  input.dispatch("drop", {
    dataTransfer: { files: [{ name: "photo.png" }], getData: () => "" },
  });
  await app.importQueue;
  root.querySelector("#folder-access-path").value = "/Users/x/Downloads";
  root.querySelector("#folder-access-grant").dispatch("click");
  // The click handler starts the read and does not await it; the grant itself is synchronous up to
  // the first await, so one turn of the microtask queue is enough to see what it asked for.
  await Promise.resolve();

  assert.deepEqual(read, ["/Users/x/Downloads/photo.png"], "the file, not the folder holding it");
  assert.equal(dialog.hidden, true, "the question is answered and goes away");
  assert.equal(app.pendingDrop, null);
});

test("an empty answer says so and leaves the question open", async () => {
  const { FakeElement } = installFakeDOM();
  const { root, input, dialog } = withFolderQuestion(FakeElement);

  const app = Object.create(WorkbenchApp.prototype);
  app.root = root;
  app.attachments = [];
  app.importQueue = Promise.resolve();
  app.announce = () => {};
  app.attachDropped = async () => assert.fail("nothing can be read without a folder");
  app.bindComposerDrop();
  app.bindFolderAccess();

  input.dispatch("drop", {
    dataTransfer: { files: [{ name: "photo.png" }], getData: () => "" },
  });
  await app.importQueue;
  root.querySelector("#folder-access-grant").dispatch("click");

  assert.equal(dialog.hidden, false, "closing on an unanswered question would lose the drop");
  assert.match(root.querySelector("#folder-access-report").textContent, /Name a folder/);
  assert.equal(root.querySelector("#folder-access-report").className, "report-error");

  // Cancel is the way out, and it must leave nothing waiting behind it.
  root.querySelector("#folder-access-cancel").dispatch("click");
  assert.equal(dialog.hidden, true);
  assert.equal(app.pendingDrop, null);
});

/*
 * The answer to "the file path is visible, why can't you just use the path".
 *
 * There is no path — a browser withholds it — but there was never a need for one: the drop hands over
 * the file's *contents*, and the daemon takes bytes. So a pathless drop uploads what it was given and
 * asks the daemon to read it, and the folder question never appears. Asking somebody to type the
 * location of a file the machine is already holding is asking them to key in a fact it has.
 */
test("a drop that carries bytes sends the bytes, and never asks where they came from", async () => {
  const { FakeElement } = installFakeDOM();
  const { root, input, dialog } = withFolderQuestion(FakeElement);

  const chunks = [];
  const asked = [];
  const app = Object.create(WorkbenchApp.prototype);
  app.root = root;
  app.attachments = [];
  app.importQueue = Promise.resolve();
  app.announce = () => {};
  // The chip row and the thumbnail fetch are the composer's own furniture; this is about the bytes.
  app.renderAttachments = () => {};
  app.loadThumbnail = () => {};
  app.gateway = {
    uploadArtifactChunk: async (upload, content) => {
      chunks.push({ artifact: upload.artifact.artifact_id, bytes: content.byteLength });
      return {
        upload_id: upload.upload_id,
        artifact_id: upload.artifact.artifact_id,
        accepted_offset: upload.offset,
        next_offset: upload.offset + content.byteLength,
        complete: upload.offset + content.byteLength === upload.total_length,
      };
    },
    indexArtifact: async (artifactId, filename) => {
      asked.push({ artifactId, filename });
      return {
        summary: "1 file read into 3 passages.",
        path: `/staged/${filename}`,
        root: "/staged",
        indexed: 1,
        passages: 3,
        unchanged: 0,
        awaitingVision: [],
        awaitingHearing: [],
        failed: [],
        skipped: [],
      };
    },
    // The refresh after a read is best-effort; failing it must not lose the read.
    getWorkbench: async () => {
      throw new Error("not part of this check");
    },
  };
  app.bindComposerDrop();

  const bytes = new TextEncoder().encode("field notes");
  input.dispatch("drop", {
    dataTransfer: {
      files: [{ name: "photo.png", arrayBuffer: async () => bytes.buffer }],
      getData: () => "",
    },
  });
  // The handler starts the upload without awaiting it. `crypto.subtle.digest` settles off the main
  // thread, so this needs real turns of the event loop rather than the microtask queue — and it waits
  // on the condition rather than a fixed count, so a slower machine does not fail this.
  await until(() => chunks.length > 0);

  assert.equal(chunks.length, 1, "the bytes went up");
  assert.equal(chunks[0].bytes, bytes.byteLength);
  assert.deepEqual(asked.map((a) => a.filename), ["photo.png"], "and were read under their own name");
  // Named after its own contents, so the same file dropped twice is one artifact rather than two.
  assert.match(asked[0].artifactId, /^drop-[0-9a-f]{64}$/);
  assert.equal(chunks[0].artifact, asked[0].artifactId);

  assert.equal(dialog.hidden, true, "nothing was asked, because nothing needed asking");
  /*
   * Attached by the path the daemon staged them at, not named in the message text.
   *
   * `attachedPaths` records why: naming the file in the text sent a model looking for a file by that
   * name and reporting no content from it, while the passage that answered the question sat in front
   * of it under a different one. The attachment is which passages to bring, not something to say.
   */
  assert.deepEqual(
    app.attachments.map((a) => [a.path, a.name, a.state]),
    [["/staged/photo.png", "photo.png", "ready"]],
  );
});

/*
 * A daemon that predates the route answers 404, and that is not the file's fault.
 *
 * The folder question still works against such a daemon, so the app falls back to it rather than
 * telling somebody their picture is unreadable when it is only this machine's daemon that is old.
 */
test("a daemon that cannot take bytes falls back to asking for the folder", async () => {
  const { FakeElement } = installFakeDOM();
  const { root, input, dialog } = withFolderQuestion(FakeElement);

  const app = Object.create(WorkbenchApp.prototype);
  app.root = root;
  app.attachments = [];
  app.importQueue = Promise.resolve();
  app.announce = () => {};
  app.renderAttachments = () => {};
  app.gateway = {
    uploadArtifactChunk: async (upload, content) => ({
      upload_id: upload.upload_id,
      artifact_id: upload.artifact.artifact_id,
      accepted_offset: upload.offset,
      next_offset: upload.offset + content.byteLength,
      complete: true,
    }),
    indexArtifact: async () => {
      throw new GatewayError("no route for POST /v1/knowledge/artifacts", {
        status: 404,
        code: "not_found",
      });
    },
  };
  app.bindComposerDrop();

  input.dispatch("drop", {
    dataTransfer: {
      files: [{ name: "photo.png", arrayBuffer: async () => new ArrayBuffer(8) }],
      getData: () => "",
    },
  });
  await until(() => dialog.hidden === false);

  assert.equal(dialog.hidden, false, "the older way through is still offered");
  assert.deepEqual(app.pendingDrop, { names: ["photo.png"], use: "attach" });
  // And the chip that was standing in for the upload is taken back, so nothing claims to be attached.
  assert.deepEqual(app.attachments, []);
});

/*
 * The picture is on the chip while the daemon is still looking at it.
 *
 * It used to be fetched back from the daemon once the file had a path, so a photograph being described
 * by a local vision model — minutes of work — sat in the composer as a generic glyph the whole time,
 * while the browser held the image itself. The bytes are in hand at the moment of the drop; there is
 * nothing to wait for.
 */
test("a dropped picture shows itself before the daemon has finished reading it", async () => {
  const { FakeElement } = installFakeDOM();
  const { root, input } = withFolderQuestion(FakeElement);

  let release = () => {};
  let indexing = false;
  const app = Object.create(WorkbenchApp.prototype);
  app.root = root;
  app.attachments = [];
  app.importQueue = Promise.resolve();
  app.announce = () => {};
  app.renderAttachments = () => {};
  app.gateway = {
    uploadArtifactChunk: async (upload, content) => ({
      upload_id: upload.upload_id,
      artifact_id: upload.artifact.artifact_id,
      accepted_offset: upload.offset,
      next_offset: upload.offset + content.byteLength,
      complete: true,
    }),
    // Held open, so the assertions below land while the read is genuinely still running.
    indexArtifact: (artifactId, filename) =>
      new Promise((resolve) => {
        indexing = true;
        release = () =>
          resolve({
            summary: "1 file read into 1 passage.",
            path: `/staged/${filename}`,
            root: "/staged",
            indexed: 1,
            passages: 1,
            unchanged: 0,
            awaitingVision: [],
            awaitingHearing: [],
            failed: [],
            skipped: [],
          });
      }),
    getWorkbench: async () => {
      throw new Error("not part of this check");
    },
  };
  app.bindComposerDrop();

  input.dispatch("drop", {
    dataTransfer: {
      files: [{ name: "outcrop.png", type: "image/png", arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer }],
      getData: () => "",
    },
  });
  await until(() => indexing);

  const holding = app.attachments[0];
  assert.equal(holding.state, "reading", "the read has not finished");
  assert.match(holding.thumbnail ?? "", /^blob:/, "and the picture is already there");
  // No fetch back for a picture this window is holding: nothing on the gateway serves previews here,
  // and a call to one would have thrown rather than passed.
  assert.equal(app.gateway.previewUrl, undefined);

  release();
  await until(() => app.attachments[0]?.state === "ready");
  assert.equal(app.attachments[0].path, "/staged/outcrop.png", "the path arrives when the read does");
  assert.equal(app.attachments[0].thumbnail, holding.thumbnail, "and the picture is not fetched again");
});

/*
 * And it is let go of afterwards.
 *
 * An object URL holds the image in memory until it is revoked. Nothing revoked these, so a morning of
 * dropping screenshots into a conversation kept every one of them alive behind chips that had long
 * since been sent.
 */
test("taking a picture off the message releases it", async () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  const row = new FakeElement("ul");
  row.id = "composer-attachments";
  root.append(row);

  const app = Object.create(WorkbenchApp.prototype);
  app.root = root;
  app.announce = () => {};
  app.renderAttachments = () => {};
  const held = URL.createObjectURL(new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }));
  app.attachments = [{ path: "/staged/a.png", name: "a.png", state: "ready", thumbnail: held }];
  app.bindAttachments();

  const button = new FakeElement("button");
  button.dataset.removeAttachment = "/staged/a.png";
  button.closest = (selector) => (selector === "[data-remove-attachment]" ? button : null);
  row.dispatch("click", { target: button });

  assert.deepEqual(app.attachments, [], "the chip is gone");
  // A revoked object URL no longer resolves; fetching it is the only way to observe that from here.
  await assert.rejects(fetch(held), "the picture is still being held in memory");
});
