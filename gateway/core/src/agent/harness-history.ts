import { createReadStream } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import type { ToolCallExample } from "./tool-trace.js";

export interface HistorySource {

  root: string;

  harness: string;
}

export function defaultHistorySources(directory = process.env.IMBRA_GATEWAY_HISTORY): HistorySource[] {
  return directory ? [{ root: directory, harness: "imbra" }] : [];
}

export interface HistorySession {

  path: string;

  project: string;
  harness: string;

  asked: string[];

  said: string[];

  turns: Array<{
    role: "you" | "assistant";
    text: string;
    at: string;

    thinking?: string;
  }>;

  thought: string[];

  calls: HistoryCall[];
}

export interface HistoryCall {
  tool: string;
  arguments: Record<string, unknown>;

  task: string;

  reasoning?: string;

  succeeded: boolean;
  at: string;
}

interface Block {
  type?: string;
  text?: string;
  thinking?: string;
  name?: string;
  input?: unknown;
  id?: string;
  tool_use_id?: string;
  is_error?: boolean;
  content?: unknown;
}

export const DEFAULT_MAX_TRANSCRIPT_BYTES = 1024 * 1024 * 1024;

export interface ReadOptions {

  maxSessions?: number;

  maxBytes?: number;

  onOversize?: (transcript: { path: string; bytes: number; limit: number }) => void;

  since?: string;
}

const HARNESS_WROTE_IT = [
  "<task-notification>",
  "<system-reminder>",
  "<ci-monitor-event>",
  "<local-command-stdout>",
  "[SYSTEM NOTIFICATION",
  "Stop hook feedback:",
  "This session is being continued from a previous conversation",

  "A session-scoped Stop hook is now active",
  "Goal check-in:",
  "Continue from where you left off",
  "<command-name>",
  "[Your previous response had no visible output",
  "I hit my usage limit while you were working",
  "# Autonomous loop",
] as const;

export function typedByAPerson(text: string): boolean {
  const head = text.trimStart().slice(0, 400);
  return !HARNESS_WROTE_IT.some((marker) => head.includes(marker));
}

export async function* readHistory(
  source: HistorySource,
  options: ReadOptions = {},
): AsyncGenerator<HistorySession> {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_TRANSCRIPT_BYTES;
  const since = options.since ? Date.parse(options.since) : null;
  let yielded = 0;

  const projects = await readdir(source.root, { withFileTypes: true }).catch(() => []);
  const files: Array<{ path: string; project: string; at: number }> = [];
  for (const entry of projects) {
    if (!entry.isDirectory()) continue;
    const dir = join(source.root, entry.name);
    for (const file of await readdir(dir).catch(() => [])) {
      if (!file.endsWith(".jsonl")) continue;
      const path = join(dir, file);
      const info = await stat(path).catch(() => null);
      if (!info) continue;
      if (info.size > maxBytes) {
        try {
          options.onOversize?.({ path, bytes: info.size, limit: maxBytes });
        } catch {

        }
        continue;
      }
      if (since !== null && info.mtimeMs < since) continue;
      files.push({ path, project: entry.name, at: info.mtimeMs });
    }
  }
  files.sort((a, b) => b.at - a.at);

  for (const file of files) {
    if (options.maxSessions !== undefined && yielded >= options.maxSessions) return;
    const session = await readSession(file.path, file.project, source.harness);
    if (session.asked.length === 0 && session.calls.length === 0) continue;
    yielded += 1;
    yield session;
  }
}

