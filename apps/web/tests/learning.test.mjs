import assert from "node:assert/strict";
import test from "node:test";

import {
  conclusionLine, noticedLine, readCommunication, readLearning, readRouting, readSelfTraining, readStyleCorpus, refusalNote, refusedBefore,
  renderLearning, routerLine, routingCountsLine,
} from "../dist/src/learning.js";
import { installFakeDOM } from "./dom-fixture.mjs";

function collect(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) collect(child, predicate, found);
  return found;
}
const text = (root) => collect(root, () => true).map((n) => n.textContent).join(" ");

const extension = (over = {}) => ({
  observed: { total: 3, approval_denials: 2, interruptions: 1, reasks: 0, contested_tools: [{ tool: "shell", denials: 2 }] },
  preferences: [
    {
      key: "k1",
      subject_kind: "tool",
      subject_name: "shell",
      stance: "avoid",
      statement: "refused: rm -rf build",
      confidence: "observed",
      source_kind: "approval_denied",
      occurrences: 2,
      last_at: "2026-03-01T00:00:00.000Z",
    },
  ],
  withdrawn: 0,
  ...over,
});

test("a daemon that publishes nothing is not the same as one that has noticed nothing", () => {
  // The distinction the whole panel turns on. Flattening an absent extension to zeroes would tell
  // somebody on an older daemon that they had been watched and found uninteresting.
  assert.equal(readLearning(undefined).present, false);
  assert.equal(noticedLine(readLearning(undefined)), "This daemon does not record how you work.");

  const empty = readLearning({ observed: { total: 0 }, preferences: [], withdrawn: 0 });
  assert.equal(empty.present, true);
  assert.equal(noticedLine(empty), "Nothing has been noticed about how you work.");
});

test("what was noticed is said in the person's terms, with what it came from", () => {
  const view = readLearning(extension());
  assert.equal(noticedLine(view), "Noticed: 2 refused proposals, 1 interrupted run.");
  // The evidence travels with the conclusion. "Steer away from shell" alone is an assertion about
  // somebody; naming what they refused is a fact they can check against their own memory.
  assert.match(conclusionLine(view.conclusions[0]), /rm -rf build/);
  assert.match(conclusionLine(view.conclusions[0]), /2 times/);
});

test("a refused script reads as one line, and the row keeps the whole of it", () => {
  // Seen 2026-09-30: one refusal of a twelve-line shell script filled the list, four filled the screen.
  const script = `refused: cd "/data/xmodal/" echo "=== head ==="; head -40 stacking-velocities.txt\npython3 - <<'PY'\n${"rows.append((d, dt))\n".repeat(30)}PY`;
  const view = readLearning(extension({ preferences: [{ ...extension().preferences[0], statement: script, occurrences: 1 }] }));
  const line = conclusionLine(view.conclusions[0]);
  assert.doesNotMatch(line, /\n/);
  assert.ok(line.length < 180, line);
  assert.match(line, /^Steer away from shell — refused: cd "\/data\/xmodal\/" echo .*… \(once\)$/);
  const root = installFakeDOM();
  const host = document.createElement("div");
  renderLearning(host, view);
  const row = collect(host, (n) => n.tagName === "span" && /refused: cd/.test(n.textContent ?? ""))[0];
  assert.equal(row.title, script);
  // A short one is shown whole, with nothing to point at.
  const short = document.createElement("div");
  renderLearning(short, readLearning(extension()));
  assert.equal(collect(short, (n) => n.tagName === "span" && /rm -rf build/.test(n.textContent ?? ""))[0].title ?? "", "");
  root?.remove?.();
});

test("a conclusion with no key is not shown, because it could not be argued with", () => {
  const view = readLearning(extension({ preferences: [{ subject_name: "shell", stance: "avoid" }] }));
  assert.deepEqual(view.conclusions, []);
});

test("the panel says exactly what these do, and what they do not", () => {
  const root = installFakeDOM();
  const host = document.createElement("div");
  renderLearning(host, readLearning(extension()));
  // Both halves. Somebody who believes the agent is quietly avoiding things it is not will misread
  // every run; somebody who believes these are inert will be surprised by a line under a command.
  assert.match(text(host), /do not block anything/);
  assert.match(text(host), /decision card says so/);
  root?.remove?.();
});

test("every withdraw button says what it withdraws", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderLearning(host, readLearning(extension()));
  const buttons = collect(host, (n) => n.dataset?.withdraws !== undefined);
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].dataset.withdraws, "k1");
  // A column of buttons all announcing "Withdraw" is the defect the Retire buttons had, and it is
  // worse here: these rows differ only in their text.
  assert.match(buttons[0].getAttribute("aria-label"), /rm -rf build/);
});

test("nothing concluded reads differently once something has been thrown out", () => {
  installFakeDOM();
  const bare = document.createElement("div");
  renderLearning(bare, readLearning(extension({ preferences: [], withdrawn: 0 })));
  assert.match(text(bare), /Nothing has been concluded/);

  const cleared = document.createElement("div");
  renderLearning(cleared, readLearning(extension({ preferences: [], withdrawn: 3 })));
  assert.match(text(cleared), /thrown out 3 conclusions\./);

  // "1 conclusion(s)" is a sentence nobody finished writing, and it was on screen.
  const one = document.createElement("div");
  renderLearning(one, readLearning(extension({ preferences: [], withdrawn: 1 })));
  assert.match(text(one), /thrown out 1 conclusion\./);
});

