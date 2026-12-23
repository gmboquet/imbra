import assert from "node:assert/strict";
import { createHash, webcrypto } from "node:crypto";
import test from "node:test";
import { previewBytes, resultFilename, resultTable } from "../dist/src/project-result-view.js";

globalThis.crypto ??= webcrypto;
function preview(raw, format = "text", media_type = "text/plain") {
  const bytes = Buffer.from(raw);
  return { schema_version: "1.0.0", project: "p", task: "p/task", role: "output", index: 0, extensions: {},
    artifact: { artifact_id: "../untrusted-file", schema_id: "test.result", schema_version: "1.0.0", revision: 1,
      content_sha256: createHash("sha256").update(bytes).digest("hex"), media_type, size_bytes: bytes.length },
    format, content: bytes.toString("base64") };
}

test("native Unicode bytes and binary data are verified before display or download", async () => {
  for (const data of ["cafe\u0301 研究", "<script>danger()</script>", Buffer.from([255, 0, 127])]) {
    const value = preview(data);
    assert.deepEqual(Buffer.from(await previewBytes(value)), Buffer.from(data));
    assert.doesNotMatch(resultFilename(value.artifact), /[/:\\]/);
  }
});

test("corruption, size mismatch, unsafe image formats and oversized previews fail closed", async () => {
  const original = preview("verified");
  for (const value of [
    { ...original, content: Buffer.from("modified").toString("base64") },
    { ...original, artifact: { ...original.artifact, size_bytes: 1 } },
    preview("<svg onload='danger()'/>", "image", "image/svg+xml"),
    preview(Buffer.alloc(1024 * 1024 + 1)),
    { ...original, format: "large" },
  ]) await assert.rejects(previewBytes(value));
  assert.equal(await previewBytes({ ...original, format: "large", content: null }), null);
});

test("table previews bound rows, columns and cell lengths without hiding truncation", () => {
  const source = Array.from({ length: 70 }, (_, row) => Object.fromEntries(Array.from({ length: 20 }, (_, col) => [`col${col}`, `${row}:` + "x".repeat(2500)])));
  const table = resultTable(source);
  assert.equal(table.rows.length, 50); assert.equal(table.columns.length, 12);
  assert.equal(table.remaining, 20); assert.equal(table.omittedColumns, 8);
  assert.equal(table.rows[0][0].length, 2001);
  for (const value of [null, [], [1, 2], [{ value: 1 }, null], {}]) assert.equal(resultTable(value), null);
});
