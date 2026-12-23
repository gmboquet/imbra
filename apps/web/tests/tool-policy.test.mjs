import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";
import {
  evidenceLine,
  readToolPolicy,
  renderToolPolicy,
  standingLine,
} from "../dist/src/tool-policy.js";

function collect(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) collect(child, predicate, found);
  return found;
}

const text = (root) => collect(root, () => true).map((n) => n.textContent).join(" ");


// Synthetic chronological split with too few matches to enable routing.
const SAMPLE = {
  episodes: 40,
  trained: 28,
  held_out: 12,
  matched: 9,
  matches_needed: 20,
  coverage: 0.75,
  value: null,
  logged: null,
  weighted: {
    value: 1,
    logged: 1,
    agreement: 0.25,
    episodes: 12,
    verdict: "Both choices scored equally on all 12 test episodes.",
  },
  may_route: false,
  verdict: "The sample policy matched 9 episodes, against the 20 needed.",
};

test("a workspace that has never called a tool says so, rather than showing an empty measurement", () => {
  const absent = readToolPolicy(null);
  assert.equal(absent.present, false);
  assert.match(standingLine(absent), /No tool has been called here yet/);
});

test("the first line says what is actually happening, before how well it scored", () => {
  const refusing = readToolPolicy(SAMPLE);
  assert.match(standingLine(refusing), /^Tools are offered in their usual order\./, "the answer comes first");
  assert.match(standingLine(refusing), /40 tool calls/);
});

// A licensed policy reorders the tools a session offers. It does not choose, and it does not withhold
// — the model still picks, from the same set. Saying "choosing tools" would overstate an intervention
// deliberately built to be the weakest one that could work.
test("a licensed policy says what it actually does, which is reorder", () => {
  const licensed = readToolPolicy({ ...SAMPLE, episodes: 80, trained: 48, held_out: 32, may_route: true, value: 0.9, logged: 0.7, matched: 24 });
  const line = standingLine(licensed);
  assert.match(line, /Offering the tools that have worked here first/);
  assert.match(line, /The model still chooses/, "it orders, it does not decide");
  assert.match(line, /nothing is withheld/, "and it cannot make a tool unreachable");
});

// The mistake this panel would otherwise hide: the module underneath once reported a perfect score by
// scoring the very episodes it had been fitted on.
test("the evidence line says the fit and the score never saw the same episode", () => {
  const line = evidenceLine(readToolPolicy(SAMPLE));
  assert.match(line, /Fitted on 28, scored on the 12 that came after/);
  assert.match(line, /never the same episode twice/);
});

// The match threshold should appear only once, even when the policy supplies its own verdict.
test("the match count is given once, by whichever line owns the gate", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderToolPolicy(root, readToolPolicy(SAMPLE));
  const matches = text(root).match(/against the 20 needed/g) ?? [];
  assert.equal(matches.length, 1, `said ${matches.length} times`);
});

test("a perfect-looking score is shown against what actually happened, not alone", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderToolPolicy(root, readToolPolicy(SAMPLE));
  const rendered = text(root);
  // 1.000 on its own reads as a perfect policy. It is agreement with the log, which scored the same.
  assert.match(rendered, /1\.000 against what actually happened, 1\.000/);
  assert.match(rendered, /no improvement/);
  assert.doesNotMatch(rendered, /an improvement/);
});

test("a policy that genuinely beats the log is allowed to say so", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderToolPolicy(root, readToolPolicy({ ...SAMPLE, weighted: { ...SAMPLE.weighted, value: 0.88, logged: 0.61 } }));
  assert.match(text(root), /0\.880 against what actually happened, 0\.610 — an improvement/);
});

test("the daemon's own reason is shown, not a paraphrase of it", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderToolPolicy(root, readToolPolicy(SAMPLE));
  assert.match(text(root), /matched 9 episodes, against the 20 needed/);
});

test("a caveat that only repeats the verdict is absent, and survives being absent", () => {
  const policy = readToolPolicy(SAMPLE);
  assert.equal(policy.caveat, null, "the daemon omits it when it would repeat the verdict");
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  assert.doesNotThrow(() => renderToolPolicy(root, policy));
});

test("a malformed or older document renders as absent rather than throwing", () => {
  for (const raw of [undefined, "nonsense", [], 42, { episodes: "many" }]) {
    const policy = readToolPolicy(raw);
    const { FakeElement } = installFakeDOM();
    const root = new FakeElement("section");
    assert.doesNotThrow(() => renderToolPolicy(root, policy), `on ${JSON.stringify(raw)}`);
  }
  // An object is "present" even if its fields are junk; it must simply not claim a measurement.
  assert.equal(readToolPolicy({ episodes: "many" }).episodes, 0);
  assert.equal(readToolPolicy({ episodes: "many" }).value, null);
});

