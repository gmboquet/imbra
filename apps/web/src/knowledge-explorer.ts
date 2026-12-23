/**
 * One index over everything a model can read when it answers.
 *
 * The material is real but it arrives in four shapes from three places, and until now each had its
 * own screen: knowledge claims and run artifacts from the daemon, conversations from this browser,
 * and Library files from a separate workspace service. Somebody asking "what does it actually know
 * about Penobscot" had to visit three panels and hold the answer in their head.
 *
 * So this flattens them into one `ExplorerItem` and the views project it. The flattening is the whole
 * design problem, because these things are not alike and pretending they are is how an explorer comes
 * to offer Delete on something immutable.
 *
 * **What is editable, and what is not.** A knowledge claim is content-addressed and immutable: the
 * store returns `already_present` for a re-store of an identical fact. "Edit" on a claim cannot mean
 * mutate — it means supersede, which makes a *new* item and retires the old one, and that is a
 * different act with a different cost. A conversation title is just a string in this browser and can
 * genuinely be edited. `actionsFor` below is where that distinction is kept, once, so no view has to
 * remember it.
 */

import { claimTimeOf } from "@imbra/client-contracts";
import { citationInWords, readCitation, type Citation } from "./citation-view.js";
import { t as tt } from "./i18n.js";
export class ExplorerError extends Error {}

/* ------------------------------------------------------------------------------- the flat item */

export type ItemKind =
  | "claim" | "artifact" | "conversation"
  | "person" | "agent" | "model"
  // What happened. A meeting is the event; a message is one thing said. Separate kinds because a
  // person page wants "attended" and "said" to be different questions.
  | "meeting" | "message"
  | "task" | "project" | "resource";

/**
 * How sure the system is that a link is real.
 *
 * On the **edge**, not the item, and that placement is the whole point. That a meeting happened is
 * certain; that it was Ana speaking at 14:02 is not. Putting confidence on the link lets a person
 * show a hundred things and say which forty it is sure about — and a model that tailors itself
 * to you is only as good as the attributions it learns from, so a wrong one does lasting damage.
 */
export type Attribution = "confirmed" | "suggested" | "ambiguous" | "inferred";

export type LinkKind =
  | "said" | "wrote" | "assigned" | "attended" | "mentions"
  | "depends_on" | "uses" | "derived_from";

export interface ItemLink {
  kind: LinkKind;
  targetId: string;
  confidence: Attribution;
  /**
   * Whether the other end is an item this index holds.
   *
   * A dangling edge is not the same as a real one and must not render as one. Absent means nobody
   * has resolved this link yet, which is different again from having resolved it and found nothing.
   * See `resolveLinks`.
   */
  resolved?: boolean;
}

/**
 * What every view reads.
 *
 * Absence is typed rather than blanked, following the rule this system is built on: `null` means
 * nobody looked, `[]` means somebody looked and found none. A claim with `evidenceIds: []` was
 * checked and rests on nothing; one with `null` was never examined. Rendering both as "no evidence"
 * would let the second borrow the credibility of the first.
 */
export interface ExplorerItem {
  id: string;
  kind: ItemKind;
  /** One line, for a list. Never the whole statement. */
  label: string;
  /** The full text where there is one, for reading and for export. */
  body: string | null;
  /** `text`, `structured`, `image`, `video`, … as the store recorded it. Null when it recorded none. */
  modality: string | null;
  /** How this came to be known: decoded, recognized, described, model_assertion, observations. */
  basis: string | null;
  /** Where on disk it came from, when it came from a file. */
  sourcePath: string | null;
  /**
   * Where *inside* that file it came from.
   *
   * Separate from `sourcePath` because they answer different questions and only one of them makes a
   * claim checkable. A path locates it to within a whole GeoTIFF or a whole log; this locates it to a
   * pixel window or a depth interval. Null for a reader that does not record one, which is most of
   * them today and is rendered as that fact rather than as a blank.
   */
  citation: Citation | null;
  mediaType: string | null;
  /** The bytes behind it, when there are any to fetch. */
  artifactRef: string | null;
  recordedAt: string | null;
  confidence: number | null;
  evidenceIds: readonly string[] | null;
  sizeBytes: number | null;

  /**
   * When this was true, as against `recordedAt`, which is when it was written down.
   *
   * The daemon supplies these now: it reads a date out of the claim's own words, failing that out of
   * the file's name, failing that the file's modification time — and `validBasis` says which, because
   * the three are not equally good evidence and a date without its provenance invites the belief that
   * the store *knows* when something was true. It inferred it.
   *
   * Still never back-filled from `recordedAt`. A 1994 map indexed this morning is a 1994 fact, and a
   * fake `validFrom` would be indistinguishable from a real one afterwards.
   */
  validFrom: string | null;
  validTo: string | null;
  /** `stated`, `named`, `filed`, or `none`. Null from a daemon too old to say. */
  validBasis: string | null;
  /** The exact text the date came from, so a reader can check the inference instead of trusting it. */
  validEvidence: string | null;
  /** Several dates were found and disagreed, so the range spans them rather than picking one. */
  validAmbiguous: boolean;
  /**
   * How much the date is worth, 0 to 1, and what argued against it.
   *
   * The daemon has computed both since the date posterior replaced the cascade, and nothing read
   * either. A timeline that draws a bar from a filesystem timestamp exactly as confidently as one
   * from a title slide is lying, and the sentence is the only place the disagreement is recorded.
   */
  validConfidence: number | null;
  validBecause: string | null;

  /**
   * A task's duration and what it is waiting on.
   *
   * On the item rather than in a parallel structure keyed by id, so a task that reaches a view
   * carries everything that view needs. Absent on every other kind, which is what optional means.
   */
  taskEstimate?: { optimistic: number | null; likely: number; pessimistic: number | null } | null;
  taskNeeds?: readonly { kind: string; label: string; state: "absent" | "in_progress" | "ready" }[];

  /** Typed edges. A person page is this item plus everything pointing at it; there is no person table. */
  links: readonly ItemLink[];
}

/**
 * How much to trust a link asserted by a claim, from how the claim itself came to be known.
 *
 * Read from `basis` rather than assumed, because the difference is the whole point: something
 * decoded from a file is a reading, and something a model asserted is a guess that looks identical
 * once it is a row in a list.
 */
export function attributionFromBasis(basis: string | null): Attribution {
  switch (basis) {
    case "decoded":
    case "observations":
      return "confirmed";
    case "recognized":
    case "described":
      return "suggested";
    case "model_assertion":
      return "inferred";
    default:
      // Not "confirmed by default". An unrecorded basis is an unknown one.
      return "ambiguous";
  }
}

