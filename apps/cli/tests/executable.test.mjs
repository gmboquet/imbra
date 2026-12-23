import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

const cli = fileURLToPath(new URL("../bin/imbra.mjs", import.meta.url));
const run = (args, env = {}) => spawnSync(process.execPath, [cli, ...args], {
  input: "", env, timeout: 5_000, encoding: "utf8",
});

test("the executable offers help and rejects ambiguous pairing flags without connecting", () => {
  const help = run(["--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /pairing-offer \[--allow-observations\]/);
  assert.equal(run(["pairing-offer", "--allow-observations", "false"]).status, 64);
  assert.equal(run(["pair", "--code", "123456"]).status, 64);
  assert.equal(run(["submit", "--scope"]).status, 64);
});

test("the executable refuses credentials on HTTP and disabled TLS verification", () => {
  const token = "private-test-token";
  for (const env of [
    { IMBRA_GATEWAY_TOKEN: token },
    { IMBRA_GATEWAY: "http://example.test", IMBRA_GATEWAY_TOKEN: token },
    { IMBRA_GATEWAY: "https://gateway.example.test", NODE_TLS_REJECT_UNAUTHORIZED: "0" },
  ]) {
    const res = run(["whoami"], env);
    assert.equal(res.status, 64, res.stderr);
    assert.equal(res.stdout, "");
    assert.ok(!res.stderr.includes(token));
  }
  const missing = run(["whoami"], { IMBRA_GATEWAY: "https://gateway.example.test" });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /IMBRA_GATEWAY_TOKEN/);
});
