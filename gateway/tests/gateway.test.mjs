import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { verifyContracts } from "../core/dist/contracts/manifest.js";
import { loadConfig } from "../core/dist/config.js";
import { defaultHistorySources } from "../core/dist/agent/harness-history.js";

const launcher = fileURLToPath(new URL("../start.mjs", import.meta.url));

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "imbra-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, env: { HOME: dir, PATH: process.env.PATH, OLLAMA_HOST: "http://127.0.0.1:1" } };
}

test("gateway verifies its own contracts and rejects unsafe listeners and stores", async t => {
  assert.deepEqual(verifyContracts(), []);
  const { dir, env } = await sandbox(t);
  const run = (...args) => spawnSync(process.execPath, [launcher, "--workspace", dir, ...args], {
    encoding: "utf8", env, cwd: dir, timeout: 4000,
  });
  assert.match(run("--host", "0.0.0.0").stderr, /require.*tls/i);
  assert.match(run("--tls-cert", "cert.pem").stderr, /supply both/i);
  await symlink(dir, join(dir, ".imbra-gateway"), "dir");
  assert.match(run().stderr, /real directory/);
});

test("ambient provider keys and other applications' histories are ignored by default", async t => {
  const { dir } = await sandbox(t);
  for (const [key, value] of Object.entries({
    HOME: dir, OPENAI_API_KEY: "synthetic", IMBRA_GATEWAY_ENV_PROVIDERS: "", IMBRA_GATEWAY_HISTORY: "",
  })) {
    const old = process.env[key];
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
    process.env[key] = value;
  }
  assert.deepEqual(defaultHistorySources(), []);
  assert.deepEqual(loadConfig(dir).providers.map(p => p.id), ["ollama"]);
});

test("standalone gateway serves clients, checks authority, runs science and honors the selected model", {
  timeout: 50000,
}, async t => {
  const { dir, env } = await sandbox(t);
  const models = [];
  const runtime = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.url === "/v1/chat/completions") {
      models.push(JSON.parse(body).model);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end('data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"42"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
      return;
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({
      models: [{ name: "other" }, { name: "selected" }], capabilities: ["tools", "completion"], data: [],
    }));
  });
  runtime.listen(0, "127.0.0.1");
  await once(runtime, "listening");
  t.after(() => { runtime.closeAllConnections(); runtime.close(); });
  env.OLLAMA_HOST = "http://127.0.0.1:" + runtime.address().port;
  await mkdir(join(dir, "field"));
  await writeFile(join(dir, "field", "private.txt"), "synthetic");
  const child = spawn(process.execPath, [launcher, "--workspace", "field", "--port", "0", "--model", "selected"], {
    cwd: dir, env, stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) { child.kill("SIGTERM"); await once(child, "close"); }
  });
  let base;
  for await (const line of createInterface({ input: child.stdout })) {
    base = line.match(/listening on (http:\/\/127\.0\.0\.1:\d+)\//)?.[1];
    if (base) break;
  }
  assert.ok(base);
  const get = (path, headers = {}) => fetch(base + path, { headers });
  const post = (path, body) => fetch(base + path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  assert.equal((await get("/health")).status, 200);
  assert.equal((await get("/private.txt")).status, 404);
  for (const origin of ["tauri://localhost", "http://tauri.localhost", "http://127.0.0.1:5731", base]) {
    const reply = await get("/v1/workbench", { origin });
    assert.equal(reply.status, 200);
    assert.equal(reply.headers.get("access-control-allow-origin"), origin);
    assert.ok((await reply.json()).session.authority.writable_scopes.length);
  }
  for (const origin of ["null", "https://example.test", "http://localhost:4000"]) {
    const reply = await get("/v1/workbench", { origin });
    assert.equal(reply.status, 403);
    assert.equal(reply.headers.get("access-control-allow-origin"), null);
  }
  assert.equal((await get("/v1/workbench", { authorization: "Bearer revoked" })).status, 401);
  const untrusted = request(base + "/v1/workbench", { headers: { host: "example.test" } });
  untrusted.end();
  const [response] = await once(untrusted, "response");
  assert.equal(response.statusCode, 403);
  response.resume();
  const prior = { value: 2, sigma: 1 };
  const a = await post("/v1/inversion/assimilate", { prior, observation: { value: 4, sigma: 1 } });
  assert.equal(a.status, 200);
  const { state } = await a.json();
  assert.equal(state.value, 3);
  assert.ok(Math.abs(state.sigma - Math.SQRT1_2) < 1e-10);
  const bad = await post("/v1/inversion/assimilate", { prior, observation: { value: 4, sigma: 0 } });
  assert.equal(bad.status, 422);
  const cli = spawn(process.execPath, ["--test", "apps/cli/tests/live.mjs"], {
    env: { ...env, IMBRA_GATEWAY: base }, stdio: ["ignore", "pipe", "pipe"], timeout: 30000,
  });
  let output = "";
  cli.stdout.on("data", b => output += b);
  cli.stderr.on("data", b => output += b);
  const [status] = await once(cli, "close");
  assert.equal(status, 0, output);
  assert.ok(models.length >= 1);
  assert.ok(models.every(id => id === "selected"));
});

