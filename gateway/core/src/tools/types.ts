import type { AgentEventHandler } from "../agent/events.js";
import type { PauseGate } from "../agent/run-control.js";
import type { CostLedger } from "../agent/pricing.js";
import type { JSONSchema } from "../types.js";
import type { ProducedFile } from "./produced-files.js";

export class ApprovalUnansweredError extends Error {
  constructor(readonly reason: "expired" | "run_ended") {
    super(reason === "expired" ? "Approval expired without a decision; nothing was authorised." : "The run ended before approval; nothing was authorised.");
    this.name = "ApprovalUnansweredError";
  }
}

export interface ApprovalRequest {
  tool: string;
  summary: string;
  detail?: string;

  effects?: Array<"pure" | "read" | "write" | "external">;
}

export interface ToolContext {
  cwd: string;
  signal?: AbortSignal;

  finalHandoff?: boolean;

  scratch?: string;

  approve: (req: ApprovalRequest) => Promise<boolean>;

  onEvent?: AgentEventHandler;

  costLedger?: CostLedger;

  pauseGate?: PauseGate;

  readableRoots?: () => Promise<readonly string[]>;

  locateItem?: (id: string) => Promise<string | undefined>;
}

export interface ToolResult {
  output: string;
  isError?: boolean;

  files?: ProducedFile[];
}

export interface Tool {
  name: string;
  description: string;
  parameters: JSONSchema;

  mutating?: boolean;

  available?: () => boolean;

  deterministic?: boolean;
  run(input: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}

export function wholeInRange(
  raw: unknown,
  options: { fallback: number; min?: number; max?: number },
): number {
  const { fallback, min = Number.NEGATIVE_INFINITY, max = Number.POSITIVE_INFINITY } = options;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(raw)));
}

export function ok(output: string): ToolResult {
  return { output };
}

export function err(message: string): ToolResult {
  return { output: message, isError: true };
}
