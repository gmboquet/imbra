import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";
import { HABITS_SHOWN, habitInWords, readRecogniser, renderRecogniser } from "../dist/src/recogniser.js";

function collect(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) collect(child, predicate, found);
  return found;
}

const text = (root) => collect(root, () => true).map((n) => n.textContent).join(" ");

// Synthetic engine capabilities and deterministic recognition errors.
const INSTALLED = {
  installed: true,
  engine: "sample-ocr 1.0.0",
  languages: ["eng", "fra", "spa"],
  confusions: [],
  measured: false,
  last_measured: null,
};

const MEASURED = {
  ...INSTALLED,
  measured: true,
  confusions: [
    { from: "o", to: "a", seen: 12 },
    { from: "r", to: "n", seen: 7 },
    { from: "", to: "i", seen: 4 },
    { from: "x", to: "", seen: 1 },
  ],
  last_measured: {
    at: "2030-04-01T12:00:00.000Z",
    summary: "Checked ten synthetic pages.\nThe test repair corrected 2 words and introduced no errors.",
    accepted: true,
  },
};

function render(document) {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderRecogniser(root, readRecogniser(document));
  return root;
}

/*
 * "o→a" is how the table is stored and is backwards to read: the left side is what came out of the
 * engine, which is the second thing that happened.
 */
test("a habit is stated the way round somebody reads it", () => {
  assert.equal(habitInWords({ from: "o", to: "a", seen: 8 }), 'reads “a” as “o”');
  assert.equal(habitInWords({ from: "", to: "i", seen: 3 }), 'drops the letter “i”');
  assert.equal(habitInWords({ from: "x", to: "", seen: 2 }), 'adds a stray “x”');
});

/*
 * A fact about the machine, said plainly. Left silent the panel would read as "no scans here", which
 * is a different and much rarer thing.
 */
test("a machine with no recogniser says so, and offers nothing to press", () => {
  const root = render({ installed: false, engine: null, languages: [], confusions: [], measured: false });
  assert.match(text(root), /No text recogniser is installed/);
  assert.equal(collect(root, (n) => n.dataset?.measureRecogniser !== undefined).length, 0);
});

test("the engine and what it can read are named", () => {
  const rendered = text(render(INSTALLED));
  assert.match(rendered, /sample-ocr 1\.0\.0/);
  assert.match(rendered, /reading eng, fra, spa/);
});

/*
 * The ordinary state, and the one most worth being honest about: the recogniser reports how sure it
 * is of every word, and nothing has confirmed it is right to be.
 */
test("an unmeasured engine says that its own confidence is unchecked", () => {
  const rendered = text(render(INSTALLED));
  assert.match(rendered, /never been checked here/);
  assert.match(rendered, /nothing has confirmed that it is right to be/);
  assert.match(rendered, /nothing leaves this machine/);
  const [button] = collect(render(INSTALLED), (n) => n.dataset?.measureRecogniser !== undefined);
  assert.equal(button.textContent, "Check it against what is here");
});

test("a measured engine lists its habits with how often each was seen", () => {
  const rendered = text(render(MEASURED));
  assert.match(rendered, /reads “a” as “o”/);
  assert.match(rendered, /12×/);
  assert.match(rendered, /drops the letter “i”/);
  assert.match(rendered, /4×/);
});

/*
 * Each habit is six words and a count. Eight of them as the bordered cards the other admin panels use
 * ran this panel to 1,194 pixels — most of a screen given over to a diagnostic detail.
 */
