import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { HttpCLIClient } from "../dist/src/client.js";

const origin = "http://127.0.0.1:8732";
const session = {
  schema_version: "1.0.0", session_id: "s", principal_id: "user:x",
  created_at: "2026-01-01T00:00:00Z", expires_at: "2099-01-01T00:00:00Z",
  authority: {
    principals: ["user:x"], readable_scopes: ["workspace:x"], writable_scopes: ["workspace:x"],
    allowed_effects: ["pure", "read", "write"], approvals: [],
  },
  event_cursor: null, extensions: {},
};
const result = {
  schema_version: "1.0.0", problem_id: "p", status: "satisfied", output: null,
  evidence: [], limitations: [], unresolved: [], run_id: "r",
};
const gateway = (t, handler) => t.mock.method(globalThis, "fetch", async (url, options) => {
  assert.equal(options.redirect, "error");
  assert.ok(options.signal instanceof AbortSignal);
  return handler(url, options);
});

test("loopback uses the workbench, paged events, typed commands and explicit decisions without credentials", async t => {
  const calls = [];
  const body = { command_id: "c", state: "applied", revision: 1 };
  const decision = { approval_id: "a:1", decision_id: "d", state: "denied" };
  gateway(t, (url, options) => {
    assert.equal(url.origin, origin);
    assert.equal(options.headers.has("Authorization"), false);
    calls.push([options.method ?? "GET", url.pathname + url.search]);
    if (url.pathname === "/v1/events") return Response.json({
      schema_version: "1.0.0", events: [], next_cursor: "cur:2", has_more: false,
    });
    if (url.pathname === "/v1/commands") {
      assert.equal(JSON.parse(options.body).command_type, "run.stop");
      return Response.json(body, { status: 202 });
    }
    if (url.pathname.endsWith("/decisions")) {
      assert.deepEqual(JSON.parse(options.body), decision);
      return Response.json(decision);
    }
    return Response.json({ session, result, approvals: [] });
  });
  const client = new HttpCLIClient({ baseURL: "http://localhost:8732/", token: async () => assert.fail("HTTP requested a token") });
  assert.deepEqual(await client.session(), session);
  assert.equal((await client.events("a?+&b")).next_cursor, "cur:2");
  assert.deepEqual(await client.result("p"), result);
  assert.deepEqual(await client.command({ command_id: "c", command_type: "run.stop" }), body);
  assert.deepEqual(await client.approvals(), []);
  assert.deepEqual(await client.approval(decision), decision);
  assert.deepEqual(calls, [
    ["GET", "/v1/workbench"], ["GET", "/v1/events?cursor=a%3F%2B%26b"],
    ["GET", "/v1/workbench"], ["POST", "/v1/commands"], ["GET", "/v1/workbench"],
    ["POST", "/v1/approvals/a%3A1/decisions"],
  ]);
  await assert.rejects(client.result("other"), { code: "result_not_here" });
});

test("the device code originates on loopback and is redeemed once over HTTPS without bearer headers", async t => {
  const remote = "https://gateway.example.test";
  const offer = { code: "123456", expires_at: "2099-01-01T00:00:00Z" };
  const issued = "test-device-token";
  const scopes = [];
  const calls = gateway(t, (url, options) => {
    if (url.pathname === "/v1/devices/pairing-offers") {
      assert.equal(url.origin, origin);
      assert.equal(options.method, "POST");
      scopes.push(JSON.parse(options.body));
      return Response.json(scopes.at(-1).allow_observations ? { ...offer, observation_scope: "workspace:x" } : offer);
    }
    assert.equal(url.origin, remote);
    if (url.pathname === "/v1/devices") {
      assert.equal(options.method, "POST");
      assert.equal(options.headers.has("Authorization"), false);
      assert.deepEqual(JSON.parse(options.body), { code: offer.code, label: "terminal" });
      return Response.json({ token: issued });
    }
    assert.equal(url.pathname, "/v1/workbench");
    assert.equal(options.headers.get("Authorization"), "Bearer " + issued);
    return Response.json({ session });
  });
  const local = new HttpCLIClient({ baseURL: origin });
  assert.deepEqual(await local.pairingOffer(), offer);
  assert.deepEqual(await local.pairingOffer(true), { ...offer, observation_scope: "workspace:x" });
  assert.deepEqual(scopes, [{}, { allow_observations: true }]);
  await assert.rejects(local.pair(offer.code, "terminal"), /requires HTTPS/);
  const client = new HttpCLIClient({ baseURL: remote, token: async () => issued });
  await assert.rejects(client.pairingOffer(), /gateway machine/);
  assert.equal(await client.pair(offer.code, "terminal"), issued);
  assert.deepEqual(await client.session(), session);
  await assert.rejects(new HttpCLIClient({ baseURL: remote }).session(), /IMBRA_GATEWAY_TOKEN/);
  assert.equal(calls.mock.callCount(), 4);
});

