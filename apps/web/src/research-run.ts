import { canonicalNumber, numbersIn, readToolCall, type PlannedStep, type ToolCallEntry } from "./tool-call.js";
import { spanOf } from "./extent.js";
import { readWells, type Well } from "./well-log.js";
import { readMatrices, type EvidenceMatrix } from "./evidence-matrix.js";
import { readObservations, type Observation } from "./panel-imagery.js";
import { readGapReports, type GapReport } from "./panel-gap.js";
import { readSections, type SeismicSection } from "./panel-seismic.js";
import { readMapLayers, type MapLayer } from "./map-layers.js";
import { readVolumes, type SeismicVolume } from "./seismic-volume-data.js";
import { readGeoScenes, type GeoScene } from "./geo-scene-data.js";
import { readCapabilityRecords, type CapabilityRecord } from "./capability-record.js";
import { t } from "./i18n.js";

/**
 * A run, in the shape the panels read it.
 *
 * Everything here is derived from what the runtime published and nothing is invented. Where a
 * derivation had a choice of definitions — which is true of exactly two things, what counts as an edge
 * between calls and what counts as a number being supported — the definition in use is carried
 * alongside the answer as a string the panel is required to show. A count whose definition is not on
 * screen is a number a reader will take for a different one.
 *
 * The wire shape is the one a run extractor produces: a chain of calls with their whole arguments and
 * results, per-modality data decoded from the same files the run read, the knowledge store's contents
 * with the writes and reads that touched it, and the model's plan, answer and verdict.
 */

/* ------------------------------------------------------------------------------------- the edges */

/**
 * What an edge between two calls means.
 *
 * The trace records execution order. Nothing in it says that call 34's output became call 39's input,
 * so an edge drawn from it counts a modality *switch*, not a dependency — and the difference is the
 * whole content of the phrase "cross-modal reasoning". Mistaking one for the other is the same class
 * of error as a claim with no call behind it, so both definitions are named and the panel says which
 * one produced the number it is showing.
 */
export type EdgeDefinition = "execution-order" | "dataflow";

export const EDGE_DEFINITION_LABEL: Record<EdgeDefinition, string> = {
  "execution-order": "cross-modal transitions (execution order)",
  dataflow: "cross-modal dependencies (dataflow)",
};

export const EDGE_DEFINITION_NOTE: Record<EdgeDefinition, string> = {
  "execution-order":
    "An edge joins consecutive calls. This counts a modality switch, not a dependency: nothing in " +
    "the trace says one call's output reached the next one's arguments.",
  dataflow:
    "An edge joins a call to the earlier calls whose results appear in its arguments, as the runtime " +
    "recorded them at call time.",
};

export interface ChainEdge {
  fromCallID: string;
  toCallID: string;
  crossModal: boolean;
}

/* ------------------------------------------------------------------------------ the knowledge store */

export interface KnowledgeItem {
  /** The whole id. Displayed short; never stored short — a truncated key silently merges items. */
  itemID: string;
  shortID: string;
  schema: string | null;
  modality: string | null;
  tags: string[];
  payload: unknown;
  /** The call that wrote it, which is what stops a model's own number reading as a source. */
  writtenByCallID: string | null;
  /** Calls that later read it back. */
  readByCallIDs: string[];
  /**
   * Item ids this item's payload names.
   *
   * The one edge in the store that is a real relation rather than an inference: the reference run's
   * `final_hazard_judgment` carries eight of them, naming the findings its conclusion rests on. A
   * conclusion that names none is a conclusion resting on nothing, which is worth being able to see.
   */
  references: string[];
  /** How many bytes the payload takes as JSON. What sizes a node, and `0` when there is no payload. */
  payloadBytes: number;
  /**
   * True when the write returned `already_present` — the store is content-addressed, and re-storing an
   * identical fact is not a second item. Rendering it as one would inflate the store on screen.
   */
  unchanged: boolean;
  /**
   * Every call that stored this fact, in order, the first being the one that made it.
   *
   * A second identical store made nothing, and it still happened. Kept as a list rather than folded
   * into `unchanged` because the graph draws it as a second arrow into the same node — which is the
   * only rendering that is true about both halves: the store did not grow, and the model wrote twice.
   */
  writeCallIDs: string[];
  /** Set when the short id the write recorded matches more than one item, so the link is a guess. */
  ambiguousLink: boolean;
}

/* ------------------------------------------------------------------------------------- the claims */

export type ClaimVerdict = "supported" | "unsupported" | null;

export interface RunClaim {
  claimID: string;
  text: string;
  verdict: ClaimVerdict;
  /**
   * Calls the runtime named as supporting this claim, or `null` when it names none for any claim.
   *
   * `null` and `[]` are different findings. `[]` is the verifier saying nothing supports this; `null`
   * is nobody having looked. The audit panel shows them differently because a reader who cannot tell
   * them apart will read the second as the first.
   */
  supportingCallIDs: string[] | null;
  /** The reviewing pass's explanation, kept separate from the claim it assessed. */
  reason?: string | null;
}

/**
 * How a figure in the answer was tied to a call, so the binding can be doubted.
 *
 * `declared` is the runtime saying so. `literal-match` is this client finding the same number inside a
 * recorded result — real evidence that the value exists in the trace, and weaker than a declaration
 * because two calls can return the same number. The distinction is shown, not smoothed over.
 */
export type BindingMethod = "declared" | "literal-match";

export const BINDING_METHOD_NOTE: Record<BindingMethod, string> = {
  declared: "Bound by the call ids the runtime recorded against each claim.",
  "literal-match":
    "Bound by matching the printed value against the numbers inside recorded results. The runtime " +
    "records no claim-to-call binding for this run, so a match shows the value exists in the trace, " +
    "not that this call is where the answer took it from.",
};

export interface Figure {
  /** Character offsets into the answer text, so the panel can underline in place. */
  start: number;
  end: number;
  text: string;
  supportingCallIDs: string[];
  method: BindingMethod;
  /**
   * Whether the value was found in what a call *returned* or in what it was *asked for*.
   *
   * Not the same evidence, and conflating them is how a model's own input reads as a measurement. The
   * synthetic midpoint is an input assumption, even when repeated verbatim in the answer.
   */
  found: "result" | "argument" | "none";
}

