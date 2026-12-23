import assert from "node:assert/strict";
import test from "node:test";

import { renderDiff } from "../dist/src/diff-view.js";
import { installFakeDOM } from "./dom-fixture.mjs";

test("diff view uses text-only accessible change rows", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderDiff(root, {
    inputBytes: 2,
    truncated: false,
    lines: [{ kind: "added", text: "<script>", oldLine: null, newLine: 1 }],
  });
  const row = root.children[0].children[0];
  assert.equal(row.textContent, "+ <script>");
  assert.match(row.attributes.get("aria-label"), /added line 1/);
});
