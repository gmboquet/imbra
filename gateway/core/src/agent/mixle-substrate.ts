import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateKnowledgeBundle, type KnowledgeBundle, type KnowledgeItem } from "../knowledge.js";
import { pythonInterpreter } from "../python-interpreter.js";

const knowledgeEngine = fileURLToPath(new URL("../../../tools/knowledge/gateway.py", import.meta.url));

export interface MixleObservationResult { engine: string; bundle: KnowledgeBundle; changed_ids: string[]; }

export async function observeWithMixle(root: string, request: Record<string, unknown>, signal?: AbortSignal): Promise<MixleObservationResult> {
  const input = JSON.stringify({ schema_version: "1.0.0", scope: "local", ...request });
  if (Buffer.byteLength(input) > 2_000_000) throw new Error("Knowledge observation request exceeds 2 MB.");
  const output = await new Promise<string>((resolve, reject) => {
    const env = Object.fromEntries(["PATH", "HOME", "TMPDIR", "LANG", "SYSTEMROOT"].flatMap(k => process.env[k] ? [[k, process.env[k]!]] : []));
    const child = spawn(pythonInterpreter(), ["-I", "-S", "-B", knowledgeEngine, "--root", root],
      { env, stdio: ["pipe", "pipe", "pipe"], signal, timeout: 25_000, killSignal: "SIGKILL" });
    let stdout = "", tooLarge = false;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout += chunk; if (Buffer.byteLength(stdout) > 16_000_000) { tooLarge = true; child.kill("SIGKILL"); } });
    child.stderr.resume();
    child.stdin.on("error", () => {});
    child.once("error", () => reject(new Error("The local knowledge engine could not start. Configure a Python 3.11 interpreter.")));
    child.once("close", code => {
      if (tooLarge) return reject(new Error("Knowledge response exceeds the display limit; the stored observations are kept."));
      if (code !== 0) {
        let detail = "The bundled engine needs Python 3.11 or later and a writable knowledge store.";
        try { const failure = JSON.parse(stdout); if (typeof failure.error === "string") detail = failure.error.slice(0, 1000); } catch {   }
        return reject(new Error("Knowledge observation was not recorded: " + detail));
      }
      resolve(stdout);
    });
    child.stdin.end(input);
  });
  const value = JSON.parse(output);
  if (value.schema_version !== "1.0.0" || value.engine !== "mixle.substrate.belief" || !Array.isArray(value.changed_ids)) throw new Error("Unsupported knowledge observation response.");
  return { engine: value.engine, bundle: validateKnowledgeBundle(value.bundle), changed_ids: value.changed_ids };
}

export async function readMixleItems(knowledgeRoot: string): Promise<KnowledgeItem[]> {
  let raw: string;
  try { raw = await readFile(join(knowledgeRoot, "mixle-substrate", "items.jsonl"), "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  const projection = raw.split("\n").filter(Boolean).map(line => JSON.parse(line)).find(item => item.id === "__mixle_agent_projection__");
  if (!projection) throw new Error("The local store has no committed knowledge projection.");
  return validateKnowledgeBundle(projection.payload.bundle).items ?? [];
}
