import { createBufferedSkillTool, createDynamicSkillTool, createSkillAuthoringTool } from "../skills/authoring.js";
import { renderSkillsPrompt, createSkillTool } from "../skills/loader.js";
import type { Skill } from "../skills/types.js";
import { ToolRegistry } from "../tools/index.js";
import { asToolUse, narratedCallName, recoverNarratedCall } from "./narrated-calls.js";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as retryDelay } from "node:timers/promises";
import { basisOfTool, hashArtifact, worthKeeping, type ToolArtifactSink } from "./tool-artifacts.js";
import { estimateRequest, fitRequest } from "./request-context.js";
import { mergeUsage, SharedTokenBudget, TokenBudgetError } from "../execution/budget.js";
import { RepeatedCalls } from "./repeated-calls.js";
import type { RunControl } from "./run-control.js";

export const COMPACT_AT = 0.7;
import { ApprovalUnansweredError, type ApprovalRequest, type Tool, type ToolContext, type ToolResult } from "../tools/types.js";
import type {
  CompletionRequest,
  CompletionResult,
  DispatchRecord,
  Message,
  Provider,
  StopReason,
  ToolResultBlock,
  Usage,
} from "../types.js";
import type { AgentEvent, AgentEventHandler } from "./events.js";
import type { Tier0Router } from "./tier0.js";
import { canEnforceCostBudget, CostLedger, costOf, type ModelPricing } from "./pricing.js";
import { applyPreference } from "./tool-preference.js";
import { composeSystemPrompt } from "./prompt.js";

export interface RunOutcome {
  terminal: "done" | "aborted" | "error" | "step_limit" | "empty" | "budget_exhausted";

  stopReason?: StopReason;

  message?: string;
}

export interface SessionOptions {
  provider: Provider;
  model?: string;

  system?: string;
  tools?: ToolRegistry;

  allowedToolNames?: readonly string[];
  skills?: Skill[];

  skillDirs?: string[];

  userSkillDir?: string;

  skillBuffer?: { skills: Array<{ name: string; description: string; body: string }> };
  cwd?: string;

  readableRoots?: () => Promise<readonly string[]>;

  locateItem?: (id: string) => Promise<string | undefined>;
  maxSteps?: number;

  tier0?: Tier0Router;

  preferTools?: (task: string, offered: readonly string[]) => readonly string[] | null;
  temperature?: number;

  seed?: number;

  artifacts?: ToolArtifactSink;

  contextLimit?: number;

  tokenBudget?: number;

  costBudget?: { limit: number; currency: string; pricing: ModelPricing | undefined; ledger?: CostLedger };
  maxTokens?: number;
  reasoningEffort?: CompletionRequest["reasoningEffort"];
  workingContextTokens?: number;

  finishToolName?: string;

  finishOutcome?: () => RunOutcome;

  completionGuard?: () => Promise<string | undefined>;

  retryProviderErrors?: boolean;

  initialMessages?: Message[];

  approve?: (req: ApprovalRequest) => Promise<boolean>;

  systemSuffix?: string;

  recoverNarratedCalls?: boolean;

  askSpecialist?: (task: string, tools: readonly string[]) => Promise<{ name: string; input: Record<string, unknown> } | null>;
}

export class Session {
  private tier0?: Tier0Router;

  private preferTools?: (task: string, offered: readonly string[]) => readonly string[] | null;

  private currentTask = "";

  get taskInstruction(): string { return this.currentTask; }

  private announcedPreference = false;
  readonly messages: Message[] = [];

  readonly usage: Usage = {};

