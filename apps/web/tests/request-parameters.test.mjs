import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_PARAMETERS,
  MAX_WALL_SECONDS,
  PARAMETERS_KEY,
  PARAMETERS_VERSION,
  describeDuration,
  parseRequest,
  readParameters,
  validateParameters,
  writeParameters,
} from "../dist/src/request-parameters.js";

// ------------------------------------------------------------------------------- from the sentence

test("a plain request runs on the configured defaults and says nothing was read", () => {
  const parsed = parseRequest("check whether the build passes");
  assert.deepEqual(parsed.parameters, DEFAULT_PARAMETERS);
  assert.deepEqual(parsed.understood, []);
});

test("a time limit written the way people write it is picked up", () => {
  for (const [text, seconds] of [
    ["check the build within 5 minutes", 300],
    ["check the build, at most 2 hours", 7200],
    ["spend 10 min on this", 600],
    ["no more than 45s please", 45],
    ["max 1 hour", 3600],
    ["with a time limit of 10 minutes", 600],
    ["timeout: 90 seconds", 90],
    ["stop after 20 minutes", 1200],
    ["answer in 2 minutes.", 120],
    ["take at most 10 minutes, then summarise", 600],
    ["run for at most 10 minutes", 600],
    // "total" closes a clause the same way "tops" already did — found live: "within 20 minutes total
    // this time: (1) ..." silently kept the 5-minute default because nothing closed the clause before
    // "this".
    ["retry, within 20 minutes total this time: do the thing", 1200],
  ]) {
    assert.equal(parseRequest(text).parameters.wallSeconds, seconds, text);
  }
});

/*
 * The question's own durations and distances are the question's.
 *
 * Every "within N unit" was read as a budget, and `m` as minutes: with 300 s configured, "pick the S
 * arrivals within 30 s of each P arrival" went out with a 30-second wall clock, "resample the gamma-ray
 * log in 0.5 m steps" with 30 seconds, and "list wells within 500 m of the reservoir top" with eight
 * hours — the only sign a line in the hint.
 */
test("a duration or distance that is part of a scientific question is not a time limit", () => {
  for (const text of [
    "Pick the S arrivals within 30 s of each P arrival at station S01",
    "Resample the gamma-ray log in 0.5 m steps",
    "List wells within 500 m of the reservoir top",
    "Where will the plume be in 30 minutes?",
    "check the build in 30 seconds",
    "count aftershocks within 2 hours of the mainshock",
    "flag events at most 5 minutes apart",
    "take 30 seconds of data from each station",
    "it will take 5 minutes to reach the town",
    "run for 30 minutes of simulated time",
    // A limiting word at the end of a clause, where only the unit says it is a distance.
    "map the landslides within 500 m.",
    "keep the picks within 30 s",
  ]) {
    const parsed = parseRequest(text);
    assert.equal(parsed.parameters.wallSeconds, DEFAULT_PARAMETERS.wallSeconds, text);
    assert.deepEqual(parsed.understood, [], `${text}: and it does not claim to have read one`);
  }
});

// A parser that acts silently is one nobody can correct.
test("what was read is reported in the reader's own words", () => {
  assert.deepEqual(parseRequest("do it within 5 minutes").understood, ["up to 5 minutes"]);
  assert.deepEqual(parseRequest("do it, with sources").understood, ["evidence required"]);
});

// "5 minutes ago" is not a budget, and neither is a bare number.
test("a duration only counts where a limit is actually being stated", () => {
  for (const text of ["it broke 5 minutes ago", "there are 30 seconds of audio", "5 minutes"]) {
    assert.equal(parseRequest(text).parameters.wallSeconds, DEFAULT_PARAMETERS.wallSeconds, text);
  }
});

test("asking for evidence, in any of the words people use for it", () => {
  for (const text of ["summarise it with evidence", "cite sources", "needs citations", "show me the receipts"]) {
    assert.equal(parseRequest(text).parameters.requiresEvidence, true, text);
  }
  assert.equal(parseRequest("what is the evidence policy").parameters.requiresEvidence, false, "a mention is not a request");
});

// A wrong budget is worse than none, because it looks deliberate.
test("an absurd or empty duration falls back rather than being applied", () => {
  assert.equal(parseRequest("within 0 minutes").parameters.wallSeconds, DEFAULT_PARAMETERS.wallSeconds);
  assert.equal(parseRequest("within 900 hours").parameters.wallSeconds, DEFAULT_PARAMETERS.wallSeconds);
  assert.deepEqual(parseRequest("within 900 hours").understood, [], "and it does not claim to have read one");
});

// The request record must match what was typed.
test("the message text is never rewritten by parsing it", () => {
  const text = "check the build within 5 minutes";
  parseRequest(text);
  assert.equal(text, "check the build within 5 minutes");
});

test("a sentence overrides configuration, and leaves the rest of it alone", () => {
  const configured = { wallSeconds: 60, confidenceTarget: 0.5, requiresEvidence: false };
  const parsed = parseRequest("do it within 2 hours", configured);
  assert.equal(parsed.parameters.wallSeconds, 7200);
  assert.equal(parsed.parameters.confidenceTarget, 0.5, "what the sentence did not mention is unchanged");
});

test("a duration reads back the way it was said", () => {
  assert.equal(describeDuration(300), "5 minutes");
  assert.equal(describeDuration(3600), "1 hour");
  assert.equal(describeDuration(45), "45 seconds");
  assert.equal(describeDuration(90), "90 seconds");
});

// ------------------------------------------------------------------------------ from configuration

