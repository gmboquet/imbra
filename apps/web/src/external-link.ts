/**
 * A link to a page on the web, opened in the person's own browser.
 *
 * Found on 2026-09-29: in the desktop app the Add dialog's "Browse the Ollama library" did nothing. Every
 * link to the web here opens a new window (`target="_blank"`), and the desktop's webview has no second
 * window to give it, so the press was dropped; a link without it would instead have replaced the
 * workbench with the page. The desktop host now opens a web page in the browser the person chose
 * (`open_in_browser`, src-tauri/src/main.rs), and a link made here asks it to. In a browser there is no
 * host, and the link is an ordinary new tab.
 */

type Invoke = (command: string, args: Record<string, unknown>) => Promise<unknown>;

const hostInvoke = (): Invoke | null => {
  const invoke = (globalThis as { __TAURI__?: { core?: { invoke?: unknown } } }).__TAURI__?.core?.invoke;
  return typeof invoke === "function" ? (invoke as Invoke) : null;
};

/** Ask the desktop host to open a web page in the browser; false where there is no host to ask. */
export function openInBrowser(href: string): boolean {
  const invoke = hostInvoke();
  if (!invoke || !/^https?:\/\//i.test(href)) return false;
  // A host too old to have the command refuses it; the press then does what it always did, which is nothing.
  void invoke("open_in_browser", { url: href }).catch(() => undefined);
  return true;
}

export function externalLink(href: string, text: string, className = ""): HTMLAnchorElement {
  const link = document.createElement("a");
  link.href = href;
  link.textContent = text;
  if (className) link.className = className;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.addEventListener("click", (event) => {
    if (openInBrowser(href)) event.preventDefault();
  });
  return link;
}
