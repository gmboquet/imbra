import { createHash } from "node:crypto";
import {
  KNOWLEDGE_EXCHANGE_SCHEMA_VERSION,
  validateKnowledgeBundle,
  type ContinuationState,
  type KnowledgeItem,
} from "../knowledge.js";
import type { ContentBlock, Message } from "../types.js";
import type { AgentEvent } from "./events.js";
import type { KnowledgeSource } from "./knowledge-context.js";
import { buildDelta, type KnowledgeSink } from "./knowledge-write.js";
import type { ModelClass } from "./tiers.js";

export interface PacketCore {

  task: string;

  filesRead: string[];

  filesChanged: string[];

  toolCounts: Record<string, number>;

  toolArtifacts: Array<{ id: string; tool: string; basis: "observed" | "claimed"; bytes: number }>;

  approvals: Array<{ tool: string; summary: string; granted: boolean }>;

  delegations: Array<{ taskId?: string; persona: string; modelClass: ModelClass; outcome: "verified" | "unverified" | "failed" | "skipped" | "completed"; task: string }>;

  knowledgeCited: string[];
  knowledgeWritten: string[];

  gapsRecorded: string[];

  commands: Array<{ command: string; ok: boolean }>;

  steps: number;
  usage: { inputTokens: number; outputTokens: number };

  ended: "done" | "step_limit" | "error" | "unknown";
  errors: string[];
}

export interface ContextPacket {
  id: string;
  createdAt: string;

  producedBy: { persona: string; modelClass: ModelClass; model?: string };
  core: PacketCore;

  narrative?: string;

  continuation: ContinuationState;
}

function lastAssistantText(messages: Message[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== "assistant") continue;
    const text = m.content
      .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
      .map((b) => b.text)
      .join("")
      .trim();
    if (text) return text;
  }
  return undefined;
}

function pathOf(input: Record<string, unknown>): string | undefined {
  const p = input["path"] ?? input["file"] ?? input["filename"];
  return typeof p === "string" && p ? p : undefined;
}

