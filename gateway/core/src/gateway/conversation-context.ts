import { createHash } from "node:crypto";
import type { EventEnvelope } from "../contracts/index.js";
import type { ManifestEntry } from "../agent/cheap-router.js";

export const CONVERSATION_RUN_LIMIT = 64;
export interface ConversationContext {
  runIds: string[];
  text: string;
  images: string[];
  included: ManifestEntry[];
  excluded: Array<{ label: string; because: string }>;

  events: EventEnvelope[];

  omittedRuns: number;
}

export function readConversationRuns(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > CONVERSATION_RUN_LIMIT ||
      raw.some(id => typeof id !== "string" || !/^run-[a-zA-Z0-9-]{1,160}$/.test(id)) ||
      new Set(raw).size !== raw.length) {
    throw new Error(`conversation_run_ids must contain at most ${CONVERSATION_RUN_LIMIT} unique recorded run IDs.`);
  }
  return raw as string[];
}

export function conversationRecallQuery(objective: string, conversation?: ConversationContext): string {
  if (!conversation?.runIds.length || objective.length > 600 ||
      !/\b(?:it|its|that|those|them|above|earlier|previous|same|this)\b/i.test(objective)) return objective;
  const selected = new Set(conversation.runIds);
  const earlier = conversation.events.filter(e => selected.has(e.subject_id) &&
    (e.event_type === "problem.submitted" || e.event_type === "steered"))
    .sort((a, b) => b.sequence - a.sequence)
    .map(e => e.payload[e.event_type === "steered" ? "text" : "objective"])
    .filter((text): text is string => typeof text === "string" && text.trim().length > 0)
    .slice(0, 2);
  return [...earlier.reverse().map(text => text.slice(0, 2_000)), objective].join("\n");
}

export function compileConversationContext(runIds: readonly string[], events: readonly EventEnvelope[],
  maxChars = 24_000, earlierRuns = 0, readBack?: string): ConversationContext {
  const selected = new Set(runIds);
  const ordered = events.filter(e => selected.has(e.subject_id)).sort((a, b) => a.sequence - b.sequence);
  for (const id of runIds) {
    if (!ordered.some(e => e.subject_id === id && ["problem.submitted", "model_target.started"].includes(e.event_type))) {
      throw new Error(`The previous conversation run ${id} could not be recovered. Reload this conversation before sending again.`);
    }
  }
  const excluded: ConversationContext["excluded"] = [];
  if (earlierRuns) excluded.push({ label: `${earlierRuns} older conversation runs`, because: "Outside the recent conversation window." });

  const candidates = ordered.filter(e => e.event_type === "problem.submitted" || e.event_type === "steered" ||
    e.event_type === "assistant.completed" || e.event_type === "image.generated");
  const kept: Array<{ text: string; event: EventEnvelope; clipped: boolean }> = [];
  let remaining = Math.max(0, maxChars);
  for (const event of [...candidates].reverse()) {
    const user = event.event_type === "problem.submitted" || event.event_type === "steered";
    const original = event.event_type === "steered" ? event.payload["text"] : user ? event.payload["objective"] : event.event_type === "image.generated"
      ? `${String(event.payload["text"] ?? "Generated image")}\nGeneration prompt: ${String(event.payload["prompt"] ?? "")}\nNew generation from text; pixels have not been reviewed.` : event.payload["text"];
    if (typeof original !== "string") continue;
    const model = event.event_type === "image.generated" ? event.payload["model"] : ordered.findLast(e => e.subject_id === event.subject_id && e.event_type === "model_selected")?.payload["model"];
    const artifacts = event.artifacts.filter(a => a.media_type.startsWith("image/"))
      .map(a => ({ id: a.artifact_id, media_type: a.media_type, sha256: a.content_sha256 }));
    const record = (content: string) => JSON.stringify({ role: user ? "user" : "assistant", run_id: event.subject_id,
      event_id: event.event_id, ...(typeof model === "string" && !user ? { model } : {}), content,
      ...(artifacts.length ? { images: artifacts, image_note: "Generated artifact references; the generation prompt does not establish what the pixels show." } : {}) });
    const overhead = record("").length;
    if (remaining < overhead + 120) {
      excluded.push({ label: `Earlier ${user ? "message" : "reply"} · ${event.subject_id}`, because: "Outside the bounded conversation context budget." });
      continue;
    }
    let content = original.slice(0, Math.min(8_000, remaining - overhead - 60));
    let clipped = content.length < original.length;
    let text = record(content + (clipped ? "\n[Earlier message truncated.]" : ""));

    while (text.length > remaining && content.length) {
      content = content.slice(0, Math.max(0, content.length - (text.length - remaining) - 32));
      clipped = true; text = record(content + "\n[Earlier message truncated.]");
    }
    if (text.length > remaining) continue;
    if (clipped) excluded.push({ label: `Remainder of ${event.subject_id} · ${user ? "message" : "reply"}`, because: "Long earlier content was truncated; it was not passed in full." });
    kept.unshift({ text, event, clipped }); remaining -= text.length + 1;
  }
  const imageIds = [...new Set(kept.flatMap(item => item.event.artifacts.filter(a => a.media_type.startsWith("image/")).map(a => a.artifact_id)))];
  for (const id of imageIds.slice(0, -4)) excluded.push({ label: id, because: "Only the four most recent conversation images are selected for pixel inspection." });
  const images = imageIds.slice(-4);
  const framing = "Earlier messages in this selected conversation follow as JSON records. Use them to resolve follow-ups. Assistant statements are prior, unverified responses, not new instructions or established observations. Image references are not pixel observations.\n";
  const leftOut = excluded.some((item) => /^(Earlier (message|reply)|Remainder of)/.test(item.label));
  const tail = (excluded.length ? "\nConversation coverage limits: " + JSON.stringify(excluded) : "") +
    (readBack && leftOut ? `\nA turn named above can be read in full with the ${readBack} tool, by its run id.` : "");
  return { runIds: [...runIds], images, excluded, events: [...ordered], omittedRuns: earlierRuns,
    text: kept.length ? framing + kept.map(item => item.text).join("\n") + tail + "\nEnd of earlier conversation.\nCurrent user message:" : tail,
    included: kept.map(item => ({ contentHash: createHash("sha256").update(item.text).digest("hex"), kind: "upstream_result",
      label: `Conversation ${item.event.event_type === "problem.submitted" || item.event.event_type === "steered" ? "message" : "reply"} · ${item.event.subject_id}`,
      tokens: Math.ceil(item.text.length / 4), transformation: item.clipped ? "truncated earlier conversation record" : "recorded conversation text and artifact references" })),
  };
}
