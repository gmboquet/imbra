import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { WorkspaceGateway } from "../dist/src/workspace-gateway.js";

const fixtures = JSON.parse(readFileSync(new URL("../../../contracts/upstream/imbra/v1/fixtures/workspace/roundtrip.json", import.meta.url), "utf8"));
const response = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

test("transport binds credentials to the chosen origin, encodes paging, and validates responses", async () => {
  let request;
  const gateway = new WorkspaceGateway("https://workspace.example/base", () => "test-token", async (url, init) => {
    request = { url: url.toString(), init }; return response(fixtures.project_list);
  });
  assert.deepEqual(await gateway.projects("project:a"), fixtures.project_list);
  assert.equal(request.url, "https://workspace.example/base/v1/projects?limit=50&after=project%3Aa");
  assert.equal(request.init.headers.authorization, "Bearer test-token");
  assert.equal(request.init.credentials, "omit");
  assert.equal(request.init.redirect, "error");
  assert.equal(request.init.referrerPolicy, "no-referrer");
});

test("create retries keep the same id and extensions without transparent mutation retries", async () => {
  const bodies = [];
  const gateway = new WorkspaceGateway("http://127.0.0.1:8733", () => "test-token", async (_, init) => {
    bodies.push(init.body); return response(fixtures.project_detail);
  });
  await gateway.create(fixtures.project_create);
  await gateway.create(fixtures.project_create);
  assert.equal(bodies[0], bodies[1]);
  assert.deepEqual(JSON.parse(bodies[0]).extensions, fixtures.project_create.extensions);
});

test("bad versions, duplicate keys, service conflicts, and oversized pages are rejected", async () => {
  const cases = [
    () => response({ ...fixtures.project_list, schema_version: "3.0.0" }),
    () => new Response('{"schema_version":"1.0.0","schema_version":"1.0.0"}'),
    () => response({ error: { code: "revision_conflict", message: "Reload before editing." } }, 409),
    () => new Response(new Uint8Array(8 * 1024 * 1024 + 1)),
  ];
  for (const produce of cases) {
    const gateway = new WorkspaceGateway("https://workspace.example", () => "test-token", async () => produce());
    await assert.rejects(gateway.projects());
  }
});

test("credentials are never sent to insecure remote URLs and missing credentials make no request", async () => {
  for (const url of ["http://remote.example", "https://user:pass@workspace.example", "https://workspace.example/?token=secret", "file:///tmp/server"]) {
    assert.throws(() => new WorkspaceGateway(url, () => "test-token"));
  }
  let calls = 0;
  const gateway = new WorkspaceGateway("https://workspace.example", () => null, async () => { calls++; return response(fixtures.project_list); });
  await assert.rejects(gateway.projects(), error => error.status === 401);
  assert.equal(calls, 0);
});

test("timeout aborts the request and leaves mutation recovery explicit", async () => {
  const gateway = new WorkspaceGateway("https://workspace.example", () => "test-token", (_, init) => new Promise((_, reject) => {
    init.signal.addEventListener("abort", () => reject(new Error("aborted")));
  }), 5);
  await assert.rejects(gateway.projects(), /did not respond in time/);
});

test("program admission binds a saved revision and stable request before transport", async () => {
  const calls = [];
  const gateway = new WorkspaceGateway("https://workspace.example", () => "test-token", async (url, init) => {
    calls.push({ url: url.toString(), body: init.body }); return response(fixtures.program_result);
  });
  await gateway.admitPrograms("p", fixtures.program_request);
  await gateway.admitPrograms("p", fixtures.program_request);
  assert.equal(calls[0].body, calls[1].body);
  assert.deepEqual(JSON.parse(calls[0].body).extensions, fixtures.program_request.extensions);
  assert.deepEqual(await gateway.programBindings("p", 1), fixtures.program_result);
  assert.equal(calls[2].url, "https://workspace.example/v1/projects/p/programs?revision=1");
  assert.throws(() => gateway.programBindings("p", 0), /saved plan revision/);
  assert.throws(() => gateway.admitPrograms("p", { ...fixtures.program_request, plan_revision: 0 }));
  assert.equal(calls.length, 3);
});

test("result reads send only a project task and receipt slot, never an arbitrary artifact path", async () => {
  const calls = [];
  const gateway = new WorkspaceGateway("https://workspace.example", () => "test-token", async (url, init) => {
    calls.push({ url: url.toString(), body: JSON.parse(init.body) });
    return response(url.pathname.endsWith("result-preview") ? fixtures.result_preview : fixtures.task_result);
  });
  assert.deepEqual(await gateway.result("p", fixtures.result_request.task), fixtures.task_result);
  assert.deepEqual(await gateway.resultPreview("p", fixtures.result_request.task, "output"), fixtures.result_preview);
  assert.deepEqual(calls[1].body, fixtures.result_preview_request);
  assert.throws(() => gateway.resultPreview("p", "p/task", "output", -1));
  assert.equal(calls.length, 2);
});

test("human completion retries retain the exact attestation and cannot supply an actor", async () => {
  const calls = [];
  const gateway = new WorkspaceGateway("https://workspace.example", () => "test-token", async (url, init) => {
    calls.push({ url: url.toString(), body: init.body });
    return response(init.method === "GET" ? fixtures.human_task_page : fixtures.human_completion);
  });
  await gateway.completeHumanTask("p", fixtures.human_completion_request);
  await gateway.completeHumanTask("p", fixtures.human_completion_request);
  assert.equal(calls[0].body, calls[1].body);
  assert.deepEqual(await gateway.humanTasks("p", 1, 50), fixtures.human_task_page);
  assert.equal(calls[2].url, "https://workspace.example/v1/projects/p/human-tasks?revision=1&after=50&limit=50");
  assert.throws(() => gateway.completeHumanTask("p", { ...fixtures.human_completion_request, actor: "forged-human" }));
  assert.throws(() => gateway.humanTasks("p", 0));
  assert.equal(calls.length, 3);
});
