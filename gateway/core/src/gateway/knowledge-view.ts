import { readCitation } from "../agent/locator.js";
import { overlayValidity } from "./validity-store.js";
import { posteriorTimeOf } from "../agent/temporal.js";
import type { KnowledgeGap as StoredGap, KnowledgeItem } from "../knowledge.js";
import { extractionConfidence, reliabilityFrom, type Reliability } from "../agent/extraction-reliability.js";
import type { KnowledgeClaim, KnowledgeView } from "./workbench-models.js";

const TEXTUAL = new Set(["text", "code", "document"]);

function describe(item: KnowledgeItem): string {
  const kind = item.kind.replace(/_/g, " ");
  const type = item.media_type ? ` (${item.media_type})` : "";
  const relations = item.relations?.length ? `, ${item.relations.length} relation(s)` : "";
  return `${kind.charAt(0).toUpperCase()}${kind.slice(1)}${type}${relations}`;
}

export function claimConfidence(
  item: KnowledgeItem,
  measured?: (model: string) => Reliability | undefined,
): number | null {
  const declared = item.uncertainty?.["confidence"];
  const basisName = item.uncertainty?.["basis"];

  if (basisName === "recognized") {
    const engine = item.uncertainty?.["recognized_by"];
    const record = typeof engine === "string" ? measured?.(engine) : undefined;
    return extractionConfidence(
      "recognized",
      record ?? reliabilityFrom({ checked: 0, passed: 0 }),
      typeof declared === "number" ? declared : undefined,
    ).value;
  }
  if (typeof declared === "number" && declared >= 0 && declared <= 1) return declared;

  const basis = item.uncertainty?.["basis"];

  if (basis === "checked" || basis === "observed") {
    return extractionConfidence(basis, reliabilityFrom({ checked: 0, passed: 0 })).value;
  }
  if (basis === "decoded" || basis === "described") {
    const model = item.uncertainty?.["described_by"];
    const record = typeof model === "string" ? measured?.(model) : undefined;

    return extractionConfidence(basis, record ?? reliabilityFrom({ checked: 0, passed: 0 })).value;
  }
  return null;
}

export function claimBasis(item: KnowledgeItem): string | null {
  const stated = item.uncertainty?.["basis"];
  if (typeof stated === "string" && stated !== "") return stated;
  const recorded = (item.payload as { basis?: unknown } | undefined)?.basis;
  return typeof recorded === "string" && recorded !== "" ? recorded : null;
}

export function evidenceOf(item: KnowledgeItem): string[] {
  const provenance = (item.provenance ?? [])
    .map((p) => (typeof p === "string" ? p : (p.uri ?? (p as { id?: string }).id ?? "")))
    .filter(Boolean);
  const artifact = item.artifact_ref ? [item.artifact_ref] : [];
  const observations = (item.relations ?? []).filter(r => ["supported_by", "contradicted_by"].includes(r.predicate)).map(r => r.target_id);
  return [...new Set([...provenance, ...artifact, ...observations])];
}

export function claimFrom(
  item: KnowledgeItem,
  measured?: (model: string) => Reliability | undefined,

  locate?: (payload: { root?: unknown; path?: unknown }) => string | undefined,

  asserted?: Map<string, import("./validity-store.js").Validity>,
): KnowledgeClaim {
  const textual = TEXTUAL.has(item.modality);
  const confidence = claimConfidence(item, measured);
  return {
    claim_id: item.id,

    statement: (textual && item.text_surface) || item.text_surface || describe(item),

    state: item.supersedes?.length ? "revises" : "asserted",

    confidence: confidence ?? -1,
    evidence_ids: evidenceOf(item),
    modality: item.modality,
    artifact_ref: item.artifact_ref ?? null,
    media_type: item.media_type ?? null,
    content_hash: item.content_hash ?? null,

    basis: typeof item.uncertainty?.["basis"] === "string" ? (item.uncertainty["basis"] as string) : null,

    source:
      typeof (item.payload as { path?: unknown } | undefined)?.path === "string"
        ? ((item.payload as { path: string }).path)
        : null,

    source_path: locate?.((item.payload ?? {}) as { root?: unknown; path?: unknown }) ?? null,

    citation: readCitation((item.payload as { citation?: unknown } | undefined)?.citation ?? null),
    described_by:
      typeof item.uncertainty?.["described_by"] === "string"
        ? (item.uncertainty["described_by"] as string)
        : null,

    limits:
      typeof item.uncertainty?.["limits"] === "string" ? (item.uncertainty["limits"] as string) : null,

    recognized_by:
      typeof item.uncertainty?.["recognized_by"] === "string"
        ? (item.uncertainty["recognized_by"] as string)
        : null,
    recorded_at: typeof item.created_at === "string" ? item.created_at : null,

    ...(() => {
      const payload = (item.payload ?? {}) as Record<string, unknown>;

      const time = posteriorTimeOf({
        text: item.text_surface ?? null,
        path: typeof payload["path"] === "string" ? payload["path"] : null,
        fileModified: typeof payload["modified_at"] === "string" ? payload["modified_at"] : null,

        basis: claimBasis(item),
      });

      const over = overlayValidity(time, asserted?.get(item.id));
      return {
        valid_from: over.from,
        valid_to: over.to,
        valid_basis: over.basis,
        valid_evidence: time.evidence,
        valid_ambiguous: time.ambiguous,

        valid_confidence: over.confidence,
        valid_because: over.because,

        valid_closed: over.closed,
      };
    })(),
  };
}