  get dispatch(): DispatchRecord {
    return {
      provider: this.provider.id,
      model: this.model,
      ...(this.temperature != null ? { temperature: this.temperature } : {}),
      ...(this.seed != null ? { seed: this.seed } : {}),
      ...(this.modelVersion != null ? { modelVersion: this.modelVersion } : {}),
      ...(this.servedModel != null ? { servedModel: this.servedModel } : {}),
    };
  }
  private readonly provider: Provider;
  private readonly model: string;
  private readonly system: string;
  private readonly tools: ToolRegistry;
  private readonly cwd: string;
  private readonly readableRoots?: () => Promise<readonly string[]>;
  private readonly locateItem?: (id: string) => Promise<string | undefined>;
  private readonly maxSteps: number;
  private readonly finishToolName?: string;
  private readonly finishOutcome?: () => RunOutcome;
  private readonly completionGuard?: SessionOptions["completionGuard"];
  private readonly retryProviderErrors: boolean;
  private readonly temperature?: number;
  private readonly seed?: number;

  private modelVersion?: string;

  private servedModel?: string;

  get preamble(): { systemPrompt: string; toolSchemas: string; toolCount: number } {
    const specs = this.tools.specs();
    return {
      systemPrompt: this.system,

      toolSchemas: JSON.stringify(specs),
      toolCount: specs.length,
    };
  }

  private readonly artifacts?: ToolArtifactSink;

  private scratch?: string;
  private readonly allowedToolNames?: ReadonlySet<string>;
  private readonly contextLimit?: number;

  private reportedDropped = 0;
  private readonly tokenBudget?: number;
  private readonly requestBudget?: SharedTokenBudget;

  private readonly costBudget?: { limit: number; currency: string; pricing: ModelPricing; ledger: CostLedger };
  private readonly maxTokens?: number;
  private readonly reasoningEffort?: CompletionRequest["reasoningEffort"];
  private readonly workingContextTokens?: number;
  private readonly approve: (req: ApprovalRequest) => Promise<boolean>;
  private readonly recoverNarrated: boolean;
  private readonly askSpecialist: SessionOptions["askSpecialist"];

  minimumWorkBudget(input: string): { inputTokens: number; minimumTokens: number } {
    const inputTokens = estimateRequest({ model: this.model, system: this.system, tools: this.tools.specs(),
      messages: [...this.messages, { role: "user", content: [{ type: "text", text: input }] }] });
    const turns = this.tools.list().length ? 2 : 1;
    return { inputTokens, minimumTokens: turns * (inputTokens + Math.min(this.maxTokens ?? 4096, 2048)) };
  }

  constructor(opts: SessionOptions) {
    this.retryProviderErrors = opts.retryProviderErrors === true;

    if (opts.tokenBudget != null && !opts.provider.managesRequestContext) {
      this.requestBudget = new SharedTokenBudget(opts.tokenBudget);
      this.provider = this.requestBudget.wrap(opts.provider);
    } else this.provider = opts.provider;
    this.model = opts.model ?? opts.provider.defaultModel;
    this.tools = opts.tools ?? new ToolRegistry();
    this.cwd = opts.cwd ?? process.cwd();
    if (opts.readableRoots) this.readableRoots = opts.readableRoots;
    if (opts.locateItem) this.locateItem = opts.locateItem;
    this.maxSteps = opts.maxSteps ?? 50;
    this.recoverNarrated = opts.recoverNarratedCalls === true;
    this.askSpecialist = opts.askSpecialist;
    this.tier0 = opts.tier0;
    this.preferTools = opts.preferTools;
    this.temperature = opts.temperature;
    this.seed = opts.seed;
    this.artifacts = opts.artifacts;
    this.contextLimit = opts.contextLimit;
    this.tokenBudget = opts.tokenBudget;
    if (opts.costBudget) {

      const verdict = canEnforceCostBudget(this.model, opts.costBudget.pricing, opts.costBudget.currency);
      if (!verdict.ok) throw new Error(verdict.why);
      this.costBudget = {
        limit: opts.costBudget.limit,
        currency: opts.costBudget.currency,
        pricing: opts.costBudget.pricing as ModelPricing,
        ledger: opts.costBudget.ledger ?? new CostLedger(opts.costBudget.limit, opts.costBudget.currency),
      };
    }
    this.maxTokens = opts.maxTokens;
    this.finishToolName = opts.finishToolName;
    this.finishOutcome = opts.finishOutcome;
    this.completionGuard = opts.completionGuard;
    this.reasoningEffort = opts.reasoningEffort;
    this.workingContextTokens = opts.workingContextTokens;
    this.approve = opts.approve ?? (async () => false);
    if (opts.initialMessages?.length) this.messages.push(...opts.initialMessages);

    const skills = opts.skills ?? [];

    if (opts.skillDirs?.length) this.tools.add(createDynamicSkillTool(opts.skillDirs));
    else if (skills.length) this.tools.add(createSkillTool(skills));

    if (opts.skillBuffer) this.tools.add(createBufferedSkillTool(opts.skillBuffer));
    else if (opts.userSkillDir) this.tools.add(createSkillAuthoringTool(opts.userSkillDir));
    this.allowedToolNames = opts.allowedToolNames === undefined ? undefined : new Set(opts.allowedToolNames);
    if (this.allowedToolNames) this.tools = new ToolRegistry(this.tools.list().filter(tool => this.allowedToolNames!.has(tool.name)));
    this.system = composeSystemPrompt({
      base: opts.system,
      skills: skills.length ? renderSkillsPrompt(skills) : undefined,
      extra: opts.systemSuffix,
    });
  }