// ------------------------------------------------------- your own history, where the decision is made

const concluded = (statement, occurrences = 1) => ({
  key: statement, subject: "shell", stance: "avoid", statement,
  from: "approval_denied", occurrences, lastAt: "2026-03-01T00:00:00.000Z",
});

test("a proposal refused before says so", () => {
  const seen = refusedBefore("rm -rf ./build", [concluded("refused: rm -rf ./build", 3)]);
  assert.ok(seen);
  assert.equal(refusalNote(seen), "You refused this 3 times before.");
  assert.equal(refusalNote(concluded("refused: x", 1)), "You refused this once before.");
});

test("a different command is not claimed to have been refused", () => {
  // A false "you refused this before" teaches somebody to ignore the line, and a warning nobody
  // trusts is worse than no warning. These two share a verb and nothing else that matters.
  assert.equal(refusedBefore("rm -rf ./node_modules/.cache/thing", [concluded("refused: rm -rf /")]), undefined);
  assert.equal(refusedBefore("curl https://example.com", [concluded("refused: rm -rf ./build")]), undefined);
  assert.equal(refusedBefore("", [concluded("refused: rm -rf ./build")]), undefined);
});

test("only an avoid conclusion warns", () => {
  const require = { ...concluded("refused: rm -rf ./build"), stance: "require" };
  assert.equal(refusedBefore("rm -rf ./build", [require]), undefined);
});

test("the most-observed match is the one shown", () => {
  const seen = refusedBefore("rm -rf ./build", [
    concluded("refused: rm -rf ./build", 2),
    { ...concluded("refused: rm  -rf   ./build", 9), key: "k9" },
  ]);
  assert.equal(seen?.occurrences, 9);
});

// ------------------------------------------- the records under it: routing, your messages, judged answers

const routingExtension = (over = {}) => ({
  runs: 12, labelled: 9, delivered: 6, not_delivered: 3, said_by_person: 4, chosen_by_person: 2,
  examples: { count: 30, delivered: 20, not_delivered: 10, need_total: 20, need_per_label: 5 },
  router: null,
  last_fit: null,
  because: "no fit has been attempted",
  ...over,
});

const fitted = {
  for_class: "escalation", trained_on: 40, threshold: 0.5, escalation_recall: 0.83, escalation_precision: 0.71, auc: 0.9,
  saved_at: "2026-09-22T12:00:00.000Z",
};

const fitButtons = (root) => collect(root, (n) => n.dataset?.fitsRouter !== undefined);
const styleButtons = (root) => collect(root, (n) => n.dataset?.fit === "style");

test("the three readers tolerate a daemon that publishes nothing, or half of it", () => {
  // Absent is carried as absent, never flattened to zeroes.
  assert.equal(readRouting(undefined).present, false);
  assert.equal(readCommunication(null).present, false);
  assert.equal(readStyleCorpus("not an object").present, false);
  assert.equal(readRouting([]).present, false);

  // Half-published: the object is there and most of its fields are not.
  const half = readRouting({ runs: 3 });
  assert.equal(half.present, true);
  assert.equal(half.runs, 3);
  assert.equal(half.labelled, 0);
  assert.equal(half.router, null);
  assert.equal(half.lastFit, null);
  assert.deepEqual(half.examples, { count: 0, delivered: 0, notDelivered: 0, needTotal: 0, needPerLabel: 0 });
  assert.deepEqual(readCommunication({}).statements, []);
  assert.equal(readStyleCorpus({ fittable: "yes" }).fittable, false);
});

test("a daemon that does not publish a record is said not to, and no number is invented for it", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderLearning(host, readLearning(undefined), {
    routing: readRouting(undefined),
    communication: readCommunication(undefined),
    styleCorpus: readStyleCorpus(undefined),
  });
  const shown = text(host);
  assert.match(shown, /does not publish what its routing has learned yet/);
  assert.match(shown, /does not publish what it has read about how you communicate yet/);
  assert.match(shown, /does not publish which answers were judged yet/);
  // "0 runs" or "0 approved" would be a claim about the person that nothing made.
  assert.doesNotMatch(shown, /\d/);
  assert.equal(fitButtons(host).length, 0);
  assert.equal(collect(host, (n) => n.dataset?.withdraws !== undefined).length, 0);
});

test("a fitted router is described in the terms a fit is judged by", () => {
  const view = readRouting(routingExtension({ router: fitted }));
  assert.equal(
    routerLine(view),
    "A router for escalation is fitted on 40 examples: it catches 83% of the misses at 71% precision (AUC 0.9).",
  );
  // Published as percentages already, the same line comes out; "8,300%" is the alternative.
  const percentages = readRouting(routingExtension({ router: { ...fitted, escalation_recall: 83, escalation_precision: 71 } }));
  assert.equal(routerLine(percentages), routerLine(view));
  // With nothing fitted, the daemon's reason travels with the fact, and its absence is not padded.
  assert.equal(routerLine(readRouting(routingExtension())), "No router is fitted; no fit has been attempted");
  assert.equal(routerLine(readRouting(routingExtension({ because: "" }))), "No router is fitted.");
});

/*
 * Found on 2026-09-29: with a router fitted, the daemon's sentence about when it is consulted was never
 * drawn, so the one line that said what the router changes -- and said it wrongly -- reached nobody.
 */
