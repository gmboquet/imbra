import type { ProviderConfig } from "../config.js";
import type { Provider } from "../types.js";
import { createAnthropicProvider } from "./anthropic.js";
import { createOpenAIProvider } from "./openai.js";

export function createProvider(cfg: ProviderConfig): Provider {
  switch (cfg.kind) {
    case "anthropic":
      return createAnthropicProvider(cfg);
    case "openai":
      return createOpenAIProvider(cfg);
    default: {
      const _exhaustive: never = cfg.kind;
      throw new Error(`Unknown provider kind: ${String(_exhaustive)}`);
    }
  }
}

export { createAnthropicProvider, createOpenAIProvider };
