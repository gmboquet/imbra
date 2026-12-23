/**
 * The answer as the document it is, without losing where each character came from.
 *
 * A model's final answer is a report: headings, tables of measurements, bold emphasis on the numbers
 * that matter. Rendering its source as pre-wrapped text puts `| event | time (UTC) | lat/lon |` and
 * `**Catalogue**` on screen, which is not a hard read so much as a refusal to read it — a reviewer
 * looking for one figure in a table has to parse pipes by eye.
 *
 * The constraint that shapes this file: **every block keeps its offsets into the original string.**
 * The reasoning panel underlines each quantitative figure where it sits and binds it to the call that
 * produced it, and it can only do that if the rendered document still knows that the `758.92` on
 * screen is characters 4,102 to 4,108 of the answer. So nothing here rewrites text; it partitions it,
 * and every piece is a span the caller can intersect with the figures it already computed.
 *
 * Parsing is deliberately small and inert. No HTML is interpreted, ever — the renderer builds elements
 * and sets `textContent`, exactly as `safe-rich-text.ts` does, because the text is written by a model
 * and a model's output is not trusted markup.
 */

/** A half-open range of the source. Everything rendered is one of these, so offsets never go missing. */
export interface Span {
  start: number;
  end: number;
}

export type AnswerBlock =
  | ({ kind: "heading"; level: 1 | 2 | 3 } & Span)
  | ({ kind: "paragraph" } & Span)
  | ({ kind: "code"; language: string | null } & Span)
  | { kind: "list"; ordered: boolean; items: Span[] }
  | { kind: "table"; header: Span[]; rows: Span[][] }
  | { kind: "rule" };

