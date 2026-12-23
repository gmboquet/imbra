import assert from "node:assert/strict";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();
const { mountIndexJobs, jobStatus } = await import("../dist/src/index-jobs-view.js");

const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const text = (node) => (node.textContent ?? "") + (node.children ?? []).map(text).join(" ");
const job = (over) => ({ jobId: "j1", path: "/data/field/reports", state: "reading", startedAt: "2026-09-27T01:00:00Z", endedAt: null,
  report: null, error: null, purpose: "read", pace: "idle", done: 3, total: 12, doing: "survey.pdf", step: "describing a figure", waitedMs: 180000, ...over });

test("a folder being read says how far it has got, why it is slow, and can be stopped", async () => {
  let jobs = [job({}), job({ jobId: "j0", path: "/data/old", state: "done", endedAt: "2026-09-27T00:00:00Z" })];
  const stopped = [];
  const host = document.createElement("section");
  const view = mountIndexJobs(host, {
    listIndexJobs: async () => jobs,
    stopIndexJob: async (id) => { stopped.push(id); jobs = jobs.map((j) => j.jobId === id ? { ...j, state: "stopped", endedAt: "2026-09-27T02:00:00Z" } : j); },
  }, 60_000);
  await settle();
  const all = text(host);
  assert.match(all, /reports/);
  assert.match(all, /3 of 12 files/);
  assert.match(all, /survey\.pdf/);
  assert.match(all, /waited 3 minutes/, "slow is told apart from stuck");
  assert.match(all, /old/, "a finished read is still listed");
  const stop = host.querySelectorAll("button").find((b) => b.textContent === "Stop");
  assert.ok(stop, "an outstanding read can be stopped");
  stop.dispatch("click");
  await settle();
  assert.deepEqual(stopped, ["j1"]);
  assert.match(text(host), /Stopped\. What was already read is kept\./);
  assert.equal(host.querySelectorAll("button").filter((b) => b.textContent === "Stop").length, 0);
  view.destroy();
});

test("the folder a chat's files are kept in is named by what it holds, not its digest", async () => {
  // The queue should show a label even for an upload path ending in a digest.
  const group = "/Users/me/.mixle-agent/daemon/upload-groups/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const host = document.createElement("section");
  const view = mountIndexJobs(host, { listIndexJobs: async () => [
    job({ jobId: "g", path: group, state: "queued", done: 0, total: null, doing: null, step: null, waitedMs: 0 }),
    job({ jobId: "f", path: `${group}/porosity.csv`, state: "queued", done: 0, total: null, doing: null, step: null, waitedMs: 0 }),
  ], stopIndexJob: async () => {} }, 60_000);
  await settle();
  const names = host.querySelectorAll("strong").map((n) => n.textContent);
  assert.ok(names.includes("Files sent in a chat"), names.join(" | "));
  assert.ok(names.includes("porosity.csv"), "a file in it keeps its own name");
  assert.ok(!names.some((n) => /aaaaaaaa/.test(n)));
  assert.equal(host.querySelectorAll("strong").find((n) => n.textContent === "Files sent in a chat").title, group, "the whole path is still there to be read");
  view.destroy();
});

test("a pass that is not the whole folder says more is left after it", async () => {
  // Found on 2026-09-29: "5 of 2000 files" for a folder of thousands, 2000 being the walk's limit.
  const host = document.createElement("section");
  const view = mountIndexJobs(host, { listIndexJobs: async () => [
    job({ jobId: "big", path: "/data/pictures", done: 5, total: 2000, more: true }),
    job({ jobId: "small", path: "/data/notes", done: 3, total: 12 }),
  ], stopIndexJob: async () => {} }, 60_000);
  await settle();
  const all = text(host);
  assert.match(all, /5 of the next 2000 files · more after them/);
  assert.match(all, /3 of 12 files/);
  view.destroy();
});

test("with nothing outstanding the panel says so, and leaves the schedule to Watched folders", async () => {
  const host = document.createElement("section");
  const view = mountIndexJobs(host, { listIndexJobs: async () => [], stopIndexJob: async () => {} }, 60_000);
  await settle();
  assert.match(text(host), /Nothing is being read\./);
  assert.doesNotMatch(text(host), /every quarter of an hour/);
  view.destroy();
  assert.equal(jobStatus(job({ state: "waiting" })), "Waiting for the machine to be free");
  assert.equal(jobStatus(job({ state: "reading", total: null })), "Looking through the folder first…");
  assert.equal(jobStatus(job({ state: "failed", error: "disk gone" })), "Stopped by an error: disk gone");
});

