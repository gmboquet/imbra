import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { listPersonas } from "../agent/personas.js";
import { withDirectoryLock } from "./directory-lock.js";

export class TeamSkillsError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}
export type ManagedPermissions = { allowed_tools: Array<"read" | "ls">; read_roots: string[] }
export type ManagedAgent = {
  agent_id: string; display_name: string; description: string; instructions: string; enabled: boolean;
  permissions: ManagedPermissions; revision: number; created_at: string; updated_at: string;
}
export type LibrarySkill = {
  skill_id: string; name: string; description: string; instructions: string; enabled: boolean;
  revision: number; created_at: string; updated_at: string;
}
export type RunConfiguration = { version: 1; agent: ManagedAgent | null; skills: LibrarySkill[] }
type State = { version: 1; agents: ManagedAgent[]; skills: LibrarySkill[];
  receipts: Record<string, { digest: string; revision: number }> };
export const TEAM_SKILLS_CAPABILITIES = Object.freeze({ allowed_tools: ["read", "ls"],
  scope: "workspace_relative_directories", automatic_context: false, attachments: false,
  network: false, writes: false, shell: false, delegation: false });

function invalid(message: string): never { throw new TeamSkillsError(422, "invalid_team_skills", message); }
function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(`${label} must be an object.`);
  return value as Record<string, unknown>;
}
function exact(value: Record<string, unknown>, fields: readonly string[], label: string): void {
  if (Object.keys(value).some(key => !fields.includes(key))) invalid(`${label} contains unsupported fields.`);
  if (fields.some(key => !Object.hasOwn(value, key))) invalid(`${label} is missing a required field.`);
}
function text(value: unknown, label: string, max: number, empty = false): string {
  if (typeof value !== "string" || value.length > max || (!empty && !value.trim()) || value.includes("\0")) {
    invalid(`${label} must be ${empty ? "" : "nonempty "}text of at most ${max} characters.`);
  }
  return value.trim();
}
function id(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^[a-z][a-z0-9_-]{0,63}$/.test(value)) invalid(`${label} is not a supported ID.`);
  return value;
}
function revision(value: unknown, zero = false): number {
  if (!Number.isSafeInteger(value) || (value as number) < (zero ? 0 : 1)) invalid("Revision must be a positive integer (0 only for creation).");
  return value as number;
}
function enabled(value: unknown): boolean { if (typeof value !== "boolean") invalid("enabled must be a boolean."); return value; }
export function validateManagedPermissions(value: unknown): ManagedPermissions {
  const p = object(value, "permissions"); exact(p, ["allowed_tools", "read_roots"], "permissions");
  if (!Array.isArray(p.allowed_tools) || p.allowed_tools.length > 2 || p.allowed_tools.some(t => t !== "read" && t !== "ls") || new Set(p.allowed_tools).size !== p.allowed_tools.length) {
    invalid("Only the exact read and ls tools are supported, without duplicates. Writes, shell, network and delegation are unavailable.");
  }
  if (!Array.isArray(p.read_roots) || p.read_roots.length > 32 || p.read_roots.some(r => typeof r !== "string" || r.length > 512 ||
      (r !== "." && (!r || r.split("/").some(s => !s || s.startsWith(".") || s.includes("\\") || s.includes(":")) || /[\x00-\x1f\x7f]/.test(r)))) ||
      new Set(p.read_roots).size !== p.read_roots.length) invalid("read_roots must contain unique workspace-relative nonhidden directories, or '.' for the workspace.");
  if (p.allowed_tools.length && !p.read_roots.length) invalid("Choose at least one read root before enabling file tools.");
  return { allowed_tools: [...p.allowed_tools] as ManagedPermissions["allowed_tools"], read_roots: [...p.read_roots] as string[] };
}
function agentFields(p: Record<string, unknown>): Omit<ManagedAgent, "revision" | "created_at" | "updated_at"> {
  const agent_id = id(p.agent_id, "agent_id");
  if (["cheap", "fast"].includes(agent_id) || listPersonas().some(persona => persona.name === agent_id)) invalid("A managed agent cannot shadow a built-in persona ID.");
  return { agent_id, display_name: text(p.display_name, "display_name", 120), description: text(p.description, "description", 2000, true),
    instructions: text(p.instructions, "instructions", 32000), enabled: enabled(p.enabled), permissions: validateManagedPermissions(p.permissions) };
}
function skillFields(p: Record<string, unknown>): Omit<LibrarySkill, "revision" | "created_at" | "updated_at"> {
  const name = text(p.name, "name", 64);
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(name)) invalid("Skill name must use lowercase letters, numbers and hyphens, starting with a letter.");
  return { skill_id: id(p.skill_id, "skill_id"), name, description: text(p.description, "description", 2000, true),
    instructions: text(p.instructions, "instructions", 32000), enabled: enabled(p.enabled) };
}
const AGENT_FIELDS = ["agent_id", "display_name", "description", "instructions", "enabled", "permissions"];
const SKILL_FIELDS = ["skill_id", "name", "description", "instructions", "enabled"];

