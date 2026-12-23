import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { downloadLibraryFile, uploadLibraryFile } from "../dist/src/library-transfer.js";

const fixtures = JSON.parse(readFileSync(new URL("../../../contracts/upstream/imbra/v1/fixtures/workspace/library.json", import.meta.url), "utf8"));
const CHUNK = 1024 * 1024;
const sha = bytes => createHash("sha256").update(bytes).digest("hex");

function uploadHarness(size = CHUNK + 17) {
  let readSizes = [], sealed = false, wholeReads = 0;
  let upload = { ...fixtures.library_upload_result.upload, id: "upload:" + "a".repeat(64), batch: "folder:fixture",
    path: "large.dat", size_bytes: size, received_bytes: 0, state: "uploading", source: null, expected_sha256: null };
  const chunks = [];
  const file = {
    name: "large.dat", type: "application/octet-stream", size,
    arrayBuffer() { wholeReads++; throw new Error("whole-file reads are forbidden"); },
    slice(start, end) {
      assert.ok(end - start <= CHUNK); readSizes.push(end - start);
      return { async arrayBuffer() { return new Uint8Array(end - start).fill((start / CHUNK) % 251).buffer; } };
    },
  };
  const gateway = {
    async libraryBeginFile() { return { upload: { ...upload } }; },
    async libraryUploadChunks(_, after) { return { upload: { ...upload }, chunks: chunks.slice(after, after + 100),
      next: chunks.length > after + 100 ? after + 100 : null }; },
    async libraryAppend(_, offset, digest, content) {
      const bytes = Buffer.from(content, "base64");
      assert.equal(offset, upload.received_bytes); assert.equal(digest, sha(bytes));
      chunks.push({ number: chunks.length, size: bytes.length, sha256: digest });
      upload.received_bytes += bytes.length;
      return { upload: { ...upload } };
    },
    async librarySeal() { sealed = true; return { job: { ...fixtures.library_job_result.job, upload: upload.id, path: upload.path } }; },
  };
  return { file, gateway, chunks, get upload() { return upload; },
    state: () => ({ sealed, wholeReads, readSizes }), mutate: patch => { upload = { ...upload, ...patch }; } };
}

test("native files beyond the former 64 MiB limit are read only in 1 MiB slices", async () => {
  const harness = uploadHarness(65 * CHUNK + 17);
  const phases = [];
  const job = await uploadLibraryFile(harness.gateway, "folder:fixture", "file", harness.file,
    { progress: state => phases.push(state.phase) });
  assert.equal(harness.state().wholeReads, 0);
  assert.equal(harness.state().readSizes.length, 66);
  assert.equal(harness.state().readSizes.at(-1), 17);
  assert.equal(job.upload, harness.upload.id); assert.equal(phases.at(-1), "queued");
});

test("lost chunk acknowledgement resumes only after matching the committed prefix", async () => {
  const harness = uploadHarness();
  const append = harness.gateway.libraryAppend;
  harness.gateway.libraryAppend = async (...args) => { await append(...args); throw new Error("lost response"); };
  await assert.rejects(uploadLibraryFile(harness.gateway, "folder:fixture", "file", harness.file), /lost response/);
  assert.equal(harness.upload.received_bytes, CHUNK);
  harness.gateway.libraryAppend = append;
  const phases = [];
  await uploadLibraryFile(harness.gateway, "folder:fixture", "file", harness.file, { progress: value => phases.push(value.phase) });
  assert.deepEqual(phases, ["checking", "uploading", "queued"]);
  assert.equal(harness.chunks.length, 2);
});

test("reselecting a changed prefix rejects before appending or sealing", async () => {
  const harness = uploadHarness();
  const controller = new AbortController();
  await assert.rejects(uploadLibraryFile(harness.gateway, "folder:fixture", "file", harness.file,
    { signal: controller.signal, progress: () => controller.abort() }), error => error.name === "AbortError");
  const changed = { ...harness.file, slice(start, end) { return { async arrayBuffer() { return new Uint8Array(end - start).fill(255).buffer; } }; } };
  await assert.rejects(uploadLibraryFile(harness.gateway, "folder:fixture", "file", changed), /differs from the saved import/);
  assert.equal(harness.chunks.length, 1); assert.equal(harness.state().sealed, false);
});

test("nonstreaming large files, wrong receipts and missing committed pages fail closed", async () => {
  const harness = uploadHarness();
  await assert.rejects(uploadLibraryFile(harness.gateway, "folder:fixture", "file", { ...harness.file, slice: undefined }), /bounded chunks/);
  harness.mutate({ received_bytes: CHUNK });
  await assert.rejects(uploadLibraryFile(harness.gateway, "folder:fixture", "file", harness.file), /missing acknowledged/);
  harness.mutate({ received_bytes: 0, path: "different.dat" });
  await assert.rejects(uploadLibraryFile(harness.gateway, "folder:fixture", "file", harness.file), /changed its source/);
  assert.equal(harness.state().wholeReads, 0);
});

test("native download reconstructs the independently hashed Office fixture", async () => {
  const output = [], flags = { closed: false, aborted: false };
  await downloadLibraryFile({ libraryNative: async () => fixtures.library_native_chunk }, fixtures.library_item,
    { async write(bytes) { output.push(bytes); }, async close() { flags.closed = true; }, async abort() { flags.aborted = true; } });
  assert.equal(sha(Buffer.concat(output)), fixtures.library_item.source.content_sha256);
  assert.deepEqual(flags, { closed: true, aborted: false });
});

test("corrupted or substituted native chunks abort the destination before writing", async () => {
  for (const patch of [{ content: "AAAA" }, { offset: 1 }, { work: "unowned/work" },
    { source: { ...fixtures.library_native_chunk.source, content_sha256: "a".repeat(64) } }]) {
    let writes = 0, closed = false, aborted = false;
    await assert.rejects(downloadLibraryFile({ libraryNative: async () => ({ ...fixtures.library_native_chunk, ...patch }) },
      fixtures.library_item, { async write() { writes++; }, async close() { closed = true; }, async abort() { aborted = true; } }));
    assert.deepEqual({ writes, closed, aborted }, { writes: 0, closed: false, aborted: true });
  }
});

test("a cancelled download never commits its destination", async () => {
  const controller = new AbortController(); let closed = false, aborted = false;
  await assert.rejects(downloadLibraryFile({ libraryNative: async () => fixtures.library_native_chunk }, fixtures.library_item,
    { async write() { controller.abort(); }, async close() { closed = true; }, async abort() { aborted = true; } },
    { signal: controller.signal }), error => error.name === "AbortError");
  assert.equal(closed, false); assert.equal(aborted, true);
});