export const CLAIMS_IN_VIEW = 500;

export const GAPS_IN_VIEW = 200;

export function gapsInView(gaps: readonly StoredGap[]): KnowledgeView["gaps"] {
  return gaps
    .filter((gap) => gap.status !== "resolved")
    .sort((a, b) => (b.updated_at ?? b.created_at ?? "").localeCompare(a.updated_at ?? a.created_at ?? ""))
    .slice(0, GAPS_IN_VIEW)
    .map((gap) => ({ gap_id: gap.id, statement: gap.question, state: gap.status ?? "open" }));
}

export function sourceKeyOf(item: KnowledgeItem): string {
  const payload = (item.payload ?? {}) as { root?: unknown; path?: unknown };
  if (typeof payload.root === "string" && payload.root !== "") {
    const path = typeof payload.path === "string" ? payload.path : "";
    const slash = path.indexOf("/");
    return `${payload.root}/${slash > 0 ? path.slice(0, slash) : ""}`;
  }
  const uri = item.provenance?.[0]?.uri ?? "";
  const scheme = /^([a-z][\w+.-]*:\/\/[^/#?]*)/i.exec(uri);
  return scheme ? scheme[1]! : "";
}

export function takingTurns(newestFirst: readonly KnowledgeItem[]): KnowledgeItem[] {
  const groups = new Map<string, KnowledgeItem[]>();
  for (const item of newestFirst) {
    const key = sourceKeyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  const out: KnowledgeItem[] = [];
  let open = [...groups.values()].map((group) => ({ group, at: 0 }));
  while (open.length > 0) {
    for (const turn of open) out.push(turn.group[turn.at++]!);
    open = open.filter((turn) => turn.at < turn.group.length);
  }
  return out;
}

export function fromEachSource(items: readonly KnowledgeItem[], count: number): KnowledgeItem[] {
  return fromEach(items, count, sourceKeyOf, (a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? ""));
}

export function fromEach<T>(values: readonly T[], count: number, keyOf: (value: T) => string, compare: (a: T, b: T) => number): T[] {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const key = keyOf(value);
    const group = groups.get(key);
    if (group) group.push(value);
    else groups.set(key, [value]);
  }
  const heads = [...groups.entries()]
    .map(([key, group]) => ({ key, first: firstSorted(group, count, compare) }))
    .sort((a, b) => compare(a.first[0]!, b.first[0]!) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const chosen = new Set<T>();
  for (let round = 0; chosen.size < count; round += 1) {
    const turn = heads.filter((head) => round < head.first.length);
    if (turn.length === 0) break;
    for (const head of turn) if (chosen.size < count) chosen.add(head.first[round]!);
  }

  return firstSorted(values.filter((value) => chosen.has(value)), count, compare);
}

export function knowledgeViewFrom(
  items: readonly KnowledgeItem[],
  snapshotId: string,
  retired: ReadonlySet<string> = new Set(),
  measured?: (model: string) => Reliability | undefined,
  locate?: (payload: { root?: unknown; path?: unknown }) => string | undefined,
  asserted?: Map<string, import("./validity-store.js").Validity>,

  gaps: readonly StoredGap[] = [],
): KnowledgeView {
  const live = items.filter((item) => !retired.has(item.id));
  const newest = fromEachSource(live, CLAIMS_IN_VIEW);
  return {
    snapshot_id: snapshotId,
    total_claims: live.length,
    claims: newest.map((item) => claimFrom(item, measured, locate, asserted)),
    gaps: gapsInView(gaps),
  };
}

const byName = new Intl.Collator("en", { numeric: true }).compare;

function firstSorted<T>(values: readonly T[], count: number, compare: (a: T, b: T) => number): T[] {
  if (values.length <= count) return [...values].sort(compare);

  const later = (i: number, j: number): boolean => {
    const order = compare(values[i]!, values[j]!);
    return order > 0 || (order === 0 && i > j);
  };

  const heap: number[] = [];
  const swap = (a: number, b: number): void => {
    const held = heap[a]!;
    heap[a] = heap[b]!;
    heap[b] = held;
  };
  for (let i = 0; i < values.length && count > 0; i += 1) {
    if (heap.length < count) {
      heap.push(i);
      for (let at = heap.length - 1; at > 0;) {
        const up = (at - 1) >> 1;
        if (!later(heap[at]!, heap[up]!)) break;
        swap(at, up);
        at = up;
      }
      continue;
    }
    if (!later(heap[0]!, i)) continue;
    heap[0] = i;
    for (let at = 0; ;) {
      const left = at * 2 + 1;
      const right = left + 1;
      let top = at;
      if (left < heap.length && later(heap[left]!, heap[top]!)) top = left;
      if (right < heap.length && later(heap[right]!, heap[top]!)) top = right;
      if (top === at) break;
      swap(at, top);
      at = top;
    }
  }
  return heap.sort((i, j) => (later(i, j) ? 1 : later(j, i) ? -1 : 0)).map((i) => values[i]!);
}

export interface StoredFile {

  path: string;
  name: string;

  origin: "folder" | "chat";

  folder: string | null;
  passages: number;

  modality: string;

  read_at: string | null;
}

export interface StoredFiles {

  total: number;

  passages: number;
  files: StoredFile[];

  history_passages: number;

  unfiled: number;
}

export const STORED_FILES_IN_VIEW = 300;

const CHAT_FILES = /\/\.imbra-gateway\/daemon\/(?:dropped|upload-groups)\//;

export function storedFilesFrom(
  items: readonly KnowledgeItem[],
  retired: ReadonlySet<string>,
  locate: (payload: { root?: unknown; path?: unknown }) => string | undefined,

  folders: readonly string[],

  history: readonly string[],
): StoredFiles {
  const byPath = new Map<string, { passages: number; modalities: Map<string, number>; readAt: string | null }>();
  let passages = 0;
  let historyPassages = 0;
  let unfiled = 0;
  for (const item of items) {
    if (retired.has(item.id)) continue;
    const payload = (item.payload ?? {}) as { root?: unknown; path?: unknown };
    const path = locate(payload) ?? (typeof payload.path === "string" && payload.path.startsWith("/") ? payload.path : undefined);
    if (path === undefined) {
      unfiled += 1;
      continue;
    }
    if (history.some((root) => path.startsWith(root))) {
      historyPassages += 1;
      continue;
    }
    passages += 1;
    const held = byPath.get(path) ?? { passages: 0, modalities: new Map<string, number>(), readAt: null };
    held.passages += 1;
    const modality = typeof item.modality === "string" ? item.modality : "text";
    held.modalities.set(modality, (held.modalities.get(modality) ?? 0) + 1);
    if (item.created_at && (held.readAt === null || item.created_at > held.readAt)) held.readAt = item.created_at;
    byPath.set(path, held);
  }

  const deepestFirst = [...new Set(folders)].sort((a, b) => b.length - a.length);

  const files = fromEach([...byPath.entries()], STORED_FILES_IN_VIEW, ([path]) => path.slice(0, path.lastIndexOf("/")),
    ([pathA, a], [pathB, b]) => (b.readAt ?? "").localeCompare(a.readAt ?? "") || byName(pathA, pathB))
    .map(([path, held]): StoredFile => {
      const chat = CHAT_FILES.test(path);
      return {
        path,
        name: path.slice(path.lastIndexOf("/") + 1),
        origin: chat ? "chat" : "folder",
        folder: chat ? null : deepestFirst.find((folder) => path === folder || path.startsWith(`${folder}/`)) ?? path.slice(0, path.lastIndexOf("/")),
        passages: held.passages,
        modality: [...held.modalities.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "text",
        read_at: held.readAt,
      };
    });
  return { total: byPath.size, passages, files, history_passages: historyPassages, unfiled };
}
