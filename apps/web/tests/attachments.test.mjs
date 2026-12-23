import assert from "node:assert/strict";
import test from "node:test";

import { attachedPaths, iconFor, isPicture, nameOf, renderAttachments, stateFromReport } from "../dist/src/attachments.js";
import { installFakeDOM } from "./dom-fixture.mjs";

function collect(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) collect(child, predicate, found);
  return found;
}
const text = (root) => collect(root, () => true).map((n) => n.textContent).join(" ");

const at = (over = {}) => ({ path: "/Users/x/Reports/q3.pdf", name: "q3.pdf", state: "ready", ...over });

test("a dropped path is identified by its own name, not its location", () => {
  assert.equal(nameOf("/Users/x/Reports/q3.pdf"), "q3.pdf");
  assert.equal(nameOf("/Users/x/Reports/"), "Reports");
  assert.equal(nameOf("bare.txt"), "bare.txt");
});

test("the glyph says what kind of thing was dropped", () => {
  assert.equal(iconFor("q3.pdf"), "📕");
  assert.equal(iconFor("photo.HEIC"), "🖼");
  assert.equal(iconFor("deck.pptx"), "📽");
  assert.equal(iconFor("numbers.csv"), "📊");
  // A folder arrives with no extension at all, and it is the commonest thing to drop.
  assert.equal(iconFor("Reports"), "📁");
});

test("the row hides itself when nothing is attached, so the composer keeps its shape", () => {
  const { FakeElement } = installFakeDOM();
  const row = new FakeElement("ul");
  renderAttachments(row, []);
  assert.equal(row.hidden, true);
  renderAttachments(row, [at()]);
  assert.equal(row.hidden, false);
});

test("a chip says what it is, how far it has got, and how to take it off", () => {
  const { FakeElement } = installFakeDOM();
  const row = new FakeElement("ul");
  renderAttachments(row, [at({ state: "reading" })]);

  assert.match(text(row), /q3\.pdf/);
  assert.match(text(row), /reading…/);

  // Ready is the ordinary state, so it says nothing: a label repeating it on every chip is width spent
  // saying what the absence of a problem already says.
  const done = new FakeElement("ul");
  renderAttachments(done, [at()]);
  assert.equal(text(done).includes("ready"), false);
  // Named for what it removes: twenty-four buttons all announcing "Remove" is the defect the Retire
  // buttons had, and one attachment row is where it starts.
  const remove = collect(row, (n) => n.dataset?.removeAttachment)[0];
  assert.equal(remove.attributes.get("aria-label"), "Remove q3.pdf");
  assert.equal(remove.dataset.removeAttachment, "/Users/x/Reports/q3.pdf");
});

test("a file that could not be read stays on screen and says so", () => {
  const { FakeElement } = installFakeDOM();
  const row = new FakeElement("ul");
  renderAttachments(row, [at({ state: "failed", detail: "no permission to read that" })]);
  // Removing it would look like the drop never happened, and the person needs to know that *this* file
  // is the one the model will not have.
  const chip = collect(row, (n) => n.dataset?.state)[0];
  assert.equal(chip.dataset.state, "failed");
  assert.match(text(row), /no permission to read that/);
});

test("only what was actually read travels with the message", () => {
  // A path the model cannot retrieve is one it will be tempted to invent the contents of, which is the
  // one outcome worse than saying nothing.
  assert.deepEqual(attachedPaths([at()]), ["/Users/x/Reports/q3.pdf"]);
  assert.deepEqual(attachedPaths([at({ state: "failed" }), at({ state: "reading" })]), []);
  assert.deepEqual(attachedPaths([]), []);
});

test("a picture nobody chose a model to look at is not called ready", () => {
  // The indexer walks the picture, records that it needs a vision model, and stores no passages — so the
  // file is in the workspace and says nothing. Reported as "ready", a dropped photograph sent the model
  // hunting the filesystem with shell commands for an image it had never been shown, and the question
  // died waiting on four approvals nobody could see.
  assert.deepEqual(stateFromReport({ passages: 0, unchanged: 0, awaitingVision: ["photo_001.jpg"] }), {
    state: "unread",
    detail: "a picture — choose a model to read it under Knowledge",
  });

  // A folder that held both a document and an unread picture did attach something, so it is ready.
  assert.deepEqual(stateFromReport({ passages: 4, unchanged: 0, awaitingVision: ["cover.png"] }), {
    state: "ready",
  });
  // Nothing new to read because it was all read before is still ready.
  assert.deepEqual(stateFromReport({ passages: 0, unchanged: 3, awaitingVision: [] }), { state: "ready" });
  assert.deepEqual(stateFromReport({ passages: 2 }), { state: "ready" });
});

test("an unread picture does not travel to the model as though it were readable", () => {
  // Naming a file the model cannot retrieve invites it to invent the contents.
  assert.deepEqual(attachedPaths([at({ state: "unread" })]), []);
});

