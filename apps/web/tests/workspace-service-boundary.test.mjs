import assert from "node:assert/strict";
import test from "node:test";
import { WorkspaceGateway } from "../dist/src/workspace-gateway.js";

test("service adapters cannot redirect workspace credentials outside the configured base path", async () => {
  const calls = [];
  const gateway = new WorkspaceGateway("https://workspace.example/base/", () => "test-token", async (url, options) => {
    calls.push({ url: String(url), options }); return new Response('{"ok":true}');
  });
  for (const path of ["https://other.example/v1/meetings", "//other.example/v1/meetings", "/v1/meetings", "v1/../../outside", "v1/%2e%2e/outside", "v1/%252e%252e/outside", "v1/..\\outside", "v1/meetings#fragment"]) {
    await assert.rejects(gateway.serviceRequest(path, value => value));
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(await gateway.serviceRequest("v1/knowledge/graph?cursor=abc%2Fdef", value => value), { ok: true });
  assert.equal(calls[0].url, "https://workspace.example/base/v1/knowledge/graph?cursor=abc%2Fdef");
  assert.equal(calls[0].options.headers.authorization, "Bearer test-token");
  assert.equal(calls[0].options.redirect, "error");
});

test("service decoder failures, cancellation, and outbound size limits are preserved", async () => {
  let calls = 0;
  const gateway = new WorkspaceGateway("http://127.0.0.1:8733/", () => "test-token", async () => {
    calls++; return new Response('{"schema_version":"unsupported"}');
  });
  await assert.rejects(gateway.serviceRequest("v1/meetings", () => { throw new Error("unsupported version"); }), /unsupported version/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(gateway.serviceRequest("v1/meetings", value => value, undefined, controller.signal), { name: "AbortError" });
  await assert.rejects(gateway.serviceRequest("v1/meetings", value => value, { huge: "x".repeat(8 * 1024 * 1024) }), /exceeds/);
  assert.equal(calls, 1);
});
