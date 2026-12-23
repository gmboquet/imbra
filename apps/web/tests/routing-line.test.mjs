import assert from "node:assert/strict";
import test from "node:test";

import { LOCAL_ONLY, asideFor, blocked, changeable, eligible, labelFor, readDefaultBinding, routeLine } from "../dist/src/routing-line.js";
import { ROUTING_MODES } from "../dist/src/app.js";

const model = (name, capabilities, where = "local", detail) => ({ name, capabilities, where, ...(detail ? { detail } : {}) });

test("only models that can actually serve the message are offered", () => {
  // A model without tool support refuses *after* the message is sent — which is how `@compact2:135m`
  // came to answer "does not support tools" to a question somebody had already asked.
  const all = [
    model("base3.6:27b", ["completion", "vision", "tools"]),
    model("compact2:135m", ["completion"]),
    model("local-embed-text", ["embedding"]),
    model("external", [], "remote", "billed"),
  ];
  assert.deepEqual(eligible(all).map((m) => m.name), ["base3.6:27b", "external"]);
});

test("an address written in the message wins over a pick, and says so", () => {
  assert.equal(
    routeLine({ addressed: "base3.6:27b", chosen: "external" }, "default-model"),
    "Will run on base3.6:27b, named in your message.",
  );
  // And the line cannot be changed by clicking while the message is dictating it, because it would
  // then quietly disagree with the words above it.
  assert.equal(changeable({ addressed: "base3.6:27b" }), false);
  assert.equal(changeable({ chosen: "external" }), true);
});

test("the line always says what pressing Send now would do", () => {
  assert.equal(routeLine({ chosen: "external" }, "fallback"), "Will run on external.");
  assert.equal(routeLine({ chosen: "cheap" }, "fallback"), "Will run on the cheapest model that can do it.");
  assert.equal(routeLine({}, "fallback"), "Will run on fallback.");
  // Nothing configured is stated as the uncertainty it is, rather than as a name that does not exist.
  assert.equal(routeLine({}, null), "Will run on whichever model the runtime picks.");
});

test("a choice is offered with what it costs", () => {
  assert.equal(asideFor(model("base3.6:27b", ["tools", "vision"])), "on this machine, free, can see");
  assert.equal(asideFor(model("compact2:latest", ["tools"])), "on this machine, free");
  assert.equal(asideFor(model("external", [], "remote", "billed")), "billed, leaves this machine");
  // A routing mode with no name of its own still gets the generic line; `cheap` and `fast` have their
  // own, asserted below, because two modes that describe themselves alike cannot be chosen between.
  assert.equal(asideFor(model("balanced", [], "chosen-for-you")), "the runtime picks, by what the work needs");
});

test("attaching a picture does not narrow the choice", () => {
  // Pictures are read by a vision model when they are added and reach the conversation as text, so the
  // model answering does not need to see. Offering only vision models here would describe a pipeline
  // this runtime does not have.
  const all = [model("base2.5-coder:1.5b", ["completion", "tools"]), model("base3.6:27b", ["tools", "vision"])];
  assert.deepEqual(eligible(all).map((m) => m.name), ["base2.5-coder:1.5b", "base3.6:27b"]);
});

test("keeping work on this machine is stated as a promise about where it goes", () => {
  // Somebody choosing this is asking about the bytes, not about which model wins. Naming a model here
  // would be the wrong reassurance.
  const line = routeLine({ chosen: LOCAL_ONLY }, "some-remote-model");
  assert.match(line, /this machine only/);
  assert.match(line, /Nothing leaves it/);
});

test("a model named in the message still beats the locality choice", () => {
  // The address is the more specific and more recent statement of intent, and the line must not
  // quietly disagree with the message above it.
  assert.match(routeLine({ addressed: "base3.6:27b", chosen: LOCAL_ONLY }, null), /named in your message/);
});

