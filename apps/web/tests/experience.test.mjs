import assert from "node:assert/strict";
import test from "node:test";
import { readExperienceMode, saveExperienceMode } from "../dist/src/experience.js";

test("first use, malformed preference, and unavailable storage use the simple experience", () => {
  assert.equal(readExperienceMode(null), "simple");
  assert.equal(readExperienceMode({ getItem: () => "other" }), "simple");
  assert.equal(readExperienceMode({ getItem: () => { throw new Error("denied"); } }), "simple");
  assert.equal(readExperienceMode({ getItem: () => "expert" }), "expert");
});

test("explicit expert selection persists and refused storage remains a usable session preference", () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  assert.equal(saveExperienceMode(storage, "expert"), true);
  assert.equal(readExperienceMode(storage), "expert");
  assert.equal(saveExperienceMode({ ...storage, setItem: () => { throw new Error("quota"); } }, "simple"), false);
});

test("chat detail defaults to standard, keeps only its three values, and persists", async () => {
  const { readChatDetail, saveChatDetail } = await import("../dist/src/experience.js");
  assert.equal(readChatDetail(null), "standard");
  assert.equal(readChatDetail({ getItem: () => "loud" }), "standard");
  assert.equal(readChatDetail({ getItem: () => "minimal" }), "minimal");
  assert.equal(readChatDetail({ getItem: () => { throw new Error("denied"); } }), "standard");
  const held = new Map();
  assert.equal(saveChatDetail({ getItem: (k) => held.get(k) ?? null, setItem: (k, v) => held.set(k, v) }, "full"), true);
  assert.equal(held.get("imbra.app:chat-detail"), "full");
  assert.equal(saveChatDetail(null, "full"), false);
});