async function readSession(path: string, project: string, harness: string): Promise<HistorySession> {
  const session: HistorySession = { path, project, harness, asked: [], said: [], turns: [], thought: [], calls: [] };

  const pending = new Map<string, { tool: string; arguments: Record<string, unknown>; task: string; at: string }>();
  let lastAsked = "";
  let lastThought = "";

  const stream = createInterface({ input: createReadStream(path, { encoding: "utf8" }), crlfDelay: Infinity });
  try {
    for await (const line of stream) {
      if (!line.trim()) continue;
      let row: { type?: string; timestamp?: string; message?: { content?: unknown } };
      try {
        row = JSON.parse(line) as typeof row;
      } catch {

        continue;
      }
      const at = typeof row.timestamp === "string" ? row.timestamp : new Date().toISOString();
      const content = row.message?.content;
      if (typeof content === "string") {
        if (row.type === "user") {

          if (typedByAPerson(content)) lastAsked = content;
          lastThought = "";
          session.asked.push(content);
          session.turns.push({ role: "you", text: content, at });
        } else if (row.type === "assistant") {
          session.said.push(content);
          session.turns.push({ role: "assistant", text: content, at });
        }
        continue;
      }
      if (!Array.isArray(content)) continue;
      for (const raw of content) {
        const block = raw as Block;
        if (block.type === "text" && typeof block.text === "string") {
          if (row.type === "user") {
            if (typedByAPerson(block.text)) lastAsked = block.text;

            lastThought = "";
            session.asked.push(block.text);
            session.turns.push({ role: "you", text: block.text, at });
          } else {
            session.said.push(block.text);
            session.turns.push({
              role: "assistant",
              text: block.text,
              at,
              ...(lastThought === "" ? {} : { thinking: lastThought }),
            });
          }
        } else if (block.type === "thinking" && typeof block.thinking === "string") {
          session.thought.push(block.thinking);

          lastThought = block.thinking;
        } else if (block.type === "tool_use" && typeof block.name === "string" && typeof block.id === "string") {
          pending.set(block.id, {
            tool: block.name,
            arguments: (block.input && typeof block.input === "object" ? block.input : {}) as Record<string, unknown>,
            task: lastAsked,
            ...(lastThought === "" ? {} : { reasoning: lastThought }),
            at,
          });
        } else if (block.type === "tool_result" && typeof block.tool_use_id === "string") {
          const call = pending.get(block.tool_use_id);
          if (!call) continue;
          pending.delete(block.tool_use_id);
          session.calls.push({ ...call, succeeded: block.is_error !== true });
        }
      }
    }
  } finally {
    stream.close();
  }
  return session;
}

export function examplesFrom(
  session: HistorySession,
  binding: {
    modelClass: ToolCallExample["modelClass"];
    model: string;

    offering?: readonly string[];
  },
): ToolCallExample[] {
  const speaks = binding.offering ? new Map(binding.offering.map((name) => [name.toLowerCase(), name])) : null;
  return session.calls
    .filter((call) => call.task.trim() !== "")
    .flatMap((call) => {

      const local = speaks === null ? call.tool : speaks.get(call.tool.toLowerCase());
      return local === undefined ? [] : [{ ...call, tool: local }];
    })
    .map((call) => ({
      task: call.task,
      tool: call.tool,
      arguments: call.arguments,

      ...(call.reasoning ? { reasoning: call.reasoning } : {}),
      wellFormed: true,
      succeeded: call.succeeded,
      approved: null,
      modelClass: binding.modelClass,
      model: binding.model,
      recordedAt: call.at,
    }));
}

export interface HistorySummary {
  sessions: number;
  bytes: number;

  largestBytes: number;
  newest: string | null;
  oldest: string | null;
}

export async function summarizeHistory(source: HistorySource): Promise<HistorySummary> {
  let sessions = 0;
  let bytes = 0;
  let largestBytes = 0;
  let newest: number | null = null;
  let oldest: number | null = null;
  for (const entry of await readdir(source.root, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory()) continue;
    const dir = join(source.root, entry.name);
    for (const file of await readdir(dir).catch(() => [])) {
      if (!file.endsWith(".jsonl")) continue;
      const info = await stat(join(dir, file)).catch(() => null);
      if (!info) continue;
      sessions += 1;
      bytes += info.size;
      largestBytes = Math.max(largestBytes, info.size);
      newest = newest === null ? info.mtimeMs : Math.max(newest, info.mtimeMs);
      oldest = oldest === null ? info.mtimeMs : Math.min(oldest, info.mtimeMs);
    }
  }
  return {
    sessions,
    bytes,
    largestBytes,
    newest: newest === null ? null : new Date(newest).toISOString(),
    oldest: oldest === null ? null : new Date(oldest).toISOString(),
  };
}

export function projectPathOf(project: string): string {
  return project.startsWith("-") ? project.replace(/-/g, "/") : project;
}

export function renderHistory(summary: HistorySummary, source: HistorySource): string {
  if (summary.sessions === 0) {
    return `No ${source.harness} transcripts found under ${source.root}.`;
  }
  const gb = summary.bytes / 1024 ** 3;
  const size = gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(summary.bytes / 1024 ** 2)} MB`;
  return (
    `${summary.sessions} ${source.harness} session(s), ${size} on disk, ` +
    `largest ${Math.round(summary.largestBytes / 1024 ** 2)} MB. ` +
    `Newest ${summary.newest?.slice(0, 10)}, oldest ${summary.oldest?.slice(0, 10)}. ` +
    `Nothing here leaves this machine.`
  );
}

export function sessionId(session: HistorySession): string {
  return `${session.harness}:${basename(session.path, ".jsonl")}`;
}
