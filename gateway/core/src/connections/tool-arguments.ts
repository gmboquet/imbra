import { ConnectionError } from "./types.js";

const bad = (message: string): never => { throw new ConnectionError(422, "invalid_connection", message); };

export function parseToolArguments(text: string): string[] {
  const trimmed = text.trim();
  if (trimmed === "") return [];
  if (trimmed.startsWith("[")) {
    let parsed: unknown;
    try { parsed = JSON.parse(trimmed); } catch { return bad("Arguments that start with [ are read as a JSON list, and this one does not parse."); }
    if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) return bad("A JSON list of arguments holds only strings.");
    return parsed as string[];
  }
  const out: string[] = [];
  let current = "";
  let quote: string | null = null;
  let started = false;
  for (const ch of trimmed) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === "\"") { quote = ch; started = true; continue; }
    if (/\s/.test(ch)) {
      if (started) { out.push(current); current = ""; started = false; }
      continue;
    }
    current += ch;
    started = true;
  }
  if (quote) return bad("A quote in the arguments is never closed.");
  if (started) out.push(current);
  return out;
}

export function parseToolEnvironment(text: string | undefined): Record<string, string> {
  const env: Record<string, string> = {};
  for (const raw of (text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const at = line.indexOf("=");
    const name = at > 0 ? line.slice(0, at).trim() : "";
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return bad("Each environment line is NAME=value, with a name of letters, digits and underscores.");
    env[name] = line.slice(at + 1);
  }
  return env;
}