const HEADING = /^(#{1,6})\s+/;
const BULLET = /^\s{0,3}[-*+]\s+/;
const NUMBERED = /^\s{0,3}\d+[.)]\s+/;
const RULE = /^\s{0,3}([-*_])\s*\1\s*\1[\s\-*_]*$/;
const FENCE = /^\s{0,3}```([A-Za-z0-9_+-]*)\s*$/;

/**
 * A table's alignment row: `|---|:--:|---:|`.
 *
 * Required before a row of pipes counts as a table. Without it, any prose line containing a vertical
 * bar starts one — and a model writing `precipitation | temperature` in a sentence would have that
 * sentence rendered as a two-column table with no heading.
 */
const ALIGNMENT = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

const trimmedSpan = (source: string, start: number, end: number): Span => {
  let from = start;
  let to = end;
  while (from < to && /\s/.test(source[from]!)) from += 1;
  while (to > from && /\s/.test(source[to - 1]!)) to -= 1;
  return { start: from, end: to };
};

/**
 * Split a table row on its pipes, as spans.
 *
 * The leading and trailing pipes are optional in every dialect anybody writes, so an empty first or
 * last cell produced by them is dropped — otherwise every table gains a blank column at each end.
 */
function cells(source: string, start: number, end: number): Span[] {
  const out: Span[] = [];
  let from = start;
  for (let at = start; at <= end; at += 1) {
    if (at === end || source[at] === "|") {
      out.push(trimmedSpan(source, from, at));
      from = at + 1;
    }
  }
  if (out.length > 0 && out[0]!.start === out[0]!.end) out.shift();
  if (out.length > 0 && out[out.length - 1]!.start === out[out.length - 1]!.end) out.pop();
  return out;
}

/**
 * Parse the answer into blocks, each carrying its offsets.
 *
 * Line-based and single-pass. Anything it does not recognise is a paragraph, which is the right
 * failure: an unrecognised construct renders as the text the model wrote rather than disappearing.
 */
export function answerBlocks(source: string): AnswerBlock[] {
  const blocks: AnswerBlock[] = [];
  const lines: Span[] = [];
  let at = 0;
  for (const line of source.split("\n")) {
    lines.push({ start: at, end: at + line.length });
    at += line.length + 1;
  }

  let paragraph: Span | null = null;
  const flush = (): void => {
    if (paragraph !== null) blocks.push({ kind: "paragraph", ...paragraph });
    paragraph = null;
  };

  for (let index = 0; index < lines.length; index += 1) {
    const span = lines[index]!;
    const text = source.slice(span.start, span.end);

    const fence = FENCE.exec(text);
    if (fence) {
      flush();
      const from = index + 1;
      let to = from;
      while (to < lines.length && !/^\s{0,3}```/.test(source.slice(lines[to]!.start, lines[to]!.end))) to += 1;
      blocks.push({
        kind: "code",
        language: fence[1] || null,
        start: lines[from]?.start ?? span.end,
        end: lines[Math.max(from, to - 1)]?.end ?? span.end,
      });
      index = to;
      continue;
    }

    if (text.trim() === "") {
      flush();
      continue;
    }

    if (RULE.test(text)) {
      flush();
      blocks.push({ kind: "rule" });
      continue;
    }

    const heading = HEADING.exec(text);
    if (heading) {
      flush();
      blocks.push({
        kind: "heading",
        // Four hashes and deeper are still the smallest heading; a report that nests six levels does
        // not need six sizes, and inventing them would put 9px type on the page.
        level: Math.min(3, heading[1]!.length) as 1 | 2 | 3,
        start: span.start + heading[0].length,
        end: span.end,
      });
      continue;
    }

    // A table: a row of pipes whose *next* line is an alignment row.
    const next = lines[index + 1];
    if (
      text.includes("|") &&
      next !== undefined &&
      ALIGNMENT.test(source.slice(next.start, next.end))
    ) {
      flush();
      const header = cells(source, span.start, span.end);
      const rows: Span[][] = [];
      let cursor = index + 2;
      while (cursor < lines.length) {
        const row = lines[cursor]!;
        const raw = source.slice(row.start, row.end);
        if (!raw.includes("|") || raw.trim() === "") break;
        rows.push(cells(source, row.start, row.end));
        cursor += 1;
      }
      blocks.push({ kind: "table", header, rows });
      index = cursor - 1;
      continue;
    }

    const bullet = BULLET.exec(text);
    const numbered = bullet ? null : NUMBERED.exec(text);
    if (bullet || numbered) {
      flush();
      const ordered = numbered !== null;
      const items: Span[] = [];
      let cursor = index;
      while (cursor < lines.length) {
        const row = lines[cursor]!;
        const raw = source.slice(row.start, row.end);
        const marker = ordered ? NUMBERED.exec(raw) : BULLET.exec(raw);
        if (!marker) break;
        items.push({ start: row.start + marker[0].length, end: row.end });
        cursor += 1;
      }
      blocks.push({ kind: "list", ordered, items });
      index = cursor - 1;
      continue;
    }

    // Ordinary prose. Consecutive lines join into one paragraph, which is what a blank line separates.
    paragraph = paragraph === null ? { ...span } : { start: paragraph.start, end: span.end };
  }
  flush();
  return blocks;
}

/* ------------------------------------------------------------------------------------ inline runs */

/**
 * What a stretch of text is, inside a block.
 *
 * `figure` is the one the reasoning panel cares about: a quantitative value the caller has already
 * located and bound to calls. The rest are emphasis, which is worth honouring because a model bolds
 * the number it wants read and stripping that removes an author's own signal.
 */
export type InlineRun =
  | ({ kind: "text" } & Span)
  | ({ kind: "strong" } & Span)
  | ({ kind: "emphasis" } & Span)
  | ({ kind: "code" } & Span)
  | ({ kind: "figure"; index: number } & Span);

const MARKS: Array<{ delimiter: string; kind: "strong" | "emphasis" | "code" }> = [
  { delimiter: "**", kind: "strong" },
  { delimiter: "`", kind: "code" },
  { delimiter: "*", kind: "emphasis" },
];