test("a fitted router is shown with the daemon's sentence about when it is consulted, and an unfitted one is not repeated", () => {
  installFakeDOM();
  const consulted = "A router fitted on 30 judged runs of onsite:base2.5-coder:1.5b is consulted whenever a routed message reaches small, and sends it up a class when it expects small to miss.";
  const host = document.createElement("div");
  renderLearning(host, readLearning(undefined), { routing: readRouting(routingExtension({ router: fitted, because: consulted })) });
  const lines = collect(host, (n) => n.dataset?.routing === "consulted");
  assert.equal(lines.length, 1);
  assert.equal(lines[0].textContent, consulted);
  // With nothing fitted the reason is already in the router line, and is not said twice.
  const unfitted = document.createElement("div");
  renderLearning(unfitted, readLearning(undefined), { routing: readRouting(routingExtension()) });
  assert.equal(collect(unfitted, (n) => n.dataset?.routing === "consulted").length, 0);
  const leaves = collect(unfitted, (n) => (n.children ?? []).length === 0 && String(n.textContent ?? "").includes("no fit has been attempted"));
  assert.equal(leaves.length, 1, "the reason is in the router line only");
});

test("the routing block says where the labels came from and dates what it has", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderLearning(host, readLearning(undefined), {
    routing: readRouting(routingExtension({
      router: fitted,
      last_fit: { at: "2026-09-21T12:00:00.000Z", kind: "trained", reason: "It beat the baseline on held-out runs." },
    })),
  });
  const shown = text(host);
  assert.match(shown, /12 runs, on 2 of which you chose the model yourself\. 9 labelled: 4 judged by you outright, 5 read off your next message\./);
  assert.match(shown, /Saved Sep 22, 2026\./);
  assert.match(shown, /Last fit, Sep 21, 2026: a router was trained\. It beat the baseline on held-out runs\./);

  // A last fit with no usable date is still reported, without a dangling "Last fit, :".
  const undated = document.createElement("div");
  renderLearning(undated, readLearning(undefined), {
    routing: readRouting(routingExtension({ last_fit: { kind: "insufficient", reason: "9 of 20 examples." } })),
  });
  assert.match(text(undated), /Last fit: not enough examples\. 9 of 20 examples\./);
});

test("the fit button is withheld under the bar, and says by how much", () => {
  installFakeDOM();
  const under = document.createElement("div");
  renderLearning(under, readLearning(undefined), {
    routing: readRouting(routingExtension({ examples: { count: 12, delivered: 10, not_delivered: 2, need_total: 20, need_per_label: 5 } })),
  });
  const [button] = fitButtons(under);
  assert.ok(button);
  assert.equal(button.disabled, true);
  assert.match(text(under), /Not enough to fit yet: 12 of the 20 examples needed, 10 answered and 2 not, where at least 5 of each are needed\./);

  // Enough in total is not enough: one label short of its share withholds it too.
  const lopsided = document.createElement("div");
  renderLearning(lopsided, readLearning(undefined), {
    routing: readRouting(routingExtension({ examples: { count: 30, delivered: 28, not_delivered: 2, need_total: 20, need_per_label: 5 } })),
  });
  assert.equal(fitButtons(lopsided)[0].disabled, true);

  // Over the bar it is live, and pressing it runs the fit the app handed in.
  let fits = 0;
  const over = document.createElement("div");
  renderLearning(over, readLearning(undefined), { routing: readRouting(routingExtension()), fitRouter: () => { fits += 1; } });
  const [live] = fitButtons(over);
  assert.ok(!live.disabled);
  assert.match(text(over), /30 labelled examples are ready to fit on: 20 answered, 10 not\./);
  live.dispatch("click");
  assert.equal(fits, 1);
});

test("a withdrawn statement about how you communicate is struck through, and cannot be withdrawn again", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderLearning(host, readLearning(undefined), {
    communication: readCommunication({
      messages: 40,
      because: "Read from what you wrote, not from what you were told.",
      statements: [
        { key: "s1", kind: "language", statement: "You write in English.", evidence: 40, last_at: "2026-09-22T12:00:00.000Z", withdrawn: false },
        { key: "s2", kind: "length", statement: "You ask for short answers.", evidence: 7, last_at: "2026-09-22T12:00:00.000Z", withdrawn: true },
        { kind: "ask", statement: "no key, so not shown", evidence: 1, withdrawn: false },
      ],
    }),
  });
  const shown = text(host);
  assert.match(shown, /Read from what you wrote/);
  assert.match(shown, /Read from 40 messages you sent\./);
  assert.match(shown, /You write in English\. \(seen in 40 messages\)/);
  assert.doesNotMatch(shown, /no key, so not shown/);

  const struck = collect(host, (n) => n.tagName === "s");
  assert.equal(struck.length, 1);
  assert.equal(struck[0].textContent, "You ask for short answers.");
  assert.equal(struck[0].parentElement.dataset.withdrawn, "true");
  assert.match(text(struck[0].parentElement), /withdrawn/);

  // One button, for the statement still standing, carrying the key the app's one withdraw listener reads.
  const buttons = collect(host, (n) => n.dataset?.withdraws !== undefined);
  assert.deepEqual(buttons.map((b) => b.dataset.withdraws), ["s1"]);
  assert.match(buttons[0].getAttribute("aria-label"), /You write in English/);
});