test("a weighted estimate missing its numbers is not rendered as a comparison", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderToolPolicy(root, readToolPolicy({ ...SAMPLE, weighted: { ...SAMPLE.weighted, value: null } }));
  assert.doesNotMatch(text(root), /against what actually happened/);
});

// Enough observations to measure an effect, but the two strategies tie.
test("a policy with plenty of evidence that is merely no better says so", () => {
  const measured = readToolPolicy({
    ...SAMPLE, episodes: 1000, trained: 700, held_out: 300, matched: 270,
    coverage: 0.9, value: 0.85, logged: 0.85, may_route: false,
    verdict: "The two sample policies scored equally.",
  });
  const line = standingLine(measured);
  assert.match(line, /no better than what is already happening/);
  assert.match(line, /nothing to gain/);
  assert.doesNotMatch(line, /not yet enough/, "more work cannot help here");
});

test("a young corpus is still told that more work will help", () => {
  const young = readToolPolicy({ ...SAMPLE, value: null, logged: null, may_route: false });
  assert.match(standingLine(young), /not yet enough to do better/);
});

// Count the failed cases where a different choice might improve the result.
test("how much there was to win is shown beside whether any was won", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderToolPolicy(host, readToolPolicy({
    episodes: 800, trained: 600, held_out: 200, matched: 180, matches_needed: 20,
    coverage: 0.9, value: 0.975, logged: 0.96, may_route: true, verdict: "v",
    headroom: {
      failures: 8, repeated: 5, diverged: 3, available: 0.04,
      verdict: "8 held-out calls failed. The largest possible gain is 4 points on the mean.",
    },
  }));
  assert.match(text(host), /8 held-out calls failed/);
  assert.match(text(host), /4 points on the mean/);
  assert.equal(collect(host, (n) => n.dataset?.headroom === "some").length, 1);
});

test("a policy that would repeat every mistake is marked as having found none", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderToolPolicy(host, readToolPolicy({
    episodes: 100, trained: 70, held_out: 30, matched: 25, matches_needed: 20, coverage: 0.83,
    value: 0.9, logged: 0.9, may_route: false, verdict: "v",
    headroom: { failures: 3, repeated: 3, diverged: 0, available: 0.1, verdict: "3 failed; it would repeat all three." },
  }));
  assert.equal(collect(host, (n) => n.dataset?.headroom === "none").length, 1);
});

test("a daemon that does not measure headroom shows no line for it", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderToolPolicy(host, readToolPolicy({
    episodes: 100, trained: 70, held_out: 30, matched: 25, matches_needed: 20,
    coverage: 0.83, value: 0.9, logged: 0.9, may_route: false, verdict: "v",
  }));
  assert.equal(collect(host, (n) => n.dataset?.headroom !== undefined).length, 0);
});

// Keep the replay qualification alongside the score.
test("the replay numbers travel with what they are worth", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderToolPolicy(root, readToolPolicy({
    episodes: 100, trained: 70, held_out: 30, matched: 25, matches_needed: 20,
    coverage: 0.83, value: 0.88, logged: 0.88, may_route: false,
    verdict: "The sample policy tied the recorded baseline.",
    replay_verdict:
      "The model selected the logged actions without randomization. " +
      "Excluded 7 episodes recorded under the new ordering.",
  }));
  const said = text(root);
  assert.match(said, /selected the logged actions without randomization/);
  assert.match(said, /Excluded 7 episodes recorded under the new ordering/);
});

// Duplicate qualifications should appear once.
test("a caveat that is the replay verdict word for word is said once", () => {
  const { FakeElement } = installFakeDOM();
  const same = "The weighted score uses only the matching sample episodes.";
  const root = new FakeElement("section");
  renderToolPolicy(root, readToolPolicy({ ...SAMPLE, caveat: same, replay_verdict: same }));
  assert.equal(collect(root, (n) => n.textContent === same).length, 1);
  const different = new FakeElement("section");
  renderToolPolicy(different, readToolPolicy({ ...SAMPLE, caveat: "A different caveat.", replay_verdict: same }));
  assert.equal(collect(different, (n) => n.textContent === "A different caveat.").length, 1, "a caveat of its own is still shown");
  assert.equal(collect(different, (n) => n.textContent === same).length, 1);
});

// A daemon that does not send it says nothing extra, rather than an empty line under the numbers.
test("an older daemon that sends no replay verdict adds no blank line", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderToolPolicy(root, readToolPolicy({
    episodes: 100, trained: 70, held_out: 30, matched: 25, matches_needed: 20,
    coverage: 0.83, value: 0.9, logged: 0.8, may_route: true, verdict: "an improvement",
  }));
  assert.doesNotMatch(text(root), /set aside/);
});