test("the local-only option explains that the runtime still chooses", () => {
  assert.match(
    asideFor({ name: LOCAL_ONLY, capabilities: [], where: "chosen-for-you" }),
    /from what runs here/,
  );
});

test("the choices that are not models are given words", () => {
  // `local-only` rendered as its own slug in the picker, which reads as a bug rather than as an
  // option. Model names stay verbatim, because somebody picking base3.6:27b wants to see exactly that.
  assert.equal(labelFor(LOCAL_ONLY), "This machine only");
  assert.equal(labelFor("cheap"), "Auto · lowest cost", "the list names a mode as the button above it does");
  assert.equal(labelFor("base3.6:27b"), "base3.6:27b");
});

/*
 * The two routing modes have to be tellable apart.
 *
 * "Routing that optimises for cost or efficiency" is a choice between two things, and in the picker
 * both read "the runtime picks, by what the work needs" — the same sentence under two names, so there
 * was no way to make the choice. `fast` also fell through the line builder and rendered
 * "Will run on fast.", which reads as a model with that name rather than as an instruction.
 */
test("cheap and fast say which one they optimise, rather than sharing a sentence", () => {
  const cheap = { name: "cheap", capabilities: [], where: "chosen-for-you" };
  const fast = { name: "fast", capabilities: [], where: "chosen-for-you" };

  assert.notEqual(asideFor(cheap), asideFor(fast), "two different modes must not describe themselves alike");
  assert.match(asideFor(cheap), /cheapest/);
  assert.match(asideFor(fast), /quickest/);
  // Speed is measured on this machine rather than claimed from a spec sheet, and says so.
  assert.match(asideFor(fast), /timed here/);
});

/*
 * The list offered "@cheap" under a button reading "Auto · lowest cost", so the choice already made
 * could not be found among the choices. Both modes are named in the list as the button names them;
 * `@cheap` and `@fast` stay what somebody types, and the @ menu offers them by those names.
 */
test("both routing modes are named in the list as the button names them", () => {
  assert.equal(labelFor("cheap"), "Auto · lowest cost");
  assert.equal(labelFor("fast"), "Auto · fastest");
  assert.equal(labelFor(LOCAL_ONLY), "This machine only");
  assert.equal(labelFor("base3.6:27b"), "base3.6:27b");
});

test("a model's readiness sentence ends before the line carries on", () => {
  const remote = model("chat-k2.6", [], "remote", "Configured provider. Not verified by this directory.");
  assert.equal(asideFor(remote), "Configured provider. Not verified by this directory, leaves this machine");
  assert.doesNotMatch(asideFor(remote), /\.,/);
});

test("choosing a routing mode says what will happen, not the name of the mode", () => {
  assert.equal(
    routeLine({ addressed: null, chosen: "cheap" }, "gen-x"),
    "Will run on the cheapest model that can do it.",
  );
  assert.equal(
    routeLine({ addressed: null, chosen: "fast" }, "gen-x"),
    "Will run on the quickest model that can do it, measured here.",
  );
  // A real model name still reads as one.
  assert.equal(routeLine({ addressed: null, chosen: "base3.6:27b" }, null), "Will run on base3.6:27b.");
});

/*
 * The line promises what pressing Send does, and it was promising the wrong thing.
 *
 * The client derived it from the local model list — the only list it had — so on a machine whose
 * configured default is a remote provider it named a local model while the run went elsewhere. Found
 * by using the app: the line read "Will run on base3.6:27b", Send produced `Provider "external" takes
 * its API key from EXTERNAL_API_KEY, which is unset or empty`, and the run failed.
 */
test("the line names what the daemon says it would use, not what the client can guess", () => {
  const standard = { provider: "external", model: "standard-chat", usable: true, because: null };
  assert.equal(
    routeLine({ addressed: null, chosen: null }, "base3.6:27b", standard),
    "Will run on standard-chat.",
    "the daemon's answer wins over a fallback derived from local models",
  );
  // With nothing published, the old behaviour stands rather than the line going blank.
  assert.equal(routeLine({ addressed: null, chosen: null }, "base3.6:27b", null), "Will run on base3.6:27b.");
});

