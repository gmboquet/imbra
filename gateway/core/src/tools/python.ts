import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pythonInterpreter } from "../python-interpreter.js";
import { commandTimeout } from "./bash.js";
import { producedBy, producedNote, snapshotDirectory } from "./produced-files.js";
import type { Tool, ToolResult } from "./types.js";
import { err, ok } from "./types.js";

const MAX_OUTPUT = 60_000;

export { pythonInterpreter };

export const DRIVER = String.raw`
import importlib, json, os, sys, traceback, types
snippet, state_path, output_dir = sys.argv[1], (sys.argv[2] or None), (sys.argv[3] or None)
sys.argv = [snippet]
ns = {"__name__": "__main__", "__file__": snippet, "__builtins__": __builtins__}
if output_dir:
    ns["OUTPUT_DIR"] = output_dir
try:
    ns["LIBRARY"] = json.loads(os.environ.get("IMBRA_GATEWAY_LIBRARY") or "{}")
except Exception:
    ns["LIBRARY"] = {}
def read_log(path):
    """A well log (LAS) as a pandas DataFrame indexed by depth: nulls are NaN, a repeated depth
    curve is dropped, and each curve's unit is in .attrs["units"]."""
    import pandas as pd
    try:
        import lasio
    except ImportError:
        lasio = None
    if lasio is not None:
        las = lasio.read(path)
        frame, units = las.df(), {c.mnemonic: c.unit for c in las.curves}
    else:
        names, units, rows, null, section = [], {}, [], None, ""
        with open(path, encoding="utf-8", errors="replace") as f:
            for line in f:
                s = line.strip()
                if not s or s.startswith("#"):
                    continue
                if s.startswith("~"):
                    section = s[1:2].upper()
                    continue
                if section == "A":
                    values = s.split()
                    if len(values) == len(names):
                        rows.append([float(v) for v in values])
                    continue
                if "." not in s:
                    continue
                mnemonic, rest = s.split(".", 1)
                mnemonic = mnemonic.strip()
                if section == "V" and mnemonic.upper() == "WRAP" and "YES" in rest.split(":")[0].upper():
                    raise ValueError("this LAS file wraps its rows, which only the lasio package reads")
                if section == "W" and mnemonic.upper() == "NULL":
                    try:
                        null = float(rest.split(":")[0].split()[-1])
                    except (ValueError, IndexError):
                        pass
                if section == "C":
                    seen = sum(1 for n in names if n.split(":")[0] == mnemonic)
                    name = mnemonic if not seen else mnemonic + ":" + str(seen + 1)
                    names.append(name)
                    units[name] = "" if not rest or rest[0].isspace() else rest.split()[0]
        frame = pd.DataFrame(rows, columns=names)
        if null is not None:
            frame = frame.mask(frame == null)
        frame = frame.set_index(names[0])
    depth = str(frame.index.name or "")
    base = depth.split(":")[0]
    frame = frame[[c for c in frame.columns if str(c).split(":")[0] != base]]
    frame.index.name = base
    frame.attrs["units"] = {base: units.get(depth, ""), **{c: units.get(c, "") for c in frame.columns}}
    return frame
ns["read_log"] = read_log
try:
    import dill as pickler
    whole = True
except Exception:
    import pickle as pickler
    whole = False
restored = []
if state_path and os.path.exists(state_path):
    try:
        with open(state_path, "rb") as f:
            saved = pickler.load(f)
        for name, spec in saved.items():
            try:
                ns[name] = importlib.import_module(spec[1]) if spec[0] == "module" else pickler.loads(spec[1])
                restored.append(name)
            except Exception:
                pass
    except Exception as e:
        print(f"[the state kept by the previous call could not be restored: {e}]", file=sys.stderr)
with open(snippet, encoding="utf-8") as f:
    code = compile(f.read(), snippet, "exec")
status = 0
try:
    exec(code, ns)
except SystemExit as e:
    status = e.code if isinstance(e.code, int) else (0 if e.code is None else 1)
except BaseException:
    traceback.print_exc()
    status = 1
finally:
    if state_path:
        if whole:
            pickler.settings["recurse"] = True
        kept, skipped = {}, []
        for name, value in list(ns.items()):
            if name.startswith("__") or name in ("OUTPUT_DIR", "LIBRARY", "read_log"):
                continue
            if isinstance(value, types.ModuleType):
                kept[name] = ("module", value.__name__)
                continue
            if not whole and "__main__" in (getattr(value, "__module__", None), getattr(type(value), "__module__", None)):
                skipped.append(name)
                continue
            try:
                blob = pickler.dumps(value)
            except Exception:
                skipped.append(name)
                continue
            if len(blob) > 256 * 1024 * 1024:
                skipped.append(name)
                continue
            kept[name] = ("bytes", blob)
        try:
            with open(state_path + ".tmp", "wb") as f:
                pickler.dump(kept, f)
            os.replace(state_path + ".tmp", state_path)
        except Exception as e:
            print(f"[the state could not be kept for the next call: {e}]", file=sys.stderr)
        names = sorted(n for n in kept if not n.startswith("_"))
        if names or skipped:
            line = "[kept for your next call: " + (", ".join(names[:40]) + (" …" if len(names) > 40 else "") if names else "nothing")
            if skipped:
                line += "; not kept, could not be pickled: " + ", ".join(sorted(skipped)[:10])
                if not whole:
                    line += " (what a script defines itself is kept only where the dill package is installed)"
            sys.stdout.flush()
            print(line + "]")
sys.exit(status)
`;

