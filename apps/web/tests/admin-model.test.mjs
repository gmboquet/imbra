import assert from "node:assert/strict";
import test from "node:test";

import {
  claimToCorrect,
  confirmationRequired,
  exportConfirmation,
  jobAnnouncement,
  credentialAdvice,
  credentialStatus,
  deletionWarning,
  MASK_PREFIX_LENGTH,
  metricLine,
  promotionOutcome,
  startableFrom,
  protocolVerdict,
} from "../dist/src/admin-model.js";

// ------------------------------------------------------------------------------------ credentials

const SECRET = "demo-" + "x".repeat(24);

test("a credential status never carries the secret, only a prefix", () => {
  const status = credentialStatus({ provider: "external", variable: "EXTERNAL_API_KEY", value: SECRET, local: false });
  assert.equal(status.configured, true);
  assert.equal(status.maskedPrefix, `${SECRET.slice(0, MASK_PREFIX_LENGTH)}…`);
  assert.ok(
    !JSON.stringify(status).includes(SECRET.slice(MASK_PREFIX_LENGTH)),
    "nothing past the prefix may survive into what gets rendered",
  );
});

// A hint that reveals most of a short secret is not a hint.
test("a short key is masked entirely rather than mostly shown", () => {
  const status = credentialStatus({ provider: "x", variable: "X_KEY", value: "abc123", local: false });
  assert.equal(status.configured, true);
  assert.equal(status.maskedPrefix, "…");
});

test("an unset or whitespace key reads as unconfigured, with no prefix at all", () => {
  for (const value of [undefined, "", "   "]) {
    const status = credentialStatus({ provider: "x", variable: "X_KEY", value, local: false });
    assert.equal(status.configured, false, `"${value}" should not count as configured`);
    assert.equal(status.maskedPrefix, null);
  }
});

// "Not configured" sends a person hunting through documentation; naming the variable ends the search.
test("advice for a missing key names the variable to set", () => {
  const missing = credentialStatus({ provider: "external", variable: "EXTERNAL_API_KEY", value: "", local: false });
  assert.match(credentialAdvice(missing), /EXTERNAL_API_KEY is not set/);
  const present = credentialStatus({ provider: "external", variable: "EXTERNAL_API_KEY", value: SECRET, local: false });
  assert.match(credentialAdvice(present), /Read from EXTERNAL_API_KEY/);
});

// ---------------------------------------------------------------------------------------- devices

test("an unsupported protocol fails closed and names both versions", () => {
  assert.deepEqual(protocolVerdict(["1.0.0"], "1.0.0"), { ok: true });
  const bad = protocolVerdict(["1.0.0"], "2.0.0");
  assert.equal(bad.ok, false);
  assert.match(bad.message, /1\.0\.0/);
  assert.match(bad.message, /2\.0\.0/);
});

test("a client that speaks nothing says so rather than rendering an empty list", () => {
  const bad = protocolVerdict([], "1.0.0");
  assert.equal(bad.ok, false);
  assert.match(bad.message, /no protocol version/);
});

// ----------------------------------------------------------------------------------- stored data

const item = (id, provenance = []) => ({ id, summary: "", provenance, supersededBy: null });

// Lineage pointing at nothing is worse than a wrong fact, because a wrong fact can be argued with.
test("deleting an item others derive from warns, and names them", () => {
  const all = [item("a"), item("b", ["a"]), item("c", ["a"])];
  const warning = deletionWarning("a", all);
  assert.ok(warning);
  assert.match(warning, /2 items derive/);
  assert.match(warning, /b, c/);
  assert.match(warning, /Supersede it instead/);
});

test("deleting a leaf item needs no warning", () => {
  assert.equal(deletionWarning("b", [item("a"), item("b", ["a"])]), null);
});

// -------------------------------------------------------------------------------------- training

// "succeeded" is the daemon's own word. The fixture said "finished", which no daemon has ever
// published, so every assertion about a completed job was made against a state that cannot occur.
const job = (over = {}) => ({
  jobId: "j1",
  recipeId: "r1",
  status: "succeeded",
  target: "local",
  estimatedCost: null,
  metric: 0.9,
  metricName: "right tool",
  heldOut: 24,
  incumbentMetric: 0.8,
  promoted: true,
  decisionReason: "right tool 0.9 beats the incumbent's 0.8 on 24",
  error: null,
  ...over,
});

test("local training needs no confirmation; rented hardware does", () => {
  assert.equal(confirmationRequired(job({ target: "local" })), null);
  const remote = confirmationRequired(job({ target: "remote", estimatedCost: 12.5 }));
  assert.match(remote, /rented hardware/);
  assert.match(remote, /12\.5/);
});

