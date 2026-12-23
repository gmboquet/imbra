export class PdfPageError extends Error {}

export interface Page {

  page: number;
  text: string;

  streams: number[];
}

export interface Paged {
  pages: Page[];

  order: "page-tree" | "object-order";

  unread: { page: number; because: string }[];
  says: string;
}

function objects(raw: string): Map<number, { body: string; at: number }> {
  const found = new Map<number, { body: string; at: number }>();
  for (const match of raw.matchAll(/(\d+)\s+\d+\s+obj((?:(?!endobj)[\s\S])*)endobj/g)) {
    found.set(Number(match[1]), { body: match[2] ?? "", at: match.index ?? 0 });
  }
  return found;
}

const references = (list: string): number[] =>
  [...list.matchAll(/(\d+)\s+\d+\s+R/g)].map((m) => Number(m[1]));

function pageTree(raw: string, all: Map<number, { body: string }>): number[] | null {
  const catalogue = [...all.entries()].find(([, o]) => /\/Type\s*\/Catalog\b/.test(o.body));
  const rootRef = catalogue === undefined ? null : /\/Pages\s+(\d+)\s+\d+\s+R/.exec(catalogue[1].body);
  const start = rootRef === null ? null : Number(rootRef[1]);
  if (start === null || !all.has(start)) return null;

  const order: number[] = [];
  const seen = new Set<number>();
  const walk = (id: number): boolean => {

    if (seen.has(id)) return false;
    seen.add(id);
    const node = all.get(id);
    if (node === undefined) return false;
    if (/\/Type\s*\/Page\b(?!s)/.test(node.body)) { order.push(id); return true; }
    const kids = /\/Kids\s*\[([\s\S]*?)\]/.exec(node.body);
    if (kids === null) return false;
    for (const kid of references(kids[1] ?? "")) {
      if (!walk(kid)) return false;
    }
    return true;
  };
  return walk(start) && order.length > 0 ? order : null;
}

function contentsOf(body: string): number[] {
  const single = /\/Contents\s+(\d+)\s+\d+\s+R/.exec(body);
  if (single !== null) return [Number(single[1])];
  const array = /\/Contents\s*\[([\s\S]*?)\]/.exec(body);
  return array === null ? [] : references(array[1] ?? "");
}

export function pagesOf(
  buffer: Buffer,
  decode: (stream: Buffer, header: string) => { text: string; unread: string | null },
): Paged {
  const raw = buffer.toString("latin1");
  const all = objects(raw);
  if (all.size === 0) throw new PdfPageError("no PDF objects found; this is not a PDF this can page.");

  const walked = pageTree(raw, all);
  const order = walked ?? [...all.entries()].filter(([, o]) => /\/Type\s*\/Page\b(?!s)/.test(o.body)).map(([n]) => n);
  if (order.length === 0) throw new PdfPageError("this PDF declares no page objects.");

  const bodies = new Map<number, { body: Buffer; header: string }>();
  for (const match of raw.matchAll(/(\d+)\s+\d+\s+obj((?:(?!endobj)[\s\S])*?)stream\r?\n?/g)) {
    const id = Number(match[1]);
    const from = (match.index ?? 0) + match[0].length;
    const to = raw.indexOf("endstream", from);
    if (to < 0) continue;
    bodies.set(id, { body: buffer.subarray(from, to), header: match[2] ?? "" });
  }

  const pages: Page[] = [];
  const unread: { page: number; because: string }[] = [];
  for (const [index, id] of order.entries()) {
    const page = index + 1;
    const streams = contentsOf(all.get(id)?.body ?? "");
    const parts: string[] = [];
    const problems: string[] = [];
    for (const stream of streams) {
      const found = bodies.get(stream);
      if (found === undefined) { problems.push(`content object ${stream} is not in this file`); continue; }
      const read = decode(found.body, found.header);
      if (read.unread !== null) problems.push(read.unread);
      if (read.text !== "") parts.push(read.text);
    }
    const text = parts.join(" ").replace(/[ \t]+/g, " ").trim();

    pages.push({ page, text, streams });
    if (text === "") {
      unread.push({ page, because: problems.length > 0 ? problems.join("; ") : "no text-drawing operators on this page" });
    }
  }

  const empty = unread.length;
  return {
    pages,
    order: walked === null ? "object-order" : "page-tree",
    unread,
    says:
      `${pages.length} page${pages.length === 1 ? "" : "s"}` +
      (walked === null
        ? ", numbered by object order because the page tree could not be walked — these numbers may not " +
          "match what a viewer shows, and a citation into them should say so"
        : ", in the order the page tree gives, which is the order a viewer shows") +
      `. ${empty === 0 ? "Every page yielded text." : `${empty} yielded none: ${unread.slice(0, 3).map((u) => `page ${u.page} (${u.because})`).join(", ")}${empty > 3 ? ", and others" : ""}.`}`,
  };
}
