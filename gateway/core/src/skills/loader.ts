import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, basename, join } from "node:path";
import fg from "fast-glob";
import matter from "gray-matter";
import type { Tool } from "../tools/types.js";
import { err, ok } from "../tools/types.js";
import type { Skill } from "./types.js";

export function defaultSkillDirs(cwd: string): string[] {
  return [
    join(homedir(), ".config", "imbra-gateway", "skills"),
    join(homedir(), ".imbra-gateway", "skills"),
    join(cwd, ".imbra-gateway", "skills"),
  ];
}

export async function discoverSkills(dirs: string[]): Promise<Skill[]> {
  const byName = new Map<string, Skill>();
  for (const root of dirs) {
    let files: string[];
    try {
      files = await fg("**/SKILL.md", { cwd: root, absolute: true, dot: false });
    } catch {
      continue;
    }
    for (const file of files) {
      try {
        const raw = await readFile(file, "utf8");
        const parsed = matter(raw);
        const dir = dirname(file);
        const name = (parsed.data.name as string | undefined)?.trim() || basename(dir);
        const description =
          (parsed.data.description as string | undefined)?.trim() || "(no description)";
        byName.set(name, { name, description, dir, body: parsed.content.trim() });
      } catch {

      }
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function renderSkillsPrompt(skills: Skill[]): string {
  if (skills.length === 0) return "";
  const lines = skills.map((s) => `- ${s.name}: ${s.description}`);
  return [
    "## Available skills",
    "When a task matches one of these, call the `skill` tool with its name to load full instructions before proceeding:",
    ...lines,
  ].join("\n");
}

export function createSkillTool(skills: Skill[]): Tool {
  const byName = new Map(skills.map((s) => [s.name, s]));
  return {
    name: "skill",
    description:
      "Load the full instructions for a named skill. Call this before performing a task " +
      "that matches an available skill's description.",
    parameters: {
      type: "object",
      properties: { name: { type: "string", description: "The skill name to load." } },
      required: ["name"],
    },
    async run(input) {
      const name = typeof input["name"] === "string" ? input["name"] : undefined;
      if (!name) return err("Missing required parameter: name");
      const skill = byName.get(name);
      if (!skill) return err(`Unknown skill "${name}". Available: ${[...byName.keys()].join(", ")}`);
      return ok(
        `# Skill: ${skill.name}\nDirectory: ${skill.dir}\n\n${skill.body}`,
      );
    },
  };
}
