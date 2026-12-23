import assert from "node:assert/strict";
import test from "node:test";

import { addressHint, mentionsIn, nameAvailable, resolveAddress } from "../dist/src/addressing.js";

const AGENTS = [
  { id: "agent-1", displayName: "slide_maker", kind: "agent", source: "agent" },
  { id: "agent-2", displayName: "auditor", kind: "agent", source: "agent" },
];
const MODELS = [
  { id: "open5", displayName: "open5", kind: "model", source: "remote" },
  { id: "base3.6:27b", displayName: "base3.6:27b", kind: "model", source: "local" },
];
const ALL = [...AGENTS, ...MODELS];

test("an agent is addressed by name, and the address is stripped from the request", () => {
  const r = resolveAddress("@slide_maker build the deck", ALL);
  assert.equal(r.status, "addressed");
  assert.equal(r.target.kind, "agent");
  assert.equal(r.target.id, "agent-1");
  assert.equal(r.body, "build the deck");
});

test("a model is addressed the same way, and is marked as a model", () => {
  const r = resolveAddress("@open5 summarise this", ALL);
  assert.equal(r.status, "addressed");
  assert.equal(r.target.kind, "model");
});

test("a model id containing dots and colons still parses", () => {
  const r = resolveAddress("@base3.6:27b do it", ALL);
  assert.equal(r.status, "addressed");
  assert.equal(r.target.id, "base3.6:27b");
});

test("names are matched case-insensitively, because people type them as they read them", () => {
  assert.equal(resolveAddress("@Slide_Maker go", ALL).status, "addressed");
});

// A collision is rare enough that stopping everybody to disambiguate costs more than occasionally
// picking the wrong one — and the pick is stated before the message is sent.
test("a collision resolves to the agent, and offers the alternative", () => {
  const shadowed = [...ALL, { id: "agent-9", displayName: "open5", kind: "agent", source: "agent" }];
  const r = resolveAddress("@open5 do it", shadowed);
  assert.equal(r.status, "addressed");
  assert.equal(r.target.kind, "agent", "the name somebody chose deliberately wins");
  assert.equal(r.body, "do it");
  assert.deepEqual(r.alsoNamed.map((o) => o.source), ["remote"]);
});

test("a prefix reaches past the default without any ceremony", () => {
  const shadowed = [...ALL, { id: "agent-9", displayName: "open5", kind: "agent", source: "agent" }];
  assert.equal(resolveAddress("@api:open5 do it", shadowed).target.source, "remote");
  assert.equal(resolveAddress("@agent:open5 do it", shadowed).target.kind, "agent");
  assert.equal(resolveAddress("@local:base3.6:27b do it", ALL).target.source, "local");
});

test("a prefix that matches nothing is unknown rather than falling back", () => {
  // Falling back would make @local: silently reach a billed model, which is the one mistake the
  // prefix exists to prevent.
  const r = resolveAddress("@local:open5 do it", ALL);
  assert.equal(r.status, "unknown");
  assert.match(r.name, /local:open5/);
});

test("local is preferred over remote when only models collide", () => {
  const both = [
    { id: "m-local", displayName: "shared", kind: "model", source: "local" },
    { id: "m-remote", displayName: "shared", kind: "model", source: "remote" },
  ];
  assert.equal(resolveAddress("@shared go", both).target.source, "local", "the free one is the safer default");
});

// The author meant something by it, and deleting a word changes what they said.
test("an unknown name stays in the message", () => {
  const r = resolveAddress("@nobody do it", ALL);
  assert.equal(r.status, "unknown");
  assert.equal(r.body, "@nobody do it");
});

test("naming someone and saying nothing else is not a request", () => {
  assert.equal(resolveAddress("@slide_maker", ALL).status, "unknown");
  assert.equal(resolveAddress("@slide_maker   ", ALL).status, "unknown");
});

test("a message with no address is left whole", () => {
  const r = resolveAddress("just do the thing", ALL);
  assert.equal(r.status, "unaddressed");
  assert.equal(r.body, "just do the thing");
});

test("an address must lead; a mid-sentence mention does not route", () => {
  assert.equal(resolveAddress("ask @auditor about it", ALL).status, "unaddressed");
});

// Somebody about to send work to a bare model should be told that is what they are doing.
test("the hint distinguishes a model from an agent with skills and history", () => {
  const agent = addressHint(resolveAddress("@slide_maker go", ALL), null);
  assert.match(agent, /with its skills and history/);
  const model = addressHint(resolveAddress("@open5 go", ALL), null);
  assert.match(model, /no agent skills or memory/);
});

test("the hint says which was chosen and how to reach the other", () => {
  const shadowed = [...ALL, { id: "agent-9", displayName: "open5", kind: "agent", source: "agent" }];
  const hint = addressHint(resolveAddress("@open5 go", shadowed), null);
  assert.match(hint, /with its skills and history/);
  assert.match(hint, /Also named: @api:open5/);
});

test("a remote model's address hint identifies location without assuming a charge", () => {
  const hint = addressHint(resolveAddress("@open5 go", ALL), null);
  assert.match(hint, /on another server/);
  assert.doesNotMatch(hint, /billed|free|costs nothing/);
  assert.match(addressHint(resolveAddress("@base3.6:27b go", ALL), null), /running here/);
});

// --------------------------------------------------------------------------------------- naming

