import { mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import fg from "fast-glob";
import { decode } from "../agent/document-decode.js";
import { homedir } from "node:os";
import type { Tool, ToolContext } from "./types.js";
import { err, ok } from "./types.js";

function within(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
}

export async function resolvePath(cwd: string, p: string, allowMissing = false): Promise<string> {
  const given = resolve(cwd);
  const root = await realpath(given);
  const lexical = resolve(given, p);

  if (!within(root, lexical) && !within(given, lexical)) {
    throw new Error(`Path escapes workspace: ${p}`);
  }
  try {
    const actual = await realpath(lexical);
    if (!within(root, actual)) throw new Error(`Path escapes workspace through a symlink: ${p}`);
    return actual;
  } catch (error) {
    if (!allowMissing || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const suffix: string[] = [basename(lexical)];
    let ancestor = dirname(lexical);
    while (true) {
      try {
        const actualAncestor = await realpath(ancestor);
        const actual = resolve(actualAncestor, ...suffix);
        if (!within(root, actual)) throw new Error(`Path escapes workspace through a symlink: ${p}`);
        return actual;
      } catch (ancestorError) {
        if ((ancestorError as NodeJS.ErrnoException).code !== "ENOENT") throw ancestorError;
        const parent = dirname(ancestor);
        if (parent === ancestor) throw ancestorError;
        suffix.unshift(basename(ancestor));
        ancestor = parent;
      }
    }
  }
}

export async function resolveReadablePath(
  cwd: string,
  asked: string,
  context: Pick<ToolContext, "readableRoots" | "locateItem"> = {},
): Promise<string> {

  const located = ITEM_ID.test(asked) && context.locateItem ? await context.locateItem(asked).catch(() => undefined) : undefined;
  const p = located ?? asked;
  const roots = context.readableRoots;
  try {
    return await resolvePath(cwd, p);
  } catch (error) {
    if (roots === undefined) throw error;
    const lexical = resolve(cwd, p);
    const library = await roots().catch(() => [] as readonly string[]);
    for (const root of library) {
      if (!isAbsolute(root)) continue;
      const real = await realpath(root).catch(() => null);
      if (real === null || (!within(real, lexical) && !within(resolve(root), lexical))) continue;

      const actual = await realpath(lexical);
      if (within(real, actual)) return actual;
    }

    if (!isAbsolute(p)) {
      const [head, ...rest] = p.split(/[\\/]+/).filter((part) => part !== "" && part !== ".");
      for (const root of library) {
        if (head === undefined || rest.length === 0 || !isAbsolute(root) || basename(root) !== head) continue;
        const real = await realpath(root).catch(() => null);
        const actual = real === null ? null : await realpath(join(root, ...rest)).catch(() => null);
        if (real !== null && actual !== null && within(real, actual)) return actual;
      }
    }

    if (!isAbsolute(p) && !/[\\/]/.test(p)) {
      const found: string[] = [];
      for (const root of library) {
        if (!isAbsolute(root)) continue;
        const real = await realpath(root).catch(() => null);
        const actual = real === null ? null : await realpath(join(root, p)).catch(() => null);
        if (real !== null && actual !== null && within(real, actual) && !found.includes(actual)) found.push(actual);
      }
      if (found.length === 1) return found[0]!;
      if (found.length > 1) throw new Error(`${p} is in more than one folder added to the Library: ${found.join(", ")}. Name the folder too.`);
    }

    if (library.length === 0 || !(error instanceof Error)) throw error;
    throw new Error(`${error.message}. Outside the workspace, what can be read is in the folders added to the Library: ${libraryList(library)}`);
  }
}

const ITEM_ID = /^(?:file:)?[0-9a-f]{12,64}(?:~\d+)?(?:#r\d+(?:\.[\w-]+)*)?$/i;

export function libraryList(library: readonly string[]): string {
  return library.slice(0, 5).join(", ") + (library.length > 5 ? `, and ${library.length - 5} more` : "");
}

async function elsewhere(ctx: { readableRoots?: () => Promise<readonly string[]> }, asked: string | undefined): Promise<string> {
  if (asked !== undefined && asked !== "." && asked !== "") return "";
  const library = ctx.readableRoots ? await ctx.readableRoots().catch(() => [] as readonly string[]) : [];
  return library.length > 0 ? ` in the workspace. Folders added to the Library are searched when named as the path: ${libraryList(library)}` : "";
}

function str(input: Record<string, unknown>, key: string): string | undefined {
  const v = input[key];
  return typeof v === "string" ? v : undefined;
}

function num(input: Record<string, unknown>, key: string): number | undefined {
  const v = input[key];
  return typeof v === "number" ? v : undefined;
}

const MAX_OUTPUT = 60_000;

function clamp(text: string): string {
  return text.length > MAX_OUTPUT
    ? text.slice(0, MAX_OUTPUT) + `\n... [truncated, ${text.length - MAX_OUTPUT} more chars]`
    : text;
}

export const readTool: Tool = {
  name: "read",
  deterministic: true,
  description:
    "Read a file from the filesystem. Returns content with 1-based line numbers. " +
    "Use offset/limit for large files.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path (absolute or relative to cwd), or the id of a knowledge item from search_knowledge, which opens the file it was read from." },
      offset: { type: "number", description: "1-based line to start from." },
      limit: { type: "number", description: "Max number of lines to read." },
    },
    required: ["path"],
  },
  async run(input, ctx) {
    const path = str(input, "path");
    if (!path) return err("Missing required parameter: path");
    try {
      const full = await resolveReadablePath(ctx.cwd, path, ctx);
      const buffer = await readFile(full);

      const read = readableText(buffer, path);
      if (read.binary) {
        return err(`${path} is a binary file (${buffer.length} bytes), not text. Open it with a tool that knows its format.`);
      }
      const note = read.unread.length ? `\n[not read: ${read.unread.join("; ")}]` : "";
      const lines = read.text.split("\n");
      const offset = Math.max(1, num(input, "offset") ?? 1);
      const limit = num(input, "limit") ?? 2000;
      const slice = lines.slice(offset - 1, offset - 1 + limit);
      const numbered = slice.map((l, i) => `${String(offset + i).padStart(6)}\t${l}`).join("\n");

      const named = ITEM_ID.test(path) ? `[${full}]\n` : "";
      return ok(clamp(named + (numbered || "(empty file)") + note));
    } catch (e) {
      return err(`Could not read ${path}: ${(e as Error).message}`);
    }
  },
};

