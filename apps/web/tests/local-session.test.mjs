import test from "node:test";
import assert from "node:assert/strict";
import { validPort, localPort } from "../dist/src/local-session.js";

test("local port changes cannot select a host, path, or privileged port", () => {
  for (const input of [null, "", "00123", "8732@elsewhere", "https://example.com", "9000/", "-1", "0", "1023", "65536", "2e3"]) {
    assert.equal(validPort(input), "8732");
  }
  for (const port of ["1024", "65535", "9010"]) assert.equal(validPort(port), port);
  assert.equal(localPort(), "8732");
});

test("a model suggestion carries only a single settings request and cannot choose a third approval mode", async () => {
  const {suggestApproval} = await import("../dist/src/local-session.js");
  const saved = globalThis.fetch;
  try {
    for (const approval of ["auto","manual","bypass",{command:"run.approval"}]) {
      globalThis.fetch = async (url,init) => {
        assert.equal(url,"http://127.0.0.1:8732/v1/settings/suggest");
        assert.equal(init.credentials,"omit");
        assert.equal(init.redirect,"error");
        assert.deepEqual(JSON.parse(init.body),{text:"review permissions"});
        return Response.json({approval});
      };
      assert.equal(await suggestApproval("review permissions",new AbortController().signal),
        approval === "auto" || approval === "manual" ? approval : "");
    }
  } finally { globalThis.fetch = saved; }
});
