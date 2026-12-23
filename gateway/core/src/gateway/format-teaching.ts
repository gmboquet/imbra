import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";

import { shippedAdapterDir, taughtAdapterDir, type FormatAdapter } from "./format-adapters.js";

export type ProposalState = "writing" | "proposed" | "failed" | "approved" | "discarded";

export interface TeachProposal {
  id: string;
  extension: string;
  sample: string;
  staging: string;
  runId: string | null;

  improving: { id: string; version: number } | null;
  note: string | null;
  at: string;
  state: ProposalState;

  sha256?: string;
  because?: string;
}

export const WORKBENCH_LIBRARIES = [
  "numpy", "scipy", "pandas", "matplotlib", "PIL (Pillow)", "h5py", "xarray", "segyio", "lasio",
  "geopandas", "pyogrio", "shapely", "rasterio", "openpyxl", "python-docx", "pypdf",
];

export function stagingRoot(workspaceRoot: string): string {
  return join(taughtAdapterDir(workspaceRoot), ".staging");
}

export function adapterIdFor(extension: string): string {
  return `taught-${extension.replace(/^\./, "").replace(/[^a-z0-9]+/g, "-").slice(0, 30) || "format"}`;
}

export async function sniff(path: string, bytes = 96): Promise<string> {
  const handle = await open(path, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(buffer, 0, bytes, 0);
    const head = buffer.subarray(0, bytesRead);
    const printable = [...head].map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("");
    return `${head.toString("hex").replace(/(..)/g, "$1 ").trim()}\n${printable}`;
  } finally {
    await handle.close();
  }
}

const CONTRACT = (extension: string, sample: string, libraries: readonly string[]): string => `# Writing a format adapter for \`${extension}\` files

An adapter is one Python script, \`adapter.py\`, in this folder. The workbench runs it as

    python adapter.py --path FILE

and it must print **one JSON object on the last line of stdout**:

    {"format": "<the format's name>",
     "text": "<one or two sentences: what this file is, in the format's own terms>",
     "facts": {"<name>": <number or short text>, ...},
     "images": [{"png": "<base64 PNG>", "caption": "<what the picture shows>"}],
     "limits": ["<what was not read or not shown>", ...]}

- \`images\` are pictures **of the data itself** — a section, a map, a curve, a table drawn as a
  figure — never decoration. At least one image or one fact is required; one clear picture is better
  than several.
- \`facts\` are the values the text was written from: counts, ranges, units, names, dates.
- \`limits\` say honestly what the preview leaves out (decimation, slices, skipped records).
- On failure, print one sentence to stderr and exit non-zero. Never print a guess as a reading.

\`_common.py\` in this folder does the plumbing: \`arguments()\`, \`figure()\`, \`png(fig)\`,
\`emit(format, text, facts, images, limits)\` and \`fail(message)\`. \`from _common import ...\` works
because the script runs with this folder as its working directory.

## Where it runs

In a sandbox: **no network**, and nothing writable but the temporary folder in \`TMPDIR\`. It is
stopped after 45 seconds. Read the file; do not change it. Use only libraries already installed in the
workbench Python: ${libraries.join(", ")}. Do not try to install anything.

## The file to read

\`${sample}\`

Its first bytes are in \`SNIFF.txt\`. Work out the format from its specification if you know it, from
the bytes if you do not, and say in \`limits\` what you are unsure of.

## When it works

Run \`python adapter.py --path "${sample}"\` from this folder and check that the last line parses as
JSON with at least one picture. Keep the script under about 300 lines. The workbench then runs it in
its sandbox, checks the output against this contract, and shows the person the picture; they decide
whether it is used for \`${extension}\` files from then on.
`;

