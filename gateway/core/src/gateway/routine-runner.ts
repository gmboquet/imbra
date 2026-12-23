import { due, recordRun, type Routine, type RoutineStore } from "../agent/routines.js";

export const TICK_MS = 30_000;

export interface RunnerOptions {
  store: RoutineStore;

  submit: (routine: Routine) => Promise<"satisfied" | "failed" | "skipped">;

  report?: (event: RoutineEvent) => void;
  now?: () => Date;
}

export type RoutineEvent =
  | { type: "routine_started"; id: string; objective: string }
  | { type: "routine_finished"; id: string; outcome: "satisfied" | "failed" | "skipped" }

  | { type: "routine_disabled"; id: string; consecutiveFailures: number };

export interface RoutineRunner {

  tick(firedEvents?: readonly string[]): Promise<number>;

  start(): void;

  stop(): void;
}

export function createRoutineRunner(options: RunnerOptions): RoutineRunner {
  const now = options.now ?? (() => new Date());
  let timer: ReturnType<typeof setInterval> | null = null;

  let running = false;

  const tick = async (firedEvents: readonly string[] = []): Promise<number> => {
    if (running) return 0;
    running = true;
    let ran = 0;
    try {
      const routines = await options.store.list().catch(() => []);
      for (const routine of due([...routines], now(), firedEvents)) {
        options.report?.({ type: "routine_started", id: routine.id, objective: routine.objective });
        let outcome: "satisfied" | "failed" | "skipped";
        try {
          outcome = await options.submit(routine);
        } catch {

          outcome = "failed";
        }
        const updated = recordRun(routine, outcome, now());
        await options.store.put(updated).catch(() => undefined);
        ran += 1;
        options.report?.({ type: "routine_finished", id: routine.id, outcome });

        if (routine.enabled && !updated.enabled) {
          options.report?.({
            type: "routine_disabled",
            id: routine.id,
            consecutiveFailures: updated.consecutiveFailures ?? 0,
          });
        }
      }
    } finally {
      running = false;
    }
    return ran;
  };

  return {
    tick,
    start(): void {
      if (timer) return;
      timer = setInterval(() => void tick(), TICK_MS);

      timer.unref?.();
    },
    stop(): void {
      if (!timer) return;
      clearInterval(timer);
      timer = null;
    },
  };
}
