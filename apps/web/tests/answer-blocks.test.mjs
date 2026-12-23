import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { answerBlocks, inlineRuns } from "../dist/src/answer-blocks.js";
import { readResearchRun } from "../dist/src/research-run.js";

/**
 * The answer is a report, and the offsets are what make it clickable.
 *
 * Every block here is a span into the original string rather than a copy of it, because the reasoning
 * panel underlines each quantitative figure where it sits and binds it to the call behind it. A parser
 * that rewrote the text — even to strip a pair of asterisks — would break every one of those bindings,
 * so the property worth asserting hardest is that the spans still address the source.
 */

const FIXTURE = join(
  dirname(dirname(fileURLToPath(import.meta.url))),
  "..",
  "reference-fixtures",
  "research-run.reference.json",
);
const run = readResearchRun(JSON.parse(readFileSync(FIXTURE, "utf8")), "run-reference");

const text = (source, span) => source.slice(span.start, span.end);

test("headings, paragraphs and rules are told apart", () => {
  const source = "# Findings\n\nThe level rose.\n\n---\n\n## Detail\n";
  const blocks = answerBlocks(source);
  assert.deepEqual(blocks.map((b) => b.kind), ["heading", "paragraph", "rule", "heading"]);
  assert.equal(text(source, blocks[0]), "Findings");
  assert.equal(blocks[0].level, 1);
  assert.equal(text(source, blocks[1]), "The level rose.");
  assert.equal(blocks[3].level, 2);
});

test("a pipe table needs its alignment row, so a sentence with a bar stays a sentence", () => {
  // Without the requirement, "precipitation | temperature" in prose becomes a two-column table with
  // no heading, and the sentence the model wrote disappears into it.
  const prose = answerBlocks("We compared precipitation | temperature over the window.");
  assert.deepEqual(prose.map((b) => b.kind), ["paragraph"]);

  const source = "| event | mag |\n|---|---:|\n| sim7000east | 2.6 |\n| sim7001west | 1.7 |\n";
  const table = answerBlocks(source)[0];
  assert.equal(table.kind, "table");
  assert.deepEqual(table.header.map((c) => text(source, c)), ["event", "mag"]);
  assert.deepEqual(table.rows.map((row) => row.map((c) => text(source, c))), [
    ["sim7000east", "2.6"],
    ["sim7001west", "1.7"],
  ]);
});

test("lists keep their items as spans, without their markers", () => {
  const source = "- Open: XY.S01\n- Closed: XY.S02\n";
  const list = answerBlocks(source)[0];
  assert.equal(list.kind, "list");
  assert.equal(list.ordered, false);
  assert.deepEqual(list.items.map((i) => text(source, i)), ["Open: XY.S01", "Closed: XY.S02"]);
  assert.equal(answerBlocks("1. First\n2. Second\n")[0].ordered, true);
});

test("a code fence is kept verbatim and never parsed as anything else", () => {
  const source = "```json\n{ \"a\": 1 }\n# not a heading\n```\n";
  const block = answerBlocks(source)[0];
  assert.equal(block.kind, "code");
  assert.equal(block.language, "json");
  assert.match(text(source, block), /# not a heading/);
});

test("a figure inside a block wins over the emphasis around it", () => {
  /*
   * `**758.92**` has to stay a click target bound to its call. If the marks are consumed first the
   * number ends up inside a `<strong>` with no binding, and the reader cannot reach the call at all —
   * which is the one thing the answer tab exists for.
   */
  const source = "The fused mean was **758.92** Mm3.";
  const at = source.indexOf("758.92");
  const runs = inlineRuns(source, { start: 0, end: source.length }, [{ start: at, end: at + 6 }]);
  const figure = runs.find((r) => r.kind === "figure");
  assert.ok(figure, "the figure must survive the emphasis around it");
  assert.equal(text(source, figure), "758.92");
});

test("emphasis away from a figure still renders as emphasis", () => {
  const source = "A **bold** claim with `code`.";
  const kinds = inlineRuns(source, { start: 0, end: source.length }, []).map((r) => r.kind);
  assert.ok(kinds.includes("strong"));
  assert.ok(kinds.includes("code"));
});

test("an unclosed mark is text, not a mark swallowing the rest of the line", () => {
  const source = "Two ** three four";
  const runs = inlineRuns(source, { start: 0, end: source.length }, []);
  assert.deepEqual(runs.map((r) => r.kind), ["text"]);
  assert.equal(text(source, runs[0]), source);
});

test("the synthetic answer parses into a document without losing a character", () => {
  const blocks = answerBlocks(run.answer);
  assert.ok(blocks.filter((b) => b.kind === "table").length >= 3, "the answer's measurements are in tables");
  assert.ok(blocks.filter((b) => b.kind === "heading").length >= 5);
  // Nothing addresses outside the source, which is what keeps the figure offsets meaningful.
  const spans = blocks.flatMap((b) =>
    b.kind === "table"
      ? [...b.header, ...b.rows.flat()]
      : b.kind === "list"
        ? b.items
        : b.kind === "rule"
          ? []
          : [b],
  );
  for (const span of spans) {
    assert.ok(span.start >= 0 && span.end <= run.answer.length && span.end >= span.start);
  }
});

test("every figure the run found still lands inside a block", () => {
  // The panel underlines figures by walking blocks, so a figure in no block is one the reader can
  // neither see marked nor click through.
  const blocks = answerBlocks(run.answer);
  const spans = blocks.flatMap((b) =>
    b.kind === "table"
      ? [...b.header, ...b.rows.flat()]
      : b.kind === "list"
        ? b.items
        : b.kind === "rule"
          ? []
          : [b],
  );
  const placed = run.figures.filter((figure) =>
    spans.some((span) => figure.start >= span.start && figure.end <= span.end),
  );
  assert.equal(
    placed.length,
    run.figures.length,
    `${run.figures.length - placed.length} of ${run.figures.length} figures fell outside every block`,
  );
});
