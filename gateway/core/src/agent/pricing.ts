import type { Usage } from "../types.js";

export interface ModelPricing {

  inputPerMillion: number;

  outputPerMillion: number;

  currency: string;
}

export interface Cost {
  amount: number;
  currency: string;
}

export function costOf(usage: Usage, pricing: ModelPricing | undefined): Cost | undefined {
  if (!pricing) return undefined;
  const input = ((usage.inputTokens ?? 0) / 1_000_000) * pricing.inputPerMillion;
  const output = ((usage.outputTokens ?? 0) / 1_000_000) * pricing.outputPerMillion;
  return {

    amount: Number((input + output).toFixed(6)),
    currency: pricing.currency,
  };
}

export class CostLedger {

  private amount = 0;

  constructor(
    readonly limit: number,
    readonly currency: string,
  ) {}

  charge(usage: Usage, pricing: ModelPricing): void {
    this.amount +=
      ((usage.inputTokens ?? 0) / 1_000_000) * pricing.inputPerMillion +
      ((usage.outputTokens ?? 0) / 1_000_000) * pricing.outputPerMillion;
  }

  get spent(): number {
    return Number(this.amount.toFixed(6));
  }

  get remaining(): number {
    return Math.max(0, Number((this.limit - this.amount).toFixed(6)));
  }
}

export const FREE: ModelPricing = { inputPerMillion: 0, outputPerMillion: 0, currency: "local" };

export function totalCost(costs: readonly (Cost | undefined)[]): Cost | undefined {
  const known = costs.filter((c): c is Cost => c !== undefined && c.currency !== "local");
  if (known.length === 0) return undefined;
  const currencies = new Set(known.map((c) => c.currency));
  if (currencies.size > 1) {

    throw new Error(
      `cannot total costs across ${[...currencies].join(", ")}: no exchange rate is available, and ` +
        `inventing one would put a made-up number where money is read`,
    );
  }
  return {
    amount: Number(known.reduce((n, c) => n + c.amount, 0).toFixed(6)),
    currency: known[0]!.currency,
  };
}

export function renderCost(cost: Cost | undefined, tokens: Usage): string {
  const t = `${tokens.inputTokens ?? 0} in / ${tokens.outputTokens ?? 0} out`;
  if (!cost) return `${t} · not priced`;
  if (cost.currency === "local") return `${t} · local, no cost`;
  return `${t} · ${cost.amount} ${cost.currency}`;
}

export function canEnforceCostBudget(
  model: string,
  pricing: ModelPricing | undefined,
  budgetCurrency: string,
): { ok: true } | { ok: false; why: string } {
  if (!pricing) {
    return {
      ok: false,
      why:
        `no price is declared for "${model}", so a cost budget cannot be enforced against it. Add one ` +
        `to the provider's configuration, or budget in tokens instead.`,
    };
  }
  if (pricing.currency === budgetCurrency) return { ok: true };
  if (pricing.inputPerMillion === 0 && pricing.outputPerMillion === 0) return { ok: true };
  return {
    ok: false,
    why:
      `"${model}" is priced in ${pricing.currency} and the budget is in ${budgetCurrency}. Nothing ` +
      `here converts between them, so the cap could not be checked. Set the budget in ` +
      `${pricing.currency}, price the model in ${budgetCurrency}, or budget in tokens instead.`,
  };
}
