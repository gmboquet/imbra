import { emptyState, type PanelContext, type PanelDefinition } from "./panel-frame.js";
import { mountDataView } from "./data-view.js";
import type { DataKind } from "./data-kinds.js";
import type { PreviewSource } from "./resource-preview-events.js";
import { t } from "./i18n.js";

/**
 * A file a conversation is carrying, shown docked beside the chat instead of as a floating popover.
 *
 * One panel type for every format `dataKind` recognises — docx, pptx, images, tables, rasters, the rest
 * — because `mountDataView` (`data-view.ts`) already dispatches all of them; there is nothing
 * format-specific to write here. What this adds over the popover (`resource-preview.ts`, which stays for
 * a quick peek from an attachment chip) is a real place in the Dock: resizable, splittable, tabbable,
 * the same as every other panel — reached by attaching a file to a conversation, which reveals this
 * panel the way attaching a project reveals `projectPanel`.
 */

/** The source this instance shows — a per-tile parameter, the way `conversationId`/`projectID` are for `projectPanel`. */
function readSource(context: PanelContext): PreviewSource | null {
  const path = context.params["path"];
  const label = context.params["label"];
  const artifactId = context.params["artifactId"];
  if (typeof label !== "string" || !label || (!(typeof path === "string" && path) && !(typeof artifactId === "string" && artifactId))) return null;
  return {
    path: typeof path === "string" ? path : null,
    label,
    kind: (context.params["kind"] as DataKind | null | undefined) ?? null,
    href: typeof context.params["href"] === "string" ? (context.params["href"] as string) : null,
    mediaType: typeof context.params["mediaType"] === "string" ? (context.params["mediaType"] as string) : null,
    sizeBytes: typeof context.params["sizeBytes"] === "number" ? (context.params["sizeBytes"] as number) : null,
    ...(typeof artifactId === "string" ? { artifactId } : {}),
  };
}

export const filePreviewPanel: PanelDefinition = {
  type: "file-preview",
  get name() { return t("panel.filePreview"); },
  minWidth: 240,
  minHeight: 160,
  expresses: [],
  mount(body, context) {
    const source = readSource(context);
    if (source === null) {
      body.append(emptyState(t("shell.openThisFromAConversationS")));
      return { subtitle: () => "no file" };
    }
    // `sharedParams.filePreview` (see `workbench-view.ts`) — the same fetcher-attaching step the
    // floating popover applies to a bare source before handing it to this same `mountDataView`.
    const shared = context.params["filePreview"] as { resolve?: (s: PreviewSource) => PreviewSource } | undefined;
    const resolved = shared?.resolve ? shared.resolve(source) : source;
    const title = document.createElement("h3"); title.className = "file-preview-title"; title.textContent = source.label;
    const content = document.createElement("div"); body.append(title, content);
    const view = mountDataView(content, resolved);
    return {
      subtitle: () => source.label,
      destroy: () => view.destroy(),
    };
  },
};
