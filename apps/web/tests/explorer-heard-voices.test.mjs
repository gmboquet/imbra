import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

const { FakeElement } = installFakeDOM();

const { mountKnowledgeExplorer } = await import("../dist/src/panel-explorer.js");
const { claimsToItems, peopleToItems, resolveLinks, withMentions } = await import("../dist/src/knowledge-explorer.js");

const every = (node) => [node, ...(node.children ?? []).flatMap(every)];
const text = (node) => every(node).map((n) => n.textContent ?? "").join(" ");
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/*
 * Found on 2026-10-01: the release reads meetings from folders and offers no recording, and recording was the
 * only way a voice was ever enrolled, so a transcript's "Speaker 2" could never become anybody.
 */
test("a recording shows who is speaking, a stretch of each voice, and names one as a person", async () => {
  const root = new FakeElement("div");
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => { try { return find(selector); } catch { return null; } };
  const items = resolveLinks(withMentions([
    ...claimsToItems([{ claim_id: "t1", statement: "Speaker 1: Morning.\nSpeaker 2: I will book the jetting crew.", evidence_ids: [],
      modality: "audio", source_path: "/meetings/standup.wav" }]),
    ...peopleToItems([{ id: "lee", name: "Lee" }, { id: "dana", name: "Dana" }]),
  ]));
  let voices = { path: "/meetings/standup.wav", voices: [
    { label: "Speaker 1", turns: 4, speakingMs: 45_000, sample: { startMs: 0, endMs: 1500 }, person: null },
    { label: "Speaker 2", turns: 5, speakingMs: 60_000, sample: { startMs: 1500, endMs: 4000 }, person: null },
  ] };
  const named = [];
  const said = [];
  const handle = mountKnowledgeExplorer(root, {
    items: () => items, artifactHref: () => null, onDrop() {}, onOpenConversation() {},
    announce: (message) => said.push(message),
    mediaHref: () => "/media",
    voice: {
      samples: async () => ({ samples: [], because: "" }),
      clipUrl: (path, start, end) => `/clip?${path}&${start}-${end}`,
      verify: async () => ({ verified: false, because: "" }),
      heard: async (path) => (path === voices.path ? voices : null),
      name: async (personId, path, label) => {
        named.push([personId, path, label]);
        voices = { ...voices, voices: voices.voices.map((v) => v.label === label ? { ...v, person: { personId, displayName: "Lee", by: "person" } } : v) };
        return { renaming: 1 };
      },
    },
  });
  every(every(root).find((n) => n.dataset?.id === "t1")).find((n) => n.className === "kx-open").dispatch("click");
  await settle();
  const section = () => every(root).find((n) => n.className === "kx-heard");
  assert.ok(section(), "the voices are shown under the recording");
  assert.match(text(section()), /Who is speaking/);
  assert.match(text(section()), /Speaker 1\s+· not recognised/);
  const players = every(section()).filter((n) => n.tagName === "audio");
  assert.deepEqual(players.map((p) => p.src), ["/clip?/meetings/standup.wav&0-1500", "/clip?/meetings/standup.wav&1500-4000"],
    "each voice's own stretch, to listen to before naming it");

  const second = every(section()).filter((n) => n.className === "kx-heard-voice")[1];
  const choice = every(second).find((n) => n.tagName === "select");
  choice.value = "lee";
  every(second).find((n) => n.tagName === "button").dispatch("click");
  await settle(); await settle();
  assert.deepEqual(named, [["lee", "/meetings/standup.wav", "Speaker 2"]]);
  assert.match(said.at(-1), /Speaker 2 is Lee\. The recordings they speak in are being read again/);
  assert.match(text(section()), /Speaker 2\s+· Lee, named by you/, "and the voice is shown as theirs, as said");
  const named2 = every(section()).filter((n) => n.className === "kx-heard-voice")[1];
  assert.equal(every(named2).find((n) => n.tagName === "button").hidden, true, "with nothing to change, nothing to press");
  handle.destroy();
});

test("a recording heard before its voices were kept offers to hear it again, and shows them once it has", async () => {
  const root = new FakeElement("div");
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => { try { return find(selector); } catch { return null; } };
  const items = resolveLinks(withMentions([
    ...claimsToItems([{ claim_id: "t1", statement: "Speaker 1: Morning.", evidence_ids: [], modality: "audio", source_path: "/meetings/old.wav" }]),
    ...peopleToItems([{ id: "lee", name: "Lee" }]),
  ]));
  let kept = null;
  let finish;
  const asked = [];
  const said = [];
  const handle = mountKnowledgeExplorer(root, {
    items: () => items, artifactHref: () => null, onDrop() {}, onOpenConversation() {},
    announce: (message) => said.push(message),
    mediaHref: () => "/media",
    voice: {
      samples: async () => ({ samples: [], because: "" }),
      clipUrl: () => "/clip",
      verify: async () => ({ verified: false, because: "" }),
      heard: async () => kept,
      name: async () => ({ renaming: 0 }),
      hearAgain: (path) => { asked.push(path); return new Promise((resolve) => { finish = resolve; }); },
    },
  });
  every(every(root).find((n) => n.dataset?.id === "t1")).find((n) => n.className === "kx-open").dispatch("click");
  await settle();
  const section = () => every(root).find((n) => n.className === "kx-heard");
  assert.match(text(section()), /have not been told apart yet/);
  every(section()).find((n) => n.tagName === "button" && n.textContent === "Tell the voices apart").dispatch("click");
  assert.deepEqual(asked, ["/meetings/old.wav"]);
  assert.match(said.at(-1), /Hearing old\.wav again to tell its voices apart/);
  assert.ok(!every(section()).some((n) => n.tagName === "button"), "asked once, not again while it is heard");
  kept = { path: "/meetings/old.wav", voices: [{ label: "Speaker 1", turns: 1, speakingMs: 900, sample: { startMs: 0, endMs: 900 }, person: null }] };
  finish();
  await settle(); await settle(); await settle();
  assert.match(text(section()), /Speaker 1\s+· not recognised/, "and its voices are shown once it has been heard");
  handle.destroy();
});

