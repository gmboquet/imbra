/**
 * The files an answer drew on, opened from the answer.
 *
 * A reply says where a value came from -- "porosity.csv (field porosity = 0.18)" -- and the name was
 * text: checking it meant finding the file in the Library by hand. A run's context manifest records the
 * path of every passage it was given, so a name the reply mentions can open the file it names.
 *
 * Only names the run itself read are linked, and only names that point at one file: two readings of
 * `notes.txt` from different folders leave the name as text rather than open the wrong one.
 */

/** Name → path for the files a run's context says it read: a snapshot's `included`, or a change's `entered`. */
export function sourceFilesOf(payload: unknown): Record<string, string> | null {
  const record = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  const included = Array.isArray(record["included"]) ? record["included"] : record["entered"];
  if (!Array.isArray(included)) return null;
  const byName = new Map<string, string | null>();
  for (const entry of included) {
    const path = entry && typeof entry === "object" ? (entry as Record<string, unknown>)["path"] : null;
    if (typeof path !== "string" || path === "") continue;
    const name = path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
    // A name needs an extension to be told from an ordinary word in the reply.
    if (!/\.[A-Za-z0-9]{1,8}$/.test(name)) continue;
    const seen = byName.get(name);
    byName.set(name, seen === undefined || seen === path ? path : null);
  }
  const files = Object.fromEntries([...byName].filter((pair): pair is [string, string] => pair[1] !== null));
  return Object.keys(files).length > 0 ? files : null;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export type Mention = { text: string } | { name: string; path: string };

/**
 * A piece of text split where it names a known file.
 *
 * A name inside a longer word or path (`old-porosity.csv`, `porosity.csv.bak`, `data/porosity.csv`) is
 * not the file and is left as text; a name followed by the end of a sentence is.
 */
export function fileMentions(text: string, files: Readonly<Record<string, string>>): Mention[] {
  const names = Object.keys(files).sort((a, b) => b.length - a.length);
  if (names.length === 0) return [{ text }];
  const pattern = new RegExp(`(?<![\\w./\\\\-])(${names.map(escape).join("|")})(?![\\w/\\\\-]|\\.\\w)`, "g");
  const pieces: Mention[] = [];
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0, name = match[1]!;
    if (start > at) pieces.push({ text: text.slice(at, start) });
    pieces.push({ name, path: files[name]! });
    at = start + name.length;
  }
  if (at < text.length || pieces.length === 0) pieces.push({ text: text.slice(at) });
  return pieces;
}

/**
 * Turn each mention of a known file name inside `target` into a button that opens it.
 *
 * Walks the text already rendered -- prose, emphasis and code spans alike -- so the formatting rules
 * stay where they are. Code blocks, buttons and links are left alone.
 */
export function linkSourceFiles(target: Node, files: Readonly<Record<string, string>>, open: (path: string, origin: HTMLElement) => void): void {
  if (Object.keys(files).length === 0) return;
  const visit = (node: Node): void => {
    if (node.nodeType === 3) {
      const pieces = fileMentions(node.textContent ?? "", files);
      if (pieces.length === 1 && "text" in pieces[0]!) return;
      (node as ChildNode).replaceWith(...pieces.map((piece) => {
        if ("text" in piece) return document.createTextNode(piece.text);
        const link = document.createElement("button");
        link.type = "button";
        link.className = "file-link";
        link.textContent = piece.name;
        link.title = piece.path;
        link.addEventListener("click", () => open(piece.path, link));
        return link;
      }));
      return;
    }
    if (node.nodeType === 1 && ["BUTTON", "A", "PRE"].includes((node as Element).tagName)) return;
    for (const child of [...node.childNodes]) visit(child);
  };
  visit(target);
}

/** The digest identifies a cited passage even when the model mistypes the optional kind prefix. */
const CITED_ID = /\[((?:[a-z]{1,12}:)?[0-9a-f]{12,64}(?:~\d+)?(?:#r[\w.-]+)?)\]/;
/** The same, followed by a comma and a file's name, which says where it came from on its own. */
const CITED_BESIDE_NAME = /\[(?:[a-z]{1,12}:)?[0-9a-f]{12,64}(?:~\d+)?(?:#r[\w.-]+)?\]\s*,\s*(?=[\w.-]+\.[A-Za-z0-9]{1,8}(?![\w/-]))/g;

/** Hide IDs beside file names and keep standalone IDs for passage links. Split citations before linking files. */
export type Cited = { text: string } | { id: string };

/** A piece of prose split where it cites an item by id, with an id beside a file's name gone. */
export function citedIds(prose: string): Cited[] {
  let rest = prose.replace(CITED_BESIDE_NAME, "");
  const pieces: Cited[] = [];
  for (let match = CITED_ID.exec(rest); match !== null; match = CITED_ID.exec(rest)) {
    if (match.index > 0) pieces.push({ text: rest.slice(0, match.index) });
    pieces.push({ id: match[1]! });
    rest = rest.slice(match.index + match[0].length);
  }
  if (rest !== "" || pieces.length === 0) pieces.push({ text: rest });
  return pieces;
}

export function quietItemIds(target: Node, word = "passage"): void {
  const visit = (node: Node): void => {
    if (node.nodeType === 3) {
      const before = node.textContent ?? "";
      const pieces = citedIds(before);
      if (pieces.length === 1 && "text" in pieces[0]!) {
        if (pieces[0].text !== before) node.textContent = pieces[0].text;
        return;
      }
      (node as ChildNode).replaceWith(...pieces.map((piece) => {
        if ("text" in piece) return document.createTextNode(piece.text);
        const mark = document.createElement("span");
        mark.className = "cited-passage";
        mark.textContent = word;
        mark.title = piece.id;
        return mark;
      }));
      return;
    }
    if (node.nodeType === 1 && ["BUTTON", "A", "PRE", "CODE"].includes((node as Element).tagName)) return;
    for (const child of Array.from(node.childNodes ?? [])) visit(child);
  };
  visit(target);
}

/** Whether a reply's text cites anything by id, so the walk above runs only where it has work. */
export function citesIds(text: string): boolean {
  return CITED_ID.test(text);
}

interface ReplyPost { eventType: string; subjectId?: string | null; contextReceipt?: { payload: Record<string, unknown> }; sourceFiles?: Record<string, string> }

/**
 * Give each reply the files its run read, from the context kept on the message that started the run.
 *
 * The manifest event itself is no help by then: a long reply streams one event per piece of text, and
 * the run's manifest has left the client's window of recent events before the reply is complete. The
 * message that started the run keeps its context receipt in the archive, and the reply shares its run.
 */
export function withSourceFiles<T extends ReplyPost>(posts: readonly T[]): T[] {
  const byRun = new Map<string, Record<string, string>>();
  for (const post of posts) {
    if (!post.subjectId || !post.contextReceipt) continue;
    const files = sourceFilesOf(post.contextReceipt.payload);
    if (files) byRun.set(post.subjectId, files);
  }
  if (byRun.size === 0) return [...posts];
  return posts.map((post) => {
    const files = post.eventType === "assistant_text" && !post.sourceFiles && post.subjectId ? byRun.get(post.subjectId) : undefined;
    return files ? { ...post, sourceFiles: files } : post;
  });
}