export class TeamSkillsStore {
  constructor(public readonly path: string) {}
  private async load(): Promise<State> {
    try {
      const raw = JSON.parse(await readFile(this.path, "utf8"));
      const s = object(raw, "registry"); exact(s, ["version", "agents", "skills", "receipts"], "registry");
      if (s.version !== 1 || !Array.isArray(s.agents) || !Array.isArray(s.skills)) invalid("Unsupported registry format.");
      for (const [rows, fields, validate] of [[s.agents, AGENT_FIELDS, agentFields], [s.skills, SKILL_FIELDS, skillFields]] as const) {
        for (const raw of rows) {
          const row = object(raw, "record"); exact(row, [...fields, "revision", "created_at", "updated_at"], "record");
          validate(row); revision(row.revision);
          for (const key of ["created_at", "updated_at"]) if (typeof row[key] !== "string" || !Number.isFinite(Date.parse(row[key] as string))) invalid("Invalid stored date.");
        }
      }
      if (new Set(s.agents.map(a => a.agent_id)).size !== s.agents.length || new Set(s.skills.map(a => a.skill_id)).size !== s.skills.length ||
        new Set(s.skills.map(a => a.name)).size !== s.skills.length) invalid("Duplicate stored identity.");
      for (const entry of Object.values(object(s.receipts, "receipts"))) {
        const r = object(entry, "receipt"); exact(r, ["digest", "revision"], "receipt");
        if (typeof r.digest !== "string" || !/^[a-f0-9]{64}$/.test(r.digest)) invalid("Invalid stored receipt."); revision(r.revision);
      }
      return raw as State;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, agents: [], skills: [], receipts: {} };
      throw new TeamSkillsError(503, "team_skills_unavailable", "Team and skills storage could not be read. No unrestricted fallback was used.");
    }
  }
  async read() { const s = await this.load(); return { version: 1 as const, agents: s.agents, skills: s.skills, capabilities: TEAM_SKILLS_CAPABILITIES }; }
  async save(kind: "agent" | "skill", payload: unknown, idempotencyKey: string): Promise<number> {
    const p = object(payload, kind); exact(p, [...(kind === "agent" ? AGENT_FIELDS : SKILL_FIELDS), "expected_revision"], kind);
    const expected = revision(p.expected_revision, true);
    const fields = kind === "agent" ? agentFields(p) : skillFields(p);
    const key = createHash("sha256").update(idempotencyKey).digest("hex");
    const digest = createHash("sha256").update(JSON.stringify({ kind, fields, expected })).digest("hex");
    try {
      return await withDirectoryLock(`${this.path}.lock`, async () => {
        const s = await this.load();
        const prior = s.receipts[key];
        if (prior) {
          if (prior.digest !== digest) throw new TeamSkillsError(409, "idempotency_conflict", "This command key was already used for different settings.");
          return prior.revision;
        }
        const rows = kind === "agent" ? s.agents : s.skills;
        const identity = kind === "agent" ? "agent_id" : "skill_id";
        const target = rows.find(row => (row as unknown as Record<string, unknown>)[identity] === p[identity]);
        if ((target?.revision ?? 0) !== expected) throw new TeamSkillsError(409, `stale_${kind}_revision`, "These settings changed. Refresh and review the current version before saving.");
        if (kind === "skill" && s.skills.some(row => row.name === (fields as LibrarySkill).name && row.skill_id !== p.skill_id)) throw new TeamSkillsError(409, "duplicate_skill_name", "Another skill already uses this slash name.");
        const at = new Date().toISOString();
        const record = { ...fields, revision: expected + 1, created_at: target?.created_at ?? at, updated_at: at };
        if (kind === "agent") s.agents = [...s.agents.filter(row => row.agent_id !== p.agent_id), record as ManagedAgent];
        else s.skills = [...s.skills.filter(row => row.skill_id !== p.skill_id), record as LibrarySkill];
        s.receipts[key] = { digest, revision: record.revision };
        await mkdir(dirname(this.path), { recursive: true });
        const temp = `${this.path}.${randomUUID()}.tmp`;
        try {
          const fd = await open(temp, "wx", 0o600);
          try { await fd.writeFile(JSON.stringify(s)); await fd.sync(); } finally { await fd.close(); }
          await rename(temp, this.path);
          const dir = await open(dirname(this.path), "r"); try { await dir.sync(); } finally { await dir.close(); }
        } finally { await rm(temp, { force: true }); }
        return record.revision;
      }, 1500);
    } catch (error) {
      if (error instanceof TeamSkillsError) throw error;
      throw new TeamSkillsError(503, "team_skills_unavailable", "Team and skills settings could not be saved. Refresh before retrying.");
    }
  }

  async remove(kind: "agent" | "skill", payload: unknown, idempotencyKey: string): Promise<number> {
    const p = object(payload, kind);
    const identity = kind === "agent" ? "agent_id" : "skill_id";
    exact(p, [identity, "expected_revision"], kind);
    const target_id = id(p[identity], identity);
    const expected = revision(p.expected_revision);
    const key = createHash("sha256").update(idempotencyKey).digest("hex");
    const digest = createHash("sha256").update(JSON.stringify({ kind, removed: target_id, expected })).digest("hex");
    try {
      return await withDirectoryLock(`${this.path}.lock`, async () => {
        const s = await this.load();
        const prior = s.receipts[key];
        if (prior) {
          if (prior.digest !== digest) throw new TeamSkillsError(409, "idempotency_conflict", "This command key was already used for different settings.");
          return prior.revision;
        }
        const rows = kind === "agent" ? s.agents : s.skills;
        const target = rows.find(row => (row as unknown as Record<string, unknown>)[identity] === target_id);
        if (!target) throw new TeamSkillsError(404, `unknown_${kind}`, `No ${kind} with that id is saved here; it may already have been removed.`);
        if (target.revision !== expected) throw new TeamSkillsError(409, `stale_${kind}_revision`, "These settings changed. Refresh and review the current version before removing.");
        if (kind === "agent") s.agents = s.agents.filter(row => row.agent_id !== target_id);
        else s.skills = s.skills.filter(row => row.skill_id !== target_id);
        s.receipts[key] = { digest, revision: target.revision };
        await mkdir(dirname(this.path), { recursive: true });
        const temp = `${this.path}.${randomUUID()}.tmp`;
        try {
          const fd = await open(temp, "wx", 0o600);
          try { await fd.writeFile(JSON.stringify(s)); await fd.sync(); } finally { await fd.close(); }
          await rename(temp, this.path);
          const dir = await open(dirname(this.path), "r"); try { await dir.sync(); } finally { await dir.close(); }
        } finally { await rm(temp, { force: true }); }
        return target.revision;
      }, 1500);
    } catch (error) {
      if (error instanceof TeamSkillsError) throw error;
      throw new TeamSkillsError(503, "team_skills_unavailable", "Team and skills settings could not be changed. Refresh before retrying.");
    }
  }

  async resolve(payload: Record<string, unknown>): Promise<RunConfiguration | undefined> {
    if (payload.agent_id === undefined && payload.agent_revision === undefined && payload.skills === undefined) return undefined;
    let agentId: string | undefined;
    let agentRevision: number | undefined;
    if (payload.agent_id !== undefined || payload.agent_revision !== undefined) { agentId = id(payload.agent_id, "agent_id"); agentRevision = revision(payload.agent_revision); }
    const selected = payload.skills === undefined ? [] : payload.skills;
    if (!Array.isArray(selected) || selected.length > 8) invalid("skills must be an array of up to 8 selections.");
    const ids = selected.map(raw => { const item = object(raw, "skill selection"); exact(item, ["skill_id", "revision"], "skill selection"); return { skill_id: id(item.skill_id, "skill_id"), revision: revision(item.revision) }; });
    if (new Set(ids.map(s => s.skill_id)).size !== ids.length) invalid("A skill may only be selected once.");
    const state = await this.load();
    const agent = agentId ? state.agents.find(a => a.agent_id === agentId) : undefined;
    if (agentId && !agent) throw new TeamSkillsError(404, "agent_not_found", "The selected agent no longer exists.");
    if (agent && agent.revision !== agentRevision) throw new TeamSkillsError(409, "stale_agent_revision", "The selected agent changed. Refresh and review its permissions before sending.");
    if (agent && !agent.enabled) throw new TeamSkillsError(409, "agent_disabled", "The selected agent is disabled.");
    const skills = ids.map(item => {
      const skill = state.skills.find(s => s.skill_id === item.skill_id);
      if (!skill) throw new TeamSkillsError(404, "skill_not_found", "A selected skill no longer exists.");
      if (skill.revision !== item.revision) throw new TeamSkillsError(409, "stale_skill_revision", "A selected skill changed. Refresh and review its instructions before sending.");
      if (!skill.enabled) throw new TeamSkillsError(409, "skill_disabled", "A selected skill is disabled.");
      return skill;
    });
    return { version: 1, agent: agent ?? null, skills };
  }
}
