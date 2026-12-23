import assert from "node:assert/strict";
import test from "node:test";

import {
  grantedPaths,
  permissionRequest,
  readDrop,
  withinGrant,
} from "../dist/src/dropped-files.js";

test("a shell that discloses locations is read by location, not by name", () => {
  const dropped = readDrop({
    files: [{ name: "photo.png", path: "/Users/x/Downloads/photo.png" }],
    getData: () => "",
  });
  assert.deepEqual(dropped.paths, ["/Users/x/Downloads/photo.png"]);
  // Both would name the same file, and a caller acting on each would read it twice.
  assert.deepEqual(dropped.names, []);
  assert.deepEqual(dropped.carried, [], "and there is nothing to upload when there is a path");
});

test("a file:// list stands in for a path, spaces and all", () => {
  const dropped = readDrop({
    files: [],
    getData: (format) =>
      format === "text/uri-list" ? "file:///Users/x/My%20Papers/a.pdf\r\nfile:///Users/x/b.pdf" : "",
  });
  assert.deepEqual(dropped.paths, ["/Users/x/My Papers/a.pdf", "/Users/x/b.pdf"]);
});

/*
 * The case the whole folder question exists for.
 *
 * This is what every browser does with a dragged file: the bytes arrive, the location does not. The
 * drop is not empty and must not read as empty — the names are the one thing left to work with, and
 * they are what makes the question answerable.
 */
test("a browser drop keeps the names and the bytes even though it has no paths", () => {
  const bytes = () => Promise.resolve(new ArrayBuffer(4));
  const dropped = readDrop({
    files: [{ name: "photo.png", arrayBuffer: bytes }, { name: "scan.pdf", arrayBuffer: bytes }],
    getData: () => "",
  });
  assert.deepEqual(dropped.paths, []);
  assert.deepEqual(dropped.names, ["photo.png", "scan.pdf"]);
  // The whole point: the location was withheld, the file was not.
  assert.deepEqual(dropped.carried.map((f) => f.name), ["photo.png", "scan.pdf"]);
});

/*
 * A name with no way to reach the bytes is a name, not a file.
 *
 * Everything downstream of a pathless drop uploads what it was given. An entry that cannot produce its
 * contents would be uploaded as nothing and read as nothing, which is the silent half-success that is
 * worse than saying the drop carried no location at all.
 */
test("an entry that cannot produce its bytes is named but not carried", () => {
  const dropped = readDrop({ files: [{ name: "ghost.png" }], getData: () => "" });
  assert.deepEqual(dropped.names, ["ghost.png"]);
  assert.deepEqual(dropped.carried, []);
});

test("a drop carrying neither a path nor a file is nothing, not a guess", () => {
  assert.deepEqual(readDrop(undefined), { paths: [], names: [], carried: [] });
  assert.deepEqual(readDrop({ files: [], getData: () => "some typed text" }), {
    paths: [],
    names: [],
    carried: [],
  });
});

test("a granted folder and a dropped name make one path", () => {
  assert.equal(withinGrant("/Users/x/Downloads", "photo.png"), "/Users/x/Downloads/photo.png");
  assert.equal(withinGrant("/Users/x/Downloads/", "photo.png"), "/Users/x/Downloads/photo.png");
  assert.equal(withinGrant("/", "photo.png"), "/photo.png");
  // A Windows grant stays a Windows path rather than becoming a mixed one nothing can open.
  assert.equal(withinGrant("C:\\Users\\x\\Downloads", "photo.png"), "C:\\Users\\x\\Downloads\\photo.png");
});

/*
 * The folder is the permission, so the name must not be able to leave it.
 *
 * A file's own name cannot contain a separator, but this string arrives from outside the application
 * with the drop. A name that could climb would turn "read my Downloads folder" into "read anything on
 * this machine", which is the opposite of what being asked for a folder is for.
 */
test("a dropped name cannot climb out of the folder it was granted", () => {
  assert.equal(withinGrant("/Users/x/Downloads", "../../etc/passwd"), "/Users/x/Downloads/passwd");
  assert.equal(withinGrant("/Users/x/Downloads", "/etc/passwd"), "/Users/x/Downloads/passwd");
  assert.equal(withinGrant("/Users/x/Downloads", ".."), null);
  assert.equal(withinGrant("", "photo.png"), null);
  assert.equal(withinGrant("   ", "photo.png"), null);
});

