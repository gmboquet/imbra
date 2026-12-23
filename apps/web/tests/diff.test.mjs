import assert from "node:assert/strict";
import test from "node:test";

import {
  boundedLineDiff,
  DiffCancelledError,
  DiffLimitError,
} from "../dist/src/diff.js";

test("diff work is bounded and cancellable", () => {
  assert.throws(
    () => boundedLineDiff("a", "b", { maxOutputLines: 0 }),
    DiffLimitError,
  );
  const controller = new AbortController();
  controller.abort();
  assert.throws(
    () => boundedLineDiff("a", "b", { signal: controller.signal }),
    DiffCancelledError,
  );
});
