export const EXECUTION_PROTOCOL = "imbra.execution/1";
export type ExecutionKind = "native" | "container" | "vm" | "cloud" | "host";
export interface ExecutionProfile { id: string; label: string; kind: ExecutionKind; revision: string; available: boolean; reason: string }
export interface ExecutionCatalog { protocol: string; default_profile: string; working_directory?: boolean; automatic_host_approval?: boolean; live_approval?: boolean; profiles: ExecutionProfile[] }
export interface ExecutionRequest { protocol: string; profile: string; revision: string; approval: "manual" | "auto"; working_directory?: string }
export function readExecutionCatalog(raw: unknown): ExecutionCatalog | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  if (value["protocol"] !== EXECUTION_PROTOCOL || typeof value["default_profile"] !== "string" || !Array.isArray(value["profiles"])) return null;
  const seen = new Set<string>();
  const profiles: ExecutionProfile[] = [];
  for (const row of value["profiles"]) {
    if (!row || typeof row !== "object") return null;
    const p = row as Record<string, unknown>;
    if (typeof p["id"] !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/.test(p["id"]) || seen.has(p["id"]) || typeof p["label"] !== "string" || typeof p["revision"] !== "string" ||
      typeof p["available"] !== "boolean" || typeof p["reason"] !== "string" || !["native", "container", "vm", "cloud", "host"].includes(String(p["kind"]))) return null;
    seen.add(p["id"]); profiles.push(row as ExecutionProfile);
  }
  if (!seen.has(value["default_profile"])) return null;
  return { protocol: EXECUTION_PROTOCOL, default_profile: value["default_profile"], working_directory: value["working_directory"] === true, automatic_host_approval: value["automatic_host_approval"] === true, live_approval: value["live_approval"] === true, profiles };
}
export function executionRequest(catalog: ExecutionCatalog | null, savedDefault: string, override: string | null, approval: string, folder?: string | null): ExecutionRequest {
  if (!catalog) throw new Error("The runtime has not supplied execution environments. Connect to an updated runtime before sending.");
  const id = override ?? (savedDefault || catalog.default_profile);
  const selected = catalog.profiles.find(p => p.id === id);
  if (!selected) throw new Error("This execution environment is no longer configured. Choose another environment.");
  if (!selected.available) throw new Error(`${selected.label}: ${selected.reason}`);
  if (folder) {
    if (!catalog.working_directory) throw new Error("This runtime does not support working folders. Update it before sending.");
    if (selected.kind !== "host") throw new Error("This chat has a working folder. Choose Computer access or remove the folder before using a sandbox.");
    if (typeof folder !== "string" || !folder.startsWith("/") || folder.includes("\0") || folder.length > 4096) throw new Error("Choose a valid working folder.");
  }
  return { protocol: EXECUTION_PROTOCOL, profile: selected.id, revision: selected.revision, approval: approval === "manual" ? "manual" : "auto", ...(folder ? { working_directory: folder } : {}) };
}
/** Resolve once, then send this exact snapshot even if Settings change while the request is pending. */
export function requestFromForm(raw: FormDataEntryValue | null, catalog: ExecutionCatalog | null, savedDefault: string, approval: string): ExecutionRequest {
  if (raw === null) return executionRequest(catalog, savedDefault, null, approval);
  const value: unknown = JSON.parse(String(raw));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid execution selection.");
  const p = value as Record<string, unknown>;
  if (p["protocol"] !== EXECUTION_PROTOCOL || typeof p["profile"] !== "string" || typeof p["revision"] !== "string" || (p["approval"] !== "manual" && p["approval"] !== "auto") ||
    Object.keys(p).some(k => !["protocol", "profile", "revision", "approval", "working_directory"].includes(k))) throw new Error("Invalid execution selection.");
  if (p["working_directory"] !== undefined && (typeof p["working_directory"] !== "string" || !p["working_directory"].startsWith("/") || p["working_directory"].includes("\0") || p["working_directory"].length > 4096)) throw new Error("Invalid working folder.");
  const current = executionRequest(catalog, savedDefault, p["profile"], p["approval"], p["working_directory"]);
  if (current.revision !== p["revision"]) throw new Error("The execution environment changed. Review the selection and send again.");
  return current;
}
