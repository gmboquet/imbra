import assert from "node:assert/strict";
import test from "node:test";

import { credentialStatus } from "../dist/src/admin-model.js";
import {
  renderCredentials,
  renderDevices,
  renderStoredSummary,
  renderTraining,
} from "../dist/src/admin-view.js";
import { installFakeDOM } from "./dom-fixture.mjs";

function collect(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) collect(child, predicate, found);
  return found;
}

const text = (root) => collect(root, () => true).map((n) => n.textContent).join(" ");

const CORPUS = { total: 100, verified: 12, unverified: 30, unlabelled: 58 };

// -------------------------------------------------------------------------------- credentials

const SECRET = "demo-" + "x".repeat(24);

// The point of the whole surface: it must be impossible to read a key off this screen.
test("a rendered credential contains no part of the key past its prefix", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderCredentials(root, [
    credentialStatus({ provider: "external", variable: "EXTERNAL_API_KEY", value: SECRET, local: false }),
  ]);
  const rendered = text(root);
  assert.ok(!rendered.includes(SECRET), "the whole key must never appear");
  assert.ok(!rendered.includes(SECRET.slice(5)), "nor anything past the prefix");
  assert.ok(rendered.includes("demo-…"), "the prefix is enough to tell two keys apart");
});

test("an unconfigured provider sorts first and names the variable to set", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderCredentials(root, [
    credentialStatus({ provider: "working", variable: "A_KEY", value: SECRET, local: false }),
    credentialStatus({ provider: "broken", variable: "B_KEY", value: "", local: false }),
  ]);
  const rows = collect(root, (n) => n.dataset?.provider !== undefined);
  assert.equal(rows[0].dataset.provider, "broken", "what needs attention should not be buried");
  assert.match(text(root), /B_KEY is not set/);
});

// A provider may serve a different model than requested. Routing, cost and saved results need the served name.
test("a provider that answers as something else says so, on the provider it happened to", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderCredentials(
    root,
    [
      credentialStatus({ provider: "external", variable: "EXTERNAL_API_KEY", value: SECRET, local: false }),
      credentialStatus({ provider: "onsite", variable: "(none)", value: "", local: true }),
    ],
    [{ provider: "external", asked: "standard-chat", served: "standard-v4-flash", lastSeen: "2026-09-05", seen: 3 }],
  );
  const rows = collect(root, (n) => n.dataset?.provider !== undefined);
  const external = rows.find((r) => r.dataset.provider === "external");
  const onsite = rows.find((r) => r.dataset.provider === "onsite");
  assert.match(text(external), /standard-chat is answered by standard-v4-flash/);
  assert.match(text(external), /price|benchmark|result/, "why it matters, not only that it happened");
  assert.doesNotMatch(text(onsite), /answered by/, "a provider that has never substituted says nothing");
});

test("a workspace where nothing was substituted looks exactly as it did before", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderCredentials(root, [
    credentialStatus({ provider: "external", variable: "EXTERNAL_API_KEY", value: SECRET, local: false }),
  ]);
  assert.equal(collect(root, (n) => n.dataset?.substitutions !== undefined).length, 0);
});

test("where a provider runs is shown, since local costs nothing and leaves no data anywhere", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderCredentials(root, [
    credentialStatus({ provider: "onsite", variable: "NONE", value: "x".repeat(40), local: true }),
  ]);
  assert.match(text(root), /local/);
});

// ------------------------------------------------------------------------------------ devices

const device = (over = {}) => ({
  deviceId: "phone-1",
  label: "Morgan's phone",
  pairedAt: "2026-01-01T00:00:00.000Z",
  lastSeenAt: null,
  revoked: false,
  effects: ["pure", "read"],
  ...over,
});

// Showing devices you cannot talk to invites someone to act on them.
test("a protocol mismatch replaces the device list rather than sitting above it", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderDevices(root, [device()], { clientSupports: ["1.0.0"], daemonRequires: "2.0.0" });
  assert.equal(collect(root, (n) => n.dataset?.deviceId !== undefined).length, 0);
  assert.match(text(root), /2\.0\.0/);
  assert.equal(collect(root, (n) => n.attributes?.get?.("role") === "alert").length, 1);
});