test("the first look through a folder says how long it has taken, rather than counting for ever", () => {
  const since = "2026-09-27T01:00:00Z";
  assert.equal(jobStatus(job({ state: "reading", total: null, readingSince: since }), Date.parse(since) + 4 * 60_000),
    "Looking through the folder first · 4 minutes so far");
});

test("a read standing aside, or being stopped, says so, and one being stopped offers no second Stop", async () => {
  const host = document.createElement("section");
  const view = mountIndexJobs(host, {
    listIndexJobs: async () => [job({ jobId: "a", state: "paused", doing: null }), job({ jobId: "b", path: "/data/b", state: "stopping" })],
    stopIndexJob: async () => {},
  }, 60_000);
  await settle();
  const all = text(host);
  assert.match(all, /Paused for a quicker read, or one somebody asked for/);
  assert.match(all, /Stopping after the file it is on…/);
  assert.equal(host.querySelectorAll("button").filter((b) => b.textContent === "Stop").length, 1, "only the paused one can still be stopped");
  view.destroy();
  assert.equal(jobStatus(job({ state: "resting" })), "resting", "a state this client does not know is not called Done");
});

test("a finished read shows what its report said, and names the files it could not read", async () => {
  const host = document.createElement("section");
  const done = job({ jobId: "d", state: "done", endedAt: "2026-09-27T02:00:00Z", doing: null, step: null, report: {
    summary: "3 files read into 12 passages · 5 could not be read.",
    failedCount: 5,
    failed: [
      { path: "standup.wav", because: "nothing could be heard in it" },
      { path: "scan.pdf", because: "the recogniser is not installed" },
      { path: "notes.pages", because: "nothing here reads this format" },
      { path: "map.tif", because: "too large" },
    ],
  } });
  const view = mountIndexJobs(host, { listIndexJobs: async () => [done], stopIndexJob: async () => {} }, 60_000);
  await settle();
  const all = text(host);
  assert.match(all, /Done/);
  assert.match(all, /3 files read into 12 passages · 5 could not be read\./, "not only 'Done', whatever the report said");
  assert.match(all, /Not read: standup\.wav — nothing could be heard in it/);
  assert.match(all, /Not read: notes\.pages/);
  assert.doesNotMatch(all, /map\.tif/, "a few are named, not all");
  assert.match(all, /and 2 more files not read/);
  view.destroy();
});

test("the daemon's own check of a folder is told apart from a read somebody asked for, and each says when it ended", async () => {
  const host = document.createElement("section");
  const view = mountIndexJobs(host, { listIndexJobs: async () => [
    job({ jobId: "a", path: "/data/corpus", state: "done", origin: "background", endedAt: new Date().toISOString(), doing: null, step: null, waitedMs: 0 }),
    job({ jobId: "b", path: "/data/corpus", state: "done", origin: "person", endedAt: new Date().toISOString(), doing: null, step: null, waitedMs: 0 }),
  ], stopIndexJob: async () => {} }, 60_000);
  await settle();
  const rows = host.querySelectorAll("li").filter((li) => li.className.includes("index-job"));
  assert.equal(rows.length, 2);
  // Either order: both ended "now", a millisecond apart or not, and the list is newest first.
  assert.equal(rows.filter((row) => /automatic check/.test(text(row))).length, 1, "the daemon's own check is called one, and a read somebody asked for is not");
  for (const row of rows) assert.match(text(row), /Done · \S/, "and each says when it ended");
  view.destroy();
});

/*
 * Found on 2026-09-29: every automatic check of a watched folder ended "…, 14 unchanged, empty-notes.txt is
 * empty, 2 cannot be read as they are", the same tail every few minutes.
 */
