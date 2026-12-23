import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";
import { artifactCard } from "../dist/src/artifact-card.js";

const kindOf = (card) => {
  const walk = (node) => [node, ...(node.children ?? []).flatMap(walk)];
  return walk(card).find((node) => node.tagName?.toLowerCase() === "small")?.textContent;
};

test("a format this client cannot name is labelled by its extension, not as unknown", () => {
  installFakeDOM();
  const source = { label: "L-30.las", path: "/data/L-30.las", kind: null, href: null, mediaType: null, sizeBytes: null };
  assert.equal(kindOf(artifactCard(source)), "LAS");
  assert.equal(kindOf(artifactCard({ ...source, label: "README" })), "unknown type", "no extension, nothing to name it by");
  assert.equal(kindOf(artifactCard({ ...source, kind: "table" })), "table", "a known kind still wins");
});