const DOCUMENTS = new Set([".pdf", ".docx", ".pptx", ".xlsx"]);

export function readableText(
  buffer: Buffer,
  path: string,
): { binary: true } | { binary: false; text: string; unread: string[] } {
  const extension = extname(path).toLowerCase();
  if (DOCUMENTS.has(extension) || buffer.subarray(0, 5).toString("latin1") === "%PDF-") {
    const decoded = decode(buffer, extension || ".pdf");

    const text = decoded.pages && decoded.pages.length > 1
      ? decoded.pages.map((page, i) => `[page ${i + 1} of ${decoded.pages!.length}]\n${page}`).join("\n")
      : decoded.text;
    return { binary: false, text, unread: decoded.unread };
  }
  if (buffer.subarray(0, 8192).includes(0)) return { binary: true };
  return { binary: false, text: buffer.toString("utf8"), unread: [] };
}

export const writeTool: Tool = {
  name: "write",
  description: "Write (create or overwrite) a file with the given content.",
  mutating: true,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path to write." },
      content: { type: "string", description: "Full file content." },
    },
    required: ["path", "content"],
  },
  async run(input, ctx) {
    const path = str(input, "path");
    const content = str(input, "content");
    if (!path || content == null) return err("Missing required parameters: path, content");
    let full: string;
    try {
      full = await resolvePath(ctx.cwd, path, true);
    } catch (e) {
      return err(`Could not write ${path}: ${(e as Error).message}`);
    }
    const approved = await ctx.approve({
      tool: "write",
      summary: `Write ${relative(ctx.cwd, full) || path}`,
      detail: `${content.length} bytes`,
    });
    if (!approved) return err("Write denied by user.");
    try {
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, content, "utf8");
      return ok(`Wrote ${content.length} bytes to ${path}`);
    } catch (e) {
      return err(`Could not write ${path}: ${(e as Error).message}`);
    }
  },
};

export const editTool: Tool = {
  name: "edit",
  description:
    "Replace an exact string in a file. old_string must match exactly and be unique " +
    "unless replace_all is true.",
  mutating: true,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string" },
      old_string: { type: "string", description: "Exact text to replace." },
      new_string: { type: "string", description: "Replacement text." },
      replace_all: { type: "boolean", description: "Replace every occurrence." },
    },
    required: ["path", "old_string", "new_string"],
  },
  async run(input, ctx) {
    const path = str(input, "path");
    const oldStr = str(input, "old_string");
    const newStr = str(input, "new_string");
    const replaceAll = input["replace_all"] === true;
    if (!path || oldStr == null || newStr == null)
      return err("Missing required parameters: path, old_string, new_string");
    let full: string;
    try {
      full = await resolvePath(ctx.cwd, path);
    } catch (e) {
      return err(`Could not edit ${path}: ${(e as Error).message}`);
    }
    try {
      const content = await readFile(full, "utf8");
      const count = content.split(oldStr).length - 1;
      if (count === 0) return err("old_string not found in file.");
      if (count > 1 && !replaceAll)
        return err(`old_string is not unique (${count} matches). Pass replace_all or add context.`);
      const approved = await ctx.approve({
        tool: "edit",
        summary: `Edit ${relative(ctx.cwd, full) || path}`,
        detail: `${count} replacement(s)`,
      });
      if (!approved) return err("Edit denied by user.");
      const updated = replaceAll ? content.split(oldStr).join(newStr) : content.replace(oldStr, newStr);
      await writeFile(full, updated, "utf8");
      return ok(`Replaced ${replaceAll ? count : 1} occurrence(s) in ${path}`);
    } catch (e) {
      return err(`Could not edit ${path}: ${(e as Error).message}`);
    }
  },
};