// Blocking this was friction charged to everyone to prevent something almost nobody does.
test("an agent may take a model's name, and is told what that means", () => {
  const verdict = nameAvailable("open5", ALL);
  assert.equal(verdict.ok, true);
  assert.match(verdict.note, /@open5 will reach your agent/);
  assert.match(verdict.note, /@api:open5 reaches the model/);
});

test("a name that would collide with a prefix is refused", () => {
  for (const bad of ["local", "api", "agent"]) {
    assert.equal(nameAvailable(bad, ALL).ok, false, bad);
  }
});

test("an agent may not take another agent's name either", () => {
  assert.equal(nameAvailable("auditor", ALL).ok, false);
  assert.equal(nameAvailable("AUDITOR", ALL).ok, false, "case does not make it a different name");
});

test("a name @ cannot delimit is refused", () => {
  for (const bad of ["slide maker", "has/slash", "", "emoji🙂", "has:colon"]) {
    assert.equal(nameAvailable(bad, ALL).ok, false, bad);
  }
  assert.equal(nameAvailable("deck_builder", ALL).ok, true);
});

// ------------------------------------------------------------------------------------ mentions

// A conversation where only the first word can name somebody is not a conversation.
test("mentions anywhere in the body are found, for agents talking to each other", () => {
  const found = mentionsIn("@slide_maker please ask @auditor to check it", ALL);
  assert.deepEqual(found.map((f) => f.id).sort(), ["agent-1", "agent-2"]);
});

test("a mention is listed once however often it appears", () => {
  assert.equal(mentionsIn("@auditor and again @auditor", ALL).length, 1);
});

// Picking one would put a name in a transcript pointing at something the author may not have meant.
test("an ambiguous mention is linked to nothing", () => {
  const shadowed = [...ALL, { id: "agent-9", displayName: "open5", kind: "agent", source: "agent" }];
  assert.deepEqual(mentionsIn("ask @open5 about it", shadowed), []);
});

test("an unknown mention is not invented", () => {
  assert.deepEqual(mentionsIn("ask @nobody about it", ALL), []);
});

// Described as a local model it read "running here — no agent, no skills", which is a claim about a
// model that does not exist and says nothing about the choice being made.
test("@cheap is described as a choice, not as a destination", () => {
  const withCheap = [...ALL, { id: "cheap", displayName: "cheap", kind: "model", source: "local" }];
  const hint = addressHint(resolveAddress("@cheap do it", withCheap), null);
  assert.match(hint, /pick the cheapest model/);
  assert.match(hint, /say which it chose/);
  assert.doesNotMatch(hint, /no agent, no skills/);
});

/*
 * The composer said two different things about where one message was going.
 *
 * Found on a first run: after picking base3.8:27b-mlx from the routing line, the box read "Sending to
 * the default model. Use @ to pick a specific one." directly above "Will run on base3.8:27b-mlx." The
 * submitted form carried the picked model, so the hint was the only one of the three that was wrong —
 * and it advised using `@` to do what the person had just done by clicking.
 */
test("a model picked from the line below is not contradicted by the hint above it", () => {
  const unaddressed = resolveAddress("what can you help me with here?", []);
  const withPick = addressHint(unaddressed, null, "base3.8:27b-mlx");
  assert.doesNotMatch(withPick, /default model/, "the pick is not the default");
  assert.doesNotMatch(withPick, /Use @/, "clicking a model is picking one");
  // The name belongs to the line below. Repeating it here would be two places to keep in step.
  assert.doesNotMatch(withPick, /base3\.8/);
  assert.match(withPick, /line below/);
});

test("with no pick made, the hint is unchanged", () => {
  const unaddressed = resolveAddress("what can you help me with here?", []);
  assert.match(addressHint(unaddressed, null, null), /Sending to the default model/);
  assert.match(addressHint(unaddressed, null), /Sending to the default model/);
  assert.match(addressHint(unaddressed, "base3.6:27b", null), /which matches this best/);
});

test("an address written into the message still beats a pick", () => {
  // Same precedence the routing line uses: the more specific and more recent statement of intent.
  const addressed = resolveAddress("@cheap summarise this", [
    { id: "cheap", displayName: "cheap", kind: "model", source: "local" },
  ]);
  assert.match(addressHint(addressed, null, "base3.8:27b-mlx"), /cheapest model/);
});

/*
 * The menu lists one model per configured provider, so the other models a key reaches had no address.
 * With the provider itself addressable, `@pool:chat-k3` names the pair; an unknown prefix stays unknown.
 */
test("a provider followed by a colon and a model addresses that model on that provider", () => {
  const withProvider = [...AGENTS, ...MODELS, { id: "pool", displayName: "pool", kind: "model", source: "remote", provider: "pool" }];
  const resolved = resolveAddress("@pool:chat-k3 say ready", withProvider);
  assert.equal(resolved.status, "addressed");
  assert.deepEqual(resolved.target, { kind: "model", id: "pool:chat-k3", displayName: "pool:chat-k3", source: "remote" });
  assert.equal(resolved.body, "say ready");
  assert.equal(resolveAddress("@nowhere:chat-k3 say ready", withProvider).status, "unknown");
  assert.equal(resolveAddress("@pool:chat-k3", withProvider).status, "unknown", "an address with nothing to say is still not a message");
  // A local model's own colon is not a provider: "base3.6:27b" resolves as the model it is.
  assert.equal(resolveAddress("@base3.6:27b say ready", withProvider).target.id, "base3.6:27b");
});
