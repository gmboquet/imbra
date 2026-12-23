import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";
import { lastReadLine, readHistorySources, renderHistory, sizeInWords, sourceLine } from "../dist/src/history.js";

function collect(node, predicate, found = []) {
  if (predicate(node)) found.push(node);
  for (const child of node.children ?? []) collect(child, predicate, found);
  return found;
}

const text = (root) => collect(root, () => true).map((n) => n.textContent).join(" ");

// A synthetic history with a monthly date range and one unusually large session.
const SOURCES = [{
  harness: "local-cli",
  root: "/synthetic/history/sessions",
  sessions: 24,
  bytes: 1_610_612_736,
  largest_bytes: 268_435_456,
  newest: "2030-03-05T12:00:00.000Z",
  oldest: "2030-02-03T09:00:00.000Z",
  summary: "24 sample sessions occupy 1.5 GB.",
}];

test("gigabytes are shown as gigabytes", () => {
  assert.equal(sizeInWords(SOURCES[0].bytes), "1.5 GB");
  assert.equal(sizeInWords(SOURCES[0].largest_bytes), "256 MB");
  assert.equal(sizeInWords(4096), "4 KB");
  assert.equal(sizeInWords(300), "300 bytes");
});

/*
 * The span matters as much as the size. Somebody deciding whether to import wants to know whether this
 * is last week or the last two years, because that is what decides whether the corpus describes how
 * they work now.
 */
test("a source says how many, how big, and over what period", () => {
  const line = sourceLine(readHistorySources(SOURCES)[0]);
  assert.match(line, /24 local-cli sessions/);
  assert.match(line, /1\.5 GB/);
  assert.match(line, /from 2030-02-03 to 2030-03-05/);
});

test("a single day is not described as a range", () => {
  const [one] = readHistorySources([{ ...SOURCES[0], sessions: 1, newest: "2030-03-05T12:00:00.000Z", oldest: "2030-03-05T09:00:00.000Z" }]);
  const line = sourceLine(one);
  assert.match(line, /1 local-cli session,/);
  assert.match(line, /from 2030-03-05\./);
  assert.doesNotMatch(line, / to /);
});

test("a machine with no transcripts says so, rather than showing an empty list", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderHistory(root, []);
  assert.match(text(root), /No harness transcripts were found/);
  assert.equal(collect(root, (n) => n.dataset?.importHistory !== undefined).length, 0,
    "nothing to import means nothing to press");
});

/*
 * This is somebody's whole working history. What is taken and what is not belongs on screen next to
 * the button, not in a footnote under it — and the reasoning is the part that most needs saying,
 * because a transcript holds what the model worked out privately as well as what it said.
 */
test("the panel says what is taken and what is not, before the button", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderHistory(root, readHistorySources(SOURCES));
  const rendered = text(root);
  assert.match(rendered, /tool calls and their outcomes/);
  // Importing calls and indexing transcripts have different retention rules.
  assert.match(rendered, /the reasoning that chose each one/);
  assert.doesNotMatch(rendered, /never becomes a stored claim/);
  assert.match(rendered, /also read into the knowledge store/);
  assert.match(rendered, /marked as reasoning so it is never quotable as a reply/);
  assert.match(rendered, /recalled into a model's context/);
  assert.match(rendered, /tools this runtime does not have are left behind/);
  assert.match(rendered, /stays on this machine/);
  assert.match(rendered, /safe to run more than once/);
});

// "On this machine" is a claim somebody should be able to check.
test("the path is shown, not just asserted", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderHistory(root, readHistorySources(SOURCES));
  assert.ok(text(root).includes(SOURCES[0].root));
});

test("a source with transcripts offers the import", () => {
  const { FakeElement } = installFakeDOM();
  const root = new FakeElement("section");
  renderHistory(root, readHistorySources(SOURCES));
  assert.equal(collect(root, (n) => n.dataset?.importHistory !== undefined).length, 1);
  assert.equal(collect(root, (n) => n.dataset?.harness === "local-cli").length, 1);
});

test("a malformed or older document renders as nothing found rather than throwing", () => {
  for (const raw of [undefined, null, "nonsense", 42, {}, [{}], [{ harness: 7 }]]) {
    const { FakeElement } = installFakeDOM();
    const root = new FakeElement("section");
    assert.doesNotThrow(() => renderHistory(root, readHistorySources(raw)), `on ${JSON.stringify(raw)}`);
  }
  assert.deepEqual(readHistorySources([{ root: "/x" }]), [], "a source with no harness name is not a source");
});

test("missing dates leave the span off rather than printing nothing-to-nothing", () => {
  const [undated] = readHistorySources([{ ...SOURCES[0], newest: null, oldest: null }]);
  const line = sourceLine(undated);
  assert.match(line, /24 local-cli sessions, 1\.5 GB\./);
  assert.doesNotMatch(line, /from/);
});

/*
 * The panel offered a button for something the daemon already does on a timer.
 *
 * A first run showed "Import from these transcripts" above a corpus already holding twenty-five
 * thousand calls nobody had pressed anything for, because the panel described the button and never
 * mentioned the timer. Somebody reading it would reasonably conclude nothing had been imported.
 */
test("once a scrape has happened, the panel says so in words rather than a timestamp", () => {
  const now = Date.parse("2030-03-06T06:00:00.000Z");
  assert.match(lastReadLine("2030-03-06T05:56:00.000Z", now), /last 4 minutes ago/);
  assert.match(lastReadLine("2030-03-06T05:56:00.000Z", now), /every quarter of an hour/);
  assert.match(lastReadLine("2030-03-06T05:59:45.000Z", now), /last just now/);
  assert.match(lastReadLine("2030-03-06T03:00:00.000Z", now), /last 3 hours ago/);
  assert.match(lastReadLine("2030-03-04T06:00:00.000Z", now), /last 2 days ago/);
  assert.match(lastReadLine("2030-03-05T06:00:00.000Z", now), /last 1 day ago/);
});

test("before anything has been read, no claim is made about it", () => {
  // "This is automatic" is a promise; "last read four minutes ago" is a fact. Only the fact is shown.
  for (const raw of [null, "", "not a date", "2030-13-45"]) assert.equal(lastReadLine(raw), null);
});

test("the automatic line appears above the button, and only when there is one to make", () => {
  const { FakeElement } = installFakeDOM();
  const sources = readHistorySources(SOURCES);

  const withRead = new FakeElement("div");
  renderHistory(withRead, sources, new Date().toISOString());
  assert.match(text(withRead), /read automatically/);

  const never = new FakeElement("div");
  renderHistory(never, sources, null);
  assert.doesNotMatch(text(never), /read automatically/);
  // The button is there either way: reading them now rather than waiting is still worth offering.
  assert.equal(collect(never, (n) => n.dataset?.importHistory === "true").length, 1);
});
