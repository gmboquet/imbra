import assert from "node:assert/strict";
import test from "node:test";

import {
  formatBytes,
  formatCost,
  formatDuration,
  truncateMiddle,
} from "../dist/src/presentation.js";
import { claimStanding, dropPoint, within } from "../dist/src/app.js";

test("scientific presentation is deterministic and rejects invalid values", () => {
  assert.equal(formatBytes(1024), "1.0 KiB");
  assert.equal(formatDuration(90), "1m 30s");
  assert.match(formatCost(0.125), /0.125/);
  assert.equal(truncateMiddle("0123456789", 7), "012…789");
  assert.throws(() => formatDuration(Number.NaN), TypeError);
});


test("a claim's standing does not dress an ordinal rank as a measurement", () => {
  // Every one of 211 stored claims rendered "current · read from the file · 90% confidence". The number
  // is the basis read back out of a fixed table, so it said the same thing twice — and a reader who sees
  // a percentage on every row will reasonably believe somebody counted something.
  const decoded = claimStanding("asserted", 0.9, "decoded", null);
  assert.equal(decoded, "current · read from the file");

  // The modality comes from the claim, as it does at the call site: a picture here, and this test is
  // about the percentage rather than the noun.
  const described = claimStanding("asserted", 0.6, "described", "base2.5-vl-local", "image");
  assert.equal(described, "current · described by base2.5-vl-local");

  // With no basis to state, the number is the only thing there is, so it stays.
  assert.equal(claimStanding("asserted", 0.42, null, null), "current · 42% confidence");
  // Words read off a picture carry the engine's own figure and the recogniser's name; no second number.
  assert.equal(claimStanding("asserted", 0.57, "recognized", null, "image"), "current");
  assert.equal(claimStanding("revises", -1, null, null), "revises an earlier claim · confidence not measured");
});

// ------------------------------------------------------------------------------- dropping in

test("a shell drop is translated out of physical pixels before it is hit-tested", () => {
  // Tauri reports the pointer in physical device pixels. A retina Mac has two of those per CSS pixel,
  // so an untranslated point lands at double the intended coordinates — off the bottom-right of the
  // window — and every drop would be routed to the wrong surface without anything looking wrong.
  assert.deepEqual(dropPoint({ position: { x: 600, y: 400 } }, 2), { x: 300, y: 200 });
  assert.deepEqual(dropPoint({ position: { x: 600, y: 400 } }, 1), { x: 600, y: 400 });
  // A nonsense ratio must not divide the point into uselessness.
  assert.deepEqual(dropPoint({ position: { x: 10, y: 10 } }, 0), { x: 10, y: 10 });

  // No position means the shell did not say where, so the caller falls back rather than guessing.
  assert.equal(dropPoint({}, 2), null);
  assert.equal(dropPoint(undefined, 2), null);
  assert.equal(dropPoint({ position: { x: "600", y: 400 } }, 2), null);
});

test("a drop lands on the surface it was dropped on", () => {
  const composer = { left: 100, right: 500, top: 700, bottom: 780 };

  assert.equal(within({ x: 300, y: 740 }, composer), true);
  // The edges count: a drop on the border of the box was aimed at the box.
  assert.equal(within({ x: 100, y: 700 }, composer), true);
  assert.equal(within({ x: 500, y: 780 }, composer), true);
  // Outside goes to the knowledge panel instead, which is the fallback.
  assert.equal(within({ x: 300, y: 400 }, composer), false);
  assert.equal(within({ x: 90, y: 740 }, composer), false);
  assert.equal(within(null, composer), false);
});

/*
 * "Described" meant one thing when a picture was the only described modality.
 *
 * It now covers a vision model on a photograph, the same model on sampled video frames, and a
 * nominated transcriber on a recording. A transcript of a WAV file rendered as
 * "stub-transcriber.sh's reading of a picture" -- a wrong word in the one line whose whole job is to
 * say where a claim came from. The claim already carried `modality`; the label did not look at it.
 */
test("a transcript says it was listened to, not looked at", () => {
  const heard = claimStanding("asserted", 0.6, "described", "speech.cpp", "audio");
  assert.match(heard, /heard by speech\.cpp/);
  // By its name, not where its weights came from or which revision: that read as
  // "example/speech-large-v3-turbo@a4aaeec0636e's listening to a recording".
  assert.match(claimStanding("asserted", 0.6, "described", "example/speech-large-v3-turbo@a4aaeec0636e", "audio"), /· heard by speech-large-v3-turbo$/);
  assert.doesNotMatch(heard, /picture/);
});

test("each described modality is named for what was actually done to it", () => {
  assert.match(claimStanding("asserted", 0.6, "described", "base3.8", "video"), /watched by base3\.8/);
  assert.match(claimStanding("asserted", 0.6, "described", "base3.8", "image"), /described by base3\.8/);
  // A daemon that does not say, or says something this client has no word for, gets the plain noun
  // rather than a guess at which sense was used.
  assert.match(claimStanding("asserted", 0.6, "described", "base3.8", null), /read by base3\.8/);
  assert.doesNotMatch(claimStanding("asserted", 0.6, "described", "base3.8", null), /picture|recording/);
  assert.match(claimStanding("asserted", 0.6, "described", "base3.8", "seismic"), /read by base3\.8/);
});

test("a decoded claim is unchanged, whatever it was decoded from", () => {
  // Decoding says nothing about the medium: it means the bytes said this, and they can be checked.
  for (const modality of ["audio", "video", "image", null]) {
    assert.equal(claimStanding("asserted", 0.9, "decoded", null, modality), "current · read from the file");
  }
});

/*
 * `checked` is the top of the confidence ladder and had no case at all.
 *
 * A claim somebody read and confirmed, or read and rewrote, is the strongest thing in the store -- it
 * is the standard every other rung approximates -- and it fell through to the bare percentage, which
 * is the display this function exists to avoid. The best evidence here was shown exactly as the
 * weakest: "95% confidence", a number nobody counted.
 */
test("a claim a person checked says so, rather than showing a number", () => {
  const checked = claimStanding("revises", 0.95, "checked", null, "audio");
  assert.equal(checked, "revises an earlier claim · you checked this");
  assert.doesNotMatch(checked, /%/);
});

test("the ladder is ordinal and reads as one, top to bottom", () => {
  // Each rung says how it was arrived at; none of them dresses that up as a measurement.
  const rungs = [
    claimStanding("asserted", 0.95, "checked", null, null),
    claimStanding("asserted", 0.9, "decoded", null, null),
    claimStanding("asserted", 0.6, "described", "base3.8", "image"),
  ];
  for (const rung of rungs) assert.doesNotMatch(rung, /confidence/);
  // And a basis nobody recognises still falls back to the number, which is all there is to say.
  assert.match(claimStanding("asserted", 0.42, "something-new", null, null), /42% confidence/);
});
