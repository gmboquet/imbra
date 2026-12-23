import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { observeWithMixle, readMixleItems } from "../core/dist/agent/mixle-substrate.js";
import { recordSeismicKnowledge } from "../core/dist/gateway/seismic-knowledge.js";

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), "imbra-knowledge-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = join(root, "mixle-substrate");
  return { root, store, observe: request => observeWithMixle(store, request) };
}

test("a seismic observation is stable on replay and loses support on retraction", async t => {
  const { root, observe } = await workspace(t);
  const sha256 = "a".repeat(64);
  const input = { name: "synthetic.npy", sha256, format: "npy", bytes: 160, shape: [2, 3, 4], dtype: "f4" };
  const add = async () => recordSeismicKnowledge(root, { input, tasks: {} }, new AbortController().signal);
  const { result, context } = await add();
  assert.match(context, /stored array dimensions 2 × 3 × 4/);
  const [id] = result.changed_ids;
  const belief = result.bundle.items.find(item => item.id === id);
  assert.equal(belief.uncertainty.calibrated, false);
  assert.ok(belief.uncertainty.credence > 0.5 && belief.uncertainty.credence < 1);
  assert.equal(belief.uncertainty.evidence_history.length, 1);
  assert.deepEqual((await add()).result, result);
  assert.deepEqual(await readMixleItems(root), result.bundle.items);
  const source = "seis-input-" + sha256;
  const retracted = await observe({ operation: "retract", source_id: source });
  assert.deepEqual(retracted.changed_ids, [id]);
  const items = await readMixleItems(root);
  assert.equal(items.find(item => item.id === "mixle:" + source).uncertainty.retracted, true);
  const uncertainty = items.find(item => item.id === id).uncertainty;
  assert.equal(uncertainty.credence, 0.5);
  assert.deepEqual(uncertainty.evidence_history, []);
  await assert.rejects(add, /retracted/);
});

test("manual reviews cannot create independent evidence by aliasing a source", async t => {
  const { store, observe } = await workspace(t);
  const source = { id: "review", kind: "record", text: "Synthetic interpretation." };
  const observation = { id: "review-1", source_id: source.id, claim: source.text, tier: "model_assertion" };
  const input = { sources: [source], observations: [observation] };
  const [one, two] = await Promise.all([observe(input), observe(input)]);
  assert.deepEqual(one, two);
  const belief = one.bundle.items.find(item => item.id === one.changed_ids[0]);
  assert.equal(belief.uncertainty.credence, 0.5);
  const path = join(store, "items.jsonl");
  const before = await readFile(path);
  await assert.rejects(observe({ observations: [{ ...observation, id: "alias" }] }), /already observed/);
  await assert.rejects(observe({ sources: [{ ...source, text: "Changed." }] }), /identity collision/);
  await assert.rejects(observe({ observations: [{ ...observation, tier: "real_measurement" }] }), /identity collision/);
  await assert.rejects(observe({ operation: "read", scope: "other" }), /another scope/);
  await assert.rejects(observe({ sources: [{ id: "bad", kind: "record", tags: ["belief"] }] }), /forge/);
  await assert.rejects(observe({ sources: [{ id: "spoof", kind: "record",
    provenance: { uncertainty: { model: "mixle.substrate.belief", confidence: 1.0 } } }] }), /forge/);
  assert.deepEqual(await readFile(path), before);
});

test("the isolated engine ignores workspace Python modules and cascades lost support", async t => {
  const { root, observe } = await workspace(t);
  await writeFile(join(root, "sitecustomize.py"), 'raise SystemExit("Unexpected workspace import")\n');
  const before = process.env.PYTHONPATH;
  process.env.PYTHONPATH = root;
  t.after(() => {
    if (before === undefined) delete process.env.PYTHONPATH;
    else process.env.PYTHONPATH = before;
  });
  const first = await observe({
    sources: [{ id: "reading", kind: "record", text: "A measured test quantity." }],
    observations: [{ id: "base", source_id: "reading", claim: "A.", tier: "real_measurement" }],
  });
  const second = await observe({
    observations: [{ id: "derived", source_id: first.changed_ids[0].slice("mixle:".length),
      claim: "B.", tier: "simulation" }],
  });
  const removed = await observe({ operation: "retract", source_id: "reading" });
  assert.deepEqual(new Set(removed.changed_ids), new Set([...first.changed_ids, ...second.changed_ids]));
  for (const item of removed.bundle.items.filter(value => removed.changed_ids.includes(value.id))) {
    assert.equal(item.uncertainty.credence, 0.5);
    assert.deepEqual(item.uncertainty.evidence_history, []);
  }
});