/* --------------------------------------------------------------------------------- the data panels */

export interface WaveformTrace {
  key: string;
  station: string;
  sampleRate: number | null;
  startISO: string | null;
  /** Amplitude-normalised to ±1; `peak` carries the true value so the normalisation is not a lie. */
  samples: number[];
  peak: number | null;
  peakUnits: string;
  /** How many source samples one drawn sample stands for. Shown, always. */
  decimation: number;
  sourceSamples: number | null;
}

export interface RasterGrid {
  width: number;
  height: number;
  values: Array<Array<number | null>>;
  min: number;
  max: number;
  /** South, west, north, east. `null` when the run did not georeference the grid. */
  bounds: [number, number, number, number] | null;
  crs: string | null;
  units: string | null;
  decimation: number;
}

export interface SeriesBand {
  key: string;
  label: string;
  units: string | null;
  values: Array<number | null>;
}

export interface TableColumn {
  key: string;
  label: string;
  numeric: boolean;
}

export type Renderable =
  | { kind: "waveform"; id: string; label: string; fromCallIDs: string[]; traces: WaveformTrace[] }
  | { kind: "raster"; id: string; label: string; fromCallIDs: string[]; grid: RasterGrid }
  | {
      kind: "series";
      id: string;
      label: string;
      fromCallIDs: string[];
      startISO: string | null;
      stepSeconds: number | null;
      decimation: number;
      bands: SeriesBand[];
    }
  | {
      kind: "table";
      id: string;
      label: string;
      fromCallIDs: string[];
      columns: TableColumn[];
      rows: Array<Record<string, unknown>>;
    }
  | {
      kind: "vector";
      id: string;
      label: string;
      fromCallIDs: string[];
      points: Array<{ id: string; label: string; lat: number; lon: number; value: number | null }>;
    };

/* --------------------------------------------------------------------------------------- the run */

export interface ResearchRun {
  runID: string;
  calls: ToolCallEntry[];
  byCallID: Map<string, ToolCallEntry>;
  /** Rows for the chain panel, in a stable order with the unstated modality last. */
  modalityRows: string[];
  edges: ChainEdge[];
  edgeDefinition: EdgeDefinition;
  crossModalCount: number;
  edgeCount: number;
  distinctTools: number;
  failedCalls: number;
  /** How many calls carry a duration. A chain with none must not draw duration bars. */
  timedCalls: number;
  /**
   * Failed calls paired with the retry that followed them.
   *
   * Keyed by the failed call. Hiding the failure hides the retry, and the retry is part of what
   * happened — a run that shows only the successful second attempt has erased the seventy-five
   * seconds the first one spent achieving nothing.
   */
  retries: Map<string, string>;
  /**
   * Seconds spent inside tools, against the run's wall clock.
   *
   * The gap between them is the model and the verifier, and it is usually the majority. Both are
   * `null` when the run did not measure them; a derived percentage of two absent numbers is the sort
   * of figure that ends up quoted.
   */
  toolSeconds: number | null;
  /** Seconds spent on calls that failed, which is waiting rather than working. */
  failedSeconds: number | null;
  knowledgeItems: KnowledgeItem[];
  plan: PlannedStep[];
  /**
   * How many sub-tasks the run says it planned, which need not be how many it listed.
   *
   * Both are kept rather than one picked, because when they disagree — a plan that grew after it was
   * counted, or a count that went stale — the disagreement is itself a finding about the record, and a
   * progress bar denominated in either number alone would quietly pick a side. This run's own count
   * happens to agree with what it listed; the field still exists for the run that does not.
   */
  plannedCount: number | null;
  answer: string;
  figures: Figure[];
  figureMethod: BindingMethod;
  claims: RunClaim[];
  verdictPassed: boolean | null;
  stoppedReason: string | null;
  decision: RunDecision | null;
  modelCalls: number | null;
  elapsedSeconds: number | null;
  renderables: Renderable[];
  /**
   * The embedding tile's georeferencing header, when the run read one.
   *
   * Carried because it is the one thing in this run that is in a different projection from everything
   * else, and drawing its footprint against the DEM is how a tile indexed into the wrong extent stops
   * being a plausible picture and becomes a rectangle in the wrong place.
   */
  tile: TileHeader | null;
  /**
   * Wells, with their curves and what the archive holds for each.
   *
   * A run without indexed logs returns an empty list.
   */
  wells: Well[];
  /**
   * Layers a run supplied for itself, beyond what the map panel's hardcoded reader already knows how
   * to draw from a DEM, a station list or a tile header.
   *
   * This is how the actual finding — a glacier inventory, a traced runout, a derived corridor, the
   * lake behind a blockage at each stage — reaches the map at all. Read exactly as strictly as a
   * derived layer: a supplied layer with `bounds` and no `crs` is unplaceable, and one with a
   * `derivationID` and no `validation` is hatched and `UNVALIDATED`, because a run's own document is
   * not a call and must not be able to buy credibility one could not earn.
   */
  map_layers: MapLayer[];
  /**
   * Completeness matrices: rows of things, columns of what might be known, three states per cell.
   *
   * The form sixty-one of the seventy cross-modal questions ask for, and the one an ordinary table
   * cannot carry because it has nowhere to put "not found in what was searched".
   */
  matrices: EvidenceMatrix[];
  /**
   * Core photographs, thin sections and micrographs — an observation at a magnification, from a
   * sample at a depth, rather than a picture.
   */
  observations: Observation[];
  /** A completed gap report explains why a question was declined and what evidence is missing. */
  gaps: GapReport[];
  /** Seismic lines, with what the vertical axis rests on. */
  sections: SeismicSection[];
  volumes?: SeismicVolume[];
  /**
   * Reconstructed geological scenes, in physical coordinates.
   *
   * Kept apart from `volumes` because they are a different claim. A volume is an array with a shape;
   * a scene has a coordinate reference system, a datum and an extent, and refuses to be rendered
   * without them. A run may publish either, both or neither.
   */
  scenes?: GeoScene[];
  /** The manifest the scenes were read from, so the panel can say how many parts it refused. */
  sceneManifest?: unknown;
  /** Tools a model wrote for this case, with the provenance the release gate asks for. */
  capabilities?: CapabilityRecord[];
  /*
   * Documents the decision panels read, carried through unparsed.
   *
   * Each of these panels owns its own reader and its own refusals, so parsing them here would put the
   * validation in two places and let the two disagree. What the run has to do is *carry* them: a panel
   * that reads `context.run["coverage"]` finds nothing unless this field exists, and a panel with no
   * data source is a capability with no caller — which is the defect this codebase produces most.
   *
   * Absent means the document did not contain one. Each panel distinguishes that from an empty one.
   */
  coverage?: unknown;
  revisions?: unknown;
  actionTable?: unknown;
  validation?: unknown;
  decisionContract?: unknown;
  /** Several contracts, when a run carries a case list rather than one case. */
  decisionCases?: unknown;
  caseState?: unknown;
  branches?: unknown;
  jobs?: unknown;
  /** Why a section is empty, when it is. Keyed by panel type; shown instead of a bare empty state. */
  absences: Record<string, string>;
}

