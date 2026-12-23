import { t } from "./i18n.js";

/** A cross-origin download attribute is ignored by browsers; fetch bytes before handing them to Save. */
export async function artifactBlob(href: string, maximum = 256 * 1024 * 1024): Promise<Blob> {
  const response = await fetch(href, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`Download failed (${response.status}).`);
  const tooLarge = () => new Error(t("chat.downloadTooLarge"));
  if (Number(response.headers.get("content-length")) > maximum) { await response.body?.cancel(); throw tooLarge(); }
  const reader = response.body?.getReader();
  if (!reader) return new Blob([], { type: response.headers.get("content-type") ?? "application/octet-stream" });
  const chunks: Uint8Array<ArrayBuffer>[] = []; let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read(); if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maximum) { await reader.cancel(); throw tooLarge(); }
      chunks.push(new Uint8Array(chunk.value));
    }
  } finally { reader.releaseLock(); }
  return new Blob(chunks, { type: response.headers.get("content-type") ?? "application/octet-stream" });
}

/** Desktop exports require a visible OS Save dialog; the renderer never supplies a destination path. */
export async function saveArtifactBlob(blob: Blob, filename: string): Promise<"saved" | "cancelled" | "started"> {
  const invoke = (globalThis as { __TAURI__?: { core?: { invoke?: (command: string, body: ArrayBuffer, options: { headers: Record<string, string> }) => Promise<boolean> } } }).__TAURI__?.core?.invoke;
  if (invoke) {
    const name = filename.replace(/[/\\\u0000-\u001f\u007f]/g, "_").slice(0, 180) || "artifact";
    const header = JSON.stringify(name).replace(/[^\x20-\x7e]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
    return await invoke("save_artifact", await blob.arrayBuffer(), { headers: { "x-imbra-export-name": header } }) ? "saved" : "cancelled";
  }
  const url = URL.createObjectURL(blob), anchor = document.createElement("a");
  anchor.href = url; anchor.download = filename; anchor.hidden = true;
  document.body.append(anchor); anchor.click(); anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return "started";
}

export function bindArtifactDownload(link: HTMLAnchorElement, href: string): void {
  let busy = false;
  link.addEventListener("click", event => {
    event.preventDefault(); event.stopPropagation(); if (busy) return;
    busy = true; link.setAttribute("aria-busy", "true");
    let feedback = link.parentElement?.querySelector<HTMLElement>(".artifact-download-status");
    if (!feedback) { feedback = document.createElement("span"); feedback.className = "artifact-download-status"; feedback.setAttribute("role", "status"); link.parentElement?.append(feedback); }
    feedback.textContent = t("chat.preparingDownload");
    const status = feedback;
    void artifactBlob(href).then(blob => saveArtifactBlob(blob, link.download)).then(outcome => {
      status.textContent = outcome === "saved" ? t("chat.downloadSaved") : outcome === "cancelled" ? t("chat.downloadCancelled") : t("chat.downloadStarted");
    }).catch((error: unknown) => { status.textContent = error instanceof Error ? error.message : typeof error === "string" ? error : t("library.previewCouldNotBeLoaded"); })
      .finally(() => { busy = false; link.removeAttribute("aria-busy"); });
  });
}
