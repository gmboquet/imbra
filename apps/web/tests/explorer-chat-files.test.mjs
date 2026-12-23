import assert from "node:assert/strict";
import test from "node:test";

import { FROM_CHATS, collapse, sourceSegments, treeFor } from "../dist/src/knowledge-explorer.js";

const item = (id, sourcePath) => ({ id, kind: "claim", label: id, body: null, sourcePath, modality: "text", links: [] });

test("files given in a chat are drawn under one branch by their own names, not the daemon's storage", () => {
  assert.deepEqual(sourceSegments("/Users/me/.mixle-agent/daemon/upload-groups/aaaaaaaaaaaa/L-30.las"), [FROM_CHATS, "L-30.las"]);
  assert.deepEqual(sourceSegments("/Users/me/.mixle-agent/daemon/dropped/9ee547f5/sub/notes.md"), [FROM_CHATS, "sub", "notes.md"]);
  assert.deepEqual(sourceSegments("/Users/me/reports/a.md"), ["Users", "me", "reports", "a.md"], "any other file is drawn where it is");

  const tree = collapse(treeFor([
    item("a", "/Users/me/.mixle-agent/daemon/upload-groups/f009/L-30.las"),
    item("b", "/Users/me/.mixle-agent/daemon/dropped/9ee5/pump-note.wav"),
    item("c", "/Users/me/.mixle-agent/daemon/dropped/9ee5/pump-note.wav"),
  ]));
  const chats = tree.children.find((child) => child.name === FROM_CHATS);
  assert.ok(chats, "one branch for everything given in a chat");
  assert.equal(chats.total, 3);
  assert.deepEqual(chats.children.map((child) => child.name).sort(), ["L-30.las", "pump-note.wav"]);
});