test("a device shows what it may cause, not merely that it is paired", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderDevices(root, [device()], { clientSupports: ["1.0.0"], daemonRequires: "1.0.0" });
  assert.match(text(root), /pure, read/);
  assert.match(text(root), /never seen/);
  assert.equal(collect(root, (n) => n.dataset?.revoke === "phone-1").length, 1);
});

// "What was this and when did we stop trusting it" is the question you have when something went wrong.
test("a revoked device stays visible and offers no revoke control", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderDevices(root, [device({ revoked: true })], { clientSupports: ["1.0.0"], daemonRequires: "1.0.0" });
  assert.equal(collect(root, (n) => n.dataset?.deviceId === "phone-1").length, 1);
  assert.equal(collect(root, (n) => n.dataset?.revoke !== undefined).length, 0);
  assert.match(text(root), /revoked/);
});

// -------------------------------------------------------------------------------- stored data

/*
 * Settings listed every stored fact a second time — the rows of Info › Facts, each titled with the
 * statement as stored — and it was the only place one could be retired. It counts them now and opens
 * the list; what a row says and does is tested on the Facts rows (facts.test.mjs).
 */
test("Settings counts the store and opens the one list of it", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderStoredSummary(root, 90);
  assert.match(text(root), /90 facts stored\. Each is listed once, in Info › Facts, where it can be corrected or retired\./);
  const open = collect(root, (n) => n.dataset?.openFacts === "true");
  assert.equal(open.length, 1);
  assert.equal(open[0].textContent, "Open Facts");
  assert.equal(collect(root, (n) => n.tagName === "li").length, 0, "no second list of the same facts");
  assert.equal(collect(root, (n) => n.dataset?.delete !== undefined || n.dataset?.retireClaim !== undefined).length, 0);
});

// -------------------------------------------------------------------------------------- training

const job = (over = {}) => ({
  jobId: "j1",
  recipeId: "tool-format-v1",
  // The daemon's own word. This said "finished", which no daemon has ever published, so every
  // assertion here about a completed job was made against a state that cannot occur.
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

// A headline total would overstate what the corpus is worth.
test("the corpus summary states all three outcomes, not just the trainable one", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, { total: 100, verified: 12, unverified: 30, unlabelled: 58 }, []);
  assert.match(text(root), /100 examples/);
  assert.match(text(root), /12 verified/);
  assert.match(text(root), /58 unlabelled and unusable/);
  // The middle state was being collapsed into silence: the panel read "0 verified" beside a diagnosis
  // reading "8 labelled", which is one corpus described two ways. Thirty runs that produced something
  // nobody has confirmed are not the same as nothing having happened.
  assert.match(text(root), /30 recorded but unconfirmed/);
});

test("a corpus with nothing unconfirmed does not say so", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, { total: 12, verified: 12, unverified: 0, unlabelled: 0 }, []);
  assert.equal(text(root).includes("unconfirmed"), false);
});

test("a billable job shows its confirmation before it can start", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, { total: 0, verified: 0, unverified: 0, unlabelled: 0 }, [
    job({ status: "queued", target: "remote", estimatedCost: 12.5 }),
  ]);
  assert.equal(collect(root, (n) => n.dataset?.confirmation === "j1").length, 1);
  assert.match(text(root), /rented hardware/);
});

test("local work needs no confirmation", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, { total: 0, verified: 0, unverified: 0, unlabelled: 0 }, [job({ status: "queued", target: "local" })]);
  assert.equal(collect(root, (n) => n.dataset?.confirmation !== undefined).length, 0);
});

