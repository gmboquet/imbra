import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { Evaluation, TrainingJob } from "./training.js";

export interface Incumbent {

  specialist: string;

  adapter: string | null;
  base: string;
  evaluation: Evaluation;
  promotedAt: string;

  recipeId: string;

  replaced?: { adapter: string | null; evaluation: Evaluation; promotedAt: string; recipeId: string };
}

export interface JobStore {

  record(job: TrainingJob): Promise<void>;
  jobs(): Promise<TrainingJob[]>;

  incumbents(): Promise<Incumbent[]>;
  serving(specialist: string): Promise<Incumbent | undefined>;

  promote(incumbent: Incumbent, replacedScoredAs?: Evaluation): Promise<void>;

  rollback(specialist: string): Promise<Incumbent | undefined>;

  closeInterrupted?(alive?: (pid: number) => boolean, now?: Date): Promise<number>;
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {

    return (error as { code?: string }).code === "EPERM";
  }
}

function parseJobs(raw: string): TrainingJob[] {

  const byId = new Map<string, TrainingJob>();
  for (const line of raw.split("\n")) {
    const text = line.trim();
    if (!text) continue;
    try {
      const job = JSON.parse(text) as TrainingJob;
      if (typeof job.id === "string") byId.set(job.id, job);
    } catch {

    }
  }
  return [...byId.values()];
}

export function createFileJobStore(jobsPath: string, incumbentsPath: string): JobStore {
  const readIncumbents = async (): Promise<Incumbent[]> => {
    try {
      const parsed = JSON.parse(await readFile(incumbentsPath, "utf8")) as unknown;
      return Array.isArray(parsed) ? (parsed as Incumbent[]) : [];
    } catch {

      return [];
    }
  };
  const writeIncumbents = async (rows: Incumbent[]): Promise<void> => {
    await mkdir(dirname(incumbentsPath), { recursive: true });
    await writeFile(incumbentsPath, JSON.stringify(rows, null, 2), "utf8");
  };

  return {
    async record(job): Promise<void> {
      await mkdir(dirname(jobsPath), { recursive: true });
      await appendFile(jobsPath, JSON.stringify(job) + "\n", "utf8");
    },
    async jobs(): Promise<TrainingJob[]> {
      try {
        return parseJobs(await readFile(jobsPath, "utf8"));
      } catch {
        return [];
      }
    },
    async closeInterrupted(alive = processAlive, now = new Date()): Promise<number> {
      let held: TrainingJob[];
      try {
        held = parseJobs(await readFile(jobsPath, "utf8"));
      } catch {
        return 0;
      }
      const open = held.filter((job) => (job.status === "running" || job.status === "queued") &&
        !(typeof job.pid === "number" && (job.pid === process.pid || alive(job.pid))));
      for (const job of open) {
        await appendFile(jobsPath, JSON.stringify({
          ...job,
          status: "failed",
          endedAt: now.toISOString(),
          error: job.status === "queued"
            ? "Never started: the daemon that queued it stopped first."
            : "Interrupted: the daemon running it stopped before it finished, and nothing it had fitted was kept.",
        }) + "\n", "utf8");
      }
      return open.length;
    },
    incumbents: readIncumbents,
    async serving(specialist): Promise<Incumbent | undefined> {
      return (await readIncumbents()).find((row) => row.specialist === specialist);
    },
    async promote(incumbent, replacedScoredAs): Promise<void> {
      const rows = await readIncumbents();
      const held = rows.find((row) => row.specialist === incumbent.specialist);
      const next: Incumbent = held
        ? {
            ...incumbent,
            replaced: {
              adapter: held.adapter,

              evaluation: replacedScoredAs ?? held.evaluation,
              promotedAt: held.promotedAt,
              recipeId: held.recipeId,
            },
          }
        : incumbent;
      await writeIncumbents([...rows.filter((row) => row.specialist !== incumbent.specialist), next]);
    },
    async rollback(specialist): Promise<Incumbent | undefined> {
      const rows = await readIncumbents();
      const held = rows.find((row) => row.specialist === specialist);
      if (!held) return undefined;
      const others = rows.filter((row) => row.specialist !== specialist);
      if (!held.replaced) {

        await writeIncumbents(others);
        return undefined;
      }
      const restored: Incumbent = {
        specialist,
        adapter: held.replaced.adapter,
        base: held.base,
        evaluation: held.replaced.evaluation,
        promotedAt: held.replaced.promotedAt,
        recipeId: held.replaced.recipeId,
      };
      await writeIncumbents([...others, restored]);
      return restored;
    },
  };
}

const SUMMARY_WIDTH = 300;

function firstLineOf(error: string | undefined): string {
  if (!error) return "no reason recorded";
  const [first = ""] = error.split("\n");
  const trimmed = first.trim();
  if (trimmed === "") return "no reason recorded";
  if (trimmed.length <= SUMMARY_WIDTH) return trimmed;

  const tail = trimmed.slice(-Math.floor(SUMMARY_WIDTH / 3)).replace(/^\S*\s+/, "");
  const head = trimmed.slice(0, SUMMARY_WIDTH - tail.length - 2).replace(/\s+\S*$/, "");
  return `${head}… ${tail}`;
}

export function renderJob(job: TrainingJob): string {
  const what = `${job.recipe.id} (${job.recipe.method}, ${job.target})`;
  if (job.status === "failed") return `${what}: failed — ${firstLineOf(job.error)}`;
  if (job.status === "succeeded" && job.evaluation) {
    return `${what}: ${job.evaluation.metric} ${job.evaluation.value} on ${job.evaluation.n} held out`;
  }
  return `${what}: ${job.status}`;
}
