import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { globalConfigPath } from "./global-config-path.js";

export function pythonInterpreter(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const named = (env["IMBRA_GATEWAY_PYTHON"] ?? "").trim();
  if (named) return named;
  try {
    const raw = JSON.parse(readFileSync(globalConfigPath(home), "utf8")) as { python?: unknown };
    if (typeof raw?.python === "string" && raw.python.trim()) return raw.python.trim();
  } catch {

  }
  return "python3";
}
