import { createHash } from "node:crypto";
import { basename, isAbsolute, join } from "node:path";

import type { KnowledgeItem } from "../knowledge.js";
import { claimBasis, evidenceOf, takingTurns } from "./knowledge-view.js";

export class GraphViewError extends Error {}

export interface GraphNode {
  id: string;
  kind: "artifact" | "part" | "gap" | "knowledge" | "meeting" | "segment" | "person" | "activity";
  label: string;
  modality: string;
  availability: "recorded" | "missing" | "unknown";
  reading: "indexed" | "native_only" | "partial" | "failed" | "unread" | "unknown";
  detail: string;
  artifact: { artifact_id: string; content_sha256?: string; media_type?: string } | null;
  locator: { work: string | null; upload: string | null; path: string | null; ordinal: number | null; location: Record<string, unknown> };
  provenance: { schema_id: string | null; schema_version: string | null; producer: string | null; model: string | null; transform: string | null; fidelity: string | null };
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  kind: "contains" | "derived_from" | "has_gap" | "references" | "spoken_by" | "participated_in" | "evidenced_by" | "assigned_to";
  predicate: string | null;
  basis: string;
  target_status: "in_scope" | "unavailable";
}

export interface GraphPage {
  schema_version: "1.0.0";
  scope: { kind: "workspace"; account: string; sources: string[]; excluded: string[] };
  revision: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
  counts: { nodes: number; edges: number; files: number; parts: number; unread: number; issues: number };
  next_cursor: string | null;
  complete: boolean;
  extensions: Record<string, unknown>;
}

const line = (text: string, limit = 110): string => {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= limit) return flat;
  const cut = flat.slice(0, limit);
  const space = cut.lastIndexOf(" ");
  return `${space > limit * 0.6 ? cut.slice(0, space) : cut}…`;
};

const emptyLocator = (): GraphNode["locator"] =>
  ({ work: null, upload: null, path: null, ordinal: null, location: {} });

const emptyProvenance = (): GraphNode["provenance"] =>
  ({ schema_id: null, schema_version: null, producer: null, model: null, transform: null, fidelity: null });

function readingFor(basis: string | undefined): GraphNode["reading"] {
  switch (basis) {
    case "decoded": return "indexed";
    case "recognized": return "partial";
    case "described": return "native_only";
    case "observations": return "indexed";
    case "model_assertion": return "unread";

    case "claimed": return "unread";
    case undefined: return "unknown";
    default: return "unknown";
  }
}

export type Locate = (payload: { root?: unknown; path?: unknown }) => string | undefined;

interface Source {

  id: string;

  path: string | null;
  name: string;
}

function sourceOf(payload: Record<string, unknown>, locate?: Locate): Source | null {
  const path = typeof payload["path"] === "string" ? payload["path"].trim() : "";
  if (path === "") return null;
  const located = locate?.(payload) ?? (isAbsolute(path) ? path : undefined);
  if (located !== undefined) return { id: `file:${located}`, path: located, name: basename(located) };
  const root = typeof payload["root"] === "string" ? payload["root"].trim() : "";
  if (root === "") return null;

  if (isAbsolute(root)) {
    const joined = join(root, path);
    return { id: `file:${joined}`, path: joined, name: basename(joined) };
  }
  return { id: `file:${root}/${path}`, path: null, name: basename(path) };
}

function learnedHow(basis: string | undefined, item: KnowledgeItem, payload: Record<string, unknown>): string {
  const named = (key: string): string | null => {
    const value = item.uncertainty?.[key] ?? payload[key];
    return typeof value === "string" && value !== "" ? value : null;
  };
  switch (basis) {
    case "decoded": return "Read out of the file by a parser.";
    case "recognized": return `Read off the picture by text recognition${named("recognized_by") ? ` (${named("recognized_by")})` : ""}, which can get letters wrong.`;
    case "described": return `What ${named("described_by") ?? "a vision model"} said the picture shows; the picture itself was not read.`;
    case "heard": return "Transcribed from a recording by speech recognition.";
    case "observations":
    case "observed": return "Taken from recorded observations.";
    case "claimed": return "Said by a model in a chat. Nobody has checked it.";
    case "model_assertion": return "A model's own statement. Nothing was read to produce it.";
    case "checked": return "Checked by a person.";
    case "inferred": return "Inferred from other facts.";
    case undefined: return "How this was learned was not recorded.";
    default: return `Recorded as ${basis.replace(/_/g, " ")}.`;
  }
}

