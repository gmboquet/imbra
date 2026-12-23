import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { createHash } from "node:crypto";

export const EXECUTION_PROTOCOL = "imbra.execution/1";
export type EnvironmentKind = "native" | "container" | "vm" | "cloud" | "host";
export interface ExecutionProfile {
  id: string;
  label: string;
  kind: EnvironmentKind;
  engine?: "docker" | "podman" | "apptainer" | "ssh" | "bridge";
  image?: string;
  host?: string;
  remoteRoot?: string;
  runner?: string[];
  python?: string;
  network?: boolean;
  memoryMB?: number;
  cpus?: number;
  timeoutSeconds?: number;

  jobTimeoutSeconds?: number;
}
export interface ExecutionSelection {
  profile: ExecutionProfile;
  revision: string;
  approval: "manual" | "auto";

  workingDirectory?: string;
}
export interface ExecutionCatalog {
  protocol: typeof EXECUTION_PROTOCOL;
  default_profile: string;
  working_directory?: boolean;
  automatic_host_approval?: boolean;
  live_approval?: boolean;
  profiles: Array<{ id: string; label: string; kind: EnvironmentKind; available: boolean; reason: string; revision: string }>;
}
export function executable(name: string): boolean {
  const runnable = (path: string): boolean => { try { accessSync(path, constants.X_OK); return true; } catch { return false; } };
  return isAbsolute(name) ? runnable(name) : (process.env.PATH ?? "").split(delimiter).some(p => runnable(join(p, name)));
}
export function profileRevision(profile: ExecutionProfile): string {
  return createHash("sha256").update(JSON.stringify(profile)).digest("hex");
}

export function executionProfiles(file = process.env.IMBRA_GATEWAY_EXECUTION_CONFIG ?? join(homedir(), ".config", "imbra-gateway", "execution.json")):
  { defaultProfile: string; profiles: ExecutionProfile[] } {
  const base: ExecutionProfile[] = [
    { id: "native", label: "Native sandbox", kind: "native" },
    { id: "development", label: "Development sandbox (network enabled)", kind: "native", network: true,
      timeoutSeconds: 120, jobTimeoutSeconds: 600,
      ...(process.platform === "darwin" && existsSync("/opt/homebrew/opt/python@3.12/bin/python3.12") ? { python: "/opt/homebrew/opt/python@3.12/bin/python3.12" } : {}) },
    { id: "container", label: "Container", kind: "container", engine: "docker", image: "python:3.12-slim" },
    { id: "vm", label: "Virtual machine", kind: "vm", engine: "ssh" },
    { id: "cloud", label: "Cloud sandbox", kind: "cloud", engine: "bridge" },
    { id: "host", label: "Computer access", kind: "host" },
  ];
  if (!existsSync(file)) return { defaultProfile: "native", profiles: base };
  const config: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("Invalid execution configuration.");
  const value = config as Record<string, unknown>;
  if (!Array.isArray(value.profiles)) throw new Error("Execution configuration must contain profiles.");
  const used = new Set<string>();
  for (const raw of value.profiles) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid execution profile.");
    const p = raw as ExecutionProfile;
    if (typeof p.id !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/.test(p.id) || used.has(p.id) || typeof p.label !== "string" || !p.label.trim() || p.label.length > 100 ||
        !["native", "container", "vm", "cloud", "host"].includes(p.kind)) throw new Error("Invalid or duplicate execution profile identity.");
    used.add(p.id);
    if (p.engine !== undefined && !["docker", "podman", "apptainer", "ssh", "bridge"].includes(p.engine)) throw new Error("Unknown execution engine.");
    if (p.runner !== undefined && (!Array.isArray(p.runner) || p.runner.length === 0 || p.runner.some(x => typeof x !== "string" || x.includes("\0")) || !isAbsolute(p.runner[0]!))) throw new Error("Sandbox bridge requires an absolute executable and argv array.");
    for (const key of ["image", "host", "remoteRoot", "python"] as const) if (p[key] !== undefined && (typeof p[key] !== "string" || !p[key] || p[key]!.includes("\0"))) throw new Error(`Invalid execution ${key}.`);
    if (p.network !== undefined && typeof p.network !== "boolean") throw new Error("Execution network must be boolean.");
    for (const key of ["memoryMB", "cpus", "timeoutSeconds", "jobTimeoutSeconds"] as const) if (p[key] !== undefined && (!Number.isFinite(p[key]) || p[key]! <= 0)) throw new Error(`Invalid execution ${key}.`);
    if (p.jobTimeoutSeconds !== undefined && (!Number.isSafeInteger(p.jobTimeoutSeconds) || p.jobTimeoutSeconds > 3600)) throw new Error("Job timeout must be 1–3600 seconds.");
    if (p.kind === "host" && p.engine !== undefined) throw new Error("Host profiles cannot declare a sandbox engine.");
    if (p.kind === "container" && !["docker", "podman", "apptainer", "bridge"].includes(p.engine ?? "")) throw new Error("Container profile needs a container engine.");
    if ((p.kind === "vm" || p.kind === "cloud") && !["ssh", "bridge"].includes(p.engine ?? "")) throw new Error("VM/cloud profile needs SSH or a sandbox bridge.");
    if (p.kind === "native" && p.engine !== undefined && p.engine !== "bridge") throw new Error("Native profile can only override its launcher with a bridge.");
    const index = base.findIndex(row => row.id === p.id);
    if (index >= 0) base[index] = { ...p }; else base.push({ ...p });
  }
  const defaultProfile = value.default_profile ?? "native";
  if (typeof defaultProfile !== "string" || !base.some(p => p.id === defaultProfile)) throw new Error("Execution default names an unknown profile.");
  return { defaultProfile, profiles: base };
}

