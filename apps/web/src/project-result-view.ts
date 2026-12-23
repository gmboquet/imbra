import { parseCanonicalJson, type ArtifactRef, type ProjectResultPreview } from "@imbra/client-contracts";
import { sha256 } from "./artifact-transfer.js";
import type { WorkspaceGateway } from "./workspace-gateway.js";
import { ASSESSMENT_SCHEMA, readProjectAssessments, sameAssessmentRef } from "./scientific-assessment-reader.js";
import { mountScientificAssessments } from "./scientific-assessment-view.js";
import { t } from "./i18n.js";

const imageTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const mime = (artifact: ArtifactRef) => artifact.media_type.split(";")[0]!.trim().toLowerCase();
const fail = (error: unknown) => error instanceof Error ? error.message : t("project.theResultCouldNotBe");
function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = ""): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag); element.textContent = text; element.className = className; return element;
}
function action(text: string, run: () => void): HTMLButtonElement {
  const element = node("button", text); element.type = "button"; element.addEventListener("click", run); return element;
}

/** Verify native bytes before displaying them, including Unicode that JSON normalizes. */
export async function previewBytes(preview: Pick<ProjectResultPreview, "format" | "content" | "artifact">): Promise<Uint8Array | null> {
  if (preview.format === "large") {
    if (preview.content !== null) throw new Error("The workspace returned an invalid large-file preview.");
    return null;
  }
  if (preview.content === null || preview.content.length > 1_400_000) throw new Error("The preview has no bounded file content.");
  const raw = atob(preview.content), bytes = Uint8Array.from(raw, char => char.charCodeAt(0));
  if (bytes.length > 1024 * 1024 || (preview.artifact.size_bytes !== null && bytes.length !== preview.artifact.size_bytes)
    || await sha256(bytes) !== preview.artifact.content_sha256) throw new Error("The result file failed its integrity check.");
  if (preview.format === "image" && !imageTypes.has(mime(preview.artifact))) throw new Error("This image format cannot be embedded.");
  return bytes;
}

export function resultFilename(artifact: ArtifactRef): string {
  const extension = ({ "application/json": "json", "text/plain": "txt", "text/markdown": "md", "text/csv": "csv", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "application/pdf": "pdf", "application/x-hdf5": "h5" } as Record<string, string>)[mime(artifact)] ?? "bin";
  return `result-${artifact.content_sha256.slice(0, 12)}.${extension}`;
}

const short = (value: unknown): string => {
  const text = typeof value === "string" ? value : JSON.stringify(value) ?? "";
  return text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
};

/** A compact projection only. The downloadable original always contains every byte. */
export function resultTable(value: unknown): { columns: string[]; rows: string[][]; remaining: number; omittedColumns: number } | null {
  if (!Array.isArray(value) || !value.length || !value.every(row => row !== null && typeof row === "object" && !Array.isArray(row))) return null;
  const all = [...new Set(value.flatMap(row => Object.keys(row as object)))];
  if (!all.length) return null;
  const columns = all.slice(0, 12);
  return { columns, rows: value.slice(0, 50).map(row => columns.map(column => short((row as Record<string, unknown>)[column]))), remaining: Math.max(0, value.length - 50), omittedColumns: Math.max(0, all.length - columns.length) };
}

function showText(target: HTMLElement, text: string, json: boolean): void {
  let value: unknown = text;
  if (json) { try { value = parseCanonicalJson(text); } catch { /* Invalid JSON stays literal text. */ } }
  const data = json ? resultTable(value) : null;
  if (data) {
    const wrapper = node("div", "", "workspace-result-table"), table = node("table"), head = node("thead"), header = node("tr"), body = node("tbody");
    for (const column of data.columns) { const cell = node("th", column); cell.scope = "col"; header.append(cell); }
    head.append(header);
    for (const row of data.rows) { const tr = node("tr"); for (const value of row) tr.append(node("td", value)); body.append(tr); }
    table.append(head, body); wrapper.append(table); target.append(wrapper);
    if (data.remaining || data.omittedColumns) target.append(node("p", t("project.previewShowsRowsAndColumns", { length: data.rows.length, length2: data.columns.length }), "workspace-caption"));
  } else if (json && value !== null && typeof value === "object" && !Array.isArray(value)) {
    const list = node("dl", "", "workspace-result-fields"), entries = Object.entries(value);
    for (const [key, value] of entries.slice(0, 40)) list.append(node("dt", key.replaceAll("_", " ")), node("dd", short(value)));
    target.append(list);
    if (entries.length > 40) target.append(node("p", t("project.showingTheFirst40Fields"), "workspace-caption"));
  } else {
    const full = typeof value === "string" ? value : JSON.stringify(value, null, 2);
    target.append(node("pre", full.slice(0, 50_000), "workspace-result-text"));
    if (full.length > 50_000) target.append(node("p", t("project.thePreviewIsShortenedDownload"), "workspace-caption"));
  }
}