/*
 * The most useful thing this line can ever say. A default whose key is missing is a run that will
 * fail, and saying so before Send is the difference between a choice and a surprise.
 */
test("a default that cannot run says so instead of naming a model", () => {
  const line = routeLine({ addressed: null, chosen: null }, "base3.6:27b", {
    provider: "external",
    model: "standard-chat",
    usable: false,
    because: "external takes its API key from EXTERNAL_API_KEY, which is unset or empty. Pick a local model, or export EXTERNAL_API_KEY.",
  });
  assert.match(line, /^Will not run:/);
  assert.match(line, /EXTERNAL_API_KEY/);
  assert.doesNotMatch(line, /Will run on/, "it must not promise a run that cannot happen");
});

test("an explicit choice still wins over the default, however the default is doing", () => {
  const broken = { provider: "external", model: "x", usable: false, because: "no key" };
  assert.equal(routeLine({ addressed: null, chosen: "base3.6:27b" }, null, broken), "Will run on base3.6:27b.");
  assert.equal(routeLine({ addressed: "compact2", chosen: null }, null, broken), "Will run on compact2, named in your message.");
  assert.match(routeLine({ addressed: null, chosen: "cheap" }, null, broken), /cheapest model/);
});

test("what the daemon publishes is read defensively", () => {
  assert.equal(readDefaultBinding(undefined), null);
  assert.equal(readDefaultBinding({ model: "x" }), null, "a binding with no provider names nothing");
  assert.deepEqual(readDefaultBinding({ provider: "p", model: "m", usable: true, because: "" }), {
    provider: "p", model: "m", usable: true, because: null,
  });
  // Only a real `true` counts as usable: an older daemon that says nothing must not be assumed to work.
  assert.equal(readDefaultBinding({ provider: "p" }).usable, false);
});

/*
 * What the runtime claims about a model, beside what a run here saw it do.
 *
 * Found on a first run: `base2.5-coder:1.5b` is offered because the local provider reports `tools`, and asking it
 * to ping something produced `{"name": "bash", "arguments": {…}}` in the chat window as prose. The
 * tool never ran, and nothing on screen said the model was the reason. There is a probe for exactly
 * this in the daemon that only a CLI command ever called.
 */
test("a model seen describing tool calls says so beside its name", () => {
  const aside = asideFor({ name: "base2.5-coder:1.5b", capabilities: ["tools"], where: "local", narratesCalls: true });
  assert.match(aside, /describes tool calls instead of making them/);
  // Still free and still local. The observation is added to what is known, not substituted for it.
  assert.match(aside, /on this machine, free/);
});

test("saying it is not the same as withholding the model", () => {
  // A model that narrates is still the right choice for a question that needs no tools, so the
  // person choosing is owed the fact rather than the decision.
  const all = [
    { name: "base2.5-coder:1.5b", capabilities: ["tools"], where: "local", narratesCalls: true },
    { name: "base3.8:27b-mlx", capabilities: ["tools", "vision"], where: "local" },
  ];
  assert.deepEqual(eligible(all).map((m) => m.name), ["base2.5-coder:1.5b", "base3.8:27b-mlx"]);
});

test("a model nothing has observed reads exactly as it did before", () => {
  assert.equal(
    asideFor({ name: "base3.8:27b-mlx", capabilities: ["tools", "vision"], where: "local" }),
    "on this machine, free, can see",
  );
});

/*
 * `@fast` had never once worked.
 *
 * `@cheap` was special-cased at the submit site as a routing instruction; `@fast`, added later, was
 * not -- so it fell through to the model branch, went out as `model=fast`, and the daemon answered
 * "404 model 'fast' not found". The daemon has always accepted `route: "fast"`, validated it, and
 * dispatched on it. One of the two routing modes this app offers was dead on the client side alone.
 *
 * It stayed invisible because the failure looked like a model error, and surfaced the moment the
 * routing decision became visible in the transcript: "Answered by fast -- you asked for it by name"
 * is the app saying it thought `fast` was somebody's model.
 */
