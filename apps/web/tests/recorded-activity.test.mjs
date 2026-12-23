import assert from "node:assert/strict";
import test from "node:test";
import { recordedActivity, RecordedActivityCache } from "../dist/src/recorded-activity.js";
const record = { run_id: "run-a", chain: [{ call_id: "d1/c1", tool: "data › read", tool_name: "read", persona: "data", model: "GeoLens-VL", args: { path: "metrics.json" }, result: "partial output", ok: false }] };
test("saved activity preserves failures and recorded identities, with excerpt disclosure", () => {
  const [item] = recordedActivity(record, "run-a");
  assert.equal(item.model, "GeoLens-VL"); assert.equal(item.by, "data");
  assert.equal(item.outcome, "failed"); assert.equal(item.detail, "metrics.json");
  assert.equal(item.output, "partial output"); assert.equal(item.outputExcerpt, true);
  assert.throws(() => recordedActivity(record, "run-other"), /did not match/);
});
test("concurrent redraws share one history request and a failure never becomes an empty successful record", async () => {
  let calls = 0;
  const cache = new RecordedActivityCache(async () => { calls++; return record; });
  await Promise.all([cache.restore("run-a"), cache.restore("run-a")]);
  assert.equal(calls, 1); assert.equal(cache.get("run-a").length, 1);
  let failures = 0;
  const broken = new RecordedActivityCache(async () => { failures++; throw new Error("offline"); });
  await assert.rejects(broken.restore("run-a"), /offline/);
  await broken.restore("run-a");
  assert.equal(failures, 1); assert.equal(broken.get("run-a"), undefined);
});