export function showArtifactPreview(target: HTMLElement, preview: Pick<ProjectResultPreview, "format" | "content" | "artifact">, bytes: Uint8Array | null): void {
  target.replaceChildren();
  if (bytes === null) {
    target.append(node("p", t("project.thisItemExceedsThe1"), "workspace-caption"));
    return;
  }
  const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: preview.artifact.media_type });
  target.append(action(t("project.downloadOriginal"), () => {
    const url = URL.createObjectURL(blob), link = node("a"); link.href = url; link.download = resultFilename(preview.artifact);
    link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }));
  if (preview.format === "image") {
    const image = node("img"); image.alt = t("project.resultImage"); const url = URL.createObjectURL(blob);
    image.onload = image.onerror = () => URL.revokeObjectURL(url); image.src = url; target.append(image);
  } else if (preview.format === "text" || preview.format === "json") {
    showText(target, new TextDecoder("utf-8", { fatal: true }).decode(bytes), preview.format === "json");
  } else target.append(node("p", t("project.downloadThisFileToOpen"), "workspace-caption"));
}

export function mountProjectResult(target: HTMLElement, gateway: WorkspaceGateway, project: string, task: string): void {
  const disclosure = node("details", "", "workspace-result"), summary = node("summary", t("project.viewResult")), content = node("div");
  disclosure.append(summary, content); target.append(disclosure); let loaded = false;
  async function load(): Promise<void> {
    if (loaded) return;
    loaded = true; content.replaceChildren(node("p", t("project.openingResult"))); content.setAttribute("aria-busy", "true");
    try {
      const result = await gateway.result(project, task);
      if (result.project !== project || result.task !== task) throw new Error("The result belongs to another project or task.");
      if (!disclosure.isConnected) return;
      content.replaceChildren();
      if (result.status !== "satisfied") content.append(node("p", t("project.outcome", { replaceAll: result.status.replaceAll("_", " ") }), "workspace-state"));
      for (const text of [...result.limitations, ...result.unresolved]) content.append(node("p", text, "workspace-error"));
      const entries = [...(result.output ? [{ artifact: result.output, role: "output" as const, index: 0 }] : []), ...result.evidence.map((artifact, index) => ({ artifact, role: "evidence" as const, index }))];
      let displayed = 0;
      const more = action(t("project.showMoreEvidence"), appendFiles);
      function appendFiles(): void {
        for (const entry of entries.slice(displayed, displayed + 50)) {
          const section = node("section", "", "workspace-result-file"), view = node("div"), title = entry.role === "output" ? t("project.output") : t("project.evidence", { value: entry.index + 1 });
          const open = action(t("project.open", { toLowerCase: title.toLowerCase() }), () => { void preview(); });
          section.append(node("h5", title), node("small", `${entry.artifact.media_type}${entry.artifact.size_bytes === null ? "" : t("project.bytes", { toLocaleString: entry.artifact.size_bytes.toLocaleString() })}`), open, view); content.insertBefore(section, more);
          async function preview(): Promise<void> {
            open.disabled = true; view.replaceChildren(node("p", t("project.openingFile")));
            try {
              const result = await gateway.resultPreview(project, task, entry.role, entry.index);
              if (!sameAssessmentRef(result.artifact, entry.artifact) || result.project !== project || result.task !== task || result.role !== entry.role || result.index !== entry.index) throw new Error("The result changed. Refresh before opening it.");
              const bytes = await previewBytes(result);
              if (entry.role === "output" && entry.artifact.schema_id === ASSESSMENT_SCHEMA) {
                if (!bytes || entry.artifact.schema_version !== "1.0.0") throw new Error("Unsupported assessment output.");
                const verified = await readProjectAssessments(bytes, project, task, async ref => {
                  const evidence = entries.find(e => e.role === "evidence" && sameAssessmentRef(e.artifact, ref));
                  if (!evidence) throw new Error("The assessment source is not evidence of this result.");
                  const receipt = await gateway.resultPreview(project, task, "evidence", evidence.index);
                  if (receipt.project !== project || receipt.task !== task || receipt.role !== "evidence" || receipt.index !== evidence.index || !sameAssessmentRef(receipt.artifact, ref)) throw new Error("Receipt association changed.");
                  const raw = await previewBytes(receipt); if (!raw) throw new Error("Assessment receipt exceeds preview limit."); return raw;
                });
                if (section.isConnected) mountScientificAssessments(view, verified);
              } else if (section.isConnected) showArtifactPreview(view, result, bytes);
              if (section.isConnected) open.hidden = true;
            } catch (error) { if (section.isConnected) view.replaceChildren(node("p", fail(error), "workspace-error")); }
            finally { open.disabled = false; }
          }
          if (entry.role === "output") void preview();
        }
        displayed += 50; more.hidden = displayed >= entries.length;
      }
      content.append(more); appendFiles();
      if (!entries.length) content.append(node("p", t("project.thisResultContainsNoOutput")));
    } catch (error) {
      loaded = false;
      if (disclosure.isConnected) content.replaceChildren(node("p", fail(error), "workspace-error"), action(t("project.retryResult"), () => void load()));
    } finally { content.removeAttribute("aria-busy"); }
  }
  disclosure.addEventListener("toggle", () => { if (disclosure.open) void load(); });
}