test("both routing modes are instructions, not models to look up", () => {
  assert.equal(ROUTING_MODES.has("cheap"), true);
  assert.equal(ROUTING_MODES.has("fast"), true);
  // Locality is a constraint the runtime chooses within, and travels as its own flag rather than here.
  assert.equal(ROUTING_MODES.has(LOCAL_ONLY), false);
  // And a real model name must never be mistaken for an instruction.
  assert.equal(ROUTING_MODES.has("base3.8:27b-mlx"), false);
});

test("every pick the line describes as a mode is one the submit path treats as a mode", () => {
  // The two lists drifting apart is the bug itself. `routeLine` says what each pick means; anything it
  // describes as the runtime choosing must travel as a route.
  for (const mode of ["cheap", "fast"]) {
    const said = routeLine({ chosen: mode }, null);
    assert.match(said, /Will run on the (cheapest|quickest) model that can do it/, `${mode} promises a choice`);
    assert.equal(ROUTING_MODES.has(mode), true, `${mode} must be sent as a route`);
  }
});

/*
 * A role and a model are different answers to "what happens when I press Send".
 *
 * Addressing `@modeling` says who does the work, not which model does it: the role narrows the tools
 * and the prompt, and the model is still whatever the runtime would otherwise have used. The line said
 * "Will run on modeling, named in your message" and then the run failed on a provider with no key --
 * naming a role as though it were the thing that would run, and promising a run that could not happen.
 */
const usable = { provider: "onsite", model: "base3.6:27b", usable: true, because: null };
const broken = { provider: "external", model: "standard-chat", usable: false, because: "EXTERNAL_API_KEY is unset." };

test("addressing a role says the role and the model it will run on", () => {
  const said = routeLine({ addressed: "modeling", addressedKind: "agent" }, null, usable);
  assert.equal(said, "Will run as modeling, on base3.6:27b.");
});

test("addressing a role does not promise a run the default cannot make", () => {
  const said = routeLine({ addressed: "modeling", addressedKind: "agent" }, null, broken);
  assert.match(said, /^Will not run: as modeling, but EXTERNAL_API_KEY is unset\./);
});

test("addressing a model still settles it outright", () => {
  // Naming a model answers the whole question; naming a role answers half of it.
  assert.equal(
    routeLine({ addressed: "base3.8:27b-mlx", addressedKind: "model" }, null, broken),
    "Will run on base3.8:27b-mlx, named in your message.",
  );
});

test("a role with nothing known about the default says so rather than naming one", () => {
  assert.match(routeLine({ addressed: "runner", addressedKind: "agent" }, null), /on whichever model the runtime picks/);
  assert.match(routeLine({ addressed: "runner", addressedKind: "agent" }, "base3.6:27b"), /as runner, on base3\.6:27b/);
});

/*
 * The state where the line stops being a report and becomes the remedy.
 *
 * A fresh install whose configured provider has no key opens on "Will not run: external takes its API
 * key from EXTERNAL_API_KEY, which is unset or empty. Pick a local model" -- and the picker holding
 * five working local models is that very sentence, styled as quiet muted text because it is right for
 * a line that merely reports which model answered.
 *
 * Checked against the branches rather than the wording: matching the rendered sentence would go
 * quietly false the first time one is reworded, which is the failure this whole file keeps finding.
 */
const noKey = { provider: "external", model: "standard-chat", usable: false, because: "no key" };
const working = { provider: "onsite", model: "base3.6:27b", usable: true, because: null };