test("a voice can be named as somebody new, typed where the voice is", async () => {
  const root = new FakeElement("div");
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => { try { return find(selector); } catch { return null; } };
  const items = resolveLinks(withMentions(claimsToItems([
    { claim_id: "t1", statement: "Speaker 1: Morning.", evidence_ids: [], modality: "audio", source_path: "/meetings/standup.wav" },
  ])));
  const added = [];
  const named = [];
  const handle = mountKnowledgeExplorer(root, {
    items: () => items, artifactHref: () => null, onDrop() {}, onOpenConversation() {}, announce() {},
    mediaHref: () => "/media",
    voice: {
      samples: async () => ({ samples: [], because: "" }),
      clipUrl: () => "/clip",
      verify: async () => ({ verified: false, because: "" }),
      heard: async () => ({ path: "/meetings/standup.wav", voices: [{ label: "Speaker 1", turns: 1, speakingMs: 900, sample: { startMs: 0, endMs: 900 }, person: null }] }),
      name: async (personId, path, label) => { named.push([personId, path, label]); return { renaming: 1 }; },
      addPerson: async (name) => { added.push(name); return "priya-1a2b3c"; },
    },
  });
  every(every(root).find((n) => n.dataset?.id === "t1")).find((n) => n.className === "kx-open").dispatch("click");
  await settle();
  const row = every(root).find((n) => n.className === "kx-heard-voice");
  assert.doesNotMatch(text(root), /Add the people you work with/, "nobody in People is no reason to leave");
  const choice = every(row).find((n) => n.tagName === "select");
  const typed = every(row).find((n) => n.tagName === "input");
  assert.equal(typed.hidden, true, "the name box waits until somebody new is chosen");
  choice.value = "+someone-new";
  choice.dispatch("change");
  assert.equal(typed.hidden, false);
  typed.value = "  Priya ";
  every(row).find((n) => n.tagName === "button").dispatch("click");
  await settle(); await settle();
  assert.deepEqual(added, ["Priya"]);
  assert.deepEqual(named, [["priya-1a2b3c", "/meetings/standup.wav", "Speaker 1"]]);
  handle.destroy();
});

// Found on 2026-10-01: a real stand-up was told apart as 31 voices, 17 of them fragments under ten seconds.
test("brief voices are listed behind one line, and a brief one recognised as somebody is not hidden", async () => {
  const root = new FakeElement("div");
  const find = root.querySelector.bind(root);
  root.querySelector = (selector) => { try { return find(selector); } catch { return null; } };
  const items = resolveLinks(withMentions([
    ...claimsToItems([{ claim_id: "t1", statement: "Speaker 1: Morning.", evidence_ids: [], modality: "audio", source_path: "/meetings/standup.mp3" }]),
    ...peopleToItems([{ id: "lee", name: "Lee" }]),
  ]));
  const voice = (label, speakingMs, person = null) => ({ label, turns: 3, speakingMs, sample: { startMs: 0, endMs: 1000 }, person });
  const handle = mountKnowledgeExplorer(root, {
    items: () => items, artifactHref: () => null, onDrop() {}, onOpenConversation() {}, announce() {}, mediaHref: () => "/media",
    voice: {
      samples: async () => ({ samples: [], because: "" }), clipUrl: () => "/clip", verify: async () => ({ verified: false, because: "" }),
      heard: async () => ({ path: "/meetings/standup.mp3", voices: [
        voice("Speaker 1", 240_000), voice("Speaker 2", 3_000), voice("Speaker 3", 180_000), voice("Speaker 4", 1_500),
        voice("Speaker 5", 2_000, { personId: "lee", displayName: "Lee" }),
      ] }),
      name: async () => ({ renaming: 0 }),
    },
  });
  every(every(root).find((n) => n.dataset?.id === "t1")).find((n) => n.className === "kx-open").dispatch("click");
  await settle();
  const section = every(root).find((n) => n.className === "kx-heard");
  const brief = every(section).find((n) => n.className === "kx-heard-brief");
  assert.ok(brief, "the brief voices are behind one line");
  assert.match(text(brief), /2 brief voices, under ten seconds each/);
  const inBrief = every(brief).filter((n) => n.className === "kx-heard-voice").map((n) => every(n).find((m) => m.tagName === "strong").textContent);
  assert.deepEqual(inBrief, ["Speaker 2", "Speaker 4"]);
  const outside = section.children.filter((n) => n.className === "kx-heard-voice").map((n) => every(n).find((m) => m.tagName === "strong").textContent);
  assert.deepEqual(outside, ["Speaker 1", "Speaker 3", "Speaker 5"], "the long ones, and the brief one recognised as Lee");
  handle.destroy();
});