test("a picture shows itself; everything else shows what kind of thing it is", () => {
  // A row of identical glyphs says four files are attached and nothing about which four. With
  // photographs especially the thumbnail is the name — "16750.jpg" identifies nothing.
  assert.equal(isPicture("16750.jpg"), true);
  assert.equal(isPicture("photo.HEIC"), true);
  assert.equal(isPicture("report.pdf"), false);
  assert.equal(isPicture("Reports"), false);

  const { FakeElement } = installFakeDOM();
  const shown = new FakeElement("ul");
  renderAttachments(shown, [at({ name: "16750.jpg", thumbnail: "blob:x" })]);
  const img = collect(shown, (n) => n.tagName?.toLowerCase() === "img")[0];
  assert.equal(img.attributes.get("src") ?? img.src, "blob:x");
  // Decorative: the file name beside it already says what this is.
  assert.equal(img.alt, "");

  // Until the picture arrives the chip keeps its glyph rather than showing a gap.
  const waiting = new FakeElement("ul");
  renderAttachments(waiting, [at({ name: "16750.jpg" })]);
  assert.equal(collect(waiting, (n) => n.tagName?.toLowerCase() === "img").length, 0);
  assert.match(text(waiting), /🖼/);
});

test("a recording nobody can hear does not claim to have been read", () => {
  // The defect a dropped photograph had, one modality over: an audio file produces no passages, no
  // awaitingVision entry and no failure, so it fell through to "ready" and sat in the composer
  // claiming it had been read.
  const one = stateFromReport({ passages: 0, unchanged: 0, awaitingHearing: ["talk.m4a"] });
  assert.equal(one.state, "unread");
  // And it does not send anybody looking for a setting that does not exist. Unlike a picture, no
  // choice of model fixes this one.
  assert.doesNotMatch(one.detail, /choose a model/);

  // Nor does it say nothing here can listen: the samples are read, and only the words are missing.
  assert.match(one.detail, /not transcribed — the samples can be read/);

  // A folder holding a recording *and* readable files has still been read.
  assert.equal(
    stateFromReport({ passages: 4, unchanged: 0, awaitingHearing: ["talk.m4a"] }).state,
    "ready",
  );
});

test("a file the reader refused, or got nothing out of, is not attached as readable", () => {
  // A whitespace-only `blank.md` came back failed "decoded to no text", and a `scan.xyz` came back
  // skipped; both chips said ready and both paths went out in the message.
  assert.deepEqual(
    stateFromReport({ passages: 0, unchanged: 0, awaitingVision: [], failed: [{ path: "/s/blank.md", because: "decoded to no text" }], skipped: [] }),
    { state: "failed", detail: "decoded to no text" },
  );
  assert.deepEqual(
    stateFromReport({ passages: 0, unchanged: 0, skipped: [{ path: "/s/scan.xyz", because: "no reader for .xyz" }] }),
    { state: "failed", detail: "no reader for .xyz" },
  );
  assert.equal(stateFromReport({ passages: 0, failed: [{ path: "/s/x" }] }).detail, "the reader refused it and did not say why");
  // Nothing stored and no reason given is still not ready.
  assert.equal(stateFromReport({ passages: 0, unchanged: 0 }).state, "unread");
  assert.deepEqual(attachedPaths([at({ state: "failed" }), at({ state: "unread" })]), []);
  // Something stored is an attachment even when part of a folder was refused.
  assert.equal(stateFromReport({ passages: 3, failed: [{ path: "/s/blank.md", because: "decoded to no text" }] }).state, "ready");
});

test("zero-passage seismic readiness requires an exact typed inspected source, never ready prose", () => {
  const source = { path: "/survey.sgy", format: "SEG-Y", content_sha256: "a".repeat(64), size_bytes: 100, ready_for: "analysis" };
  const report = { root: "/survey.sgy", passages: 0, unchanged: 0, failed: [], skipped: [], inspected_sources: [source] };
  assert.deepEqual(stateFromReport(report), { state: "ready", detail: "Source inspected; ready for analysis" });
  assert.equal(stateFromReport({ ...report, inspected_sources: [{ ...source, path: "/another.sgy" }] }).state, "unread");
  assert.equal(stateFromReport({ ...report, inspected_sources: undefined, summary: "Ready for analysis" }).state, "unread");
  assert.equal(stateFromReport({ ...report, failed: [{ path: "/survey.sgy", because: "Changed" }] }).state, "failed");
});

test("a chip that failed to read offers to read the file again, when there is a file to read", () => {
  installFakeDOM();
  const root = document.createElement("ul");
  const retried = [];
  renderAttachments(root, [
    { path: "/tmp/dropped/abc/report.pdf", name: "report.pdf", state: "failed", detail: "the reader timed out" },
    { path: "pending:1", name: "empty.txt", state: "failed", detail: "empty" },
    { path: "/tmp/dropped/def/ok.csv", name: "ok.csv", state: "ready" },
  ], undefined, (attachment) => { retried.push(attachment.path); });
  const buttons = collect(root, (n) => n.dataset?.retryAttachment !== undefined);
  assert.deepEqual(buttons.map((b) => b.dataset.retryAttachment), ["/tmp/dropped/abc/report.pdf"], "only the failed file that is on disk");
  buttons[0].dispatch("click");
  assert.deepEqual(retried, ["/tmp/dropped/abc/report.pdf"]);
});