test("unsafe origins, identifiers, malformed credentials and forged receipts fail closed", async t => {
  for (const baseURL of ["http://gateway.example.test", "http://127.1", "http://127.0.0.1.example.test",
    "http://localhost:0", "https://test@localhost", "https://example.test/foo", "https://example.test?",
    "https://example.test#fragment", "https://localhost/../", "file:///tmp"]) {
    assert.throws(() => new HttpCLIClient({ baseURL }));
  }
  assert.doesNotThrow(() => new HttpCLIClient({ baseURL: "http://[::1]:8732" }));
  const client = new HttpCLIClient({ baseURL: origin });
  const calls = gateway(t, () => Response.json({ command_id: "different", state: "applied", revision: 3 }));
  for (const id of ["..", ".", "a/b", "a\\b", ""]) await assert.rejects(client.artifact(id), /identifier/);
  await assert.rejects(new HttpCLIClient({
    baseURL: "https://gateway.example.test", token: async () => "unsafe\r\nvalue",
  }).session(), /token/);
  await assert.rejects(client.command({ command_id: "c" }), /receipt/);
  await assert.rejects(client.approval({ approval_id: "a", decision_id: "d", state: "approved" }), /confirm/);
  assert.equal(calls.mock.callCount(), 2);
});

test("artifact payloads are bounded, digested as bytes and decoded only for text and JSON", async t => {
  const client = new HttpCLIClient({ baseURL: origin });
  const value = "A measurement\n";
  const digest = createHash("sha256").update(value).digest("hex");
  gateway(t, url => {
    if (url.pathname.endsWith("/binary")) return new Response(new Uint8Array([255, 0]));
    if (url.pathname.endsWith("/large")) return new Response("x", { headers: { "Content-Length": "9000000" } });
    if (url.pathname.endsWith("/chunked")) return new Response(new Uint8Array(8 * 1024 * 1024 + 1));
    if (url.pathname.endsWith("/malformed")) return new Response(new Uint8Array([255]), { headers: { "content-type": "text/plain" } });
    if (url.pathname.endsWith("/answer")) return Response.json({ answer: 42 });
    assert.equal(url.pathname, "/v1/artifacts/note%3A1");
    return new Response(value);
  });
  assert.equal((await client.artifact("note:1", digest)).text, value);
  assert.equal((await client.artifact("answer")).text, '{"answer":42}');
  await assert.rejects(client.artifact("note:1", "a".repeat(64)), /mismatch/);
  assert.equal((await client.artifact("binary")).text, null);
  await assert.rejects(client.artifact("large"), /exceeds/);
  await assert.rejects(client.artifact("chunked"), /exceeds/);
  await assert.rejects(client.artifact("malformed"), /UTF-8/);
});

test("malformed responses and gateway errors do not echo request secrets", async t => {
  const client = new HttpCLIClient({ baseURL: origin });
  gateway(t, url => url.pathname.endsWith("/events")
    ? new Response("{", { headers: { "content-type": "application/json" } })
    : Response.json({ code: "not_found", message: "sensitive" }, { status: 404 }));
  await assert.rejects(client.events(null), /Invalid gateway JSON/);
  await assert.rejects(client.session(), { status: 404, message: "Gateway returned HTTP 404 (not_found)." });
});