// A bad value saved now would surface as a failed submission somewhere that looks unrelated.
test("configuration is validated where it is typed, not where it is used", () => {
  // Zero is no limit and valid; below it is not.
  assert.equal(validateParameters({ wallSeconds: 0 }).wallSeconds, 0);
  assert.throws(() => validateParameters({ wallSeconds: -1 }), /0 for no limit/);
  assert.throws(() => validateParameters({ wallSeconds: 1.5 }), /whole number/);
  assert.throws(() => validateParameters({ wallSeconds: MAX_WALL_SECONDS + 1 }), /between 1 and/);
  assert.throws(() => validateParameters({ confidenceTarget: 1.2 }), /between 0 and 1/);
  assert.deepEqual(validateParameters({}), DEFAULT_PARAMETERS);
});

// None of these should stop someone asking a question.
test("unreadable storage falls back to defaults rather than blocking the surface", () => {
  for (const raw of [null, "", "{not json", '{"wallSeconds":-4}']) {
    assert.deepEqual(readParameters({ getItem: () => raw }), DEFAULT_PARAMETERS, String(raw));
  }
});

test("what was stored is what comes back", () => {
  let held = null;
  const storage = { getItem: () => held, setItem: (_k, v) => { held = v; } };
  writeParameters(storage, { wallSeconds: 42, confidenceTarget: 0.5, requiresEvidence: true, costLimit: 5 });
  assert.deepEqual(readParameters(storage), {
    wallSeconds: 42, confidenceTarget: 0.5, requiresEvidence: true, costLimit: 5,
  });
});

/*
 * A spend cap, which the runtime could already honour and nothing could set: `Session` has stopped a
 * run on money since it was written and no caller ever set the budget. Zero rather than absent,
 * matching the time limit, so "unbounded" is a value the form can hold.
 */
test("a spend cap defaults to none and survives being stored", () => {
  let held = null;
  const storage = { getItem: () => held, setItem: (_k, v) => { held = v; } };
  assert.equal(readParameters(storage).costLimit, 0, "most work here runs on this machine and is free");
  writeParameters(storage, { wallSeconds: 300, confidenceTarget: 0.9, requiresEvidence: false, costLimit: 0.25 });
  assert.equal(readParameters(storage).costLimit, 0.25);
});

test("a spend cap that is not a number of dollars is refused at the point of saving", () => {
  const storage = { setItem: () => { throw new Error("must not be reached"); } };
  assert.throws(
    () => writeParameters(storage, { wallSeconds: 300, confidenceTarget: 0.9, costLimit: -1 }),
    /spend limit must be a number of dollars/,
  );
});

test("an invalid setting is refused at the point of saving", () => {
  const storage = { setItem: () => { throw new Error("must not be reached"); } };
  assert.throws(() => writeParameters(storage, { wallSeconds: -1 }), /between 1 and/);
});

/*
 * The five-minute default was one nobody had asked for, and the picker's "No limit" was dead: the
 * stored shape refused zero, so choosing it failed the save and the setting stayed at five minutes.
 * No limit is the default now, zero is a value the setting can hold, and a five minutes written by
 * the old shape — the default as often as a choice — is read as unset.
 */
test("no time limit is the default, zero can be stored, and the old default is read as unset", () => {
  assert.equal(DEFAULT_PARAMETERS.wallSeconds, 0);
  assert.equal(validateParameters({ wallSeconds: 0 }).wallSeconds, 0);
  for (const bad of [-1, 1.5, Number.NaN]) assert.throws(() => validateParameters({ wallSeconds: bad }), /0 for no limit/);
  const stored = new Map();
  const storage = { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => { stored.set(k, v); } };
  writeParameters(storage, { wallSeconds: 0, confidenceTarget: 0.9, requiresEvidence: false, costLimit: 0 });
  assert.equal(readParameters(storage).wallSeconds, 0, "no limit survives the round trip");
  assert.equal(JSON.parse(stored.get(PARAMETERS_KEY)).version, PARAMETERS_VERSION);
  storage.setItem(PARAMETERS_KEY, JSON.stringify({ wallSeconds: 300, confidenceTarget: 0.8, requiresEvidence: true, costLimit: 0 }));
  const migrated = readParameters(storage);
  assert.equal(migrated.wallSeconds, 0, "the old shape's five minutes is the old default, not a choice");
  assert.equal(migrated.confidenceTarget, 0.8, "the other settings are kept");
  assert.equal(migrated.requiresEvidence, true);
  storage.setItem(PARAMETERS_KEY, JSON.stringify({ wallSeconds: 900, confidenceTarget: 0.9, requiresEvidence: false, costLimit: 0 }));
  assert.equal(readParameters(storage).wallSeconds, 900, "any other old value was chosen and is kept");
  storage.setItem(PARAMETERS_KEY, JSON.stringify({ wallSeconds: 300, confidenceTarget: 0.9, requiresEvidence: false, costLimit: 0, version: PARAMETERS_VERSION }));
  assert.equal(readParameters(storage).wallSeconds, 300, "five minutes chosen under the new shape is kept");
  assert.equal(describeDuration(0), "no limit");
});

/*
 * Found on 2026-09-25: no time limit is the default since 23 September, and Settings' time-limit
 * picker had no option for it — it showed blank, and a person who chose five minutes could not choose
 * no limit again. The spend limit's picker had its "No limit" all along.
 */
test("the time-limit picker offers no limit, as its empty value, on every page that has it", async () => {
  const { readFile } = await import("node:fs/promises");
  for (const page of ["index.html", "local.html", "production.html"]) {
    const html = await readFile(new URL(`../${page}`, import.meta.url), "utf8");
    const picker = /<select id="param-wall-seconds"[^>]*>([\s\S]*?)<\/select>/.exec(html);
    assert.ok(picker, `${page} has the picker`);
    assert.match(picker[1], /^\s*<option value="" data-i18n="shell.noLimit">No limit<\/option>/, page);
  }
});