/** A GeoTIFF's placement, as the run's tile reader reported it. */
export interface TileHeader {
  crs: string;
  /** Top-left corner, in the CRS's units. */
  origin: [number, number];
  /** Ground units per pixel. */
  pixel: [number, number];
  size: [number, number];
  bands: number | null;
}

export interface RunDecision {
  /** The enum the run was required to produce. */
  value: string;
  /** The model's own number. The verifier does not check it, and the card says so. */
  confidence: number | null;
  reason: string | null;
  keyUncertainty: string | null;
}

/* ------------------------------------------------------------------------------------- reading it */

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** The modality a chain row is filed under when the runtime did not state one. */
export const UNSTATED_MODALITY = t("app.notStated");

export function readResearchRun(raw: unknown, runID = "", liveCalls: readonly ToolCallEntry[] = []): ResearchRun {
  const root = isObject(raw) ? raw : {};
  const calls = list(root["chain"])
    .map((entry, index) => readToolCall(entry, index + 1))
    .filter((entry): entry is ToolCallEntry => entry !== null);
  const merged = new Map(calls.map(call => [call.callID, call]));
  for (const call of liveCalls) {
    const held = merged.get(call.callID);
    // A rolling window can retain only a call's start after its complete result was loaded.
    if (held && call.result === undefined && held.result !== undefined) continue;
    merged.set(call.callID, call);
  }
  return assemble([...merged.values()].sort((a, b) => a.sequence - b.sequence), root, runID);
}

/**
 * A run built from the live event stream alone.
 *
 * The daemon may publish a whole run document — the decoded data, the store, the model's plan — and
 * it may publish nothing but the calls riding on its events. The second case is not a degraded first
 * case: it is what a run *in progress* looks like, and the chain, the call list and the failure
 * markers are exactly as true of it. So the same assembly runs over both, and the panels that have no
 * input say why they are empty rather than the workspace refusing to open.
 */
export function researchRunFromCalls(calls: readonly ToolCallEntry[], runID = ""): ResearchRun {
  return assemble([...calls], {}, runID);
}

function assemble(
  calls: ToolCallEntry[],
  root: Record<string, unknown>,
  runID: string,
): ResearchRun {
  const byCallID = new Map(calls.map((call) => [call.callID, call]));

  const dataflow = calls.some((call) => call.derivedFromCallIDs !== null);
  const edgeDefinition: EdgeDefinition = dataflow ? "dataflow" : "execution-order";
  const edges = dataflow ? dataflowEdges(calls, byCallID) : adjacencyEdges(calls);

  const reasoning = isObject(root["reasoning"]) ? root["reasoning"] : {};
  const answer = str(reasoning["answer"]) ?? "";
  const claims = readClaims(reasoning);
  const declared = claims.some((claim) => claim.supportingCallIDs !== null);
  const figureMethod: BindingMethod = declared ? "declared" : "literal-match";
  const figures = bindFigures(answer, calls, claims, figureMethod);

  const knowledgeItems = readKnowledge(root["knowledge"]);
  const plan = readPlan(reasoning, calls);
  const renderables = readRenderables(root, calls);
  const mapLayers = mapLayersIn(root, calls);

  const absences: Record<string, string> = {};
  if (calls.length === 0) absences["chain"] = "This run published no tool calls.";
  if (knowledgeItems.length === 0) absences["knowledge"] = "This run wrote nothing to the store.";
  if (readWells(root).length === 0) {
    absences["well"] = "This run indexed no logs, core analyses or depth-registered reports.";
  }
  if (readMatrices(root).length === 0) {
    absences["matrix"] = "This run assembled no completeness matrix.";
  }
  if (readObservations(root).length === 0) {
    absences["imagery"] = "This run indexed no core photographs, thin sections or micrographs.";
  }
  if (readGapReports(root).length === 0) {
    absences["gap"] = "This run declined nothing, so there is no gap report.";
  }
  if (readSections(root).length === 0 && readVolumes(root).length === 0) {
    absences["seismic"] = "This run loaded no seismic lines.";
  }
  if (answer === "") absences["reasoning"] = "This run produced no final answer.";
  if (renderables.length === 0) absences["data"] = "This run published no decoded data.";

  const modalityRows = orderModalities(calls);

  return {
    runID: runID || str((isObject(root["generated_from"]) ? root["generated_from"] : {})["run"]) || "",
    calls,
    volumes: readVolumes(root),
    scenes: readGeoScenes(root),
    sceneManifest: root,
    capabilities: readCapabilityRecords(root),
    // Spread only the keys that are present, so `exactOptionalPropertyTypes` keeps "absent" and
    // "present but undefined" as the different things the panels rely on them being.
    ...(root["coverage"] !== undefined ? { coverage: root["coverage"] } : {}),
    ...(root["revisions"] !== undefined ? { revisions: root["revisions"] } : {}),
    ...(root["actionTable"] ?? root["action_table"]) !== undefined
      ? { actionTable: root["actionTable"] ?? root["action_table"] }
      : {},
    ...(root["validation"] !== undefined ? { validation: root["validation"] } : {}),
    ...((root["decisionContract"] ?? root["decision_contract"]) !== undefined
      ? { decisionContract: root["decisionContract"] ?? root["decision_contract"] }
      : {}),
    ...(root["decisionCases"] !== undefined ? { decisionCases: root["decisionCases"] } : {}),
    ...(root["case"] !== undefined ? { caseState: root["case"] } : {}),
    ...(root["branches"] !== undefined ? { branches: root["branches"] } : {}),
    ...(root["jobs"] !== undefined ? { jobs: root["jobs"] } : {}),
    byCallID,
    modalityRows,
    edges,
    edgeDefinition,
    crossModalCount: edges.filter((edge) => edge.crossModal).length,
    edgeCount: edges.length,
    distinctTools: new Set(calls.map((call) => call.tool)).size,
    failedCalls: calls.filter((call) => !call.ok).length,
    timedCalls: calls.filter((call) => call.durationSeconds !== null).length,
    retries: pairRetries(calls),
    toolSeconds:
      num(reasoning["tool_seconds_total"]) ??
      (calls.some((call) => call.durationSeconds !== null)
        ? calls.reduce((total, call) => total + (call.durationSeconds ?? 0), 0)
        : null),
    failedSeconds: calls.some((call) => call.durationSeconds !== null)
      ? calls.filter((call) => !call.ok).reduce((total, call) => total + (call.durationSeconds ?? 0), 0)
      : null,
    knowledgeItems,
    plan,
    plannedCount: num(reasoning["n_plan"]),
    answer,
    figures,
    figureMethod,
    claims,
    verdictPassed: typeof reasoning["verdict_passed"] === "boolean" ? reasoning["verdict_passed"] : null,
    stoppedReason: str(reasoning["stopped_reason"]),
    decision: readDecision(reasoning["decision"]),
    modelCalls: num(reasoning["n_model_calls"]),
    elapsedSeconds: num(reasoning["elapsed_seconds"]),
    renderables,
    tile: readTile(root["embedding"]),
    wells: readWells(root),
    map_layers: mapLayers,
    matrices: readMatrices(root),
    observations: readObservations(root),
    gaps: readGapReports(root),
    sections: readSections(root),
    absences,
  };
}

