import type { DataSource } from "./data-view.js";
export const RESOURCE_INLINE_PREVIEW = "imbra:resource-inline-preview";
export const RESOURCE_PREVIEW = "imbra:resource-preview";
export interface PreviewSource extends DataSource { artifactId?: string; }
export function requestResourcePreview(origin: HTMLElement, source: PreviewSource): void {
  origin.dispatchEvent(new CustomEvent<PreviewSource>(RESOURCE_PREVIEW, { bubbles: true, detail: source }));
}