test("verdicts posted to the API are counted apart from the person's, in routing and in the answers judged", () => {
  installFakeDOM();
  const routing = document.createElement("div");
  renderLearning(routing, readLearning(undefined), {
    routing: readRouting(routingExtension({ said_by_person: 1, recorded_through_api: 3 })),
  });
  // Neither "judged by you" nor "read off your next message": the daemon counts them apart.
  assert.match(text(routing), /9 labelled: 1 judged by you outright, 3 recorded through the API rather than the app, 5 read off your next message\./);

  const judged = document.createElement("div");
  renderLearning(judged, readLearning(undefined), {
    styleCorpus: readStyleCorpus({
      approved: 14, rejected: 3, by_person: 2, by_api: 7, unlabelled: 22, need_approved: 20, need_rejected: 10, fittable: false, because: "",
    }),
  });
  assert.match(text(judged), /14 approved and 3 rejected, 2 of them judged by you and 7 recorded through the API rather than the app; 22 not judged at all\./);
});

/*
 * Found on 2026-09-29: a run that labelled itself by failing or coming back empty was said to have been
 * "read off your next message", because every label that was not a verdict was counted that way here.
 */
test("labels are said to come from what gave them: a verdict, the next message, or how the run ended", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderLearning(host, readLearning(undefined), {
    routing: readRouting(routingExtension({ read_off_next_message: 3, from_run_ending: 2 })),
  });
  assert.match(text(host), /9 labelled: 4 judged by you outright, 3 read off your next message, 2 by how they ended: they failed or came back empty\./);
  // One in the singular, and none not said at all.
  assert.match(routingCountsLine(readRouting(routingExtension({ labelled: 8, read_off_next_message: 3, from_run_ending: 1 }))),
    /4 judged by you outright, 3 read off your next message, 1 by how it ended: it failed or came back empty\.$/);
  assert.match(routingCountsLine(readRouting(routingExtension({ labelled: 7, read_off_next_message: 3, from_run_ending: 0 }))),
    /4 judged by you outright, 3 read off your next message\.$/);
  // Beside verdicts posted to the API, too.
  assert.match(routingCountsLine(readRouting(routingExtension({ said_by_person: 1, recorded_through_api: 3, read_off_next_message: 3, from_run_ending: 2 }))),
    /9 labelled: 1 judged by you outright, 3 recorded through the API rather than the app, 3 read off your next message, 2 by how they ended: they failed or came back empty\.$/);
  // A daemon that does not count them apart keeps the remainder where it was: nothing here can split it.
  assert.match(routingCountsLine(readRouting(routingExtension())), /4 judged by you outright, 5 read off your next message\.$/);
  assert.equal(readRouting(routingExtension()).fromRunEnding, null);
});

test("the answers you judged are counted against the bar a fit needs, and the fit button waits for it", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderLearning(host, readLearning(undefined), {
    styleCorpus: readStyleCorpus({
      approved: 14, rejected: 3, by_person: 9, unlabelled: 22, need_approved: 20, need_rejected: 10, fittable: false,
      because: "Judge a few more replies and this becomes fittable.",
    }),
  });
  const shown = text(host);
  assert.match(shown, /14 approved and 3 rejected, 9 of them judged by you; 22 not judged at all\./);
  assert.match(shown, /A fit needs 20 approved and 10 rejected\./);
  assert.match(shown, /Judge a few more replies/);

  // Under the bar the button is there but withheld, and says why: the way to a fit is visible before one can run.
  const [withheld] = styleButtons(host);
  assert.ok(withheld, "the fit button is offered under the bar");
  assert.equal(withheld.disabled, true);
  assert.match(withheld.title, /A fit needs 20 approved and 10 rejected\./);
  assert.match(withheld.getAttribute("aria-label"), /on the answers you judged/);
  assert.equal(collect(host, (n) => n.tagName === "button").length, 1, "and it is the only control in the block");

  // Over the bar it is live, and pressing it runs the fit the app handed in.
  let fits = 0;
  const enough = document.createElement("div");
  renderLearning(enough, readLearning(undefined), {
    styleCorpus: readStyleCorpus({ approved: 25, rejected: 12, fittable: true }),
    fitStyle: () => { fits += 1; },
  });
  assert.match(text(enough), /Enough to fit on\./);
  const [live] = styleButtons(enough);
  assert.equal(live.disabled, false);
  assert.equal(live.textContent, "Fit the reply-style specialist");
  live.dispatch("click");
  assert.equal(fits, 1);
});

// Found on 2026-09-29: over the bar the button was live on a daemon with no trainer, and a press failed at once.
test("the reply-style fit waits for a machine that can fit, and says why", () => {
  installFakeDOM();
  const corpus = readStyleCorpus({ approved: 33, rejected: 13, by_person: 46, fittable: true, need_approved: 20, need_rejected: 5 });
  const none = document.createElement("div");
  let fits = 0;
  renderLearning(none, readLearning(undefined), {
    styleCorpus: corpus, fitStyle: () => { fits += 1; },
    styleStartable: { ok: false, because: "No trainer is nominated on this machine, so nothing can be fitted here." },
  });
  const [withheld] = styleButtons(none);
  assert.equal(withheld.disabled, true);
  assert.match(withheld.title, /No trainer is nominated/);
  assert.match(text(none), /No trainer is nominated on this machine, so nothing can be fitted here\./, "the reason is on the page, not only in a tooltip");

  const able = document.createElement("div");
  renderLearning(able, readLearning(undefined), { styleCorpus: corpus, fitStyle: () => { fits += 1; }, styleStartable: { ok: true, because: "Nothing has been fitted here yet." } });
  const [live] = styleButtons(able);
  assert.equal(live.disabled, false);
  assert.doesNotMatch(text(able), /Nothing has been fitted here yet/, "a machine that can fit adds nothing to the block");
  live.dispatch("click");
  assert.equal(fits, 1);

  // Under the bar the corpus's own shortfall is the reason, whatever the machine.
  const under = document.createElement("div");
  renderLearning(under, readLearning(undefined), {
    styleCorpus: readStyleCorpus({ approved: 2, rejected: 0, fittable: false, need_approved: 20, need_rejected: 5 }),
    styleStartable: { ok: false, because: "No trainer is nominated on this machine, so nothing can be fitted here." },
  });
  assert.match(styleButtons(under)[0].title, /A fit needs 20 approved and 5 rejected\./);
  assert.doesNotMatch(text(under), /No trainer is nominated/);
});

