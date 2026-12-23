import type { SkillChoice } from "./skill-completion.js";
import { t } from "./i18n.js";

export interface ManagedAgent {
  agent_id: string; display_name: string; description: string; instructions: string; enabled: boolean;
  revision: number; created_at: string; updated_at: string;
  permissions: { allowed_tools: ("read" | "ls")[]; read_roots: string[] };
}
export interface LibrarySkill {
  skill_id: string; name: string; description: string; instructions: string; enabled: boolean;
  revision: number; created_at: string; updated_at: string;
}
export interface TeamSkillsDirectory { version: 1; agents: ManagedAgent[]; skills: LibrarySkill[]; capabilities: {
  allowed_tools: ("read" | "ls")[]; scope: "workspace_relative_directories";
  automatic_context: false; attachments: false; network: false; writes: false; shell: false; delegation: false;
} }
export type SkillReference = { skill_id: string; revision: number };
export type AgentSave = Omit<ManagedAgent, "revision" | "created_at" | "updated_at"> & { expected_revision: number };
export type SkillSave = Omit<LibrarySkill, "revision" | "created_at" | "updated_at"> & { expected_revision: number };
const object = (v: unknown): Record<string, unknown> => { if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(t("team.directory.invalid")); return v as Record<string, unknown>; };
const strings = (v: unknown): string[] => { if (!Array.isArray(v) || v.some(x => typeof x !== "string") || new Set(v).size !== v.length) throw new Error(t("team.directory.invalidScopes")); return [...v] as string[]; };
const record = (v: unknown, id: "agent_id" | "skill_id", name: "display_name" | "name") => {
  const r = object(v);
  if (![id, name, "description", "instructions", "created_at", "updated_at"].every(k => typeof r[k] === "string")
    || !/^[a-z][a-z0-9_-]{0,63}$/.test(String(r[id])) || !String(r[name]).trim() || !String(r.instructions).trim()
    || !Number.isSafeInteger(r.revision) || Number(r.revision) < 1 || typeof r.enabled !== "boolean") throw new Error(t("team.directory.invalidRecord"));
  return r;
};
export function readTeamSkills(value: unknown): TeamSkillsDirectory | null {
  if (value === undefined || value === null) return null;
  const r = object(value), c = object(r.capabilities);
  if (r.version !== 1 || !Array.isArray(r.agents) || !Array.isArray(r.skills)
    || c.scope !== "workspace_relative_directories" || ["automatic_context", "attachments", "network", "writes", "shell", "delegation"].some(k => c[k] !== false)) throw new Error(t("team.directory.unsupportedVersion"));
  const tools = strings(c.allowed_tools); if (tools.some(tool => !["read", "ls"].includes(tool))) throw new Error(t("team.directory.unsupportedPermissions"));
  const agents = r.agents.map(v => { const a = record(v, "agent_id", "display_name"), p = object(a.permissions);
    if (strings(p.allowed_tools).some(tool => !tools.includes(tool))) throw new Error(t("team.directory.unsupportedToolAccess")); strings(p.read_roots); return a as unknown as ManagedAgent; });
  const skills = r.skills.map(v => { const s = record(v, "skill_id", "name"); if (!/^[a-z][a-z0-9-]{0,63}$/.test(String(s.name))) throw new Error(t("team.directory.invalidSkillName")); return s as unknown as LibrarySkill; });
  if (new Set(agents.map(a => a.agent_id)).size !== agents.length || new Set(skills.map(s => s.skill_id)).size !== skills.length || new Set(skills.map(s => s.name)).size !== skills.length) throw new Error(t("team.directory.duplicateIdentities"));
  return { version: 1, agents, skills, capabilities: c as unknown as TeamSkillsDirectory["capabilities"] };
}
export function skillChoices(directory: TeamSkillsDirectory | null): SkillChoice[] {
  return directory?.skills.map(s => ({ id: s.skill_id, revision: s.revision, name: s.name, slug: s.name, description: s.description, enabled: s.enabled })) ?? [];
}
export function skillReferences(selected: readonly SkillChoice[]): SkillReference[] {
  if (selected.length > 8) throw new Error(t("team.skills.tooMany"));
  return selected.map(s => ({ skill_id: s.id, revision: s.revision }));
}
export function parseSkillReferences(value: unknown): SkillReference[] {
  if (!Array.isArray(value) || value.length > 8) throw new Error(t("team.skills.tooMany"));
  const refs = value.map(v => { const r = object(v); if (typeof r.skill_id !== "string" || !r.skill_id || !Number.isSafeInteger(r.revision) || Number(r.revision) < 1) throw new Error(t("team.skills.invalidReference")); return { skill_id: r.skill_id, revision: Number(r.revision) }; });
  if (new Set(refs.map(s => s.skill_id)).size !== refs.length) throw new Error(t("team.skills.duplicateReference")); return refs;
}
export function suggestedIdentifier(name: string): string { return name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").replace(/^[^a-z]+/, "").slice(0, 64) || ""; }

export interface ConfigurationReceipt {
  runId: string; agent: { id: string; name: string; revision: number; tools: string[]; roots: string[] } | null;
  skills: { id: string; name: string; revision: number }[]; issue?: string;
}
/** Read the immutable submission snapshot, never the editable current directory. */
export function configurationReceipt(value: unknown, runId: string): ConfigurationReceipt | null {
  if (value === undefined || value === null) return null;
  try {
    const v = object(value); if (v.version !== 1 || !Array.isArray(v.skills)) throw new Error();
    const skills = v.skills.map(raw => { const s = record(raw, "skill_id", "name"); return { id: String(s.skill_id), name: String(s.name), revision: Number(s.revision) }; });
    let agent: ConfigurationReceipt["agent"] = null;
    if (v.agent !== null) { const a = record(v.agent, "agent_id", "display_name"), p = object(a.permissions);
      agent = { id: String(a.agent_id), name: String(a.display_name), revision: Number(a.revision), tools: strings(p.allowed_tools), roots: strings(p.read_roots) }; }
    return { runId, agent, skills };
  } catch { return { runId, agent: null, skills: [], issue: "The saved agent and skill configuration could not be read." }; }
}
export function renderConfigurationReceipt(receipt: ConfigurationReceipt): HTMLElement {
  const section = document.createElement("section"), heading = document.createElement("h4"); heading.textContent = t("team.agentAndSkillsUsed"); section.append(heading);
  const line = (text: string) => { const p = document.createElement("p"); p.textContent = text; section.append(p); };
  if (receipt.issue) line(receipt.issue);
  else {
    if (receipt.agent) {
      line(t("team.revision2", { name: receipt.agent.name, id: receipt.agent.id, revision: receipt.agent.revision }));
      line(receipt.agent.tools.length ? t("team.permittedToolsFolders", { join: receipt.agent.tools.join(", "), join2: receipt.agent.roots.join(", ") }) : t("team.noFileOrExternalTool"));
    }
    for (const skill of receipt.skills) line(t("team.revision", { name: skill.name, id: skill.id, revision: skill.revision }));
    line(t("team.theseAreTheVersionsSubmitted"));
  }
  line(t("team.run", { runId: receipt.runId })); return section;
}
