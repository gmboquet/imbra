import { COMPACT_AT } from "../agent/session.js";
import { passageLabel, type Passage } from "../agent/recall.js";

export const DEFAULT_PREAMBLE_TOKENS = 4_000;

export interface AssembledBudget {

  window: number;

  preamble: number;

  reserve: number;

  room: number;
}

export const approxTokens = (text: string): number => Math.ceil(text.length / 4);

export function assembledBudget(window: number, preamble: number, compactAt = COMPACT_AT): AssembledBudget {
  const usable = Math.max(0, Math.floor(window));

  const reserve = Math.min(4_096, Math.max(1_024, Math.floor(usable * 0.1)));
  const room = Math.max(0, Math.floor(usable * compactAt) - Math.max(0, Math.floor(preamble)) - reserve);
  return { window: usable, preamble: Math.max(0, Math.floor(preamble)), reserve, room };
}

export function fitPassages(passages: readonly Passage[], budgetTokens: number, receivingModel: string): {
  kept: Passage[];
  dropped: Array<{ label: string; because: string }>;
  tokens: number;
} {
  const kept: Passage[] = [];
  const dropped: Array<{ label: string; because: string }> = [];
  let tokens = 0;
  for (const passage of passages) {
    const cost = approxTokens(passage.text);
    if (tokens + cost <= budgetTokens) {
      kept.push(passage);
      tokens += cost;
    } else {
      dropped.push({ label: passageLabel(passage), because: `Outside the context budget for ${receivingModel} (${budgetTokens} tokens for recalled passages).` });
    }
  }
  return { kept, dropped, tokens };
}
