import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { type AnsweredPage } from "./optical-accuracy.js";
import { readOptically, type OpticalOptions } from "./optical-text.js";

const run = promisify(execFile);

export type RenderPage = (text: string, into: string) => Promise<string | null>;

export async function renderWithQuartz(text: string, into: string): Promise<string | null> {
  const source = join(into, "page.txt");
  const pdf = join(into, "page.pdf");
  const png = join(into, "page.png");
  await writeFile(source, text.endsWith("\n") ? text : `${text}\n`, "utf8");
  try {
    const { stdout } = await run("cupsfilter", [source], { timeout: 30_000, maxBuffer: 64 * 1024 * 1024, encoding: "buffer" });
    await writeFile(pdf, stdout);

    await run("sips", ["-s", "format", "png", "--resampleWidth", "1224", pdf, "--out", png], {
      timeout: 30_000,
    });
    return png;
  } catch {
    return null;
  }
}

export async function rendererAvailable(render: RenderPage = renderWithQuartz): Promise<boolean> {
  const into = await mkdtemp(join(tmpdir(), "optical-probe-"));
  try {
    return (await render("probe", into)) !== null;
  } finally {
    await rm(into, { recursive: true, force: true });
  }
}

export function probeSlice<T>(passages: readonly T[], offset: number, want: number): T[] {
  if (passages.length === 0 || want <= 0) return [];
  if (passages.length <= want) return [...passages];
  const from = ((offset % passages.length) + passages.length) % passages.length;
  return Array.from({ length: want }, (_, i) => passages[(from + i) % passages.length]!);
}

export interface ProbeOptions extends OpticalOptions {
  render?: RenderPage;
}

export async function probePages(
  passages: readonly string[],
  options: ProbeOptions = {},
): Promise<AnsweredPage[]> {
  const render = options.render ?? renderWithQuartz;
  const answered: AnsweredPage[] = [];
  for (const truth of passages) {
    if (truth.trim().length < 40) continue;
    const into = await mkdtemp(join(tmpdir(), "optical-probe-"));
    try {
      const image = await render(truth, into);
      if (image === null) continue;
      const read = await readOptically(image, options);
      if (read === null) continue;
      answered.push({ recognised: read.text, truth, claimed: read.confidence });
    } finally {
      await rm(into, { recursive: true, force: true });
    }
  }
  return answered;
}