// The panel shows the verdict the runtime reached, and shows it either way. A rejected run is not a
// failure to hide -- it is the gate doing its job, and the most useful row in the list.
test("each run says what the gate decided about it, and what it was measured against", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, { total: 0, verified: 0, unverified: 0, unlabelled: 0 }, [
    job({ jobId: "wins", metric: 0.9, incumbentMetric: 0.8, promoted: true,
          decisionReason: "right tool 0.9 beats the incumbent's 0.8 on 24" }),
    job({ jobId: "ties", metric: 0.8, incumbentMetric: 0.8, promoted: false,
          decisionReason: "right tool 0.8 does not beat the incumbent's 0.8" }),
  ]);
  const rows = collect(root, (n) => n.dataset?.outcome !== undefined);
  assert.deepEqual(rows.map((r) => r.dataset.outcome), ["promoted", "rejected"]);
  assert.match(text(root), /Promoted: right tool 0.9 beats/);
  assert.match(text(root), /Not promoted: right tool 0.8 does not beat/);
  // A rate without its denominator is not a result, and the number it was judged against is the
  // other half of the sentence.
  assert.match(text(root), /on 24 held out, against 0.8/);
});

/*
 * A traceback is not prose.
 *
 * A failed job's verdict is whatever the trainer printed, and for a crash that is a Python traceback.
 * Rendered into a `<p>`, every newline in it collapsed to a space: "Traceback (most recent call
 * last): File "mlx_lora.py", line 366, in <module> NotADirectoryError: [Errno 20] Not a directory:
 * ..." ran together as one paragraph, with the exception buried mid-line between two file paths.
 */
test("a failed run keeps the lines the trainer printed", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, { total: 0, verified: 0, unverified: 0, unlabelled: 0 }, [
    job({
      jobId: "crashed",
      status: "failed",
      error: 'Traceback (most recent call last):\n  File "mlx_lora.py", line 366\nNotADirectoryError: not a directory',
    }),
  ]);
  const verdict = collect(root, (n) => n.dataset?.outcome !== undefined).at(-1);
  assert.equal(verdict.tagName?.toLowerCase(), "pre", "multi-line output needs its newlines kept");
  assert.match(verdict.textContent, /NotADirectoryError/);
});

test("a one-sentence verdict stays a paragraph", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, { total: 0, verified: 0, unverified: 0, unlabelled: 0 }, [
    job({ jobId: "wins", metric: 0.9, incumbentMetric: 0.8, promoted: true, decisionReason: "it beat the incumbent" }),
  ]);
  const verdict = collect(root, (n) => n.dataset?.outcome !== undefined).at(-1);
  assert.equal(verdict.tagName?.toLowerCase(), "p", "a sentence is a sentence, not a log");
});

/*
 * A window is not the store.
 *
 * The daemon sends the newest five hundred claims and publishes the real total beside them, because
 * embedding thirteen thousand made a 30 MB document the client could not fetch. This panel counted
 * what arrived, so paging to the end of the window ended on the flat sentence "500 items stored."
 * about a store holding 12,738 — with the true number sitting in the same object it had just read.
 */
test("the stored panel counts the store, not the window it was sent", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderStoredSummary(root, 12738);
  const said = text(root);
  assert.match(said, /12,738 facts stored/);
  assert.doesNotMatch(said, /\b500\b/, "a window's size is not a count of the store");
});

test("a store of one says so plainly", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderStoredSummary(root, 1);
  assert.match(text(root), /1 fact stored\./);
});

test("a machine with no trainer offers no button, and says why", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, { total: 0, verified: 0, unverified: 0, unlabelled: 0 }, [], {
    startable: { ok: false, because: "No trainer is nominated on this machine." },
  });
  assert.equal(collect(root, (n) => n.dataset?.trainStart !== undefined).length, 0);
  assert.match(text(root), /No trainer is nominated/);
});

test("what is serving is shown apart from the history, and can be rolled back", () => {
  // "Which of these eleven runs is the one currently serving traffic" is not answerable from a list
  // of runs, and it is the question somebody has when a specialist starts behaving oddly.
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, { total: 0, verified: 0, unverified: 0, unlabelled: 0 }, [], {
    serving: [{ specialist: "tool-call-formatter", adapter: "/a/x.safetensors", metric: 0.4167, metricName: "right tool", heldOut: 24 }],
    startable: { ok: true, because: "Nothing has been fitted here yet." },
  });
  assert.match(text(root), /tool-call-formatter/);
  assert.match(text(root), /right tool 0.4167 on 24 held out/);
  const back = collect(root, (n) => n.dataset?.rollback === "tool-call-formatter");
  assert.equal(back.length, 1);
  assert.match(back[0].getAttribute("aria-label"), /Roll back tool-call-formatter/);
});

