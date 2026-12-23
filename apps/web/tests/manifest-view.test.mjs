import assert from "node:assert/strict";
import test from "node:test";
import { renderContextChange, renderManifestPayload } from "../dist/src/manifest-view.js";

const payload = {
  receiving_model: "base3.6:27b",
  included: [
    { content_hash: "a".repeat(64), kind: "file", label: "src/app.ts", tokens: 8000, transformation: "head kept, 12000 chars withheld" },
    { content_hash: "b".repeat(64), kind: "instruction", label: "your message", tokens: 200, transformation: "passed whole" },
  ],
  excluded: [{ label: "src/huge.ts", because: "would not fit in the remaining budget" }],
  total_tokens: 8200,
  budget_tokens: 6000,
};

// "What is crowding out my evidence" is why it gets opened.
test("the biggest thing is first, with its share", () => {
  const out = renderManifestPayload(payload);
  const first = out.split("\n").find((l) => l.includes("%"));
  assert.match(first, /src\/app\.ts/);
  assert.match(out, /8000 \(98%\)/);
});

// A manifest listing only what made it in cannot answer the question asked when an answer is wrong.
test("exclusions are shown with their reasons", () => {
  const out = renderManifestPayload(payload);
  assert.match(out, /Left out:/);
  assert.match(out, /src\/huge\.ts — would not fit/);
});

test("going over budget is stated rather than left to be inferred", () => {
  assert.match(renderManifestPayload(payload), /Over budget by 2200 tokens/);
  assert.doesNotMatch(renderManifestPayload({ ...payload, budget_tokens: 20000 }), /Over budget/);
});

test("what was done to each piece travels with it", () => {
  const out = renderManifestPayload(payload);
  assert.match(out, /head kept, 12000 chars withheld/);
  assert.match(out, /aaaaaaaaaaaa/);
});

// A malformed or partial manifest should still render something rather than throwing into the view.
test("a payload missing everything renders a header rather than failing", () => {
  const out = renderManifestPayload({});
  assert.match(out, /unknown model/);
  assert.match(out, /0 of 0 tokens/);
});

/*
 * The change, rendered from the change.
 *
 * The daemon stored this sentence *and* the structured fields it was rendered from, so every fact was
 * recorded twice -- once as `entered`/`left` records and once as English. Measured on a real event
 * log, that made 50 of 59 recorded changes larger than a full snapshot of the context they described,
 * median 1.32x and up to 4.39x, which is the opposite of what a delta is for and of R4's requirement
 * that the cost be proportional to what changed.
 *
 * Invariant IV in the small: nothing durable is a rendering.
 */
const entry = (kind, label, tokens) => ({ kind, label, tokens, content_hash: "a".repeat(64) });

test("a context change reads the way the stored sentence used to", () => {
  const said = renderContextChange({
    tokens_before: 1279,
    tokens_after: 2456,
    unchanged_count: 0,
    retreated: 0,
    entered: [entry("instruction", "your message", 23), entry("knowledge", "notes.jsonl (a passage)", 425)],
    left: [entry("knowledge", "old.jsonl (a passage)", 425)],
  });
  assert.match(said, /Context: 1279 → 2456 tokens \(\+1177\)/);
  // Departures first: what went missing is nearly always why this is opened.
  assert.ok(said.indexOf("Left the context:") < said.indexOf("Entered the context:"));
  assert.match(said, /− knowledge {2}old\.jsonl \(a passage\) {2}\(425 tokens\)/);
  assert.match(said, /\+ instruction {2}your message {2}\(23 tokens\)/);
});

test("a change with nothing in it renders as nothing, not as an empty heading", () => {
  assert.equal(renderContextChange({ tokens_before: 40, tokens_after: 40, entered: [], left: [] }), "");
  assert.equal(renderContextChange({}), "");
});

test("what was summarised rather than dropped is said, since it is not the same thing", () => {
  const said = renderContextChange({ tokens_before: 900, tokens_after: 300, retreated: 2, unchanged_count: 5, entered: [], left: [] });
  assert.match(said, /900 → 300 tokens \(-600\)/);
  assert.match(said, /2 pieces summarised rather than dropped/);
  assert.match(said, /5 unchanged/);
});
