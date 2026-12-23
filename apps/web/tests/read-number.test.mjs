import assert from "node:assert/strict";
import test from "node:test";
import { numberOrNull, numbersIn, pairsIn, settingsIn } from "../dist/src/read-number.js";

/*
 * The module had no tests, and it regressed three times in a row.
 *
 * Each fix repaired the case it was reported from and broke or missed a sibling: a rule that refused
 * every comma became one that refused only thousands groups, which let a fractional tail through;
 * `settingsIn` kept being fixed separately from `numbersIn` and disagreeing with it about the same
 * text. The invariants below are the ones that were violated, written as the thing that must hold
 * rather than as the example that failed.
 */

/*
 * Finiteness, asserted directly.
 *
 * A reviewer changed `Number.isFinite(value)` to `!Number.isNaN(value)` in the module and all six
 * tests still passed, while `numberOrNull("1e999")` returned Infinity and every caller shipped it —
 * `panel-inversion`'s `sigma <= 0` guard lets it through, `panel-coupled` sends it as a cell size,
 * `panel-spatial` as a coordinate. A test suite that survives its module's contract being broken is
 * not testing the contract.
 */
test("an infinity is not a number this module will return", () => {
  for (const text of ["Infinity", "-Infinity", "1e999", "-1e999"]) {
    assert.equal(numberOrNull(text), null, `numberOrNull returned ${numberOrNull(text)} for ${text}`);
    assert.deepEqual(numbersIn(text).values, [], `numbersIn accepted ${text}`);
    assert.deepEqual(numbersIn(text).rejected, [text], `${text} was dropped without being named`);
    assert.deepEqual(Object.entries(settingsIn(`cut=${text}`).values), [], `settingsIn accepted ${text}`);
    assert.deepEqual(pairsIn(`${text} 2`).points, [], `pairsIn accepted ${text}`);
  }
});

/*
 * Every non-empty token is accounted for, in exactly one of the two lists.
 *
 * Without this a future change can drop a token from both and satisfy every other assertion here —
 * which is the silent-discard the module exists to prevent, and is how a colon-typed parameter once
 * became "no parameters at all".
 */
test("every token lands in exactly one of values and rejected", () => {
  for (const text of ["1 2 abc 3", "1,000 2 x", "  ", "1, 1", "1.5,2.5 9"]) {
    const { values, rejected } = numbersIn(text);
    const tokens = text.split(/\s+/).filter((s) => s !== "").flatMap((group) =>
      /\d,\d/.test(group) ? [group] : group.split(",").map((s) => s.trim()).filter((s) => s !== ""));
    assert.equal(values.length + rejected.length, tokens.length,
      `${JSON.stringify(text)}: ${values.length} + ${rejected.length} ≠ ${tokens.length} tokens`);
  }
});

/** The one promise the module makes. Nothing here may turn absent or unreadable text into a value. */
test("nothing is ever substituted for text that cannot be read", () => {
  for (const blank of ["", " ", "\t", "\n  "]) {
    assert.equal(numberOrNull(blank), null, `${JSON.stringify(blank)} is not zero`);
    assert.deepEqual(numbersIn(blank), { values: [], rejected: [] });
  }
  for (const junk of ["abc", "--1", "1.2.3", "NaN"]) {
    assert.equal(numberOrNull(junk), null);
    assert.deepEqual(numbersIn(junk).values, [], `${junk} yielded a number`);
    assert.deepEqual(numbersIn(junk).rejected, [junk], `${junk} was dropped without being named`);
  }
});

/*
 * A comma between two digits has three live readings — a thousands mark, a decimal comma, and a
 * separator — and no rule distinguishes them. Every one of these produced a phantom value at some
 * point in this module's history.
 */
test("a comma between digits is refused whatever shape it takes", () => {
  for (const text of [
    "1,000",          // thousands
    "1,5",            // decimal comma
    "0,0",            // read as a pair by one pass and as a decimal by another
    "100,100",
    "3,263,027",      // this panel's own printed output
    "3,263,027.5",    // …with the fractional tail that slipped past the narrow rule
    "+1,000",         // the narrow rule allowed only a leading minus
    "-1,000",
    "1,00",           // two-digit group
    "1,0000",         // four-digit group
    "1,2,3",
  ]) {
    const read = numbersIn(text);
    assert.deepEqual(read.values, [], `${text} produced ${JSON.stringify(read.values)}`);
    assert.deepEqual(read.rejected, [text], `${text} was not named in rejected`);
  }
});