const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;

const firstLine = (value: string, limit = 120): string => {
  const line = value.replace(/\s+/g, " ").trim();
  if (line.length <= limit) return line;
  const cut = line.slice(0, limit);
  const space = cut.lastIndexOf(" ");
  return `${space > limit * 0.6 ? cut.slice(0, space) : cut}…`;
};

/** Claims, as the workbench document carries them. */
export function claimsToItems(claims: readonly Record<string, unknown>[]): ExplorerItem[] {
  return claims.map((c) => {
    const statement = text(c["statement"]) ?? "";
    return {
      id: String(c["claim_id"] ?? ""),
      kind: "claim" as const,
      label: statement === "" ? "(a claim with no statement)" : firstLine(statement),
      body: statement === "" ? null : statement,
      modality: text(c["modality"]),
      basis: text(c["basis"]),
      sourcePath: text(c["source_path"]),
      citation: readCitation(c["citation"]),
      mediaType: text(c["media_type"]),
      artifactRef: text(c["artifact_ref"]),
      recordedAt: text(c["recorded_at"]),
      confidence: typeof c["confidence"] === "number" && Number.isFinite(c["confidence"]) && c["confidence"] >= 0 && c["confidence"] <= 1 ? c["confidence"] : null,
      // Absent and empty are different answers; see ExplorerItem.
      evidenceIds: Array.isArray(c["evidence_ids"]) ? (c["evidence_ids"] as string[]) : null,
      sizeBytes: null,
      // When the content is about, inferred by the daemon and arriving with how. See ExplorerItem.
      /*
       * Through the contract decoder, not five hand-written coercions.
       *
       * These fields were read here by name with no validation while no contract described them at
       * all -- so the web client could see them, the Swift client could not, and nothing checked
       * that what arrived was usable. `claimTimeOf` is the one reader: absent stays null, malformed
       * degrades to an undated claim carrying the reason, and the same rules apply on iOS.
       */
      ...(() => {
        const time = claimTimeOf(c);
        return {
          validFrom: time?.valid_from ?? null,
          validTo: time?.valid_to ?? null,
          validBasis: time?.valid_basis ?? null,
          validEvidence: time?.valid_evidence ?? null,
          validAmbiguous: time?.valid_ambiguous ?? false,
          validConfidence: time?.valid_confidence ?? null,
          validBecause: time?.valid_because ?? null,
        };
      })(),
      /*
       * Edges the claim already implies, made explicit.
       *
       * `evidence_ids` and `artifact_ref` have always been there and nothing could traverse them —
       * a claim knew what it rested on and no view could ask "what else rests on this". Reading
       * them as links is most of what makes a graph out of the store already on disk.
       */
      links: [
        ...(Array.isArray(c["evidence_ids"]) ? (c["evidence_ids"] as string[]) : []).map((id) => ({
          kind: "derived_from" as const,
          targetId: id,
          confidence: attributionFromBasis(text(c["basis"])),
        })),
        ...(text(c["artifact_ref"]) === null ? [] : [{
          kind: "derived_from" as const,
          targetId: text(c["artifact_ref"])!,
          confidence: attributionFromBasis(text(c["basis"])),
        }]),
      ],
    };
  }).filter((item) => item.id !== "");
}

/**
 * Artifacts: the bytes a run produced or somebody dropped in.
 *
 * An artifact has no statement, so its label is its media type and size. Giving it an invented
 * sentence would make it read like a claim, and the difference between "the system believes X" and
 * "these bytes exist" is not a difference to paper over.
 */
/**
 * What a stored artifact is, by the schema it was written under, where that says.
 *
 * Every chat answer is stored whole as an artifact, and each was listed in Info › Files as
 * "text/plain · 3.1 KiB" under "Not from a file", a row nobody could place (2026-09-30). Said by what
 * the bytes are, not by anything they claim.
 */
const ARTIFACT_NAMES: Readonly<Record<string, () => string>> = {
  "mixle-agent://result/text/1": () => tt("info.answerFullText"),
};

export function artifactsToItems(artifacts: readonly Record<string, unknown>[]): ExplorerItem[] {
  return artifacts.map((a) => {
    const id = String(a["artifact_id"] ?? "");
    const media = text(a["media_type"]);
    const size = typeof a["size_bytes"] === "number" ? a["size_bytes"] : null;
    const named = ARTIFACT_NAMES[text(a["schema_id"]) ?? ""]?.();
    return {
      id,
      kind: "artifact" as const,
      label: `${named ?? media ?? "unknown type"}${size === null ? "" : ` · ${humanBytes(size)}`}`,
      body: null,
      modality: media === null ? null : modalityOfMedia(media),
      // An artifact is bytes that were stored. Nothing has read them here.
      basis: null,
      sourcePath: null,
    citation: null,
      mediaType: media,
      artifactRef: id,
      recordedAt: null,
      confidence: null,
      evidenceIds: null,
      sizeBytes: size,
      validFrom: null,
      validTo: null,
      validBasis: null,
      validEvidence: null,
      validAmbiguous: false,
      validConfidence: null,
      validBecause: null,
      links: [],
    };
  }).filter((item) => item.id !== "");
}

export function conversationsToItems(
  conversations: readonly { id: string; title: string; updatedAt?: string; problemIds?: readonly string[]; archivedAt?: string }[],
): ExplorerItem[] {
  return conversations.map((c) => ({
    id: c.id,
    kind: "conversation" as const,
    label: c.title,
    body: null,
    // Archived is hidden from the chat list, not gone, and the Library is where things are found.
    modality: c.archivedAt === undefined ? "conversation" : "archived conversation",
    basis: null,
    sourcePath: null,
    citation: null,
    mediaType: null,
    artifactRef: null,
    recordedAt: c.updatedAt ?? null,
    confidence: null,
    evidenceIds: c.problemIds ?? null,
    sizeBytes: null,
    validFrom: null,
    validTo: null,
    validBasis: null,
    validEvidence: null,
    validAmbiguous: false,
    validConfidence: null,
    validBecause: null,
    // A conversation is where its problems were raised. Confirmed: the client filed them itself.
    links: (c.problemIds ?? []).map((id) => ({ kind: "derived_from" as const, targetId: id, confidence: "confirmed" as const })),
  }));
}

