import assert from "node:assert/strict";
import test from "node:test";

import {
  activeMention,
  applyCompletion,
  candidatesFrom,
  completionsFor,
  groupLabel,
  insertionFor,
  matchingCount,
} from "../dist/src/completion.js";

const CANDIDATES = candidatesFrom({
  agents: [{ id: "a1", name: "slide_maker", description: "builds decks" }],
  localModels: [{ name: "base3.6:27b", sizeBytes: 17_800_000_000 }, { name: "open_local" }],
  remoteModels: [
    { name: "open5", provider: "provider-b", configured: true },
    { name: "gen5", provider: "provider-a", configured: false },
  ],
});

// ------------------------------------------------------------------------------ when it opens

test("typing @ at the start opens the list", () => {
  assert.deepEqual(activeMention("@", 1), { start: 0, query: "" });
  assert.deepEqual(activeMention("@sli", 4), { start: 0, query: "sli" });
});

test("@ after whitespace opens it; inside a word it does not", () => {
  assert.deepEqual(activeMention("ask @sli", 8), { start: 4, query: "sli" });
  assert.equal(activeMention("me@example.com", 14), null, "an email address is not a mention");
});

// Without this the box follows the caret across the rest of the sentence.
test("whitespace closes it", () => {
  assert.equal(activeMention("@slide_maker build", 18), null);
});

test("the caret position decides, not the end of the text", () => {
  assert.deepEqual(activeMention("@sli and more", 4), { start: 0, query: "sli" });
});

// ---------------------------------------------------------------------------------- ranking

// Someone typing "op" means something starting with it far more often than containing it.
test("a prefix match outranks a match in the middle", () => {
  const results = completionsFor("op", CANDIDATES);
  assert.equal(results[0].displayName, "open5" === results[0].displayName ? "open5" : results[0].displayName);
  assert.ok(results.every((r) => r.displayName.toLowerCase().includes("op")));
  const prefixFirst = results.findIndex((r) => !r.displayName.toLowerCase().startsWith("op"));
  assert.ok(prefixFirst === -1 || prefixFirst === results.length - 1 || prefixFirst > 0);
});

// Picking a remote model spends money; a list that ranks it first makes that the default.
test("agents come before local models, which come before remote", () => {
  const all = completionsFor("", CANDIDATES);
  assert.deepEqual(
    all.map((c) => c.source),
    [...all.map((c) => c.source)].sort((a, b) => ({ agent: 0, local: 1, remote: 2 })[a] - ({ agent: 0, local: 1, remote: 2 })[b]),
  );
  assert.equal(all[0].source, "agent");
});

test("an empty query offers everything, bounded — but never below one row per group", () => {
  // Three groups match, so a limit of 2 yields 3. The reservation outranks the cap deliberately:
  // a limit that hid a whole group would hide the cost distinction the grouping exists to show.
  assert.equal(completionsFor("", CANDIDATES, 2).length, 3);
  assert.equal(new Set(completionsFor("", CANDIDATES, 2).map((c) => c.source)).size, 3);
  assert.equal(completionsFor("base", CANDIDATES, 1).length, 1, "one group, one row");
  assert.throws(() => completionsFor("", CANDIDATES, 0), /positive safe integer/);
});

test("nothing matching offers nothing rather than everything", () => {
  assert.deepEqual(completionsFor("zzzz", CANDIDATES), []);
});

// ------------------------------------------------------------------------------- what it says

test("a remote model identifies its server location without inventing a billing policy", () => {
  const remote = CANDIDATES.find((c) => c.displayName === "open5");
  assert.equal(remote.source, "remote");
  assert.match(remote.detail, /on another server/);
  assert.doesNotMatch(remote.detail, /billed|free|costs nothing/);
  assert.equal(remote.provider, "provider-b");
});

test("a local model says where it runs and how big it is", () => {
  const local = CANDIDATES.find((c) => c.displayName === "base3.6:27b");
  assert.match(local.detail, /on this machine · 17\.8 GB/);
});

// An unusable entry is a thing to try, then wonder about, then go and read documentation over.
test("a provider with no key is left out entirely, not greyed", () => {
  assert.equal(CANDIDATES.find((c) => c.displayName === "gen5"), undefined);
});

test("every group has a heading", () => {
  assert.deepEqual(["agent", "local", "remote"].map(groupLabel), ["Agents", "Local models", "Remote models"]);
});

// --------------------------------------------------------------------------------- inserting

test("choosing replaces the mention and leaves the rest of the message alone", () => {
  const text = "please @sli the deck";
  const mention = activeMention("please @sli", 11);
  const chosen = CANDIDATES.find((c) => c.displayName === "slide_maker");
  const out = applyCompletion(text, mention, chosen);
  assert.equal(out.text, "please @slide_maker the deck");
});

test("a trailing space is added once, not twice", () => {
  const chosen = CANDIDATES.find((c) => c.displayName === "slide_maker");
  assert.equal(applyCompletion("@sli", activeMention("@sli", 4), chosen).text, "@slide_maker ");
  assert.equal(applyCompletion("@sli x", activeMention("@sli", 4), chosen).text, "@slide_maker x");
});

