import { execFile } from "node:child_process";
import { cpus, loadavg } from "node:os";

import { NO_TRAINER } from "./train-run.js";
import type { TrainingJob } from "./training.js";

export const SELF_TRAINED = ["reply-style", "tool-call-reasoner", "tool-call-formatter", "page-reader"] as const;
export type SelfTrainedSpecialist = (typeof SELF_TRAINED)[number];

export interface SpecialistEvidence {
  specialist: SelfTrainedSpecialist;

  examples: number;

  pinned: number;

  notReady?: string;
}

export interface MachineState {
  trainerAvailable: boolean;

  fitRunning: boolean;

  busy: string | null;

  sinceActivityMs: number | null;

  onBattery: boolean | null;
}

export interface SelfTrainingPolicy {

  idleMs: number;

  intervalMs: number;

  growth: number;

  leastNew: number;

  minHeldOut: number;
}

export const SELF_TRAINING_POLICY: SelfTrainingPolicy = {
  idleMs: 30 * 60_000,
  intervalMs: 24 * 60 * 60_000,
  growth: 0.25,
  leastNew: 20,
  minHeldOut: 20,
};

const MAX_TEST_ROWS = 300;

export function expectedHeldOut(examples: number, pinned: number): number {
  const pinnedIn = Math.min(pinned, MAX_TEST_ROWS);
  const sampled = Math.max(0, examples - pinned);
  if (sampled === 0) return pinnedIn;
  return pinnedIn + Math.min(MAX_TEST_ROWS - pinnedIn, Math.max(1, Math.round(sampled * 0.2)));
}

export const YIELDED = "Set aside for a person's run: automatic training yields to anything a person starts.";

export function lastAttempt(jobs: readonly TrainingJob[], specialist: SelfTrainedSpecialist): TrainingJob | undefined {
  return jobs
    .filter((job) => job.recipe.id.startsWith(`${specialist}-`) && job.status !== "queued" && job.status !== "running")
    .filter((job) => job.error !== YIELDED && !(job.status === "failed" && (job.error ?? "").startsWith(NO_TRAINER)))
    .sort((a, b) => (a.endedAt ?? a.startedAt ?? "").localeCompare(b.endedAt ?? b.startedAt ?? ""))
    .at(-1);
}

export type SelfTrainingDecision =
  | { start: true; specialist: SelfTrainedSpecialist; because: string; waiting: WaitingSpecialist[] }
  | { start: false; because: string; waiting: WaitingSpecialist[] };

export interface WaitingSpecialist {
  specialist: SelfTrainedSpecialist;
  because: string;

  ready?: true;
}

function hoursAgo(ms: number): string {
  const hours = ms / 3_600_000;
  return hours < 1 ? `${Math.max(1, Math.round(ms / 60_000))} min ago` : `${hours.toFixed(hours < 10 ? 1 : 0)} h ago`;
}

function whyNot(
  evidence: SpecialistEvidence,
  jobs: readonly TrainingJob[],
  now: Date,
  policy: SelfTrainingPolicy,
): string | null {
  if (evidence.notReady) return evidence.notReady;
  const heldOut = expectedHeldOut(evidence.examples, evidence.pinned);
  if (heldOut < policy.minHeldOut) {
    return `a fit on ${evidence.examples} examples would hold out ${heldOut}, and the gate judges nothing on fewer than ` +
      `${policy.minHeldOut}`;
  }
  const last = lastAttempt(jobs, evidence.specialist);
  if (!last) return null;
  const at = Date.parse(last.endedAt ?? last.startedAt ?? "");
  if (Number.isFinite(at) && now.getTime() - at < policy.intervalMs) {
    return `last fitted ${hoursAgo(now.getTime() - at)}; an automatic fit repeats at most once a day`;
  }

  const before = last.qualification?.corpusDigests.length;
  if (before === undefined || last.status !== "succeeded") return null;
  const wanted = Math.max(Math.ceil(before * (1 + policy.growth)), before + policy.leastNew);
  if (evidence.examples < wanted) {
    return `${evidence.examples} examples against ${before} at the last fit (${last.decision?.promote ? "promoted" : "not promoted"}); ` +
      `the same procedure is worth repeating at ${wanted}`;
  }
  return null;
}

