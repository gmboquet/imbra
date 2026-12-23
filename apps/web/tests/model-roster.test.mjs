import assert from "node:assert/strict";
import test from "node:test";

import { availabilityName, orderRoles, pictureModels, readModelRoster, roleAdvice, roleName, rosterSummary } from "../dist/src/model-roster.js";

/*
 * Which model plays which part.
 *
 * Nearly every assertion here is about the third state. A role can be filled, empty, or unchecked,
 * and collapsing the third into the second sends somebody to re-download a model they already have
 * because the runtime happened to be down when the workbench asked.
 */

const wire = (entries, over = {}) => ({ entries, says: "3 of 7 roles filled", path: "/models/roster.json", ...over });

test("not checked is not the same as not there", () => {
  const roster = readModelRoster(wire([
    { role: "text", model: "base3.8:27b-mlx", served_by: "onsite", available: null,
      because: "The local runtime did not answer, so whether it serves this is unknown." },
    { role: "speech", model: "speech-tdt-0.6b-v3", served_by: "mlx", available: false,
      because: "Declared and nothing openable is there." },
  ]));
  assert.equal(roster.roles[0].availability, "unknown");
  assert.equal(roster.roles[1].availability, "empty");
  assert.match(roleAdvice(roster.roles[0]), /did not answer|not known/);
});

test("a declared gap reads differently from a declared model that is missing", () => {
  /*
   * "Nothing is declared for this part" is a decision somebody made; "this model is not there" is a
   * download that did not finish. They need different actions and must not share a sentence.
   */
  const roster = readModelRoster(wire([
    { role: "document_ocr", model: null, served_by: "none", available: false },
    { role: "embedding", model: "Base3-Embedding-8B", served_by: "mlx", available: false,
      because: "Declared at /models/... and nothing openable is there." },
  ]));
  const undeclared = roleAdvice(roster.roles[0]);
  const missing = roleAdvice(roster.roles[1]);
  assert.match(undeclared, /Nothing is declared/);
  assert.doesNotMatch(missing, /Nothing is declared/, "a model that failed to download is not an undeclared role");
  assert.notEqual(undeclared, missing);

  // Where the daemon said something specific, that is what is shown: it knows the path and this
  // does not, and a generic sentence here would throw away the only actionable detail.
  assert.equal(missing, "Declared at /models/... and nothing openable is there.");

  // And with nothing specific to say, the model is named rather than left to the reader to guess.
  const bare = readModelRoster(wire([{ role: "embedding", model: "Base3-Embedding-8B", served_by: "mlx", available: false }]));
  assert.match(roleAdvice(bare.roles[0]), /Base3-Embedding-8B is declared and is not there/);
});

test("a daemon that sends no roster is not a machine with no models", () => {
  // An older daemon publishes nothing here. Rendering that as "every role empty" would be a false
  // report about somebody else's machine.
  for (const nothing of [undefined, null, "", 42]) {
    const roster = readModelRoster(nothing);
    assert.deepEqual(roster.roles, []);
    assert.match(roster.says, /does not report/);
    assert.match(roster.because ?? "", /not the same as having no models/);
  }
});

test("a malformed row is dropped without taking the others with it", () => {
  const roster = readModelRoster(wire([
    { role: "text", model: "a", served_by: "onsite", available: true },
    null,
    { model: "no role at all", served_by: "mlx" },
    "nonsense",
    { role: "speech", model: "b", served_by: "mlx", available: true },
  ]));
  assert.equal(roster.roles.length, 2);
  assert.deepEqual(roster.roles.map((r) => r.role), ["text", "speech"]);
});

test("what is broken sorts above what works", () => {
  // Somebody opens this screen because something is wrong. The working roles are the least
  // interesting thing on it.
  const roster = readModelRoster(wire([
    { role: "text", model: "a", served_by: "onsite", available: true },
    { role: "speech", model: "b", served_by: "mlx", available: false },
    { role: "vision", model: "c", served_by: "onsite", available: null },
  ]));
  assert.deepEqual(orderRoles(roster.roles).map((r) => r.availability), ["empty", "unknown", "filled"]);
});

test("the summary counts all three states separately", () => {
  const roster = readModelRoster(wire([
    { role: "text", model: "a", served_by: "onsite", available: true },
    { role: "vision", model: "b", served_by: "onsite", available: true },
    { role: "speech", model: "c", served_by: "mlx", available: false },
    { role: "embedding", model: "d", served_by: "mlx", available: null },
  ]));
  assert.deepEqual(rosterSummary(roster), { filled: 2, empty: 1, unknown: 1, total: 4 });
});

test("the path is carried so somebody can go and edit the declaration", () => {
  // A screen that says a role is unfilled and cannot say where that is written down is a screen that
  // reports a problem nobody can act on.
  assert.equal(readModelRoster(wire([])).path, "/models/roster.json");
});

// ------------------------------------------------------------------------------- picture models

test("only a picture model the daemon found ready is offered to be addressed", () => {
  /*
   * Base-Image-2512 on the machine this was written for is declared and one shard short. Offering it
   * would let somebody write a whole prompt for a model that cannot run; leaving out one that is still
   * being checked costs a few seconds until the next read.
   */
  const roster = readModelRoster(wire([
    { role: "image_generation", model: "DRAW.2-small-4B", served_by: "mlx", available: true, python: "/envs/images/bin/python" },
    { role: "image_generation", model: "Base-Image-2512", served_by: "mlx", available: false },
    { role: "image_generation", model: "image-generator-v1-5", served_by: "python", available: null },
    { role: "vision", model: "base2.5-vl-local:latest", served_by: "onsite", available: true },
    { role: "image_generation", model: null, served_by: "none", available: true },
  ]));
  assert.deepEqual(pictureModels(roster), ["DRAW.2-small-4B"]);
  assert.equal(roster.roles[0].python, "/envs/images/bin/python");
  assert.equal(roster.roles[3].python, null, "a local model has no interpreter, and none is invented");
});

test("every role the daemon declares has words, and one this client has never heard of is still shown", () => {
  for (const role of ["text", "vision", "embedding", "document_ocr", "document_structure", "speech", "fine_tune_base", "image_generation"]) {
    assert.doesNotMatch(roleName(role), /_/, `${role} would reach the screen as an identifier`);
  }
  assert.equal(roleName("image_generation"), "Making pictures");
  assert.equal(roleName("video_generation"), "video_generation");
});

test("each of the three states has its own name", () => {
  assert.deepEqual(["filled", "empty", "unknown"].map(availabilityName), ["Ready", "Not available", "Not checked yet"]);
});