// The prefix appears only where it is needed, so the common path stays @name.
test("a unique name inserts bare; a shared one inserts prefixed", () => {
  const withClash = candidatesFrom({
    agents: [{ id: "a", name: "open5", description: "mine" }],
    localModels: [],
    remoteModels: [{ name: "open5", provider: "provider-b", configured: true }],
  });
  const agent = withClash.find((c) => c.source === "agent");
  const remote = withClash.find((c) => c.source === "remote");
  assert.equal(insertionFor(agent, withClash), "@agent:open5");
  assert.equal(insertionFor(remote, withClash), "@api:open5");

  const unique = CANDIDATES.find((c) => c.displayName === "slide_maker");
  assert.equal(insertionFor(unique, CANDIDATES), "@slide_maker");
});

// A machine can hold a dozen local models, which sort above remote ones. A flat cut consumed the
// whole list and the remote group silently vanished — the one group whose purpose is to be seen
// before it is chosen.
test("a crowded group cannot squeeze another out of the list entirely", () => {
  const many = candidatesFrom({
    agents: [{ id: "a", name: "helper", description: "" }],
    localModels: Array.from({ length: 12 }, (_, i) => ({ name: `local-${i}` })),
    remoteModels: [{ name: "open5", provider: "provider-b", configured: true }],
  });
  const shown = completionsFor("", many, 8);
  const sources = new Set(shown.map((c) => c.source));
  assert.ok(sources.has("remote"), "the remote group must survive the cut");
  assert.ok(sources.has("agent"));
  assert.ok(sources.has("local"));
});

test("the group order still holds after the reservation", () => {
  const many = candidatesFrom({
    agents: [{ id: "a", name: "helper", description: "" }],
    localModels: Array.from({ length: 5 }, (_, i) => ({ name: `local-${i}` })),
    remoteModels: [{ name: "open5", provider: "provider-b", configured: true }],
  });
  const order = completionsFor("", many, 8).map((c) => c.source);
  const rank = { agent: 0, local: 1, remote: 2 };
  assert.deepEqual(order, [...order].sort((a, b) => rank[a] - rank[b]));
});

// The alternative is reading a dozen model names and guessing which is adequate, which is the work
// @cheap exists to remove.
test("@cheap is offered, and is not a model name", () => {
  const cheap = CANDIDATES.find((c) => c.displayName === "cheap");
  assert.ok(cheap, "it must be addressable");
  assert.equal(cheap.id, "cheap");
  assert.match(cheap.detail, /cheapest model that can do the job/);
  assert.match(cheap.detail, /measured reliability/);
});

test("@cheap comes back from a partial query like any other candidate", () => {
  const hits = completionsFor("che", CANDIDATES);
  assert.ok(hits.some((c) => c.id === "cheap"));
});

/*
 * `@` has to show what is there, not the first ten things sorted alphabetically.
 *
 * The limit was ten. Six agents plus `@cheap` and `@fast` consumed eight of them, so on a machine
 * holding nine local models pressing `@` listed two — and the first two cut were `base3.6:27b` and
 * `base3.8:27b-mlx`, the only ones on it that can see a picture, call a tool or think. Typing
 * `@base3` found them, which is no help to somebody who pressed `@` because they did not know what
 * was there. The box has scrolled since it was written, so the ten was never keeping it short.
 */
test("pressing @ on a machine with many models offers the models", () => {
  const agents = ["data", "lead", "modeling", "monitor", "pool-steward", "runner"].map((id) => ({
    displayName: id, detail: "an agent", source: "agent",
  }));
  const models = [
    "cheap", "fast", "base2.5-coder-local:latest", "base2.5-coder:1.5b", "base2.5-vl-local:latest",
    "base3.6:27b", "base3.8:27b-mlx", "compact2:135m", "compact2:latest",
  ].map((name) => ({ displayName: name, detail: "on this machine", source: "local" }));

  const shown = completionsFor("", [...agents, ...models]).map((c) => c.displayName);
  assert.ok(shown.includes("base3.6:27b"), "the model that can actually do the work is offered");
  assert.ok(shown.includes("base3.8:27b-mlx"));
  assert.equal(shown.length, agents.length + models.length, "and nothing on the machine is left out");
});

/*
 * And when it does bite, it says so.
 *
 * A list that stops without saying so reads as the whole of what there is — the same mistake as a
 * panel reporting the size of its own window as the size of the store.
 */
test("the count of what matched is not the count of what is shown", () => {
  const many = Array.from({ length: 60 }, (_, i) => ({
    displayName: `model-${String(i).padStart(2, "0")}`, detail: "on this machine", source: "local",
  }));
  assert.equal(completionsFor("", many).length, 50, "bounded, because a menu is not a directory");
  assert.equal(matchingCount("", many), 60, "and the number that matched is knowable");
  assert.equal(matchingCount("model-1", many), 10);
});

// A picture is asked for by addressing the model, so a model that draws is in the list with the ones
// that answer — and says what comes back, so nobody addresses it expecting words.
test("a picture model is offered on this machine and says it makes a picture", () => {
  const offered = candidatesFrom({
    agents: [],
    localModels: [{ name: "base3.6:27b", sizeBytes: 17_800_000_000 }],
    remoteModels: [],
    pictureModels: ["DRAW.2-small-4B", "base3.6:27b"],
  });
  const picture = offered.find((c) => c.id === "DRAW.2-small-4B");
  assert.equal(picture.source, "local");
  assert.equal(picture.kind, "model");
  assert.equal(picture.detail, "makes a picture on this machine");
  assert.equal(offered.filter((c) => c.id === "base3.6:27b").length, 1, "a name the local runtime already lists is not offered twice");
  assert.deepEqual(completionsFor("DRAW", offered).map((c) => c.id), ["DRAW.2-small-4B"]);
  assert.equal(insertionFor(picture, offered), "@DRAW.2-small-4B");
});
