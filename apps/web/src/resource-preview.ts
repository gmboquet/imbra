import { bindArtifactDownload } from "./artifact-download.js";
import { describeFocus, findEquivalent, type FocusMark } from "./focus-keeper.js";
import { mountDataView, type DataViewHandle } from "./data-view.js";
import { RESOURCE_PREVIEW, RESOURCE_INLINE_PREVIEW, type PreviewSource } from "./resource-preview-events.js";
import { t } from "./i18n.js";
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => {
  const node = document.createElement(tag); node.textContent = text; node.className = cls; return node;
};
/** One preview per workbench, outside the transcript tree so passive refresh cannot close it. */
export function mountResourcePreview(root: HTMLElement, resolve: (source: PreviewSource) => PreviewSource = source => source, dock?: (source: PreviewSource) => void) {
  const panel = el("aside", "", "resource-preview-popover"); panel.hidden = true;
  panel.setAttribute("role", "dialog"); panel.setAttribute("aria-modal", "false"); panel.setAttribute("aria-label", t("library.resourcePreview"));
  const header = el("div", "", "resource-preview-header"), title = el("h3"), controls = el("div");
  const expand = el("button", t("library.expand"), "secondary"), close = el("button", t("library.close"), "secondary");
  expand.type = close.type = "button"; close.setAttribute("aria-label", t("library.closeResourcePreview"));
  expand.setAttribute("aria-expanded", "false"); controls.append(expand, close);
  let current: PreviewSource | null = null;
  const beside = el("button", t("chat.openBesideChat"), "secondary"); beside.type = "button";
  beside.hidden = true; controls.prepend(beside);
  beside.addEventListener("click", () => { if (current && dock) { const source = current; dismiss(); dock(source); } }); header.append(title, controls);
  const body = el("div", "", "resource-preview-body"), footer = el("div", "", "resource-preview-footer");
  panel.append(header, body, footer); root.append(panel);
  let view: DataViewHandle | null = null, previous: HTMLElement | null = null, destroyed = false;
  let previousMark: FocusMark | null = null;
  /*
   * Where the preview sits, and how big it is allowed to be.
   *
   * Never larger than the window it opens in: a picture opened at its own size was shown at 1:1, so a
   * 1024-pixel image filled the screen and was cropped by its own panel. Width and height are capped
   * against the viewport, and what is inside is scaled down to fit (see `.resource-preview-body img`).
   *
   * Once somebody has dragged it, the panel stays where they put it — only clamped back inside the
   * window when that window gets smaller.
   */
  const position = () => {
    if (panel.hidden) return;
    const width = window.innerWidth || 1200, height = window.innerHeight || 800;
    const bounds = root.querySelector<HTMLElement>("#messenger-stream")?.getBoundingClientRect();
    const expanded = panel.dataset["expanded"] === "true";
    const anchored = !moved && !expanded && bounds && bounds.width > 0 && bounds.height > 0;
    const panelWidth = expanded
      ? Math.min(1100, Math.round(width * 0.9))
      : anchored ? Math.min(560, Math.max(260, bounds.width - 16)) : Math.min(560, width - 36);
    if (moved) {
      const left = Math.min(Math.max(8, placed.left), Math.max(8, width - panelWidth - 8));
      const top = Math.min(Math.max(8, placed.top), Math.max(8, height - 120));
      placed = { left, top };
      panel.style.setProperty("--preview-left", `${left}px`);
      panel.style.setProperty("--preview-right", "auto");
      panel.style.setProperty("--preview-top", `${top}px`);
      panel.style.setProperty("--preview-width", `${panelWidth}px`);
      panel.style.setProperty("--preview-max-height", `${Math.max(180, height - top - 18)}px`);
      return;
    }
    const top = anchored ? Math.max(12, bounds.top + 8) : 58;
    panel.style.setProperty("--preview-left", "auto");
    panel.style.setProperty("--preview-right", `${anchored ? Math.max(8, width - bounds.right + 8) : 18}px`);
    panel.style.setProperty("--preview-top", `${top}px`);
    panel.style.setProperty("--preview-width", `${panelWidth}px`);
    panel.style.setProperty("--preview-max-height", `${Math.max(180, height - top - 18)}px`);
  };

  /* Dragged by its header, the way a window is. Pointer capture, so a fast drag cannot lose the panel. */
  let moved = false;
  let placed = { left: 0, top: 0 };
  header.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest("button, a, input")) return;
    const start = panel.getBoundingClientRect();
    const grabX = event.clientX - start.left, grabY = event.clientY - start.top;
    header.setPointerCapture(event.pointerId);
    panel.dataset["dragging"] = "true";
    const move = (at: PointerEvent) => {
      moved = true;
      placed = { left: at.clientX - grabX, top: at.clientY - grabY };
      position();
    };
    const drop = () => {
      delete panel.dataset["dragging"];
      header.removeEventListener("pointermove", move);
      header.removeEventListener("pointerup", drop);
      header.removeEventListener("pointercancel", drop);
    };
    header.addEventListener("pointermove", move);
    header.addEventListener("pointerup", drop);
    header.addEventListener("pointercancel", drop);
    event.preventDefault();
  });
  const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(position);
  const anchor = root.querySelector<HTMLElement>("#messenger-stream"); if (anchor) observer?.observe(anchor);
  window.addEventListener?.("resize", position);
  const dismiss = () => {
    if (panel.hidden) return; view?.destroy(); view = null; panel.hidden = true;
    panel.dataset["expanded"] = "false"; expand.textContent = t("library.expand"); expand.setAttribute("aria-expanded", "false");
    body.replaceChildren(); footer.replaceChildren();
    const target = previous?.isConnected ? previous : previousMark ? findEquivalent(root, previousMark) as HTMLElement | null : null;
    target?.focus({ preventScroll: true });
  };
  close.addEventListener("click", dismiss);
  expand.addEventListener("click", () => {
    const expanded = panel.dataset["expanded"] !== "true"; panel.dataset["expanded"] = String(expanded);
    expand.textContent = expanded ? t("library.collapse") : t("library.expand"); expand.setAttribute("aria-expanded", String(expanded)); position();
  });
  panel.addEventListener("keydown", event => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); dismiss(); } });
  const open = (source: PreviewSource, trigger?: HTMLElement | null): void => {
    if (destroyed) return;
    previous = trigger ?? document.activeElement as HTMLElement | null;
    previousMark = previous && root.contains(previous) ? describeFocus(previous, root) : null;
    current = source; beside.hidden = !dock;
    view?.destroy(); view = null; title.textContent = source.label;
    moved = false; panel.hidden = false; footer.replaceChildren();
    try {
      const resource = resolve(source); view = mountDataView(body, resource);
      if (resource.href) { const download = el("a", t("library.downloadOriginal")); download.href = resource.href; download.download = resource.label; download.rel = "noreferrer"; bindArtifactDownload(download, resource.href); footer.append(download); }
    } catch (error) { body.replaceChildren(el("p", error instanceof Error ? error.message : t("library.previewCouldNotBeOpened"))); }
    position(); close.focus();
  };
  const show = (label: string, render: (host: HTMLElement) => DataViewHandle, trigger?: HTMLElement | null): void => {
    if (destroyed) return;
    previous = trigger ?? document.activeElement as HTMLElement | null;
    previousMark = previous && root.contains(previous) ? describeFocus(previous, root) : null; view?.destroy(); view = null;
    current = null; beside.hidden = true;
    title.textContent = label; panel.hidden = false; footer.replaceChildren(); body.replaceChildren();
    try { view = render(body); } catch (error) { body.append(el("p", error instanceof Error ? error.message : t("library.previewCouldNotBeOpened"))); }
    position(); close.focus();
  };
  const requested = (event: Event) => {
    const source = (event as CustomEvent<PreviewSource>).detail;
    if (!source || typeof source.label !== "string") return;
    event.stopPropagation(); open(source, event.target instanceof HTMLElement ? event.target : null);
  };
  const inline = new Map<HTMLElement, DataViewHandle>();
  const closeInline = (host: HTMLElement) => { inline.get(host)?.destroy(); inline.delete(host); host.replaceChildren(); };
  const inlineRequested = (event: Event) => {
    const detail = (event as CustomEvent<{ source: PreviewSource; host: HTMLElement; open: boolean }>).detail;
    if (!detail?.host || !root.contains(detail.host)) return;
    event.stopPropagation();
    closeInline(detail.host);
    if (detail.open) {
      try { inline.set(detail.host, mountDataView(detail.host, resolve(detail.source))); }
      catch (error) { detail.host.textContent = error instanceof Error ? error.message : t("library.previewCouldNotBeOpened"); }
    }
  };
  const inlineObserver = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => {
    for (const host of inline.keys()) if (!root.contains(host)) closeInline(host);
  });
  inlineObserver?.observe(root, { childList: true, subtree: true });
  root.addEventListener(RESOURCE_INLINE_PREVIEW, inlineRequested);
  root.addEventListener(RESOURCE_PREVIEW, requested);
  return { open, show, close: dismiss, destroy() { destroyed = true; dismiss(); inlineObserver?.disconnect(); for (const host of inline.keys()) closeInline(host); root.removeEventListener(RESOURCE_INLINE_PREVIEW, inlineRequested); observer?.disconnect(); window.removeEventListener?.("resize", position); root.removeEventListener(RESOURCE_PREVIEW, requested); panel.remove(); } };
}
