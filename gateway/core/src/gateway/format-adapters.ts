import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pythonInterpreter } from "../python-interpreter.js";

export interface FormatAdapter {
  id: string;

  entry: string;
  extensions: string[];

  reads: string;
  origin: "shipped" | "taught";

  version: number;

  sha256: string;
}

export interface AdapterReading {
  format: string;
  text: string;
  facts: Record<string, string | number>;
  images: Array<{ media_type: "image/png"; data_url: string; caption: string }>;
  limits: string[];
  adapter: { id: string; origin: FormatAdapter["origin"]; version: number };
}

export class AdapterError extends Error {
  constructor(message: string, readonly code: "unavailable" | "failed" | "invalid" | "timeout" = "failed") { super(message); }
}

export function shippedAdapterDir(): string {
  const configured = (process.env["IMBRA_GATEWAY_PREVIEW_ADAPTERS"] ?? "").trim();
  if (configured) return configured;
  return fileURLToPath(new URL("../../../tools/preview/", import.meta.url));
}

export function taughtAdapterDir(workspaceRoot: string): string {
  return join(workspaceRoot, ".imbra-gateway", "formats");
}

const EXTENSION = /^\.[a-z0-9][a-z0-9._-]{0,15}$/;
const IDENTITY = /^[a-z][a-z0-9-]{0,47}$/;

async function digestOf(path: string): Promise<string> {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

function readManifest(raw: unknown, base: string, origin: FormatAdapter["origin"]): Omit<FormatAdapter, "sha256"> & { sha256?: string; approvedAt?: string } | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const id = typeof row["id"] === "string" ? row["id"] : "";
  const entry = typeof row["entry"] === "string" ? row["entry"] : "";
  const extensions = Array.isArray(row["extensions"]) ? row["extensions"].filter((e): e is string => typeof e === "string").map((e) => e.toLowerCase()) : [];
  if (!IDENTITY.test(id) || !/^[a-z0-9_-]+\.py$/i.test(entry) || extensions.length === 0 || extensions.some((e) => !EXTENSION.test(e))) return null;
  return {
    id, entry: join(base, entry), extensions, origin,
    reads: typeof row["reads"] === "string" ? row["reads"].slice(0, 300) : id,
    version: typeof row["version"] === "number" && Number.isSafeInteger(row["version"]) ? row["version"] : 1,
    ...(typeof row["sha256"] === "string" ? { sha256: row["sha256"] } : {}),
    ...(typeof row["approved_at"] === "string" ? { approvedAt: row["approved_at"] } : {}),
  };
}

export async function listAdapters(workspaceRoot: string): Promise<FormatAdapter[]> {
  const found: FormatAdapter[] = [];
  const shipped = shippedAdapterDir();
  try {
    const manifest = JSON.parse(await readFile(join(shipped, "adapters.json"), "utf8")) as { adapters?: unknown[] };
    for (const raw of manifest.adapters ?? []) {
      const adapter = readManifest(raw, shipped, "shipped");
      if (adapter) found.push({ ...adapter, sha256: adapter.sha256 ?? "" });
    }
  } catch {

  }
  const taught = taughtAdapterDir(workspaceRoot);
  for (const name of await readdir(taught).catch(() => [] as string[])) {
    const base = join(taught, name);
    try {
      const adapter = readManifest(JSON.parse(await readFile(join(base, "manifest.json"), "utf8")), base, "taught");
      if (!adapter || !adapter.approvedAt || !adapter.sha256) continue;
      if ((await digestOf(adapter.entry)) !== adapter.sha256) continue;
      found.push({ ...adapter, sha256: adapter.sha256 });
    } catch {
      continue;
    }
  }
  return found;
}

export function adapterFor(adapters: readonly FormatAdapter[], path: string): FormatAdapter | undefined {
  const extension = extname(path).toLowerCase();
  const claiming = adapters.filter((a) => a.extensions.includes(extension));
  return claiming.find((a) => a.origin === "taught") ?? claiming[0];
}

const MAX_IMAGES = 6;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_FACTS = 60;

