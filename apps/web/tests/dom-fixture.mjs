
/*
 * A `MutationObserver` that fires on the mutations this fixture models.
 *
 * The dock derives each panel's subtitle from its body: when a panel's request comes back and it
 * renders the answer, the dock re-reads the caption. Without an observer here that path is dark in
 * every test, which is how a title bar reading "nothing recorded" over 14,754 listed results reached
 * the running application with 1,524 tests passing.
 *
 * `childList` and `subtree` only. `characterData` is not modelled, because `textContent` is a plain
 * field on `FakeElement` and cannot be intercepted without changing how every existing test reads it
 * — and a panel that renders a result appends or replaces children, which this does see. A fixture
 * that claimed to model more than it does would be worse than one that says where it stops.
 */
const watchers = new Set();

function notifyMutation(node) {
  if (watchers.size === 0) return;
  let any = false;
  for (const watcher of watchers) {
    // The target itself changed, or — with `subtree` — something inside it did.
    let matches = node === watcher.target;
    if (!matches && watcher.options.subtree) {
      for (let at = node; at; at = at.parentElement) {
        if (at === watcher.target) { matches = true; break; }
      }
    }
    if (matches) { watcher.pending = true; any = true; }
  }
  if (!any) return;
  queueMicrotask(() => {
    for (const watcher of watchers) {
      if (!watcher.pending) continue;
      watcher.pending = false;
      watcher.callback([{ type: "childList", target: watcher.target }], watcher.observer);
    }
  });
}

/**
 * How many nodes are being observed right now.
 *
 * `MutationObserver` has no `unobserve`, so "did this stop watching what it tore down" cannot be
 * asked of the observer itself. Exposing the count is the only way a test can tell a dock that
 * released its panels from one still holding every body it ever mounted — and a leak no test can
 * observe is a leak that comes back.
 */
export function observedCount() {
  return watchers.size;
}

class FakeMutationObserver {
  constructor(callback) {
    this.callback = callback;
    this.entries = [];
  }
  observe(target, options = {}) {
    const entry = { target, options, callback: this.callback, observer: this, pending: false };
    this.entries.push(entry);
    watchers.add(entry);
  }
  disconnect() {
    for (const entry of this.entries) watchers.delete(entry);
    this.entries = [];
  }
  takeRecords() {
    return [];
  }
}

class FakeElement {
  constructor(tagName) {
    // Verbatim, so `createElement("li")` has tagName "li". The real DOM uppercases it; tests here match
    // on lowercase or call `.toLowerCase()`, and changing it now would be churn in every one of them.
    this.tagName = tagName;
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.className = "";
    /*
     * `classList`, backed by `className` so the two never disagree.
     *
     * The fixture had `className` alone, so any view written with `classList.add`/`toggle` — the more
     * natural API, and the one used for state a renderer flips on and off — threw
     * "Cannot read properties of undefined" and could only be checked in a browser. That is exactly
     * the code most worth testing: a class that marks a row as unavailable, or a line as still
     * working, is a claim about state that a screenshot cannot verify.
     */
    const classesOf = () => String(this.className).split(/\s+/).filter(Boolean);
    const write = (names) => { this.className = names.join(" "); };
    this.classList = {
      add: (...names) => {
        const have = classesOf();
        for (const name of names) if (!have.includes(name)) have.push(name);
        write(have);
      },
      remove: (...names) => write(classesOf().filter((c) => !names.includes(c))),
      contains: (name) => classesOf().includes(name),
      toggle: (name, force) => {
        const on = force === undefined ? !classesOf().includes(name) : force;
        if (on) this.classList.add(name);
        else this.classList.remove(name);
        return on;
      },
      get length() { return classesOf().length; },
    };
    this.id = "";
    this.tabIndex = 0;
    this.textContent = "";
    /*
     * The two properties every form control has before anybody types.
     *
     * A real `<input>` reports `""` and `false`, not `undefined`, and code written against the real
     * one reads `input.value.trim()` on its first paint. Without these the fixture threw on the first
     * line of every filter, sort and checkbox in the application — the controls whose whole purpose
     * is to change what a reader is being shown.
     */
    this.value = "";
    this.checked = false;
    this.focused = false;
    this.parentElement = null;
    /*
     * `style`, as a plain bag.
     *
     * There is no layout here and there never will be, so nothing reads these back for geometry. They
     * exist because a view that positions anything — a lane over a waveform, a flex basis on a dock
     * pane, the height of a virtualised spacer — assigns to `style` and would otherwise throw on the
     * first line, taking the whole panel out of reach of any test.
     */
    this.style = {};
    /*
     * Listeners, and the ability to fire one.
     *
     * The fixture had none, so every view built the way these are — a button that publishes a
     * selection, a tab that switches, a filter that repaints — threw on `addEventListener` and could
     * only be checked in a browser. That is precisely the code whose behaviour matters most: a chip
     * that says NOT RUN is a claim, and a claim is worth asserting on.
     */
    this.listeners = new Map();
  }