export const lsTool: Tool = {
  name: "ls",
  deterministic: true,
  description: "List entries in a directory.",
  parameters: {
    type: "object",
    properties: { path: { type: "string", description: "Directory (default: cwd)." } },
  },
  async run(input, ctx) {
    const path = str(input, "path") ?? ".";
    let full: string;
    try {
      full = await resolveReadablePath(ctx.cwd, path, ctx);
    } catch (e) {
      return err(`Could not list ${path}: ${(e as Error).message}`);
    }
    try {
      const entries = await readdir(full, { withFileTypes: true });
      const lines = await Promise.all(
        entries.map(async (e) => {
          const tag = e.isDirectory() ? "dir " : "file";
          let size = "";
          if (e.isFile()) {
            try {
              size = `  ${(await stat(join(full, e.name))).size}b`;
            } catch {
              size = "";
            }
          }
          return `${tag}  ${e.name}${size}`;
        }),
      );
      return ok(lines.sort().join("\n") || "(empty directory)");
    } catch (e) {
      return err(`Could not list ${path}: ${(e as Error).message}`);
    }
  },
};

const WALK_MS = 10_000;

export const IGNORED_EVERYWHERE = [
  "**/node_modules/**", "**/.git/**", "**/dist/**", "**/target/**", "**/.cache/**", "**/__pycache__/**",
  "**/.venv/**", "**/venv/**", "**/.Trash/**", "**/*.photoslibrary/**", "**/*.app/**",
];
export const IGNORED_UNDER_HOME = [
  "Library/CloudStorage/**", "Library/Containers/**", "Library/Group Containers/**", "Library/Caches/**",
  "Library/Application Support/**", "Library/Developer/**", "Library/Metadata/**", "Library/Logs/**",
  "Library/Saved Application State/**", "Library/WebKit/**", "Library/Biome/**", "Library/Daemon Containers/**",
  ".npm/**", ".cargo/**", ".rustup/**", ".colima/**", ".docker/**", ".local/**", ".pyenv/**", ".nvm/**",
  ".hermes/**", ".ollama/**", ".m2/**", ".gradle/**",
];

async function isHome(base: string): Promise<boolean> {
  try {
    const [a, b] = await Promise.all([realpath(base), realpath(homedir())]);
    return a === b;
  } catch {
    return false;
  }
}

export interface WalkOptions {

  signal?: AbortSignal;

  walkMs?: number;

  stream?: AsyncIterable<unknown>;
}

export async function boundedGlob(
  pattern: string,
  base: string,
  limit = 500,
  options: WalkOptions = {},
): Promise<{ matches: string[]; stopped: string | null }> {
  const matches: string[] = [];
  const walkMs = options.walkMs ?? WALK_MS;
  const stream = options.stream ?? fg.stream(pattern, {
    cwd: base,
    dot: false,
    ignore: [...IGNORED_EVERYWHERE, ...((await isHome(base)) ? IGNORED_UNDER_HOME : [])],
    onlyFiles: true,
    followSymbolicLinks: false,
    suppressErrors: true,

    concurrency: 4,
  });
  let stopped: string | null = null;
  let timer: NodeJS.Timeout | undefined;
  const clock = new Promise<"clock">((resolve) => { timer = setTimeout(() => resolve("clock"), walkMs); });
  const abandoned = new Promise<"abandoned">((resolve) => {
    if (options.signal?.aborted) resolve("abandoned");
    options.signal?.addEventListener("abort", () => resolve("abandoned"), { once: true });
  });
  const iterator = (stream as AsyncIterable<unknown>)[Symbol.asyncIterator]();
  try {
    for (;;) {
      const next = await Promise.race([iterator.next(), clock, abandoned]);
      if (next === "clock") {
        stopped = `(stopped after ${Math.round(walkMs / 1000)} s with ${matches.length} matches so far; narrow the pattern or give a path)`;
        break;
      }
      if (next === "abandoned") {
        stopped = `(stopped with ${matches.length} matches: the run ended)`;
        break;
      }
      if (next.done) break;
      matches.push(String(next.value));
      if (matches.length >= limit) {
        stopped = `(stopped at ${limit} matches; narrow the pattern or give a path)`;
        break;
      }
    }
  } finally {
    if (timer) clearTimeout(timer);
    (stream as unknown as { destroy?: () => void }).destroy?.();

    void Promise.resolve(iterator.return?.()).catch(() => undefined);
  }
  return { matches, stopped };
}