test("an automatic check says what it read, with the whole report on hover; a requested read says it all", async () => {
  const full = "13 files read into 12 passages, 14 unchanged, empty-notes.txt is empty, 2 cannot be read as they are.";
  const done = (over) => job({ state: "done", endedAt: new Date().toISOString(), doing: null, step: null, waitedMs: 0, ...over });
  const host = document.createElement("section");
  const view = mountIndexJobs(host, { listIndexJobs: async () => [
    done({ jobId: "a", origin: "background", report: { summary: full, indexed: 14, emptyCount: 1, passages: 12 } }),
    done({ jobId: "b", origin: "background", report: { summary: "10 unchanged.", indexed: 0, passages: 0 } }),
    done({ jobId: "c", origin: "person", report: { summary: full, indexed: 13, passages: 12 } }),
  ], stopIndexJob: async () => {} }, 60_000);
  await settle();
  const rows = host.querySelectorAll("li").filter((li) => li.className.includes("index-job"));
  assert.match(text(rows[0]), /13 files read into 12 passages/);
  assert.doesNotMatch(text(rows[0]), /cannot be read/);
  const said = rows[0].querySelectorAll("p").find((p) => p.textContent.includes("13 files"));
  assert.equal(said.title, full, "the whole report on hover");
  assert.match(text(rows[1]), /Nothing new to read/);
  assert.match(text(rows[2]), /2 cannot be read as they are/, "a read somebody asked for says everything");
  view.destroy();
});

test("a read with no file left to read, only figures an earlier read left owed, does not say 0 of 0 files", async () => {
  const finishing = job({ done: 0, total: 0, doing: "survey.pdf", step: "describing figure 1 of 3 with base3.8:27b-mlx", waitedMs: 0 });
  assert.equal(jobStatus(finishing), "Finishing what an earlier read left");
  const host = document.createElement("section");
  const view = mountIndexJobs(host, { listIndexJobs: async () => [finishing], stopIndexJob: async () => {} }, 60_000);
  await settle();
  const all = text(host);
  assert.doesNotMatch(all, /0 of 0 files/);
  assert.match(all, /survey\.pdf · describing figure 1 of 3 with base3\.8:27b-mlx/, "what it is doing is still said");
  view.destroy();
});

/*
 * Found on 2026-09-29: in Chinese the Processing list said the daemon's step in English -- "describing
 * figure 2 of 7 with base2.5-vl-local" -- since the daemon sent only its phrase. It now sends a code and
 * the values it names beside the phrase; a code this client does not know is still said in English.
 */
test("what a read is doing is said in the interface's language from its code, and in the daemon's English otherwise", async () => {
  const { setLocale } = await import("./i18n-fixture.mjs");
  const figure = job({ doing: "book.pdf", step: "describing figure 2 of 7 with base2.5-vl-local",
    stepCode: "describing-figure", stepValues: { figure: 2, of: 7, model: "base2.5-vl-local" } });
  const newer = job({ jobId: "j2", doing: "map.tif", step: "tracing contours with a model", stepCode: "tracing-contours", stepValues: {} });
  const older = job({ jobId: "j3", doing: "notes.md", step: "reading" });
  const shown = async () => {
    const host = document.createElement("section");
    const view = mountIndexJobs(host, { listIndexJobs: async () => [figure, newer, older], stopIndexJob: async () => {} }, 60_000);
    await settle();
    const all = text(host);
    view.destroy();
    return all;
  };
  setLocale("zh-Hans");
  try {
    const zh = await shown();
    assert.match(zh, /book\.pdf · 用 base2\.5-vl-local 描述第 2 幅图（共 7 幅）/);
    assert.doesNotMatch(zh, /describing figure/, "the daemon's English was shown in Chinese");
    assert.match(zh, /map\.tif · tracing contours with a model/, "a code this client does not know lost its words");
    assert.match(zh, /notes\.md · reading/, "an older daemon's step lost its words");
  } finally {
    setLocale("en");
  }
  assert.match(await shown(), /book\.pdf · describing figure 2 of 7 with base2\.5-vl-local/);
});

/*
 * Found on 2026-09-30: the idle reading for meaning stood still for days behind a folder read, four in five
 * items could not be found by meaning, and nothing in Processing said so.
 */
test("what is still to be read for meaning is listed while any is left, and nothing when none is", async () => {
  let meaning = { pending: 11183, reading: true };
  const host = document.createElement("section");
  const view = mountIndexJobs(host, { listIndexJobs: async () => [], stopIndexJob: async () => {}, meaningProgress: () => meaning }, 60_000);
  await settle();
  assert.match(text(host), /Reading for meaning: 11,183 passages still to read/);
  assert.doesNotMatch(text(host), /Nothing is being read/, "the queue is not idle while this is left");
  meaning = { pending: 40, reading: false };
  await view.refresh(); await settle();
  assert.match(text(host), /40 passages not yet read for meaning; they are read when the machine is quiet/);
  meaning = { pending: 0, reading: false };
  await view.refresh(); await settle();
  assert.doesNotMatch(text(host), /for meaning/);
  view.destroy();
});