export function buildContextPacket(args: {
  task: string;
  messages: Message[];
  events: AgentEvent[];
  producedBy: { persona: string; modelClass: ModelClass; model?: string };

  includeNarrative?: boolean;
  now?: () => Date;
}): ContextPacket {
  const now = args.now ?? (() => new Date());
  const filesRead: string[] = [];
  const filesChanged: string[] = [];
  const toolCounts: Record<string, number> = {};
  const commands: PacketCore["commands"] = [];
  const knowledgeCited = new Set<string>();
  const knowledgeWritten = new Set<string>();
  const gapsRecorded = new Set<string>();
  const delegations: PacketCore["delegations"] = [];
  const errors: string[] = [];
  let steps = 0;
  const usage = { inputTokens: 0, outputTokens: 0 };
  let ended: PacketCore["ended"] = "unknown";
  const seen = (arr: string[], v: string): void => {
    if (!arr.includes(v)) arr.push(v);
  };

  const results = new Map<string, boolean>();
  for (const m of args.messages) {
    for (const b of m.content) {
      if (b.type === "tool_result") results.set(b.toolUseId, !b.isError);
    }
  }

  const approvals = args.events
    .filter((e): e is Extract<AgentEvent, { type: "approval_decided" }> => e.type === "approval_decided")
    .map((e) => ({ tool: e.tool, summary: e.summary, granted: e.granted }));
  const toolArtifacts = args.events
    .filter((e): e is Extract<AgentEvent, { type: "tool_artifact" }> => e.type === "tool_artifact")
    .map((e) => ({ id: e.id, tool: e.tool, basis: e.basis, bytes: e.bytes }));
  for (const m of args.messages) {
    if (m.role !== "assistant") continue;
    for (const b of m.content) {
      if (b.type !== "tool_use") continue;
      toolCounts[b.name] = (toolCounts[b.name] ?? 0) + 1;
      const p = pathOf(b.input);
      if ((b.name === "read" || b.name === "ls" || b.name === "glob" || b.name === "grep") && p) seen(filesRead, p);
      if ((b.name === "write" || b.name === "edit") && p && results.get(b.id) !== false) seen(filesChanged, p);
      if (b.name === "bash" && typeof b.input["command"] === "string") {
        commands.push({ command: b.input["command"], ok: results.get(b.id) !== false });
      }
      if (b.name === "delegate_to_agent") {
        const tasks = Array.isArray(b.input["tasks"]) ? (b.input["tasks"] as Array<Record<string, unknown>>) : [b.input];
        for (const t of tasks) {
          for (const k of ["contextFiles"]) for (const f of (t[k] as string[] | undefined) ?? []) seen(filesRead, f);
          for (const id of (t["contextKnowledge"] as string[] | undefined) ?? []) knowledgeCited.add(id);
        }
      }
    }
  }

  const planTasks = new Map<string, { persona: string; modelClass: ModelClass; task: string; produces: string[] }>();
  const verdicts = new Map<string, boolean>();
  const ends = new Map<string, boolean>();
  for (const ev of args.events) {
    if (ev.type === "delegation_plan") {
      for (const n of ev.nodes) planTasks.set(n.taskId, { persona: n.persona, modelClass: n.modelClass, task: n.task, produces: [] });
    } else if (ev.type === "delegation_verified") {
      verdicts.set(ev.taskId, ev.ok);
      if (ev.ok) for (const s of ev.states) if (s.state === "created" || s.state === "modified") seen(filesChanged, s.path);
    } else if (ev.type === "delegation_end" && ev.taskId) {
      ends.set(ev.taskId, !ev.isError);
    } else if (ev.type === "delegation_skipped") {
      const p = planTasks.get(ev.taskId);
      delegations.push({ taskId: ev.taskId, persona: ev.persona, modelClass: p?.modelClass ?? "small", outcome: "skipped", task: p?.task ?? "" });
    } else if (ev.type === "knowledge_written") {
      for (const id of ev.items) knowledgeWritten.add(id);
      for (const id of ev.gaps) gapsRecorded.add(id);
    } else if (ev.type === "step") {
      steps = Math.max(steps, ev.step);
    } else if (ev.type === "usage") {
      usage.inputTokens += ev.usage.inputTokens ?? 0;
      usage.outputTokens += ev.usage.outputTokens ?? 0;
    } else if (ev.type === "done") {
      ended = "done";
    } else if (ev.type === "error") {
      errors.push(ev.message);
      ended = /step limit/i.test(ev.message) ? "step_limit" : "error";
    }
  }
  for (const [taskId, p] of planTasks) {
    if (delegations.some((d) => d.taskId === taskId)) continue;
    const v = verdicts.get(taskId);
    const e = ends.get(taskId);
    const outcome: PacketCore["delegations"][number]["outcome"] =
      e === false ? "failed" : v === true ? "verified" : v === false ? "unverified" : e === true ? "completed" : "skipped";
    delegations.push({ taskId, persona: p.persona, modelClass: p.modelClass, outcome, task: p.task });
  }

  const narrative = args.includeNarrative === false ? undefined : lastAssistantText(args.messages);
  const owed = delegations.filter((d) => d.outcome === "unverified" || d.outcome === "failed" || d.outcome === "skipped");
  const core: PacketCore = {
    task: args.task,
    filesRead,
    filesChanged,
    toolCounts,
    toolArtifacts,
    approvals,
    delegations,
    knowledgeCited: [...knowledgeCited],
    knowledgeWritten: [...knowledgeWritten],
    gapsRecorded: [...gapsRecorded],
    commands,
    steps,
    usage,
    ended,
    errors,
  };
  const digest = createHash("sha256").update(JSON.stringify(core)).digest("hex").slice(0, 12);
  return {
    id: `packet:${args.producedBy.persona}:${digest}`,
    createdAt: now().toISOString(),
    producedBy: args.producedBy,
    core,
    ...(narrative ? { narrative } : {}),
    continuation: {
      step: steps,
      state_refs: [...knowledgeWritten],
      pending_actions: owed.map((d) => ({ kind: "redo_delegation", taskId: d.taskId ?? null, persona: d.persona, task: d.task, why: d.outcome })),
      completed_action_ids: delegations.filter((d) => d.outcome === "verified").map((d) => d.taskId ?? ""),
    },
  };
}

export function packetToItem(packet: ContextPacket): KnowledgeItem {
  const item: KnowledgeItem = {
    id: packet.id,
    kind: "context_packet",
    modality: "structured",
    schema_uri: "https://mixle.dev/schema/context-packet",
    content_hash: createHash("sha256").update(JSON.stringify(packet)).digest("hex"),
    payload: packet as unknown as Record<string, unknown>,
    text_surface: renderPacket(packet, "frontier"),
    provenance: [{ uri: `session://${packet.producedBy.persona}` }],
    ...(packet.core.knowledgeCited.length
      ? { relations: packet.core.knowledgeCited.map((target_id) => ({ predicate: "cites", target_id })) }
      : {}),
    created_at: packet.createdAt,
  };

  validateKnowledgeBundle({
    id: "probe",
    project_id: "probe",
    task: "probe",
    target_kind: "probe",
    items: [item],
    gaps: [],
    schema_version: KNOWLEDGE_EXCHANGE_SCHEMA_VERSION,
  });
  return item;
}

