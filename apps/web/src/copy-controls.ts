import { t } from "./i18n.js";

/**
 * Copying what a message says, one at a time or several together.
 *
 * Reading an answer is half of what this transcript is for; the other half is taking it somewhere else —
 * into a document, a ticket, a message to somebody. Selecting text by dragging across a bubble catches
 * the timestamps and the tool notes around it, so each message carries its own copy button, and several
 * can be ticked and copied in one go, in the order they were said.
 *
 * The controls are added by watching the stream rather than by every renderer that appends to it: the
 * transcript is rebuilt from events by several code paths, and a control added in one of them would be
 * missing from the others.
 */

const COPIED_FOR = 1200;

/** Text as a reader would take it: what the message says, without the controls or trailing blank lines. */
export function messageText(post: HTMLElement): string {
  const body = post.querySelector<HTMLElement>(".space-post-body") ?? post;
  // Canonical message text keeps math, paragraphs and fenced code intact.
  if (body.dataset["copyText"] !== undefined) return body.dataset["copyText"]!;
  const copy = body.cloneNode(true) as HTMLElement;
  for (const control of copy.querySelectorAll(".post-tools, .post-media, button, input, [data-copy-skip]")) control.remove();
  for (const block of copy.querySelectorAll("p, div, li, pre, h1, h2, h3, h4, tr, br")) block.append(document.createTextNode("\n"));
  for (const cell of copy.querySelectorAll("td, th")) cell.append(document.createTextNode("\t"));
  return (copy.textContent ?? "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Write to the clipboard, falling back to a selection copy where the API is refused. */
async function toClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const holder = document.createElement("textarea");
      holder.value = text;
      holder.setAttribute("readonly", "");
      holder.style.position = "fixed";
      holder.style.opacity = "0";
      document.body.append(holder);
      holder.select();
      const done = document.execCommand("copy");
      holder.remove();
      return done;
    } catch {
      return false;
    }
  }
}

function icon(path: string): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const drawn = document.createElementNS("http://www.w3.org/2000/svg", "path");
  drawn.setAttribute("d", path);
  svg.append(drawn);
  return svg;
}

export const COPY_ICON = "M9 3h8a2 2 0 0 1 2 2v10M7 7h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z";
export const DOWNLOAD_ICON = "M12 4v10m0 0 4-4m-4 4-4-4M5 19h14";

/** A square icon button that says what it does to a screen reader. */
export function iconButton(label: string, path: string, run: () => void, className = ""): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `icon-button ${className}`.trim();
  button.setAttribute("aria-label", label);
  button.title = label;
  button.append(icon(path));
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    run();
  });
  return button;
}

export function mountCopyControls(stream: HTMLElement): { destroy(): void } {
  const selected = new Set<string>();
  const keyOf = (post: HTMLElement): string => JSON.stringify([post.dataset["subjectId"] ?? "", post.dataset["postId"] ?? ""]);
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const bar = document.createElement("div");
  bar.className = "copy-selection-bar";
  bar.hidden = true;
  bar.setAttribute("role", "status");
  const count = document.createElement("span");
  const copyAll = document.createElement("button");
  copyAll.type = "button";
  const clear = document.createElement("button");
  clear.type = "button";
  clear.className = "secondary";
  clear.textContent = t("chat.clearSelection");
  const feedback = document.createElement("span");
  feedback.className = "visually-hidden";
  feedback.setAttribute("role", "status");
  (stream.parentElement ?? stream).append(feedback);
  bar.append(count, copyAll, clear);
  (stream.parentElement ?? stream).append(bar);

  const say = (node: HTMLElement, label: string) => {
    node.dataset["said"] = label;
    const timer = setTimeout(() => { delete node.dataset["said"]; timers.delete(timer); }, COPIED_FOR);
    timers.add(timer);
    feedback.textContent = label;
  };

  const showBar = (): void => {
    bar.hidden = selected.size === 0;
    count.textContent = t("chat.messagesSelected", { count: selected.size });
    copyAll.textContent = t("chat.copySelected");
  };

  const toggle = (post: HTMLElement, on: boolean): void => {
    if (on) selected.add(keyOf(post));
    else selected.delete(keyOf(post));
    post.dataset["selected"] = String(on);
    showBar();
  };

  copyAll.addEventListener("click", () => {
    const ordered = [...stream.querySelectorAll<HTMLElement>(".space-post")].filter((post) => selected.has(keyOf(post)));
    void toClipboard(ordered.map(messageText).join("\n\n")).then((done) => say(bar, done ? t("chat.copied") : t("chat.copyRefused")));
  });
  clear.addEventListener("click", () => {
    selected.clear();
    sweep();
  });

  const equip = (post: HTMLElement): void => {
    // Not `:scope >` any more: the tools now hang off the message body, not the row.
    if (post.querySelector(".post-tools")) return;
    const tools = document.createElement("div");
    tools.className = "post-tools";
    const copy = iconButton(t("chat.copyMessage"), COPY_ICON, () => {
      void toClipboard(messageText(post)).then((done) => say(copy, done ? t("chat.copied") : t("chat.copyRefused")));
    });
    const pick = document.createElement("label");
    pick.className = "post-pick";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.setAttribute("aria-label", t("chat.selectMessage"));
    box.addEventListener("change", () => toggle(post, box.checked));
    pick.append(box);
    tools.append(copy, pick);
    // A dedicated footer never obscures text or a scientific figure.
    post.append(tools);
  };

  const sweep = (): void => {
    const posts = [...stream.querySelectorAll<HTMLElement>(".space-post")];
    const present = new Set(posts.map(keyOf));
    for (const key of selected) if (!present.has(key)) selected.delete(key);
    for (const post of posts) {
      equip(post);
      const checked = selected.has(keyOf(post));
      post.dataset["selected"] = String(checked);
      const box = post.querySelector(".post-pick")?.querySelector<HTMLInputElement>("input");
      if (box) box.checked = checked;
    }
    showBar();
  };

  const observer = typeof MutationObserver === "undefined" ? null : new MutationObserver(sweep);
  observer?.observe(stream, { childList: true, subtree: true });
  sweep();

  return {
    destroy() {
      observer?.disconnect();
      bar.remove(); feedback.remove();
      for (const timer of timers) clearTimeout(timer);
      for (const tools of stream.querySelectorAll(".post-tools")) tools.remove();
    },
  };
}