// Nobody can consent to an unknown amount.
test("a billable job with no estimate still demands confirmation, and says the estimate is missing", () => {
  const warning = confirmationRequired(job({ target: "remote", estimatedCost: null }));
  assert.match(warning, /no cost estimate is available/);
});

test("the promotion verdict is read from the runtime, never re-derived here", () => {
  // This used to run the promotion rule client-side: compare the metric to the incumbent's, decide.
  // That is the client deciding, and two implementations of "is this better" disagree eventually --
  // most confusingly right after one of them is corrected.
  const promoted = promotionOutcome(job());
  assert.equal(promoted.state, "promoted");
  assert.match(promoted.because, /beats the incumbent/);

  const rejected = promotionOutcome(
    job({ promoted: false, decisionReason: "0.7 does not beat the incumbent's 0.8" }),
  );
  assert.equal(rejected.state, "rejected");
  assert.match(rejected.because, /does not beat/);
});

test("a job still running, or one that failed, has no verdict to show", () => {
  assert.equal(promotionOutcome(job({ status: "running" })).state, "pending");
  assert.match(promotionOutcome(job({ status: "running" })).because, /running/);
  assert.match(
    promotionOutcome(job({ status: "failed", error: "no trainer configured" })).because,
    /no trainer configured/,
  );
});

test("a daemon that recorded no decision is said to have recorded none", () => {
  // Rather than inventing one. An older daemon can run a job and publish no verdict, and guessing
  // what it would have decided is exactly the re-derivation this reader exists to remove.
  const outcome = promotionOutcome(job({ promoted: null, decisionReason: null }));
  assert.equal(outcome.state, "pending");
  assert.match(outcome.because, /recorded no decision/);
});

test("a score is never shown without its denominator", () => {
  // A rate without its sample size is not a result, and the comparison it was judged against is the
  // other half of the sentence.
  assert.equal(metricLine(job()), "right tool: 0.9 on 24 held out, against 0.8");
  assert.equal(metricLine(job({ metric: null })), null);
});

test("a machine with no trainer says so instead of offering a button that fails", () => {
  const none = startableFrom({ available: false, running: false });
  assert.equal(none.ok, false);
  assert.match(none.because, /No trainer is nominated/);
  assert.equal(startableFrom(undefined).ok, false, "an absent key is not an available trainer");

  const busy = startableFrom({ available: true, running: true });
  assert.equal(busy.ok, false);
  assert.match(busy.because, /running now/);

  assert.equal(startableFrom({ available: true, running: false }).ok, true);
});

// Found by rendering a live daemon's real output: a local provider read "not set" beside "Read from
// (none).", two contradictory claims about the same provider in a panel meant to be read at a glance.
test("a provider needing no key says so, rather than naming a variable that does not exist", () => {
  const local = credentialStatus({ provider: "onsite", variable: "(none)", value: "", local: true });
  assert.doesNotMatch(credentialAdvice({ ...local, configured: true }), /\(none\)/);
  assert.match(credentialAdvice({ ...local, configured: true }), /No key is needed/);
  assert.match(credentialAdvice({ ...local, configured: false }), /No key source is configured/);
});


// Found by dogfooding: starting a fit announced "Fitting started", and then the job ran for a minute
// and finished in silence. Nobody who was not staring at the panel learned the outcome.
test("a fit that finishes says so, with the verdict and not just the fact", () => {
  const promoted = jobAnnouncement("running", {
    status: "succeeded",
    promoted: true,
    decisionReason: "0.57 beats the incumbent 0.42.",
  });
  assert.equal(promoted?.error, false);
  assert.match(promoted?.message ?? "", /promoted/);
  assert.match(promoted?.message ?? "", /0\.57/, "the reason travels with the news");

  // The half of the news that is easy to drop. A fit that finished and was refused reads as success
  // if only the finishing is announced.
  const refused = jobAnnouncement("running", {
    status: "succeeded",
    promoted: false,
    decisionReason: "0.31 does not beat the incumbent 0.42.",
  });
  assert.match(refused?.message ?? "", /not promoted/);
  assert.equal(refused?.error, false, "a working gate refusing a bad fit is not an error");

  const failed = jobAnnouncement("running", { status: "failed", error: "trainer exited 1" });
  assert.equal(failed?.error, true);
  assert.match(failed?.message ?? "", /trainer exited 1/);
  assert.match(
    jobAnnouncement("running", { status: "failed" })?.message ?? "",
    /no reason was recorded/,
    "a failure with no message still says something",
  );
});

test("opening the app does not shout every job that has ever finished", () => {
  assert.equal(
    jobAnnouncement(undefined, { status: "succeeded", promoted: true }),
    null,
    "first sight is history, not news",
  );
  assert.equal(jobAnnouncement("succeeded", { status: "succeeded", promoted: true }), null, "no change, nothing to say");
  assert.equal(jobAnnouncement("queued", { status: "running" }), null, "the panel shows progress; do not interrupt");
});

