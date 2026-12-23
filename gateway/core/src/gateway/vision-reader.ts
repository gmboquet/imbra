import type { AgentConfig } from "../config.js";
import { DescribeError, type DescribeOptions } from "../agent/describe-image.js";

export function readerSpec(
  config: Pick<AgentConfig, "providers">,
  spec: string,
): { provider: AgentConfig["providers"][number]; model: string } | undefined {
  const cut = spec.indexOf(":");
  if (cut <= 0) return undefined;
  const provider = config.providers.find((candidate) => candidate.id === spec.slice(0, cut));
  const model = spec.slice(cut + 1).trim();
  return provider && model !== "" ? { provider, model } : undefined;
}

export function configuredVisionReader(
  config: Pick<AgentConfig, "providers" | "defaultProvider"> & { readers?: AgentConfig["readers"] },
  model?: string,
): DescribeOptions | undefined {
  const wanted = model ?? config.readers?.picture ?? undefined;
  const named = wanted !== undefined ? readerSpec(config, wanted) : undefined;
  const selected = named?.provider ?? (wanted
    ? config.providers.find(provider => provider.defaultModel === wanted) ?? config.providers.find(provider => provider.id === config.defaultProvider)
    : config.providers.find(provider => provider.id === config.defaultProvider));

  if (!selected || (wanted === undefined && selected.local === true)) return undefined;
  if (selected.kind !== "openai") return undefined;
  const name = named?.model ?? wanted ?? selected.defaultModel;
  if (!name?.trim()) throw new DescribeError("the configured vision provider has no model name");
  return { protocol: "openai", provider: selected.id, model: name,
    baseUrl: selected.baseURL ?? "https://api.openai.com/v1", ...(selected.apiKey ? { apiKey: selected.apiKey } : {}), ...(selected.apiKeyEnv ? { apiKeyEnv: selected.apiKeyEnv } : {}) };
}

export function configuredVisionCapability(
  config: Pick<AgentConfig, "providers" | "defaultProvider"> & { readers?: AgentConfig["readers"] },
): { by: string | null; missing: string | null } | undefined {
  try {
    const reader = configuredVisionReader(config);
    if (reader?.apiKeyEnv && !reader.apiKey?.trim()) return { by: null, missing: `vision provider ${reader.provider} needs ${reader.apiKeyEnv}` };
    const how = config.readers?.picture ? "chosen in Settings" : "configured service";
    return reader ? { by: `${reader.model} via ${reader.provider} (${how})`, missing: null } : undefined;
  } catch (error) {
    return { by: null, missing: error instanceof DescribeError ? error.message : "The configured vision service is unavailable." };
  }
}
