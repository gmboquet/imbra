import { createHash } from "node:crypto";
import { basename } from "node:path";
import { chunk, chunkId, READER_REVISIONS } from "./index-directory.js";
import { credentialRules, redactText } from "./sharing.js";
import type { Contribution } from "./knowledge-write.js";
import type { HistorySession } from "./harness-history.js";
import type { RedactionRule } from "./sharing.js";
import { sessionId, typedByAPerson } from "./harness-history.js";

export const SHORTEST_EXCHANGE = 120;

export const MOST_PER_ANSWER = 6_000;

export interface Exchange {
  asked: string;
  answered: string;
  at: string;

  ordinal: number;

  reasoned: string;
}

export function exchangesIn(session: HistorySession): Exchange[] {
  const out: Exchange[] = [];
  let asking: { text: string; at: string } | null = null;
  let replies: string[] = [];
  let thinking: string[] = [];

  const settle = (): void => {
    if (asking === null) return;
    const answered = replies.join("\n\n").trim();

    if (answered !== "") {
      out.push({
        asked: asking.text.trim(),
        answered: answered.length > MOST_PER_ANSWER ? `${answered.slice(0, MOST_PER_ANSWER).trimEnd()}…` : answered,
        at: asking.at,
        ordinal: out.length,

        reasoned: [...new Set(thinking)].join("\n\n").trim(),
      });
    }
    asking = null;
    replies = [];
    thinking = [];
  };

  for (const turn of session.turns) {
    if (turn.role === "you") {

      if (!typedByAPerson(turn.text)) continue;
      settle();
      if (turn.text.trim() !== "") asking = { text: turn.text, at: turn.at };
      continue;
    }
    if (asking === null) continue;
    if (turn.text.trim() !== "") replies.push(turn.text);
    if (turn.thinking && turn.thinking.trim() !== "") thinking.push(turn.thinking.trim());
  }
  settle();
  return out;
}

export function exchangeHash(
  session: string,
  ordinal: number,
  kind: "said" | "reasoning",
  text: string,
): string {
  return createHash("sha256").update(`${session}:${ordinal}:${kind}:`).update(text).digest("hex");
}

export function renderExchange(exchange: Exchange, where: string): string {
  return [`In ${where}, you asked:`, "", exchange.asked, "", "The answer was:", "", exchange.answered].join("\n");
}

export function renderReasoning(exchange: Exchange, where: string): string {
  const asked = exchange.asked.length > 400 ? `${exchange.asked.slice(0, 400).trimEnd()}…` : exchange.asked;
  return [
    `In ${where}, before answering:`,
    "",
    asked,
    "",
    "the assistant worked this out privately. It was not said to anybody:",
    "",
    exchange.reasoned,
  ].join("\n");
}

export function conversationContributions(
  session: HistorySession,
  options: { root?: string; least?: number; rules?: readonly RedactionRule[] } = {},
): Contribution[] {
  const id = sessionId(session);
  const where = `${session.harness} ${basename(session.path).slice(0, 8)}`;
  const least = options.least ?? SHORTEST_EXCHANGE;
  const root = options.root ?? id;

  const rules = options.rules ?? credentialRules();
  return exchangesIn(session).flatMap((exchange) => {
    const rendered = renderExchange(exchange, where);

    const { text, redactions } = redactText(rendered, rules);
    const removed = redactions.reduce((n, r) => n + r.hits, 0);
    if (exchange.asked.length + exchange.answered.length < least) return [];

    return chunk(text).map((piece) => ({

      id: chunkId(exchangeHash(id, exchange.ordinal, "said", text), piece.ordinal, READER_REVISIONS.conversation.revision),
      kind: "document" as const,
      modality: "text" as const,
      text: piece.text,
      payload: {
        path: session.path,
        root,
        passage: piece.ordinal,
        content_hash: exchangeHash(id, exchange.ordinal, "said", text),

        basis: "decoded",

        ...(removed > 0 ? { credentials_removed: removed } : {}),
        harness: session.harness,
        project: session.project,
        session: id,
        exchange: exchange.ordinal,
        asked_at: exchange.at,
      },
      uncertainty: {
        basis: "decoded",
        decoded_as: `${session.harness} transcript`,
        limits:
          "A record of what was said, not a judgement about whether it was right. What was worked out " +
          "before answering is stored separately, marked as reasoning." +
          (removed > 0
            ? ` ${removed} credential${removed === 1 ? "" : "s"} in this exchange were replaced before storing.`
            : ""),
      },
    }));
  });
}

export function reasoningContributions(
  session: HistorySession,
  options: { root?: string; least?: number; rules?: readonly RedactionRule[] } = {},
): Contribution[] {
  const id = sessionId(session);
  const where = `${session.harness} ${basename(session.path).slice(0, 8)}`;
  const least = options.least ?? SHORTEST_EXCHANGE;
  const root = options.root ?? id;
  const rules = options.rules ?? credentialRules();

  return exchangesIn(session).flatMap((exchange) => {
    if (exchange.reasoned.length < least) return [];
    const { text, redactions } = redactText(renderReasoning(exchange, where), rules);
    const removed = redactions.reduce((n, r) => n + r.hits, 0);
    return chunk(text).map((piece) => ({

      id: chunkId(exchangeHash(id, exchange.ordinal, "reasoning", text), piece.ordinal, READER_REVISIONS.conversation.revision),
      kind: "document" as const,
      modality: "text" as const,
      text: piece.text,
      payload: {
        path: session.path,
        root,
        passage: piece.ordinal,
        content_hash: exchangeHash(id, exchange.ordinal, "reasoning", text),
        basis: "decoded",

        records: "reasoning",
        ...(removed > 0 ? { credentials_removed: removed } : {}),
        harness: session.harness,
        project: session.project,
        session: id,
        exchange: exchange.ordinal,
        asked_at: exchange.at,
      },
      uncertainty: {
        basis: "decoded",
        decoded_as: `${session.harness} transcript, reasoning`,
        limits:
          "Private deliberation, recorded verbatim. It was not said to anybody, nothing here was " +
          "checked, and a line in it may be a possibility the assistant went on to reject." +
          (removed > 0
            ? ` ${removed} credential${removed === 1 ? "" : "s"} in this reasoning were replaced before storing.`
            : ""),
      },
    }));
  });
}