test("an unfinished job offers no promotion at all", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, { total: 0, verified: 0, unverified: 0, unlabelled: 0 }, [job({ status: "running" })]);
  assert.equal(collect(root, (n) => n.dataset?.promote !== undefined).length, 0);
});

// "Not set" is only true when something was meant to set it; saying it of a working local provider
// sends someone hunting for a variable to export.
test("a configured provider with no key to show reads as needing none, not as unset", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderCredentials(root, [
    { provider: "onsite", variable: "(none)", configured: true, maskedPrefix: null, local: true },
  ]);
  const rendered = text(root);
  assert.match(rendered, /no key needed/);
  assert.doesNotMatch(rendered, /not set/);
});

// A heading with nothing under it reads as broken: the reader cannot tell "there are none" from "this
// failed to load", and they will assume the second.
test("an empty panel says it is empty rather than rendering nothing", () => {
  const { FakeElement } = installFakeDOM();
  const cases = [
    [(r) => renderCredentials(r, []), /No providers are configured/],
    [(r) => renderDevices(r, [], { clientSupports: ["1.0.0"], daemonRequires: "1.0.0" }), /No devices are paired/],
    [(r) => renderStoredSummary(r, 0), /Nothing has been stored yet/],
    [(r) => renderTraining(r, { total: 0, verified: 0, unverified: 0, unlabelled: 0 }, []), /No training jobs/],
  ];
  for (const [render, expected] of cases) {
    const root = new FakeElement("section");
    render(root);
    assert.match(text(root), expected);
    assert.equal(collect(root, (n) => n.dataset?.empty === "true").length, 1);
  }
});

// "0 of 0" reads as a defect. The diagnosis is the part somebody can act on.
test("the corpus panel says why it is not enough, not only how much there is", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, {
    total: 40, verified: 2, unlabelled: 38,
    diagnosis: "38 of 40 pieces declared nothing to check, so they carry no label.",
  }, []);
  assert.match(text(root), /declared nothing to check/);
  assert.equal(collect(root, (n) => n.dataset?.diagnosis === "corpus").length, 1);
});

test("no diagnosis renders no empty paragraph", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, { total: 0, verified: 0, unverified: 0, unlabelled: 0 }, []);
  assert.equal(collect(root, (n) => n.dataset?.diagnosis === "corpus").length, 0);
});

// Shown, never started: nomination is a claim that spending would be worthwhile, and a runtime that
// began a training run because a threshold was crossed would spend somebody's money on its own view.
test("training the corpus would support is shown, with its reasoning", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, { total: 40, verified: 22, unlabelled: 18 }, [], {
    nominations: [
      { persona: "runner", modelClass: "small", because: "22 of 40 checked pieces passed (55%) across 18 distinct tasks." },
    ],
  });
  assert.match(text(root), /runner · small/);
  assert.match(text(root), /22 of 40 checked pieces passed/);
  assert.equal(collect(root, (n) => n.dataset?.nomination === "runner:small").length, 1);
});

// The corpus diagnosis alongside already says why nothing qualifies.
test("no nominations renders nothing rather than an empty heading", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, { total: 0, verified: 0, unverified: 0, unlabelled: 0 }, [], []);
  assert.equal(collect(root, (n) => n.dataset?.nomination !== undefined).length, 0);
});

test("each revoke button names the device it cuts off", () => {
  // Two paired phones produced two buttons both announcing "Revoke", so the one person who most needs
  // to know which device they are about to disconnect was told nothing. Found by sweeping a live app
  // for controls sharing an accessible name.
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderDevices(root, [
    { deviceId: "d1", label: "Morgan iPhone", effects: ["pure"], lastSeenAt: null, revoked: false },
    { deviceId: "d2", label: "iPhone 17 Pro", effects: ["pure"], lastSeenAt: null, revoked: false },
  ], { clientSupports: ["1.0.0"], daemonRequires: "1.0.0" });
  const names = collect(root, (n) => n.dataset?.revoke !== undefined).map((b) => b.getAttribute("aria-label"));
  assert.deepEqual(names, ["Revoke Morgan iPhone", "Revoke iPhone 17 Pro"]);
  assert.equal(new Set(names).size, names.length, "no two controls share an accessible name");
});