  get toolNames(): string[] {
    return this.tools.list().map((t) => t.name);
  }

  async run(input: string, onEvent: AgentEventHandler, signal?: AbortSignal, control?: RunControl): Promise<RunOutcome> {
    try {
      return await this.turn(input, onEvent, signal, control);
    } finally {

      const left = control?.keepInboxOpen ? [] : control?.inbox?.close() ?? [];
      if (left.length > 0) onEvent({ type: "steer_undelivered", messages: left.map((m) => ({ id: m.id, text: m.text })) });
    }
  }

  private async holdIfPaused(control: RunControl | undefined, signal: AbortSignal | undefined, onEvent: AgentEventHandler): Promise<void> {
    await control?.gate?.checkpoint(
      signal,
      () => onEvent({ type: "paused" }),

      (heldMs) => { if (!signal?.aborted) onEvent({ type: "resumed", heldMs }); },
    );
  }

  private deliverSteers(control: RunControl | undefined, onEvent: AgentEventHandler): void {
    for (const message of control?.inbox?.take() ?? []) {
      this.messages.push({ role: "user", content: [{ type: "text", text: message.text }] });
      onEvent({ type: "steered", id: message.id, text: message.text });
    }
  }

  private async turn(input: string, onEvent: AgentEventHandler, signal: AbortSignal | undefined, control: RunControl | undefined): Promise<RunOutcome> {

    const mark = this.messages.length;

    this.currentTask = input;
    this.messages.push({ role: "user", content: [{ type: "text", text: input }] });

    let harvestEscalation = false;

    let askedSpecialist = false;

    let nudgedAfterThinking = false;
    let completionRepairs = 0;
    let handoffRepairs = 0;

    const repeats = new RepeatedCalls();
    let providerRetries = 0;
    if (this.tier0) {
      const t0 = await this.tier0.call(input);
      if (t0 && !t0.escalate && t0.tool && this.tools.get(t0.tool)) {
        const id = `tier0-${Date.now().toString(36)}`;
        onEvent({ type: "tool_call", id, name: t0.tool, input: t0.args });
        const toolRes = await this.runTool(t0.tool, t0.args, signal, onEvent);
        onEvent({ type: "tool_result", id, name: t0.tool, output: toolRes.output, isError: toolRes.isError ?? false });
        this.messages.push({ role: "assistant", content: [{ type: "tool_use", id, name: t0.tool, input: t0.args }] });
        this.messages.push({
          role: "user",
          content: [{ type: "tool_result", toolUseId: id, content: toolRes.output, isError: toolRes.isError ?? false }],
        });
      } else if (t0?.escalate) {
        harvestEscalation = true;
      }
    }

    for (let step = 1; step <= this.maxSteps; step++) {
      onEvent({ type: "step", step });

      await this.holdIfPaused(control, signal, onEvent);
      if (signal?.aborted) {
        onEvent({ type: "error", message: "Aborted." });
        return { terminal: "aborted", message: "Aborted." };
      }
      this.deliverSteers(control, onEvent);

      if (this.tokenBudget != null) {
        const spent = (this.usage.inputTokens ?? 0) + (this.usage.outputTokens ?? 0);
        if (spent >= this.tokenBudget) {
          const message = `Token budget exhausted (${spent}/${this.tokenBudget}).`;
          onEvent({ type: "error", message });
          return { terminal: "budget_exhausted", message };
        }
      }

      if (this.costBudget) {
        const spent = costOf(this.usage, this.costBudget.pricing);
        const run = this.costBudget.ledger;

        if (spent && (spent.amount >= this.costBudget.limit || run.spent >= run.limit)) {
          const message = run.spent >= run.limit && run.spent > spent.amount
            ? `Cost budget exhausted (${run.spent.toFixed(4)}/${run.limit} ${run.currency} for the whole run, delegated work included).`
            : `Cost budget exhausted (${spent.amount.toFixed(4)}/${this.costBudget.limit} ${this.costBudget.currency}).`;
          onEvent({ type: "error", message });
          return { terminal: "budget_exhausted", message };
        }
      }

      const outgoing = this.messages;

      const specs = this.tools.specs().filter(spec => this.tools.get(spec.name)?.available?.() !== false);
      let offered = specs;
      if (this.preferTools) {
        const order = this.preferTools(this.currentTask, specs.map((spec) => spec.name));
        if (order) {
          offered = applyPreference(specs, order);
          const changed = offered.some((spec, index) => spec.name !== specs[index]?.name);
          if (changed && !this.announcedPreference) {
            this.announcedPreference = true;
            onEvent({
              type: "tool_preference_applied",
              order: offered.map((spec) => spec.name),
              unchangedOrder: specs.map((spec) => spec.name),
            });
          }
        }
      }

      let req: CompletionRequest = {
        model: this.model,
        system: this.system,
        messages: outgoing,
        tools: offered,
        ...(this.temperature != null ? { temperature: this.temperature } : {}),
        ...(this.seed != null ? { seed: this.seed } : {}),
        ...((this.maxTokens != null || this.contextLimit != null) ? { maxTokens: this.maxTokens ?? Math.min(32768, Math.max(1, Math.floor(this.contextLimit! * (1 - COMPACT_AT)))) } : {}),
        ...(this.reasoningEffort ? { reasoningEffort: this.reasoningEffort } : {}),
        ...(this.contextLimit ? { contextWindow: this.contextLimit } : {}),
        ...(this.workingContextTokens ? { workingContextTokens: this.workingContextTokens }
          : this.requestBudget ? { workingContextTokens: this.contextLimit ?? this.requestBudget.limit } : {}),
        ...(signal ? { signal } : {}),
      };

      let result: CompletionResult;
      try {
        if (this.contextLimit != null && !this.provider.managesRequestContext) {
          const fit = fitRequest(req, this.contextLimit - (req.maxTokens ?? 4096) - 256);
          req = fit.request;
          repeats.forgetUnseen(sentWhole(req.messages, this.messages));
          if (fit.context.droppedMessages > 0 && fit.context.droppedMessages !== this.reportedDropped) {
            this.reportedDropped = fit.context.droppedMessages;
            onEvent({ type: "context_compacted", dropped: fit.context.droppedMessages, tokensBefore: fit.context.estimatedBefore, tokensAfter: fit.context.estimatedAfter, limit: this.contextLimit });
          }
        }
        const consume = () => this.consumeStream(req, event => {
          if (event.type === "usage_accounting" && event.accounting.phase === "reserved" && event.accounting.context.visibleToolResults) {
            const visible = new Set(event.accounting.context.visibleToolResults);
            repeats.forgetUnseen(id => visible.has(id));
          }
          onEvent(event);
        });
        for (let requestRetries = 0; ; requestRetries++) {
          await this.holdIfPaused(control, signal, onEvent);
          if (signal?.aborted) return { terminal: "aborted", message: "Request cancelled." };
          const releaseWork = control?.gate?.beginWork();
          try { result = await consume(); break; }
          catch (error) {
            const e = error as { status?: number; code?: string; message?: string; cause?: { code?: string }; headers?: { get?(name: string): string | null } };
            const reason = [e.code, e.cause?.code, e.message].join(" ");

            const accountBlocked = /insufficient[_ -](?:quota|credit|balance)|(?:credit|account) balance.{0,40}(?:low|exhausted|insufficient)|(?:quota|credits?).{0,30}(?:exhausted|depleted)|billing[_ -](?:hard[_ -])?limit|payment required|please recharge/i.test(reason);
            const transient = !accountBlocked && ([408, 429, 500, 502, 503, 504].includes(e.status ?? 0) || /ETIMEDOUT|ECONNRESET|EAI_AGAIN|socket hang up|connection error|timed out/i.test(reason));
            if (!this.retryProviderErrors || requestRetries >= 2 || providerRetries >= 4 || signal?.aborted || !transient || error instanceof TokenBudgetError) throw error;

            const header = e.headers?.get?.("retry-after");
            const requested = header ? (/^\d+(\.\d+)?$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now()) : 0;
            const delayMs = Math.min(30000, Math.max(1000 * 2 ** requestRetries, Number.isFinite(requested) ? requested : 0));
            providerRetries++;
            onEvent({ type: "provider_retry", attempt: providerRetries, reason: "transient_transport", delayMs });
            await retryDelay(delayMs, undefined, { signal });
          } finally { releaseWork?.(); }
        }
      } catch (e) {
        const message = e instanceof TokenBudgetError && this.tokenBudget != null
          ? `Token budget ${this.tokenBudget}: ${(e as Error).message}` : (e as Error).message;

        this.messages.length = mark;

        if (signal?.aborted) {

          return {
            terminal: "aborted",
            message: "Stopped before it finished. What it had already done is kept.",
          };
        }
        onEvent({ type: "error", message });
        return { terminal: e instanceof TokenBudgetError ? "budget_exhausted" : "error", message };
      }

      if (signal?.aborted) {
        this.messages.length = mark;
        return {
          terminal: "aborted",
          message: "Stopped before it finished. What it had already done is kept.",
        };
      }

      const known = new Set(this.tools.list().map((t) => t.name));
      const narrated = recoverNarratedCall(result.content, known);

      const described = narratedCallName(result.content, known);
      if (described) {
        onEvent({ type: "narrated_call_seen", name: described, recovered: this.recoverNarrated && narrated !== undefined });
      }
      if (this.recoverNarrated) {
        if (narrated) {
          const block = asToolUse(narrated, `narrated-${step}`);
          result = { ...result, content: [...result.content, block], stopReason: "tool_use" };
          onEvent({ type: "narrated_call_recovered", name: narrated.name });
        } else if (
          this.askSpecialist &&
          !askedSpecialist &&
          !result.content.some((b) => b.type === "tool_use")
        ) {

          askedSpecialist = true;
          const asked = await this.askSpecialist(input, [...known]).catch(() => null);
          if (asked && known.has(asked.name)) {
            const block = asToolUse(asked, `specialist-${step}`);
            result = { ...result, content: [...result.content, block], stopReason: "tool_use" };
            onEvent({ type: "narrated_call_recovered", name: asked.name });
          }
        }
      }

      const toolUses = result.content.filter((b) => b.type === "tool_use");
      if (harvestEscalation && this.tier0 && step === 1) {
        harvestEscalation = false;
        const first = toolUses[0];
        if (first && first.type === "tool_use") {
          void this.tier0.feedback(input, { tool: first.name, args: first.input });
        }
      }

      if (result.content.length > 0) {
        this.messages.push({ role: "assistant", content: result.content, ...(result.reasoning !== undefined ? { reasoning: result.reasoning } : {}) });
      }
      if (toolUses.length === 0) {
        if (this.finishToolName && result.admittedTools?.includes(this.finishToolName)) {

          if (handoffRepairs++ < 1 && step < this.maxSteps && !signal?.aborted) {
            this.messages.push({ role: "user", content: [{ type: "text", text: `No handoff was recorded. Call the offered ${this.finishToolName} tool now with a concise factual summary and complete or partial status. Prose alone does not submit work. Do not inspect or edit anything else.` }] });
            continue;
          }
          return { terminal: "error", message: "Final handoff was not submitted. Retain observed work as partial for recovery." };
        }

        if ((control?.inbox?.pending ?? 0) > 0) continue;
        if (result.content.length === 0 && (result.reasoning ?? "").trim() !== "" && !nudgedAfterThinking && step < this.maxSteps) {
          nudgedAfterThinking = true;
          this.messages.push({
            role: "user",
            content: [{ type: "text", text: "You finished thinking without answering. Give the answer now, in full, without further deliberation." }],
          });
          continue;
        }
        const unfinished = await this.completionGuard?.();
        if (signal?.aborted) return { terminal: "aborted", message: "Request cancelled during completion verification." };
        if ((control?.inbox?.pending ?? 0) > 0) continue;
        if (unfinished) {
          if (completionRepairs++ < 3 && step < this.maxSteps) {
            this.messages.push({ role: "user", content: [{ type: "text", text: `[Host completion check: recorded work remains unfinished. This is a continuation of the original task within the same budget.]\n${unfinished}\nUse an actual tool call to continue. Text resembling a tool call does not execute it. Preserve completed work; correct a defective verifier with checkRevision rather than changing the user's requirements.` }] });
            continue;
          }
          const message = `Team remains incomplete after bounded recovery: ${unfinished}`;
          onEvent({ type: "error", message });
          return { terminal: "error", message };
        }
        if (!control?.keepInboxOpen) control?.inbox?.close();
        const empty = result.content.length === 0;
        if (empty) {
          onEvent({ type: "error", message: "Model returned an empty response." });
        }
        onEvent({ type: "done", reason: result.stopReason });
        return empty
          ? { terminal: "empty", stopReason: result.stopReason, message: "Model returned an empty response." }
          : { terminal: "done", stopReason: result.stopReason };
      }

      const toolResults: ToolResultBlock[] = [];

      let stopped: string | undefined;
      let submitted = false;
      for (const block of toolUses) {
        if (block.type !== "tool_use") continue;

        if (stopped !== undefined || submitted) {
          toolResults.push({ type: "tool_result", toolUseId: block.id, content: "Not run: the run was stopped before this call.", isError: true });
          continue;
        }

        await this.holdIfPaused(control, signal, onEvent);

        if (signal?.aborted) {
          toolResults.push({ type: "tool_result", toolUseId: block.id, content: "Aborted.", isError: true });
          continue;
        }
        onEvent({ type: "tool_call", id: block.id, name: block.name, input: block.input });
        const toolRes = result.admittedTools && !result.admittedTools.includes(block.name.trim())
          ? { output: `Not executed: this response may only call ${result.admittedTools.join(", ")}. For a final check, use submit_work.check; otherwise submit complete or partial with a factual handoff.`, isError: true }
          : await this.runTool(block.name, block.input, signal, onEvent,
            !!this.finishToolName && result.admittedTools?.length === 1 && result.admittedTools[0] === this.finishToolName, control?.gate);
        if (block.name === this.finishToolName && !toolRes.isError) submitted = true;

        const repeat = repeats.observe(block.name.trim(), block.input, toolRes, {
          id: block.id,

          changesState: this.tools.get(block.name.trim())?.mutating === true,
        });
        const output = repeat.kind === "warn" ? `${toolRes.output}\n\n${repeat.notice}` : toolRes.output;
        if (repeat.kind === "stop") stopped = repeat.message;
        onEvent({
          type: "tool_result",
          id: block.id,
          name: block.name,
          output,
          isError: toolRes.isError,
        });
        toolResults.push({
          type: "tool_result",
          toolUseId: block.id,
          content: output,
          isError: toolRes.isError,
        });
      }
      this.messages.push({ role: "tool", content: toolResults });
      if (submitted && !signal?.aborted) {
        const outcome = this.finishOutcome?.() ?? { terminal: "done" as const, stopReason: "end" as const };
        if (outcome.terminal === "done") onEvent({ type: "done", reason: "end" });
        else onEvent({ type: "error", message: outcome.message ?? "Work remains incomplete." });
        return outcome;
      }

      if (stopped !== undefined) {
        onEvent({ type: "error", message: stopped });
        return { terminal: "error", message: stopped };
      }
    }

    const limit = `Reached step limit (${this.maxSteps}).`;
    onEvent({ type: "error", message: limit });
    return { terminal: "step_limit", message: limit };
  }