test("while the daemon is fitting the router, the block says so and the button waits", () => {
  installFakeDOM();
  const root = document.createElement("div");
  renderLearning(root, readLearning(undefined), { routing: readRouting(routingExtension({ fitting: true })) });
  const [button] = fitButtons(root);
  assert.ok(button, "the button is still there");
  assert.equal(button.disabled, true, "and disabled while a fit is in flight");
  assert.match(text(root), /Fitting the router/);
  assert.equal(readRouting(routingExtension()).fitting, false, "absent is not fitting");
});

test("a fit that did not measure its AUC is not shown as an AUC of zero", () => {
  installFakeDOM();
  const root = document.createElement("div");
  renderLearning(root, readLearning(undefined), { routing: readRouting(routingExtension({ router: { ...fitted, auc: null } })) });
  const shown = text(root);
  assert.match(shown, /fitted on 40 examples/);
  assert.doesNotMatch(shown, /AUC/);
  assert.equal(readRouting(routingExtension({ router: fitted })).router.auc, 0.9, "a measured AUC still reads as a fraction");
});

/*
 * Every class on this machine was bound to one local model, so a delegated run could never use a
 * second model, and the only way to change that was a text editor on the config file. The block offers
 * what the daemon says exists, keeps a binding the list does not offer as its own choice, and sends
 * the three bindings together.
 */
test("the who-does-what block offers the daemon's candidates and saves the three bindings together", async () => {
  const { readModelClasses } = await import("../dist/src/learning.js");
  installFakeDOM();
  const published = {
    classes: { frontier: { provider: "pool", model: "chat-k2.6" }, mid: { provider: "onsite", model: "base3.6:27b" }, small: { provider: "onsite", model: "gone:1b" } },
    candidates: [
      { provider: "pool", model: "chat-k2.6", local: false, label: "chat-k2.6 (pool)" },
      { provider: "onsite", model: "base3.6:27b", local: true, label: "base3.6:27b (onsite, on this machine)" },
      { provider: "onsite", model: "base3.8:27b-mlx", local: true, label: "base3.8:27b-mlx (onsite, on this machine)" },
    ],
  };
  const read = readModelClasses(published);
  assert.equal(read.present, true);
  assert.deepEqual(read.classes.frontier, { provider: "pool", model: "chat-k2.6" });
  assert.equal(read.candidates.length, 3);
  assert.equal(readModelClasses(undefined).present, false);

  const saved = [];
  const root = document.createElement("div");
  renderLearning(root, readLearning(undefined), { modelClasses: read, saveModelClasses: (classes) => saved.push(classes) });
  const selects = collect(root, (n) => n.dataset?.modelClass !== undefined);
  assert.deepEqual(selects.map((s) => s.dataset.modelClass), ["frontier", "mid", "small"]);
  const value = (name) => selects.find((s) => s.dataset.modelClass === name).value;
  assert.equal(value("frontier"), "pool:chat-k2.6", "the current binding is selected");
  assert.equal(value("small"), "onsite:gone:1b", "a binding the list does not offer is kept as its own choice, not replaced");
  const small = selects.find((s) => s.dataset.modelClass === "small");
  assert.ok(small.children.some((o) => o.value === "onsite:gone:1b" && /not currently listed/.test(o.textContent)));

  small.value = "onsite:base3.8:27b-mlx";
  const button = collect(root, (n) => n.dataset?.savesModelClasses !== undefined)[0];
  button.dispatch("click");
  assert.deepEqual(saved, [{ frontier: "pool:chat-k2.6", mid: "onsite:base3.6:27b", small: "onsite:base3.8:27b-mlx" }]);

  // Nothing to apply it with: the button is there and disabled, so the setting is visibly not editable.
  const readOnly = document.createElement("div");
  renderLearning(readOnly, readLearning(undefined), { modelClasses: read });
  assert.equal(collect(readOnly, (n) => n.dataset?.savesModelClasses !== undefined)[0].disabled, true);
  // A daemon that publishes none says so rather than showing empty choices.
  const none = document.createElement("div");
  renderLearning(none, readLearning(undefined), { modelClasses: readModelClasses(undefined) });
  assert.equal(collect(none, (n) => n.dataset?.modelClass !== undefined).length, 0);
});

/*
 * The Settings panel is redrawn on every workbench refresh, a few seconds apart. A choice made in a
 * select and not yet saved must survive the redraw, or Save sends what the daemon already had.
 */