export const globTool: Tool = {
  name: "glob",
  deterministic: true,
  description: "Find files matching a glob pattern (e.g. 'src/**/*.ts').",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string" },
      path: { type: "string", description: "Base directory (default: cwd)." },
    },
    required: ["pattern"],
  },
  async run(input, ctx) {
    const pattern = str(input, "pattern");
    if (!pattern) return err("Missing required parameter: pattern");
    let base: string;
    try {
      base = await resolveReadablePath(ctx.cwd, str(input, "path") ?? ".", ctx);
    } catch (e) {
      return err(`glob failed: ${(e as Error).message}`);
    }
    try {
      const walked = await boundedGlob(pattern, base, 500, ctx.signal ? { signal: ctx.signal } : {});
      const listed = walked.matches.join("\n") || `(no matches)${await elsewhere(ctx, str(input, "path"))}`;
      return ok(walked.stopped ? `${listed}\n${walked.stopped}` : listed);
    } catch (e) {
      return err(`glob failed: ${(e as Error).message}`);
    }
  },
};

export const grepTool: Tool = {
  name: "grep",
  deterministic: true,
  description: "Search file contents with a regular expression; returns file:line: matches.",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "JavaScript regular expression." },
      path: { type: "string", description: "Base directory (default: cwd)." },
      glob: { type: "string", description: "Restrict to files matching this glob." },
    },
    required: ["pattern"],
  },
  async run(input, ctx) {
    const pattern = str(input, "pattern");
    if (!pattern) return err("Missing required parameter: pattern");
    let base: string;
    try {
      base = await resolveReadablePath(ctx.cwd, str(input, "path") ?? ".", ctx);
    } catch (e) {
      return err(`grep failed: ${(e as Error).message}`);
    }
    let re: RegExp;
    try {
      re = new RegExp(pattern);
    } catch (e) {
      return err(`Invalid regex: ${(e as Error).message}`);
    }
    const globPattern = str(input, "glob") ?? "**/*";
    const started = Date.now();
    try {
      const walked = await boundedGlob(globPattern, base, 2000, ctx.signal ? { signal: ctx.signal } : {});
      const files = walked.matches;
      const results: string[] = [];
      let searched = 0;
      let passedOver = 0;
      let cut: string | null = walked.stopped;
      for (const f of files.slice(0, 2000)) {
        if (ctx.signal?.aborted) { cut = `(stopped after ${searched} files: the run ended)`; break; }
        if (Date.now() - started > GREP_BUDGET_MS) {
          cut = `(stopped after searching ${searched} of ${files.length} files in ${GREP_BUDGET_MS / 1000} s; give a path or a glob)`;
          break;
        }
        const full = join(base, f);
        const info = await stat(full).catch(() => null);

        if (!info || !info.isFile() || info.size > GREP_FILE_BYTES || (info.size > 0 && info.blocks === 0)) {
          passedOver += 1;
          continue;
        }
        const text = await readWithin(full, GREP_READ_MS);
        if (text === null || text.includes("\u0000")) { passedOver += 1; continue; }
        searched += 1;
        const lines = text.split("\n");
        for (let i = 0; i < lines.length; i++) {
          if (re.test(lines[i]!)) {
            results.push(`${f}:${i + 1}: ${lines[i]!.trim()}`);
            if (results.length >= 200) break;
          }
        }
        if (results.length >= 200) break;
      }
      const notes = [
        cut,
        passedOver > 0 ? `(${passedOver} ${passedOver === 1 ? "file" : "files"} passed over: larger than ${GREP_FILE_BYTES / (1024 * 1024)} MB, binary, not downloaded, or unreadable within ${GREP_READ_MS / 1000} s)` : null,
      ].filter((note): note is string => note !== null);
      return ok([results.join("\n") || `(no matches)${await elsewhere(ctx, str(input, "path"))}`, ...notes].join("\n"));
    } catch (e) {
      return err(`grep failed: ${(e as Error).message}`);
    }
  },
};

const GREP_FILE_BYTES = 2 * 1024 * 1024;

const GREP_READ_MS = 2_000;

const GREP_BUDGET_MS = 20_000;

async function readWithin(path: string, ms: number): Promise<string | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); });
  try {
    return await Promise.race([readFile(path, "utf8").catch(() => null), late]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
