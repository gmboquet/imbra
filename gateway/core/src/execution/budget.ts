import { randomUUID } from "node:crypto";
import type { CompletionResult, Provider, TokenAccountingReceipt, Usage } from "../types.js";
import { estimateRequest, fitRequest } from "../agent/request-context.js";

export class TokenBudgetError extends Error {}

export class TokenAllocation {
  readonly id = randomUUID();
  debited = 0;
  reserved = 0;
  active = true;
  constructor(readonly label: string, public limit: number) {}
  get remaining(): number { return Math.max(0, this.limit - this.debited - this.reserved); }
}
export const validTokens = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

export function mergeUsage(prior: Usage, next?: Usage): Usage {
  return { ...(prior.inputTokens != null ? { inputTokens: prior.inputTokens } : {}), ...(prior.outputTokens != null ? { outputTokens: prior.outputTokens } : {}),
    ...(validTokens(next?.inputTokens) ? { inputTokens: Math.max(prior.inputTokens ?? 0, next!.inputTokens!) } : {}),
    ...(validTokens(next?.outputTokens) ? { outputTokens: Math.max(prior.outputTokens ?? 0, next!.outputTokens!) } : {}) };
}

export class SharedTokenBudget {
  readonly id = randomUUID();
  used = 0;
  conservative = 0;
  reserved = 0;
  missingUsage = 0;
  revision = 0;
  private readonly waiters = new Set<() => void>();
  private readonly allocations = new Set<TokenAllocation>();
  readonly allocationEvents: Array<{ action: "allocate" | "extend" | "release"; id: string; label: string; limit: number; debited: number; released: number; added?: number }> = [];
  get unallocated(): number { return Math.max(0, this.remaining - [...this.allocations].filter(a => a.active).reduce((n, a) => n + a.remaining, 0)); }
  private availableFor(account?: TokenAllocation): number {
    return Math.max(0, this.remaining - [...this.allocations].filter(a => a.active && a !== account).reduce((n, a) => n + a.remaining, 0));
  }
  extend(a: TokenAllocation, tokens: number): void {
    if (!this.allocations.has(a) || !a.active || !Number.isSafeInteger(tokens) || tokens <= 0 || tokens > this.unallocated) throw new TokenBudgetError("Invalid phase allowance transfer.");
    a.limit += tokens;
    this.allocationEvents.push({ action: "extend", id: a.id, label: a.label, limit: a.limit, debited: a.debited, released: 0, added: tokens });
  }
  allocate(phases: readonly { label: string; limit: number }[]): TokenAllocation[] {
    if (phases.some(p => !p.label || !Number.isSafeInteger(p.limit) || p.limit <= 0) || phases.reduce((n, p) => n + p.limit, 0) > this.unallocated)
      throw new TokenBudgetError("Phase allocations exceed the unallocated shared allowance.");

    return phases.map(p => {
      const a = new TokenAllocation(p.label, p.limit); this.allocations.add(a);
      this.allocationEvents.push({ action: "allocate", id: a.id, label: a.label, limit: a.limit, debited: 0, released: 0 });
      return a;
    });
  }
  release(a: TokenAllocation): void {
    if (!this.allocations.has(a) || !a.active) return;
    a.active = false;
    this.allocationEvents.push({ action: "release", id: a.id, label: a.label, limit: a.limit, debited: a.debited, released: a.remaining });
    for (const ready of [...this.waiters]) ready();
  }
  private waitForSettlement(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(new Error("Request cancelled while waiting for token allowance."));
    return new Promise((resolve, reject) => {
      const ready = () => { this.waiters.delete(ready); signal?.removeEventListener("abort", abort); resolve(); };
      const abort = () => { this.waiters.delete(ready); reject(new Error("Request cancelled while waiting for token allowance.")); };
      this.waiters.add(ready); signal?.addEventListener("abort", abort, { once: true });
    });
  }
  readonly receipts: TokenAccountingReceipt[] = [];
  get debited(): number { return this.used + this.conservative; }
  get remaining(): number { return Math.max(0, this.limit - this.debited - this.reserved); }
  constructor(readonly limit: number) {
    if (!Number.isSafeInteger(limit) || limit <= 0) throw new Error("Invalid shared token budget.");
  }
  wrap(provider: Provider, sessionLimit = this.limit, allocation?: TokenAllocation, refillUnallocated = false): Provider {
    if (!Number.isSafeInteger(sessionLimit) || sessionLimit <= 0 || sessionLimit > this.limit) throw new Error("Invalid child token budget.");
    if (allocation && (!this.allocations.has(allocation) || !allocation.active)) throw new Error("Invalid phase allocation.");
    const budget = this;
    let sessionDebit = 0, sessionReserved = 0;
    let handoffOnly = false;

    const refill = (): boolean => {
      if (!refillUnallocated || !allocation?.active) return false;
      const tokens = Math.min(4096, budget.unallocated, sessionLimit - allocation.limit);
      if (tokens <= 0) return false;
      budget.extend(allocation, tokens);
      return true;
    };
    return { id: provider.id, defaultModel: provider.defaultModel, managesRequestContext: true,
      async *stream(req) {
        if (req.signal?.aborted) throw new Error("Request cancelled before dispatch.");
        const desired = req.maxTokens ?? 4096;

        const thinking = req.reasoningEffort !== "none";
        const handoffOutput = Math.min(desired, thinking ? 4096 : 2048);
        if (!Number.isSafeInteger(desired) || desired <= 0) throw new Error("Invalid output token limit.");
        let available: number, fitted: ReturnType<typeof fitRequest>, finishing = false;
        const finish = req.tools?.find(t => t.name === "submit_work");
        const finalHint = "Execution allowance is now reserved for your final handoff. Only submit_work is offered. If you need a final shell check, put its command in submit_work.check; do not call bash. Supply status complete only if the assigned scope is complete, with an actual check for testing/recovery. Otherwise submit status partial with what remains. Do not claim unfinished work is complete. Do not repeat inspection or edits.";
        const latestUser = req.messages.findLastIndex(m => m.role === "user");
        const protectedMessages = req.messages.length ? [req.messages[0]!, ...(latestUser > 0 ? [req.messages[latestUser]!] : [])] : [];

        const minimumHandoff = finish ? estimateRequest({ ...req, tools: [finish], messages: protectedMessages, system: [req.system, finalHint].filter(Boolean).join("\n\n") }) + handoffOutput + 512 : 0;
        const finishReserve = finish ? Math.max(minimumHandoff, Math.min(10000, Math.max(3000, Math.floor((allocation?.limit ?? sessionLimit) * 0.2)))) : 0;
        while (true) {
          finishing = false;
          if (req.signal?.aborted) throw new Error("Request cancelled before dispatch.");
          if (allocation && !allocation.active) throw new TokenBudgetError("This phase allocation has been released.");
          available = Math.min(allocation ? Math.min(allocation.remaining, budget.availableFor(allocation)) : budget.unallocated, sessionLimit - sessionDebit - sessionReserved);

          const preferredInput = Math.min(req.workingContextTokens ?? 8192,
            (req.contextWindow ?? 131072) - desired - 256, estimateRequest(req) + 256);
          if (refillUnallocated && available < preferredInput + desired && refill()) continue;
          if (available < 256) {
            if (refill()) continue;
            if (budget.reserved > 0) { await budget.waitForSettlement(req.signal); continue; }
            throw new TokenBudgetError("Token budget exhausted: insufficient unreserved allowance for another request.");
          }
          const remaining = available;
          const prepare = (allowance: number, closing: boolean): ReturnType<typeof fitRequest> => {

            const outputFloor = closing ? handoffOutput : refillUnallocated ? desired : finish ? Math.min(desired, thinking ? 8192 : 4096, Math.max(thinking ? 2048 : 1024, Math.floor((allocation?.limit ?? sessionLimit) / 6))) : 128;
            const hardInputLimit = Math.min((req.contextWindow ?? 131072) - outputFloor - 256, allowance - outputFloor);
            const fullInputLimit = Math.min(req.workingContextTokens ?? 8192, hardInputLimit);

            const inputLimit = closing ? Math.min(fullInputLimit, 6000, allowance - handoffOutput) : fullInputLimit;
            const hint = closing
              ? finalHint
              : `Token allowance remaining for this ${allocation ? `phase (${allocation.label})` : "session"}: ${remaining}${finish ? `; ${finishReserve} tokens are protected for the final handoff` : ""}. Input replay and output both consume this allowance. Keep exploration narrow. Prefer focused file ranges and concise handoffs. Submit work as soon as the assigned scope is complete.`;
            const withHint = { ...req, ...(closing ? { tools: [finish!], requiredTool: finish!.name } : {}), system: [req.system, hint].filter(Boolean).join("\n\n") };
            try { return fitRequest(withHint, inputLimit, true); }
            catch {

              const latestAssistant = req.messages.findLast(m => m.role === "assistant");
              if (!closing && latestAssistant?.reasoning !== undefined) {
                const ceiling = Math.min(hardInputLimit, Math.max(fullInputLimit, 32768));
                for (let expanded = Math.min(ceiling, Math.max(fullInputLimit + 1024, fullInputLimit * 2)); expanded > fullInputLimit;) {
                  try { return fitRequest(withHint, expanded, true); } catch {   }
                  if (expanded === ceiling) break;
                  expanded = Math.min(ceiling, expanded * 2);
                }
              }
              return fitRequest(withHint, fullInputLimit);
            }
          };
          try {
            if (handoffOnly) {
              finishing = true; available = remaining; fitted = prepare(available, true);
            } else {
              available = remaining - finishReserve;
              try {
                fitted = prepare(available, false);
                if (finish && available - fitted.context.estimatedAfter < Math.min(desired, 1024)) throw new TokenBudgetError("Use protected handoff allowance.");
              } catch (error) {
                if (!finish) throw error;
                finishing = true; available = remaining; fitted = prepare(available, true);
              }
            }
            break;
          } catch (error) {
            if (refill()) continue;
            if (budget.reserved > 0) { await budget.waitForSettlement(req.signal); continue; }
            throw new TokenBudgetError((error as Error).message);
          }
        }

        handoffOnly ||= finishing;
        const prompt = fitted.context.estimatedAfter;
        const output = Math.min(finishing ? handoffOutput : desired, available - prompt, (req.contextWindow ?? 131072) - prompt - 256);
        fitted.request = { ...fitted.request, maxTokens: output };
        const reservation = prompt + output;

        budget.reserved += reservation; sessionReserved += reservation;
        if (allocation) allocation.reserved += reservation;
        const requestId = randomUUID();
        let usage: Usage = {}, result: CompletionResult | undefined, failure: unknown, observed = false, settled = false, dispatched = false;
        const receipt = (phase: "reserved" | "settled", chargedTokens = 0): TokenAccountingReceipt => ({
          schema: "imbra.token-accounting/1", ledgerId: budget.id, revision: ++budget.revision, requestId, phase,
          provider: provider.id, model: req.model, ...(result?.servedModel ? { servedModel: result.servedModel } : {}), ...(result?.modelVersion ? { modelVersion: result.modelVersion } : {}),
          dispatched, responseObserved: observed, promptEstimate: prompt, outputReservation: output, reported: { ...usage },
          completeness: phase === "reserved" ? "pending" : usage.inputTokens != null && usage.outputTokens != null ? "complete" : usage.inputTokens != null || usage.outputTokens != null ? "partial" : "missing",
          chargedTokens, reportedTokens: budget.used, conservativeTokens: budget.conservative, debitedTokens: budget.debited,
          reservedTokens: budget.reserved, remainingTokens: budget.remaining, limit: budget.limit, overshootTokens: Math.max(0, budget.debited - budget.limit), missingUsageCalls: budget.missingUsage,
          context: fitted.context, ...(finishing ? { finishing: true } : {}),
          ...(allocation ? { allocation: { id: allocation.id, label: allocation.label, limit: allocation.limit, debitedTokens: allocation.debited, reservedTokens: allocation.reserved, remainingTokens: allocation.remaining } } : {}),
        });
        const settle = (): TokenAccountingReceipt => {
          const reported = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);

          const conservative = dispatched ? (usage.inputTokens == null ? prompt : 0) + (usage.outputTokens == null ? output : 0) : 0;
          if (!settled) {
            settled = true; budget.reserved -= reservation; sessionReserved -= reservation;
            budget.used += reported; budget.conservative += conservative; sessionDebit += reported + conservative;
            if (allocation) { allocation.reserved -= reservation; allocation.debited += reported + conservative; }
            if (dispatched && (usage.inputTokens == null || usage.outputTokens == null)) budget.missingUsage++;
            for (const ready of [...budget.waiters]) ready();
          }
          const r = receipt("settled", reported + conservative); budget.receipts.push(r); return r;
        };
        let gen: ReturnType<Provider["stream"]> | undefined;
        try {
          yield { type: "usage_accounting", accounting: receipt("reserved") };
          try {
            if (req.signal?.aborted) throw new Error("Request cancelled before dispatch.");
            dispatched = true;
            gen = provider.stream(fitted.request);
            while (true) {
              const next = await gen.next();
              if (next.done) { result = next.value; usage = mergeUsage(usage, result.usage); observed ||= !!result.content.length || Object.keys(usage).length > 0; break; }
              if (next.value.type === "usage") usage = mergeUsage(usage, next.value.usage);
              else { if (["text", "reasoning", "tool_use"].includes(next.value.type)) observed = true; yield next.value; }
            }
          } catch (e) { failure = e; }
          const accounting = settle();
          yield { type: "usage", usage };
          yield { type: "usage_accounting", accounting };
          if (failure) throw failure;

          return { ...result!, usage, ...(finishing ? { admittedTools: ["submit_work"] } : {}) };
        } finally {
          if (!settled) settle();
          await gen?.return({ content: [], stopReason: "error" });
        }
      },
    };
  }
}