test("a line that says the run will fail is marked as the control it is", () => {
  const plain = { addressed: null, addressedKind: null, chosen: null };
  assert.match(routeLine(plain, null, noKey), /^Will not run:/);
  assert.equal(blocked(plain, noKey), true);

  // Addressing a role leaves the model to the default, so the default's refusal still decides.
  const role = { addressed: "modeling", addressedKind: "agent", chosen: null };
  assert.match(routeLine(role, null, noKey), /^Will not run:/);
  assert.equal(blocked(role, noKey), true);
});

test("nothing else is marked, including a named model that overrides the refusal", () => {
  // Naming a model settles it outright, so an unusable default is not what will run.
  const named = { addressed: "base3.6:27b", addressedKind: "model", chosen: null };
  assert.doesNotMatch(routeLine(named, null, noKey), /Will not run/);
  assert.equal(blocked(named, noKey), false);

  assert.equal(blocked({ addressed: null, addressedKind: null, chosen: null }, working), false);
  assert.equal(blocked({ addressed: null, addressedKind: null, chosen: null }, null), false);
  assert.equal(blocked({ addressed: null, addressedKind: null, chosen: "cheap" }, undefined), false);
});

test("every line that reads as a refusal is marked, and no line that does not", () => {
  // The pairing itself, so the two cannot drift apart silently.
  for (const situation of [
    { addressed: null, addressedKind: null, chosen: null },
    { addressed: null, addressedKind: null, chosen: "cheap" },
    { addressed: null, addressedKind: null, chosen: "fast" },
    { addressed: null, addressedKind: null, chosen: LOCAL_ONLY },
    { addressed: "modeling", addressedKind: "agent", chosen: null },
    { addressed: "base3.6:27b", addressedKind: "model", chosen: null },
  ]) {
    for (const standard of [noKey, working, null]) {
      const says = routeLine(situation, "fallback-model", standard).startsWith("Will not run");
      assert.equal(blocked(situation, standard), says, `${JSON.stringify(situation)} / ${standard?.provider}`);
    }
  }
});

/*
 * A routing mode named in the message is an instruction, not a destination.
 *
 * `@cheap` and `@fast` arrive as addressed targets, and `kind` has only "agent" and "model" to put
 * them in -- so they took the model branch and rendered "Will run on cheap, named in your message",
 * which reads as a model called cheap.
 *
 * This file already records fixing exactly that for the picker: "`fast` fell through to the line
 * below and rendered 'Will run on fast.' — which reads as a model called 'fast' rather than as an
 * instruction". Fixed there and still live on the path where somebody types it -- which is the way
 * the composer's own placeholder tells them to.
 */
test("a routing mode reads the same whether it is typed or picked", () => {
  for (const mode of ["cheap", "fast"]) {
    const typed = routeLine({ addressed: mode, addressedKind: "model", chosen: null }, "fallback", null);
    const picked = routeLine({ addressed: null, addressedKind: null, chosen: mode }, "fallback", null);
    assert.equal(typed, picked, `@${mode} typed must say what ${mode} picked says`);
    assert.doesNotMatch(typed, /named in your message/, "a mode is not a destination that was named");
  }
  assert.match(routeLine({ addressed: "cheap", addressedKind: "model", chosen: null }, null, null), /cheapest model/);
  assert.match(routeLine({ addressed: "fast", addressedKind: "model", chosen: null }, null, null), /quickest model/);
});

test("choosing a mode overrides an unusable default, typed or picked", () => {
  // Choosing a mode is what overrides the default, so its refusal must not decide the line.
  const dead = { provider: "external", model: "standard-chat", usable: false, because: "no key" };
  for (const situation of [
    { addressed: "cheap", addressedKind: "model", chosen: null },
    { addressed: null, addressedKind: null, chosen: "cheap" },
  ]) {
    assert.doesNotMatch(routeLine(situation, null, dead), /Will not run/);
    assert.equal(blocked(situation, dead), false);
  }
});

test("a real model named by name still says it was named", () => {
  const line = routeLine({ addressed: "base3.6:27b", addressedKind: "model", chosen: null }, null, null);
  assert.match(line, /Will run on base3\.6:27b, named in your message/);
});
