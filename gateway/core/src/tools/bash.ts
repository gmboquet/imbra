import { exec } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { producedBy, producedNote, snapshotDirectory } from "./produced-files.js";
import type { Tool, ToolResult } from "./types.js";
import { err, ok, wholeInRange } from "./types.js";
import { pythonInterpreter } from "../python-interpreter.js";

const MAX_OUTPUT = 60_000;

const DEFAULT_TIMEOUT = 120_000;

const MAX_TIMEOUT = 30 * 60_000;

export function commandTimeout(raw: unknown, fallback = DEFAULT_TIMEOUT, ceiling = MAX_TIMEOUT): number {

  if (typeof raw === "number" && raw <= 0) return fallback;
  return wholeInRange(raw, { fallback, min: 1, max: ceiling });
}

export const bashTool: Tool = {
  name: "bash",

  deterministic: false,
  description:
    "Run a shell command in the working directory and return combined stdout/stderr. " +
    "Use for builds, tests, git, and other CLI tasks. `python3` on this shell's PATH is the same " +
    "interpreter python uses, with the same packages. Files saved under $OUTPUT_DIR are " +
    "shown to the person with your reply.",
  mutating: true,
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "The shell command to execute." },
      timeout: { type: "number", description: "Timeout in milliseconds (default 120000, at most 1800000)." },
    },
    required: ["command"],
  },
  async run(input, ctx) {
    const command = typeof input["command"] === "string" ? input["command"] : undefined;
    if (!command) return err("Missing required parameter: command");
    const timeout = commandTimeout(input["timeout"]);
    if (wholeDiskWalk(command)) {
      return err(
        "Not run: this walks the whole disk or home folder, everything on this machine, for minutes. Files the " +
          "Library holds are found with search_knowledge, whose results give each file's path, and the Library's " +
          "folders are read by name with the other tools. Name the folder to look in instead.",
      );
    }

    const approved = await ctx.approve({ tool: "bash", summary: command });
    if (!approved) return err("Command denied by user.");

    const outputDir = ctx.scratch ? join(ctx.scratch, "outputs") : "";
    if (outputDir) await mkdir(outputDir, { recursive: true }).catch(() => undefined);
    const before = outputDir ? await snapshotDirectory(outputDir) : undefined;
    const since = Date.now();
    const env = shellEnvironment(outputDir);

    return new Promise<ToolResult>((resolve) => {
      const shell = commandShell();
      const child = exec(
        command,
        { cwd: ctx.cwd, timeout, maxBuffer: 10 * 1024 * 1024, signal: ctx.signal, env, ...(shell ? { shell } : {}) },
        (error, stdout, stderr) => {
          const out = (stdout || "") + (stderr ? (stdout ? "\n" : "") + stderr : "");
          const clamped =
            out.length > MAX_OUTPUT ? out.slice(0, MAX_OUTPUT) + "\n... [output truncated]" : out;
          void (async () => {
            const files = await producedBy(clamped, since, outputDir || undefined, before, ctx.cwd).catch(() => []);
            const withFiles = (result: ToolResult): ToolResult => (files.length ? { ...result, output: result.output + producedNote(files), files } : result);
            if (error && (error as NodeJS.ErrnoException).code === "ABORT_ERR") {
              resolve(err("Command aborted."));
            } else if (error && typeof (error as { code?: number }).code === "number") {
              resolve(withFiles({ output: `[exit ${(error as { code: number }).code}]\n${clamped}`, isError: true }));
            } else if (error) {
              resolve(withFiles(err(`${error.message}\n${clamped}`)));
            } else {
              resolve(withFiles(ok(clamped || "(no output)")));
            }
          })();
        },
      );
      void child;
    });
  },
};

export function wholeDiskWalk(command: string, home: string = homedir()): boolean {
  const roots = ["/", "~", "$HOME", '"$HOME"', "${HOME}", "/Users", "/Volumes", "/System", home].map((root) => root.replace(/\/+$/, "") || "/");
  for (const match of command.matchAll(/(?:^|[;&|(`]\s*|\bsudo\s+|\bxargs\s+)(?:find|du)\s+((?:-\S+\s+)*)(\S+)/gm)) {
    const start = match[2]!.replace(/^['"]|['"]$/g, "");
    const bare = start.replace(/\/+$/, "") || "/";
    if (roots.includes(bare) || roots.includes(start)) return true;
  }
  return false;
}

export function commandShell(): string | undefined {
  if (process.platform === "win32") return undefined;
  return existsSync("/bin/bash") ? "/bin/bash" : undefined;
}

export function shellEnvironment(outputDir: string, base: NodeJS.ProcessEnv = process.env, home: string = homedir()): NodeJS.ProcessEnv {
  const python = pythonInterpreter(base, home);
  const bin = python.includes("/") ? python.slice(0, python.lastIndexOf("/")) : undefined;
  const path = base.PATH ?? "";
  return {
    ...base,
    ...(bin && !path.split(":").includes(bin) ? { PATH: path ? `${bin}:${path}` : bin } : {}),

    ...(outputDir ? { OUTPUT_DIR: outputDir } : {}),
  };
}