// The corpus is a projection, and the projection dropped every delegate's calls for the life of the
// project. The events were never lost, so it can be re-derived — and doing that once recovered 129
// calls to 252, taking a fitted specialist from 0.42 to 0.57. It was reachable only by hand.
test("the corpus can be rebuilt from the event log, whatever else the panel is showing", () => {
  const { FakeElement } = installFakeDOM();
  const withTrainer = new FakeElement("section");
  renderTraining(withTrainer, CORPUS, [], { trainer: { available: true, running: false } });
  assert.equal(collect(withTrainer, (n) => n.dataset?.rebuildCorpus !== undefined).length, 1);

  // Offered even with no trainer: rebuilding reads an event log and writes a file, and needs nothing
  // installed. Hiding it there would hide the repair from the workspace most likely to need it.
  const withoutTrainer = new FakeElement("section");
  renderTraining(withoutTrainer, CORPUS, [], { trainer: { available: false, running: false } });
  assert.equal(collect(withoutTrainer, (n) => n.dataset?.rebuildCorpus !== undefined).length, 1);
  assert.equal(collect(withoutTrainer, (n) => n.dataset?.trainStart !== undefined).length, 0, "but fitting is not");
});

test("the rebuild button says it is safe to press twice", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, CORPUS, [], { trainer: { available: true, running: false } });
  assert.match(text(root), /safe to run more than once/);
  assert.match(text(root), /Adds only calls the corpus is missing/);
});

// The daemon has computed what the corpus would support fitting since that panel was written, and the
// client passed it to nothing — so the list never appeared on a screen. Same shape as the tool policy
// and the dispatch record: computed, published, and rendered by nobody.
test("what the corpus would support fitting is shown, not just computed", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, CORPUS, [], {
    trainer: { available: true, running: false },
    nominations: [{ persona: "runner", modelClass: "small", because: "41 verified calls on this cohort" }],
  });
  assert.equal(collect(root, (n) => n.dataset?.nomination === "runner:small").length, 1);
  assert.match(text(root), /41 verified calls on this cohort/);
});

/*
 * A proposal is worth only as much as the proposer's record.
 *
 * "This cohort is worth fitting", from something whose last eight suggestions the gate refused, is a
 * different sentence from the same words out of one with a record — and until now nothing scored the
 * proposer at all, which made its suggestions the one unfalsifiable claim in the system.
 */
test("a proposal is shown with how the proposer has done at proposing", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, CORPUS, [], {
    trainer: { available: true, running: false },
    nominations: [{ persona: "runner", modelClass: "small", because: "enough verified calls" }],
    configurator: {
      acted: 2, promoted: 1, pending: 3, accuracy: null, needed: 10,
      verdict: "2 nominations reached the gate, against the 10 needed before this proposer's record means anything.",
    },
  });
  assert.match(text(root), /against the 10 needed before this proposer's record means anything/);
});

test("a workspace that has never nominated anything shows no proposer record", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, CORPUS, [], { trainer: { available: true, running: false } });
  assert.equal(collect(root, (n) => n.dataset?.configurator !== undefined).length, 0);
});

// A record with no proposals to attach it to is a number floating free of the thing it qualifies.
test("a proposer record without proposals is not shown on its own", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, CORPUS, [], {
    trainer: { available: true, running: false },
    configurator: { acted: 5, promoted: 2, pending: 0, accuracy: null, needed: 10, verdict: "some verdict" },
  });
  assert.doesNotMatch(text(root), /some verdict/);
});

// The whole sharing pipeline — redact, hold back what cannot be judged, refuse to export anything
// private or uncheckable, re-check on the way in — existed and was reachable from nothing.
test("a workspace can write a bundle out and take one in", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, CORPUS, [], { trainer: { available: true, running: false } });
  assert.equal(collect(root, (n) => n.dataset?.exportCorpus !== undefined).length, 1);
  assert.equal(collect(root, (n) => n.dataset?.importCorpus !== undefined).length, 1);
  assert.equal(collect(root, (n) => n.id === "bundle-path").length, 1, "and somewhere to say which file");
});

