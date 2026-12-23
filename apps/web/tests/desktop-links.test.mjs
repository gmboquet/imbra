import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { factRow } = await import("../dist/src/fact-row.js");
const { renderModelResponses } = await import("../dist/src/model-comparison-view.js");

/*
 * Found on 2026-09-29: in the desktop app a link that opens a new window did nothing — its webview has
 * no second window to give — so a fact's web source and a comparison's saved response could not be
 * opened. The Add dialog's links were fixed first; these are the rest of the new-window links.
 */

const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const links = (node) => every(node).filter((each) => String(each.tagName).toLowerCase() === "a");

/** A desktop host that records what it was asked to open, for the length of `body`. */
async function inDesktop(body) {
  const invoked = [];
  globalThis.__TAURI__ = { core: { invoke: async (command, args) => { invoked.push([command, args]); } } };
  try {
    await body(invoked);
  } finally {
    delete globalThis.__TAURI__;
  }
}

test("a fact read from a web page opens that page in the person's browser", () => inDesktop((invoked) => {
  const row = factRow({
    claim_id: "web:1", statement: "The K-12 weir was rebuilt in 2019.", state: "asserted", confidence: 0.8,
    evidence_ids: [], basis: "decoded", modality: "text", source_url: "https://example.org/k12-weir",
  }, { armed: null, warning: null });
  const link = links(row).find((each) => each.href === "https://example.org/k12-weir");
  assert.ok(link, "the source is a link");
  let prevented = false;
  link.dispatch("click", { preventDefault: () => { prevented = true; } });
  assert.deepEqual(invoked, [["open_in_browser", { url: "https://example.org/k12-weir" }]]);
  assert.equal(prevented, true, "the app's own window goes nowhere");
}));

test("a comparison's saved response opens in the person's browser", () => inDesktop((invoked) => {
  const group = {
    schema_version: "1.0.0", parent_run_id: "run-parent", problem_id: "p", command_id: "c", execution_order: "sequential", status: "completed",
    targets: [{ run_id: "run-A", target_index: 0, model: "A", label: "A", provider: "local", model_connection: null, status: "completed", error: null, output: { artifact_id: "art-1" } }],
  };
  const box = renderModelResponses(group, { "run-A": ["An answer"] }, (node, text) => { node.textContent = text; }, (id) => `http://127.0.0.1:8732/v1/artifacts/${id}/content`);
  const saved = links(box).find((each) => /artifacts\/art-1/.test(each.href));
  assert.ok(saved, "the saved response is a link");
  saved.dispatch("click", { preventDefault() {} });
  assert.deepEqual(invoked, [["open_in_browser", { url: "http://127.0.0.1:8732/v1/artifacts/art-1/content" }]]);
}));