export interface GraphOptions {

  cursor?: string | null;
  limit?: number;
  account?: string;

  revision?: string;

  locate?: Locate;

  ids?: readonly string[];

  nameOf?: (evidenceId: string) => string | undefined;

  people?: readonly GraphPerson[];
}

export interface GraphPerson {
  id: string;
  name: string;

  aliases?: readonly string[];
}

export function namePatterns(people: readonly GraphPerson[]): Array<{ id: string; name: string; pattern: NameFinder }> {
  const namesOf = (person: GraphPerson): string[] => [person.name, ...(person.aliases ?? [])]
    .map((name) => name.trim().replace(/^@/, ""))
    .filter((name) => name.length >= 2);
  return people.flatMap((person) => {
    const names = namesOf(person);
    if (names.length === 0 || person.id.trim() === "") return [];
    const others = people.filter((other) => other.id !== person.id).flatMap(namesOf);
    return [{ id: person.id, name: person.name, pattern: nameFinder(names, others) }];
  });
}

export interface NameFinder {
  test(text: string): boolean;
}

const UNSPACED = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}";

const WORD_BEFORE = `(?:(?![${UNSPACED}])[\\p{L}\\p{N}\\p{M}])`;

const WORD_AFTER = `(?:(?![${UNSPACED}\\p{Script=Hangul}])[\\p{L}\\p{N}\\p{M}])`;
const RUN_BEFORE = new RegExp(`[${UNSPACED}]*$`, "u");
const RUN_AFTER = new RegExp(`^[${UNSPACED}]*`, "u");

const REFERENCE_LINE = /\[(?:[JMDCRNPSZA]|EB\/OL|[JMDC]\/OL)\]/;
const WORDS = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("zh", { granularity: "word" }) : null;

export function nameFinder(names: readonly string[], others: readonly string[] = []): NameFinder {
  const patterns = names.map((name) =>
    new RegExp(`(?<!${WORD_BEFORE})${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!${WORD_AFTER})${AUTHOR_AFTER}`, "gu"));
  const longer = (text: string, start: number, found: string): boolean => others.some((other) => {
    if (other.length <= found.length) return false;
    for (let at = other.indexOf(found); at !== -1; at = other.indexOf(found, at + 1)) {
      if (at <= start && text.startsWith(other, start - at)) return true;
    }
    return false;
  });
  return {
    test(text: string): boolean {
      return patterns.some((pattern) => [...text.matchAll(pattern)].some((found) => {
        const start = found.index;
        const end = start + found[0].length;
        if (longer(text, start, found[0])) return false;
        const lineEnd = text.indexOf("\n", end);
        if (REFERENCE_LINE.test(text.slice(text.lastIndexOf("\n", start) + 1, lineEnd === -1 ? text.length : lineEnd))) return false;
        const before = RUN_BEFORE.exec(text.slice(Math.max(0, start - 200), start))?.[0] ?? "";
        const after = RUN_AFTER.exec(text.slice(end, end + 200))?.[0] ?? "";
        if ((before === "" && after === "") || WORDS === null) return true;
        const edges = new Set([before.length + found[0].length + after.length]);
        for (const word of WORDS.segment(before + found[0] + after)) edges.add(word.index);
        return edges.has(before.length) && edges.has(before.length + found[0].length);
      }));
    },
  };
}

