import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();
const { mountAddedFolders, folderStatus, listMoment, ownRoots } = await import("../dist/src/library-folders-view.js");

const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const text = (node) => (node.textContent ?? "") + (node.children ?? []).map(text).join(" ");
const buttons = (host, label) => host.querySelectorAll("button").filter((b) => b.textContent === label);
const folder = (over) => ({ path: "/data/survey", addedAt: "2026-09-20T00:00:00Z", kind: "folder", lastReadAt: null, due: false, job: null, ...over });

test("the folders kept up to date are listed with where each stands", async () => {
  const host = document.createElement("section");
  const view = mountAddedFolders(host, {
    listAddedFolders: async () => [
      folder({ path: "/data/survey", due: true }),
      folder({ path: "/Volumes/Field/logs", kind: "missing" }),
      folder({ path: "/data/scans", job: { jobId: "index-1", state: "reading" } }),
    ],
    removeAddedFolder: async () => assert.fail("nothing is removed without asking"),
  });
  await settle();
  const all = text(host);
  assert.match(all, /Watched folders/);
  assert.match(all, /survey.*Changed since it was last read; it will be read again/);
  assert.match(all, /logs.*Nothing is at this path now/);
  assert.match(all, /scans.*Being read now/);
  assert.equal(buttons(host, "Remove").length, 3);
  view.destroy();
  assert.equal(folderStatus(folder({})), "Not yet read to the end");
  assert.match(folderStatus(folder({ lastReadAt: "2026-09-27T00:00:00Z" })), /^Last read /);
  // To the minute, as the rest of the Library says a moment; the year only when it is another one.
  assert.doesNotMatch(listMoment(new Date(2026, 8, 29, 14, 35, 7), new Date(2026, 8, 30)), /:07|2026/);
  assert.match(listMoment(new Date(2026, 8, 29, 14, 35, 7), new Date(2026, 8, 30)), /Sep 29.*2:35/);
  assert.match(listMoment(new Date(2025, 8, 29, 14, 35), new Date(2026, 8, 30)), /2025/);
  assert.equal(folderStatus(folder({ job: { jobId: "index-2", state: "queued" } })), "Queued");
});

/*
 * The daemon had retried two PDFs in a watched folder for a day, each with a reason, while the row said
 * only when the folder was last read.
 */
test("a folder's files the last read could not read are one line that opens to each and why", async () => {
  const host = document.createElement("section");
  const view = mountAddedFolders(host, {
    listAddedFolders: async () => [
      folder({ path: "/data/corpus", lastReadAt: "2026-09-28T13:39:12Z", unread: { files: [{ path: "truncated.pdf", because: "the PDF ends early" }, { path: "survey-report.pdf", because: "" }], more: 1, attempts: 6, nextAt: "2026-09-28T21:39:12Z" } }),
      folder({ path: "/data/stuck", unread: { files: [{ path: "a.wav", because: "the transcriber could not be started" }], more: 0, attempts: 9, nextAt: null } }),
      folder({ path: "/data/clean", lastReadAt: "2026-09-28T13:39:12Z" }),
    ],
    removeAddedFolder: async () => assert.fail("nothing is removed"),
  });
  await settle();
  const notes = host.querySelectorAll(".added-folder-unread");
  assert.equal(notes.length, 2, "a folder read cleanly has no such line");
  assert.match(text(notes[0]), /3 files could not be read; they are tried again/);
  assert.match(text(notes[0]), /truncated\.pdf: the PDF ends early/);
  assert.match(text(notes[0]), /survey-report\.pdf/);
  assert.match(text(notes[0]), /and 1 more/);
  assert.match(text(notes[1]), /1 file could not be read, and is no longer tried on its own/);
  view.destroy();

  // A file that is not what it claims is said once, with why, and no retry is promised.
  const other = document.createElement("section");
  const again = mountAddedFolders(other, {
    listAddedFolders: async () => [folder({ path: "/data/corpus", lastReadAt: "2026-09-29T00:00:00Z", unreadable: { files: [{ path: "survey-report.pdf", because: "it is not a PDF: it does not begin the way one does" }], more: 0 } })],
    removeAddedFolder: async () => assert.fail("nothing is removed"),
  });
  await settle();
  const line = other.querySelector(".added-folder-unreadable");
  assert.ok(line);
  assert.match(text(line), /1 file cannot be read as it is; it is read again if it changes/);
  assert.match(text(line), /survey-report\.pdf: it is not a PDF/);
  assert.doesNotMatch(text(line), /tried again/);
  again.destroy();
});