test("the forms people actually type still parse", () => {
  assert.deepEqual(numbersIn("1, 1").values, [1, 1]);
  assert.deepEqual(numbersIn("1.5 2.5").values, [1.5, 2.5]);
  assert.deepEqual(numbersIn("-121.48 0").values, [-121.48, 0]);
  assert.deepEqual(numbersIn("0, 3262000  4000, 3264000").values, [0, 3262000, 4000, 3264000]);
  assert.deepEqual(numbersIn("1e3 -0 .5 5.").values, [1000, -0, 0.5, 5]);
  // Separators repeated or dangling are noise, not an extra number: this is where the zeros came from.
  assert.deepEqual(numbersIn("1,,2").values, [1, 2]);
  assert.deepEqual(numbersIn(",5").values, [5]);
  assert.deepEqual(numbersIn("5,").values, [5]);
});

/*
 * The three readers kept disagreeing about identical text, which is how "cut=1,000" recorded a value
 * a thousand times too small while `numbersIn` refused the very same string.
 */
test("the readers never disagree about the same text", () => {
  for (const text of ["1,000", "1,5", "3,263,027.5", "100,100"]) {
    assert.equal(numberOrNull(text), null, `numberOrNull accepted ${text}`);
    assert.deepEqual(numbersIn(text).values, [], `numbersIn accepted ${text}`);
    const settings = settingsIn(`cut=${text}`);
    // `values` is `Object.create(null)`, which is not deepEqual to a literal `{}` — compare entries.
    assert.deepEqual(Object.entries(settings.values), [], `settingsIn accepted ${text}`);
    /*
     * The reader's own token, not fragments of it.
     *
     * `settingsIn` reported `["cut=0", "08"]` for `cut=0,08` — three falsehoods at once: "cut=0" is
     * written name=value, the text actually typed never appears, and a valid parameter beside it was
     * named as unreadable. Asserting only that *something* was rejected let that through.
     */
    assert.ok(settings.rejected.some((r) => r.includes(text)),
      `settingsIn rejected ${JSON.stringify(settings.rejected)} rather than naming "cut=${text}"`);
  }
});

/*
 * Three mutants that survived the whole suite, each changing what the module returns.
 *
 * The seventh review mutated the module and ran these tests: `rejected.length > 0` weakened to `> 1`
 * still passed, and `pairsIn("0 10 abc 20 30")` then returned two clean points with `problem: null` —
 * a boundary silently one vertex short of what was typed, which is the exact repair `pairsIn` exists
 * to refuse. `settingsIn`'s `numberOrNull` swapped for `Number` plus a finite check also passed, and
 * `settingsIn("cut=")` then returned `{cut: 0}` — blank read as zero, in the module whose first
 * sentence is that it never does that. And splitting on `/ +/` instead of `/\s+/` passed, because
 * nothing here had ever passed a tab or a newline.
 *
 * Each was green because no case exercised it: one bad token among an even number of good ones, an
 * empty setting value, and whitespace that is not a space.
 */
test("one unreadable token among good ones still refuses the whole list", () => {
  const read = pairsIn("0 10 abc 20 30");
  assert.deepEqual(read.points, [], `repaired to ${JSON.stringify(read.points)}`);
  assert.match(read.problem, /abc/, "refused without naming what could not be read");
  /*
   * The reason has to match the token. Asserting only that "abc" is named let a fourth mutant live:
   * `ambiguous.length > 0` weakened to `>= 0` kept the whole suite green while every refusal — for
   * text with no comma anywhere in it — came back advising the reader to remove thousands
   * separators. That is the same defect `panel-spatial` was fixed for, one layer down in the reader
   * they all share, and advice that does not apply to what you typed reads as never having looked.
   */
  assert.doesNotMatch(read.problem, /thousands mark/,
    "offered separator advice for text with no separator in it");
  assert.match(pairsIn("1,000 2,000").problem, /thousands mark/,
    "withheld separator advice from text that is nothing but separators");
});

