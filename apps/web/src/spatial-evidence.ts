import { layersOf, type Bounds, type MapLayer } from "./map-layers.js";
import type { ResearchRun, RunClaim } from "./research-run.js";

/**
 * The searchable index behind the spatial-evidence panel.
 *
 * This is deliberately a view of a recorded run, not a second GIS data model. SmartGIS and other
 * model tools can publish ordinary `map_layers`; once admitted into a ResearchRun they receive the
 * same CRS, provenance and validation treatment as every native Imbra layer.
 */
export type SpatialEvidenceItem = SpatialLayerEvidence | SpatialClaimEvidence;

export interface SpatialLayerEvidence {
  type: "layer";
  id: string;
  title: string;
  kind: MapLayer["kind"];
  callID: string | null;
  crs: string | null;
  bounds: Bounds | null;
  extent: string | null;
  placement: "placed" | "unplaced";
  validation: "source" | "validated" | "unvalidated";
  attention: boolean;
  searchText: string;
}

export interface SpatialClaimEvidence {
  type: "claim";
  id: string;
  title: string;
  verdict: RunClaim["verdict"];
  supportingCallIDs: string[] | null;
  layerIDs: string[];
  attention: boolean;
  searchText: string;
}

export type SpatialEvidenceFilter = "all" | "layers" | "claims" | "attention";

export function spatialEvidenceOf(run: ResearchRun): SpatialEvidenceItem[] {
  const layers = layersOf(run);
  const layerItems = layers.map(layerEvidence);
  const layersByCall = new Map<string, string[]>();
  for (const layer of layers) {
    if (layer.callID === null) continue;
    const held = layersByCall.get(layer.callID) ?? [];
    held.push(layer.layerID);
    layersByCall.set(layer.callID, held);
  }

  const claims = run.claims.map((claim): SpatialClaimEvidence => {
    const layerIDs = [
      ...new Set((claim.supportingCallIDs ?? []).flatMap((callID) => layersByCall.get(callID) ?? [])),
    ];
    const support = claim.supportingCallIDs;
    return {
      type: "claim",
      id: claim.claimID,
      title: claim.text,
      verdict: claim.verdict,
      supportingCallIDs: support,
      layerIDs,
      // Unsupported, unreviewed, unbound, and non-spatial claims all deserve an explicit look.
      attention: claim.verdict !== "supported" || support === null || support.length === 0 || layerIDs.length === 0,
      searchText: searchable([
        claim.claimID,
        claim.text,
        claim.verdict ?? "unreviewed",
        ...(support ?? []),
        ...layerIDs,
      ]),
    };
  });
  return [...layerItems, ...claims];
}

export function filterSpatialEvidence(
  items: readonly SpatialEvidenceItem[],
  filter: SpatialEvidenceFilter,
  query: string,
): SpatialEvidenceItem[] {
  const needle = query.trim().toLocaleLowerCase();
  return items.filter((item) => {
    if (filter === "layers" && item.type !== "layer") return false;
    if (filter === "claims" && item.type !== "claim") return false;
    if (filter === "attention" && !item.attention) return false;
    return needle === "" || item.searchText.includes(needle);
  });
}

function layerEvidence(layer: MapLayer): SpatialLayerEvidence {
  const placement = layer.crs === null || layer.bounds === null ? "unplaced" : "placed";
  const validation = layer.derivationID === null
    ? "source"
    : layer.validation === null
      ? "unvalidated"
      : "validated";
  return {
    type: "layer",
    id: layer.layerID,
    title: layer.label,
    kind: layer.kind,
    callID: layer.callID,
    crs: layer.crs,
    bounds: layer.bounds,
    extent: layer.extent,
    placement,
    validation,
    attention: placement === "unplaced" || validation === "unvalidated" || layer.callID === null,
    searchText: searchable([
      layer.layerID,
      layer.label,
      layer.kind,
      layer.callID ?? "no call",
      layer.crs ?? "no crs",
      layer.extent ?? "",
      placement,
      validation,
    ]),
  };
}

function searchable(parts: readonly string[]): string {
  return parts.join(" ").toLocaleLowerCase();
}