/*
 * A fit on a real corpus takes about twenty minutes, and "a fit is running now" was the whole of what
 * anybody could see for all of them. The trainer narrates its own progress the entire time.
 */
test("a running fit says what it is doing, when the trainer has said anything", () => {
  const quiet = startableFrom({ available: true, running: true });
  assert.equal(quiet.ok, false);
  assert.match(quiet.because, /A fit is running now\./);
  assert.doesNotMatch(quiet.because, /: \./, "no empty clause when nothing has been said yet");

  const talking = startableFrom({
    available: true,
    running: true,
    said: "corpus 9941: train 9541, valid 100, test 300",
  });
  assert.match(talking.because, /corpus 9941: train 9541, valid 100, test 300/);
  assert.match(talking.because, /appear here when it finishes/);
});

test("a blank or non-string progress line is treated as nothing said", () => {
  for (const said of ["", "   ", 42, null, {}]) {
    assert.doesNotMatch(startableFrom({ available: true, running: true, said }).because, /running now:/);
  }
});

/*
 * A file somebody can find.
 *
 * "Written. The file is on this machine and has not been sent anywhere" is true and leaves them
 * hunting: they have just made a file and been told its rough neighbourhood. The path is on the
 * event the export writes, and the import field directly below the button takes exactly that path.
 */
test("the export confirmation names the path and what was left out", () => {
  const said = exportConfirmation([
    { event_type: "history.scraped", payload: {} },
    {
      event_type: "corpus.exported",
      subject_id: "/w/.local/training/bundles/2026-01-01T00-00-00-000Z.json",
      payload: { shared: 16, held_back: 2, held_unjudged: 0, held_unevidenced: 2 },
    },
  ]);
  assert.match(said, /Written to \/w\/\.local\/training\/bundles\/2026-01-01T00-00-00-000Z\.json/);
  assert.match(said, /16 examples, each with its evidence/);
  assert.match(said, /2 left out with no evidence to re-check/);
  assert.match(said, /Nothing was sent anywhere/);
});

test("an export that left nothing out does not say it left nothing out", () => {
  const said = exportConfirmation([
    { event_type: "corpus.exported", subject_id: "/w/b.json", payload: { shared: 1, held_unjudged: 0, held_unevidenced: 0 } },
  ]);
  assert.match(said, /1 example, each with its evidence/);
  assert.doesNotMatch(said, /held back|left out/);
});

// Falling back to the general sentence beats inventing a path.
test("no export event means no invented path", () => {
  assert.equal(exportConfirmation([{ event_type: "run.finished", payload: {} }]), null);
});

/*
 * "What it should say" is the claim, not the runtime's remark about the claim.
 *
 * A recognised passage carries its caveat twice: in `limits`, and welded onto the end of the text so
 * a reader retrieving the passage cannot miss it. The editor holds the whole text, so the caveat was
 * arriving inside the answer — and a corrected scan is the ground truth this machine measures its
 * recogniser against. Three of the eight pages answered on this machine hold that sentence as part of
 * what the page really says; a reader fitted on those learns to end every scan with a remark about
 * its own confidence.
 */
test("the correction editor is handed the claim without its caveat", () => {
  const limits = "Recognised from the picture rather than read from text, so the glyphs may be wrong.";
  const statement = `Lafayette Baton Rouge Houma\n\n(${limits})`;
  assert.equal(claimToCorrect(statement, limits), "Lafayette Baton Rouge Houma");
});

test("a claim with no caveat is handed over untouched", () => {
  assert.equal(claimToCorrect("Just the claim.", null), "Just the claim.");
  assert.equal(claimToCorrect("Just the claim.", "some other limit"), "Just the claim.");
});

// Only ever the caveat, at the end. A parenthetical that happens to be the person's own text stays
// theirs.
test("a parenthetical that is not the caveat is left alone", () => {
  const limits = "the engine puts this page at 93%";
  assert.equal(claimToCorrect("Houma (population 33,000)", limits), "Houma (population 33,000)");
});

/*
 * A claim already corrected with the caveat welded on carries it in its text and nothing in its
 * limits field, so there is no longer anything to match it against — and correcting it a second time
 * would keep it forever. One such claim is in this store.
 */
test("a claim already carrying the caveat, with no limits field left, is still cleaned", () => {
  const statement =
    "Lafayette Baton Rouge Houma\n\n(Recognised from the picture rather than read from text, so the " +
    "glyphs may be wrong; the engine puts this page at 93%. Layout chosen as single_block of 4 tried.)";
  assert.equal(claimToCorrect(statement, null), "Lafayette Baton Rouge Houma");
});
