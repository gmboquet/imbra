import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();
/*
 * The DOM's `closest`, which the fixture leaves out: the list's controls are handled by delegation, and
 * delegation finds the control and the row by walking up from what was pressed.
 */
FakeElement.prototype.closest = function closest(selector) {
  for (let at = this; at; at = at.parentElement) {
    const parent = at.parentElement;
    if (parent && parent.querySelectorAll(selector).includes(at)) return at;
  }
  return null;
};

const { factRow, retireWarnings, fileNameOf, doubtfulIn } = await import("../dist/src/fact-row.js");
const { WorkbenchApp } = await import("../dist/src/app.js");

/*
 * Info › Facts, the one list of what the store holds.
 *
 * The same claims were listed twice — here and in Settings › Stored knowledge, both "Showing 25 of 90
 * stored" — each titled with the statement as stored (1,972 characters of a grid), the source shown as
 * `agent://runtime:indexer`, and "Show in Files" and "Correct" 0px apart. A wrong fact could be
 * corrected here and only retired in Settings, under "Advanced runtime settings".
 */

const every = (n) => [n, ...(n.children ?? []).flatMap(every)];
const words = (n) => every(n).map((x) => x.textContent ?? "").join(" ");
const byData = (root, key) => every(root).filter((n) => n.dataset?.[key] !== undefined);

const GRID = {
  claim_id: "file:aaaaaaaaaaaaaaaaaaaaaaaa#r14.0",
  statement: "DSAA\n60 40\n0 59\n0 39\n0 100\n10 20 30 40 50 60",
  state: "asserted", confidence: 0.9, evidence_ids: ["agent://runtime:indexer"], basis: "decoded", modality: "text",
  source: "bathymetry.grd", source_path: "/Users/me/.mixle-agent/daemon/upload-groups/bbbb0001/bathymetry.grd",
};
const POROSITY = {
  claim_id: "file:porosity#r1.0",
  statement: "well,depth_m,porosity\nL-30,2100,0.18\nB-41,1980,0.21\nL-30,2250,0.12",
  state: "asserted", confidence: 0.9, evidence_ids: ["agent://runtime:indexer"], basis: "decoded",
  source: "porosity.csv", source_path: "/Users/me/data/porosity.csv",
};
const REMEMBERED = {
  claim_id: "remembered:bbbbbbbbbbbbbbbbbbbbbbbb",
  statement: "The sample grid reader requires revision before integration.",
  state: "asserted", confidence: 0.9, basis: "claimed",
  evidence_ids: ["mixle-agent://run/run-00000000-0000-4000-8000-000000000007#assistant_text:2"],
};

test("a grid is titled by what it is, with its numbers folded under it", () => {
  const row = factRow(GRID, { armed: null, warning: null });
  const title = every(row).find((n) => n.tagName === "strong");
  assert.equal(title.textContent, "A 60×40 grid of numbers");
  const values = every(row).find((n) => n.tagName === "details");
  assert.equal(values.children[0].textContent, "Show values");
  assert.equal(values.children[1].textContent, GRID.statement, "the stored text, whole, one press away");
});

test("a table is drawn as a table in its row", () => {
  const row = factRow(POROSITY, { armed: null, warning: null });
  assert.equal(every(row).find((n) => n.tagName === "strong").textContent, "3 rows: well, depth_m, porosity");
  assert.deepEqual(every(row).filter((n) => n.tagName === "th").map((n) => n.textContent), ["well", "depth_m", "porosity"]);
  assert.equal(every(row).filter((n) => n.tagName === "td").length, 9);
});