export const pythonTool: Tool = {
  name: "python",
  description:
    "Run code with the configured local Python interpreter and return stdout and stderr. " +
    "Use its installed packages for calculations and model evaluation. " +
    "Variables, imports, functions and data you define are kept for your next call in this run, as in a " +
    "notebook; each call's output ends by listing what was kept, and names anything that could not be. " +
    "OUTPUT_DIR is a directory path defined for you: save figures and result files there and they are " +
    "shown to the person with your reply. A file's path written in your reply is not shown. LIBRARY is a " +
    "dict from the name of each folder added to the Library to where it is on this machine, so a file " +
    "search_knowledge found in a folder called wells opens as open(LIBRARY['wells'] + '/L-30.las'). " +
    "If pandas is installed, read_log(path) reads a well log (.las) into a DataFrame indexed by depth, nulls as NaN, " +
    "with each curve's unit in .attrs['units'].",
  mutating: true,
  parameters: {
    type: "object",
    properties: {
      code: { type: "string", description: "Python source to execute." },
      timeout: { type: "number", description: "Timeout in milliseconds (default 300000, at most 14400000)." },
    },
    required: ["code"],
  },
  async run(input, ctx) {
    const code = typeof input["code"] === "string" ? input["code"] : undefined;
    if (!code) return err("Missing required parameter: code");

    const timeout = commandTimeout(input["timeout"], 300_000, 4 * 60 * 60_000);
    const python = pythonInterpreter();

    const library = libraryByName(ctx.readableRoots ? await ctx.readableRoots().catch(() => [] as readonly string[]) : []);

    const approved = await ctx.approve({
      tool: "python",
      summary: "Run Python",
      detail: code,
    });
    if (!approved) return err("Execution was not approved.");

    let file: string;
    let driver: string;
    try {
      const dir = await mkdtemp(join(tmpdir(), "imbra-gateway-"));
      file = join(dir, "snippet.py");
      driver = join(dir, "driver.py");
      await writeFile(file, code, "utf8");
      await writeFile(driver, DRIVER, "utf8");
    } catch (e) {
      return err(`Could not stage code: ${(e as Error).message}`);
    }

    const statePath = ctx.scratch ? join(ctx.scratch, "python-state.dill") : "";
    const outputDir = ctx.scratch ? join(ctx.scratch, "outputs") : "";
    if (outputDir) await mkdir(outputDir, { recursive: true }).catch(() => undefined);
    const before = outputDir ? await snapshotDirectory(outputDir) : undefined;
    const since = Date.now();

    return new Promise<ToolResult>((resolve) => {
      execFile(python, ["-u", driver, file, statePath, outputDir],
        {
          cwd: ctx.cwd, timeout, maxBuffer: 10 * 1024 * 1024, signal: ctx.signal,

          env: { ...process.env, MPLBACKEND: process.env.MPLBACKEND ?? "Agg", ...(outputDir ? { OUTPUT_DIR: outputDir } : {}),
            IMBRA_GATEWAY_LIBRARY: JSON.stringify(library) },
        },
        (error, stdout, stderr) => {
          const out = (stdout || "") + (stderr ? (stdout ? "\n" : "") + stderr : "");
          const clamped =
            out.length > MAX_OUTPUT ? out.slice(0, MAX_OUTPUT) + "\n... [output truncated]" : out;
          void (async () => {
            const files = await producedBy(clamped, since, outputDir || undefined, before, ctx.cwd).catch(() => []);
            const note = producedNote(files);
            const withFiles = (result: ToolResult): ToolResult => (files.length ? { ...result, output: result.output + note, files } : result);
            if (error && (error as { code?: string }).code === "ENOENT") {
              resolve(
                err(
                  `Python interpreter "${python}" not found. Set IMBRA_GATEWAY_PYTHON, or "python" in ~/.config/imbra-gateway/config.json, to the path of an installed Python 3 interpreter.`,
                ),
              );
            } else if (error && (error as { killed?: boolean }).killed === true) {

              resolve(withFiles(err(`[timed out after ${timeout}ms]\n${clamped}`)));
            } else if (error && typeof (error as { code?: number }).code === "number") {

              const missing = /No module named '([^']+)'/.exec(clamped)?.[1];

              const unknown = /NameError: name '([^']+)' is not defined/.exec(clamped)?.[1];
              const hint = missing
                ? `\n[the interpreter was ${JSON.stringify(python)}, which has no module "${missing}"; set IMBRA_GATEWAY_PYTHON, or "python" in ~/.config/imbra-gateway/config.json, to a Python that has it]`
                : unknown
                  ? statePath
                    ? `\n[nothing named "${unknown}" exists in this run's Python: each call starts from what the previous call kept, listed at the end of its output; define it in this script, or resend the code that made it]`
                    : `\n[nothing named "${unknown}" exists: each call here is a fresh interpreter, so send the whole script each time]`
                  : "";
              resolve(withFiles({ output: `[exit ${(error as { code: number }).code}]\n${clamped}${hint}`, isError: true }));
            } else if (error) {
              resolve(withFiles(err(`${error.message}\n${clamped}`)));
            } else {
              resolve(withFiles(ok(clamped || "(no output)")));
            }
          })();
        },
      );
    });
  },
};

export function libraryByName(roots: readonly string[]): Record<string, string> {
  const named: Record<string, string> = {};
  const nameOf = (path: string): string => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
  const counts = new Map<string, number>();
  for (const root of roots) counts.set(nameOf(root), (counts.get(nameOf(root)) ?? 0) + 1);
  for (const root of roots) {
    const name = nameOf(root);
    const parent = root.replace(/[\\/]+$/, "").split(/[\\/]/).slice(-2, -1)[0] ?? "";
    named[(counts.get(name) ?? 0) > 1 && parent ? `${name} (${parent})` : name] = root;
  }
  return named;
}

export function pythonBinDirectory(): string | undefined {
  const python = pythonInterpreter();
  return python.includes("/") ? dirname(python) : undefined;
}
