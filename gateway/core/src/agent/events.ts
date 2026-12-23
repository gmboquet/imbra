import type { DispatchRecord, StopReason, Usage, TokenAccountingReceipt } from "../types.js";
import type { AgentTier, ModelClass } from "./tiers.js";

export type AgentEvent =
  | { type: "step"; step: number }
  | { type: "assistant_text"; text: string }

  | { type: "reasoning"; text: string }
  | { type: "tool_call"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool_result"; id: string; name: string; output: string; isError?: boolean }

  | { type: "approval_unanswered"; tool: string; summary: string; reason: "expired" | "run_ended" }
  | { type: "approval_decided"; tool: string; summary: string; granted: boolean }

  | { type: "context_compacted"; dropped: number; tokensBefore: number; tokensAfter: number; limit: number }

  | { type: "tool_artifact"; id: string; tool: string; basis: "observed" | "claimed"; bytes: number }

  | { type: "tool_file"; tool: string; path: string; label: string; mediaType: string; bytes: number }
  | { type: "usage"; usage: Usage }
  | { type: "usage_accounting"; accounting: TokenAccountingReceipt }
  | { type: "provider_retry"; attempt: number; reason: "transient_transport"; delayMs?: number }

  | { type: "narrated_call_recovered"; name: string }

  | { type: "narrated_call_seen"; name: string; recovered: boolean }
  | { type: "done"; reason: StopReason }
  | { type: "error"; message: string }

  | { type: "paused" }

  | { type: "resumed"; heldMs: number }

  | { type: "steered"; id: string; text: string }

  | { type: "steer_undelivered"; messages: Array<{ id: string; text: string }> }

  | {
      type: "delegation_plan";
      nodes: Array<{
        taskId: string;
        persona: string;
        tier: AgentTier;
        modelClass: ModelClass;
        needs: string[];

        task: string;

        wave: number;

        contextFiles: number;
        contextKnowledge: number;

        contextFileRefs?: string[];
        contextKnowledgeRefs?: string[];

        check?: string;
        requires?: "deterministic" | { confidence: number };
        tokenBudget?: number;
      }>;
    }
  | {
      type: "delegation_start";
      id: string;

      taskId?: string;
      persona: string;
      tier: AgentTier;
      modelClass: ModelClass;
      model: string;

      dispatch?: DispatchRecord;
      depth: number;
      maxSteps: number;
      task: string;
    }

  | { type: "tool_preference_applied"; order: string[]; unchangedOrder: string[] }

  | { type: "delegation_event"; id: string; persona: string; depth: number; event: AgentEvent }
  | {
      type: "delegation_end";
      id: string;
      taskId?: string;
      persona: string;
      depth: number;
      steps: number;
      usage: Usage;

      ms?: number;
      isError?: boolean;

      error?: string;

      summary?: string;

      text?: string;

      dispatch?: DispatchRecord;
    }

  | {
      type: "delegation_verified";
      taskId: string;
      ok: boolean;
      states: Array<{ path: string; state: "created" | "modified" | "unchanged" | "missing" }>;

      check?: { command: string; passed: boolean };
    }

  | {
      type: "delegation_grounded";
      taskId: string;
      persona: string;
      ok: boolean;
      quotes: { found: number; missing: string[] };
      numbers: { found: number; missing: string[] };

      summary: string;
    }

  | {
      type: "delegation_skipped";
      taskId: string;
      persona: string;
      blockedBy: string[];

      summary?: string;
    }

  | {

      type: "context_assembly_failed";
      taskId: string;
      query: string;
      because: string;
    }
  | {
      type: "context_assembled";
      taskId: string;
      query: string;
      included: string[];
      dropped: number;
      tokensUsed: number;
      tokenBudget: number;
      forClass: ModelClass;
    }

  | {
      type: "router_precheck";
      taskId: string;
      persona: string;
      fromClass: ModelClass;
      score: number;
      threshold: number;
      trainedOn: number;
      escalatedTo?: ModelClass;
      note?: string;
    }

  | {
      type: "knowledge_written";
      taskId: string;
      persona: string;
      items: string[];
      gaps: string[];

      skills: string[];
      heldBack: number;
      error?: string;
    };

export type AgentEventHandler = (event: AgentEvent) => void;