test("an unsaved binding choice survives the panel being redrawn", async () => {
  const { readModelClasses } = await import("../dist/src/learning.js");
  installFakeDOM();
  const published = {
    classes: { frontier: { provider: "pool", model: "chat-k2.6" }, mid: { provider: "pool", model: "chat-k2.6" }, small: { provider: "onsite", model: "base3.8:27b-mlx" } },
    candidates: [
      { provider: "pool", model: "chat-k2.6", local: false, label: "chat-k2.6 (pool)" },
      { provider: "onsite", model: "base3.6:27b", local: true, label: "base3.6:27b (onsite, on this machine)" },
      { provider: "onsite", model: "base3.8:27b-mlx", local: true, label: "base3.8:27b-mlx (onsite, on this machine)" },
    ],
  };
  const root = document.createElement("div");
  const saved = [];
  const draw = () => renderLearning(root, readLearning(undefined), { modelClasses: readModelClasses(published), saveModelClasses: (c) => saved.push(c) });
  draw();
  collect(root, (n) => n.dataset?.modelClass === "mid")[0].value = "onsite:base3.6:27b";
  draw();
  assert.equal(collect(root, (n) => n.dataset?.modelClass === "mid")[0].value, "onsite:base3.6:27b", "the choice outlives the redraw");
  collect(root, (n) => n.dataset?.savesModelClasses !== undefined)[0].dispatch("click");
  assert.deepEqual(saved, [{ frontier: "pool:chat-k2.6", mid: "onsite:base3.6:27b", small: "onsite:base3.8:27b-mlx" }]);
});

test("each class shows its own last fit, and only a class that could change a choice offers Fit", () => {
  installFakeDOM();
  const host = document.createElement("div");
  const asked = [];
  renderLearning(host, readLearning(undefined), {
    routing: readRouting(routingExtension({
      last_fit: { at: "2026-09-27T01:38:00.000Z", for_class: "mid", kind: "insufficient", reason: "three examples" },
      by_class: {
        frontier: { bound_to: "onsite:base3.6:27b", examples: 28, delivered: 22, consultable: false, fittable: false,
          last_fit: { at: "2026-09-27T01:16:00.000Z", kind: "useless", reason: "caught none of the misses", bound_to: "onsite:base3.6:27b" } },
        mid: { bound_to: "pool:chat-k2.6", examples: 3, delivered: 3, consultable: true, fittable: false,
          last_fit: { at: "2026-09-27T01:38:00.000Z", kind: "insufficient", reason: "three examples", bound_to: "pool:chat-k2.6" } },
        small: { bound_to: "onsite:base3.8:27b-mlx", examples: 24, delivered: 12, consultable: true, fittable: true, last_fit: null },
      },
    })),
    fitRouter: (forClass) => asked.push(forClass),
    selfTraining: { present: true, enabled: true, because: "waiting: a run is in progress" },
  });
  const shown = text(host);
  assert.match(shown, /Caught none of the misses\./, "the frontier verdict is on screen, not hidden by the newest fit");
  assert.match(shown, /could never change a choice/);
  assert.match(shown, /Self-training is on/);
  const buttons = fitButtons(host);
  assert.deepEqual(buttons.map((b) => b.dataset.fitsRouter), ["mid", "small"], "no Fit for a class with nothing above it");
  assert.equal(buttons[0].disabled, true, "mid has too few judged runs");
  assert.ok(!buttons[1].disabled, "small has enough of each outcome");
  buttons[1].dispatch("click");
  assert.deepEqual(asked, ["small"]);
});

// Found on 2026-09-29: "Last fit, Sep 29, 2026: not enough examples. the mid rung delivered all 1 checked piece".
test("a class's last fit reads as sentences, whatever case the daemon's reason starts in", () => {
  installFakeDOM();
  const host = document.createElement("div");
  renderLearning(host, readLearning(undefined), {
    routing: readRouting(routingExtension({
      by_class: {
        mid: { bound_to: "onsite:compact2:latest", examples: 1, delivered: 1, consultable: true, fittable: false,
          last_fit: { at: "2026-09-29T00:48:25.174Z", kind: "insufficient", bound_to: "onsite:compact2:latest",
            reason: "the mid class answered its only judged run, so there is no miss to learn from. A router fitted on this could only ever say 'do not escalate'" } },
        small: { bound_to: "onsite:base2.5-coder:1.5b", examples: 24, delivered: 15, consultable: true, fittable: true,
          last_fit: { at: "2026-09-29T01:00:11.425Z", kind: "useless", bound_to: "onsite:base2.5-coder:1.5b",
            reason: "escalation recall 0.00 is below 0.2: of 24 held-out examples it let 9 botches through. Not saved — it would cost an embedding call per task and change nothing." } },
      },
    })),
  });
  const shown = text(host);
  assert.match(shown, /Last fit, Sep 29, 2026: not enough examples\. The mid class answered its only judged run, .* could only ever say 'do not escalate'\./);
  assert.match(shown, /Last fit, Sep 29, 2026: what it fitted was no use\. Escalation recall 0\.00 is below 0\.2: .* change nothing\./);
  assert.doesNotMatch(shown, /nothing\.\./, "a reason that ends its own sentence is not given a second full stop");
});

