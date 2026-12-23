import type { ProviderConfig } from "../config.js";
import type { AdmittedModelConnection, ConnectionService } from "./service.js";
import { ConnectionError } from "./types.js";

export type ModelTarget = { model: string } | { model_connection_id: string; model_connection_revision: number };
export interface AdmittedModelTarget {
  model: string;
  label: string;
  provider: string;
  modelConnection?: AdmittedModelConnection;

  providerConfig: ProviderConfig;
  tools?: boolean;
  imageInput?: boolean;
}

export function readModelTargets(payload: Record<string, unknown>): ModelTarget[] | undefined {
  if (payload.model_targets === undefined) return undefined;
  const invalid = (message: string): never => { throw new ConnectionError(422, "invalid_model_targets", message); };
  if (["model", "route", "model_connection_id", "model_connection_revision"].some(key => payload[key] !== undefined)) {
    invalid("Select multiple explicit models or one model/routing option, not both.");
  }
  const rows = payload.model_targets;
  if (!Array.isArray(rows) || rows.length < 2 || rows.length > 4) invalid("Select between two and four text-chat models.");
  const seen = new Set<string>();
  return (rows as unknown[]).map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) invalid(`Model target ${index + 1} must be an explicit model selection.`);
    const row = raw as Record<string, unknown>;
    let target: ModelTarget, key: string;
    if (Object.keys(row).length === 1 && typeof row.model === "string" && row.model.trim() && !["cheap", "fast", "local-only"].includes(row.model.trim())) {
      target = { model: row.model.trim() }; key = `model:${target.model}`;
    } else if (Object.keys(row).length === 2 && typeof row.model_connection_id === "string" && row.model_connection_id.trim() &&
      Number.isSafeInteger(row.model_connection_revision) && (row.model_connection_revision as number) > 0) {
      target = { model_connection_id: row.model_connection_id.trim(), model_connection_revision: row.model_connection_revision as number };
      key = `connection:${target.model_connection_id}`;
    } else return invalid(`Model target ${index + 1} needs a model name or a connection ID and positive revision; credentials and routing modes are not target fields.`);
    if (seen.has(key)) invalid("Select each model connection or model name only once.");
    seen.add(key); return target;
  });
}

export async function admitModelTargets(
  targets: readonly ModelTarget[],
  service: Pick<ConnectionService, "resolveModel">,
  mustStayLocal: boolean,
  legacy: (model: string) => Promise<AdmittedModelTarget>,
): Promise<AdmittedModelTarget[]> {
  const admitted: AdmittedModelTarget[] = [];
  for (const target of targets) {
    if ("model" in target) {
      const resolved = await legacy(target.model);
      if (mustStayLocal && !resolved.providerConfig.local) throw new ConnectionError(422, "model_locality_denied", "Every selected model must be local for this request.");
      admitted.push(structuredClone(resolved));
    } else {
      const modelConnection = await service.resolveModel({ ...target, ...(mustStayLocal ? { must_stay_local: true } : {}) });
      if (!modelConnection) throw new ConnectionError(422, "invalid_model_targets", "The model connection could not be resolved.");
      admitted.push(structuredClone({ model: modelConnection.snapshot.model!, label: modelConnection.snapshot.label,
        provider: modelConnection.providerConfig.id, providerConfig: modelConnection.providerConfig, modelConnection }));
    }
  }
  return admitted;
}
