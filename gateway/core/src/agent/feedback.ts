import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { AgentEvent } from "./events.js";

export type FeedbackSignal =

  | { kind: "approval_denied"; tool: string; summary: string; at: string }

  | { kind: "interrupted"; at: string }

  | { kind: "reasked"; previous: string; next: string; similarity: number; at: string };

export interface Withdrawal {
  kind: "withdrawn";

  preference: string;
  at: string;
}

export interface FeedbackInvalidation {
  kind: "invalidated";
  target: FeedbackSignal;
  reason: string;
  evidenceEventIds: string[];
  at: string;
}

export type FeedbackEntry = FeedbackSignal | Withdrawal | FeedbackInvalidation;

export const isSignal = (entry: FeedbackEntry): entry is FeedbackSignal => ["approval_denied", "interrupted", "reasked"].includes(entry.kind);

export interface FeedbackLog {

  record(entry: FeedbackEntry): void;

  commit(entry: FeedbackEntry): Promise<void>;
  read(): Promise<FeedbackEntry[]>;
}

function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9_./-]+/)
      .filter((w) => w.length > 2),
  );
}

export function similarity(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  if (x.size === 0 || y.size === 0) return 0;
  let shared = 0;
  for (const w of x) if (y.has(w)) shared++;
  return shared / (x.size + y.size - shared);
}

export const REASK_SIMILARITY = 0.5;

export function signalsFrom(
  events: AgentEvent[],
  prompt: string,
  previousPrompt: string | undefined,
  now: () => Date = () => new Date(),
): FeedbackSignal[] {
  const at = now().toISOString();
  const out: FeedbackSignal[] = [];

  for (const e of events) {
    if (e.type === "approval_decided" && !e.granted) {
      out.push({ kind: "approval_denied", tool: e.tool, summary: e.summary, at });
    }

    if (e.type === "error" && /^Aborted\.$/.test(e.message)) {
      out.push({ kind: "interrupted", at });
    }
  }

  if (previousPrompt) {

    const s = similarity(previousPrompt, prompt);
    if (s >= REASK_SIMILARITY) {
      out.push({ kind: "reasked", previous: previousPrompt, next: prompt, similarity: Number(s.toFixed(2)), at });
    }
  }
  return out;
}

function signalIdentity(signal: FeedbackSignal): string {
  switch (signal.kind) {
    case "approval_denied": return JSON.stringify([signal.kind, signal.at, signal.tool, signal.summary]);
    case "interrupted": return JSON.stringify([signal.kind, signal.at]);
    case "reasked": return JSON.stringify([signal.kind, signal.at, signal.previous, signal.next, signal.similarity]);
  }
}

export function createFileFeedbackLog(path: string): FeedbackLog {
  return {
    record(entry): void {
      void this.commit(entry).catch(() => undefined);
    },
    async commit(entry): Promise<void> {
      await mkdir(dirname(path), { recursive: true });
      await appendFile(path, `${JSON.stringify(entry)}\n`, "utf8");
    },
    async read(): Promise<FeedbackEntry[]> {
      let raw: string;
      try {
        raw = await readFile(path, "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw e;
      }
      const out: FeedbackEntry[] = [];
      for (const line of raw.split("\n")) {
        const text = line.trim();
        if (!text) continue;
        try {
          out.push(JSON.parse(text) as FeedbackEntry);
        } catch {

        }
      }

      const targets = out.filter((entry): entry is FeedbackInvalidation => entry.kind === "invalidated" &&
        typeof entry.reason === "string" && entry.reason.length > 0 && Array.isArray(entry.evidenceEventIds) &&
        entry.evidenceEventIds.length > 0 && entry.target != null && isSignal(entry.target));
      return out.filter(entry => !isSignal(entry) || !targets.some(correction =>
        signalIdentity(entry) === signalIdentity(correction.target)));
    },
  };
}

export interface FeedbackSummary {
  total: number;
  approvalDenials: number;
  interruptions: number;
  reasks: number;

  contestedTools: Array<{ tool: string; denials: number }>;
}

export function summarizeFeedback(signals: FeedbackSignal[]): FeedbackSummary {
  const denials = signals.filter((s): s is Extract<FeedbackSignal, { kind: "approval_denied" }> =>
    s.kind === "approval_denied",
  );
  const byTool = new Map<string, number>();
  for (const d of denials) byTool.set(d.tool, (byTool.get(d.tool) ?? 0) + 1);
  return {
    total: signals.length,
    approvalDenials: denials.length,
    interruptions: signals.filter((s) => s.kind === "interrupted").length,
    reasks: signals.filter((s) => s.kind === "reasked").length,
    contestedTools: [...byTool.entries()]
      .map(([tool, d]) => ({ tool, denials: d }))
      .sort((a, b) => b.denials - a.denials),
  };
}