test("the habits are a compact list and the tail is counted rather than listed", () => {
  const many = {
    ...MEASURED,
    confusions: Array.from({ length: 20 }, (_, i) => ({ from: "abcdefghijklmnopqrst"[i], to: "x", seen: 20 - i })),
  };
  const root = render(many);
  // Case-insensitively: a real DOM upper-cases `tagName` and this fixture keeps whatever
  // `createElement` was given, so matching exactly would test the fixture rather than the panel.
  const tag = (node, name) => (node.tagName ?? "").toLowerCase() === name;
  const rows = collect(root, (n) => tag(n, "li"));
  assert.equal(rows.length, HABITS_SHOWN);
  assert.match(text(root), new RegExp(`And ${20 - HABITS_SHOWN} more of the same kind`));
  const [list] = collect(root, (n) => tag(n, "ul"));
  assert.match(list.className, /plain-list/, "the compact list, not the card list");
  assert.ok(!/admin-jobs/.test(list.className));
});

/*
 * The safety property, said where somebody reading a corrected page will look for it. "Trust us" is
 * not an adequate account of why this is not a machine for altering documents.
 */
test("the panel says what repair will and will not touch", () => {
  assert.match(text(render(MEASURED)), /A word the store recognises is never rewritten/);
});

test("the last check is shown with its date and its own words", () => {
  const rendered = text(render(MEASURED));
  assert.match(rendered, /Last checked 2030-04-01/);
  assert.match(rendered, /corrected 2 words and introduced no errors/);
});

// Measured on rendered pages, which are cleaner than real scans. Saying so is the difference between
// a figure somebody can use and one they will over-trust.
test("the limits of the measurement travel with the offer to run it", () => {
  assert.match(text(render(MEASURED)), /cleaner than real scans, so what it reports is an upper bound/);
  const [button] = collect(render(MEASURED), (n) => n.dataset?.measureRecogniser !== undefined);
  assert.equal(button.textContent, "Check it again");
});

test("a malformed or older document renders as no recogniser rather than throwing", () => {
  for (const raw of [undefined, null, "nonsense", 42, [], [{}], { installed: "yes" }, { installed: true, confusions: "x" }]) {
    assert.doesNotThrow(() => render(raw), `on ${JSON.stringify(raw)}`);
  }
  assert.equal(readRecogniser(undefined), null);
  assert.deepEqual(readRecogniser({ installed: true, confusions: [{ from: 1 }] })?.confusions, []);
});

test("a check that changed nothing is still reported, rather than looking like a failure", () => {
  const refused = {
    ...MEASURED,
    last_measured: {
      at: "2030-04-01T12:00:00.000Z",
      summary: "The trial corrected 0 words and introduced 0 errors on five synthetic pages.",
      accepted: false,
    },
  };
  assert.match(text(render(refused)), /corrected 0 words and introduced 0 errors/);
});

/* ------------------------------------------------------------------------- pressing it a second time */

import { REPEATABLE_COMMANDS, SLOW_COMMANDS } from "../dist/src/app.js";

/*
 * The defect this pins, found by pressing the button twice.
 *
 * The daemon returns the cached receipt for an idempotency key it has already seen, and the client
 * keyed on the command type plus its payload. For a measurement with an empty payload that key never
 * changes, so the second press of "Check it again" returned the first press's receipt: the button
 * reported success, the panel did not move, and nothing said why. Right for a revoke, wrong for
 * anything whose own label invites a second press.
 */
test("a command that invites a second press is not deduplicated into silence", () => {
  assert.ok(REPEATABLE_COMMANDS.has("optical.measure"));
  assert.ok(REPEATABLE_COMMANDS.has("corpus.rebuild"));
  assert.ok(REPEATABLE_COMMANDS.has("history.import"), "its own button says it is safe to run again");
});

/*
 * The other half matters more. A duplicate revoke, delete, promotion or training run is not
 * recoverable by asking again, and those must keep the key that makes a lost response harmless.
 */
test("destructive commands keep the key that makes a retry harmless", () => {
  for (const command of [
    "knowledge.delete",
    "knowledge.promote",
    "device.revoke",
    "training.start",
    "training.rollback",
    "feedback.withdraw",
    "problem.submit",
  ]) {
    assert.ok(!REPEATABLE_COMMANDS.has(command), `${command} must not be re-runnable on a retry`);
  }
});

