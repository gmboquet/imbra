import { bindArtifactDownload } from "./artifact-download.js";
import { t } from "./i18n.js";
import { DOWNLOAD_ICON, iconButton } from "./copy-controls.js";
import { requestResourcePreview, RESOURCE_INLINE_PREVIEW, type PreviewSource } from "./resource-preview-events.js";

/**
 * A compact file, with a bounded reading surface under it.
 *
 * `open` shows the file in the conversation without a click -- the reading surface opens the first time
 * the card scrolls into view, so a long chat does not ask the daemon to draw every file it ever held at
 * once, and a surface the person closed stays closed. `teach` offers to teach the workspace a format
 * nothing here reads.
 */
export function artifactCard(
  source: PreviewSource,
  options: { open?: boolean; teach?: { label: string; run: () => void } } = {},
): HTMLElement {
  const card = document.createElement("section"); card.className = "artifact-file"; card.dataset["copySkip"] = "true";
  card.dataset["previewKey"] = JSON.stringify([source.artifactId, source.href, source.label, source.kind, source.mediaType, source.sizeBytes]);
  const head = document.createElement("div"); head.className = "artifact-file-head";
  const open = document.createElement("button"); open.type = "button"; open.className = "artifact-file-open";
  open.textContent = source.label; open.title = t("chat.preview2", { name: source.label });
  open.addEventListener("click", () => requestResourcePreview(open, source));
  // A format this client has no name for is still named by its extension: "LAS" says what the file is,
  // where "unknown type" read as if nothing here could open it, beside a preview that had.
  const extension = /\.([A-Za-z0-9]{1,8})$/.exec(source.label)?.[1]?.toUpperCase();
  const kind = document.createElement("small"); kind.textContent = source.kind ?? source.mediaType ?? extension ?? t("chat.unknownType");
  head.append(open, kind);
  if (source.href) {
    const download = document.createElement("a"); download.className = "icon-button artifact-download";
    const label = t("chat.downloadFile", { name: source.label });
    download.setAttribute("aria-label", label); download.title = label;
    download.href = source.href; download.download = source.label; download.rel = "noreferrer";
    const glyph = iconButton(label, DOWNLOAD_ICON, () => {}).querySelector("svg");
    if (glyph) download.append(glyph);
    bindArtifactDownload(download, source.href);
    head.append(download);
  }
  const preview = document.createElement("details"); preview.className = "artifact-inline";
  preview.dataset["disclosureKey"] = `artifact:${source.artifactId ?? source.href ?? source.label}`;
  const summary = document.createElement("summary"); summary.textContent = t("chat.inlinePreview");
  const host = document.createElement("div"); host.className = "artifact-inline-body";
  preview.append(summary, host);
  preview.addEventListener("toggle", () => preview.dispatchEvent(new CustomEvent(RESOURCE_INLINE_PREVIEW, {
    bubbles: true, detail: { source, host, open: preview.open },
  })));
  if (options.teach) {
    const teach = document.createElement("button"); teach.type = "button"; teach.className = "secondary artifact-teach";
    teach.textContent = options.teach.label;
    teach.addEventListener("click", () => { teach.disabled = true; options.teach!.run(); });
    head.append(teach);
  }
  card.append(head, preview);
  if (options.open) {
    const reveal = (): void => { if (!preview.open) preview.open = true; };
    if (typeof IntersectionObserver === "undefined") reveal();
    else {
      const watch = new IntersectionObserver((seen) => {
        if (!seen.some((entry) => entry.isIntersecting)) return;
        watch.disconnect(); reveal();
      }, { rootMargin: "200px" });
      watch.observe(card);
    }
  }
  return card;
}
