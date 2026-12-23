import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { adoptOldLayout } = await import("../dist/src/workbench-view.js");

/*
 * Moving an arrangement off the per-problem key it used to live under, without taking anything else.
 *
 * The migration matched every key starting `imbra.app:dock:${workspace}:`, and two things that are not
 * old layouts begin that way. Nothing tested it, and every app open ran it.
 */
// `clear()`, because `Object.keys(localStorage)` returns the fixture's method names, not its keys —
// which is also why this file's first version passed without the migration seeing anything.
const reset = () => localStorage.clear();

test("an opened run record's arrangement survives the app opening", () => {
  // It lives under `${workspace}:imported-record`, so every open deleted it — and adopted it as the
  // live workspace's layout whenever that workspace had none of its own.
  reset();
  const workspace = "http://127.0.0.1:8732";
  const record = `imbra.app:dock:${workspace}:imported-record`;
  localStorage.setItem(record, '{"record":"field preset"}');

  adoptOldLayout(`imbra.app:dock:${workspace}`, workspace);

  assert.equal(localStorage.getItem(record), '{"record":"field preset"}', "the record's layout was deleted");
  assert.equal(localStorage.getItem(`imbra.app:dock:${workspace}`), null,
    "the record's arrangement was adopted as the live workspace's");
});

test("a daemon on the default port does not take another workspace's layout", () => {
  // `:` is both the separator and part of an origin, so `http://127.0.0.1:` matched `…127.0.0.1:8732`.
  reset();
  const other = "imbra.app:dock:http://127.0.0.1:8732";
  localStorage.setItem(other, '{"other":"workspace"}');

  adoptOldLayout("imbra.app:dock:http://127.0.0.1", "http://127.0.0.1");

  assert.equal(localStorage.getItem(other), '{"other":"workspace"}', "another workspace's layout was deleted");
  assert.equal(localStorage.getItem("imbra.app:dock:http://127.0.0.1"), null, "and adopted");
});

test("a real per-problem layout is still adopted, newest first, and cleared", () => {
  // What the migration exists for, which must keep working.
  reset();
  const workspace = "http://127.0.0.1:8732";
  localStorage.setItem(`imbra.app:dock:${workspace}:problem-a1`, '{"old":1}');
  localStorage.setItem(`imbra.app:dock:${workspace}:no-problem`, '{"old":2}');

  adoptOldLayout(`imbra.app:dock:${workspace}`, workspace);

  assert.equal(localStorage.getItem(`imbra.app:dock:${workspace}`), '{"old":2}');
  assert.equal(localStorage.getItem(`imbra.app:dock:${workspace}:problem-a1`), null);
  assert.equal(localStorage.getItem(`imbra.app:dock:${workspace}:no-problem`), null);
});