/**
 * Map evidence can be published by the run document or by a tool result such as the SmartGIS MCP
 * bridge. A result layer without an explicit producer inherits the call that returned it; that is a
 * recorded transport relation, not a guessed dataflow edge.
 */
function mapLayersIn(root: Record<string, unknown>, calls: readonly ToolCallEntry[]): MapLayer[] {
  const out = readMapLayers(root);
  const seen = new Set(out.map((layer) => layer.layerID));
  for (const call of calls) {
    for (const layer of readMapLayers(call.result)) {
      if (seen.has(layer.layerID)) continue;
      seen.add(layer.layerID);
      out.push(layer.callID === null ? { ...layer, callID: call.callID } : layer);
    }
  }
  return out;
}

/**
 * The tile header, or nothing.
 *
 * All four of origin, pixel, size and CRS or none of them: a footprint drawn from three of the four
 * is a rectangle somewhere, and somewhere is exactly what a registration error looks like.
 */
function readTile(raw: unknown): TileHeader | null {
  if (!isObject(raw)) return null;
  const tile = raw["tile"];
  if (!isObject(tile)) return null;
  const pair = (value: unknown): [number, number] | null => {
    const held = list(value).map(num);
    const [first, second] = held;
    return held.length === 2 && first !== null && first !== undefined && second !== null && second !== undefined
      ? [first, second]
      : null;
  };
  const crs = str(tile["crs"]);
  const origin = pair(tile["origin"]);
  const pixel = pair(tile["pixel"]);
  const size = pair(tile["size"]);
  if (crs === null || origin === null || pixel === null || size === null) return null;
  return { crs, origin, pixel, size, bands: num(tile["bands"]) };
}

/**
 * The rows the chain lays calls out on.
 *
 * Ordered by first appearance rather than alphabetically, so the rows read down the page in roughly
 * the order the run touched them, and an unstated modality sorts last — it is a gap in the record, not
 * a kind of data, and putting it in the middle would let it pass for one.
 */
export function orderModalities(calls: readonly ToolCallEntry[]): string[] {
  const seen: string[] = [];
  let unstated = false;
  for (const call of calls) {
    if (call.modality === null) {
      unstated = true;
      continue;
    }
    if (!seen.includes(call.modality)) seen.push(call.modality);
  }
  return unstated ? [...seen, UNSTATED_MODALITY] : seen;
}

export const rowOf = (call: ToolCallEntry): string => call.modality ?? UNSTATED_MODALITY;

/**
 * Pair a failed call with the attempt that repeated it.
 *
 * The rule, stated because the panel draws a line from one call to another on the strength of it: a
 * failed call is paired with the *next* call of the same tool whose arguments are identical. Identical
 * arguments are what makes it a retry rather than a different question that happens to use the same
 * tool, and taking the next one rather than any later one keeps a run that failed the same call three
 * times as a chain of three pairs instead of one call with three retries.
 *
 * A failure nobody repeated has no entry, which is the correct reading: it was abandoned, and the
 * chain shows it hatched and alone.
 */
export function pairRetries(calls: readonly ToolCallEntry[]): Map<string, string> {
  const pairs = new Map<string, string>();
  const taken = new Set<string>();
  for (const [index, call] of calls.entries()) {
    if (call.ok) continue;
    const signature = JSON.stringify(call.args);
    for (let ahead = index + 1; ahead < calls.length; ahead += 1) {
      const later = calls[ahead]!;
      if (taken.has(later.callID)) continue;
      if (later.tool !== call.tool || JSON.stringify(later.args) !== signature) continue;
      pairs.set(call.callID, later.callID);
      taken.add(later.callID);
      break;
    }
  }
  return pairs;
}

function adjacencyEdges(calls: readonly ToolCallEntry[]): ChainEdge[] {
  const edges: ChainEdge[] = [];
  for (let index = 1; index < calls.length; index += 1) {
    const from = calls[index - 1]!;
    const to = calls[index]!;
    edges.push({ fromCallID: from.callID, toCallID: to.callID, crossModal: rowOf(from) !== rowOf(to) });
  }
  return edges;
}

function dataflowEdges(
  calls: readonly ToolCallEntry[],
  byCallID: ReadonlyMap<string, ToolCallEntry>,
): ChainEdge[] {
  const edges: ChainEdge[] = [];
  for (const call of calls) {
    for (const source of call.derivedFromCallIDs ?? []) {
      const from = byCallID.get(source);
      if (!from) continue;
      edges.push({ fromCallID: from.callID, toCallID: call.callID, crossModal: rowOf(from) !== rowOf(call) });
    }
  }
  return edges;
}

