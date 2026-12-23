import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Authority } from "../contracts/models.js";

export type RoutineTrigger =

  | { kind: "interval"; seconds: number }

  | { kind: "event"; event: string };

export interface Routine {
  id: string;

  objective: string;
  trigger: RoutineTrigger;

  owner: string;
  authority: Authority;
  enabled: boolean;

  lastRunAt?: string;

  lastOutcome?: "satisfied" | "failed" | "skipped";

  consecutiveFailures?: number;
  createdAt: string;
}

export const FAILURE_LIMIT = 5;

export const MIN_INTERVAL_SECONDS = 60;

export function validateRoutine(r: Routine): string | undefined {
  if (!r.id.trim()) return "a routine needs an id";
  if (!r.objective.trim()) return "a routine needs an objective — what it should actually do";
  if (r.trigger.kind === "interval") {
    if (!Number.isFinite(r.trigger.seconds) || r.trigger.seconds < MIN_INTERVAL_SECONDS) {
      return `interval must be at least ${MIN_INTERVAL_SECONDS}s; anything shorter is a loop, not a schedule`;
    }
  } else if (!r.trigger.event.trim()) {
    return "an event trigger needs an event name";
  }

  const risky = r.authority.allowed_effects.filter((e) => e === "external" || e === "privileged");
  if (risky.length > 0) {
    return (
      `a routine may not hold ${risky.join(" or ")} effects: it runs unattended, so there is nobody ` +
      `to approve them. Narrow the envelope, or run this as an interactive session.`
    );
  }
  return undefined;
}

export function isDue(r: Routine, now: Date, firedEvents: readonly string[] = []): boolean {
  if (!r.enabled) return false;
  if ((r.consecutiveFailures ?? 0) >= FAILURE_LIMIT) return false;
  if (r.trigger.kind === "event") return firedEvents.includes(r.trigger.event);
  if (!r.lastRunAt) return true;
  const elapsed = (now.getTime() - Date.parse(r.lastRunAt)) / 1000;
  return elapsed >= r.trigger.seconds;
}

export function due(routines: Routine[], now: Date, firedEvents: readonly string[] = []): Routine[] {
  return routines
    .filter((r) => isDue(r, now, firedEvents))

    .sort((a, b) => Date.parse(a.lastRunAt ?? "1970-01-01") - Date.parse(b.lastRunAt ?? "1970-01-01"));
}

export function recordRun(r: Routine, outcome: NonNullable<Routine["lastOutcome"]>, at: Date): Routine {
  const failures = outcome === "failed" ? (r.consecutiveFailures ?? 0) + 1 : 0;
  return {
    ...r,
    lastRunAt: at.toISOString(),
    lastOutcome: outcome,
    consecutiveFailures: failures,

    enabled: failures >= FAILURE_LIMIT ? false : r.enabled,
  };
}

export interface RoutineStore {
  list(): Promise<Routine[]>;
  put(routine: Routine): Promise<void>;
  remove(id: string): Promise<void>;
}

export function createFileRoutineStore(root: string): RoutineStore {
  const path = join(root, "routines.json");
  const read = async (): Promise<Routine[]> => {
    try {
      return JSON.parse(await readFile(path, "utf8")) as Routine[];
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
  };
  const write = async (routines: Routine[]): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });

    const tmp = `${path}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(routines, null, 2), "utf8");
    await rename(tmp, path);
  };
  return {
    list: read,
    async put(routine): Promise<void> {
      const invalid = validateRoutine(routine);
      if (invalid) throw new Error(`routine "${routine.id}": ${invalid}`);
      const all = await read();
      const i = all.findIndex((r) => r.id === routine.id);
      if (i >= 0) all[i] = routine;
      else all.push(routine);
      await write(all);
    },
    async remove(id): Promise<void> {
      await write((await read()).filter((r) => r.id !== id));
    },
  };
}
