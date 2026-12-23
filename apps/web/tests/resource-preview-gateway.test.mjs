import assert from "node:assert/strict";
import test from "node:test";
import { HttpGateway } from "../dist/src/http-gateway.js";

globalThis.window = { location: { href: "http://127.0.0.1:8099/local.html" } };
const gateway = () => new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
const documentPreview = {
  schema_version: "1.0.0",
  source: { path: "artifact:doc-1", bytes: 320, modified_at: "2026-09-13T00:00:00Z" },
  preview: { kind: "document", format: "pdf", sections: [{ label: "Page 1", text: "Evidence", images: [] }] },
  limits: ["First page only"],
};
function respond(body, status = 200) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: new URL(url), init });
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  };
  return calls;
}

test("generated document previews use the opaque artifact selector and retain display limits", async () => {
  const calls = respond(documentPreview);
  const result = await gateway().resourcePreview({ artifactId: "doc / ? &" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.pathname, "/v1/resource-preview");
  assert.deepEqual([...calls[0].url.searchParams], [["artifact_id", "doc / ? &"]]);
  assert.deepEqual(result, documentPreview);
});

test("file preview band changes preserve the exact path and send only one source selector", async () => {
  const calls = respond(documentPreview);
  await gateway().resourcePreview("/science folder/a&b.bsq", 2);
  assert.deepEqual([...calls[0].url.searchParams], [["path", "/science folder/a&b.bsq"], ["band", "2"]]);
});

test("invalid source or band fails before any request", async () => {
  const calls = respond(documentPreview), client = gateway();
  for (const source of ["", "   ", { artifactId: "" }]) await assert.rejects(client.resourcePreview(source), /Select a file/);
  for (const band of [-1, 0.5, NaN, Infinity]) await assert.rejects(client.resourcePreview({ artifactId: "doc-1" }, band), /whole number/);
  assert.equal(calls.length, 0);
});

test("a forbidden artifact preview remains a refusal and does not fall back to downloading it", async () => {
  const calls = respond({ code: "forbidden", message: "Artifact is outside this workspace." }, 403);
  await assert.rejects(gateway().resourcePreview({ artifactId: "doc-1" }), error => {
    assert.equal(error.status, 403);
    assert.equal(error.code, "forbidden");
    return true;
  });
  assert.equal(calls.length, 1);
});

test("malformed scientific samples are rejected by the real client decoder", async () => {
  respond({ ...documentPreview, preview: { kind: "raster", format: "ENVI", width: 2, height: 2, source_width: 2, source_height: 2, bands: 1, band: 0, values: [1, 2, 3], wavelength: null } });
  await assert.rejects(gateway().resourcePreview("/science/band.bip"), /dimensions do not match/);
});

/*
 * A SEG-Y chip's preview read "This resource preview format is not supported" while the daemon had
 * answered with the line's header: the client's decoder knew documents, meshes and rasters only.
 */
test("a scientific preview passes the client decoder with its facts, and malformed facts do not", async () => {
  const scientific = { kind: "scientific", format: "SEG-Y", text: "A SEG-Y seismic volume: 1500 samples per trace at 4000 µs.", facts: { samples_per_trace: 1500, sample_format: "IBM float" } };
  respond({ ...documentPreview, preview: scientific, limits: ["The traces themselves were not read."] });
  const result = await gateway().resourcePreview("/data/line-12.sgy");
  assert.deepEqual(result.preview, scientific);
  assert.deepEqual(result.limits, ["The traces themselves were not read."]);
  respond({ ...documentPreview, preview: { ...scientific, facts: { ok: true } } });
  await assert.rejects(gateway().resourcePreview("/data/line-12.sgy"), /Invalid preview facts/);
  respond({ ...documentPreview, preview: { ...scientific, facts: [1, 2] } });
  await assert.rejects(gateway().resourcePreview("/data/line-12.sgy"), /Invalid/);
});
