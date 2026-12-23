import type { Link } from "./link-store.js";

export type ItemKind =
  | "claim"
  | "artifact"
  | "conversation"
  | "person"
  | "agent"
  | "model"

  | "meeting"
  | "message"
  | "task"
  | "project"
  | "resource";

export interface Item {
  id: string;
  kind: ItemKind;

  label: string;

  body: string | null;

  modality: string | null;

  basis: string | null;

  sourcePath: string | null;

  recordedAt: string | null;

  validFrom: string | null;
  validTo: string | null;
  validBasis: string | null;
  validConfidence: number | null;

  links: Array<{
    kind: string; targetId: string; confidence: string; resolved?: boolean;

    linkId?: string;
    origin?: "asserted";
    assertedBy?: string;
    assertedAt?: string;
    because?: string | null;
  }>;
}

const NO_LINKS: Item["links"] = [];

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function number(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function artifactIdOf(reference: string | null): string | null {
  if (reference === null) return null;
  const trimmed = reference.trim();
  if (trimmed === "") return null;
  return trimmed.startsWith("mixle-artifact://") ? trimmed.slice("mixle-artifact://".length) : trimmed;
}

function claimItem(row: Record<string, unknown>): Item {
  const evidence = Array.isArray(row["evidence_ids"]) ? (row["evidence_ids"] as string[]) : [];
  const artifact = artifactIdOf(text(row["artifact_ref"]));
  return {
    id: text(row["claim_id"]) ?? "claim:unknown",
    kind: "claim",
    label: text(row["statement"]) ?? "(an empty claim)",
    body: null,
    modality: text(row["modality"]),
    basis: text(row["basis"]),
    sourcePath: text(row["source_path"]) ?? text(row["source"]),
    recordedAt: text(row["recorded_at"]),
    validFrom: text(row["valid_from"]),
    validTo: text(row["valid_to"]),
    validBasis: text(row["valid_basis"]),
    validConfidence: number(row["valid_confidence"]),

    links: [
      ...evidence.map((id) => ({ kind: "evidence_for", targetId: id, confidence: "inferred" })),
      ...(artifact === null ? [] : [{ kind: "about", targetId: artifact, confidence: "inferred" }]),
    ],
  };
}

function artifactItem(row: Record<string, unknown>): Item {
  return {
    id: text(row["artifact_id"]) ?? "artifact:unknown",
    kind: "artifact",
    label: text(row["path"]) ?? text(row["media_type"]) ?? "(an unnamed artifact)",
    body: null,
    modality: text(row["media_type"]),
    basis: null,
    sourcePath: text(row["path"]),
    recordedAt: text(row["created_at"]) ?? text(row["recorded_at"]),
    validFrom: null,
    validTo: null,
    validBasis: null,
    validConfidence: null,
    links: NO_LINKS,
  };
}

function personItem(row: Record<string, unknown>): Item {
  const aliases = Array.isArray(row["aliases"]) ? (row["aliases"] as string[]) : [];
  return {
    id: text(row["personId"]) ?? "person:unknown",
    kind: "person",
    label: text(row["displayName"]) ?? "(an unnamed person)",
    body: aliases.length > 0 ? `Also known as ${aliases.join(", ")}` : null,
    modality: null,
    basis: text(row["voiceprintId"]) === null ? null : "heard",
    sourcePath: null,
    recordedAt: text(row["createdAt"]),
    validFrom: null,
    validTo: null,
    validBasis: null,
    validConfidence: null,
    links: NO_LINKS,
  };
}

function namedItem(kind: ItemKind, row: Record<string, unknown>, idKey: string, labelKey: string): Item {
  return {
    id: text(row[idKey]) ?? `${kind}:unknown`,
    kind,
    label: text(row[labelKey]) ?? text(row[idKey]) ?? `(an unnamed ${kind})`,
    body: text(row["description"]) ?? text(row["detail"]),
    modality: null,
    basis: null,
    sourcePath: null,
    recordedAt: null,
    validFrom: null,
    validTo: null,
    validBasis: null,
    validConfidence: null,
    links: NO_LINKS,
  };
}

function meetingItem(row: Record<string, unknown>): Item {
  const started = text(row["startedAt"]) ?? text(row["started_at"]);
  const speakers = Array.isArray(row["speakers"]) ? (row["speakers"] as unknown[]) : [];
  return {
    id: `meeting:${text(row["meetingId"]) ?? text(row["meeting_id"]) ?? "unknown"}`,
    kind: "meeting",
    label: text(row["title"]) ?? text(row["audioPath"]) ?? "(a recording)",
    body: speakers.length > 0 ? `${speakers.length} speaker${speakers.length === 1 ? "" : "s"} heard` : null,
    modality: "audio",
    basis: "heard",
    sourcePath: text(row["audioPath"]) ?? text(row["audio_path"]),
    recordedAt: text(row["recordedAt"]) ?? text(row["recorded_at"]),
    validFrom: started,
    validTo: text(row["endedAt"]) ?? text(row["ended_at"]),

    validBasis: started === null ? null : "stated",
    validConfidence: started === null ? null : 1,
    links: speakers.flatMap((s) => {
      const id = typeof s === "string" ? s : text((s as Record<string, unknown>)?.["personId"]);

      return id === null ? [] : [{ kind: "attended", targetId: id, confidence: "suggested" }];
    }),
  };
}

function messageItem(row: Record<string, unknown>): Item {
  const sender = text(row["senderId"]) ?? text(row["sender_id"]);
  const at = text(row["at"]) ?? text(row["sentAt"]) ?? text(row["sent_at"]);
  return {
    id: `message:${text(row["messageId"]) ?? text(row["message_id"]) ?? "unknown"}`,
    kind: "message",
    label: (text(row["text"]) ?? "(an empty message)").slice(0, 200),
    body: null,
    modality: "text",
    basis: "decoded",
    sourcePath: null,
    recordedAt: at,

    validFrom: at,
    validTo: at,
    validBasis: at === null ? null : "stated",
    validConfidence: at === null ? null : 1,
    links: sender === null ? NO_LINKS : [{ kind: "said", targetId: sender, confidence: "confirmed" }],
  };
}

function modelItem(row: Record<string, unknown>): Item {
  const name = text(row["name"]) ?? "model:unknown";
  const capabilities = Array.isArray(row["capabilities"]) ? (row["capabilities"] as string[]) : [];
  const bytes = number(row["size_bytes"]);
  const where = row["served_by"] === undefined && bytes !== null ? "local" : text(row["served_by"]) ?? "local";
  return {
    id: name,
    kind: "model",
    label: name,
    body: [
      `Served ${where === "local" ? "on this machine" : `by ${where}`}`,
      capabilities.length > 0 ? `Can ${capabilities.join(", ")}` : "No capabilities reported",
      bytes === null ? null : `${(bytes / 1e9).toFixed(1)} GB on disk`,

      "Training data: not disclosed",
    ].filter((line): line is string => line !== null).join(". "),
    modality: capabilities.includes("vision") ? "image" : "text",
    basis: null,
    sourcePath: text(row["path"]),
    recordedAt: null,
    validFrom: null,
    validTo: null,
    validBasis: null,
    validConfidence: null,
    links: NO_LINKS,
  };
}

function agentItem(row: Record<string, unknown>): Item {
  const capabilities = Array.isArray(row["capabilities"]) ? (row["capabilities"] as string[]) : [];
  const modelClass = text(row["model_class"]);
  return {
    id: text(row["agent_id"]) ?? "agent:unknown",
    kind: "agent",
    label: text(row["display_name"]) ?? text(row["agent_id"]) ?? "(an unnamed agent)",
    body: text(row["description"]),
    modality: null,
    basis: null,
    sourcePath: null,
    recordedAt: null,
    validFrom: null,
    validTo: null,
    validBasis: null,
    validConfidence: null,

    links: modelClass === null ? NO_LINKS : [{ kind: "uses", targetId: modelClass, confidence: "confirmed" }],
    ...(capabilities.length > 0 ? {} : {}),
  };
}

function resourceItem(row: Record<string, unknown>): Item {
  const capacity = number(row["capacity"]);
  const unit = text(row["unit"]);
  const state = text(row["state"]);
  return {
    id: text(row["resourceId"]) ?? text(row["resource_id"]) ?? "resource:unknown",
    kind: "resource",
    label: text(row["label"]) ?? text(row["name"]) ?? "(an unnamed resource)",
    body: [
      text(row["kind"]),

      capacity === null || unit === null ? null : `${capacity} ${unit}`,
      state === null ? null : `currently ${state}`,
      text(row["notes"]),
    ].filter((line): line is string => line !== null).join(" · ") || null,
    modality: null,
    basis: null,
    sourcePath: null,
    recordedAt: text(row["createdAt"]),
    validFrom: null,
    validTo: null,
    validBasis: null,
    validConfidence: null,
    links: NO_LINKS,
  };
}

function needsToResources(
  needs: readonly { label?: unknown }[],
  resources: readonly Record<string, unknown>[],
): Item["links"] {
  if (resources.length === 0) return NO_LINKS;
  const byLabel = new Map<string, string>();
  for (const r of resources) {
    const label = text(r["label"]) ?? text(r["name"]);
    const id = text(r["resourceId"]) ?? text(r["resource_id"]);

    if (label !== null && id !== null && !byLabel.has(label.toLowerCase())) byLabel.set(label.toLowerCase(), id);
  }
  return needs.flatMap((need) => {
    const label = text(need.label);
    if (label === null) return [];
    const hit = byLabel.get(label.trim().toLowerCase());
    return hit === undefined ? [] : [{ kind: "uses", targetId: hit, confidence: "suggested" }];
  });
}

function projectItem(row: Record<string, unknown>, tasks: readonly Record<string, unknown>[]): Item {
  const projectId = text(row["projectId"]) ?? "unknown";
  const mine = tasks.filter((t) => text(t["projectId"]) === projectId);
  const guessed = mine.filter((t) => text(t["confidence"]) === "guessed").length;
  return {
    id: `project:${projectId}`,
    kind: "project",
    label: text(row["title"]) ?? "(an untitled project)",
    body: [
      mine.length === 0

        ? "no tasks yet"
        : `${mine.length} task${mine.length === 1 ? "" : "s"}`,

      guessed === 0 ? null : `${guessed} with a guessed duration`,
      text(row["notes"]),
    ].filter((line): line is string => line !== null).join(" · ") || null,
    modality: null,
    basis: null,
    sourcePath: null,
    recordedAt: text(row["createdAt"]),
    validFrom: null,
    validTo: null,
    validBasis: null,
    validConfidence: null,
    links: mine.flatMap((t) => {
      const id = text(t["taskId"]);
      return id === null ? [] : [{ kind: "depends_on", targetId: `task:${id}`, confidence: "confirmed" }];
    }),
  };
}

function taskItem(row: Record<string, unknown>, resources: readonly Record<string, unknown>[] = []): Item {
  const dependencies = Array.isArray(row["dependencies"]) ? (row["dependencies"] as string[]) : [];
  const needs = Array.isArray(row["needs"]) ? (row["needs"] as { label?: unknown }[]) : [];
  const assignee = text(row["assignee"]);
  const startsAfter = text(row["startsAfter"]);
  const confidence = text(row["confidence"]);
  const estimate = row["estimate"] as { optimistic?: unknown; likely?: unknown; pessimistic?: unknown } | null | undefined;
  const likely = number(estimate?.likely);
  const blocked = needs.filter((n) => text((n as Record<string, unknown>)["state"]) !== "ready");
  return {
    id: `task:${text(row["taskId"]) ?? "unknown"}`,
    kind: "task",
    label: text(row["title"]) ?? "(an untitled task)",

    body: [
      likely === null
        ? null
        : `${likely} day${likely === 1 ? "" : "s"}${
            number(estimate?.optimistic) !== null && number(estimate?.pessimistic) !== null
              ? ` (${number(estimate?.optimistic)}–${number(estimate?.pessimistic)})`
              : ""
          }`,
      confidence === null ? null : `${confidence}`,
      text(row["state"]),
      blocked.length === 0
        ? null
        : `waiting on ${blocked.map((n) => text((n as Record<string, unknown>)["label"]) ?? "something").join(", ")}`,
    ].filter((line): line is string => line !== null).join(" · ") || null,
    modality: null,
    basis: null,
    sourcePath: null,
    recordedAt: text(row["createdAt"]),
    validFrom: startsAfter,
    validTo: null,

    validBasis: startsAfter === null ? null : "stated",
    validConfidence: null,
    links: [
      ...(assignee === null ? [] : [{ kind: "assigned", targetId: assignee, confidence: "confirmed" }]),
      ...dependencies.map((d) => ({ kind: "depends_on", targetId: `task:${d}`, confidence: "confirmed" })),

      ...needsToResources(needs, resources),
    ],
  };
}

export interface ProjectionInput {
  claims?: readonly Record<string, unknown>[];
  artifacts?: readonly Record<string, unknown>[];
  people?: readonly Record<string, unknown>[];
  agents?: readonly Record<string, unknown>[];
  models?: readonly Record<string, unknown>[];
  resources?: readonly Record<string, unknown>[];
  tasks?: readonly Record<string, unknown>[];
  projects?: readonly Record<string, unknown>[];
  meetings?: readonly Record<string, unknown>[];
  messages?: readonly Record<string, unknown>[];
  conversations?: readonly Record<string, unknown>[];

  asserted?: readonly Link[];
}

export function projectItems(input: ProjectionInput): Item[] {
  const items: Item[] = [
    ...(input.claims ?? []).map(claimItem),
    ...(input.artifacts ?? []).map(artifactItem),
    ...(input.people ?? []).map(personItem),

    ...(input.agents ?? []).map(agentItem),
    ...(input.models ?? []).map(modelItem),
    ...(input.resources ?? []).map(resourceItem),
    ...(input.conversations ?? []).map((r) => namedItem("conversation", r, "conversation_id", "title")),
    ...(input.projects ?? []).map((r) => projectItem(r, input.tasks ?? [])),
    ...(input.meetings ?? []).map(meetingItem),
    ...(input.messages ?? []).map(messageItem),
    ...(input.tasks ?? []).map((t) => taskItem(t, input.resources ?? [])),
  ];

  if ((input.asserted ?? []).length === 0) return resolve(items);
  const bySource = new Map<string, Link[]>();
  for (const link of input.asserted ?? []) {
    bySource.set(link.fromId, [...(bySource.get(link.fromId) ?? []), link]);
  }
  return resolve(
    items.map((item) => {
      const extra = bySource.get(item.id);
      if (extra === undefined) return item;
      return {
        ...item,
        links: [
          ...item.links,
          ...extra.map((l) => ({
            kind: l.kind, targetId: l.toId, confidence: l.confidence,
            linkId: l.linkId, origin: "asserted" as const,
            assertedBy: l.assertedBy, assertedAt: l.assertedAt, because: l.because,
          })),
        ],
      };
    }),
  );
}

function resolve(items: readonly Item[]): Item[] {
  const ids = new Set(items.map((i) => i.id));

  const bare = new Map<string, string>();
  for (const id of ids) {
    const stripped = id.replace(/^(person|agent|model|task|project|meeting|message|resource|claim|artifact|conversation):/, "");
    if (stripped !== id && !bare.has(stripped)) bare.set(stripped, id);
    if (!bare.has(id)) bare.set(id, id);
  }
  return items.map((item) => ({
    ...item,
    links: item.links.map((link) => {
      if (ids.has(link.targetId)) return { ...link, resolved: true };
      const stripped = link.targetId.replace(/^(person|agent|model|task|project|meeting|message|resource|claim|artifact|conversation):/, "");
      const found = bare.get(stripped) ?? (ids.has(stripped) ? stripped : undefined);
      return found === undefined
        ? { ...link, resolved: false }
        : { ...link, targetId: found, resolved: true };
    }),
  }));
}

export function narrowItems(
  items: readonly Item[],
  options: { kinds?: ReadonlySet<string>; query?: string | null; limit?: number },
): Item[] {
  const query = (options.query ?? "").trim().toLowerCase();
  const out = items.filter((item) => {
    if (options.kinds !== undefined && options.kinds.size > 0 && !options.kinds.has(item.kind)) return false;
    if (query === "") return true;
    return (
      item.label.toLowerCase().includes(query) ||
      (item.body ?? "").toLowerCase().includes(query) ||
      (item.sourcePath ?? "").toLowerCase().includes(query)
    );
  });
  return options.limit === undefined ? out : out.slice(0, options.limit);
}

export function countByKind(items: readonly Item[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) counts[item.kind] = (counts[item.kind] ?? 0) + 1;
  return counts;
}
