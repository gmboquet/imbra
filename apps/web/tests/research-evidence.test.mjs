import assert from "node:assert/strict";
import test from "node:test";
import { readResearchEvidence } from "../dist/src/research-evidence.js";
import { renderResearchEvidence } from "../dist/src/research-evidence-view.js";
import { projectInteraction } from "../dist/src/interaction-model.js";
import { postsFrom, threadsFrom } from "../dist/src/space-model.js";
import { merge, readArchive, writeArchive } from "../dist/src/transcript-archive.js";
import { renderMessengerView } from "../dist/src/messenger-view.js";
import { installFakeDOM } from "./dom-fixture.mjs";
const fixture = () => ({ version: 1, sources: [{ id: "S1", label: "experiment.json", sha256: "a".repeat(64), bytes: 250, omitted: 9 }],
  facts: [{ id: "E1", source: "S1", pointer: "/physical_pass", value: false, kind: "check", attention: true },
    { id: "E2", source: "S1", pointer: "/limitations/0", value: "Simulated measurements only", kind: "limit", attention: false }],
  calculations: [{ id: "C1", label: "trial vs baseline · mae", expression: "(6 − 8) / 8 × 100", result: -25,
    inputs: [{ source: "S1", pointer: "/trial/mae", value: 6 }, { source: "S1", pointer: "/baseline/mae", value: 8 }], scope: "Comparability remains unverified" }],
  highlights: ["C1"], gaps: ["Some selected arrays exceeded the brief limit."], scope: "Source reports; physical validity has not been independently verified." });
const text = el => (el.textContent ?? "") + (el.children ?? []).map(text).join(" ");
const event = brief => ({ schema_version: "1.0.0", event_id: "evidence-event", stream_id: "stream", sequence: 3, subject_revision: 3,
  subject_id: "run-a", event_type: "evidence.brief", occurred_at: "2026-09-20T04:00:00Z", payload: { summary: "Evidence · 1 source", brief }, artifacts: [], extensions: {} });

test("unsupported or corrupt receipts fail closed; source relations are mandatory", () => {
  assert.ok(readResearchEvidence(fixture()));
  for (const mutate of [b => b.version = 2, b => b.sources[0].sha256 = "../secret", b => b.facts[0].source = "unknown", b => b.calculations[0].result = Infinity, b => b.facts.push(b.facts[0]), b => b.highlights = ["C999"]]) {
    const value = fixture(); mutate(value); assert.equal(readResearchEvidence(value), null);
  }
});

test("the actual event-to-chat path shows the card after archival and reload", () => {
  const { FakeElement } = installFakeDOM();
  const posts = postsFrom([projectInteraction(event(fixture()))], () => ({ problemId: "run-a", parentProblemId: null }));
  const completedEvent = { ...event(fixture()), event_id: "completion-copy", sequence: 99, occurred_at: "2026-09-20T04:02:00Z" };
  const repeated = postsFrom([projectInteraction(completedEvent)], () => ({ problemId: "run-a", parentProblemId: null }));
  const archive = merge(merge({}, "chat", posts), "chat", repeated);
  assert.equal(archive.chat.length, 1, "the completion receipt must update the existing card");
  globalThis.localStorage.setItem("evidence-test", JSON.stringify(archive));
  const reloaded = readArchive(globalThis.localStorage, "evidence-test");
  const root = new FakeElement("div"); renderMessengerView(root, threadsFrom(reloaded.chat), [], { experience: "simple" });
  assert.match(text(root), /Source evidence/); assert.match(text(root), /physical pass = false/);
  assert.match(text(root), /Simulated measurements only/); assert.match(text(root), /9 additional scalar values/);
  assert.match(text(root), /Comparability remains unverified/); assert.match(text(root), /-25/);
  assert.equal(root.querySelectorAll(".research-evidence").length, 1);
  assert.equal(root.querySelectorAll(".research-evidence-highlight").length, 1);
});

test("review action drafts a follow-up with immutable sources; source action opens the exact version", () => {
  installFakeDOM(); let draft, preview;
  const card = renderResearchEvidence(fixture(), text => draft = text, id => `http://localhost/artifacts/${id}`);
  card.addEventListener("imbra:resource-preview", event => preview = event.detail);
  const buttons = [...card.querySelectorAll("button")];
  buttons.find(b => b.textContent === "Draft review questions").dispatch("click");
  assert.match(draft, /sha256:aaaa/); assert.match(draft, /physical_pass = false/);
  const open = buttons.find(b => b.textContent === "Open complete source");
  open.dispatchEvent = event => { preview = event.detail; };
  open.dispatch("click");
  assert.equal(preview.artifactId, "a".repeat(64)); assert.equal(preview.kind, "text");
});

test("untrusted source text is rendered as text and every calculation retains inputs", () => {
  installFakeDOM(); const brief = fixture(); brief.facts[1].value = "<img src=x onerror=alert(1)>";
  const card = renderResearchEvidence(brief);
  assert.match(text(card), /<img src=x/); assert.equal(card.querySelectorAll("img").length, 0);
  assert.match(text(card), /S1#\/trial\/mae = 6/); assert.match(text(card), /S1#\/baseline\/mae = 8/);
});