/** The coarse modality a media type implies, for grouping bytes beside claims about them. */
export function modalityOfMedia(mediaType: string): string {
  const top = mediaType.split("/")[0] ?? "";
  if (top === "image" || top === "video" || top === "audio") return top;
  if (/json|csv|parquet|x-npy/.test(mediaType)) return "structured";
  if (top === "text") return "text";
  return "binary";
}

/**
 * The artifact id inside a reference, or null when there is nothing fetchable.
 *
 * A claim's `artifact_ref` is not an id. In the live store it is a URI — `mixle-artifact://sei…` —
 * and handing that to `artifactUrl` builds `v1/artifacts/mixle-artifact%3A%2F%2F…`, which 404s. The
 * failure looks like a missing file rather than a mis-parsed reference, so it is worth doing here
 * once rather than in each view.
 */
export function artifactIdOf(reference: string | null): string | null {
  if (reference === null) return null;
  const trimmed = reference.trim();
  if (trimmed === "") return null;
  const scheme = /^[a-z][a-z0-9+.-]*:\/\/(.+)$/i.exec(trimmed);
  const id = (scheme ? scheme[1]! : trimmed).replace(/^\/+/, "");
  return id === "" ? null : id;
}

export function humanBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KiB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MiB`;
  return `${(value / 1024 ** 3).toFixed(1)} GiB`;
}

/**
 * Agents, from the participants the session already publishes.
 *
 * Projected rather than stored. The daemon owns agent identity; copying it here would create a
 * second answer to "what can this agent do" that goes stale the first time an agent gains a skill.
 */
export function agentsToItems(participants: readonly Record<string, unknown>[]): ExplorerItem[] {
  return participants.map((a) => {
    const id = String(a["agent_id"] ?? "");
    const capabilities = Array.isArray(a["capabilities"]) ? (a["capabilities"] as string[]) : [];
    return {
      id: `agent:${id}`,
      kind: "agent" as const,
      label: String(a["display_name"] ?? id),
      body: text(a["description"]),
      modality: "agent",
      basis: null,
      sourcePath: null,
    citation: null,
      mediaType: null,
      artifactRef: null,
      recordedAt: null,
      confidence: null,
      // What it is allowed to reach for. Empty is a real answer: an agent with no tools.
      evidenceIds: capabilities,
      sizeBytes: null,
      validFrom: null,
      validTo: null,
      validBasis: null,
      validEvidence: null,
      validAmbiguous: false,
      validConfidence: null,
      validBecause: null,
      links: capabilities.map((c) => ({ kind: "uses" as const, targetId: `tool:${c}`, confidence: "confirmed" as const })),
    };
  }).filter((item) => item.id !== "agent:");
}

/**
 * Models, local and configured-remote together.
 *
 * One list because the question a reader has is "what can answer this", and splitting by where it
 * runs answers a different one. Where it runs is a field.
 */
export function modelsToItems(
  local: readonly Record<string, unknown>[],
  credentials: readonly Record<string, unknown>[] = [],
): ExplorerItem[] {
  const here = local.map((m) => {
    const name = String(m["name"] ?? "");
    const capabilities = Array.isArray(m["capabilities"]) ? (m["capabilities"] as string[]) : [];
    const size = typeof m["size_bytes"] === "number" ? m["size_bytes"] : null;
    return {
      id: `model:${name}`,
      kind: "model" as const,
      label: name,
      // Measured on this machine rather than copied from a card. What a vendor says it was trained
      // on is not recorded at all, because an unverifiable claim presented as a record is worse
      // than an absent one.
      body: `Runs on this machine. ${capabilities.length > 0 ? capabilities.join(", ") : "no capabilities reported"}.`,
      modality: "model",
      basis: "observations",
      sourcePath: null,
    citation: null,
      mediaType: null,
      artifactRef: null,
      recordedAt: null,
      confidence: null,
      evidenceIds: capabilities,
      sizeBytes: size,
      validFrom: null,
      validTo: null,
      validBasis: null,
      validEvidence: null,
      validAmbiguous: false,
      validConfidence: null,
      validBecause: null,
      links: [],
    };
  }).filter((item) => item.id !== "model:");

  const remote = credentials.map((c) => {
    const provider = String(c["provider"] ?? "");
    const model = text(c["default_model"]);
    const configured = c["configured"] === true;
    return {
      id: `model:${provider}/${model ?? "default"}`,
      kind: "model" as const,
      label: model ?? provider,
      // Stated plainly: an unconfigured provider is listed so you know it exists, not so you think
      // you can use it.
      body: `${provider}, off this machine. ${configured ? "A key is configured." : "No key configured, so it cannot be reached."}`,
      modality: "model",
      basis: null,
      sourcePath: null,
    citation: null,
      mediaType: null,
      artifactRef: null,
      recordedAt: null,
      confidence: null,
      evidenceIds: configured ? [] : null,
      sizeBytes: null,
      validFrom: null,
      validTo: null,
      validBasis: null,
      validEvidence: null,
      validAmbiguous: false,
      validConfidence: null,
      validBecause: null,
      links: [],
    };
  }).filter((item) => !item.id.endsWith("/default") || item.label !== "");

  return [...here, ...remote];
}

/** Machines and other capacity. Devices are paired elsewhere; this links to them rather than copying. */
export function devicesToItems(devices: readonly Record<string, unknown>[]): ExplorerItem[] {
  return devices.map((d) => {
    const id = String(d["device_id"] ?? "");
    const revoked = d["revoked"] === true;
    return {
      id: `resource:${id}`,
      kind: "resource" as const,
      label: String(d["label"] ?? id),
      body: revoked ? "Paired, then revoked. It cannot reach this workspace." : "A paired computer.",
      modality: "computer",
      basis: null,
      sourcePath: null,
    citation: null,
      mediaType: null,
      artifactRef: null,
      recordedAt: text(d["paired_at"]),
      confidence: null,
      evidenceIds: Array.isArray(d["effects"]) ? (d["effects"] as string[]) : null,
      sizeBytes: null,
      // A device genuinely has validity: paired at, revoked at. The one kind that can fill these in
      // today, which is also what makes them worth having.
      validFrom: text(d["paired_at"]),
      validTo: revoked ? text(d["last_seen_at"]) : null,
      validBasis: null,
      validEvidence: null,
      validAmbiguous: false,
      validConfidence: null,
      validBecause: null,
      links: [],
    };
  }).filter((item) => item.id !== "resource:");
}

/**
 * Tasks, as items.
 *
 * The schedule fields ride along on the item rather than living in a parallel structure, so a task
 * turns up in a search beside the claims it produced and the person it is assigned to — which is
 * the whole argument for one index. The timeline reads the same rows.
 */
export interface TaskInput {
  taskId: string;
  title: string;
  assignee?: string | null;
  dependencies?: readonly string[];
  milestone?: string | null;
  startsAfter?: string | null;
  estimate?: { optimistic: number | null; likely: number; pessimistic: number | null } | null;
  needs?: readonly { kind: string; label: string; state: "absent" | "in_progress" | "ready" }[];
  confidence?: string;
  state?: string;
  notes?: string | null;
  createdAt?: string | null;
}

/**
 * Point every edge at an item that exists, or mark it as pointing at nothing.
 *
 * The ids in this index are written by different places at different times. A person item is
 * `person:<id>` because this function's caller prefixes it; a task's `assignee` is whatever somebody
 * typed, usually bare. So a task assigned to `researcher-42` never matched the person item
 * `person:researcher-42`, and the person view reported "nothing refers to them yet" about
 * somebody with three tasks against them.
 *
 * That is not a display quirk: it means half the graph pointed at nothing, and nothing anywhere said
 * so. Found by using this on real work -- and only for *one* of the two people, because the other's
 * stored assignee happened to carry the prefix already, which is exactly how a bug like this
 * survives a demo.
 *
 * Mirrors `resolve` in the daemon's `item-view.ts`. A prefix difference is one thing spelled two
 * ways and is normalised; anything still unmatched is flagged rather than dropped, because "assigned
 * to somebody this store does not hold" is a fact worth showing.
 */
const PREFIXED = /^(person|agent|model|task|project|meeting|message|resource|claim|artifact|conversation):/;

export function resolveLinks(items: readonly ExplorerItem[]): ExplorerItem[] {
  const ids = new Set(items.map((i) => i.id));
  const byBare = new Map<string, string>();
  for (const id of ids) {
    const bare = id.replace(PREFIXED, "");
    if (!byBare.has(bare)) byBare.set(bare, id);
  }
  return items.map((item) => ({
    ...item,
    links: item.links.map((link) => {
      if (ids.has(link.targetId)) return { ...link, resolved: true };
      const found = byBare.get(link.targetId.replace(PREFIXED, ""));
      return found === undefined ? { ...link, resolved: false } : { ...link, targetId: found, resolved: true };
    }),
  }));
}

/**
 * Resources and projects as index rows.
 *
 * Both stores existed on the daemon and neither reached this index, so the Library held five kinds
 * while the daemon's own index held eight: a machine somebody recorded as unavailable, and the
 * project holding every task on screen, were both invisible here. Found by using this on real work.
 */
export function resourcesToItems(
  resources: readonly { resourceId: string; label: string; kind: string; capacity: number | null; unit: string | null; state: string; notes: string | null; createdAt?: string }[],
): ExplorerItem[] {
  return resources.map((r) => ({
    id: `resource:${r.resourceId}`,
    kind: "resource" as const,
    label: r.label,
    body: [
      r.kind,
      // Null capacity is not zero: a licence is not "0 of something", and a number without its
      // unit is not a quantity.
      r.capacity === null || r.unit === null ? null : `${r.capacity} ${r.unit}`,
      `currently ${r.state}`,
      r.notes,
    ].filter((line): line is string => line !== null && line !== "").join(" · ") || null,
    modality: "resource",
    basis: null,
    sourcePath: null,
    mediaType: null,
    artifactRef: null,
    recordedAt: r.createdAt ?? null,
    confidence: null,
    evidenceIds: null,
    sizeBytes: null,
    validFrom: null,
    validTo: null,
    validBasis: null,
    validEvidence: null,
    validAmbiguous: false,
    validConfidence: null,
    validBecause: null,
    taskEstimate: null,
    taskNeeds: [],
    citation: null,
    links: [],
  }));
}

export function projectsToItems(
  projects: readonly { projectId: string; title: string; notes?: string | null; createdAt?: string }[],
  tasks: readonly TaskInput[] = [],
): ExplorerItem[] {
  return projects.map((project) => {
    const mine = tasks.filter((t) => (t as { projectId?: string | null }).projectId === project.projectId);
    return {
      id: `project:${project.projectId}`,
      kind: "project" as const,
      label: project.title,
      body: [
        // Looked and found none. A project with no tasks is a heading somebody has not filled in,
        // which is different from one whose tasks could not be read.
        mine.length === 0 ? "no tasks yet" : `${mine.length} task${mine.length === 1 ? "" : "s"}`,
        project.notes ?? null,
      ].filter((line): line is string => line !== null && line !== "").join(" · ") || null,
      modality: "project",
      basis: null,
      sourcePath: null,
      mediaType: null,
      artifactRef: null,
      recordedAt: project.createdAt ?? null,
      confidence: null,
      evidenceIds: null,
      sizeBytes: null,
      validFrom: null,
      validTo: null,
      validBasis: null,
      validEvidence: null,
      validAmbiguous: false,
      validConfidence: null,
      validBecause: null,
      taskEstimate: null,
      taskNeeds: [],
      citation: null,
      links: mine.map((t) => ({ kind: "depends_on" as const, targetId: `task:${t.taskId}`, confidence: "confirmed" as const })),
    };
  });
}

export function tasksToItems(tasks: readonly TaskInput[]): ExplorerItem[] {
  return tasks.map((t) => ({
    id: `task:${t.taskId}`,
    kind: "task" as const,
    label: t.title,
    body: t.notes ?? null,
    modality: "task",
    // How sure the duration is, carried as the basis so the facet bar sorts tasks by it for free.
    basis: t.confidence ?? null,
    sourcePath: null,
    citation: null,
    mediaType: null,
    artifactRef: null,
    recordedAt: t.createdAt ?? null,
    confidence: null,
    evidenceIds: (t.needs ?? []).map((n) => `${n.kind}:${n.label}`),
    sizeBytes: null,
    // A task genuinely knows when it should begin. Its end is computed, not recorded, so validTo
    // stays null rather than carrying a derived date that would look like a commitment.
    validFrom: t.startsAfter ?? null,
    validTo: null,
    // Stated outright by whoever wrote the task — the strongest of the four bases, and the only one
    // here that is not an inference from a filename or a sentence.
    validBasis: t.startsAfter ? "stated" : null,
    validEvidence: t.startsAfter ?? null,
    validAmbiguous: false,
    validConfidence: null,
    validBecause: null,
    taskEstimate: t.estimate ?? null,
    taskNeeds: t.needs ?? [],
    links: [
      ...(t.assignee ? [{ kind: "assigned" as const, targetId: t.assignee, confidence: "confirmed" as const }] : []),
      ...(t.dependencies ?? []).map((d) => ({ kind: "depends_on" as const, targetId: `task:${d}`, confidence: "confirmed" as const })),
    ],
  })).filter((item) => item.id !== "task:");
}

/**
 * People.
 *
 * Hand-made for now: nothing yet proposes them. The reader exists so the rest of the index, the
 * views and the link traversal can be built and checked against a real person item before the
 * capture pipeline that will produce them at volume. See §4 of the plan — people are assembled,
 * not entered, and this is the shape they get assembled into.
 */
export interface PersonInput {
  id: string;
  name: string;
  aliases?: readonly string[];
  handles?: readonly string[];
  voiceprintId?: string | null;
  notes?: string | null;
  links?: readonly ItemLink[];
}

export function peopleToItems(people: readonly PersonInput[]): ExplorerItem[] {
  return people.map((p) => ({
    id: `person:${p.id}`,
    kind: "person" as const,
    label: p.name,
    body: p.notes ?? null,
    modality: "person",
    basis: null,
    sourcePath: null,
    citation: null,
    mediaType: null,
    artifactRef: null,
    recordedAt: null,
    confidence: null,
    // Known aliases, which is how a transcript saying "Ana" and a handle "@ana" come to be one
    // person. `[]` means looked and none; `null` would mean nobody has considered it.
    evidenceIds: [...(p.aliases ?? []), ...(p.handles ?? [])],
    sizeBytes: null,
    validFrom: null,
    validTo: null,
    validBasis: null,
    validEvidence: null,
    validAmbiguous: false,
    validConfidence: null,
    validBecause: null,
    links: p.links ?? [],
  })).filter((item) => item.id !== "person:");
}

/**
 * A person's name, or an alias, written in a claim, as an edge from the claim to them.
 *
 * People said "their meetings, tasks and mentions attach to them", and nothing read a name out of the
 * text: a store whose visit notes said "Dana checked the weir at K-60" and "Dana measured 0.9 litres per
 * second at K-63" showed Dana with "nothing refers to them yet" (2026-09-30). Whole words only, as the
 * name is written, and `inferred`: a name in a sentence is not proof that it is this Dana, and the edge
 * says so.
 */
export function withMentions(items: readonly ExplorerItem[]): ExplorerItem[] {
  const namesOf = (person: ExplorerItem): string[] => [person.label, ...(person.evidenceIds ?? [])]
    .map((name) => name.trim().replace(/^@/, ""))
    .filter((name) => name.length >= 2);
  const people = items.filter((item) => item.kind === "person");
  const named = people.flatMap((person) => {
    const names = namesOf(person);
    if (names.length === 0) return [];
    return [{ id: person.id, finder: nameFinder(names, people.filter((other) => other.id !== person.id).flatMap(namesOf)) }];
  });
  if (named.length === 0) return [...items];
  return items.map((item) => {
    if (item.kind !== "claim") return item;
    const text = `${item.label}\n${item.body ?? ""}`;
    const found = named.filter(({ id, finder }) => finder(text) && !item.links.some((link) => link.targetId === id));
    if (found.length === 0) return item;
    return { ...item, links: [...item.links, ...found.map(({ id }) => ({ kind: "mentions" as const, targetId: id, confidence: "inferred" as const }))] };
  });
}

/**
 * Scripts written without spaces between words, where a name runs straight into the words around it:
 * "今天王伟说" is 王伟 speaking. Whole words wanted a space or a stop on either side, and in a store where
 * most passages, and most meetings, are Mandarin, found a name only at the start of a line (2026-10-01).
 */
const UNSPACED = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}";
/** What continues a word into a name before it: a letter or digit, other than one of an unspaced script. */
const WORD_BEFORE = `(?:(?![${UNSPACED}])[\\p{L}\\p{N}\\p{M}])`;
/** And after it, where Korean also joins a particle to a name, "김철수가". */
const WORD_AFTER = `(?:(?![${UNSPACED}\\p{Script=Hangul}])[\\p{L}\\p{N}\\p{M}])`;
/**
 * Not a name written as a paper's author, "Morgan, R., 2006" or "Morgan et al.", nor one that is part of
 * another name on its line, "Morgan Stanley" or "Lee County" (a weekday or month after it is not a name).
 */
const NOT_A_NAME_AFTER = "(?!,\\s*\\p{Lu}\\.)(?!\\s+et\\s+al\\b)" +
  "(?![ \\t]+(?!(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December)\\b)\\p{Lu}\\p{Ll})";
const RUN_BEFORE = new RegExp(`[${UNSPACED}]*$`, "u");
const RUN_AFTER = new RegExp(`^[${UNSPACED}]*`, "u");
/** A reference line in the Chinese national standard's form, "王伟, 李娜. 标题[J]. 期刊, 2020": its names are authors. */
const REFERENCE_LINE = /\[(?:[JMDCRNPSZA]|EB\/OL|[JMDC]\/OL)\]/;
const WORDS = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("zh", { granularity: "word" }) : null;

/**
 * Whether a text names somebody by any of their names, as the daemon's graph reads it too.
 *
 * Where the name runs into unspaced letters, it is the person only if the words there begin and end
 * where the name does: 李明 is not somebody in "李明天来" ("Li comes tomorrow"), which reads as 李 and
 * 明天. Nor where it is part of somebody else's longer name (`others`): 李明 is not named in "李明坚说".
 */
function nameFinder(names: readonly string[], others: readonly string[]): (text: string) => boolean {
  const patterns = names.map((name) =>
    new RegExp(`(?<!${WORD_BEFORE})${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!${WORD_AFTER})${NOT_A_NAME_AFTER}`, "gu"));
  const longer = (text: string, start: number, found: string): boolean => others.some((other) => {
    if (other.length <= found.length) return false;
    for (let at = other.indexOf(found); at !== -1; at = other.indexOf(found, at + 1)) {
      if (at <= start && text.startsWith(other, start - at)) return true;
    }
    return false;
  });
  return (text) => patterns.some((pattern) => [...text.matchAll(pattern)].some((found) => {
    const start = found.index ?? 0;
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
}

/**
 * Everything pointing at an item, which is what a person page is.
 *
 * Built by scanning rather than stored as a reverse index: at the size of this store a scan is
 * microseconds, and a stored reverse index is a second copy that goes wrong when a link changes.
 */
export function linksTo(items: readonly ExplorerItem[], targetId: string): Array<{ from: ExplorerItem; link: ItemLink }> {
  const found: Array<{ from: ExplorerItem; link: ItemLink }> = [];
  for (const item of items) {
    for (const link of item.links) {
      if (link.targetId === targetId) found.push({ from: item, link });
    }
  }
  return found;
}

/**
 * How sure a set of links is, counted rather than averaged.
 *
 * An average would turn "forty confirmed and sixty guessed" into a single reassuring number. The
 * counts are the honest summary and they are what the person page leads with.
 */
export function attributionCounts(links: readonly ItemLink[]): Record<Attribution, number> {
  const counts: Record<Attribution, number> = { confirmed: 0, suggested: 0, ambiguous: 0, inferred: 0 };
  for (const link of links) counts[link.confidence] += 1;
  return counts;
}

/* ---------------------------------------------------------------------------------- over time */

/**
 * When an item belongs on a timeline, and which field said so.
 *
 * `validFrom` is the truth and `recordedAt` is the fallback, and the two are *reported separately*
 * rather than coalesced. A diary entry dated when the system happened to read it is not the same as
 * one dated when the thing happened, and a view that silently mixes them teaches the reader to
 * trust dates that are not what they look like.
 */
export interface Placed {
  item: ExplorerItem;
  at: string;
  basis: "valid_from" | "recorded_at";
}

export function placeInTime(items: readonly ExplorerItem[]): { placed: Placed[]; undated: ExplorerItem[] } {
  const placed: Placed[] = [];
  const undated: ExplorerItem[] = [];
  for (const item of items) {
    if (item.validFrom !== null) placed.push({ item, at: item.validFrom, basis: "valid_from" });
    else if (item.recordedAt !== null) placed.push({ item, at: item.recordedAt, basis: "recorded_at" });
    // Kept, not dropped. An undated item is not an absent one, and a timeline that silently omits
    // half the store reports a smaller life than the one that happened.
    else undated.push(item);
  }
  placed.sort((a, b) => b.at.localeCompare(a.at));
  return { placed, undated };
}

/**
 * The day an entry falls on where it is read.
 *
 * A date that a document states is a calendar day and is kept as written. A time something was
 * recorded is an instant, and cut at its UTC date it put everything read after four in the afternoon
 * in Singapore under the day before: files read on the 29th were headed "2026-09-28".
 */
function dayOf(at: string): string {
  if (!/T\d/.test(at)) return at.slice(0, 10);
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return at.slice(0, 10);
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}`;
}

