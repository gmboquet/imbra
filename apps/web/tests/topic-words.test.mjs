import assert from "node:assert/strict";
import test from "node:test";

import { topicWords } from "../dist/src/topic-words.js";

/*
 * Found on 2026-09-30: "By topic" headed each group with its first example's opening words -- "[] elements:
 * a list of 78 objects, with keys order, kind, scope" -- so a reader opened every group to learn what it held.
 */
test("a group is named by the words most of its examples share and the other groups do not", () => {
  const layouts = [
    "elements: a list of 65 objects, with keys order, kind, scope, bbox, geometry",
    "elements: a list of 56 objects, with keys order, kind, bbox, geometry, lineWidth",
    "elements: a list of 78 objects, with keys order, kind, scope, bbox, geometry",
  ];
  const talks = [
    "GeoLens became international by being useful: the talk, slide 27",
    "Slide 12 of the GeoLens talk: domain-adapted models and retrieval",
    "The talk should not read like three separate slide decks about GeoLens",
  ];
  const [first, second] = topicWords([layouts, talks]);
  assert.ok(first.includes("geometry") && first.includes("elements"), `layouts: ${first}`);
  assert.ok(second.includes("geolens") && second.includes("talk"), `talks: ${second}`);
  assert.ok(!first.includes("objects") && !first.includes("list"), "words that name no subject are left out");
  assert.ok(first.length <= 3 && second.length <= 3);
});

test("a group whose examples share no word gets no name, and its first example stands instead", () => {
  const [words] = topicWords([["porosity at L-30", "a bird on the gauge"], ["other", "things entirely"]]);
  assert.deepEqual(words, []);
});

test("Chinese text is named by its runs of characters", () => {
  const [words] = topicWords([["四川盆地 页岩气 评价", "四川盆地 构造 解释", "四川盆地 储层"], ["unrelated english text", "more english words"]]);
  assert.ok(words.includes("四川盆地"), `${words}`);
});
