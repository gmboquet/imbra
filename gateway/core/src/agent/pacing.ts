import { cpus, loadavg } from "node:os";

export type Pace = "idle" | "fast";

export const DEFAULT_PACE: Pace = "idle";

export function readPace(value: unknown): Pace {

  return value === "fast" ? "fast" : "idle";
}

export function busyness(load = loadavg()[0] ?? 0, cores = cpus().length || 1): number {
  return load / effectiveCores(cores);
}

export const CORES_CAP = 8;

export function effectiveCores(cores: number): number {
  return Math.max(1, Math.min(cores, CORES_CAP));
}

export const BUSY = 0.6;

export const QUIET = 0.4;

export interface PacingState {
  waiting: boolean;

  baseline?: number | null;

  since?: number;
}

export const BASELINE_PATIENCE = 30;

export function observe(load: number, state: PacingState): PacingState {
  const held = state.baseline;
  if (held === null || held === undefined) return { ...state, baseline: load, since: 0 };
  if (load < held) return { ...state, baseline: load, since: 0 };
  const since = (state.since ?? 0) + 1;
  if (since < BASELINE_PATIENCE) return { ...state, since };

  return { ...state, baseline: held + (load - held) * 0.25, since: 0 };
}

export function pause(
  pace: Pace,
  load: number,
  cores: number,
  state: PacingState = { waiting: false },
): { wait: boolean; state: PacingState; because: string } {
  if (pace === "fast") {
    return { wait: false, state: { waiting: false }, because: "Running as fast as the machine allows." };
  }
  const observed = observe(load, state);
  const quiet = observed.baseline ?? load;

  const busy = Math.max(0, load - quiet) / effectiveCores(cores);
  const threshold = state.waiting ? QUIET : BUSY;
  const wait = busy > threshold;
  return {
    wait,
    state: { ...observed, waiting: wait },
    because: wait
      ? `Waiting: the machine is ${(busy * 100).toFixed(0)}% busier than its quiet level, and indexing yields above ${(threshold * 100).toFixed(0)}%.`
      : `Working: the machine is near its quiet level (load ${load.toFixed(1)}, normally about ${quiet.toFixed(1)}).`,
  };
}

export async function waitForQuiet(
  pace: Pace,
  options: {
    signal?: AbortSignal;
    sleep?: (ms: number) => Promise<void>;
    sample?: () => { load: number; cores: number };
    everyMs?: number;
    giveUpAfterMs?: number;
    state?: PacingState;

    onWaiting?: (waitedMs: number, because: string) => void;
  } = {},
): Promise<{ waitedMs: number; state: PacingState; because: string }> {
  const state = options.state ?? { waiting: false };
  if (pace === "fast") return { waitedMs: 0, state, because: "Running as fast as the machine allows." };

  const every = options.everyMs ?? 4000;
  const giveUp = options.giveUpAfterMs ?? 5 * 60_000;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const sample = options.sample ?? (() => ({ load: loadavg()[0] ?? 0, cores: cpus().length || 1 }));

  let waited = 0;
  let carried = state;
  for (;;) {
    const { load, cores } = sample();
    const decision = pause(pace, load, cores, carried);
    carried = decision.state;
    if (!decision.wait) return { waitedMs: waited, state: carried, because: decision.because };
    if (options.signal?.aborted) return { waitedMs: waited, state: carried, because: "Stopped while waiting for the machine to be free." };
    if (waited >= giveUp) {
      return {
        waitedMs: waited,

        state: { ...carried, waiting: false },
        because: `The machine has been busy for ${Math.round(waited / 60_000)} minutes, so one file is being read anyway to make some progress.`,
      };
    }
    if (waited === 0) options.onWaiting?.(0, decision.because);
    await sleep(every);
    waited += every;
    options.onWaiting?.(waited, decision.because);
  }
}
