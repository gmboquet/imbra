import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { WorkspaceGateway } from "../dist/src/workspace-gateway.js";
const fixtures = JSON.parse(readFileSync(new URL("../../../contracts/upstream/imbra/v1/fixtures/workspace/library.json", import.meta.url), "utf8"));

test("Library transport keeps native work ids in typed bodies and sends chunk credentials only to its workspace", async () => {
  const calls = [];
  const gateway = new WorkspaceGateway("https://workspace.example", () => "test-token", async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(url.pathname.endsWith("/native") ? fixtures.library_native_chunk : fixtures.library_upload_result));
  });
  await gateway.libraryNative(fixtures.library_item.work, 0);
  assert.equal(calls[0].url.pathname, "/v1/library/items/native");
  assert.equal(JSON.parse(calls[0].init.body).work, fixtures.library_item.work);
  await gateway.libraryAppend("upload:fixture", 0, fixtures.library_chunk_request.sha256, fixtures.library_chunk_request.content);
  assert.equal(calls[1].init.headers.authorization, "Bearer test-token");
  assert.equal(calls[1].init.redirect, "error");
  assert.equal(calls[1].init.credentials, "omit");
  assert.throws(() => gateway.libraryAppend("upload:fixture", -1, "a".repeat(64), "AA=="));
});

test("pausing a Library request aborts its transport without automatically cancelling the durable import", async () => {
  let calls = 0;
  const gateway = new WorkspaceGateway("https://workspace.example", () => "test-token", (_, init) => new Promise((_, reject) => {
    calls++; init.signal.addEventListener("abort", () => reject(new Error("aborted")));
  }));
  const controller = new AbortController();
  const pending = gateway.libraryUpload("upload:fixture", controller.signal);
  controller.abort();
  await assert.rejects(pending, error => error.name === "AbortError");
  assert.equal(calls, 1);
});