/** Timeline rows grouped by day, newest first, which is how a diary is read. */
export function byDay(placed: readonly Placed[]): Array<{ day: string; entries: Placed[] }> {
  const days = new Map<string, Placed[]>();
  for (const entry of placed) {
    const day = dayOf(entry.at);
    days.set(day, [...(days.get(day) ?? []), entry]);
  }
  return [...days].sort((a, b) => b[0].localeCompare(a[0])).map(([day, entries]) => ({ day, entries }));
}

/* ------------------------------------------------------------------------------------- facets */

/** The dimensions the index can be narrowed on. */
export type FacetField = "kind" | "modality" | "basis";

export const FACET_FIELDS: readonly FacetField[] = ["kind", "modality", "basis"];

/** The value a facet counts an item under. Unset is a named bucket, never a silent omission. */
export function facetValue(item: ExplorerItem, field: FacetField): string {
  if (field === "kind") return item.kind;
  return item[field] ?? "not recorded";
}

/**
 * Apply the chosen facets, optionally leaving one dimension out.
 *
 * `except` is the whole trick of faceted filtering, and the thing most implementations get wrong. A
 * facet's own counts must be computed *without* its own selection applied — otherwise choosing
 * "image" makes every other modality read 0, and there is no way to widen to "image or video"
 * except by clearing and starting over. Every *other* dimension still narrows it, so the counts
 * stay honest about what adding that value would actually bring in.
 *
 * An empty set for a dimension means no restriction on it, which is different from a set
 * containing every value: the second would drop items whose value is not in the list at all.
 */