export function checkReading(stdout: string, adapter: Pick<FormatAdapter, "id" | "origin" | "version">): AdapterReading {
  const last = stdout.trim().split("\n").at(-1) ?? "";
  let raw: unknown;
  try {
    raw = JSON.parse(last);
  } catch {
    throw new AdapterError("The adapter's last line of output is not a JSON object.", "invalid");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new AdapterError("The adapter's output is not a JSON object.", "invalid");
  const row = raw as Record<string, unknown>;
  const text = (key: string, max: number): string => {
    const value = row[key];
    if (typeof value !== "string" || value.trim() === "") throw new AdapterError(`The adapter's output has no ${key}.`, "invalid");
    return value.slice(0, max);
  };
  const facts: Record<string, string | number> = {};
  if (row["facts"] && typeof row["facts"] === "object" && !Array.isArray(row["facts"])) {
    for (const [key, value] of Object.entries(row["facts"] as Record<string, unknown>).slice(0, MAX_FACTS)) {
      if (typeof value === "number" && Number.isFinite(value)) facts[key.slice(0, 80)] = value;
      else if (typeof value === "string") facts[key.slice(0, 80)] = value.slice(0, 300);
    }
  }
  const images: AdapterReading["images"] = [];
  for (const image of Array.isArray(row["images"]) ? row["images"].slice(0, MAX_IMAGES) : []) {
    const png = image && typeof image === "object" ? (image as Record<string, unknown>)["png"] : undefined;
    const caption = image && typeof image === "object" ? (image as Record<string, unknown>)["caption"] : undefined;
    if (typeof png !== "string") throw new AdapterError("An image in the adapter's output has no PNG.", "invalid");
    const bytes = Buffer.from(png, "base64");
    if (bytes.length > MAX_IMAGE_BYTES) throw new AdapterError("An image in the adapter's output is larger than a preview may be.", "invalid");
    if (!bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
      throw new AdapterError("An image in the adapter's output is not a PNG.", "invalid");
    }
    images.push({ media_type: "image/png", data_url: `data:image/png;base64,${bytes.toString("base64")}`, caption: typeof caption === "string" ? caption.slice(0, 300) : "" });
  }
  if (images.length === 0 && Object.keys(facts).length === 0) {
    throw new AdapterError("The adapter read nothing: its output has neither a picture nor a fact.", "invalid");
  }
  const limits = Array.isArray(row["limits"]) ? row["limits"].filter((l): l is string => typeof l === "string").slice(0, 20).map((l) => l.slice(0, 500)) : [];
  return { format: text("format", 120), text: text("text", 4_000), facts, images, limits, adapter: { id: adapter.id, origin: adapter.origin, version: adapter.version } };
}

function sandboxProfile(writable: readonly string[]): string {
  const allowed = writable.map((path) => `(subpath ${JSON.stringify(path)})`).join(" ");
  return `(version 1)(allow default)(deny network*)(deny file-write*)` +
    `(allow file-write* ${allowed} (literal "/dev/null") (literal "/dev/stdout") (literal "/dev/stderr") (literal "/dev/dtracehelper"))`;
}

export interface RunOptions {
  python?: string;
  timeoutMs?: number;

  cacheDir?: string;

  stateDir?: string;

  identity?: string;
}

export async function runAdapter(adapter: FormatAdapter, path: string, options: RunOptions = {}): Promise<AdapterReading> {
  const file = await stat(path).catch(() => { throw new AdapterError("The file is not there to read.", "unavailable"); });
  const scriptDigest = adapter.sha256 || (await digestOf(adapter.entry).catch(() => ""));
  if (!scriptDigest) throw new AdapterError(`The ${adapter.id} adapter's script is missing.`, "unavailable");
  const key = createHash("sha256").update([adapter.id, adapter.version, scriptDigest,
    ...(options.identity ? [options.identity] : [resolve(path), file.size, file.mtimeMs])].join("\u0000")).digest("hex");
  const cached = options.cacheDir ? join(options.cacheDir, `${key}.json`) : null;
  if (cached) {
    const held = await readFile(cached, "utf8").then((raw) => JSON.parse(raw) as AdapterReading).catch(() => null);
    if (held) return held;
  }
  const python = options.python ?? pythonInterpreter();
  const scratch = await mkdtemp(join(tmpdir(), "imbra-adapter-"));
  const state = options.stateDir ?? scratch;
  await mkdir(state, { recursive: true }).catch(() => undefined);
  try {
    const sandboxed = process.platform === "darwin";
    const command = sandboxed ? "sandbox-exec" : python;
    const args = sandboxed
      ? ["-p", sandboxProfile([scratch, state]), python, adapter.entry, "--path", path]
      : [adapter.entry, "--path", path];
    const stdout = await new Promise<string>((done, fail) => {
      execFile(command, args, {
        cwd: dirname(adapter.entry),
        timeout: options.timeoutMs ?? 45_000,
        maxBuffer: 48 * 1024 * 1024,
        env: {
          PATH: process.env["PATH"] ?? "/usr/bin:/bin",
          HOME: scratch,
          MPLBACKEND: "Agg",
          MPLCONFIGDIR: join(state, "matplotlib"),
          PYTHONDONTWRITEBYTECODE: "1",
          TMPDIR: scratch,
        },
      }, (error, out, err) => {
        if (error) {
          const killed = (error as { killed?: boolean }).killed === true;
          const said = String(err ?? "").trim().split("\n").filter((line) => line && !/font cache/i.test(line)).at(-1);
          fail(new AdapterError(killed ? `The ${adapter.id} adapter took longer than it may and was stopped.` : said || `The ${adapter.id} adapter failed.`, killed ? "timeout" : "failed"));
          return;
        }
        done(String(out));
      });
    });
    const reading = checkReading(stdout, adapter);
    if (cached) {
      await mkdir(dirname(cached), { recursive: true });
      await writeFile(`${cached}.tmp`, JSON.stringify(reading));
      await rename(`${cached}.tmp`, cached);
    }
    return reading;
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }
}