/**
 * How many modalities carried data, as against how many rows the chain draws.
 *
 * `analysis` and `knowledge` are things done *to* data rather than kinds of it, and the store is a sink
 * every modality touches. Counting them among the data modalities would let a run that read one kind of
 * file claim three.
 */
const DERIVED_MODALITIES = new Set(["analysis", "knowledge", "other", UNSTATED_MODALITY]);

export function dataModalities(calls: readonly ToolCallEntry[]): string[] {
  return orderModalities(calls).filter((name) => !DERIVED_MODALITIES.has(name));
}

/* ------------------------------------------------------------------------------------ the store */

/**
 * How big a payload is, in the bytes it would take on the wire.
 *
 * `TextEncoder` where there is one so a payload of Tibetan place names is not measured in the
 * characters a Latin alphabet happens to fit in one byte; the length of the JSON otherwise. A
 * payload that cannot be serialised is `0` rather than an exception, because a cyclic object is a
 * broken record and not a reason for the panel to stop drawing.
 */
function byteLength(payload: unknown): number {
  if (payload === undefined || payload === null) return 0;
  try {
    const text = JSON.stringify(payload) ?? "";
    return typeof TextEncoder === "function" ? new TextEncoder().encode(text).length : text.length;
  } catch {
    return 0;
  }
}

function readKnowledge(raw: unknown): KnowledgeItem[] {
  if (!isObject(raw)) return [];
  const items = list(raw["items"]).flatMap((entry) => {
    if (!isObject(entry)) return [];
    const itemID = str(entry["full_id"]) ?? str(entry["id"]);
    if (itemID === null) return [];
    return [
      {
        itemID,
        shortID: itemID.slice(0, 12),
        schema: str(entry["schema"]) ?? str(entry["schema_uri"]),
        modality: str(entry["modality"]),
        tags: list(entry["tags"]).filter((tag): tag is string => typeof tag === "string"),
        payload: entry["payload"],
        references: list(entry["references"]).filter((id): id is string => typeof id === "string"),
        payloadBytes: byteLength(entry["payload"]),
        writtenByCallID: null as string | null,
        readByCallIDs: [] as string[],
        writeCallIDs: [] as string[],
        unchanged: false,
        ambiguousLink: false,
      },
    ];
  });

  /**
   * Match a write's recorded id back to the item it made.
   *
   * The write records a short id and the item carries a long one, so this is a prefix match — and a
   * prefix match can hit twice. When it does the link is marked as a guess rather than drawn as a
   * fact, because "which call wrote this" is precisely the question the panel exists to answer.
   */
  const link = (shortID: string): { item: (typeof items)[number] | null; ambiguous: boolean } => {
    const hits = items.filter((item) => item.itemID.startsWith(shortID));
    return { item: hits[0] ?? null, ambiguous: hits.length > 1 };
  };

  for (const entry of list(raw["writes"])) {
    if (!isObject(entry)) continue;
    const shortID = str(entry["id"]);
    const sequence = num(entry["n"]);
    if (shortID === null || sequence === null) continue;
    const { item, ambiguous } = link(shortID);
    if (!item) continue;
    // The first write is the one that made the item; a later identical store returned `already_present`
    // and made nothing, so it must not overwrite the provenance of the write that did.
    if (item.writtenByCallID === null) item.writtenByCallID = `call-${sequence}`;
    if (!item.writeCallIDs.includes(`call-${sequence}`)) item.writeCallIDs.push(`call-${sequence}`);
    if (entry["already"] === true) item.unchanged = true;
    if (ambiguous) item.ambiguousLink = true;
  }

  for (const entry of list(raw["reads"])) {
    if (!isObject(entry)) continue;
    const shortID = str(entry["id"]);
    const sequence = num(entry["n"]);
    if (shortID === null || sequence === null) continue;
    const { item, ambiguous } = link(shortID);
    if (!item) continue;
    item.readByCallIDs.push(`call-${sequence}`);
    if (ambiguous) item.ambiguousLink = true;
  }

  return items;
}

/* ------------------------------------------------------------------------------------- the plan */

/**
 * The model's own decomposition, with each step tied to the calls that carried it out.
 *
 * Steps are matched to calls by the tool names they name. That is a weak binding and it is labelled as
 * one, but it is the only one the trace supports and it answers the question that matters: a step that
 * names a tool no call in the run ever used did not happen, including steps the run abandoned.
 *
 * A step naming no tool is `unlinked`, not `not_run`. Being unable to tell is a third state, and
 * folding it into either of the other two invents a finding.
 */
function readPlan(reasoning: Record<string, unknown>, calls: readonly ToolCallEntry[]): PlannedStep[] {
  const ran = new Set(calls.map((call) => call.tool));
  const everyTool = new Set<string>([...ran]);
  for (const entry of list(reasoning["tools_available"])) {
    if (typeof entry === "string") everyTool.add(entry);
  }
  const byTool = new Map<string, string[]>();
  for (const call of calls) {
    const held = byTool.get(call.tool) ?? [];
    held.push(call.callID);
    byTool.set(call.tool, held);
  }

  return list(reasoning["plan"]).flatMap((entry, index): PlannedStep[] => {
    if (!isObject(entry)) return [];
    const text = str(entry["text"]);
    if (text === null) return [];
    const ordinal = num(entry["n"]) ?? index + 1;
    const declared = list(entry["call_ids"]).filter((id): id is string => typeof id === "string");
    if (declared.length > 0) {
      return [{ ordinal, text, callIDs: declared, state: "ran" as const, reason: null }];
    }
    const named = [...everyTool].filter((tool) => text.includes(tool));
    if (named.length === 0) {
      return [
        {
          ordinal,
          text,
          callIDs: [],
          state: "unlinked" as const,
          reason: "Names no tool, so whether it ran cannot be told from the trace.",
        },
      ];
    }
    const callIDs = named.flatMap((tool) => byTool.get(tool) ?? []);
    if (callIDs.length > 0) return [{ ordinal, text, callIDs, state: "ran" as const, reason: null }];
    return [
      {
        ordinal,
        text,
        callIDs: [],
        state: "not_run" as const,
        reason: `Names ${named.join(", ")}, which no call in this run used.`,
      },
    ];
  });
}

