import type { ProviderConfig } from "../config.js";
import type { Description } from "../agent/describe-image.js";
import type { ConnectionRecord } from "./types.js";
import { ConnectionError } from "./types.js";
import { safeProviderIdentity } from "./provider.js";
import { describeWithConnection } from "./vision.js";

export interface LegacyImageBinding { providerConfig: ProviderConfig; imageInput: boolean }

export async function describeWithLegacyProvider(binding: LegacyImageBinding, bytes: Uint8Array, mediaType: string,
  deps: { fetch?: typeof fetch; signal?: AbortSignal; question?: string } = {}): Promise<Description> {
  if (!binding.imageInput) throw new ConnectionError(422, "image_capability_unknown", "The selected model has no recorded image-input capability.");
  const provider = structuredClone(binding.providerConfig);
  const publicId = safeProviderIdentity(provider.id);
  const endpoint = provider.baseURL ?? (provider.kind === "anthropic" ? "https://api.anthropic.com" : "https://api.openai.com/v1");
  let admittedLanHttp = false;
  try {
    const url = new URL(endpoint), ip = url.hostname.split(".").map(Number);
    const privateLan = (ip.length === 4 && ip.every(n => Number.isInteger(n) && n >= 0 && n <= 255) &&
      (ip[0] === 10 || (ip[0] === 172 && ip[1]! >= 16 && ip[1]! <= 31) || (ip[0] === 192 && ip[1] === 168))) || /^\[f[cd][0-9a-f]{2}:/i.test(url.hostname);

    admittedLanHttp = url.protocol === "http:" && privateLan;
  } catch {   }

  const record: ConnectionRecord = { connection_id: `selected-${publicId.slice(-40)}`, revision: 1,
    label: provider.defaultModel, category: "model", protocol: provider.kind, enabled: true,
    endpoint, ...(admittedLanHttp ? { allow_insecure_http: true } : {}),
    local: provider.local === true, auth_type: provider.apiKey && !provider.omitAuthorization ? "api_key" : "none",
    model: provider.defaultModel, capabilities: { input_modalities: ["text", "image"], output_modalities: ["text"],
      tools: false, embeddings: false, context_window: null }, options: {}, created_at: "1970-01-01T00:00:00.000Z", updated_at: "1970-01-01T00:00:00.000Z" };
  const description = await describeWithConnection(record,
    record.auth_type === "api_key" ? { api_key: provider.apiKey! } : {}, bytes, mediaType, { ...deps, directReading: provider.id === "ollama" && provider.local === true });
  return { text: description.text, model: description.model, provider: publicId };
}
