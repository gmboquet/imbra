import { bindArtifactDownload } from "./artifact-download.js";
/** Fetch through the allowed gateway connection, then show data URLs inside desktop's image policy. */
import { DOWNLOAD_ICON } from "./copy-controls.js";
import { t } from "./i18n.js";

/** The download glyph, drawn rather than fetched, so it works inside the desktop shell's image policy. */
function downloadIcon(): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true"); svg.setAttribute("focusable", "false");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", DOWNLOAD_ICON); svg.append(path); return svg;
}
const pictures = new Map<string, Promise<string>>();
/*
 * Pictures already turned into data URLs, for a redraw to show at once.
 *
 * Each redraw built a picture with no source and set it when the cached promise resolved, so a card
 * that had finished loading never matched its own redrawn copy: the chat replaced the whole reply every
 * ten seconds, the picture collapsed to its caption while it waited, and the view jumped to the top.
 */
const ready = new Map<string, string>();
async function pictureUrl(href: string): Promise<string> {
  const found = pictures.get(href); if (found) return found;
  const loading = (async () => {
    const response = await fetch(href, { signal: AbortSignal.timeout(20000) });
    if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) throw new Error("Image unavailable");
    const reader = response.body?.getReader(); if (!reader) throw new Error("Image unavailable");
    const chunks: Uint8Array<ArrayBuffer>[] = []; let size = 0;
    try { for (;;) { const value = await reader.read(); if (value.done) break;
      size += value.value.length; if (size > 8 * 1024 * 1024) throw new Error("Preview exceeds 8 MiB; use Download.");
      chunks.push(new Uint8Array(value.value));
    } } finally { await reader.cancel().catch(() => {}); }
    const blob = new Blob(chunks, { type: response.headers.get("content-type")! });
    return new Promise<string>((resolve, reject) => { const read = new FileReader();
      read.onload = () => resolve(String(read.result)); read.onerror = () => reject(new Error("Image could not be opened")); read.readAsDataURL(blob);
    });
  })();
  pictures.set(href, loading); if (pictures.size > 12) pictures.delete(pictures.keys().next().value!);
  loading.then(url => { ready.set(href, url); if (ready.size > 12) ready.delete(ready.keys().next().value!); }, () => pictures.delete(href));
  return loading;
}

export function artifactPicture(href: string, label: string, preview?: () => void): HTMLElement {
  const card = document.createElement("figure"); card.className = "artifact-picture";
  const open = document.createElement("button"); open.type = "button"; open.setAttribute("aria-label", `${preview ? t("chat.preview") : t("chat.openFullSize")} ${label}`);
  const img = document.createElement("img"); img.alt = label; img.loading = "lazy"; open.append(img);
  const caption = document.createElement("figcaption"); const captionLabel = document.createElement("span"); captionLabel.textContent = label; caption.append(captionLabel);
  const download = document.createElement("a"); download.href = href; download.className = "picture-download";
  download.setAttribute("aria-label", t("chat.downloadImage")); download.title = t("chat.downloadImage");
  download.append(downloadIcon()); download.download = label.replace(/[^a-z0-9._-]+/gi, "-") + (/\.[a-z0-9]{2,5}$/i.test(label) ? "" : ".png");
  download.rel = "noreferrer"; bindArtifactDownload(download, href);
  const known = ready.get(href);
  if (known !== undefined) { img.src = known; download.href = known; }
  else void pictureUrl(href).then(url => { img.src = url; download.href = url; }).catch(error => { img.hidden = true; open.disabled = true; captionLabel.textContent = `${label} · ${error.message}`; });
  open.addEventListener("click", () => {
    if (preview) { preview(); return; }
    if (!img.src) return;
    const dialog = document.createElement("dialog"); dialog.className = "artifact-picture-dialog"; dialog.setAttribute("aria-label", label);
    const close = document.createElement("button"); close.type = "button"; close.textContent = t("chat.closePreview");
    const full = document.createElement("img"); full.src = img.src; full.alt = label;
    close.addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => { dialog.remove(); open.focus(); }, { once: true });
    dialog.append(close, full); document.body.append(dialog); dialog.showModal(); close.focus();
  });
  const media = document.createElement("div"); media.className = "artifact-picture-media";
  media.append(open); caption.append(download);
  card.append(media, caption); return card;
}
