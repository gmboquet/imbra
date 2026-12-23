import assert from "node:assert/strict";
import test from "node:test";
import { HttpGateway } from "../dist/src/http-gateway.js";
import { validateGroupFiles } from "../dist/src/artifact-groups.js";
globalThis.window = { location: { href: "http://127.0.0.1:8099/local.html" } };
const client = () => new HttpGateway({ baseURL: "http://127.0.0.1:8732/" });
const file = (filename, hash = "a") => ({ artifact_id: `drop-${hash.repeat(64)}`, filename, content_sha256: hash.repeat(64), size_bytes: 8 });
const files = [file("survey/cube.hdr"), file("survey/cube.bsq", "b")];
const receipt = (items = files) => ({ schema_version: "1.0.0", group_id: "c".repeat(64), path: "/private/groups/" + "c".repeat(64), status: "staged", files: items.map(item => ({ ...item, revision: 3, path: "/private/groups/" + "c".repeat(64) + "/" + item.filename })) });
function respond(body, status = 200) { const calls = []; globalThis.fetch = async (url, init) => { calls.push({ url: new URL(url), init }); return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }); }; return calls; }
test("completed companions retain exact relative names and immutable identities through staging", async () => {
  const result = receipt([...files].reverse()), calls = respond(result);
  assert.deepEqual(await client().stageArtifactGroup(files), result);
  assert.equal(calls[0].url.pathname, "/v1/artifacts/stage-group"); assert.equal(calls[0].init.method, "POST"); assert.deepEqual(JSON.parse(calls[0].init.body), { files });
});
test("same content under distinct filenames is accepted without conflating those files", async () => {
  const aliases = [file("a.dat"), file("b.dat")]; respond(receipt(aliases)); assert.equal((await client().stageArtifactGroup(aliases)).files.length, 2);
});
test("unsafe, colliding and oversized names fail before any network call", async () => {
  const calls = respond(receipt());
  for (const names of [["../cube.hdr"], ["/cube.hdr"], ["a\\cube.hdr"], [".hidden"], ["A.hdr", "a.hdr"], ["a", "a/b"], ["a/b", "a"]]) await assert.rejects(client().stageArtifactGroup(names.map(name => file(name))));
  for (const value of [[], Array.from({ length: 33 }, (_, i) => file(`${i}.dat`)), [{ ...file("large.dat"), size_bytes: 64 * 1024 * 1024 + 1 }], [1,2,3].map(i => ({ ...file(`${i}.dat`), size_bytes: 64 * 1024 * 1024 }))]) assert.throws(() => validateGroupFiles(value));
  assert.equal(calls.length, 0);
});
test("changed members, repeated names, missing members or unrelated returned paths cannot become previews", async () => {
  for (const mutate of [r => r.files[0].content_sha256 = "f".repeat(64), r => r.files[0].path = "/unrelated/cube.hdr", r => r.files[0].revision = 0, r => r.files.pop(), r => r.files[1] = r.files[0], r => r.path = "/private/../" + r.group_id, r => r.status = "indexed"]) { const reply = receipt(); mutate(reply); respond(reply); await assert.rejects(client().stageArtifactGroup(files), /did not confirm/); }
});
test("stale group refusal reaches the caller without retrying or indexing", async () => {
  const calls = respond({ code: "artifact_group_stale", message: "An upload changed. Upload it again before grouping." }, 409);
  await assert.rejects(client().stageArtifactGroup(files), error => error.code === "artifact_group_stale" && error.status === 409); assert.equal(calls.length, 1);
});
test("blank People names fail before an HTTP mutation", async () => {
  const calls = respond({}); await assert.rejects(client().addPerson({ displayName: "  ", personId: "person-1" }), /Enter a name/); assert.equal(calls.length, 0);
});

test("connection query coverage must confirm a progressing bounded scan and cursor", async () => {
  const value = { schema_version: "1.0.0", connection_id: "local-store", connection_revision: 1, operation: "query", status: "ok", checked_at: "2026-09-14T00:00:00Z", summary: "Partial search", items: [], truncated: true, next_cursor: "next-one", coverage: { scope: "live_file_store", files_scanned: 20, start_index: 0, next_index: 20, total_files: 100, bytes_read: 250, complete: false } };
  const calls = respond(value); const input = { expected_revision: 1, query: "shell", cursor: "previous" }; assert.deepEqual(await client().operateConnection("local-store", "query", input), value); assert.deepEqual(JSON.parse(calls[0].init.body), input);
  for (const mutate of [r => r.next_cursor = null, r => r.coverage.next_index = -1, r => r.coverage.complete = true, r => r.coverage.total_files = 2, r => r.coverage.files_scanned = 10, r => r.next_cursor = 4]) { const broken = structuredClone(value); mutate(broken); respond(broken); await assert.rejects(client().operateConnection("local-store", "query", input), /coverage/); }
});
