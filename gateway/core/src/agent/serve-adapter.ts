import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { nominatedTrainer, TRAINER_PYTHON_ENV, TRAINER_SCRIPT_ENV } from "./train-run.js";

const run = promisify(execFile);

export const SERVE_SCRIPT = "mlx_serve.py";

export class AdapterUnavailable extends Error {}

export interface Promoted {

  adapter: string;

  base: string;
}

export interface ServeOptions {

  timeoutMs?: number;
  maxTokens?: number;

  runFn?: (
    file: string,
    args: readonly string[],
    options: { timeout: number; maxBuffer: number },
  ) => Promise<{ stdout: string }>;
}

export function serveCommand(
  env: NodeJS.ProcessEnv = process.env,
): { python: string; script: string } | null {
  const nominated = nominatedTrainer(env);
  if (!nominated) return null;
  return { python: nominated.python, script: join(dirname(nominated.script), SERVE_SCRIPT) };
}

export function canServeAdapters(env: NodeJS.ProcessEnv = process.env): boolean {
  return serveCommand(env) !== null;
}

export async function askAdapter(
  promoted: Promoted,
  prompt: string,
  options: ServeOptions = {},
): Promise<string | null> {
  const command = serveCommand();
  if (command === null) {
    throw new AdapterUnavailable(
      `no trainer nominated: set ${TRAINER_PYTHON_ENV} and ${TRAINER_SCRIPT_ENV} before an adapter can answer`,
    );
  }
  if (prompt.trim() === "") return null;

  const work = await mkdtemp(join(tmpdir(), "imbra-serve-"));
  const promptPath = join(work, "prompt.txt");
  try {
    await writeFile(promptPath, prompt, "utf8");
    const runner = options.runFn ?? ((file, args, opts) => run(file, [...args], opts));
    const { stdout } = await runner(
      command.python,
      [
        command.script,
        "--base",
        promoted.base,
        "--adapter",
        promoted.adapter,
        "--prompt",
        promptPath,
        "--max-tokens",
        String(options.maxTokens ?? 320),
      ],
      { timeout: options.timeoutMs ?? 5 * 60_000, maxBuffer: 4 * 1024 * 1024 },
    );
    const reply = stdout.trim();
    return reply === "" ? null : reply;
  } catch {
    return null;
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => {});
  }
}

export function callIn(reply: string): { name: string; input: Record<string, unknown> } | null {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(reply.slice(start, end + 1));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const held = parsed as Record<string, unknown>;

  const name = typeof held["tool"] === "string" ? held["tool"] : held["name"];
  const input = held["arguments"] ?? held["input"];
  if (typeof name !== "string" || name === "") return null;
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  return { name, input: input as Record<string, unknown> };
}
