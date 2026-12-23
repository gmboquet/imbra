import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";
import { closeCorrection, openCorrection, renderStoredSummary } from "../dist/src/admin-view.js";
import { factRow } from "../dist/src/fact-row.js";

function collect(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) collect(child, predicate, found);
  return found;
}

const text = (root) => collect(root, () => true).map((n) => n.textContent).join(" ");
const find = (root, key) => collect(root, (n) => n.dataset?.[key] !== undefined);

/*
 * Three facts, one of each kind the store actually holds. The rows these were written against lived
 * in Settings, which listed every fact a second time; they are the Facts rows now, and what those
 * rows said about a fact is said on these.
 */
const CLAIMS = [
  {
    claim_id: "file:aaa#r5.0",
    statement: "The promotion gate refuses without enough held-out data.\nAnd a second line of it.",
    state: "asserted", confidence: 0.9, evidence_ids: ["agent://runtime:indexer"],
    basis: "decoded", source: "docs/architecture.md",
  },
  {
    claim_id: "file:bbb#r5.0",
    statement: "MISSISSIPPI CANYON BLOCK 194",
    state: "asserted", confidence: 0.71, evidence_ids: ["agent://runtime:indexer"],
    basis: "recognized", source: "scans/sheet7.png", recognized_by: "tesseract 5.5.2",
    limits: "Recognised from the picture rather than read from text, so the glyphs may be wrong.",
  },
  {
    claim_id: "file:ccc#r5.0",
    statement: "A photograph of a coastline at dusk.",
    state: "asserted", confidence: 0.6, evidence_ids: ["agent://runtime:indexer"],
    basis: "described", source: "photos/gulf.jpg", described_by: "base3.6:27b", modality: "image",
  },
];

function render(claims = CLAIMS) {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("ul");
  for (const claim of claims) root.append(factRow(claim, { armed: null, warning: null }));
  return root;
}

/*
 * All of this was in the document since the Knowledge view was written and none of it reached the
 * screen, so 273 rows read identically whether the words were parsed out of a Word file, guessed off a
 * scan, or invented by a model looking at a photograph.
 */
test("a row says where it came from, how, and by which reader", () => {
  const rendered = text(render());
  assert.match(rendered, /read from docs\/architecture\.md/);
  assert.match(rendered, /from scans\/sheet7\.png/);
  assert.match(rendered, /recognised by tesseract 5\.5\.2/);
  assert.match(rendered, /described by base3\.6:27b/);
  // The recorder every indexed fact cites is who did the reading, not where it was read.
  assert.doesNotMatch(rendered, /agent:\/\/runtime:indexer/);
});

// The part that says how far to trust everything above it: on the line that says where the claim was
// read, for whoever points at it, rather than printed under every row of a document.
test("what the extractor did not read travels with the claim", () => {
  const titles = [];
  const walk = (node) => { if (node.title) titles.push(node.title); for (const child of node.children ?? []) walk(child); };
  walk(render());
  assert.ok(titles.some((title) => /the glyphs may be wrong/.test(title)));
});

/*
 * The Facts heading has said "any of them can be corrected here" since it was written; a wrong fact
 * could be corrected there and only retired in Settings, behind a collapsed section.
 */
test("every row offers to correct it and to retire it", () => {
  const root = render();
  assert.equal(find(root, "correctClaim").length, CLAIMS.length);
  assert.equal(find(root, "retireClaim").length, CLAIMS.length);
  const [first] = find(root, "correctClaim");
  assert.match(first.getAttribute("aria-label"), /^Correct: The promotion gate refuses/);
});

/* ------------------------------------------------------------------------------------- the editor */

function row() {
  const { FakeElement } = installFakeDOM();
  return new FakeElement("li");
}

/*
 * The rows are truncated by design, because a store is read by scanning it. A correction typed against
 * a truncated view is a correction that silently deletes everything below the fold.
 */
test("the editor opens holding the whole claim, not the headline", () => {
  const host = row();
  const whole = "First line.\nSecond line.\nThird line, which the row would never show.";
  const field = openCorrection(host, { id: "file:aaa#r5.0", text: whole });
  assert.equal(field.value, whole);
  assert.equal(field.dataset.correctionFor, "file:aaa#r5.0");
});

test("opening twice focuses the editor rather than stacking a second one over the first", () => {
  const host = row();
  openCorrection(host, { id: "x", text: "one" });
  openCorrection(host, { id: "x", text: "one" });
  assert.equal(find(host, "correction").length, 1, "two fields disagreeing about one claim is not a choice");
});