  private async consumeStream(
    req: CompletionRequest,
    onEvent: AgentEventHandler,
  ): Promise<CompletionResult> {
    const gen = this.provider.stream(req);
    let usage: Usage = {}, result: CompletionResult | undefined;
    try {
      while (true) {

        const next = await interruptibleProviderStep(gen.next(), req.signal);
        if (next.done) { result = next.value; usage = mergeUsage(usage, result.usage); break; }
        const ev = next.value;
        if (ev.type === "text") onEvent({ type: "assistant_text", text: ev.text });
        else if (ev.type === "reasoning") onEvent({ type: "reasoning", text: ev.text });
        else if (ev.type === "usage") usage = mergeUsage(usage, ev.usage);
        else if (ev.type === "usage_accounting") onEvent(ev);
        else if (ev.type === "error") onEvent({ type: "error", message: ev.message });
      }
      if (result.modelVersion != null) this.modelVersion = result.modelVersion;
      if (result.servedModel != null) this.servedModel = result.servedModel;
      return result;
    } finally {

      if (usage.inputTokens != null) this.usage.inputTokens = (this.usage.inputTokens ?? 0) + usage.inputTokens;
      if (usage.outputTokens != null) this.usage.outputTokens = (this.usage.outputTokens ?? 0) + usage.outputTokens;
      if (this.costBudget) this.costBudget.ledger.charge(usage, this.costBudget.pricing);
      onEvent({ type: "usage", usage });
      const closing = gen.return({ content: [], stopReason: "error" });
      if (req.signal?.aborted) void closing.catch(() => undefined);
      else await closing;
    }
  }