export async function checkpointContext(sink: KnowledgeSink, packet: ContextPacket): Promise<KnowledgeItem> {
  const item = packetToItem(packet);
  const delta = await buildDelta(
    sink,
    {
      contributions: [
        {
          id: item.id,
          kind: "context_packet",
          modality: "structured",
          text: item.text_surface ?? "",
          payload: item.payload,
          derivedFrom: packet.core.knowledgeCited,
        },
      ],
      gaps: [],
      skills: [],
    },
    packet.producedBy,
  );
  await sink.applyDelta(delta);
  return item;
}

export function renderPacket(p: ContextPacket, forClass: ModelClass): string {
  const c = p.core;
  const lines: string[] = [];
  lines.push(`Resuming: ${c.task}`);
  lines.push(`Previous session (${p.producedBy.persona}/${p.producedBy.modelClass}) ended: ${c.ended}${c.errors.length ? ` — ${c.errors[0]}` : ""}.`);
  if (c.filesChanged.length) lines.push(`Files changed (verified): ${c.filesChanged.join(", ")}`);
  if (c.filesRead.length && forClass !== "small") lines.push(`Files read: ${c.filesRead.slice(0, 12).join(", ")}${c.filesRead.length > 12 ? ", …" : ""}`);
  const owed = p.continuation.pending_actions ?? [];
  if (owed.length) {
    lines.push("Still owed:");
    for (const o of owed) lines.push(`  - ${String(o["task"] ?? "").slice(0, forClass === "small" ? 80 : 200)} (was ${String(o["why"])})`);
  } else {
    lines.push("Nothing owed from the previous session.");
  }
  if (c.gapsRecorded.length) lines.push(`Gaps recorded (do not retry blindly): ${c.gapsRecorded.join(", ")}`);
  if (c.knowledgeWritten.length && forClass !== "small") lines.push(`Knowledge written: ${c.knowledgeWritten.join(", ")}`);
  if (c.knowledgeCited.length && forClass !== "small") lines.push(`Knowledge cited: ${c.knowledgeCited.join(", ")}`);
  if (forClass !== "small" && c.commands.length) {
    const failed = c.commands.filter((x) => !x.ok);
    if (failed.length) lines.push(`Commands that failed: ${failed.map((x) => x.command).slice(0, 5).join(" ; ")}`);
  }

  if (forClass !== "small" && c.toolArtifacts.length > 0) {
    const claimed = c.toolArtifacts.filter((a) => a.basis === "claimed");
    const observed = c.toolArtifacts.length - claimed.length;
    if (observed > 0) {
      lines.push(`Artifacts the runtime observed: ${observed}.`);
    }
    if (claimed.length > 0) {
      lines.push(
        `Artifacts that are claims rather than observations (unchecked, treat as reported): ` +
          claimed.map((a) => `${a.id} from ${a.tool}`).slice(0, 8).join(", ") +
          (claimed.length > 8 ? ", …" : ""),
      );
    }
  }

  const refused = c.approvals.filter((a) => !a.granted);
  if (refused.length) {
    lines.push("Refused when last proposed — do not propose again without saying what is different:");
    for (const a of refused.slice(0, 8)) {
      lines.push(`  - ${a.tool}: ${a.summary.slice(0, forClass === "small" ? 80 : 160)}`);
    }
    if (refused.length > 8) lines.push(`  …and ${refused.length - 8} more.`);
  }
  if (forClass !== "small") lines.push(`Spent: ${c.steps} steps, ${c.usage.inputTokens} in / ${c.usage.outputTokens} out.`);
  if (p.narrative && forClass !== "small") {
    const cap = forClass === "frontier" ? 2000 : 600;
    lines.push("");
    lines.push("The previous session's own account (a claim, not a finding):");
    lines.push(p.narrative.length > cap ? `${p.narrative.slice(0, cap)}…` : p.narrative);
  }
  return lines.join("\n");
}

export async function resumeContext(
  source: KnowledgeSource,
  args: { forClass: ModelClass; packetId?: string; task?: string },
): Promise<{ packet: ContextPacket; text: string } | undefined> {
  const items = source.listItems ? await source.listItems() : [];
  const packets = items
    .filter((i) => i.kind === "context_packet" && i.payload && typeof i.payload === "object")
    .map((i) => i.payload as unknown as ContextPacket)
    .filter((p) => (args.packetId ? p.id === args.packetId : true))
    .filter((p) => (args.task ? p.core.task === args.task : true))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const packet = packets[0];
  if (!packet) return undefined;
  return { packet, text: renderPacket(packet, args.forClass) };
}
