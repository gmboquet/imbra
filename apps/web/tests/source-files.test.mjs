import assert from "node:assert/strict";
import test from "node:test";
import { fileMentions, sourceFilesOf, withSourceFiles } from "../dist/src/source-files.js";

// A reply names the files it drew on; the names the run read become ways to open them.
const manifest = { included: [
  { kind: "instruction", label: "your message" },
  { kind: "knowledge", label: "porosity.csv (read from the file)", path: "/data/wells/porosity.csv" },
  { kind: "knowledge", label: "porosity.csv (read from the file)", path: "/data/wells/porosity.csv" },
  { kind: "knowledge", label: "well-tops.xlsx (read from the file)", path: "/data/wells/well-tops.xlsx" },
  { kind: "knowledge", label: "notes.txt", path: "/data/a/notes.txt" },
  { kind: "knowledge", label: "notes.txt", path: "/data/b/notes.txt" },
  { kind: "knowledge", label: "README", path: "/data/README" },
] };

test("a run's files are known by name, and a name that means two files means neither", () => {
  assert.deepEqual(sourceFilesOf(manifest), { "porosity.csv": "/data/wells/porosity.csv", "well-tops.xlsx": "/data/wells/well-tops.xlsx" });
  assert.equal(sourceFilesOf({ included: [{ kind: "knowledge", label: "x" }] }), null);
  assert.equal(sourceFilesOf({}), null);
  assert.equal(sourceFilesOf(null), null);
});

test("a reply's mention of a file is split out, and look-alikes stay text", () => {
  const files = sourceFilesOf(manifest);
  const said = "It appears in porosity.csv (field porosity = 0.18) and well-tops.xlsx. Not old-porosity.csv, porosity.csv.bak or data/porosity.csv.";
  const pieces = fileMentions(said, files);
  assert.deepEqual(pieces.filter((piece) => "name" in piece), [
    { name: "porosity.csv", path: "/data/wells/porosity.csv" },
    { name: "well-tops.xlsx", path: "/data/wells/well-tops.xlsx" },
  ]);
  assert.equal(pieces.map((piece) => "text" in piece ? piece.text : piece.name).join(""), said, "nothing is lost or reordered");
  assert.deepEqual(fileMentions("no files here", files), [{ text: "no files here" }]);
});

test("a reply takes its files from the message that started its run, not from an event long gone", () => {
  const posts = [
    { eventType: "problem.submitted", subjectId: "run-1", contextReceipt: { type: "snapshot", payload: manifest } },
    { eventType: "assistant_text", subjectId: "run-1", summary: "porosity.csv says 0.18" },
    { eventType: "assistant_text", subjectId: "run-2", summary: "another run" },
    { eventType: "tools.unavailable", subjectId: "run-1", summary: "not a reply" },
  ];
  const out = withSourceFiles(posts);
  assert.deepEqual(out[1].sourceFiles, { "porosity.csv": "/data/wells/porosity.csv", "well-tops.xlsx": "/data/wells/well-tops.xlsx" });
  assert.equal(out[2].sourceFiles, undefined, "another run's reply is not given this run's files");
  assert.equal(out[3].sourceFiles, undefined, "only replies are linked");
  assert.equal(out[0], posts[0], "posts with nothing to add are the same objects");
});

/*
 * Found on 2026-09-29: a reply cited "([field:6c087b9c5c9d652f25f81ef0#r18.0], field-notes.md, 12 Aug)",
 * forty characters nobody reads beside a name that already opens the file, with its kind mistyped.
 */
test("a cited item's id goes beside a file's name, and stands as a mark with the id as its title elsewhere", async () => {
  const { citedIds } = await import("../dist/src/source-files.js");
  assert.deepEqual(
    citedIds("K-7 ran at 2.4 L/s ([field:6c087b9c5c9d652f25f81ef0#r18.0], field-notes.md, 12 Aug); the chart agrees [file:9ff7f4e1fd740b4d7557b55f#r14.1]."),
    [{ text: "K-7 ran at 2.4 L/s (field-notes.md, 12 Aug); the chart agrees " }, { id: "file:9ff7f4e1fd740b4d7557b55f#r14.1" }, { text: "." }],
  );
  assert.deepEqual(citedIds("Nothing cited here [see above]."), [{ text: "Nothing cited here [see above]." }], "brackets that are not an id stay");
  assert.deepEqual(citedIds("[remembered:bd91d7598f4a844e3bd9dbdf]"), [{ id: "remembered:bd91d7598f4a844e3bd9dbdf" }]);
});
