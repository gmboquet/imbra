/*
 * The diagnostic sections under Settings › Advanced runtime settings, one line each while closed.
 *
 * Opened, that section was a single block about 12,700 pixels tall: stored knowledge, the transcripts,
 * the recogniser, training, what was noticed, routing, tool policy and calibration, one after another
 * with nothing to find a place by. Each is now a section of its own that opens on its heading, and
 * while it is closed the heading is followed by the sentence that says where that panel stands.
 *
 * The sentence is taken from what the panel drew rather than worded a second time here. Each panel
 * already opens with the line that says where it stands, and a second wording would drift from it.
 */

interface Diagnostic {
  /** The id of the container the panel is drawn into; its status line has the id plus "-status". */
  id: string;
  /** Which element the panel drew holds its lead sentence. The first paragraph when none matches. */
  lead?: (element: HTMLElement) => boolean;
  /** For a panel whose lead is a list rather than a sentence. */
  line?: (body: HTMLElement) => string;
}

const hasClass = (name: string) => (element: HTMLElement): boolean =>
  String(element.className ?? "").split(/\s+/).includes(name);

const isParagraph = (element: HTMLElement): boolean => String(element.tagName ?? "").toLowerCase() === "p";

/** Every element under `root`, depth first, in document order. */
function* descendants(root: HTMLElement): Generator<HTMLElement> {
  for (const child of Array.from(root.children ?? [])) {
    if (!child || typeof child !== "object") continue;
    yield child as HTMLElement;
    yield* descendants(child as HTMLElement);
  }
}

function first(root: HTMLElement, match: (element: HTMLElement) => boolean): HTMLElement | null {
  for (const element of descendants(root)) if (match(element)) return element;
  return null;
}

const oneLine = (text: string | null | undefined): string => (text ?? "").replace(/\s+/g, " ").trim();

/**
 * What an element says, without the words on its buttons.
 *
 * Found on 2026-09-29: the stored-knowledge line ends in an "Open Facts" button, and its closed section
 * read "…where it can be corrected or retired.Open Facts" — a sentence and a control run together.
 * Walked by node where the document has them, and by element where it has only those.
 */
function spoken(element: HTMLElement): string {
  if (String(element.tagName ?? "").toLowerCase() === "button") return " ";
  const nodes = element.childNodes;
  if (nodes && nodes.length > 0) {
    return Array.from(nodes).map((node) => node.nodeType === 3 ? node.nodeValue ?? ""
      : node.nodeType === 1 ? spoken(node as HTMLElement) : "").join("");
  }
  return [element.textContent ?? "", ...Array.from(element.children ?? []).map((child) => spoken(child as HTMLElement))].join(" ");
}

export const DIAGNOSTICS: readonly Diagnostic[] = [
  { id: "admin-stored", lead: (element) => element.dataset?.["storedCount"] !== undefined },
  {
    id: "admin-history",
    // The harnesses whose transcripts were found, which is what somebody scanning the page wants.
    line: (body) => {
      const names: string[] = [];
      for (const element of descendants(body)) {
        const harness = element.dataset?.["harness"];
        if (harness !== undefined && !names.includes(harness)) names.push(harness);
      }
      return names.join(" · ");
    },
  },
  { id: "admin-recogniser" },
  { id: "admin-ground" },
  { id: "admin-training", lead: hasClass("admin-corpus") },
  { id: "admin-learning", lead: (element) => element.dataset?.["noticed"] === "summary" },
  {
    id: "admin-routing",
    // Replies waiting for a verdict come first when there are any: they are what the section asks of
    // the person, and closed, the counts above them said nothing of it.
    line: (body) => {
      const waiting = first(body, (element) => element.dataset?.["routing"] === "to-judge");
      return waiting ? oneLine(first(waiting, isParagraph)?.textContent) : "";
    },
    lead: (element) => element.dataset?.["routing"] === "counts",
  },
  { id: "admin-tool-policy", lead: hasClass("admin-noticed") },
  // The verdict when calibration is measured; otherwise the one sentence saying it is not.
  { id: "admin-calibration", lead: (element) => element.dataset?.["calibration"] !== undefined },
];

/** The line a closed section shows beside its heading. */
export function diagnosticStatus(body: HTMLElement, diagnostic: Diagnostic): string {
  if (diagnostic.line) {
    const line = oneLine(diagnostic.line(body));
    if (line !== "") return line;
  }
  const lead = (diagnostic.lead && first(body, diagnostic.lead)) ?? first(body, isParagraph);
  return lead ? oneLine(spoken(lead)) : "";
}

/** Fill each section's status line from the panel drawn under it. Run after the panels are drawn. */
export function summariseDiagnostics(root: HTMLElement): void {
  for (const diagnostic of DIAGNOSTICS) {
    const body = root.querySelector<HTMLElement>(`#${diagnostic.id}`);
    const status = root.querySelector<HTMLElement>(`#${diagnostic.id}-status`);
    if (!body || !status) continue;
    const line = diagnosticStatus(body, diagnostic);
    if (status.textContent !== line) status.textContent = line;
    // Cut to one line on screen, so the whole sentence is kept where a pointer can read it.
    if (line === "") status.removeAttribute("title");
    else status.setAttribute("title", line);
  }
}