test("removing a folder asks first, can be kept, and says what was kept once it is removed", async () => {
  let held = [folder({ path: "/data/survey", lastReadAt: "2026-09-27T00:00:00Z" }), folder({ path: "/data/other" })];
  const removed = [];
  const host = document.createElement("section");
  const view = mountAddedFolders(host, {
    listAddedFolders: async () => held,
    removeAddedFolder: async (path) => { removed.push(path); held = held.filter((each) => each.path !== path); return { forgot: [path], passagesKept: 12, because: "" }; },
  });
  await settle();
  buttons(host, "Remove")[0].dispatch("click");
  assert.match(text(host), /Remove survey from the Library\?/);
  assert.match(text(host), /What was already read from it stays searchable/, "says what is kept before anything is done");
  assert.deepEqual(removed, []);
  buttons(host, "Keep it")[0].dispatch("click");
  assert.doesNotMatch(text(host), /Remove survey from the Library\?/);
  assert.deepEqual(removed, [], "kept means kept");

  buttons(host, "Remove")[0].dispatch("click");
  buttons(host, "Remove folder")[0].dispatch("click");
  await settle();
  assert.deepEqual(removed, ["/data/survey"]);
  const all = text(host);
  assert.match(all, /survey was removed\. The 12 passages read from it are kept\./);
  assert.doesNotMatch(all, /\/data\/survey/, "and it is no longer listed");
  assert.match(all, /\/data\/other/);
  view.destroy();
});

test("a service that cannot list its folders says so instead of showing none", async () => {
  const host = document.createElement("section");
  const view = mountAddedFolders(host, { listAddedFolders: async () => null, removeAddedFolder: async () => assert.fail() });
  await settle();
  assert.match(text(host), /cannot list the folders it keeps up to date/);
  assert.equal(buttons(host, "Remove").length, 0);
  view.destroy();
});

test("a watched folder can be read now rather than at its next check, but not one being read or not there", async () => {
  const host = document.createElement("section");
  const asked = [];
  let listed = 0;
  const view = mountAddedFolders(host, {
    listAddedFolders: async () => { listed += 1; return [
      folder({ path: "/data/survey" }),
      folder({ path: "/Volumes/Field/logs", kind: "missing" }),
      folder({ path: "/data/scans", job: { jobId: "index-1", state: "reading" } }),
    ]; },
    removeAddedFolder: async () => assert.fail("nothing is removed"),
    readFolderNow: async (path) => { asked.push(path); },
  });
  await settle();
  const now = buttons(host, "Read now");
  assert.equal(now.length, 1, "only the folder that is there and idle");
  const before = listed;
  now[0].dispatch("click");
  await settle();
  assert.deepEqual(asked, ["/data/survey"]);
  assert.ok(listed > before, "and the list is read again, to say it is being read");
  view.destroy();
});

/*
 * Found on 2026-09-29: a folder's path, kept to one line, sized the list's one grid column to its whole
 * length; every card ran past the page and "Last read …" was drawn off-screen. The column may shrink now.
 */
test("a watched folder's card fits the page however long its path", () => {
  const css = readFileSync(new URL("../styles/library.css", import.meta.url), "utf8");
  assert.match(css, /\.added-folders \{[^}]*grid-template-columns: minmax\(0, 1fr\);/);
  assert.match(css, /\.added-folder-path \{[^}]*text-overflow: ellipsis;/);
});

// Found on 2026-09-29: a folder somebody stopped was read again by the sync fourteen minutes later.
// Now it is held, and says so, until Read now; a read under way still says it is being read.
test("a folder somebody stopped says so, and how to read it again", () => {
  assert.equal(folderStatus(folder({ held: true, lastReadAt: "2026-09-27T00:00:00Z" })), "Stopped. It is not read again until you press Read now.");
  assert.equal(folderStatus(folder({ held: true, job: { jobId: "index-3", state: "reading" } })), "Being read now");
});

test("a file inside a listed folder is that folder's, and is not listed again", () => {
  // Found on 2026-09-30: "Read again" on one picture listed it here beside the folder holding it.
  const field = folder({ path: "/data/field" });
  const picture = folder({ path: "/data/field/flow-chart.png", kind: "file" });
  const loose = folder({ path: "/data/loose.md", kind: "file" });
  const fieldwork = folder({ path: "/data/fieldwork/a.md", kind: "file" });
  assert.deepEqual(ownRoots([field, picture, loose, fieldwork]).map((f) => f.path), ["/data/field", "/data/loose.md", "/data/fieldwork/a.md"]);
});


// Found on 2026-10-01: a Chinese Library listed its reads at "07:28 AM", in the browser's language rather than the app's.
test("a list's times are written in the language the app is read in", async () => {
  const { setLocale } = await import("./i18n-fixture.mjs");
  const { listTime } = await import("../dist/src/conversation-view.js");
  const now = new Date(2026, 9, 1, 12, 0);
  setLocale("zh-Hans");
  try {
    assert.doesNotMatch(listTime(new Date(2026, 9, 1, 7, 28).toISOString(), now), /AM|PM/);
    assert.match(listMoment(new Date(2026, 8, 29, 14, 35), now), /9月29日/);
  } finally {
    setLocale("en");
  }
  assert.match(listMoment(new Date(2026, 8, 29, 14, 35), now), /Sep 29.*2:35/, "and in English when the app is");
});