export function narrowBy(
  items: readonly ExplorerItem[],
  chosen: Readonly<Record<FacetField, ReadonlySet<string>>>,
  except?: FacetField,
): ExplorerItem[] {
  let out = [...items];
  for (const field of FACET_FIELDS) {
    if (field === except) continue;
    const wanted = chosen[field];
    if (wanted.size === 0) continue;
    out = out.filter((item) => wanted.has(facetValue(item, field)));
  }
  return out;
}


export interface Facet {
  value: string;
  count: number;
}

/**
 * Counts by a field, commonest first, with the unset ones named rather than dropped.
 *
 * "Not recorded" is a bucket on purpose. A modality facet that silently omits the items with no
 * modality reports a corpus smaller than the one that exists, and the missing ones are usually the
 * interesting ones.
 */
export function facetsBy(items: readonly ExplorerItem[], field: "modality" | "basis" | "kind"): Facet[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    const raw = field === "kind" ? item.kind : item[field];
    const key = raw ?? "not recorded";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

/**
 * How much of this corpus comes from one place.
 *
 * Surfaced as a first-class reading rather than left to be noticed, because it is the single most
 * distorting property a store like this can have and it is invisible in any list: 89% of the items
 * here share one source prefix, and a topic or hierarchy view built over that will mostly describe
 * that one source while looking like it describes everything.
 */
export interface Concentration {
  /** The prefix the largest share of sourced items share, or null when nothing has a path. */
  prefix: string | null;
  share: number;
  sourced: number;
  total: number;
  says: string;
}

export function concentration(items: readonly ExplorerItem[], depth = 6): Concentration {
  const paths = items.map((i) => i.sourcePath).filter((p): p is string => p !== null);
  const total = items.length;
  if (paths.length === 0) {
    return {
      prefix: null, share: 0, sourced: 0, total,
      // Not "no concentration": nothing here came from a file at all, which is a different statement.
      says: "Nothing here records where it came from, so there is no source to concentrate in.",
    };
  }
  const counts = new Map<string, number>();
  for (const path of paths) {
    const prefix = path.split("/").slice(0, depth).join("/");
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
  }
  const [prefix, count] = [...counts].sort((a, b) => b[1] - a[1])[0]!;
  const share = count / paths.length;
  return {
    prefix, share, sourced: paths.length, total,
    says: share >= 0.5
      ? `${Math.round(share * 100)}% of what has a source comes from ${prefix}. Views grouped by source or topic will mostly describe that one place.`
      : `The largest single source is ${prefix}, at ${Math.round(share * 100)}% of what has a source.`,
  };
}

/* ---------------------------------------------------------------------------------- hierarchy */

export interface TreeNode {
  name: string;
  path: string;
  children: TreeNode[];
  /** Items at exactly this path. */
  items: ExplorerItem[];
  /** Items at or below it, so a collapsed folder still says how much is inside. */
  total: number;
}

/**
 * The source-path hierarchy, with everything unsourced kept rather than dropped.
 *
 * Items with no path are the majority in some stores — a claim a model asserted has no file behind it
 * — and a file view that simply omitted them would report a corpus far smaller than the real one
 * while looking complete. They get a named branch instead, so the count at the root is the truth.
 */
export const UNSOURCED = "Not from a file";

/**
 * Under "Not from a file", what is kept together rather than listed one by one.
 *
 * Every chat answer is stored whole, and each was a row of its own among the facts a chat remembered:
 * seven after an evening's questions, a hundred in a store in use (2026-09-30). Facts with no file are
 * what that branch is for and stay listed; the rest go in a folder of their kind.
 */
export const UNSOURCED_GROUPS: Readonly<Partial<Record<ExplorerItem["kind"], string>>> = {
  artifact: "Stored results",
  conversation: "Conversations",
  task: "Tasks",
  project: "Projects",
  resource: "Resources",
};

/** The branch a file dropped into a chat, or sent with a message, is filed under. */
export const FROM_CHATS = "From chats";

/** Where the daemon keeps a chat's files: a folder named by a digest, one per drop or message. */
const CHAT_STORAGE = /\/\.(?:imbra-gateway|mixle-agent)\/daemon\/(?:dropped|upload-groups)\/[^/]+\/(.+)$/;

/** Group chat uploads under one branch, preserving subfolders inside each upload. */
export function sourceSegments(sourcePath: string): string[] {
  const chat = CHAT_STORAGE.exec(sourcePath);
  if (chat) return [FROM_CHATS, ...chat[1]!.split("/").filter((s) => s !== "")];
  return sourcePath.split("/").filter((s) => s !== "");
}

export function treeFor(items: readonly ExplorerItem[]): TreeNode {
  const root: TreeNode = { name: "", path: "", children: [], items: [], total: 0 };
  const ensure = (parent: TreeNode, name: string): TreeNode => {
    let found = parent.children.find((c) => c.name === name);
    if (!found) {
      found = { name, path: parent.path === "" ? name : `${parent.path}/${name}`, children: [], items: [], total: 0 };
      parent.children.push(found);
    }
    return found;
  };
  for (const item of items) {
    if (item.sourcePath === null) {
      const unsourced = ensure(root, UNSOURCED);
      const group = UNSOURCED_GROUPS[item.kind];
      (group === undefined ? unsourced : ensure(unsourced, group)).items.push(item);
      continue;
    }
    let node = root;
    for (const segment of sourceSegments(item.sourcePath)) node = ensure(node, segment);
    node.items.push(item);
  }
  const total = (node: TreeNode): number => {
    node.total = node.items.length + node.children.reduce((sum, child) => sum + total(child), 0);
    node.children.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
    return node.total;
  };
  total(root);
  return root;
}

/**
 * Collapse runs of single-child folders into one row.
 *
 * `/Users/example/workspace/projects/archive/…/` is six clicks to reach anything, each one a folder
 * with exactly one child. Showing them separately spends the whole width of the pane on a path
 * nobody is choosing between.
 */
export function collapse(root: TreeNode): TreeNode {
  // The root is a container, never a row, so it is not itself a candidate for collapsing. Folding it
  // into its only child returned a tree whose top node *was* the leaf — one path and nowhere to hang
  // a second top-level branch, so adding one silently changed the shape of every row above it.
  return { ...root, children: root.children.map(collapseChain) };
}

function collapseChain(node: TreeNode): TreeNode {
  const children = node.children.map(collapseChain);
  // Nor out of it: its folders of stored results stay folders, closed, however few kinds there are.
  if (children.length === 1 && node.items.length === 0 && children[0]!.name !== UNSOURCED && node.name !== UNSOURCED) {
    const only = children[0]!;
    return { ...only, name: `${node.name}/${only.name}` };
  }
  return { ...node, children };
}

/* -------------------------------------------------------------------------------- what you can do */

/**
 * Which actions an item actually supports, and why not.
 *
 * The reason this is a function and not a fixed toolbar: a knowledge claim is content-addressed and
 * cannot be edited, only superseded. An explorer that showed Edit on one would be offering an
 * operation the store has no verb for, and the failure would arrive after the click.
 */
export interface ItemActions {
  open: boolean;
  export: boolean;
  edit: boolean;
  delete: boolean;
  because: { edit?: string; delete?: string; open?: string };
}

export function actionsFor(item: ExplorerItem): ItemActions {
  switch (item.kind) {
    case "conversation":
      // Client-side and mutable: this is the one thing here that genuinely edits in place.
      return { open: true, export: true, edit: true, delete: true, because: {} };
    case "artifact":
      return {
        open: item.artifactRef !== null, export: true, edit: false, delete: false,
        because: {
          edit: "An artifact is stored bytes addressed by their hash. Changing it would make different bytes, which is a new artifact.",
          delete: "Results cite artifacts by hash. Removing one leaves those citations pointing at nothing.",
        },
      };
    case "claim":
      return {
        open: true, export: true, edit: false, delete: false,
        because: {
          edit: "Claims are content-addressed and immutable. Correcting one means storing a replacement that supersedes it, which is a new claim rather than an edit.",
          delete: "Conclusions cite this claim. Deleting the row leaves them standing with nothing underneath.",
        },
      };
    case "task":
      // Yours: a task is something you wrote down, so it edits and deletes like a note.
      return { open: true, export: true, edit: true, delete: true, because: {} };
    case "person":
      // Yours, entirely. The one kind here that exists because you said so, so it edits and deletes
      // like a note — and deleting a person must leave the transcripts they appear in alone, which
      // is a property of the link scan rather than of this row.
      return { open: true, export: true, edit: true, delete: true, because: {} };
    case "agent":
      return {
        open: true, export: true, edit: false, delete: false,
        because: {
          edit: "This is the runtime's record of an agent's work and qualifications. Configure your agents' responsibilities and access in Team.",
          delete: "Runs cite the agent that made them. Removing it would leave those results with no author.",
        },
      };
    case "model":
      return {
        open: true, export: true, edit: false, delete: false,
        because: {
          edit: "This is what the runtime reports about a model that is installed. Editing it would describe a model that does not exist.",
          delete: "Remove the model from the runtime; this list follows it.",
        },
      };
    case "resource":
      /*
       * Two kinds of resource, and only one of them is yours to edit.
       *
       * A paired device is *projected* from its pairing and never stored here, so offering Edit on
       * one would offer an operation that writes nothing and reports success. A resource somebody
       * typed in — a budget, a licence, a role to fill — is a note like any other. The `device:`
       * prefix is what tells them apart, because it is what the projection puts there.
       */
      if (item.id.startsWith("device:")) {
        return {
          open: true, export: true, edit: false, delete: false,
          because: {
            edit: "A paired computer is described by its pairing. Change it where it was paired.",
            delete: "Revoke the pairing instead — the record of it having been paired is part of the history.",
          },
        };
      }
      return { open: true, export: true, edit: true, delete: true, because: {} };
    case "project":
      // Yours, like a task: a project is a heading somebody wrote.
      return { open: true, export: true, edit: true, delete: true, because: {} };
    case "meeting":
      return {
        open: true, export: true, edit: false, delete: false,
        because: {
          edit: "A meeting is a recording that was made. Correcting who spoke is a correction on the turns, which is how the system learns; editing the event would just overwrite what happened.",
          delete: "The passages heard in it cite this recording. Removing it leaves them with no source.",
        },
      };
    case "message":
      return {
        open: true, export: true, edit: false, delete: false,
        because: {
          edit: "Somebody else wrote this. Changing their words here would put a sentence in their mouth that the store then treats as theirs.",
          delete: "Delete it where it was sent; this is a record that it arrived.",
        },
      };
  }
}

/* ------------------------------------------------------------------------------------ selecting */

/** Text search across what a reader can actually see: the label, the body, and the path. */
export function filterItems(items: readonly ExplorerItem[], query: string): ExplorerItem[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [...items];
  return items.filter((item) =>
    item.label.toLowerCase().includes(needle) ||
    (item.body ?? "").toLowerCase().includes(needle) ||
    (item.sourcePath ?? "").toLowerCase().includes(needle),
  );
}

export type ExportFormat = "markdown" | "json" | "csv";

/**
 * A selection, in a format that survives leaving here.
 *
 * Every format carries the basis and the source, not just the words. The point of this product is
 * that a claim travels with where it came from; an export that dropped that would turn a sourced
 * observation and a model's assertion into the same paragraph.
 */
export function exportItems(items: readonly ExplorerItem[], format: ExportFormat): string {
  if (format === "json") return JSON.stringify(items, null, 2);
  if (format === "csv") {
    const cell = (value: unknown): string => {
      const s = value === null || value === undefined ? "" : String(value);
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const head = ["id", "kind", "modality", "basis", "confidence", "source_path", "media_type", "label"];
    return [
      head.join(","),
      ...items.map((i) => [i.id, i.kind, i.modality, i.basis, i.confidence, i.sourcePath, i.mediaType, i.label].map(cell).join(",")),
    ].join("\n");
  }
  return items.map((item) => {
    const lines = [`## ${item.label}`, ""];
    if (item.body && item.body !== item.label) lines.push(item.body, "");
    const facts = [
      `kind: ${item.kind}`,
      `modality: ${item.modality ?? "not recorded"}`,
      `basis: ${item.basis ?? "not recorded"}`,
      item.confidence === null ? null : `confidence: ${item.confidence.toFixed(3)}`,
      item.sourcePath === null ? null : `source: ${item.sourcePath}`,
      // Always present, because "this reader does not record where" is itself the finding for most
      // claims in this store, and omitting the line would make an unrecorded citation look like one
      // nobody thought to ask about.
      item.kind === "claim" ? `where in it: ${citationInWords(item.citation)}` : null,
      item.evidenceIds === null
        ? "evidence: not examined"
        : `evidence: ${item.evidenceIds.length === 0 ? "examined, none recorded" : item.evidenceIds.join(", ")}`,
    ].filter((f): f is string => f !== null);
    lines.push(...facts.map((f) => `- ${f}`), "");
    return lines.join("\n");
  }).join("\n");
}

/**
 * A selection described without asking a model.
 *
 * Deliberately arithmetic rather than prose. "Summarize" on a pile of claims is a job for a model,
 * and this is what can be said for certain before one is called — so the reader can see what they
 * have selected before spending anything on it.
 */
export function describeSelection(items: readonly ExplorerItem[]): string {
  if (items.length === 0) return tt("library.nothingSelected");
  const kinds = facetsBy(items, "kind").map((f) => `${f.count} ${f.value}${f.count === 1 ? "" : "s"}`);
  const modalities = facetsBy(items, "modality");
  const sourced = items.filter((i) => i.sourcePath !== null).length;
  const asserted = items.filter((i) => i.basis === "model_assertion").length;
  const parts = [
    (items.length === 1 ? tt("library.item", { length: items.length, join: kinds.join(", ") }) : tt("library.items", { length: items.length, join: kinds.join(", ") })),
    tt("library.modality", { join: modalities.map((f) => `${f.value} ${f.count}`).join(", ") }),
    tt("library.ofNameASourceFile", { sourced, length: items.length }),
  ];
  // Named separately because it is the set a reader should look hardest at: nothing outside the model
  // produced it.
  if (asserted > 0) parts.push(`${asserted} ${asserted === 1 ? "is" : "are"} a model's own assertion rather than something read from data.`);
  return parts.join(" ");
}

/**
 * When a thing's content applies, in words a reader can act on.
 *
 * The basis is inside the sentence rather than beside it, because a bare date invites exactly the
 * belief this field exists to prevent: that the store knows when something was true. It read a year
 * off a filename, or out of a sentence, and those are not the same evidence.
 */
export function whenInWords(item: ExplorerItem): string {
  if (item.validBasis === null || item.validBasis === "none") return "Nothing says when this applies.";
  const range = item.validFrom === item.validTo
    ? item.validFrom ?? "an open period"
    : `${item.validFrom ?? "any time"} to ${item.validTo ?? "now"}`;
  const how: Record<string, string> = {
    stated: "said in the text",
    named: "from the file's name — a convention, not a statement",
    filed: "the file's modification time, which says nothing about the content",
  };
  return `About ${range} — ${how[item.validBasis] ?? item.validBasis}` +
    `${item.validAmbiguous ? ", spanning several dates that disagree" : ""}` +
    `${item.validEvidence === null ? "" : ` (${item.validEvidence})`}.`;
}
