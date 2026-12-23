import assert from "node:assert/strict";
import test from "node:test";
import { LocalFolder } from "../dist/src/local-folder.js";

function sample(path, content, options = {}) {
  const file = new File([content], path.split("/").at(-1), options);
  const arrayBuffer = file.arrayBuffer.bind(file);
  Object.defineProperty(file, "webkitRelativePath", { value: path });
  file.reads = 0;
  file.arrayBuffer = () => { file.reads++; return arrayBuffer(); };
  return file;
}

test("directory review and name matching use metadata only and send just the named excerpt", async () => {
  const files = [
    sample("Study/data/values.CSV", "x,y\n2,4", { type: "text/csv" }),
    sample("Study/notes.md", "Not requested"),
    sample("Study/other/values.csv", "Separate file"),
  ];
  const folder = LocalFolder.from({ ...files, length: files.length });
  const question = "Please check data/values.csv.";
  assert.equal(folder.name, "Study");
  assert.equal(folder.count, 3);
  assert.deepEqual(folder.names(question), ["data/values.CSV"]);
  assert.deepEqual(folder.names("Check Study/data/values.CSV"), ["data/values.CSV"]);
  assert.deepEqual(folder.names("请读取notes.md中的数据"), ["notes.md"]);
  assert.deepEqual(folder.names("Compare values.CSV"), ["data/values.CSV", "other/values.csv"]);
  assert.deepEqual(files.map(file => file.reads), [0, 0, 0]);
  const text = await folder.context(question);
  assert.match(text, /\[data\/values.CSV\]\nx,y\n2,4/);
  assert.doesNotMatch(text, /Not requested|Separate file/);
  assert.deepEqual(files.map(file => file.reads), [1, 0, 0]);
});

test("a named but excluded or missing file cannot trigger a different read", async () => {
  const eligible = sample("Folder/report.txt", "Not requested");
  const folder = LocalFolder.from([eligible, sample("Folder/.secret/report.txt", "Excluded")]);
  for (const q of ["Read .env", "Read .secret/report.txt", "Read secret-report.txt", "read report.txt.bak", "check /report.txt", "check data.json", "where is missing.csv?"]) {
    assert.deepEqual(folder.names(q), []);
    await assert.rejects(folder.context(q), /No matching readable files/);
  }
  assert.equal(eligible.reads, 0);
});

test("hidden paths, traversal, sensitive names, control characters, large or incompatible files stay unread", async () => {
  const excluded = [
    ...[".hidden/file.md", "nested/.hidden.txt", "sub/../file.md", "settings/credentials.csv",
      "folder/.env.tsv", "Secrets.md", "nested/passWord.txt", "Personal API Keys.csv", "cookies.txt",
      "private/summary.txt", "wallet.md", "auth/export.tsv", "image.png", "item\n.txt", "sub\\path.txt",
      "odd\u202e.txt", "文件/．hidden.txt", "资料/密码.csv", "file.csv.zip"].map(path => sample("Folder/" + path, "Skip this")),
    sample("Folder/empty.txt", ""), sample("Folder/large.csv", "x".repeat(65537)),
    sample("Folder/fake.csv", "image", { type: "image/jpeg" }),
    sample("unscoped.txt", "No directory"), sample("/absolute/path.txt", "No root"),
  ];
  assert.throws(() => LocalFolder.from(excluded), /64 KiB/);
  const folder = LocalFolder.from([...excluded, sample("Folder/clean.tsv", "a\tb\n1\t2", { type: "text/tab-separated-values" })]);
  assert.equal(folder.count, 1);
  assert.deepEqual(folder.names("Summarize the data"), ["clean.tsv"]);
  assert.match(await folder.context("Summarize the data"), /a\tb\n1\t2/);
  assert.ok(excluded.every(file => file.reads === 0));
});

test("folder boundaries and collection size are checked before any reads", () => {
  const a = sample("Data/a.csv", "data");
  for (const list of [[], [a, a], [a, sample("Other/notes.md", "text")], [a, sample("Data/A.csv", "data")]]) {
    assert.throws(() => LocalFolder.from(list), /64 KiB/);
  }
  assert.throws(() => LocalFolder.from({ length: 501 }), /500/);
  assert.equal(a.reads, 0);
});

test("only the three reviewed files are read and headers fit into a 2400 character total", async () => {
  const files = ["d", "b", "c", "a"].map(name => sample("Test/" + name + ".md", "𝛼".repeat(12000)));
  const folder = LocalFolder.from(files);
  assert.deepEqual(folder.names("Read these notes"), ["a.md", "b.md", "c.md"]);
  const result = await folder.context("Read these notes");
  assert.ok(result.length <= 2400);
  assert.ok(result.isWellFormed());
  assert.deepEqual(files.map(file => file.reads), [0, 1, 1, 1]);
  for (const name of ["a.md", "b.md", "c.md"]) assert.ok(result.includes("[" + name + "]"));
  assert.equal((result.match(/…/g) ?? []).length, 3);
});

test("changed, empty and binary data never cause a substitute file to be read", async () => {
  const files = [
    sample("Test/a.md", " \n"), sample("Test/b.csv", "data\0data"),
    sample("Test/c.tsv", new Uint8Array([0xff, 0xf0])), sample("Test/d.txt", "Would be a substitution"),
  ];
  const folder = LocalFolder.from(files);
  await assert.rejects(folder.context("Summarize"), /No matching readable files/);
  assert.deepEqual(files.map(file => file.reads), [1, 1, 1, 0]);
  files[0].arrayBuffer = async () => { throw Error("gone"); };
  files[1].arrayBuffer = async () => new Uint8Array([65]).buffer;
  await assert.rejects(folder.context("Summarize"), /No matching readable files/);
  assert.equal(files[3].reads, 0);
});
