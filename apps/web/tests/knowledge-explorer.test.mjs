import assert from "node:assert/strict";
import test from "node:test";

import {
  UNSOURCED, actionsFor, artifactsToItems, claimsToItems, collapse, concentration,
  artifactIdOf, conversationsToItems, describeSelection, exportItems, facetsBy, filterItems,
  modalityOfMedia, treeFor, withMentions,
} from "../dist/src/knowledge-explorer.js";

/*
 * One index over four kinds of thing that are not alike.
 *
 * Most of what is asserted here is the explorer refusing to flatten a real difference: immutable
 * claims must not offer Edit, "nobody looked" must not render as "looked and found none", and items
 * with no source file must not quietly vanish from a view organised by source.
 */

const claim = (over = {}) => ({
  claim_id: "mixle:abc123", statement: "The seabed horizon has 11.9% undefined nodes.",
  state: "asserted", confidence: 0.71, evidence_ids: ["substrate:1"], modality: "text",
  artifact_ref: null, media_type: null, basis: "decoded",
  source_path: "/Users/x/data/penobscot/seabed.hor", recorded_at: "2026-09-10T10:00:00Z", ...over,
});

/* ------------------------------------------------------------------------------------- reading */

test("a claim keeps its statement and gets a one-line label", () => {
  const [item] = claimsToItems([claim()]);
  assert.equal(item.kind, "claim");
  assert.equal(item.body, "The seabed horizon has 11.9% undefined nodes.");
  assert.equal(item.label, "The seabed horizon has 11.9% undefined nodes.");
  assert.equal(item.modality, "text");
  assert.equal(item.basis, "decoded");
});

test("a long statement is cut on a word boundary, and the body keeps all of it", () => {
  const long = "word ".repeat(80).trim();
  const [item] = claimsToItems([claim({ statement: long })]);
  assert.ok(item.label.length <= 121, item.label.length);
  assert.match(item.label, /…$/);
  assert.equal(item.body, long, "the full text must survive for reading and export");
});

test("nobody looked and looked-and-found-none stay different", () => {
  /*
   * The rule the whole system rests on. A claim that was never examined for evidence must not read
   * the same as one that was examined and rests on nothing — the second is a finding, the first is
   * an absence of work.
   */
  assert.equal(claimsToItems([claim({ evidence_ids: undefined })])[0].evidenceIds, null);
  assert.deepEqual(claimsToItems([claim({ evidence_ids: [] })])[0].evidenceIds, []);
});

test("an artifact is labelled as bytes, not given an invented sentence", () => {
  // "the system believes X" and "these bytes exist" are not the same claim, and a label that read
  // like prose would blur them.
  const [item] = artifactsToItems([{ artifact_id: "a1", media_type: "image/png", size_bytes: 2048 }]);
  assert.equal(item.kind, "artifact");
  assert.equal(item.body, null);
  assert.match(item.label, /image\/png · 2\.0 KiB/);
  assert.equal(item.modality, "image");
  assert.equal(item.basis, null, "storing bytes is not a basis for believing anything about them");
});