  private async runTool(
    named: string,
    input: Record<string, unknown>,
    signal?: AbortSignal,
    onEvent?: AgentEventHandler,
    finalHandoff = false,
    pauseGate?: RunControl["gate"],
  ): Promise<{ output: string; isError?: boolean }> {

    const name = named.trim();
    if (this.allowedToolNames && !this.allowedToolNames.has(name)) return { output: `Permission denied for tool: ${name}`, isError: true };
    const tool = this.tools.get(name);
    if (!tool) return { output: `Unknown tool: ${name}`, isError: true };
    if (tool.available?.() === false) return { output: `Tool ${name} is unavailable in this phase. Use the last observed result and an offered tool to make progress.`, isError: true };
    const scratch = await this.scratchDirectory();
    const ctx: ToolContext = {
      cwd: this.cwd,
      ...(finalHandoff ? { finalHandoff: true } : {}),
      ...(this.readableRoots ? { readableRoots: this.readableRoots } : {}),
      ...(this.locateItem ? { locateItem: this.locateItem } : {}),
      ...(signal ? { signal } : {}),
      ...(pauseGate ? { pauseGate } : {}),
      ...(scratch ? { scratch } : {}),

      approve: tool.mutating
        ? async (r: ApprovalRequest): Promise<boolean> => {
            try {
              const granted = await this.approve(r);
              onEvent?.({ type: "approval_decided", tool: r.tool, summary: r.summary, granted });
              return granted;
            } catch (error) {
              if (error instanceof ApprovalUnansweredError) {
                onEvent?.({ type: "approval_unanswered", tool: r.tool, summary: r.summary, reason: error.reason });
              }
              throw error;
            }
          }
        : async () => true,
      ...(onEvent ? { onEvent } : {}),

      ...(this.costBudget ? { costLedger: this.costBudget.ledger } : {}),
    };
    let result: ToolResult;
    const releaseWork = name === "delegate_to_agent" ? undefined : pauseGate?.beginWork();

    try {
      result = await Promise.race([
        tool.run(input, ctx).catch((e: unknown) => ({ output: `Tool ${name} threw: ${(e as Error).message}`, isError: true as const })),
        abandonedWith(signal, name),
      ]);
    } catch (e) {
      result = { output: `Tool ${name} threw: ${(e as Error).message}`, isError: true };
    } finally { releaseWork?.(); }
    await this.keep(name, tool, input, result, onEvent);

    for (const file of result.files ?? []) {
      onEvent?.({ type: "tool_file", tool: name, path: file.path, label: file.label, mediaType: file.mediaType, bytes: file.bytes });
    }
    return result;
  }