export async function prepareTeaching(input: {
  workspaceRoot: string;
  sample: string;
  note: string | null;
  current: FormatAdapter | undefined;
}): Promise<{ proposal: TeachProposal; objective: string }> {
  const extension = extname(input.sample).toLowerCase();
  const id = `format-${randomUUID().slice(0, 8)}`;
  const staging = join(stagingRoot(input.workspaceRoot), id);
  await mkdir(staging, { recursive: true });
  await copyFile(join(shippedAdapterDir(), "_common.py"), join(staging, "_common.py"));
  await writeFile(join(staging, "CONTRACT.md"), CONTRACT(extension, input.sample, WORKBENCH_LIBRARIES), "utf8");
  await writeFile(join(staging, "SNIFF.txt"), await sniff(input.sample).catch(() => "(unreadable)"), "utf8");
  const improving = input.current ? { id: input.current.id, version: input.current.version } : null;
  if (input.current) await copyFile(input.current.entry, join(staging, "adapter.py"));
  const name = basename(input.sample);
  const objective = improving
    ? `Improve how this workspace shows ${extension} files: ${input.note ?? "the current preview is not good enough"}. ` +
      `The current adapter is ${join(staging, "adapter.py")} and the file it should read better is ${input.sample}. ` +
      `Read ${join(staging, "CONTRACT.md")} first, change adapter.py there, and run it on the file until it works.`
    : `Teach this workspace to show ${extension} files, starting with ${name}. ` +
      `Read ${join(staging, "CONTRACT.md")} first, write ${join(staging, "adapter.py")} as it describes, ` +
      `and run it on ${input.sample} until it prints a valid preview.` +
      (input.note ? ` What I want to see: ${input.note}` : "");
  return {
    proposal: {
      id, extension, sample: input.sample, staging, runId: null, improving, note: input.note,
      at: new Date().toISOString(), state: "writing",
    },
    objective,
  };
}

export async function readProposals(workspaceRoot: string): Promise<TeachProposal[]> {
  const root = stagingRoot(workspaceRoot);
  const found: TeachProposal[] = [];
  for (const name of await readdir(root).catch(() => [] as string[])) {
    const raw = await readFile(join(root, name, "proposal.json"), "utf8").catch(() => null);
    if (raw) {
      try { found.push(JSON.parse(raw) as TeachProposal); } catch {   }
    }
  }
  return found.sort((a, b) => a.at.localeCompare(b.at));
}

export async function writeProposal(proposal: TeachProposal): Promise<void> {
  const path = join(proposal.staging, "proposal.json");
  await writeFile(`${path}.tmp`, JSON.stringify(proposal, null, 1));
  await rename(`${path}.tmp`, path);
}

export async function digestOfScript(path: string): Promise<string> {
  return createHash("sha256").update(await readFile(path)).digest("hex");
}

export async function installAdapter(workspaceRoot: string, proposal: TeachProposal, reads: string, approvedBy: string | null): Promise<{ id: string; version: number; dir: string }> {
  const id = proposal.improving?.id.startsWith("taught-") ? proposal.improving.id : adapterIdFor(proposal.extension);
  const dir = join(taughtAdapterDir(workspaceRoot), id);
  let version = 1;
  const previous = await readFile(join(dir, "manifest.json"), "utf8").then((raw) => JSON.parse(raw) as { version?: number; extensions?: string[] }).catch(() => null);
  if (previous) {
    version = (previous.version ?? 1) + 1;
    const history = join(taughtAdapterDir(workspaceRoot), ".history", `${id}-v${previous.version ?? 1}`);
    await mkdir(join(taughtAdapterDir(workspaceRoot), ".history"), { recursive: true });
    await rm(history, { recursive: true, force: true });
    await rename(dir, history);
  }
  await mkdir(dir, { recursive: true });
  await copyFile(join(proposal.staging, "adapter.py"), join(dir, "adapter.py"));
  await copyFile(join(shippedAdapterDir(), "_common.py"), join(dir, "_common.py"));
  const extensions = [...new Set([proposal.extension, ...(previous?.extensions ?? [])])];
  await writeFile(join(dir, "manifest.json"), JSON.stringify({
    id, entry: "adapter.py", extensions, reads: reads.slice(0, 300), version,
    sha256: proposal.sha256, approved_at: new Date().toISOString(), ...(approvedBy ? { approved_by: approvedBy } : {}),
    written_in: proposal.runId, sample: proposal.sample, proposal: proposal.id,
  }, null, 1));
  return { id, version, dir };
}
