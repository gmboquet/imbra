import type { EventEnvelope } from "../contracts/index.js";

export const TURN_CHARS = 12_000;

export interface RunTurn {
  run_id: string;

  objective: string;
  objective_truncated: boolean;
  asked_at: string;

  reply: string | null;
  reply_truncated: boolean;
  replied_at: string | null;

  model: string | null;
  provider: string | null;

  outcome: string | null;
}

const text = (value: unknown): string | null => (typeof value === "string" ? value : null);

export function turnFrom(runId: string, events: readonly EventEnvelope[]): RunTurn | null {
  const mine = events.filter((event) => event.subject_id === runId).sort((a, b) => a.sequence - b.sequence);
  const asked = mine.find((event) => event.event_type === "problem.submitted");
  const objective = text(asked?.payload["objective"]);
  if (asked === undefined || objective === null) return null;
  const replied = mine.findLast((event) => event.event_type === "assistant.completed" && text(event.payload["text"]) !== null);
  const reply = text(replied?.payload["text"]);
  const chosen = mine.findLast((event) => event.event_type === "model_selected");
  const finished = mine.findLast((event) => event.event_type === "run.finished");
  return {
    run_id: runId,
    objective: objective.slice(0, TURN_CHARS),
    objective_truncated: objective.length > TURN_CHARS,
    asked_at: asked.occurred_at,
    reply: reply === null ? null : reply.slice(0, TURN_CHARS),
    reply_truncated: reply !== null && reply.length > TURN_CHARS,
    replied_at: replied?.occurred_at ?? null,
    model: text(chosen?.payload["model"]),
    provider: text(chosen?.payload["provider"]),
    outcome: text(finished?.payload["terminal"]),
  };
}
