import assert from "node:assert/strict";
import test from "node:test";

import {
  parseSafeRichText,
  RichTextError,
  safeLinkTarget,
} from "../dist/src/safe-rich-text.js";

test("rich text and links remain inert and bounded", () => {
  assert.equal(parseSafeRichText("<img src=x onerror=alert(1)>")[0].text.startsWith("<img"), true);
  assert.equal(safeLinkTarget("javascript:alert(1)", "https://app.example/"), null);
  assert.equal(safeLinkTarget("/result", "https://app.example/"), "https://app.example/result");
  assert.throws(() => parseSafeRichText("x", { maxBlocks: 0 }), RichTextError);
});
