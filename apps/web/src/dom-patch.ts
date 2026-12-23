/**
 * Redrawing a region without replacing what did not change.
 *
 * The transcript is rebuilt from the workbench every few seconds and was put back with
 * `replaceChildren` each time. It is a live region, so a screen reader was handed the whole
 * conversation as removed and added again on every refresh: idle for thirty-one seconds, three batches,
 * 1,251 characters, with nothing said. What is identical stays exactly where it is; only what differs is
 * swapped, and a list is compared item by item, so a new message is the only thing that arrives.
 */

interface Comparable {
  tagName: string;
  className: string;
  id: string;
  textContent: string | null;
  children: ArrayLike<Element>;
  getAttribute(name: string): string | null;
}

const PROPERTIES = ["hidden", "disabled", "checked", "value"] as const;

/**
 * The class as written, as a string.
 *
 * An SVG element's `className` is an `SVGAnimatedString` object, never `===` another element's, so an
 * element holding an icon — and every ancestor of it — compared as changed and was handed over again on
 * every refresh. On screen that is the reply flickering once a heartbeat. Only a browser shows it: the
 * test fixture's elements carry a plain string, and `sameElement` agreed with itself there.
 */
function classOf(element: Element): string {
  const held = (element as unknown as { className?: unknown }).className;
  return typeof held === "string" ? held : element.getAttribute("class") ?? "";
}

function attributesOf(element: Element): string {
  const named = element as Element & { getAttributeNames?: () => string[] };
  const listed = typeof named.getAttributeNames === "function"
    ? named.getAttributeNames().map((name) => `${name}=${element.getAttribute(name)}`)
    : [...((element as unknown as { attributes?: Map<string, string> }).attributes ?? new Map())].map(([name, value]) => `${name}=${value}`);
  const dataset = (element as HTMLElement).dataset ?? {};
  const properties = PROPERTIES.map((key) => `${key}:${String((element as unknown as Record<string, unknown>)[key] ?? "")}`);
  return JSON.stringify([listed.sort(), Object.entries(dataset).sort(), properties]);
}

/** Capture the presentation before local controls decorate it, without retaining another DOM tree. */
export function elementSignature(element: Element): string {
  const nodes: unknown[] = [];
  const visit = (node: Element): void => {
    nodes.push([node.tagName, classOf(node), node.id, node.textContent ?? "", attributesOf(node), node.children.length]);
    for (const child of Array.from(node.children)) visit(child);
  };
  visit(element);
  return JSON.stringify(nodes);
}

/** Whether two elements would put the same thing on the page. */
export function sameElement(a: Element, b: Element): boolean {
  const left = a as unknown as Comparable;
  const right = b as unknown as Comparable;
  if (left.tagName !== right.tagName || classOf(a) !== classOf(b) || left.id !== right.id) return false;
  if ((left.textContent ?? "") !== (right.textContent ?? "")) return false;
  if (attributesOf(a) !== attributesOf(b)) return false;
  if (left.children.length !== right.children.length) return false;
  for (let i = 0; i < left.children.length; i += 1) {
    if (!sameElement(left.children[i]!, right.children[i]!)) return false;
  }
  return true;
}

const LISTS = new Set(["ol", "ul"]);

/**
 * Make `parent`'s children look like `next`, touching only what differs.
 *
 * A list whose own attributes are unchanged is patched item by item rather than swapped whole, which is
 * what keeps an unchanged conversation from being handed over again because one message was added.
 */
export function patchChildren(parent: Element, next: readonly Element[]): void {
  const current = Array.from(parent.children);
  next.forEach((node, index) => {
    const old = current[index];
    if (old === undefined) {
      parent.append(node);
      return;
    }
    if (sameElement(old, node)) return;
    if (LISTS.has(old.tagName.toLowerCase()) && old.tagName === node.tagName && classOf(old) === classOf(node) &&
      attributesOf(old) === attributesOf(node)) {
      patchChildren(old, Array.from(node.children));
      return;
    }
    old.before(node);
    old.remove();
  });
  for (const extra of current.slice(next.length)) extra.remove();
}