export const AUTHOR_AFTER = "(?!,\\s*\\p{Lu}\\.)(?!\\s+et\\s+al\\b)" +
  "(?![ \\t]+(?!(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December)\\b)\\p{Lu}\\p{Ll})";

export const DEFAULT_GRAPH_LIMIT = 100;
export const MAX_GRAPH_LIMIT = 500;

export const PAGE_NODES = 100;

const READER = "agent://runtime:indexer";
export const PAGE_EDGES = 1_000;

const CHECKER = "agent://runtime:operator";

function citedBy(item: KnowledgeItem, grounded: boolean): string[] {
  const checked = claimBasis(item) === "checked";
  return evidenceOf(item).filter((id) => !(grounded && (id === READER || (checked && id === CHECKER))));
}

export function missingEvidence(item: KnowledgeItem, held: ReadonlySet<string>, locate?: Locate): boolean {
  const source = sourceOf((item.payload ?? {}) as Record<string, unknown>, locate);

  if (source !== null && source.path === null) return true;
  const grounded = source !== null || Boolean(item.artifact_ref);
  const cited = citedBy(item, grounded);
  if (cited.length === 0) return !grounded;
  return cited.some((id) => !held.has(id));
}

export function graphOrder(items: readonly KnowledgeItem[], locate?: Locate): KnowledgeItem[] {
  const held = new Set(items.map((item) => item.id));
  const missing = new Map(items.map((item) => [item.id, missingEvidence(item, held, locate)]));
  const sorted = [...items].sort((a, b) =>
    Number(missing.get(b.id)) - Number(missing.get(a.id)) ||
    (b.created_at ?? "").localeCompare(a.created_at ?? "") ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  return [...sorted.filter((item) => missing.get(item.id)), ...takingTurns(sorted.filter((item) => !missing.get(item.id)))];
}

export function revisionOf(items: readonly KnowledgeItem[]): string {
  const hash = createHash("sha256");
  for (const line of items.map((item) => `${item.id}\u0000${item.content_hash}`).sort()) hash.update(`${line}\n`);
  return `knowledge-${items.length}-${hash.digest("hex").slice(0, 16)}`;
}

export function graphFrom(items: readonly KnowledgeItem[], options: GraphOptions = {}): GraphPage {
  const limit = Math.max(1, Math.min(options.limit ?? DEFAULT_GRAPH_LIMIT, MAX_GRAPH_LIMIT));
  const start = Number.parseInt(options.cursor ?? "0", 10);
  const from = Number.isInteger(start) && start > 0 ? start : 0;
  const byId = options.ids === undefined ? null : new Map(items.map((item) => [item.id, item]));
  const ordered = byId === null
    ? graphOrder(items, options.locate)
    : [...new Set(options.ids)].flatMap((id) => { const item = byId.get(id); return item === undefined ? [] : [item]; });
  const page = ordered.slice(from, from + limit);

  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  const held = new Set(items.map((item) => item.id));
  const named = namePatterns(options.people ?? []);
  let files = 0;
  let issues = 0;
  let unread = 0;
  let taken = 0;

  for (const item of page) {

    const adding = new Map<string, GraphNode>();
    const adds: GraphEdge[] = [];
    const add = (node: GraphNode): void => { if (!nodes.has(node.id) && !adding.has(node.id)) adding.set(node.id, node); };
    let fileAdded = 0;
    let issuesAdded = 0;
    const payload = (item.payload ?? {}) as Record<string, unknown>;

    const basis = claimBasis(item) ?? undefined;
    const source = sourceOf(payload, options.locate);
    const reading = readingFor(basis);

    add({
      id: item.id,
      kind: "knowledge",
      label: line(item.text_surface ?? item.id),
      modality: item.modality ?? "unknown",
      availability: "recorded",
      reading,

      detail: learnedHow(basis, item, payload),
      artifact: null,
      locator: { ...emptyLocator(), path: source?.path ?? null },
      provenance: {
        ...emptyProvenance(),
        producer: typeof payload["recognized_by"] === "string" ? payload["recognized_by"] : null,
        model: typeof payload["described_by"] === "string" ? payload["described_by"] : null,
        fidelity: basis ?? null,
      },
    });

    if (source !== null) {
      const located = source.path !== null;
      if (!nodes.has(source.id) && !adding.has(source.id)) {
        fileAdded += 1;
        add({
          id: source.id,
          kind: "artifact",
          label: source.name,
          modality: item.modality ?? "unknown",

          availability: located ? "recorded" : "missing",
          reading: "indexed",
          detail: source.path ?? `Read from ${source.name}, in a folder this workspace no longer has on record, so it cannot be opened.`,
          artifact: null,
          locator: { ...emptyLocator(), path: source.path },
          provenance: emptyProvenance(),
        });
      }
      if (!located) issuesAdded += 1;
      adds.push({
        id: `${item.id}->${source.id}`,
        source: item.id,
        target: source.id,
        kind: "derived_from",
        predicate: null,
        basis: basis ?? "unrecorded",
        target_status: located ? "in_scope" : "unavailable",
      });
    }

    const grounded = source !== null || Boolean(item.artifact_ref);

    for (const evidenceId of citedBy(item, grounded)) {

      const present = held.has(evidenceId);
      if (!present) {
        issuesAdded += 1;
        if (!nodes.has(evidenceId)) {
          add({
            id: evidenceId,
            kind: "gap",
            label: options.nameOf?.(evidenceId) ?? evidenceId,
            modality: "unknown",
            availability: "missing",
            reading: "unknown",
            detail: "Cited as evidence; not held in this store.",
            artifact: null,
            locator: emptyLocator(),
            provenance: emptyProvenance(),
          });
        }
      }
      adds.push({
        id: `${item.id}=>${evidenceId}`,
        source: item.id,
        target: evidenceId,
        kind: "evidenced_by",
        predicate: null,
        basis: basis ?? "unrecorded",
        target_status: present ? "in_scope" : "unavailable",
      });
    }

    for (const relation of item.relations ?? []) {

      if (["supported_by", "contradicted_by"].includes(relation.predicate)) continue;
      adds.push({
        id: `${item.id}~${relation.predicate}~${relation.target_id}`,
        source: item.id,
        target: relation.target_id,
        kind: "references",
        predicate: relation.predicate,
        basis: basis ?? "unrecorded",
        target_status: held.has(relation.target_id) ? "in_scope" : "unavailable",
      });
    }

    for (const person of named) {
      if (!person.pattern.test(item.text_surface ?? "")) continue;
      const personId = `person:${person.id}`;
      add({
        id: personId,
        kind: "person",
        label: person.name,
        modality: "person",
        availability: "recorded",
        reading: "unknown",
        detail: "A person this workspace knows. Each fact that names them points here.",
        artifact: null,
        locator: emptyLocator(),
        provenance: emptyProvenance(),
      });
      adds.push({
        id: `${item.id}->${personId}`,
        source: item.id,
        target: personId,
        kind: "references",
        predicate: "mentions",
        basis: basis ?? "unrecorded",
        target_status: "in_scope",
      });
    }

    if (taken > 0 && (nodes.size + adding.size > PAGE_NODES || edges.length + adds.length > PAGE_EDGES)) break;
    for (const node of adding.values()) nodes.set(node.id, node);
    edges.push(...adds);
    files += fileAdded;
    issues += issuesAdded;
    if (reading === "unread") unread += 1;
    taken += 1;
  }

  const next = from + taken;
  const complete = next >= ordered.length;
  return {
    schema_version: "1.0.0",
    scope: { kind: "workspace", account: options.account ?? "local", sources: ["knowledge"], excluded: [] },
    revision: options.revision ?? revisionOf(items),
    nodes: [...nodes.values()],
    edges,
    counts: { nodes: nodes.size, edges: edges.length, files, parts: taken, unread, issues },

    next_cursor: complete ? null : String(next),
    complete,
    extensions: {},
  };
}
