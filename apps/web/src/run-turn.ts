/**
 * One turn of a chat, as the daemon keeps it: what was asked, what was answered, when, and by whom.
 *
 * A fact remembered from a chat cites its run, and "Open the chat" opened only a chat this window had
 * saved — every other one said "The chat this came from is not saved in this window", although the
 * daemon holds every run. `GET v1/runs/{id}/turn` answers with the turn, and `run-turn-view.ts` shows
 * it read-only: enough to check where a fact came from, without pretending to be a conversation that
 * can go on.
 */
export interface RunTurn {
  runId: string;
  objective: string | null;
  reply: string | null;
  at: string | null;
  model: string | null;
  outcome?: string | null;
}

const text = (row: Record<string, unknown>, ...names: string[]): string | null => {
  for (const name of names) {
    const value = row[name];
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return null;
};

/**
 * The turn, read defensively: the route is new, and a field under another name is read rather than
 * lost. A reply with neither a question nor an answer in it is not a turn, and is refused.
 */
export function readRunTurn(raw: unknown, runId: string): RunTurn {
  const row = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  const inner = row && row["turn"] !== null && typeof row["turn"] === "object" ? (row["turn"] as Record<string, unknown>) : row;
  if (!inner) throw new Error("The daemon did not return the chat's turn.");
  const turn: RunTurn = {
    runId: text(inner, "run_id", "runId", "id") ?? runId,
    objective: text(inner, "objective", "question", "prompt", "asked"),
    reply: text(inner, "reply", "reply_text", "text", "answer", "answered"),
    // When it was asked: the daemon says `asked_at`, which this did not read, so every turn had no time.
    at: text(inner, "asked_at", "at", "time", "finished_at", "completed_at", "recorded_at", "started_at"),
    model: text(inner, "model", "model_id", "served_by"),
    ...(Object.hasOwn(inner, "outcome") ? { outcome: text(inner, "outcome") } : {}),
  };
  if (turn.objective === null && turn.reply === null) throw new Error("The daemon did not return the chat's turn.");
  return turn;
}