/* ----------------------------------------------------------------------------------- the claims */

function readClaims(reasoning: Record<string, unknown>): RunClaim[] {
  return list(reasoning["claims"]).flatMap<RunClaim>((entry, index) => {
    if (typeof entry === "string") {
      return [{ claimID: `claim-${index + 1}`, text: entry, verdict: null, supportingCallIDs: null }];
    }
    if (!isObject(entry)) return [];
    const text = str(entry["text"]) ?? str(entry["statement"]);
    if (text === null) return [];
    const supporting = entry["supporting_call_ids"];
    return [
      {
        claimID: str(entry["claim_id"]) ?? `claim-${index + 1}`,
        text,
        reason: str(entry["reason"]),
        verdict:
          entry["supported"] === true
            ? ("supported" as const)
            : entry["supported"] === false
              ? ("unsupported" as const)
              : null,
        supportingCallIDs: Array.isArray(supporting)
          ? supporting.filter((id): id is string => typeof id === "string")
          : null,
      },
    ];
  });
}

/**
 * Every number in the answer, and the calls it can be reached from.
 *
 * Which tokens count as figures, stated because the marker is only worth anything if its rule is:
 *
 *   - a number with a decimal point, or of three digits or more, or carrying a unit or per-cent sign;
 *   - not part of a date or a time, which are identifiers rather than measurements;
 *   - and small bare integers are skipped, because "two events" is prose, not a quantity anybody
 *     traces, and marking it unsupported would bury the sixteen that matter under sixty that do not.
 *
 * A figure with no supporting call is not filtered out. It is the finding.
 */
export function bindFigures(
  answer: string,
  calls: readonly ToolCallEntry[],
  claims: readonly RunClaim[],
  method: BindingMethod,
): Figure[] {
  if (answer === "") return [];
  if (method === "declared") {
    const declared = [...new Set(claims.flatMap((claim) => claim.supportingCallIDs ?? []))];
    return figureTokens(answer).map((token) => ({
      ...token,
      supportingCallIDs: declared,
      method,
      found: "result" as const,
    }));
  }

  const fromResults = new Map<string, string[]>();
  const fromArgs = new Map<string, string[]>();
  const add = (index: Map<string, string[]>, value: string, callID: string): void => {
    const held = index.get(value);
    if (held) held.push(callID);
    else index.set(value, [callID]);
  };
  for (const call of calls) {
    if (!call.ok) continue;
    for (const value of numbersIn(call.result)) add(fromResults, value, call.callID);
    for (const value of numbersIn(call.args)) add(fromArgs, value, call.callID);
  }

  return figureTokens(answer).map((token) => {
    const value = Number(token.text.replace(/[,%\s]/g, ""));
    if (!Number.isFinite(value)) {
      return { ...token, supportingCallIDs: [], method, found: "none" as const };
    }
    const key = canonicalNumber(value);
    const returned = fromResults.get(key);
    if (returned) {
      return { ...token, supportingCallIDs: returned, method, found: "result" as const };
    }
    const asked = fromArgs.get(key);
    if (asked) {
      // Reachable, and not sourced. The panel marks it as unsupported and says where it was found.
      return { ...token, supportingCallIDs: [], method, found: "argument" as const };
    }
    return { ...token, supportingCallIDs: [], method, found: "none" as const };
  });
}

/**
 * A number as written in prose: optional sign, digits with thousands separators, optional decimal.
 *
 * The inner group must end on a digit. Without that, `674,` in a comma-separated list carried its
 * comma into the token, and the token then parsed as a different number from the one on the page.
 */
const FIGURE = /-?\d(?:[\d,]*\d)?(?:\.\d+)?/g;
const UNIT_AFTER = /^\s*(?:%|percent|km|m|mm|cm|s|km\/s|m\/s|Mm3|Mm³|km2|km²|m2|m²|°C|C|dB|kg|Hz)\b/;

function figureTokens(answer: string): Array<{ start: number; end: number; text: string }> {
  const found: Array<{ start: number; end: number; text: string }> = [];
  FIGURE.lastIndex = 0;
  for (let match = FIGURE.exec(answer); match !== null; match = FIGURE.exec(answer)) {
    const start = match.index;
    const end = start + match[0].length;
    const before = answer.slice(Math.max(0, start - 1), start);
    const after = answer.slice(end, end + 8);
    /*
     * Inside a date, a clock time, or an identifier.
     *
     * `2026-08-26` and `06:00:35` are identifiers rather than measurements, and underlining their
     * parts puts three unsupported markers on one timestamp. `sim7000east` is an event id, and the
     * `7000` inside it is not a quantity at all — the first version of this matcher flagged it as an
     * unsupported claim, which is exactly the false accusation that makes a marker stop being read.
     */
    if (/[-:/]/.test(before) || /^[-:/]\d/.test(after)) continue;
    if (/[A-Za-z]/.test(before) || /^[A-Za-z]/.test(after)) continue;
    const text = match[0];
    const value = Number(text.replace(/,/g, ""));
    if (!Number.isFinite(value)) continue;
    // A bare four-digit year is a date somebody wrote without punctuation. It is not measured.
    if (Number.isInteger(value) && value >= 1900 && value <= 2099 && !text.includes(".") && !UNIT_AFTER.test(after)) {
      continue;
    }
    const quantitative =
      text.includes(".") || Math.abs(value) >= 100 || UNIT_AFTER.test(after) || after.startsWith("%");
    if (!quantitative) continue;
    found.push({ start, end, text });
  }
  return found;
}

function readDecision(raw: unknown): RunDecision | null {
  if (!isObject(raw)) return null;
  const entries = Object.entries(raw);
  if (entries.length === 0) return null;
  // The enum is whichever field is not one of the three the contract names, so a run that calls its
  // verdict `hazard_level` and one that calls it `classification` both render.
  const known = new Set(["confidence_0_to_1", "confidence", "reason", "key_uncertainty", "key_uncertainties"]);
  const enumEntry = entries.find(([key, value]) => !known.has(key) && typeof value === "string");
  const uncertainty = raw["key_uncertainty"] ?? raw["key_uncertainties"];
  return {
    value: enumEntry ? String(enumEntry[1]) : "",
    confidence: num(raw["confidence_0_to_1"]) ?? num(raw["confidence"]),
    reason: str(raw["reason"]),
    keyUncertainty: Array.isArray(uncertainty) ? uncertainty.map(String).join("; ") : str(uncertainty),
  };
}