export function machineWait(machine: MachineState, policy: SelfTrainingPolicy = SELF_TRAINING_POLICY): string | null {
  if (!machine.trainerAvailable) return "no trainer is nominated on this machine";
  if (machine.fitRunning) return "a fit is already running";
  if (machine.busy) return `waiting: ${machine.busy}`;
  if (machine.onBattery === true) return "waiting for mains power: a fit on battery stalls when the machine sleeps";
  if (machine.sinceActivityMs !== null && machine.sinceActivityMs < policy.idleMs) {
    const left = Math.ceil((policy.idleMs - machine.sinceActivityMs) / 60_000);
    return `waiting for the machine to be idle: something ran ${hoursAgo(machine.sinceActivityMs)}, and fits wait ${left} min more`;
  }
  return null;
}

export function nextFit(
  evidence: readonly SpecialistEvidence[],
  jobs: readonly TrainingJob[],
  machine: MachineState,
  now: Date = new Date(),
  policy: SelfTrainingPolicy = SELF_TRAINING_POLICY,
): SelfTrainingDecision {
  const waiting: WaitingSpecialist[] = [];
  const stop = (because: string): SelfTrainingDecision => ({ start: false, because, waiting });
  const wait = machineWait(machine, policy);
  if (wait) return stop(wait);
  const ordered = [...evidence].sort((a, b) => SELF_TRAINED.indexOf(a.specialist) - SELF_TRAINED.indexOf(b.specialist));
  for (const item of ordered) {
    const reason = whyNot(item, jobs, now, policy);
    if (reason === null) {
      const last = lastAttempt(jobs, item.specialist);
      const before = last?.qualification?.corpusDigests.length;
      return {
        start: true,
        specialist: item.specialist,
        waiting,
        because: last === undefined
          ? `${item.examples} examples and no fit yet`
          : before !== undefined
            ? `${item.examples} examples, ${item.examples - before} more than the fit of ${(last.endedAt ?? "").slice(0, 10)}`
            : `${item.examples} examples; the last attempt (${(last.endedAt ?? last.startedAt ?? "").slice(0, 10)}) measured nothing`,
      };
    }
    waiting.push({ specialist: item.specialist, because: reason });
  }
  return stop(waiting.length === 0 ? "nothing can be fitted here" : "no specialist has anything new to learn from yet");
}

export function standings(
  evidence: readonly SpecialistEvidence[],
  jobs: readonly TrainingJob[],
  now: Date = new Date(),
  policy: SelfTrainingPolicy = SELF_TRAINING_POLICY,
): WaitingSpecialist[] {
  return [...evidence]
    .sort((a, b) => SELF_TRAINED.indexOf(a.specialist) - SELF_TRAINED.indexOf(b.specialist))
    .map((item): WaitingSpecialist => {
      const reason = whyNot(item, jobs, now, policy);
      return reason === null
        ? { specialist: item.specialist, because: `${item.examples} examples, enough to fit; it waits for the machine`, ready: true }
        : { specialist: item.specialist, because: reason };
    });
}

export function heavyLoad(load: readonly number[] = loadavg(), cores: number = cpus().length): string | null {
  const minute = load[0] ?? 0;
  const share = cores > 0 ? minute / cores : 0;
  return share > 0.5 ? `the machine is busy with other work (load ${minute.toFixed(1)} on ${cores} cores)` : null;
}

export async function onBattery(platform: NodeJS.Platform = process.platform): Promise<boolean | null> {
  if (platform !== "darwin") return null;
  return new Promise((resolve) => {
    execFile("pmset", ["-g", "ps"], { timeout: 3_000 }, (error, stdout) => {
      if (error) {
        resolve(null);
        return;
      }
      resolve(/'Battery Power'/.test(stdout) ? true : /'AC Power'/.test(stdout) ? false : null);
    });
  });
}
