/**
 * What the model was given, as a person reads it.
 *
 * The runtime records a manifest per run — what went into the packet, what was left out and why, and
 * what was done to each piece. Rendered here rather than dumped as JSON, because the question it
 * answers ("why did it say that", "what was it working from") is not one somebody wants to parse.
 *
 * Ordered by size. "What is crowding out my evidence" is the reason it gets opened, and that is
 * answered by putting the biggest thing first.
 */

export class ManifestViewError extends Error {}

interface Entry {
  content_hash?: unknown;
  kind?: unknown;
  label?: unknown;
  tokens?: unknown;
  transformation?: unknown;
}

const str = (v: unknown, fallback = ""): string => (typeof v === "string" ? v : fallback);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export function renderManifestPayload(payload: Record<string, unknown>): string {
  const included = Array.isArray(payload["included"]) ? (payload["included"] as Entry[]) : [];
  const excluded = Array.isArray(payload["excluded"])
    ? (payload["excluded"] as Array<{ label?: unknown; because?: unknown }>)
    : [];
  const total = num(payload["total_tokens"]);
  const budget = num(payload["budget_tokens"]);

  const estimated = payload["total_tokens_estimated"] === true;
  const accountingNote = str(payload["token_accounting_note"]);
  const lines = [`Given to ${str(payload["receiving_model"], "(unknown model)")} — ${estimated ? "estimated " : ""}${total} of ${budget} tokens`, ""];
  if (accountingNote) lines.push(accountingNote, "");
  for (const entry of [...included].sort((a, b) => num(b.tokens) - num(a.tokens))) {
    const tokens = num(entry.tokens);
    const share = total > 0 ? Math.round((100 * tokens) / total) : 0;
    lines.push(`${String(tokens).padStart(6)} (${share}%)  ${str(entry.kind, "?")}  ${str(entry.label)}`);
    lines.push(`         ${str(entry.transformation, "passed whole")} · ${str(entry.content_hash).slice(0, 12)}`);
  }
  if (excluded.length > 0) {
    lines.push("", "Left out:");
    // Kept because "what was left out" is the question asked when an answer is wrong, and a manifest
    // listing only what made it in cannot answer it.
    for (const e of excluded) lines.push(`  ${str(e.label)} — ${str(e.because)}`);
  }
  if (total > budget && budget > 0) {
    lines.push("", `Over budget by ${total - budget} tokens.`);
  }
  return lines.join("\n");
}

/**
 * What changed in the context since the previous message, rendered from the change itself.
 *
 * The daemon used to store this sentence *and* the structured change it describes, so every fact
 * appeared twice: once as `entered`/`left` records and once as English. Measured across a real event
 * log, that made 50 of 59 recorded changes **larger than a full snapshot of the context they
 * described** — median 1.32×, up to 4.39× — which is the opposite of R4's requirement that the cost
 * be proportional to what changed.
 *
 * It is also invariant IV: nothing durable is a rendering. Structured in, rendered at use, so the
 * same record can be read by a person here and by a program anywhere else.
 */
export function renderContextChange(payload: Record<string, unknown>): string {
  const rows = (key: string): Entry[] =>
    Array.isArray(payload[key]) ? (payload[key] as Entry[]) : [];
  const entered = rows("entered");
  const left = rows("left");
  const before = num(payload["tokens_before"]);
  const after = num(payload["tokens_after"]);
  const unchanged = num(payload["unchanged_count"]);
  const retreated = num(payload["retreated"]);
  const estimated = payload["total_tokens_estimated"] === true;
  const accountingNote = str(payload["token_accounting_note"]);
  if (entered.length === 0 && left.length === 0 && before === after && !estimated && !accountingNote) return "";

  const delta = after - before;
  const lines = [`Context: ${estimated ? "estimated " : ""}${before} → ${after} tokens (${delta >= 0 ? "+" : ""}${delta})`];
  if (accountingNote) lines.push("", accountingNote);
  const say = (mark: string, entry: Entry): string =>
    `  ${mark} ${str(entry.kind, "?")}  ${str(entry.label)}  (${num(entry.tokens)} tokens)`;
  // Departures first, because the question this is opened for is nearly always what went missing.
  if (left.length > 0) lines.push("", "Left the context:", ...left.map((e) => say("−", e)));
  if (entered.length > 0) lines.push("", "Entered the context:", ...entered.map((e) => say("+", e)));
  if (retreated > 0) lines.push("", `${retreated} piece${retreated === 1 ? "" : "s"} summarised rather than dropped.`);
  if (unchanged > 0) lines.push("", `${unchanged} unchanged.`);
  return lines.join("\n");
}