export function availability(p: ExecutionProfile): { available: boolean; reason: string } {
  let reason = "";
  if (p.kind === "host") return { available: true, reason: "Runs on this computer; existing action approvals apply." };
  if (p.engine === "bridge") {
    if (!p.runner?.length || !executable(p.runner[0]!)) reason = "Configure an installed sandbox bridge in execution.json.";
  } else if (p.engine === "ssh") {
    if (!p.host || !/^[A-Za-z0-9_][A-Za-z0-9_.@-]*$/.test(p.host) || !p.remoteRoot?.startsWith("/")) reason = "Configure a dedicated VM SSH destination and absolute remoteRoot.";
    else if (!executable("ssh")) reason = "SSH is not installed.";
  } else if (p.kind === "container") {
    if (!p.image || !p.engine || !executable(p.engine)) reason = `Install ${p.engine ?? "a container engine"} and configure its image.`;
  } else if (p.kind === "native") {
    if (process.platform === "darwin" ? !executable("/usr/bin/sandbox-exec") : process.platform === "linux" ? !executable("bwrap") : true)
      reason = "Native isolation is unavailable on this host. Configure an OS sandbox bridge or choose another environment.";
  } else reason = "No execution engine is configured.";
  if (!reason && p.kind === "native" && p.engine !== "bridge" && !executable(p.python ?? "python3")) reason = "Python is required for the isolated tool worker.";
  return { available: !reason, reason: reason || "Configured; the runtime verifies startup before tool use." };
}
export function executionCatalog(config = executionProfiles()): ExecutionCatalog {
  return { protocol: EXECUTION_PROTOCOL, default_profile: config.defaultProfile, working_directory: true, automatic_host_approval: true, live_approval: true,
    profiles: config.profiles.map(p => ({ id: p.id, label: p.label, kind: p.kind, ...availability(p), revision: profileRevision(p) })) };
}

export function admitExecution(raw: unknown, config = executionProfiles()): ExecutionSelection {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Choose an execution environment for this question.");
  const request = raw as Record<string, unknown>;
  if (request.protocol !== EXECUTION_PROTOCOL || Object.keys(request).some(k => !["protocol", "profile", "revision", "approval", "working_directory"].includes(k))) throw new Error("Unsupported execution request.");
  const profile = config.profiles.find(p => p.id === request.profile);
  if (!profile) throw new Error("The selected execution environment no longer exists.");
  const revision = profileRevision(profile);
  if (request.revision !== revision) throw new Error("The execution environment changed. Refresh it before sending.");
  if (request.approval !== "manual" && request.approval !== "auto") throw new Error("Invalid execution approval policy.");
  const status = availability(profile);
  if (!status.available) throw new Error(status.reason);
  let workingDirectory: string | undefined;
  if (request.working_directory !== undefined) {
    const folder = request.working_directory;
    if (profile.kind !== "host") throw new Error("Working on original files requires Computer access. Remove the folder to use a sandbox.");
    if (typeof folder !== "string" || !isAbsolute(folder) || folder.length > 4096 || folder.includes("\0")) throw new Error("Choose an absolute working folder.");
    try {
      workingDirectory = realpathSync(folder);
      if (!statSync(workingDirectory).isDirectory()) throw new Error("not a folder");
      accessSync(workingDirectory, constants.R_OK | constants.X_OK);
    } catch { throw new Error("The working folder is unavailable. Reconnect its disk or choose another folder."); }
  }
  return { profile: structuredClone(profile), revision, approval: request.approval, ...(workingDirectory ? { workingDirectory } : {}) };
}