test("local seismic metadata works without any remote inference endpoint", async () => {
  const { analyzeSeismic } = await import("../core/dist/gateway/seismic-analysis.js");
  const host = { signal: new AbortController().signal, endpoint: "", allowRemote: true,
    fetcher: () => assert.fail("Unexpected upload") };
  const volume = { name: "test.npy", shape: [2, 3, 4], bytes: 96, format: "npy" };
  assert.match(await analyzeSeismic(volume, [], host), /Metadata only/);
  await assert.rejects(analyzeSeismic(volume, ["fault"], host), /SEISCODE_BASE_URL/);
  await assert.rejects(analyzeSeismic(volume, ["fault"], { ...host, endpoint: "http://example.test" }), /HTTPS/);
});

test("simultaneous device updates preserve both revocations and new grants", async t => {
  const { createFileDeviceStore } = await import("@imbra/gateway-core");
  const { dir } = await sandbox(t);
  const devices = createFileDeviceStore(dir);
  await devices.put({ deviceId: "first" });
  await Promise.all([devices.revoke("first", new Date()), devices.put({ deviceId: "second" })]);
  const all = await devices.list();
  assert.ok(all.find(row => row.deviceId === "first").revokedAt);
  assert.ok(all.some(row => row.deviceId === "second"));
});

test("a Zstandard TIFF requires codec support only when previewed", async t => {
  const { previewResource } = await import("../core/dist/gateway/resource-preview.js");
  const { default: zlib } = await import("node:zlib");
  const { dir } = await sandbox(t);
  // A little-endian TIFF with one grayscale pixel (42) in a single Zstandard frame.
  const frame = Buffer.from("28b52ffd20010900002a", "hex");
  const entries = [[256, 1], [257, 1], [258, 8], [259, 50000], [262, 1],
    [273, 0], [277, 1], [278, 1], [279, frame.length]];
  const header = Buffer.alloc(14 + 12 * entries.length);
  header.write("II");
  header.writeUInt16LE(42, 2);
  header.writeUInt32LE(8, 4);
  header.writeUInt16LE(entries.length, 8);
  entries.forEach(([tag, value], i) => {
    const pos = 10 + 12 * i;
    header.writeUInt16LE(tag, pos);
    header.writeUInt16LE(tag === 273 ? 4 : 3, pos + 2);
    header.writeUInt32LE(1, pos + 4);
    header.writeUInt32LE(tag === 273 ? header.length : value, pos + 8);
  });
  await writeFile(join(dir, "pixel.tif"), Buffer.concat([header, frame]));
  const result = previewResource({ cwd: dir, path: "pixel.tif" });
  if (typeof zlib.zstdDecompressSync === "function") {
    assert.deepEqual((await result).preview.values, [42]);
  } else {
    await assert.rejects(result, { code: "unsupported", message: /Zstandard/ });
  }
});
