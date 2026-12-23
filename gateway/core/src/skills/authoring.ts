import { mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Tool } from "../tools/types.js";
import { err, ok } from "../tools/types.js";
import { discoverSkills } from "./loader.js";

export function skillSlug(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

function str(input: Record<string, unknown>, key: string): string | undefined {
  const v = input[key];
  return typeof v === "string" ? v : undefined;
}

export async function writeSkill(
  rootDir: string,
  name: string,
  description: string,
  body: string,
): Promise<string> {
  const slug = skillSlug(name);
  const dir = join(rootDir, slug);
  const file = join(dir, "SKILL.md");
  const safeDesc = description.replace(/\n/g, " ").trim();
  const content = `---\nname: ${slug}\ndescription: ${safeDesc}\n---\n\n${body.trim()}\n`;
  await mkdir(dir, { recursive: true });
  await writeFile(file, content, "utf8");
  return file;
}

export function createBufferedSkillTool(buffer: { skills: Array<{ name: string; description: string; body: string }> }): Tool {
  return {
    name: "create_skill",
    description:
      "Draft a new reusable skill so this kind of task can be done again later. Provide a short name, a " +
      "one-line description of WHEN to use it, and the full instruction body (markdown). It is saved only " +
      "if the runtime verifies your work.",
    mutating: true,
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Short skill name (kebab-case)." },
        description: { type: "string", description: "One line: when to use this skill." },
        body: { type: "string", description: "The instructions to follow when the skill is loaded." },
      },
      required: ["name", "description", "body"],
    },
    async run(input) {
      const name = str(input, "name");
      const description = str(input, "description");
      const body = str(input, "body");
      if (!name || !description || !body) return err("Missing required parameters: name, description, body");
      const slug = skillSlug(name);
      if (!slug) return err("Invalid skill name.");
      buffer.skills.push({ name: slug, description, body });
      return ok(`Drafted skill "${slug}". It will be saved if this piece verifies.`);
    },
  };
}

export function createSkillAuthoringTool(targetDir: string): Tool {
  return {
    name: "create_skill",
    description:
      "Author a new reusable skill so you can perform this kind of task again later. Provide a short " +
      "name, a one-line description of WHEN to use it, and the full instruction body (markdown).",
    mutating: true,
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Short skill name (kebab-case)." },
        description: { type: "string", description: "One line: when to use this skill." },
        body: { type: "string", description: "The instructions to follow when the skill is loaded." },
        overwrite: { type: "boolean", description: "Overwrite if the skill already exists." },
      },
      required: ["name", "description", "body"],
    },
    async run(input, ctx) {
      const name = str(input, "name");
      const description = str(input, "description");
      const body = str(input, "body");
      if (!name || !description || !body) {
        return err("Missing required parameters: name, description, body");
      }
      const slug = skillSlug(name);
      if (!slug) return err("Invalid skill name.");
      const file = join(targetDir, slug, "SKILL.md");
      if (existsSync(file) && input["overwrite"] !== true) {
        return err(`Skill "${slug}" already exists. Pass overwrite=true to replace it.`);
      }
      const approved = await ctx.approve({
        tool: "create_skill",
        summary: `Save skill "${slug}"`,
        detail: description,
      });
      if (!approved) return err("Skill creation denied by user.");
      try {
        const written = await writeSkill(targetDir, slug, description, body);
        return ok(`Learned skill "${slug}" (${written}). Call the skill tool with name "${slug}" to use it.`);
      } catch (e) {
        return err(`Could not write skill: ${(e as Error).message}`);
      }
    },
  };
}

export function createDynamicSkillTool(skillDirs: string[]): Tool {
  return {
    name: "skill",
    description:
      "Load the full instructions for a named skill. Call this before performing a task that matches an " +
      "available skill's description.",
    parameters: {
      type: "object",
      properties: { name: { type: "string", description: "The skill name to load." } },
      required: ["name"],
    },
    async run(input) {
      const name = str(input, "name");
      if (!name) return err("Missing required parameter: name");
      const skills = await discoverSkills(skillDirs);
      const skill = skills.find((s) => s.name === name) ?? skills.find((s) => skillSlug(s.name) === skillSlug(name));
      if (!skill) {
        return err(`Unknown skill "${name}". Available: ${skills.map((s) => s.name).join(", ") || "(none)"}`);
      }
      return ok(`# Skill: ${skill.name}\nDirectory: ${skill.dir}\n\n${skill.body}`);
    },
  };
}