test("a chat answer stored whole is named as one, not by its media type", () => {
  // Found on 2026-09-30: every answer was "text/plain · 3.1 KiB" under "Not from a file".
  const [item] = artifactsToItems([{ artifact_id: "r1", media_type: "text/plain", size_bytes: 3156, schema_id: "mixle-agent://result/text/1" }]);
  assert.match(item.label, /^An answer's full text · 3\.1 KiB$/);
  assert.equal(item.basis, null, "still bytes that were stored, not a claim");
});

test("a person's name in a claim is an inferred mention of them, whole words only", () => {
  // Found on 2026-09-30: two visit notes naming Dana, and her page said "nothing refers to them yet".
  const [dana] = peopleToItems([{ id: "dana", name: "Dana", aliases: ["D. Ruiz"] }]);
  const claims = claimsToItems([
    { claim_id: "c1", statement: "Dana checked the weir at K-60." },
    { claim_id: "c2", statement: "The weir was checked by D. Ruiz on Friday." },
    { claim_id: "c3", statement: "Danaher Road floods in spring." },
    { claim_id: "c4", statement: "Nobody visited K-62." },
  ]);
  const linked = withMentions([...claims, dana]);
  const mentions = (id) => linked.find((item) => item.id === id).links.filter((link) => link.kind === "mentions");
  assert.deepEqual(mentions("c1").map((link) => [link.targetId, link.confidence]), [["person:dana", "inferred"]]);
  assert.equal(mentions("c2").length, 1, "an alias counts");
  assert.equal(mentions("c3").length, 0, "a name inside another word does not");
  assert.equal(mentions("c4").length, 0);
  assert.equal(withMentions(claims).length, 4, "with nobody to name, nothing changes");
});

test("media types map to the modality a reader groups by", () => {
  assert.equal(modalityOfMedia("image/tiff"), "image");
  assert.equal(modalityOfMedia("application/json"), "structured");
  assert.equal(modalityOfMedia("text/plain"), "text");
  assert.equal(modalityOfMedia("application/octet-stream"), "binary");
});

test("an item with no id is dropped rather than rendered as a blank row", () => {
  assert.deepEqual(claimsToItems([{ statement: "orphan" }]), []);
  assert.deepEqual(artifactsToItems([{ media_type: "text/plain" }]), []);
});

/* -------------------------------------------------------------------------------------- facets */

test("facets name the unset bucket instead of dropping it", () => {
  // A modality facet that omitted the unrecorded ones would report a smaller corpus than exists, and
  // those are usually the ones worth looking at.
  const items = claimsToItems([claim(), claim({ claim_id: "b", modality: undefined })]);
  const found = facetsBy(items, "modality");
  assert.deepEqual(found.map((f) => f.value).sort(), ["not recorded", "text"]);
  assert.equal(found.reduce((n, f) => n + f.count, 0), 2, "every item is counted once");
});

/* ------------------------------------------------------------------- the distortion worth naming */

test("a corpus dominated by one source says so", () => {
  /*
   * The single most distorting property a store like this can have, and it is invisible in a list.
   * The live store is 89% indexed transcripts of one project; a topic or folder view over that
   * describes one source while appearing to describe everything.
   */
  const items = claimsToItems([
    ...Array.from({ length: 9 }, (_, n) => claim({ claim_id: `t${n}`, source_path: "/Users/x/.local-cli/projects/p/a.jsonl" })),
    claim({ claim_id: "other", source_path: "/tmp/topo/map.tif" }),
  ]);
  const found = concentration(items);
  assert.equal(found.share, 0.9);
  assert.match(found.says, /90%/);
  assert.match(found.says, /mostly describe that one place/);
});

test("nothing having a source is stated as that, not as no concentration", () => {
  const found = concentration(claimsToItems([claim({ source_path: undefined })]));
  assert.equal(found.prefix, null);
  assert.match(found.says, /Nothing here records where it came from/);
});

/* ----------------------------------------------------------------------------------- hierarchy */

test("items with no source file get a branch instead of disappearing", () => {
  // A model's own assertion has no file behind it. Omitting those from a source view would report a
  // corpus far smaller than the real one while looking complete.
  const items = claimsToItems([claim(), claim({ claim_id: "b", source_path: undefined })]);
  const root = treeFor(items);
  assert.equal(root.total, 2, "the root count is the whole corpus");
  assert.ok(root.children.some((c) => c.name === UNSOURCED));
});

test("under Not from a file, stored results are one folder and facts stay listed", () => {
  // Found on 2026-09-30: every chat answer stored whole was a row of its own among the facts.
  const items = [
    ...claimsToItems([claim({ claim_id: "remembered", source_path: undefined })]),
    ...artifactsToItems([1, 2, 3].map((i) => ({ artifact_id: `r${i}`, media_type: "text/plain", size_bytes: 100 * i, schema_id: "mixle-agent://result/text/1" }))),
  ];
  const unsourced = treeFor(items).children.find((c) => c.name === UNSOURCED);
  assert.deepEqual(unsourced.items.map((i) => i.id), ["remembered"]);
  assert.deepEqual(unsourced.children.map((c) => [c.name, c.total]), [["Stored results", 3]]);
  assert.equal(unsourced.total, 4);
  // With no facts beside them, the folder is still a folder rather than folded into its parent's name.
  const alone = collapse(treeFor(items.filter((i) => i.kind === "artifact"))).children.find((c) => c.name === UNSOURCED);
  assert.deepEqual(alone.children.map((c) => c.name), ["Stored results"]);
});

test("a chain of single-child folders collapses into one row", () => {
  // Six clicks through folders with one child each spends the pane's whole width on a path nobody
  // is choosing between.
  const items = claimsToItems([claim({ source_path: "/Users/x/.local-cli/projects/only/file.jsonl" })]);
  const root = collapse(treeFor(items));
  assert.equal(root.children.length, 1);
  assert.match(root.children[0].name, /Users\/x\/\.local-cli\/projects\/only\/file\.jsonl/);
  // The root stays a container: folding it into its only child would leave nowhere to hang a second
  // top-level branch, and the shape would change the moment one appeared.
  assert.equal(root.name, "");
  const two = collapse(treeFor(claimsToItems([claim({ claim_id: "a", source_path: "/a/one.txt" }), claim({ claim_id: "b" })])));
  assert.equal(two.children.length, 2, "a sourced branch and the unsourced one");
});

test("folders sort by how much is inside them", () => {
  const items = claimsToItems([
    claim({ claim_id: "a", source_path: "/r/small/one.txt" }),
    claim({ claim_id: "b", source_path: "/r/big/one.txt" }),
    claim({ claim_id: "c", source_path: "/r/big/two.txt" }),
  ]);
  const r = treeFor(items).children[0];
  assert.deepEqual(r.children.map((c) => c.name), ["big", "small"]);
});

/* ------------------------------------------------------------------------------ what you can do */

test("an immutable claim does not offer Edit, and says why", () => {
  /*
   * The reason this is computed rather than a fixed toolbar. The store returns `already_present` for
   * a re-store of an identical fact; there is no verb for mutating one. Offering Edit would fail
   * after the click.
   */
  const actions = actionsFor(claimsToItems([claim()])[0]);
  assert.equal(actions.edit, false);
  assert.equal(actions.delete, false);
  assert.match(actions.because.edit, /supersedes it/);
  assert.match(actions.because.delete, /nothing underneath/);
  assert.equal(actions.export, true, "reading it out is always allowed");
});

test("a conversation is the one thing here that really edits in place", () => {
  const actions = actionsFor(conversationsToItems([{ id: "c1", title: "Penobscot" }])[0]);
  assert.equal(actions.edit, true);
  assert.equal(actions.delete, true);
  assert.deepEqual(actions.because, {});
});

test("an artifact cannot be edited either, for a different reason", () => {
  const actions = actionsFor(artifactsToItems([{ artifact_id: "a1", media_type: "image/png", size_bytes: 10 }])[0]);
  assert.equal(actions.edit, false);
  assert.match(actions.because.edit, /addressed by their hash/);
});

/* -------------------------------------------------------------------------- selecting and export */

test("search looks at the body and the path, not only the visible label", () => {
  const items = claimsToItems([claim({ statement: "a".repeat(400) + " penobscot" })]);
  assert.equal(filterItems(items, "penobscot").length, 1, "matched in the body, past the label cut");
  assert.equal(filterItems(items, "seabed.hor").length, 1, "matched in the path");
  assert.equal(filterItems(items, "nothing-like-this").length, 0);
});

test("every export carries basis and source, not just the words", () => {
  /*
   * The product's argument is that a claim travels with where it came from. An export that dropped
   * that would make a sourced observation and a model's assertion into the same paragraph.
   */
  const items = claimsToItems([claim()]);
  const md = exportItems(items, "markdown");
  assert.match(md, /basis: decoded/);
  assert.match(md, /source: \/Users\/x\/data\/penobscot\/seabed\.hor/);

  const csv = exportItems(items, "csv");
  assert.match(csv.split("\n")[0], /^id,kind,modality,basis,confidence,source_path/);
  assert.equal(csv.split("\n").length, 2);

  assert.deepEqual(JSON.parse(exportItems(items, "json"))[0].basis, "decoded");
});

test("export states whether evidence was examined or merely absent", () => {
  assert.match(exportItems(claimsToItems([claim({ evidence_ids: undefined })]), "markdown"), /evidence: not examined/);
  assert.match(exportItems(claimsToItems([claim({ evidence_ids: [] })]), "markdown"), /examined, none recorded/);
});

test("a csv cell containing a comma or quote survives the round trip", () => {
  const csv = exportItems(claimsToItems([claim({ statement: 'has, a comma and "quotes"' })]), "csv");
  assert.match(csv, /"has, a comma and ""quotes"""/);
});

test("describing a selection names the model's own assertions separately", () => {
  // The set a reader should look hardest at: nothing outside the model produced it.
  const items = claimsToItems([claim(), claim({ claim_id: "b", basis: "model_assertion", source_path: undefined })]);
  const said = describeSelection(items);
  assert.match(said, /2 items/);
  assert.match(said, /1 of 2 name a source file/);
  assert.match(said, /1 is a model's own assertion/);
  assert.equal(describeSelection([]), "Nothing selected.");
});

/* --------------------------------------------------------------------------- artifact references */

test("an artifact reference is a URI in the live store, not an id", () => {
  /*
   * `artifact_ref` comes back as `mixle-artifact://sei…`. Handing that straight to the artifact URL
   * builder produces `v1/artifacts/mixle-artifact%3A%2F%2F…`, which 404s — and the failure reads as a
   * missing file rather than as a reference nobody parsed.
   */
  assert.equal(artifactIdOf("mixle-artifact://seis-task-abc"), "seis-task-abc");
  assert.equal(artifactIdOf("5a0bd7d18e1bb2a1"), "5a0bd7d18e1bb2a1", "a bare id is already an id");
  assert.equal(artifactIdOf("mixle-artifact:///"), null, "a scheme with nothing after it names nothing");
  for (const empty of [null, "", "   "]) assert.equal(artifactIdOf(empty), null);
});

test("an image claim with no stored bytes is not a fetchable artifact", () => {
  // Every image-modality claim in the live store has a null artifact_ref: something described a
  // picture and the bytes were never kept. That is a fact about the store, not a broken viewer.
  const [item] = claimsToItems([claim({ modality: "image", artifact_ref: null })]);
  assert.equal(item.modality, "image");
  assert.equal(artifactIdOf(item.artifactRef), null);
});

/* ================================================================= the widened index (phase 1) */

import {
  agentsToItems, attributionCounts, attributionFromBasis, byDay, devicesToItems, linksTo,
  modelsToItems, peopleToItems, placeInTime,
} from "../dist/src/knowledge-explorer.js";

test("a claim's evidence becomes traversable links", () => {
  /*
   * `evidence_ids` and `artifact_ref` were always on the claim and nothing could follow them — a
   * claim knew what it rested on and no view could ask what else rested on the same thing.
   */
  const [item] = claimsToItems([claim({ evidence_ids: ["e1", "e2"], artifact_ref: "mixle-artifact://a1" })]);
  assert.equal(item.links.length, 3);
  assert.deepEqual(item.links.map((l) => l.targetId).sort(), ["e1", "e2", "mixle-artifact://a1"]);
  assert.ok(item.links.every((l) => l.kind === "derived_from"));
});

test("how a claim came to be known decides how much its links are trusted", () => {
  // Something decoded from a file is a reading. Something a model asserted is a guess, and the two
  // look identical once they are rows in a list.
  assert.equal(attributionFromBasis("decoded"), "confirmed");
  assert.equal(attributionFromBasis("observations"), "confirmed");
  assert.equal(attributionFromBasis("described"), "suggested");
  assert.equal(attributionFromBasis("model_assertion"), "inferred");
  // Not "confirmed by default": an unrecorded basis is an unknown one.
  assert.equal(attributionFromBasis(null), "ambiguous");
  assert.equal(claimsToItems([claim({ basis: "model_assertion" })])[0].links[0].confidence, "inferred");
});

test("validFrom stays null rather than being back-filled from recordedAt", () => {
  /*
   * The whole reason both fields exist. "When it was written down" and "when it was true" are
   * different, and a back-filled validFrom would be indistinguishable from a real one later —
   * which would quietly destroy the distinction the moment the daemon starts recording it.
   */
  const [item] = claimsToItems([claim({ recorded_at: "2026-09-10T10:00:00Z" })]);
  assert.equal(item.recordedAt, "2026-09-10T10:00:00Z");
  assert.equal(item.validFrom, null);
  assert.equal(item.validTo, null);
});

test("agents and models are projected, never copied", () => {
  const [agent] = agentsToItems([{ agent_id: "lead", display_name: "lead", description: "Routes work.", capabilities: ["read", "grep"] }]);
  assert.equal(agent.kind, "agent");
  assert.deepEqual([...agent.evidenceIds], ["read", "grep"]);
  assert.equal(agent.links.length, 2, "an agent links to the tools it may reach");

  const models = modelsToItems(
    [{ name: "base3.8:27b-mlx", size_bytes: 100, capabilities: ["vision", "tools"] }],
    [{ provider: "external", default_model: "standard-chat", configured: false }],
  );
  assert.equal(models.length, 2, "local and configured-remote in one list");
  // What a vendor claims it was trained on is never recorded: an unverifiable claim presented as a
  // record is worse than an absent one.
  assert.doesNotMatch(models.map((m) => m.body).join(" "), /trained on/i);
  assert.match(models[1].body, /No key configured/);
  assert.equal(models[1].evidenceIds, null, "unconfigured is not the same as checked-and-empty");
});

test("a revoked device records when it stopped being valid", () => {
  // The one kind that can fill in validFrom/validTo today, which is what makes them worth having.
  const [item] = devicesToItems([{ device_id: "d1", label: "Studio Mac", paired_at: "2026-01-02T00:00:00Z", last_seen_at: "2026-05-01T00:00:00Z", revoked: true }]);
  assert.equal(item.validFrom, "2026-01-02T00:00:00Z");
  assert.equal(item.validTo, "2026-05-01T00:00:00Z");
  assert.match(item.body, /revoked/);
  assert.equal(devicesToItems([{ device_id: "d2", paired_at: "2026-01-02T00:00:00Z" }])[0].validTo, null);
});

test("a person page is the item plus everything pointing at it", () => {
  // No person table: linksTo scans, so a person is whatever refers to them.
  const [person] = peopleToItems([{ id: "ana", name: "Ana", aliases: ["A.R."], handles: ["@ana"] }]);
  assert.equal(person.id, "person:ana");
  assert.deepEqual([...person.evidenceIds], ["A.R.", "@ana"]);

  const notes = claimsToItems([
    { claim_id: "c1", statement: "Ana raised the budget", basis: "decoded" },
    { claim_id: "c2", statement: "Probably Ana", basis: "model_assertion" },
  ]).map((c, i) => ({ ...c, links: [{ kind: "mentions", targetId: "person:ana", confidence: i === 0 ? "confirmed" : "inferred" }] }));

  const found = linksTo([...notes, person], "person:ana");
  assert.equal(found.length, 2);
  const counts = attributionCounts(found.map((f) => f.link));
  // Counted, never averaged: an average turns "one certain, one guessed" into a reassuring number.
  assert.deepEqual(counts, { confirmed: 1, suggested: 0, ambiguous: 0, inferred: 1 });
});

/* -------------------------------------------------------------------------------- over time */

test("a timeline says which date it used, and keeps what it cannot date", () => {
  /*
   * Two refusals. It does not date an item by when the system read it without saying so, and it
   * does not drop the undated — a timeline omitting half the store shows a smaller life than the
   * one that happened.
   */
  const items = [
    ...devicesToItems([{ device_id: "d1", paired_at: "2026-03-01T00:00:00Z" }]),
    ...claimsToItems([claim({ claim_id: "c1", recorded_at: "2026-04-01T00:00:00Z" })]),
    ...peopleToItems([{ id: "ana", name: "Ana" }]),
  ];
  const { placed, undated } = placeInTime(items);
  assert.equal(placed.length, 2);
  assert.equal(undated.length, 1, "the person has no date and is kept aside, not dropped");
  assert.equal(placed[0].at, "2026-04-01T00:00:00Z", "newest first");
  assert.equal(placed[0].basis, "recorded_at");
  assert.equal(placed[1].basis, "valid_from", "the device knows when it became true");
});

/** Run with the reader in a time zone, and put the machine's back. */
function inZone(zone, body) {
  const was = process.env.TZ;
  process.env.TZ = zone;
  try { return body(); } finally { if (was === undefined) delete process.env.TZ; else process.env.TZ = was; }
}

test("the diary groups by day, newest first", () => inZone("UTC", () => {
  const items = claimsToItems([
    claim({ claim_id: "a", recorded_at: "2026-04-01T09:00:00Z" }),
    claim({ claim_id: "b", recorded_at: "2026-04-01T17:00:00Z" }),
    claim({ claim_id: "c", recorded_at: "2026-03-30T12:00:00Z" }),
  ]);
  const days = byDay(placeInTime(items).placed);
  assert.deepEqual(days.map((d) => d.day), ["2026-04-01", "2026-03-30"]);
  assert.equal(days[0].entries.length, 2);
}));

/*
 * Found on 2026-09-29: files read that evening in UTC+8 were headed "2026-09-28", the UTC date of the
 * instant they were recorded.
 */
test("a recorded time is placed on the reader's day, and a stated date on its own", () => inZone("Asia/Singapore", () => {
  const days = byDay(placeInTime(claimsToItems([
    claim({ claim_id: "evening", recorded_at: "2026-09-28T23:16:56Z" }),
    claim({ claim_id: "stated", recorded_at: "2026-09-28T23:16:56Z", valid_from: "2026-09-22", valid_to: "2026-09-22", valid_basis: "stated", valid_evidence: "22 September", valid_ambiguous: false, valid_confidence: 0.5, valid_because: "written in it", valid_closed: false }),
  ])).placed);
  assert.deepEqual(days.map((d) => [d.day, d.entries.map((e) => e.item.id)]), [["2026-09-29", ["evening"]], ["2026-09-22", ["stated"]]]);
}));

test("a person can be edited and deleted; an agent's earned record cannot", () => {
  assert.equal(actionsFor(peopleToItems([{ id: "a", name: "A" }])[0]).edit, true);
  const agent = actionsFor(agentsToItems([{ agent_id: "lead" }])[0]);
  assert.equal(agent.edit, false);
  assert.match(agent.because.edit, /Configure your agents.*Team/);
});

/* ============================================================= faceted filtering (the counting rule) */

import { FACET_FIELDS, facetValue, narrowBy } from "../dist/src/knowledge-explorer.js";

const none = () => ({ kind: new Set(), modality: new Set(), basis: new Set() });

const mixed = () => [
  ...claimsToItems([
    claim({ claim_id: "t1", modality: "text", basis: "decoded" }),
    claim({ claim_id: "t2", modality: "text", basis: "model_assertion" }),
    claim({ claim_id: "i1", modality: "image", basis: "described" }),
    claim({ claim_id: "v1", modality: "video", basis: "described" }),
  ]),
  ...peopleToItems([{ id: "ana", name: "Ana" }]),
  ...agentsToItems([{ agent_id: "lead", display_name: "lead" }]),
];

test("an empty set on a dimension means no restriction on it", () => {
  // Different from a set holding every value, which would drop anything whose value is not listed.
  assert.equal(narrowBy(mixed(), none()).length, 6);
});

test("several values in one dimension are an OR", () => {
  const chosen = { ...none(), modality: new Set(["image", "video"]) };
  assert.deepEqual(narrowBy(mixed(), chosen).map((i) => i.id).sort(), ["i1", "v1"]);
});

test("different dimensions are an AND", () => {
  const chosen = { ...none(), modality: new Set(["text"]), basis: new Set(["decoded"]) };
  assert.deepEqual(narrowBy(mixed(), chosen).map((i) => i.id), ["t1"]);
});

test("a facet's own counts ignore its own selection, so it can be widened", () => {
  /*
   * The rule the whole thing turns on, and the one most faceted search gets wrong. With "image"
   * selected, the modality counts must still show video — otherwise every other value reads 0 and
   * "image or video" is unreachable except by clearing and starting over.
   */
  const chosen = { ...none(), modality: new Set(["image"]) };
  const forModality = narrowBy(mixed(), chosen, "modality");
  const values = facetsBy(forModality, "modality").map((f) => f.value).sort();
  // People and agents carry their own modality, so they are in the list too — the point is that
  // "video" and "text" survive a selection of "image".
  assert.deepEqual(values, ["agent", "image", "person", "text", "video"], "every modality is still offered");
  assert.ok(values.includes("video"), "the value you would widen to is still reachable");

  // Every *other* dimension still narrows, so its counts describe the selection.
  const forBasis = narrowBy(mixed(), chosen, "basis");
  assert.deepEqual(forBasis.map((i) => i.id), ["i1"], "basis is counted against the images only");
});

test("kinds other than claim are filterable, which is the point", () => {
  const chosen = { ...none(), kind: new Set(["person", "agent"]) };
  assert.deepEqual(narrowBy(mixed(), chosen).map((i) => i.kind).sort(), ["agent", "person"]);
});

test("an unset value is a named bucket, not a dropped row", () => {
  // A facet that omitted the unrecorded ones would report a smaller corpus than exists.
  const [item] = claimsToItems([claim({ claim_id: "x", basis: undefined })]);
  assert.equal(facetValue(item, "basis"), "not recorded");
  assert.equal(facetValue(item, "kind"), "claim");
  const chosen = { ...none(), basis: new Set(["not recorded"]) };
  assert.equal(narrowBy([item], chosen).length, 1);
});

test("the dimensions are the three the view offers", () => {
  assert.deepEqual([...FACET_FIELDS], ["kind", "modality", "basis"]);
});


test("unknown claim confidence does not become a negative measurement", () => {
  for (const confidence of [-1, NaN, Infinity, 1.1, undefined]) {
    assert.equal(claimsToItems([claim({ confidence })])[0].confidence, null);
  }
  assert.equal(claimsToItems([claim({ confidence: 0 })])[0].confidence, 0);
});