  addEventListener(type, handler) {
    const held = this.listeners.get(type) ?? [];
    held.push(handler);
    this.listeners.set(type, held);
  }

  removeEventListener(type, handler) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((held) => held !== handler));
  }

  /** Fire the handlers for one event type. Returns how many ran, so a test can say "nothing is bound". */
  dispatch(type, event = {}) {
    const held = [...(this.listeners.get(type) ?? [])];
    for (const handler of held) handler({ type, target: this, preventDefault() {}, ...event });
    return held.length;
  }

  /** No layout, so this records that it was asked for and does nothing. */
  scrollIntoView() {
    this.scrolledIntoView = true;
  }

  append(...children) {
    for (const child of children) if (child && typeof child === "object") child.parentElement = this;
    this.children.push(...children);
    notifyMutation(this);
  }

  prepend(...children) {
    for (const child of children) if (child && typeof child === "object") child.parentElement = this;
    this.children.unshift(...children);
    notifyMutation(this);
  }

  replaceChildren(...children) {
    for (const child of this.children) if (child && typeof child === "object") child.parentElement = null;
    for (const child of children) if (child && typeof child === "object") child.parentElement = this;
    this.children = [...children];
    notifyMutation(this);
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  hasAttribute(name) {
    return this.attributes.has(name);
  }

  /*
   * Enough of a selector engine for the shapes this app actually uses.
   *
   * It understood exactly one — `[data-event-id="..."]` — so any code doing its own lookup found
   * nothing under test and the test passed anyway, on a null the production path would never see.
   * Tag names, attribute presence, attribute equality, ids and classes cover everything here; anything
   * else throws rather than quietly returning null, because a selector this cannot parse is a test
   * asserting against a lookup that did not happen.
   */
  querySelector(selector) {
    const matches = matcher(selector);
    const visit = (node) => {
      if (node !== this && matches(node)) return node;
      for (const child of node.children ?? []) {
        const found = visit(child);
        if (found) return found;
      }
      return null;
    };
    return visit(this);
  }

  querySelectorAll(selector) {
    const matches = matcher(selector);
    const found = [];
    const visit = (node) => {
      if (node !== this && matches(node)) found.push(node);
      for (const child of node.children ?? []) visit(child);
    };
    visit(this);
    return found;
  }

  /**
   * Insert beside this node, in the parent that holds it.
   *
   * Six tests failed with "container.before is not a function": views that place a banner or a notice
   * next to something they did not create reach for `before`, and the fixture modelled only `append`,
   * `prepend` and `replaceChildren`. A fixture missing a method the real DOM has does not test less,
   * it fails differently — and a red test nobody can act on is worse than a missing one.
   */
  before(...nodes) {
    const parent = this.parentElement;
    if (!parent) return;
    const at = parent.children.indexOf(this);
    for (const node of nodes) if (node && typeof node === "object") node.parentElement = parent;
    parent.children.splice(at < 0 ? parent.children.length : at, 0, ...nodes);
  }

  after(...nodes) {
    const parent = this.parentElement;
    if (!parent) return;
    const at = parent.children.indexOf(this);
    for (const node of nodes) if (node && typeof node === "object") node.parentElement = parent;
    parent.children.splice(at < 0 ? parent.children.length : at + 1, 0, ...nodes);
  }

  /** Detach from whichever parent holds this. Needed by anything that closes what it opened. */
  remove() {
    const parent = this.parentElement;
    if (!parent) return;
    parent.children = parent.children.filter((c) => c !== this);
    this.parentElement = null;
    notifyMutation(parent);
  }

  /*
   * The document this node belongs to.
   *
   * `panel-map` asks `slider.ownerDocument.activeElement === slider` to decide whether to restore
   * focus after a repaint, which threw here because the fixture had no such property. A getter rather
   * than a field so it always names the current fake document.
   */
  get ownerDocument() {
    return globalThis.document ?? null;
  }

  focus() {
    this.focused = true;
    if (globalThis.document) globalThis.document.activeElement = this;
  }

  /** A textarea's caret. No layout here, so it records the intent and nothing more. */
  setSelectionRange(start, end) {
    this.selectionStart = start;
    this.selectionEnd = end;
  }
}