test("a setting with an empty value is refused, not read as zero", () => {
  for (const text of ["cut=", "cut= ", "cut=, keep=2"]) {
    const read = settingsIn(text);
    assert.equal(Object.prototype.hasOwnProperty.call(read.values, "cut"), false,
      `${text} produced cut=${read.values["cut"]}`);
    assert.ok(read.rejected.some((r) => r.startsWith("cut=")), `${text} dropped cut= silently`);
  }
  // The valid setting beside it still lands: a blank neighbour must not take it down.
  assert.deepEqual(Object.entries(settingsIn("cut=, keep=2").values), [["keep", 2]]);
});

test("tabs and newlines separate numbers, the way pasted columns arrive", () => {
  // A two-column list pasted into a textarea is tab- and newline-separated, and nothing here had
  // ever passed anything but a space.
  assert.deepEqual(numbersIn("0\t10\n20\t30").values, [0, 10, 20, 30]);
  assert.deepEqual(pairsIn("0\t10\n20\t30").points, [{ x: 0, y: 10 }, { x: 20, y: 30 }]);
  assert.equal(pairsIn("0\t10\n20\t30").problem, null);
});

/*
 * Three more mutants that lived, each changing a name or a count the callers then act on.
 *
 * A name is what a parameter is matched by: `settingsIn` trims it, and without the trim
 * "cut =0.08" records a parameter called "cut " that never matches "cut" again — so the comparability
 * panel sees two parameter sets that differ and cannot say how. `indexOf` rather than `lastIndexOf`
 * is what makes "a=b=1" unreadable instead of a parameter named "a=b". And the separator set is
 * commas alone: a semicolon is not a separator here, so "1;2" is one token nobody can read rather
 * than two numbers nobody typed.
 */
test("a name is what it was typed as, trimmed, and a second = makes it unreadable", () => {
  assert.deepEqual(Object.entries(settingsIn("cut =0.08").values), [["cut", 0.08]]);
  assert.deepEqual(Object.entries(settingsIn(" cut = 0.08 ").values), [["cut", 0.08]]);
  // Two equals signs: the value is "b=1", which is not a number, so the whole setting is refused.
  assert.deepEqual(Object.entries(settingsIn("a=b=1").values), []);
  assert.deepEqual(settingsIn("a=b=1").rejected, ["a=b=1"]);
});

test("a semicolon is not a separator, so it makes one unreadable token", () => {
  const read = numbersIn("1;2");
  assert.deepEqual(read.values, [], `"1;2" produced ${JSON.stringify(read.values)}`);
  assert.deepEqual(read.rejected, ["1;2"]);
});

test("a pair list refuses rather than repairing", () => {
  // An odd count is a typo; dropping the stray draws a shape one corner short of what was typed.
  assert.equal(pairsIn("1 2 3").points.length, 0);
  assert.match(pairsIn("1 2 3").problem, /odd count/);
  // A leading separator used to shift every pair by one place.
  assert.deepEqual(pairsIn(" 0, 10  20, 30").points, [{ x: 0, y: 10 }, { x: 20, y: 30 }]);
  assert.equal(pairsIn(" 0, 10  20, 30").problem, null);
  assert.match(pairsIn("1,000 2,000").problem, /thousands mark, a decimal comma or a separator/);
});

test("a setting given twice is refused, and a name is never lost to the prototype", () => {
  // Keeping the last silently removed a value the reader typed, in the panel built to catch exactly
  // a difference between two parameters.
  const twice = settingsIn("cut=0.08, cut=0.10");
  assert.deepEqual(Object.entries(twice.values), [["cut", 0.08]]);
  assert.deepEqual(twice.rejected, ["cut=0.10"]);
  // On a plain object this key reaches Object.prototype's setter and never lands, and hasOwnProperty
  // then reports it absent — so the duplicate guard passed and the value vanished uncounted.
  // Written with `Object.entries` because a literal `{ __proto__: 1 }` sets the prototype rather
  // than a key — the same trap the implementation had to avoid.
  assert.deepEqual(Object.entries(settingsIn("__proto__=1").values), [["__proto__", 1]]);
  assert.deepEqual(Object.entries(settingsIn("a=1, b=2").values), [["a", 1], ["b", 2]]);
  assert.deepEqual(settingsIn("cut: 0.08").rejected, ["cut: 0.08"]);
});