interface MarkRegion {
  kind: "strong" | "emphasis" | "code";
  /** The delimiters, which are never rendered. */
  openStart: number;
  innerStart: number;
  innerEnd: number;
  closeEnd: number;
}

/**
 * Find the emphasis in a span, before anything is cut for figures.
 *
 * Marks are scanned over the whole span in one pass so that a pair is matched as a pair. Doing it the
 * other way round — cutting on figures first and looking for marks inside each fragment — leaves the
 * opening `**` of `**57.3 km**` alone in its own fragment with nothing to close it, so it renders as
 * two literal asterisks beside the number. That is what the answer looked like on the first attempt:
 * a rendered document with sixty-eight stray delimiters in it.
 *
 * Non-nested and non-overlapping: the scan resumes after each closing delimiter. A model's report does
 * not nest emphasis, and supporting it would cost more than it is worth here.
 */
function scanMarks(source: string, span: Span): MarkRegion[] {
  const found: MarkRegion[] = [];
  let at = span.start;
  while (at < span.end) {
    const mark = MARKS.find((candidate) => source.startsWith(candidate.delimiter, at));
    if (!mark) {
      at += 1;
      continue;
    }
    const innerStart = at + mark.delimiter.length;
    const innerEnd = source.indexOf(mark.delimiter, innerStart);
    // Unclosed, or closing past the end of this block: literal text, not a mark swallowing the rest.
    if (innerEnd < 0 || innerEnd === innerStart || innerEnd + mark.delimiter.length > span.end) {
      at += 1;
      continue;
    }
    found.push({
      kind: mark.kind,
      openStart: at,
      innerStart,
      innerEnd,
      closeEnd: innerEnd + mark.delimiter.length,
    });
    at = innerEnd + mark.delimiter.length;
  }
  return found;
}

/**
 * Cut one block's span into runs: emphasis honoured, delimiters dropped, figures winning where they
 * overlap.
 *
 * Figures win because a figure is a click target bound to a call and emphasis is a font weight. A
 * `**758.92**` renders as an underlined, clickable figure inside a bold phrase rather than losing its
 * binding to the asterisks around it — and the asterisks themselves never reach the page either way.
 */
export function inlineRuns(
  source: string,
  span: Span,
  figures: ReadonlyArray<{ start: number; end: number }>,
): InlineRun[] {
  const marks = scanMarks(source, span);
  const inside = figures
    .map((figure, index) => ({ ...figure, index }))
    .filter((figure) => figure.start >= span.start && figure.end <= span.end)
    .sort((a, b) => a.start - b.start);

  /** Where a delimiter sits. Skipped entirely rather than emitted as text. */
  const hiddenAt = (at: number): number | null => {
    for (const mark of marks) {
      if (at >= mark.openStart && at < mark.innerStart) return mark.innerStart;
      if (at >= mark.innerEnd && at < mark.closeEnd) return mark.closeEnd;
    }
    return null;
  };
  const kindAt = (at: number): "text" | "strong" | "emphasis" | "code" => {
    for (const mark of marks) if (at >= mark.innerStart && at < mark.innerEnd) return mark.kind;
    return "text";
  };
  const figureAt = (at: number): (typeof inside)[number] | null =>
    inside.find((figure) => at >= figure.start && at < figure.end) ?? null;

  const out: InlineRun[] = [];
  let at = span.start;
  while (at < span.end) {
    const skipTo = hiddenAt(at);
    if (skipTo !== null) {
      at = skipTo;
      continue;
    }
    const figure = figureAt(at);
    if (figure) {
      out.push({ kind: "figure", index: figure.index, start: figure.start, end: figure.end });
      at = figure.end;
      continue;
    }
    const kind = kindAt(at);
    let to = at + 1;
    while (to < span.end && hiddenAt(to) === null && figureAt(to) === null && kindAt(to) === kind) {
      to += 1;
    }
    if (to > at) out.push({ kind, start: at, end: to });
    at = to;
  }
  return out;
}
