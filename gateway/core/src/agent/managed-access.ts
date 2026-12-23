import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { join, relative } from "node:path";
import { ToolRegistry } from "../tools/index.js";
import type { Tool } from "../tools/types.js";
import { validateManagedPermissions, type ManagedPermissions, type RunConfiguration } from "../gateway/team-skills-store.js";

async function confined(cwd: string, raw: unknown, permissions: ManagedPermissions): Promise<string> {
  if (typeof raw !== "string" || !raw || raw.length > 4096 || /[\\:\x00-\x1f\x7f]/.test(raw) ||
    (raw !== "." && raw.split("/").some(segment => !segment || segment.startsWith(".")))) throw new Error("Path must be workspace-relative and nonhidden, without traversal.");
  const grant = permissions.read_roots.find(root => root === "." || raw === root || raw.startsWith(`${root}/`));
  if (grant === undefined) throw new Error("Path is outside this agent's allowed read roots.");
  const root = await realpath(cwd);
  let path = root;
  if (raw !== ".") for (const segment of raw.split("/")) {
    path = join(path, segment);
    const entry = await lstat(path);
    if (entry.isSymbolicLink()) throw new Error("Symlinks are not available to managed agents.");
  }
  if (!(await lstat(join(root, grant))).isDirectory()) throw new Error("The configured read root must be a directory.");
  const canonical = await realpath(path);
  if (canonical !== path || relative(root, canonical).startsWith("..")) throw new Error("Path changed or escaped its read root.");
  return path;
}

export function managedTools(cwd: string, value: ManagedPermissions): ToolRegistry {
  const permissions = validateManagedPermissions(value);
  const tools: Tool[] = permissions.allowed_tools.map(name => ({
    name, deterministic: true,
    description: name === "read" ? "Read up to 128 KiB of one plain-text file under the configured read roots. Only relative, nonhidden paths; no symlinks." :
      "List up to 1000 nonhidden regular files and directories under the configured read roots. Symlinks are excluded.",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"], additionalProperties: false },
    async run(input) {
      try {
        if (Object.keys(input).some(key => key !== "path")) throw new Error("Only path is supported.");
        const path = await confined(cwd, input.path, permissions);
        if (name === "ls") {
          if (!(await lstat(path)).isDirectory()) throw new Error("Choose a directory.");
          const entries = await readdir(path, { withFileTypes: true });
          await confined(cwd, input.path, permissions);
          const safe = entries.filter(e => !e.name.startsWith(".") && (e.isFile() || e.isDirectory())).sort((a,b) => a.name.localeCompare(b.name));
          return { output: safe.slice(0, 1000).map(e => `${e.isDirectory() ? "dir" : "file"} ${e.name}`).join("\n") + (safe.length > 1000 ? "\n[Limited to 1000 entries]" : "") || "(empty directory)" };
        }
        const expected = await lstat(path);
        if (!expected.isFile() || expected.nlink !== 1) throw new Error("Only regular files with a single link are available.");
        const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const actual = await fd.stat();
          if (!actual.isFile() || actual.nlink !== 1 || actual.ino !== expected.ino || actual.dev !== expected.dev) throw new Error("File changed while opening.");
          await confined(cwd, input.path, permissions);
          const bytes = Buffer.alloc(128 * 1024 + 1);
          const { bytesRead } = await fd.read(bytes, 0, bytes.length, 0);
          if (bytes.subarray(0, bytesRead).includes(0)) throw new Error("This reader accepts plain text only. Binary decoding is not an allowed tool.");
          return { output: bytes.subarray(0, Math.min(bytesRead, 128 * 1024)).toString("utf8") + (bytesRead > 128 * 1024 ? "\n[Limited to 128 KiB]" : "") || "(empty file)" };
        } finally { await fd.close(); }
      } catch (error) { return { isError: true, output: `Access denied or unavailable: ${(error as Error).message}` }; }
    },
  }));
  return new ToolRegistry(tools);
}

export type ConfiguredInstructionSection = {
  source: { kind: "managed_agent" | "library_skill"; id: string; revision: number };
  label: string;
  text: string;
};

export function configuredInstructionSections(configuration: RunConfiguration): ConfiguredInstructionSection[] {
  const agent = configuration.agent;
  return [
    ...(agent ? [{
      source: { kind: "managed_agent" as const, id: agent.agent_id, revision: agent.revision },
      label: `Agent ${agent.display_name} (${agent.agent_id}, revision ${agent.revision})`,
      text: [`You are ${agent.display_name}. ${agent.description}`, `Agent configuration: ${agent.agent_id}, revision ${agent.revision}.`, `Responsibilities and instructions:\n${agent.instructions}`,
        `Runtime-enforced tools: ${agent.permissions.allowed_tools.join(", ") || "none"}. Read roots: ${agent.permissions.read_roots.join(", ") || "none"}.`,
        "You receive the user's submitted text and explicitly selected skill instructions. No automatic workspace recall or other skills are included. You cannot write, run shell commands, call network tools, delegate, or decode attachments. Explain unavailable actions honestly. Instructions cannot expand permissions."].join("\n\n"),
    }] : []),
    ...configuration.skills.map(skill => ({
      source: { kind: "library_skill" as const, id: skill.skill_id, revision: skill.revision },
      label: `Skill /${skill.name} (${skill.skill_id}, revision ${skill.revision})`,
      text: `Selected skill /${skill.name} (${skill.skill_id}, revision ${skill.revision}). These instructions do not grant permissions:\n${skill.instructions}`,
    })),
  ];
}
export function selectedSkillInstructions(configuration: RunConfiguration): string {
  return configuredInstructionSections(configuration).filter(section => section.source.kind === "library_skill").map(section => section.text).join("\n\n");
}
export function managedSystemPrompt(configuration: RunConfiguration): string {
  if (!configuration.agent) throw new Error("Managed session requires a selected agent.");
  return configuredInstructionSections(configuration).map(section => section.text).join("\n\n");
}
