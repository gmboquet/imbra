import type { ArtifactRef } from "@imbra/client-contracts";
import { formatBytes, truncateMiddle } from "./presentation.js";
import { t } from "./i18n.js";

export interface ArtifactPresentation {
  id: string;
  mediaType: string;
  size: string;
  revision: string;
  digest: string;
  schema: string;
}

/** Disclosure-safe artifact metadata; content requires a separate authorized gateway request. */
export function presentArtifact(artifact: ArtifactRef): ArtifactPresentation {
  return {
    id: artifact.artifact_id,
    mediaType: artifact.media_type,
    size: formatBytes(artifact.size_bytes),
    revision: `r${artifact.revision}`,
    digest: `sha256:${truncateMiddle(artifact.content_sha256, 17)}`,
    schema: `${artifact.schema_id}@${artifact.schema_version}`,
  };
}

export function renderArtifactView(container: HTMLElement, artifacts: readonly ArtifactRef[]): void {
  const table = document.createElement("table");
  table.setAttribute("aria-label", t("chat.disclosureFilteredArtifacts"));
  const body = document.createElement("tbody");
  for (const artifact of artifacts.slice(0, 1_000)) {
    const value = presentArtifact(artifact);
    const row = document.createElement("tr");
    const identity = document.createElement("th");
    identity.scope = "row";
    identity.textContent = value.id;
    for (const text of [value.mediaType, value.size, value.revision, value.digest, value.schema]) {
      const cell = document.createElement("td");
      cell.textContent = text;
      row.append(cell);
    }
    row.prepend(identity);
    body.append(row);
  }
  table.append(body);
  container.replaceChildren(table);
}