/*
 * "Export" means "upload" in most software, and being wrong about that here would be being wrong
 * about somebody's transcript of their working day.
 */
test("the export control says plainly that nothing is sent anywhere", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, CORPUS, [], { trainer: { available: true, running: false } });
  const rendered = text(root);
  assert.match(rendered, /Nothing is sent anywhere/);
  assert.match(rendered, /only work that was checked and passed/);
  assert.match(rendered, /re-run the check rather than take your word for it/);
  assert.match(rendered, /held back/, "and that some of it may not go");
});

test("the import control says the bundle is untrusted and promotes nothing", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, CORPUS, [], { trainer: { available: true, running: false } });
  const rendered = text(root);
  assert.match(rendered, /untrusted/);
  assert.match(rendered, /re-checked here before it is kept/);
  assert.match(rendered, /importing promotes nothing/);
});

test("the bundle path field is labelled", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, CORPUS, [], { trainer: { available: true, running: false } });
  const labels = collect(root, (n) => n.tagName?.toLowerCase() === "label");
  assert.ok(labels.some((l) => l.getAttribute?.("for") === "bundle-path"), "a field nobody can name is a field nobody can use");
});

/*
 * Both specialists have to be reachable from the panel, and tellable apart from the buttons alone.
 *
 * The routing picker made exactly this mistake: two options that did different things and described
 * themselves identically, so the choice could not be made. "Fit the formatter" and "Fit the reasoner"
 * are equally opaque without the sentence saying what each learns.
 */
test("the training panel offers every specialist, each saying what it learns", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, { total: 400, verified: 400, unverified: 0, unlabelled: 0, usable: 400 }, [], {
    startable: { ok: true, because: "" },
  });

  const buttons = collect(root, (n) => n.dataset?.trainStart !== undefined);
  const specialists = buttons.map((b) => b.dataset.trainStart);
  assert.deepEqual(specialists, ["tool-call-formatter", "tool-call-reasoner", "page-reader", "reply-style"]);

  const said = collect(root, () => true).map((n) => n.textContent).join(" ");
  assert.match(said, /emit one tool call as JSON and nothing else/);
  assert.match(said, /say why in a sentence or two, then emit the call/);
  // And that it needs something the workspace may not have, so nobody presses a button that refuses.
  assert.match(said, /Needs imported history from a harness whose model thinks out loud/);
  /*
   * The reader learns from a different corpus entirely: pages somebody read and answered by hand,
   * rather than calls this workspace recorded while working. It is the one specialist whose training
   * data a person makes deliberately, and the note has to say so or the button looks like the others.
   */
  assert.match(said, /repair what the recogniser misread, from the pages you corrected in Knowledge/);
  assert.match(said, /beyond the character repairs below/);
  /*
   * The reply-style specialist learns from verdicts, and the note has to say what a rejected answer is
   * for — scored against, never imitated — or somebody would reasonably fear the fit copies the worst.
   */
  assert.match(said, /Learns to answer the way you approved, from the exchanges you judged/);
  assert.match(said, /A rejected answer is held out and scored against, never imitated/);
  const style = buttons.find((b) => b.dataset.trainStart === "reply-style");
  assert.equal(style.getAttribute("aria-label"), "Fit a reply-style specialist on the answers you judged");
});

/*
 * Every fit this workspace has run used the recipe's defaults, and every one landed just under its own
 * baseline — the gate refused them all, correctly, and there was no way to try anything else. These
 * are the two knobs that decide whether a LoRA improves a base model or damages it.
 */
test("a fit can be tuned before it is started, and defaults to the recipe's own numbers", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, { total: 400, verified: 400, unverified: 0, unlabelled: 0, usable: 400 }, [], {
    startable: { ok: true, because: "" },
  });

  const selects = collect(root, (n) => n.tagName?.toLowerCase() === "select");
  assert.deepEqual(selects.map((s) => s.id).sort(), ["train-iters", "train-learning-rate"]);

  // The first option of each is "leave it alone", so the button behaves as it always did for anybody
  // who does not touch them.
  for (const select of selects) {
    assert.equal(select.children[0].getAttribute?.("value") ?? select.children[0].value, "");
  }
  const said = collect(root, () => true).map((n) => n.textContent).join(" ");
  assert.match(said, /How far each step moves the weights/);
  assert.match(said, /Too far and the adapter damages what the base already knew/);
  assert.match(said, /More is not better once the corpus has been learned/);
});

