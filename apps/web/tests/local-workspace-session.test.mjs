import assert from "node:assert/strict";
import test from "node:test";
import { localWorkspaceSessionURL } from "../dist/src/local-workspace-session.js";

test("local session metadata never routes credentials to a remote or substituted host", () => {
  assert.equal(localWorkspaceSessionURL("/__imbra/workspace/", "http://localhost:8099/local.html"), "http://localhost:8099/__imbra/workspace/");
  for (const [meta, page] of [
    [undefined, "http://localhost:8099/local.html"],
    ["https://other.example/", "http://localhost:8099/local.html"],
    ["/__imbra/workspace/", "https://example.com/local.html"],
    ["/__imbra/workspace/", "http://localhost.example.com/local.html"],
    ["/__imbra/workspace/", "tauri://localhost/local.html"],
  ]) assert.equal(localWorkspaceSessionURL(meta, page), null);
});