test("a row names the file it was read from, never the recorder every indexed fact cites", () => {
  const said = words(factRow(GRID, { armed: null, warning: null }));
  assert.match(said, /read from bathymetry\.grd · current/);
  assert.doesNotMatch(said, /agent:\/\//);
  // "read from the file" would say it again, less exactly, and so would a percentage.
  assert.doesNotMatch(said, /read from the file|90% confidence/);
  // A source that is an identifier falls back to the file the path names.
  assert.equal(fileNameOf({ source: "agent://runtime:indexer", source_path: "/data/wells/L-30.las" }), "L-30.las");
  assert.equal(fileNameOf({ source: null, source_path: null }), null);
});

/*
 * Found on 2026-09-29: the store's search is led by meaning where its words fall short, so "who is the
 * landowner" lists the K-12 access permit, which holds none of those words. Its row says so on the line
 * that says where it came from, and a row the words found says nothing more than before.
 */
test("a fact only meaning found says so on its source line, and no other row does", () => {
  const permit = {
    claim_id: "file:permit#r21.0", statement: "Access permit for K-12 granted by the example station until 31 March 2027.",
    state: "asserted", confidence: 0.9, evidence_ids: ["agent://runtime:indexer"], basis: "decoded",
    source: "k12-permit.docx", source_path: "/Users/me/k12-permit.docx",
  };
  const found = factRow({ ...permit, found_by: "meaning" }, { armed: null, warning: null });
  const origin = every(found).filter((n) => n.tagName === "span" && /k12-permit\.docx/.test(n.textContent ?? ""));
  assert.deepEqual(origin.map((n) => n.textContent), ["read from k12-permit.docx · current · found by meaning"]);
  assert.doesNotMatch(words(factRow(permit, { armed: null, warning: null })), /by meaning/);
});

test("a fact from a chat says so, and offers the chat", () => {
  const row = factRow(REMEMBERED, { armed: null, warning: null });
  assert.match(words(row), /remembered from a chat/);
  assert.equal(byData(row, "openRun")[0].dataset.openRun, "run-00000000-0000-4000-8000-000000000007");
});

test("a row's controls sit together in one row, Retire beside Correct, each named for the fact", () => {
  const row = factRow(POROSITY, { armed: null, warning: null });
  const actions = every(row).find((n) => n.className === "claim-actions");
  assert.deepEqual(actions.children.map((n) => n.textContent), ["Show in Files", "Correct", "Retire"]);
  const [correct] = byData(row, "correctClaim");
  const [retire] = byData(row, "retireClaim");
  assert.equal(correct.getAttribute("aria-label"), "Correct: 3 rows: well, depth_m, porosity");
  assert.equal(retire.getAttribute("aria-label"), "Retire: 3 rows: well, depth_m, porosity");
});

test("retiring a fact others rest on warns on the control itself", () => {
  const claims = [{ claim_id: "a", evidence_ids: [] }, { claim_id: "b", evidence_ids: ["a"] }];
  const warnings = retireWarnings(claims);
  assert.match(warnings.get("a"), /derive from this one/);
  assert.equal(warnings.has("b"), false);
  const row = factRow({ ...claims[0], statement: "About a.", state: "asserted", confidence: 0.9 }, { armed: null, warning: warnings.get("a") });
  const [retire] = byData(row, "retireClaim");
  assert.match(retire.dataset.warning, /derive from this one/);
  const note = every(row).find((n) => n.id === retire.getAttribute("aria-describedby"));
  assert.ok(note, "the warning is said beside the control, not only in its title");
  // Armed, it says what the second press will do anyway.
  const armed = factRow({ ...claims[0], statement: "About a.", state: "asserted", confidence: 0.9 }, { armed: "a", warning: warnings.get("a") });
  assert.equal(byData(armed, "retireClaim")[0].textContent, "Retire anyway? (click again)");
});

/* ------------------------------------------------------------------------ the list, pressed */

function facts(claims = [GRID, POROSITY, REMEMBERED]) {
  const root = new FakeElement("main");
  for (const [tag, id] of [["input", "claim-search"], ["ul", "claim-list"], ["p", "claim-count"], ["button", "claim-more"], ["ul", "gap-list"], ["p", "gap-empty"]]) {
    const node = new FakeElement(tag);
    node.id = id;
    root.append(node);
  }
  const sent = [];
  const said = [];
  let accept = true;
  const app = Object.create(WorkbenchApp.prototype);
  Object.assign(app, {
    root, state: { knowledge: { claims, gaps: [] } }, claimQuery: "", claimsShown: 25, storeHits: null, armedRetire: null, info: null,
    announce: (line, alert) => said.push({ line, alert }),
    commandAccepted: async (type, payload) => { sent.push([type, payload]); return accept; },
    adminCommand: async (type, payload) => { sent.push([type, payload]); },
    showCorrectedPage: async () => {},
  });
  app.bindClaims();
  app.renderKnowledge();
  const list = root.querySelector("#claim-list");
  const press = (node) => list.dispatch("click", { target: node });
  const retireOf = (id) => byData(list, "retireClaim").find((n) => n.dataset.retireClaim === id);
  return { app, root, list, sent, said, press, retireOf, refuse: () => { accept = false; } };
}

test("Retire in a Facts row asks once more, and only the second press on the same fact retires it", async () => {
  const { press, retireOf, sent } = facts();
  press(retireOf(GRID.claim_id));
  assert.equal(retireOf(GRID.claim_id).textContent, "Confirm retire? (click again)");
  assert.match(retireOf(GRID.claim_id).getAttribute("aria-label"), /^Confirm retire\? \(click again\) — A 60×40 grid of numbers$/);
  assert.deepEqual(sent, []);

  // Another fact pressed arms that one, and the first stands down: one armed control at a time.
  press(retireOf(POROSITY.claim_id));
  assert.equal(retireOf(GRID.claim_id).textContent, "Retire");
  assert.equal(retireOf(POROSITY.claim_id).textContent, "Confirm retire? (click again)");
  assert.deepEqual(sent, []);

  press(retireOf(POROSITY.claim_id));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(sent, [["knowledge.delete", { item_id: POROSITY.claim_id }]]);
});

test("an armed Retire is still armed after the list is redrawn by a poll", () => {
  const { app, press, retireOf } = facts();
  press(retireOf(GRID.claim_id));
  app.renderKnowledge();
  assert.equal(retireOf(GRID.claim_id).textContent, "Confirm retire? (click again)");
  assert.equal(retireOf(GRID.claim_id).dataset.armed, "true");
});

test("after retiring, the keyboard lands on the next fact's Retire rather than the top of the page", async () => {
  const { app, press, retireOf } = facts();
  press(retireOf(GRID.claim_id));
  press(retireOf(GRID.claim_id));
  // The daemon's answer, re-read: the fact is gone.
  app.state = { knowledge: { claims: [POROSITY, REMEMBERED], gaps: [] } };
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(globalThis.document.activeElement, retireOf(POROSITY.claim_id));
});

test("a correction emptied out offers Retire, and Save on an empty box points at it", () => {
  const { list, press, said } = facts();
  const [correct] = byData(list, "correctClaim").filter((n) => n.dataset.correctClaim === POROSITY.claim_id);
  press(correct);
  const editor = byData(list, "correction")[0];
  const field = every(editor).find((n) => n.tagName === "textarea");
  const retire = byData(editor, "retireClaim")[0];
  assert.ok(retire, "the editor has its own Retire");
  assert.equal(retire.hidden, true, "not while there is a correction to save");

  field.value = "   ";
  field.dispatch("input");
  assert.equal(retire.hidden, false, "offered as soon as the box is empty");
  field.value = "Porosity at L-30 is 0.19.";
  field.dispatch("input");
  assert.equal(retire.hidden, true);

  field.value = "";
  retire.hidden = true;
  press(byData(editor, "saveCorrection")[0]);
  assert.equal(said.at(-1).alert, true);
  assert.match(said.at(-1).line, /To remove this fact instead, press Retire under the box/);
  assert.equal(retire.hidden, false);
  assert.equal(globalThis.document.activeElement, retire);
});

test("Retire in the editor is the same two presses, and closes the editor once the fact is gone", async () => {
  const { list, press, sent } = facts();
  press(byData(list, "correctClaim").find((n) => n.dataset.correctClaim === POROSITY.claim_id));
  const editor = byData(list, "correction")[0];
  const retire = byData(editor, "retireClaim")[0];
  retire.hidden = false;
  press(retire);
  assert.equal(retire.textContent, "Confirm retire? (click again)");
  // The row's own Retire is the same fact, so it shows armed too.
  assert.equal(byData(list, "retireClaim").filter((n) => n.dataset.retireClaim === POROSITY.claim_id && n.dataset.armed === "true").length, 2);
  press(retire);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(sent, [["knowledge.delete", { item_id: POROSITY.claim_id }]]);
  assert.equal(byData(list, "correction").length, 0, "the editor went with the fact");
});

test("a retire the store refused leaves the list as it was", async () => {
  const { press, retireOf, refuse, list } = facts();
  refuse();
  press(retireOf(GRID.claim_id));
  press(retireOf(GRID.claim_id));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(retireOf(GRID.claim_id), "still listed");
  assert.equal(byData(list, "claimId").length, 3);
});

test("a note on how a fact was read stays on its source line rather than under every row", () => {
  const note = "The prose as it renders, with the markup removed — headings, emphasis and code fences are not in the stored text. Quotable as a sentence, not byte for byte.";
  const row = factRow({ claim_id: "p1", statement: "The line runs south to north for six kilometres.", state: "asserted", confidence: 0.9,
    evidence_ids: ["agent://runtime:indexer"], basis: "decoded", source: "survey-notes.docx", source_path: "/Users/me/survey-notes.docx", limits: note },
    { armed: null, warning: null });
  assert.equal(every(row).filter((n) => n.tagName === "span" && n.textContent === note).length, 0, "not printed under the row");
  assert.ok(every(row).some((n) => n.tagName === "span" && n.title === note), "but there for whoever points at the source");
});

test("a fact the length of a paragraph is held to a few lines in its row, and pressing it shows the rest", () => {
  const long = { ...POROSITY, claim_id: "p-long", statement: "The sample watershed contains three monitoring wells and two ponds. ".repeat(8), source: "fs20263022.pdf", source_path: "/Users/me/fs.pdf" };
  const row = factRow(long, { armed: null, warning: null });
  const title = every(row).find((n) => n.tagName === "strong");
  assert.ok(title.className.split(" ").includes("fact-long"));
  assert.equal(every(row).filter((n) => n.tagName === "button" && /^Show (all|less)$/.test(n.textContent)).length, 0, "no control is added for it");
  title.dispatch("click");
  assert.ok(title.className.split(" ").includes("fact-open"));
  assert.equal(title.getAttribute("aria-expanded"), "true");
  const short = factRow({ ...REMEMBERED }, { armed: null, warning: null });
  assert.ok(!every(short).find((n) => n.tagName === "strong").className.includes("fact-long"), "a short one is left as it is");
});

/*
 * Found on 2026-09-29: a voice note's "the staff got re-at 42 centimeters" read like any sentence, and two
 * replies took it as "re-set at 42 cm". The engine had put "re" at 53%, and the claim's limits say so.
 */
test("a transcript's doubtful words are underlined where they stand, how unsure on hover", () => {
  const limits = 'Transcribed by speech, which was least sure of "re" (53%), "centimeters" (41%): those words may be misheard, and what they say should not be relied on without the recording.';
  assert.deepEqual(doubtfulIn(limits), [{ word: "re", percent: 53 }, { word: "centimeters", percent: 41 }]);
  assert.deepEqual(doubtfulIn("Transcribed by speech, which reports no confidence."), []);
  const row = factRow({
    claim_id: "file:voice#r14.h1.0", statement: "The outlet stake fell over, and the staff got re-at 42 centimeters.",
    state: "asserted", confidence: 0.6, evidence_ids: ["agent://runtime:indexer"], basis: "described", modality: "audio",
    described_by: "speech", source: "k12-voice.wav", source_path: "/data/k12-voice.wav", limits,
  }, { armed: null, warning: null });
  const marks = every(row).filter((n) => n.className === "doubtful-word");
  assert.deepEqual(marks.map((n) => n.textContent), ["re", "centimeters"], "\"re\" inside \"re-at\" is marked, and nothing inside another word");
  assert.match(marks[0].title, /53%/);
  const title = every(row).find((n) => n.tagName === "strong");
  assert.equal(title.textContent, "The outlet stake fell over, and the staff got re-at 42 centimeters.", "the sentence reads whole");
});