/*
 * The most consequential untrue thing this application could say.
 *
 * The daemon fits, gates, promotes and records a winning adapter — and no code path loads it to answer
 * a request: the adapters are MLX, local models here run through ollama, and nothing bridges them. A
 * panel headed "what is answering right now" over a build that answers nothing would have somebody
 * conclude their agent had changed behaviour and act on a difference that is not there.
 */
test("a build that won its gate but serves nothing says so, beside its score", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, { total: 9, verified: 9, unverified: 0, unlabelled: 0 }, [], {
    serving: [
      {
        specialist: "tool-call-reasoner",
        adapter: "/adapters/r1",
        metric: 0.71,
        metricName: "well-formed call naming the right tool, after a reason",
        heldOut: 300,
        answering: false,
      },
    ],
  });
  const said = text(root);
  assert.match(said, /0\.71 on 300 held out/);
  assert.match(said, /Not answering requests yet/);
  assert.match(said, /The adapters are MLX; local models here run through ollama/);
});

test("a build with nothing said about serving is not accused of not serving", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderTraining(root, { total: 9, verified: 9, unverified: 0, unlabelled: 0 }, [], {
    // An older daemon that does not publish the field says nothing about it, and this client is not
    // entitled to invent the answer.
    serving: [{ specialist: "tool-call-formatter", adapter: "/a", metric: 0.5, metricName: "m", heldOut: 10 }],
  });
  assert.doesNotMatch(text(root), /Not answering requests yet/);
});

/*
 * The auditor's readiness was computed on every workbench read and shown to nobody.
 *
 * Its own doc says it is "published so 'is the auditor ready to train' stops being a question somebody
 * has to reason about" -- and no client read the extension at all. Found by cross-checking which keys
 * the client reads against which the daemon publishes, in both directions.
 */
test("what an auditor would have to beat is shown beside the corpus it comes from", () => {
  const { FakeElement } = installFakeDOM();
  const host = new FakeElement("div");
  renderTraining(host, { total: 40, verified: 30, unverified: 10, unlabelled: 0, diagnosis: "enough" }, [], {
    auditor: { cases: 40, agreement: 0.82, failureRecall: 0.55, ready: true, verdict: "40 checked pieces is enough to score one." },
  });
  const said = text(host);
  assert.match(said, /40 checked pieces is enough to score one/);
  assert.match(said, /Agreeing with the runtime on 82% of them/);
  // Recall beside agreement, not folded into it: an auditor agreeing on every success and missing
  // every failure scores 95% and is actively harmful.
  assert.match(said, /catching 55% of the failures/);
  assert.equal(collect(host, (n) => n.dataset?.auditor === "ready").length, 1);
});

test("with nothing measured, the auditor line says only what it knows", () => {
  const { FakeElement } = installFakeDOM();
  const host = new FakeElement("div");
  renderTraining(host, { total: 0, verified: 0, unverified: 0, unlabelled: 0 }, [], {
    auditor: { cases: 0, agreement: null, failureRecall: null, ready: false, verdict: "0 checked pieces against the 20 needed." },
  });
  const said = text(host);
  assert.match(said, /0 checked pieces against the 20 needed/);
  assert.doesNotMatch(said, /Agreeing with the runtime/);
  assert.equal(collect(host, (n) => n.dataset?.auditor === "not-ready").length, 1);
});

test("a daemon that says nothing about an auditor gets no line", () => {
  const { FakeElement } = installFakeDOM();
  const host = new FakeElement("div");
  renderTraining(host, { total: 0, verified: 0, unverified: 0, unlabelled: 0 }, []);
  assert.equal(collect(host, (n) => n.dataset?.auditor !== undefined).length, 0);
});