  private async scratchDirectory(): Promise<string | undefined> {
    if (this.scratch !== undefined) return this.scratch || undefined;
    try {
      this.scratch = await mkdtemp(join(tmpdir(), "imbra-gateway-session-"));
    } catch {
      this.scratch = "";
    }
    return this.scratch || undefined;
  }

  private async keep(
    name: string,
    tool: Tool,
    input: Record<string, unknown>,
    result: { output: string; isError?: boolean },
    onEvent?: AgentEventHandler,
  ): Promise<void> {
    if (!this.artifacts || !worthKeeping(result.output)) return;
    try {
      const a = await this.artifacts.put(
        {
          tool: name,
          basis: basisOfTool(tool),
          callDigest: hashArtifact(JSON.stringify(input)),
          isError: result.isError === true,
        },
        result.output,
      );
      onEvent?.({ type: "tool_artifact", id: a.id, tool: name, basis: a.basis, bytes: a.bytes });
    } catch {

    }
  }
}

function interruptibleProviderStep<T>(step: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return step;
  return new Promise<T>((resolve, reject) => {
    const cancelled = () => reject(new Error("Request cancelled while waiting for the provider."));
    signal.addEventListener("abort", cancelled, { once: true });
    if (signal.aborted) cancelled();
    step.then(value => { signal.removeEventListener("abort", cancelled); resolve(value); }, error => {
      signal.removeEventListener("abort", cancelled); reject(error);
    });
  });
}

export type { AgentEvent };

function sentWhole(outgoing: readonly Message[], kept: readonly Message[]): (id: string) => boolean {
  const returned = new Map<string, string>();
  for (const message of kept) for (const block of message.content) if (block.type === "tool_result") returned.set(block.toolUseId, block.content);
  const whole = new Set<string>();
  for (const message of outgoing) {
    for (const block of message.content) if (block.type === "tool_result" && returned.get(block.toolUseId) === block.content) whole.add(block.toolUseId);
  }
  return (id) => whole.has(id);
}

function abandonedWith(signal: AbortSignal | undefined, name: string): Promise<{ output: string; isError: true }> {
  return new Promise((resolve) => {
    if (!signal) return;
    const done = () => resolve({ output: `Tool ${name} was still running when the run ended, and was abandoned.`, isError: true });
    if (signal.aborted) done();
    else signal.addEventListener("abort", done, { once: true });
  });
}