/** Turn one simple selector into a predicate, or refuse to guess. */
function matcher(selector) {
  const one = selector.trim();
  if (/^[a-zA-Z][\w-]*(?:\s*,\s*[a-zA-Z][\w-]*)+$/.test(one)) {
    const alternatives = one.split(",").map(matcher);
    return node => alternatives.some(matches => matches(node));
  }
  const attribute = one.match(/^\[([a-z-]+)(?:="(.*)")?\]$/);
  if (attribute) {
    const [, name, value] = attribute;
    const key = name.startsWith("data-")
      ? name.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())
      : null;
    return (node) => {
      const held = key !== null ? node.dataset?.[key] : node.getAttribute?.(name) ?? undefined;
      if (held === undefined || held === null) return false;
      return value === undefined || held === value;
    };
  }
  if (/^#[\w:.\\-]+$/.test(one)) {
    const id = one.slice(1).replace(/\\(.)/g, "$1");
    return (node) => node.id === id;
  }
  if (/^\.[\w-]+$/.test(one)) {
    const wanted = one.slice(1);
    return (node) => String(node.className ?? "").split(/\s+/).includes(wanted);
  }
  if (/^[a-zA-Z][\w-]*$/.test(one)) {
    const tag = one.toLowerCase();
    return (node) => String(node.tagName ?? "").toLowerCase() === tag;
  }
  throw new Error(`the fake DOM cannot parse the selector ${JSON.stringify(selector)}`);
}

export function installFakeDOM() {
  globalThis.MutationObserver = FakeMutationObserver;
  /*
   * Storage and a prompt, because the panels that keep records are the ones worth testing.
   *
   * The dock stores an arrangement and the project panel stores a whole portfolio; both read them
   * back on the next open. Without these the fixture could exercise a panel's first paint and nothing
   * afterwards — and "does what I wrote survive being written and read again" is the question a
   * record-keeping panel exists to answer.
   *
   * `prompt` returns whatever a test sets in `globalThis.promptAnswers`, one per call, so a flow that
   * asks for a name can be driven without a person. An exhausted queue returns null, which is what a
   * cancelled prompt does.
   */
  const store = new Map();
  globalThis.localStorage = {
    getItem: (key) => (store.has(String(key)) ? store.get(String(key)) : null),
    setItem: (key, value) => store.set(String(key), String(value)),
    removeItem: (key) => store.delete(String(key)),
    clear: () => store.clear(),
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
  globalThis.promptAnswers = [];
  globalThis.prompt = () =>
    globalThis.promptAnswers.length > 0 ? globalThis.promptAnswers.shift() : null;

  globalThis.document = {
    // Tracked by `focus()`, so a view that restores focus after a repaint can tell whether it had it.
    activeElement: null,
    createElement: (tag) => new FakeElement(tag),
    // Icons are drawn as SVG, which the real document makes through the namespace call.
    createElementNS: (_namespace, tag) => new FakeElement(tag),
    createTextNode: (text) => {
      const node = new FakeElement("#text");
      node.textContent = String(text);
      return node;
    },
    createDocumentFragment: () => new FakeElement("fragment"),
  };
  globalThis.CSS = { escape: (value) => String(value).replaceAll('"', '\\"') };
  return { FakeElement };
}