// Measuring the recogniser renders and re-reads sixteen pages: about fifty seconds here, and longer on
// a slower machine or a larger corpus. A sixty-second deadline on it was true of this laptop only.
test("the slow commands are given a deadline that admits how slow they are", () => {
  assert.ok(SLOW_COMMANDS.has("optical.measure"));
  for (const command of SLOW_COMMANDS) {
    assert.ok(REPEATABLE_COMMANDS.has(command), `${command} is slow, so it had better be safe to repeat`);
  }
});

/*
 * The daemon has published `trainable` and `corrected_pages` since they were added, and the panel
 * rendered neither — so the count of pages somebody answered by hand, which is the whole of what this
 * machine knows about its own reader and the thing a person adds to by correcting one, appeared
 * nowhere at all. Nor did the reason the reader improves the way it does.
 */
test("the panel says how many pages were answered by hand, and what they do", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderRecogniser(root, readRecogniser({
    installed: true, engine: "sample-ocr 1.0.0", languages: ["eng"], measured: true,
    trainable: false, corrected_pages: 6, confusions: [],
  }));
  const said = text(root);
  assert.match(said, /6 pages answered by hand/);
  // A program ships fixed. Saying so is what makes the repair layer below it make sense.
  assert.match(said, /cannot be fitted/);
  assert.match(said, /repair layer/);
});

/*
 * A model could be fitted on those pages, and this workspace does not fit one. Said rather than
 * implied: claiming the corrections were training something would be inventing a capability, which is
 * the failure the corrections exist to measure.
 */
test("a reader that could be fitted is not said to be being fitted", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderRecogniser(root, readRecogniser({
    installed: true, engine: "sample-vision:small", languages: [], measured: true,
    trainable: true, corrected_pages: 6, confusions: [],
  }));
  const said = text(root);
  assert.match(said, /could be fitted on/);
  assert.match(said, /nothing here fits one yet/);
});

test("a machine with no answered pages says so, rather than showing a zero", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderRecogniser(root, readRecogniser({
    installed: true, engine: "sample-ocr 1.0.0", languages: [], measured: false,
    trainable: false, corrected_pages: 0, confusions: [],
  }));
  assert.match(text(root), /No page has been answered by hand yet/);
});

/*
 * Two corpora for two kinds of reader.
 *
 * A reader that repairs text learns from (what was read, what it said). A reader that *looks* needs
 * (the picture, what it said) — and until the folder a passage came from was written down, the
 * picture could not be named, so every correction kept the second half and threw away the first. One
 * number would report a workspace as ready to fit something it cannot.
 */
test("a workspace says how many answered pages still have the page itself", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderRecogniser(root, readRecogniser({
    installed: true, engine: "sample-ocr 1.0.0", languages: [], measured: true,
    trainable: false, corrected_pages: 8, pages_with_picture: 2, confusions: [],
  }));
  const said = text(root);
  assert.match(said, /8 pages answered by hand/);
  assert.match(said, /2 of them still have the page itself/);
  assert.match(said, /the rest kept only what the page says/);
});

// Two numbers where one would do is noise. When they agree there is nothing to say.
test("a workspace whose corrections all kept their page says it once", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderRecogniser(root, readRecogniser({
    installed: true, engine: "sample-ocr 1.0.0", languages: [], measured: true,
    trainable: false, corrected_pages: 4, pages_with_picture: 4, confusions: [],
  }));
  const said = text(root);
  assert.match(said, /4 pages answered by hand/);
  assert.doesNotMatch(said, /still have the page itself/);
});

// An older daemon sends no count, and absent must not read as "none of them kept the page".
test("a daemon that does not say is not reported as having lost every page", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderRecogniser(root, readRecogniser({
    installed: true, engine: "sample-ocr 1.0.0", languages: [], measured: true,
    trainable: false, corrected_pages: 0, confusions: [],
  }));
  assert.doesNotMatch(text(root), /still have the page itself/);
});