test("replies nobody has judged are listed under Routing, and a verdict pressed there stays pressed through a redraw", async () => {
  installFakeDOM();
  const host = document.createElement("div");
  const calls = [];
  let answer;
  const judgeReply = (runId, delivered) => { calls.push([runId, delivered]); return new Promise((resolve) => { answer = resolve; }); };
  const reply = (over) => ({ at: "2026-09-27T10:00:00.000Z", reply: "At nine.", model: "onsite:base3.8:27b-mlx", guessed: null, ...over });
  const listing = (count, runs) => readRouting(routingExtension({ to_judge: { count, runs } }));
  const draw = (routing) => renderLearning(host, readLearning(undefined), { routing, judgeReply });
  const row = (runId) => collect(host, (n) => n.dataset?.judgeRun === runId)[0];
  const verdictButton = (runId, delivered) => collect(row(runId), (n) => n.dataset?.verdict === String(delivered))[0];

  const both = listing(9, [
    reply({ run_id: "run-a", asked: "when does the shop close", reply: "## Hours - At **nine**, per `hours.txt` from `web__fetch_url`, 9 - 5 on Sundays." }),
    reply({ run_id: "run-b", asked: "and on sundays", guessed: false, guessed_because: "you corrected it" }),
    { run_id: 7, asked: "a row nothing could judge" },
    // Found on 2026-10-01: an answer led by its table was previewed with its pipes and rule row.
    reply({ run_id: "run-t", asked: "mean estimates", reply: "| Resource | Mean estimate | |---|---| | **Oil** | 11,400 MMBO | | Gas | 88,171 BCFG |" }),
  ]);
  draw(both);
  let shown = text(host);
  assert.match(shown, /9 answered replies are waiting for your verdict/);
  assert.match(shown, /The newest 3 are below/, "a row without a run id is not drawn");
  assert.match(text(row("run-t")), /Resource · Mean estimate · Oil · 11,400 MMBO · Gas · 88,171 BCFG/, "a table's cells, without its pipes or rule row");
  assert.match(shown, /At nine\./, "the start of the answer, to judge it by");
  assert.match(shown, /Hours · At nine, per hours\.txt from web__fetch_url, 9 - 5 on Sundays\./, "its words without the markdown; a range and a tool's name left alone");
  assert.match(shown, /guessed from your next message: not what you asked/);
  assert.equal(row("run-a").dataset.judgeRun, "run-a");

  verdictButton("run-a", true).dispatch("click");
  assert.deepEqual(calls, [["run-a", true]]);
  // The app redraws the moment the command is accepted, before the press hears back.
  draw(both);
  assert.equal(verdictButton("run-a", true).disabled, true, "still waiting after the redraw");
  assert.match(text(row("run-a")), /Recording your verdict/);

  answer(true);
  await new Promise((resolve) => setTimeout(resolve, 0));
  draw(both);
  shown = text(host);
  assert.match(text(row("run-a")), /Answered · Your verdict is recorded\./, "recorded, though the daemon's list has not caught up");
  assert.equal(verdictButton("run-a", true).getAttribute("aria-pressed"), "true");
  assert.ok(!verdictButton("run-a", false).disabled, "a change of mind is one more press");
  assert.match(shown, /8 answered replies are waiting/);

  // The daemon catches up: the run leaves its list and its count.
  const caughtUp = listing(8, [reply({ run_id: "run-b", asked: "and on sundays", guessed: false })]);
  draw(caughtUp);
  assert.equal(row("run-a"), undefined);
  assert.match(text(host), /8 answered replies are waiting/, "not counted off twice");

  // A verdict the daemon refused leaves the row asking, with its buttons live.
  verdictButton("run-b", false).dispatch("click");
  answer(false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(!verdictButton("run-b", false).disabled);
  assert.equal(verdictButton("run-b", false).getAttribute("aria-pressed"), "false");
  assert.match(text(row("run-b")), /guessed from your next message/);

  // Nothing is drawn where nothing could send a verdict.
  renderLearning(host, readLearning(undefined), { routing: caughtUp });
  assert.equal(row("run-b"), undefined);
});

/*
 * Found on 2026-09-29: the list did not say which replies were routing trials -- runs the router sent to a
 * class it would have passed over -- and a trial's verdict is what the trial is for.
 */
test("a routing trial waiting for a verdict says so in one word beside its model, and nothing else changes", () => {
  installFakeDOM();
  const host = document.createElement("div");
  const routing = readRouting(routingExtension({ to_judge: { count: 2, runs: [
    { run_id: "run-tried", at: "2026-09-29T10:00:00.000Z", asked: "List the files in the data folder.", reply: "a.txt", model: "onsite:base2.5-coder:1.5b", guessed: null, trial: true },
    { run_id: "run-plain", at: "2026-09-29T09:00:00.000Z", asked: "What is the capital of Canada?", reply: "Ottawa.", model: "onsite:base3.8:27b-mlx", guessed: null },
  ] } }));
  assert.deepEqual(routing.toJudge.runs.map((reply) => reply.trial), [true, false]);
  renderLearning(host, readLearning(undefined), { routing, judgeReply: async () => true });
  const row = (runId) => collect(host, (n) => n.dataset?.judgeRun === runId)[0];
  const meta = (runId) => collect(row(runId), (n) => String(n.className ?? "").includes("routing-judge-meta"))[0].textContent;
  assert.match(meta("run-tried"), /^base2\.5-coder:1\.5b · .+ · trial$/);
  assert.equal(row("run-tried").dataset.trial, "true");
  assert.doesNotMatch(meta("run-plain"), /trial/);
  assert.equal(row("run-plain").dataset.trial, undefined);
});

/*
 * Found on 2026-09-29: only an environment variable could turn routing trials off, and nobody can set one
 * from the app. The choice is made under Settings › Routing, and nowhere else.
 */
test("routing trials are chosen under Routing, from what the daemon applies, and sent at once", async () => {
  installFakeDOM();
  const routingHost = document.createElement("div");
  const panel = document.createElement("div");
  const sent = [];
  const setRoutingTrials = async (trials) => { sent.push(trials); return true; };
  const draw = (over) => renderLearning(panel, readLearning(undefined), { routingHost, routing: readRouting(routingExtension(over)), setRoutingTrials });
  const menu = () => collect(routingHost, (n) => n.dataset?.routingTrials === "true")[0];

  draw({ trials: { every: 10, per_day: 3 } });
  assert.equal(menu().value, "on");
  assert.deepEqual(collect(menu(), (n) => n.tagName === "option").map((option) => option.textContent), ["One message in 10", "Off"]);
  assert.match(text(collect(routingHost, (n) => n.dataset?.routing === "trials")[0]), /Trials/);
  menu().value = "off";
  menu().dispatch("change");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(sent, ["off"]);
  draw({ trials: null });
  assert.equal(menu().value, "off", "drawn from what the daemon applies");
  assert.equal(collect(menu(), (n) => n.tagName === "option")[0].textContent, "One message in 10", "what choosing on gives");
  // A rate set some other way -- the environment variable, on a daemon started by a script -- is named as it is.
  draw({ trials: { every: 1, per_day: 3 } });
  assert.equal(collect(menu(), (n) => n.tagName === "option")[0].textContent, "Every message");

  // Not rebuilt under an open menu: the workbench is read again every few seconds and closed it.
  const open = menu();
  open.focus();
  draw({ trials: { every: 10, per_day: 3 } });
  assert.equal(menu(), open, "the same menu, left where it was");
  document.activeElement = null;
  draw({ trials: { every: 10, per_day: 3 } });
  assert.notEqual(menu(), open);
  assert.equal(menu().value, "on");

  // A daemon that says nothing of trials is offered no choice about them, nor is a page that cannot send one.
  draw({});
  assert.equal(menu(), undefined);
  renderLearning(panel, readLearning(undefined), { routingHost, routing: readRouting(routingExtension({ trials: null })) });
  assert.equal(menu(), undefined);
});

/*
 * Found on 2026-09-28: the queue offered answered or not what I asked for fifty-six replies, several of
 * them other sessions' test prompts ("Reply with exactly: two"), and neither was true of a test.
 */
test("a reply can be left out of what routing learns from, as a third answer beside the two verdicts", async () => {
  installFakeDOM();
  const host = document.createElement("div");
  const setAsideCalls = [];
  const routing = readRouting(routingExtension({ to_judge: { count: 2, runs: [
    { run_id: "run-test", at: "2026-09-27T10:00:00.000Z", asked: "Reply with exactly: two", reply: "two", model: "onsite:base3.6:27b", guessed: null },
  ] } }));
  renderLearning(host, readLearning(undefined), {
    routing, judgeReply: async () => true, setAside: async (runId) => { setAsideCalls.push(runId); return true; },
  });
  const row = collect(host, (n) => n.dataset?.judgeRun === "run-test")[0];
  const leave = collect(row, (n) => n.dataset?.verdict === "aside")[0];
  assert.equal(leave.textContent, "Leave out");
  assert.match(leave.title, /not used to learn routing/);
  leave.dispatch("click");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(setAsideCalls, ["run-test"]);
  assert.match(text(row), /Left out · Your verdict is recorded\./);
  assert.equal(leave.getAttribute("aria-pressed"), "true");

  // Without a way to set a reply aside, the row offers the two verdicts as before.
  const plain = document.createElement("div");
  renderLearning(plain, readLearning(undefined), { routing, judgeReply: async () => true });
  assert.equal(collect(plain, (n) => n.dataset?.verdict === "aside").length, 0);
});

test("while the machine keeps every fit waiting, each specialist's own shortfall is listed under the loop's line", () => {
  installFakeDOM();
  const host = document.createElement("div");
  const selfTraining = readSelfTraining({
    enabled: true, because: "waiting: the machine is busy with other work (load 12.0 on 18 cores)",
    weighed_at: "2026-09-28T01:00:00.000Z",
    waiting: [
      { specialist: "reply-style", because: "150 examples, enough to fit; it waits for the machine", ready: true },
      { specialist: "page-reader", because: "No page has been answered by hand yet" },
      { because: "a row with no specialist" },
    ],
  });
  assert.equal(selfTraining.standings.length, 2, "a row naming no specialist is dropped");
  renderLearning(host, readLearning(undefined), { routing: readRouting(routingExtension()), selfTraining });
  const shown = text(host);
  assert.match(shown, /load 12\.0 on 18 cores/);
  assert.match(shown, /Each specialist, as of/);
  assert.match(shown, /Reply style\s+— 150 examples, enough to fit/);
  assert.match(shown, /Page reader\s+— No page has been answered by hand yet/);
  const ready = collect(host, (n) => n.dataset?.ready === "true");
  assert.deepEqual(ready.map((n) => n.dataset.specialist), ["reply-style"]);

  // Off, the loop says so and lists nothing; an older daemon's extension lists nothing either.
  renderLearning(host, readLearning(undefined), { routing: readRouting(routingExtension()), selfTraining: { ...selfTraining, enabled: false } });
  assert.equal(collect(host, (n) => n.dataset?.specialist !== undefined).length, 0);
  assert.deepEqual(readSelfTraining({ enabled: true, because: "" }).standings, []);
});
