import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installFakeDOM } from "./dom-fixture.mjs";
import { readHarnessSummary, MAX_HARNESS_BYTES } from "../dist/src/harness-summary.js";
import { t } from "../dist/src/i18n.js";
import { mountResearchRecordLoader } from "../dist/src/research-record-view.js";

// The offline arithmetic output of imbra-harness 0.1.0a1 demo --json.
const text = readFileSync(new URL("./fixtures/harness-summary.json", import.meta.url), "utf8");
const words = node => [node.textContent, ...node.children.map(words)].join(" ");
const settled = () => new Promise(resolve => setImmediate(resolve));

test("offline CLI export is read without turning receipt references into evidence", () => {
  const summary = readHarnessSummary(text);
  assert.equal(summary.text, "42");
  assert.equal(summary.model, "arithmetic-v1");
  assert.equal(summary.status, "completed");
  assert.equal(summary.receipts, 3);
  assert.equal(summary.version, "0.1.0a1");
});

test("invalid or ambiguous harness envelopes cannot be opened", () => {
  for (const mutate of [
    v => { v.digest = "wrong"; },
    v => { v.run.schema = "imbra.harness.run/v2"; },
    v => { v.run.status = "accepted"; },
    v => { v.run.receipts = []; },
    v => { v.run.receipts[0].content_sha256 = "0".repeat(64); },
    v => { v.run.text = ["not text"]; },
    v => { v.run.model = ""; },
  ]) {
    const value = JSON.parse(text);
    mutate(value);
    assert.throws(() => readHarnessSummary(JSON.stringify(value)), /Harness/);
  }
  assert.throws(() => readHarnessSummary(text.replace('"text":', '"text":"fake","text":')), /Harness/);
});

test("preview uses text nodes, preserves the live run and releases imported content", async () => {
  installFakeDOM();
  const panel = document.createElement("section");
  const header = document.createElement("div");
  const space = document.createElement("div");
  const host = document.createElement("div");
  header.className = "workspace-pane-header";
  space.id = "research-workspace";
  host.id = "research-workbench";
  host.textContent = "live answer";
  space.append(host); panel.append(header, space);
  const messages = [];
  const view = mountResearchRecordLoader(panel, "test", () => assert.fail("no live request"), x => messages.push(x));
  const input = panel.querySelector('[aria-label="Harness summary…"]');
  const load = async file => {
    input.files = [file];
    input.dispatch("change");
    await settled();
  };
  const pending = [];
  for (const [label, method] of [
    ["research.openResearchRunRecord", "text"],
    ["research.openScientificAssessmentPackage", "arrayBuffer"],
  ]) {
    const old = panel.querySelector(`[aria-label="${t(label)}"]`);
    old.files = [{ size: 12, [method]: () => new Promise((_, reject) => pending.push(reject)) }];
    old.dispatch("change");
  }
  const example = JSON.parse(text);
  example.run.text = "<img src=untrusted>";
  example.run.status = "step_limit";
  await load({ size: text.length, text: async () => JSON.stringify(example) });
  const preview = panel.querySelector(".harness-summary");
  assert.equal(preview.focused, true);
  assert.match(words(preview), /Step limit reached/);
  assert.match(words(preview), /<img src=untrusted>/);
  const notice = preview.querySelector("#" + preview.getAttribute("aria-describedby"));
  assert.match(notice.textContent, /unverified/);
  assert.deepEqual(messages, [], "The focused summary already describes the warning");
  assert.equal(pending.length, 2);
  for (const reject of pending) reject(new Error("Superseded file"));
  await settled();
  assert.deepEqual(messages, [], "Late errors from older imports must not obscure the current preview");
  assert.equal(preview.querySelector("img"), null);
  assert.equal(host.hidden, true);
  assert.equal(host.textContent, "live answer");
  assert.equal(view.hasRecord(), true);
  await load({ size: MAX_HARNESS_BYTES + 1, text: async () => assert.fail("oversize read") });
  assert.match(messages.at(-1), /8 MiB/);
  assert.equal(panel.querySelector(".harness-summary"), preview);
  let finish;
  await load({ size: text.length, text: () => new Promise(resolve => { finish = resolve; }) });
  panel.querySelectorAll("button").find(b => b.textContent === "Back to live run").dispatch("click");
  finish(text);
  await settled();
  assert.equal(view.hasRecord(), false);
  assert.equal(host.hidden, false);
  assert.equal(panel.querySelector(".research-open-label").focused, true);
  assert.equal(panel.querySelector(".harness-summary"), null);
  view.destroy();
});
