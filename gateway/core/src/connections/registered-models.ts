import { createHash } from "node:crypto";
import { join } from "node:path";
import { readRegistryFile } from "./registry-file.js";

export interface RegisteredModel {
  artifact_id: string; label: string; model: string; path: string; revision: string | null;
  roles: string[]; summary: string; related_artifact_ids: string[];
}
export interface RegisteredModelInventory {
  models: RegisteredModel[];
  state: "ok" | "missing" | "unavailable" | "partial";
  summary: string;
}
const record = (v: unknown): Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
const text = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 4096 && !/[\x00-\x1f\x7f]/.test(v);
const identifier = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const digest = (v: Uint8Array) => createHash("sha256").update(v).digest("hex");
const relative = (v: unknown): v is string => text(v) && !v.startsWith("/") && !v.includes("\\") && v.split("/").every(p => p !== "." && p !== ".." && p !== "");

export async function registeredModelInventory(root: string): Promise<RegisteredModelInventory> {
  let manifest: Buffer;
  try { manifest = await readRegistryFile(root, "MANIFEST.jsonl", 2 * 1024 * 1024); }
  catch (error) { return { models: [], state: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unavailable", summary: (error as NodeJS.ErrnoException).code === "ENOENT" ? "No model-store registry is present at the configured source." : "The model-store registry could not be read safely; it is not reported as an empty store." }; }
  let records: Record<string, unknown>[];
  try { records = manifest.toString("utf8").split(/\r?\n/).filter(Boolean).map(line => record(JSON.parse(line))); }
  catch { return { models: [], state: "unavailable", summary: "The model-store registry contains invalid metadata." }; }
  const candidates = [...new Map(records.filter(r => r.event === "registered" && identifier(r.artifact_id) && relative(r.path)).map(r => [r.artifact_id as string, r])).values()];
  const models = new Map<string, RegisteredModel>();
  let partial = records.some(r => r.event === "registered" && (!identifier(r.artifact_id) || !relative(r.path))), bytes = manifest.byteLength, inspected = 0;
  const deadline = Date.now() + 1000;
  for (const candidate of candidates) {
    if (inspected++ >= 256 || bytes >= 8 * 1024 * 1024 || Date.now() > deadline) { partial = true; break; }
    try {
      const id = candidate.artifact_id as string;
      const buffer = await readRegistryFile(root, `records/${id}.json`, Math.min(512 * 1024, 8 * 1024 * 1024 - bytes)); bytes += buffer.byteLength;
      const registry = record(JSON.parse(buffer.toString("utf8")));
      if (registry.schema !== "mixle.local-artifact/1" || registry.artifact_id !== id || registry.path !== candidate.path || !relative(registry.path) || !Array.isArray(registry.files)) { partial = true; continue; }
      const members = registry.files.map(record).filter(f => f.path === "model.json");
      if (!members.length) continue;
      if (members.length !== 1 || !identifier(members[0]!.sha256) || !Number.isSafeInteger(members[0]!.bytes) || Number(members[0]!.bytes) > 65536 || Number(members[0]!.bytes) < 1) { partial = true; continue; }
      const releasePath = `${registry.path}/model.json`, payload = await readRegistryFile(root, releasePath, 65536); bytes += payload.byteLength;
      if (payload.length !== members[0]!.bytes || digest(payload) !== members[0]!.sha256) { partial = true; continue; }
      const release = record(JSON.parse(payload.toString("utf8")));
      if (release.schema !== "maploom.model-release/1") continue;
      if (!text(release.name) || !text(release.version)) { partial = true; continue; }
      const parentIds: string[] = [], components = record(release.components), parents = Array.isArray(registry.parents) ? registry.parents.map(record) : [];
      const releaseModel: RegisteredModel = { artifact_id: id, label: `${release.name} ${release.version}`, model: release.name,
        path: join(root, releasePath), revision: release.version, roles: ["map_digitization"], related_artifact_ids: parentIds,
        summary: "Registered standalone map-digitization specialist. Its release definition matches the registry. No text-chat execution adapter is connected; registration does not establish scientific promotion." };
      models.set(id, releaseModel);
      for (const [role, raw] of Object.entries(components)) {
        const c = record(raw), parent = parents.find(p => p.artifact_id === c.artifact_id);
        if (!identifier(c.artifact_id) || !text(c.repo_id) || !text(c.revision) || !relative(c.path) || !parent || !identifier(parent.record_sha256)) { partial = true; continue; }
        if (bytes >= 8 * 1024 * 1024 || Date.now() > deadline) { partial = true; break; }
        const parentBuffer = await readRegistryFile(root, `records/${c.artifact_id}.json`, Math.min(512 * 1024, 8 * 1024 * 1024 - bytes)); bytes += parentBuffer.byteLength;
        const held = record(JSON.parse(parentBuffer.toString("utf8"))), metadata = record(held.metadata);
        if (digest(parentBuffer) !== parent.record_sha256 || held.schema !== "mixle.local-artifact/1" || held.artifact_id !== c.artifact_id || held.path !== c.path || metadata.revision !== c.revision) { partial = true; continue; }
        parentIds.push(c.artifact_id);
        models.set(c.artifact_id, { artifact_id: c.artifact_id, label: c.repo_id, model: c.repo_id, path: join(root, c.path), revision: c.revision,
          roles: [`map_digitization_${role}`], related_artifact_ids: [id], summary: `Registered ${release.name} ${role} component with pinned revision and parent-record identity. Model weights and standalone execution are not checked by this directory; no text-chat adapter is connected.` });
      }
    } catch { partial = true; }
  }
  return { models: [...models.values()], state: partial ? "partial" : "ok", summary: `${models.size} registered composite models and components. ${partial ? "Some registry metadata was unavailable or exceeded the bounded read; this is a partial directory." : "Release metadata only; checkpoint history and scientific promotion remain separate."}` };
}