/* -------------------------------------------------------------------------------- the data panels */

/**
 * Turn the run's decoded data into renderables, each declaring the renderer it needs.
 *
 * The artifact contract publishes a media type, a size and a revision, which selects no renderer at
 * all: `application/octet-stream` is as true of a seismogram as of an elevation grid, and neither can
 * be drawn from it. So each renderable here declares its kind and carries the minimum that kind needs
 * — a raster its bounds and extent, a waveform its sample rate and start, a series its time base — and
 * a source that cannot supply them produces no renderable rather than a broken one.
 */
function readRenderables(root: Record<string, unknown>, calls: readonly ToolCallEntry[]): Renderable[] {
  const out: Renderable[] = [];
  const callsOf = (tool: string): string[] =>
    calls.filter((call) => call.tool === tool).map((call) => call.callID);
  const sourcesOf = (raw: unknown, fallback: string[]): string[] =>
    isObject(raw) && Array.isArray(raw["from_call_ids"])
      ? raw["from_call_ids"].filter((id): id is string => typeof id === "string")
      : fallback;

  const seismic = isObject(root["seismic"]) ? root["seismic"] : {};
  const traces = list(seismic["traces"]).flatMap((entry) => {
    if (!isObject(entry)) return [];
    const key = str(entry["key"]);
    const samples = list(entry["y"]).filter((value): value is number => typeof value === "number");
    if (key === null || samples.length === 0) return [];
    return [
      {
        key,
        station: str(entry["station"]) ?? key.split(".")[1] ?? key,
        sampleRate: num(entry["rate"]),
        startISO: str(entry["t0"]),
        samples,
        peak: num(entry["peak_counts"]),
        peakUnits: "counts",
        decimation: num(entry["decimation"]) ?? 1,
        sourceSamples: num(entry["npts"]),
      },
    ];
  });
  if (traces.length > 0) {
    out.push({
      kind: "waveform",
      id: "seismic-traces",
      label: "Vertical-component ground motion",
      fromCallIDs: sourcesOf(seismic, callsOf("fetch_waveform")),
      traces,
    });
  }

  const terrain = isObject(root["terrain"]) ? root["terrain"] : {};
  for (const entry of list(terrain["grids"])) {
    const grid = readGrid(entry, "z", "m");
    if (!grid) continue;
    const label = str((entry as Record<string, unknown>)["case"]) ?? "elevation";
    out.push({
      kind: "raster",
      id: `terrain-${label}`,
      label: `Elevation — ${label}`,
      fromCallIDs: sourcesOf(entry, callsOf("describe_elevation_tile")),
      grid,
    });
  }

  // Additional decoded fields retain their own units, registration and explicit source bindings.
  // A missing-value diagnostic, for example, must not become an elevation hillshade by inference.
  for (const entry of list(root["rasters"])) {
    if (!isObject(entry)) continue;
    const grid = readGrid(entry, "v", str(entry["units"]));
    const id = str(entry["id"]);
    if (!grid || id === null) continue;
    out.push({kind:"raster",id,label:str(entry["label"])??id,fromCallIDs:sourcesOf(entry,[]),grid});
  }

  const embedding = isObject(root["embedding"]) ? root["embedding"] : {};
  const similarity = readGrid(embedding["similarity"], "v", null);
  if (similarity) {
    out.push({
      kind: "raster",
      id: "embedding-similarity",
      label: "Embedding similarity",
      fromCallIDs: sourcesOf(embedding["similarity"], callsOf("embedding_similarity_sweep")),
      grid: similarity,
    });
  }
  const onGrid = readGrid(embedding["dem_same_grid"], "z", "m");
  if (onGrid) {
    out.push({
      kind: "raster",
      id: "embedding-dem",
      label: "Elevation on the embedding grid",
      fromCallIDs: sourcesOf(embedding["dem_same_grid"], callsOf("describe_embedding_tile")),
      grid: onGrid,
    });
  }

  const weather = isObject(root["weather"]) ? root["weather"] : {};
  for (const [index, entry] of list(weather["series"]).entries()) {
    if (!isObject(entry)) continue;
    const precip = list(entry["precip"]).map(readNullableNumber);
    const temp = list(entry["temp"]).map(readNullableNumber);
    if (precip.length === 0 && temp.length === 0) continue;
    const bands: SeriesBand[] = [];
    if (precip.length > 0) bands.push({ key: "precip", label: "Precipitation", units: "mm", values: precip });
    if (temp.length > 0) bands.push({ key: "temp", label: "Temperature", units: "°C", values: temp });
    const decimation = num(entry["decimation"]) ?? 1;
    out.push({
      kind: "series",
      id: `weather-${index}`,
      label: `Weather — ${str(entry["start"]) ?? "?"} to ${str(entry["end"]) ?? "?"}`,
      fromCallIDs: sourcesOf(entry, callsOf("fetch_weather_series")),
      startISO: str(entry["start"]),
      // The source is hourly, so one drawn point stands for `decimation` hours. Stated rather than
      // assumed by the renderer, which has no way to know the cadence of a series it is handed.
      stepSeconds: 3600 * decimation,
      decimation,
      bands,
    });
  }

  const catalogues = isObject(root["catalogues"]) ? root["catalogues"] : {};
  for(const entry of list(root["tables"])){
    if(!isObject(entry)||str(entry["id"])===null||str(entry["label"])===null)continue;
    const rows=list(entry["rows"]).filter(isObject);if(!rows.length)continue;
    out.push({kind:"table",id:String(entry["id"]),label:String(entry["label"]),fromCallIDs:sourcesOf(entry,[]),columns:columnsOf(rows),rows});
  }
  const tables: Array<[string, string, string]> = [
    ["events", "Event catalogue", "fetch_event_catalog"],
    ["stations", "Seismic stations", "find_seismic_stations"],
    ["optical", "Optical scenes", "search_optical_scenes"],
    ["sar", "SAR scenes", "search_sar_scenes"],
    ["waveform_availability", "Waveform availability", "fetch_waveform"],
  ];
  for (const [key, label, tool] of tables) {
    const rows = list(catalogues[key]).filter(isObject);
    if (rows.length === 0) continue;
    out.push({ kind: "table", id: `catalogue-${key}`, label, fromCallIDs: callsOf(tool), columns: columnsOf(rows), rows });
  }

  const impoundment = list(terrain["impoundment"]).filter(isObject);
  if (impoundment.length > 0) {
    out.push({
      kind: "table",
      id: "impoundment",
      label: "Impoundment volume by water level",
      fromCallIDs: callsOf("compute_impoundment"),
      columns: columnsOf(impoundment),
      rows: impoundment,
    });
  }

  const measurements = list(seismic["measurements"]).filter(isObject);
  if (measurements.length > 0) {
    out.push({
      kind: "table",
      id: "ground-motion",
      label: "Ground motion measurements",
      fromCallIDs: callsOf("measure_ground_motion"),
      columns: columnsOf(measurements),
      rows: measurements,
    });
  }

  const points = [
    ...pointsFrom(list(catalogues["stations"]), "station", "sta"),
    ...pointsFrom(list(catalogues["events"]), "event", "event_id"),
  ];
  if (points.length > 0) {
    out.push({
      kind: "vector",
      id: "stations-and-events",
      label: "Stations and events",
      fromCallIDs: [...callsOf("find_seismic_stations"), ...callsOf("fetch_event_catalog")],
      points,
    });
  }

  return out;
}

const readNullableNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

function readGrid(raw: unknown, valuesKey: string, units: string | null): RasterGrid | null {
  if (!isObject(raw)) return null;
  const rows = list(raw[valuesKey]);
  if (rows.length === 0) return null;
  const values = rows.map((row) => list(row).map(readNullableNumber));
  const width = values[0]?.length ?? 0;
  if (width === 0) return null;
  const bounds = list(raw["bounds"]).map(readNullableNumber);
  const georeferenced = bounds.length === 4 && bounds.every((value): value is number => value !== null);
  const flat = values.flat().filter((value): value is number => value !== null);
  /*
   * Folded, not spread. This runs while the whole run is being read, before any panel exists, so a
   * spread that throws here does not break a panel — it breaks the workbench. Large rasters can exceed the argument limit.
   */
  const span = spanOf(flat);
  if (span === null) return null;
  return {
    width,
    height: values.length,
    values,
    min: num(raw["min"]) ?? span.low,
    max: num(raw["max"]) ?? span.high,
    bounds: georeferenced ? [bounds[0]!, bounds[1]!, bounds[2]!, bounds[3]!] : null,
    // Named only when the run named it. A grid drawn on a stated frame it was never given is a map of
    // somewhere else.
    crs: str(raw["crs"]) ?? (georeferenced ? "EPSG:4326" : null),
    units,
    decimation: num(raw["decimation"]) ?? 1,
  };
}

/**
 * Columns from the rows themselves, in first-seen order.
 *
 * A column is numeric when every value present in it is a number, which is what decides right
 * alignment and tabular figures. One string in a column of numbers makes it a text column, because a
 * right-aligned "unavailable" beside a column of measurements reads as a measurement.
 */
export function columnsOf(rows: ReadonlyArray<Record<string, unknown>>): TableColumn[] {
  const keys: string[] = [];
  for (const row of rows) for (const key of Object.keys(row)) if (!keys.includes(key)) keys.push(key);
  return keys
    .filter((key) => rows.some((row) => !isObject(row[key]) && !Array.isArray(row[key])))
    .map((key) => {
      const present = rows.map((row) => row[key]).filter((value) => value !== null && value !== undefined);
      return {
        key,
        label: key.replace(/_/g, " "),
        numeric: present.length > 0 && present.every((value) => typeof value === "number"),
      };
    });
}

function pointsFrom(
  rows: readonly unknown[],
  prefix: string,
  labelKey: string,
): Array<{ id: string; label: string; lat: number; lon: number; value: number | null }> {
  return rows.flatMap((entry, index) => {
    if (!isObject(entry)) return [];
    const lat = num(entry["latitude"]) ?? num(entry["lat"]);
    const lon = num(entry["longitude"]) ?? num(entry["lon"]);
    if (lat === null || lon === null) return [];
    return [
      {
        id: `${prefix}-${index}`,
        label: str(entry[labelKey]) ?? str(entry["station"]) ?? `${prefix} ${index + 1}`,
        lat,
        lon,
        value: num(entry["magnitude"]),
      },
    ];
  });
}

/**
 * A bounding box out of a call's arguments, when it has one.
 *
 * Read from the argument names the tools actually use rather than guessed from any four numbers, so a
 * call with a `min` and a `max` that mean something else does not draw a rectangle over Tibet. The
 * order is latitude first, which is what the selection bus takes.
 *
 * **Nothing calls this.** It said "Used to put a call's footprint on a map panel", and no map panel
 * reads a call's arguments for bounds — so a tool call with geographic arguments shows no footprint
 * anywhere. It is the only reader of the `minlatitude`/`min_lat` argument names in the client, so
 * deleting it would take the capability with it; wiring it is a product decision, recorded in
 * RELEASE.md rather than made here.
 */
export function bboxOf(call: ToolCallEntry): [number, number, number, number] | null {
  const args = call.args;
  const south = num(args["minlatitude"]) ?? num(args["min_lat"]) ?? num(args["south"]);
  const west = num(args["minlongitude"]) ?? num(args["min_lon"]) ?? num(args["west"]);
  const north = num(args["maxlatitude"]) ?? num(args["max_lat"]) ?? num(args["north"]);
  const east = num(args["maxlongitude"]) ?? num(args["max_lon"]) ?? num(args["east"]);
  if (south === null || west === null || north === null || east === null) return null;
  return [south, west, north, east];
}

/** The chain panel's title bar: what this run is, in counts, with the edge definition named. */
export function runHeadline(run: ResearchRun): string {
  const modalities = dataModalities(run.calls).length;
  return (
    `${run.calls.length} calls · ${run.distinctTools} tools · ${modalities} data ` +
    `${modalities === 1 ? "modality" : "modalities"} · ${run.crossModalCount} of ${run.edgeCount} ` +
    EDGE_DEFINITION_LABEL[run.edgeDefinition]
  );
}