test("cancelling discards the editor and leaves the row intact", () => {
  const host = row();
  openCorrection(host, { id: "x", text: "one" });
  closeCorrection(host);
  assert.equal(find(host, "correction").length, 0);
});

/*
 * Superseding rather than overwriting is the store's own discipline, and somebody typing into this box
 * is entitled to know it before they press save — including that a corrected scan teaches the
 * recogniser, which is a use of their words they did not ask for and should be told about.
 */
test("the editor says what saving will do, before it is done", () => {
  const host = row();
  openCorrection(host, { id: "x", text: "one", recognized: true });
  const said = text(host);
  assert.match(said, /keeps the old one, marked superseded/);
  // "picture" was the wrong noun the moment a scan of a document was not a picture and a transcript
  // was not either. What the sentence is about is a page whose words were recognised.
  assert.match(said, /read off a scan/);
  assert.match(said, /the next check of the recogniser measures against it/);
  // And only for such a page: a spreadsheet row's editor is not three lines about scans.
  const plain = row();
  openCorrection(plain, { id: "y", text: "two" });
  assert.doesNotMatch(text(plain), /read off a scan/);
  assert.match(text(plain), /keeps the old one, marked superseded/);
});

/*
 * A confirmation has to be as easy to give as a correction, or the measurement built from them is
 * worthless: people press a button to fix something wrong far more often than to bless something
 * right, so a population of only corrections reports every prediction as refuted.
 *
 * Saving the text unchanged already meant "this is right" -- the daemon used to refuse it outright as
 * "That is what it already says" -- and nobody would ever guess that, or do it on purpose.
 */
test("the editor offers a way to say the claim is already right", () => {
  const host = row();
  openCorrection(host, { id: "file:ccc#r1.0", text: "one" });
  const confirm = find(host, "confirmClaim")[0];
  assert.ok(confirm, "there is a confirm action");
  assert.equal(confirm.dataset.confirmClaim, "file:ccc#r1.0", "named for this claim, like the others");
  assert.match(confirm.textContent, /already right/);
  // And the note says both answers count, since that is the whole reason this button exists.
  assert.match(text(host), /correction or a confirmation/);
});

test("the editor offers a save and a cancel, both named for this claim", () => {
  const host = row();
  openCorrection(host, { id: "file:bbb#r5.0", text: "one" });
  assert.equal(find(host, "saveCorrection")[0]?.dataset.saveCorrection, "file:bbb#r5.0");
  assert.equal(find(host, "cancelCorrection")[0]?.dataset.cancelCorrection, "file:bbb#r5.0");
});

test("a store with nothing in it still says so rather than rendering nothing", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("div");
  renderStoredSummary(root, 0);
  assert.match(text(root), /Nothing has been stored yet/);
});

/*
 * The defect this pins, found by typing into the editor in a browser.
 *
 * The document is polled and the poll rebuilds this list, so an open editor and everything typed into
 * it vanished a second or two after it was opened, with no message and nothing to recover. Redrawing
 * it faithfully would not be enough either: the list reorders as the store changes, so the row under
 * the cursor can become a different claim mid-sentence.
 */
test("a redraw does not destroy what somebody is typing", async () => {
  const { FakeElement } = installFakeDOM();
  const { WorkbenchApp } = await import("../dist/src/app.js");
  const root = new FakeElement("main");
  for (const [tag, id] of [["ul", "claim-list"], ["p", "claim-count"], ["button", "claim-more"], ["ul", "gap-list"], ["p", "gap-empty"]]) {
    const node = new FakeElement(tag);
    node.id = id;
    root.append(node);
  }
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    root, state: { knowledge: { claims: CLAIMS, gaps: [] } }, claimQuery: "", claimsShown: 25, storeHits: null, armedRetire: null, info: null,
  });
  app.renderKnowledge();
  const list = root.querySelector("#claim-list");
  const [row] = collect(list, (n) => n.dataset?.claimId === CLAIMS[0].claim_id);
  openCorrection(row, { id: CLAIMS[0].claim_id, text: "half a correction, still being typed" });

  app.renderKnowledge();
  const field = collect(list, (n) => n.dataset?.correctionFor !== undefined)[0];
  assert.ok(field, "the editor survived the redraw");
  assert.equal(field.value, "half a correction, still being typed");

  // And it un-freezes the moment the editor goes away, or the panel would stay stale forever.
  closeCorrection(row);
  app.state = { knowledge: { claims: [CLAIMS[1]], gaps: [] } };
  app.renderKnowledge();
  assert.equal(find(list, "claimId").length, 1, "the list redraws again once nobody is typing");
});