test("reads of one file that said the same thing are listed once, counted, and leave room for the others", async () => {
  // Found on 2026-10-01: a file sent with three messages filled three of the four rows with one sentence.
  const sent = "/Users/me/.mixle-agent/daemon/dropped/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/weekly-flows.csv";
  const same = { summary: "1 file the same as one already read elsewhere." };
  const host = document.createElement("section");
  const view = mountIndexJobs(host, { listIndexJobs: async () => [
    job({ jobId: "a", path: sent, state: "done", endedAt: "2026-09-30T16:12:15Z", report: same }),
    job({ jobId: "b", path: sent, state: "done", endedAt: "2026-09-30T16:15:05Z", report: same }),
    job({ jobId: "c", path: sent, state: "done", endedAt: "2026-09-30T16:14:24Z", report: same }),
    job({ jobId: "d", path: "/data/field2", state: "done", endedAt: "2026-09-30T16:19:42Z", report: { summary: "2 files read into 8 passages." } }),
    job({ jobId: "e", path: "/data/field", state: "done", endedAt: "2026-09-30T12:51:47Z", report: { summary: "4 files read into 12 passages." } }),
    job({ jobId: "f", path: "/data/voice", state: "done", endedAt: "2026-09-30T13:35:33Z", report: { summary: "1 recording heard." } }),
    job({ jobId: "g", path: sent, state: "done", endedAt: "2026-09-30T16:10:00Z", report: { summary: "1 file read into 7 passages." } }),
  ], stopIndexJob: async () => {} }, 60_000);
  await settle();
  const rows = host.querySelectorAll("li");
  const names = rows.map((row) => row.querySelector("strong")?.textContent);
  assert.deepEqual(names, ["field2", "weekly-flows.csv", "weekly-flows.csv", "voice"], "newest first, the repeats kept once");
  const repeated = rows[1].querySelector(".index-job-state");
  assert.match(repeated.textContent, /×3$/);
  assert.match(repeated.title, /3 times/);
  assert.doesNotMatch(rows[2].querySelector(".index-job-state").textContent, /×/, "a read that said something else stands on its own");
  assert.match(text(rows[2]), /7 passages/);
  view.destroy();
});

test("an automatic check that retired a deleted file's passages says so, not that there was nothing new", async () => {
  // Found on 2026-10-01: "1 unchanged, 1 file no longer in the folder, so 7 passages were retired." was listed as "Nothing new to read".
  const summary = "1 unchanged, 1 file no longer in the folder, so 7 passages were retired.";
  const host = document.createElement("section");
  const view = mountIndexJobs(host, { listIndexJobs: async () => [
    job({ jobId: "gone", origin: "background", state: "done", endedAt: "2026-09-30T16:22:27Z", doing: null, step: null, waitedMs: 0,
      report: { summary, indexed: 0, passages: 0, unchanged: 1, goneFiles: 1, gonePassages: 7 } }),
    job({ jobId: "both", path: "/data/notes", origin: "background", state: "done", endedAt: "2026-09-30T16:20:00Z", doing: null, step: null, waitedMs: 0,
      report: { summary: "2 files read into 3 passages, 2 files no longer in the folder, so 1 passage was retired.", indexed: 2, passages: 3, goneFiles: 2, gonePassages: 1 } }),
  ], stopIndexJob: async () => {} }, 60_000);
  await settle();
  const rows = host.querySelectorAll("li");
  assert.match(text(rows[0]), /1 file gone, so 7 passages retired/);
  assert.doesNotMatch(text(rows[0]), /Nothing new/);
  assert.match(text(rows[1]), /2 files read into 3 passages · 2 files gone, so 1 passage retired/);
  view.destroy();
});

// Found on 2026-10-01: a file read again and found as it was said "1 file read into 0 passages", as if it held nothing.
test("a check that found a file as the store already holds it says so, not that it read nothing into it", async () => {
  const host = document.createElement("section");
  const view = mountIndexJobs(host, { listIndexJobs: async () => [
    job({ jobId: "c", path: "/data/meetings/standup.mp3", state: "done", origin: "background", endedAt: new Date().toISOString(), doing: null, step: null, waitedMs: 0,
      report: { indexed: 1, passages: 0, current: 3, summary: "1 file read again, its 3 passages already current." } }),
  ], stopIndexJob: async () => {} }, 60_000);
  await settle();
  const all = text(host);
  assert.match(all, /1 file read again; 3 passages already current/);
  assert.doesNotMatch(all, /read into 0 passages/);
  view.destroy();
});