test("names that cannot be placed are dropped rather than turned into the folder itself", () => {
  assert.deepEqual(grantedPaths("/data", ["a.txt", "..", "b.txt"]), ["/data/a.txt", "/data/b.txt"]);
  assert.deepEqual(grantedPaths("", ["a.txt"]), []);
});

/*
 * The file is named because it is the one thing the reader has to go and find, and the reason is given
 * because "choose a folder" out of nowhere reads as the application being difficult rather than as the
 * drop having arrived incomplete.
 */
test("the question names what was dropped and says why it is being asked", () => {
  const one = permissionRequest(["photo.png"]);
  assert.match(one.heading, /photo\.png/);
  assert.match(one.detail, /not the location/);
  assert.match(one.detail, /gives this window access/);

  const many = permissionRequest(["a.png", "b.png", "c.png"]);
  assert.match(many.heading, /3 files/);
});

/* ------------------------------------------------- a path must not cost a permission it need not */

test("a drop that discloses a path keeps the bytes as well", () => {
  /*
   * `readDrop` used to return the path and throw the File objects away. That moved the read to the
   * daemon, which is a command-line process macOS attributes to whichever shell started it — so a
   * file in Downloads was refused with EPERM and no prompt could be raised, because TCC only prompts
   * for bundled applications. The bytes were already in hand the whole time.
   */
  const file = { name: "shot.png", path: "/Users/x/Downloads/shot.png", size: 4, arrayBuffer: async () => new ArrayBuffer(4) };
  const dropped = readDrop({ files: [file] });
  assert.deepEqual(dropped.paths, ["/Users/x/Downloads/shot.png"], "the path is still reported");
  assert.equal(dropped.carried.length, 1, "and so are the bytes");
  assert.equal(dropped.carried[0].name, "shot.png");
});

test("a folder dropped beside a file is not carried as an empty artifact", () => {
  // A directory arrives in `files` too and reports zero bytes. Carrying it would upload nothing under
  // the folder's name and call that the folder somebody dropped.
  const folder = { name: "survey", path: "/Users/x/survey", size: 0, arrayBuffer: async () => new ArrayBuffer(0) };
  const file = { name: "a.png", path: "/Users/x/a.png", size: 9, arrayBuffer: async () => new ArrayBuffer(9) };
  const dropped = readDrop({ files: [folder, file] });
  assert.deepEqual(dropped.paths, ["/Users/x/survey", "/Users/x/a.png"], "both locations survive");
  assert.deepEqual(dropped.carried.map((c) => c.name), ["a.png"], "only the file has bytes to carry");
});

test("a file with no readable bytes falls back to its path alone", () => {
  const opaque = { name: "big.segy", path: "/Users/x/big.segy", size: 900 };
  const dropped = readDrop({ files: [opaque] });
  assert.deepEqual(dropped.paths, ["/Users/x/big.segy"]);
  assert.deepEqual(dropped.carried, [], "nothing that cannot produce bytes is carried");
});

test("a browser drop with no path is unchanged", () => {
  // The case that always worked: no location disclosed, bytes carried, names reported.
  const file = { name: "pasted.png", size: 3, arrayBuffer: async () => new ArrayBuffer(3) };
  const dropped = readDrop({ files: [file] });
  assert.deepEqual(dropped.paths, []);
  assert.deepEqual(dropped.names, ["pasted.png"]);
  assert.equal(dropped.carried.length, 1);
});

test("the old behaviour — path wins, bytes discarded — is what these tests exist to prevent", () => {
  /*
   * Written as an explicit contrast rather than left implicit. The single line that caused the bug was
   *   if (disclosed.length > 0) return { paths: disclosed, names: [], carried: [] };
   * and its whole cost is the empty `carried`, which is invisible in a diff and decisive at runtime.
   */
  const file = { name: "shot.png", path: "/Users/x/Downloads/shot.png", size: 4, arrayBuffer: async () => new ArrayBuffer(4) };
  const now = readDrop({ files: [file] });
  assert.notDeepEqual(now.carried, [], "a disclosed path must never empty the carried list again");
});
