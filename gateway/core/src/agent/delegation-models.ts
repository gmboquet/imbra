import { localModelsExtension } from "../gateway/admin-extensions.js";
import { localRuntimeBase, type AgentConfig } from "../config.js";
import { configuredModels, ConnectionService } from "../connections/service.js";
import type { AdmittedModelTarget } from "../connections/model-targets.js";
import { classHeld, type ModelClass } from "./tiers.js";
import type { BuildSessionOptions } from "./factory.js";

export interface DelegationModel extends AdmittedModelTarget {
  id: string;
  modelClass: ModelClass;
}

export async function delegationModels(
  cwd: string, config: AgentConfig, mustStayLocal = false,
  service: Pick<ConnectionService, "list" | "resolveModel"> = new ConnectionService(cwd),
  discover: (base: string) => Promise<readonly { name: string; capabilities: readonly string[] }[]> = localModelsExtension,
): Promise<DelegationModel[]> {
  const models: DelegationModel[] = [];
  for (const provider of config.providers) {
    const base = provider.baseURL?.replace(/\/v1\/?$/, "");
    const isRuntime = provider.local && provider.kind === "openai" && base === localRuntimeBase();
    const served = isRuntime ? await discover(base).catch(() => []) : [];
    const names = new Set([provider.defaultModel, ...served.filter(m => m.capabilities.includes("completion")).map(m => m.name)]);
    for (const name of names) {
      const binding = { ...provider, defaultModel: name };
      const row = configuredModels([binding])[0];
      if (!row || row.credential_status === "missing" || (mustStayLocal && !row.local)) continue;
      const capabilities = served.find(m => m.name === name)?.capabilities;
      if (capabilities?.length && !capabilities.includes("completion")) continue;
      models.push({ id: `${row.source_provider_id}:${row.model}`, label: row.model, model: row.model,
        provider: provider.id, providerConfig: structuredClone(binding),
        ...(capabilities?.length ? { tools: capabilities.includes("tools") } : {}),
        modelClass: classHeld(config, provider.id, row.model) ?? "small" });
    }
  }
  for (const row of (await service.list()).connections) {
    if (!row.enabled || row.category !== "model" || !row.capabilities?.tools ||
        !row.capabilities.input_modalities.includes("text") || !row.capabilities.output_modalities.includes("text") ||
        (mustStayLocal && !row.local)) continue;

    try {
      const admitted = await service.resolveModel({ model_connection_id: row.connection_id,
        model_connection_revision: row.revision, must_stay_local: mustStayLocal });
      if (!admitted) continue;
      models.push({ id: `connection:${row.connection_id}@${row.revision}`, label: row.label,
        model: admitted.providerConfig.defaultModel, provider: admitted.providerConfig.id,
        providerConfig: admitted.providerConfig, modelConnection: admitted, tools: true,
        modelClass: classHeld(config, admitted.providerConfig.id, admitted.providerConfig.defaultModel) ?? "small" });
    } catch {   }
  }
  return models;
}

export function delegateBinding(base: BuildSessionOptions, id?: string): BuildSessionOptions {
  if (!id) return base;
  const selected = base.delegationModels?.find(row => row.id === id);
  if (!selected) throw new Error(`Delegation model is unavailable: ${id}`);
  if (base.mustStayLocal && !selected.providerConfig.local) throw new Error("This delegation must remain on this machine.");
  const { modelConnection: _connection, frozenProvider: _provider, frozenTools: _tools,
    provider: _providerId, model: _model, contextWindow: _window, ...rest } = base;
  return { ...rest, provider: selected.provider, model: selected.model,
    ...(selected.modelConnection ? { modelConnection: selected.modelConnection }
      : { frozenProvider: selected.providerConfig, frozenTools: selected.tools }) };
}
