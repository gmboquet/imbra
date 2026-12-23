import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, normalize, relative, sep } from "node:path";

import { SKIP_DIRS } from "../agent/directory-index.js";
import { heavyToRead, type IndexStep } from "../agent/index-directory.js";
import { readPace, type Pace } from "../agent/pacing.js";

export class IndexJobError extends Error {}

export type JobState = "queued" | "reading" | "waiting" | "paused" | "stopping" | "done" | "failed" | "stopped";

export type JobPurpose = "read" | "rehear" | "reread";

export type JobOrigin = "person" | "background";

export interface IndexJob {
  jobId: string;
  path: string;
  purpose: JobPurpose;
  origin: JobOrigin;
  state: JobState;
  pace: Pace;

  visionModel: string | null;
  language: string | null;

  done: number;
  total: number | null;

  more: boolean;

  doing: string | null;
  step: string | null;

  stepCode: IndexStep["code"] | null;
  stepValues: Record<string, string | number> | null;

  startedAt: string;

  readingSince: string | null;
  endedAt: string | null;

  waitedMs: number;

  report: unknown | null;

  error: string | null;

  errorDetail: string | null;
}

export interface RunOptions {
  path: string;
  purpose: JobPurpose;

  origin: JobOrigin;
  pace: Pace;
  visionModel?: string;
  language?: string;
  signal: AbortSignal;
  onProgress: (progress: { path: string; done: number; total: number; doing?: string; step?: IndexStep; more?: boolean }) => void;

  beforeEachFile: (file?: { heavy: boolean }) => Promise<{ waitedMs: number }>;
}

export interface AddOptions {
  origin?: JobOrigin;
  visionModel?: string | undefined;
  language?: string | undefined;

  folder?: boolean;

  jobId?: string;
  startedAt?: string;

  hadMs?: number;
}

export interface IndexJobsOptions {

  journal?: string;

  light?: (path: string) => boolean;

  turnMs?: number;

  shareMs?: number;

  now?: () => number;
}

export const TURN_MS = 2 * 60_000;

export const SHARE_MS = 15 * 60_000;

export function oneLightFile(path: string): boolean {
  try {
    return statSync(path).isFile() && !heavyToRead(extname(path));
  } catch {
    return false;
  }
}

const OUTSTANDING: ReadonlySet<JobState> = new Set(["queued", "reading", "waiting", "paused", "stopping"]);

const FINISHED: ReadonlySet<JobState> = new Set(["done", "failed", "stopped"]);

export const KEPT_FINISHED = 20;

const BRIEF_FAILED = 10;

export function folderKey(path: string): string {
  const trimmed = path.trim();
  if (trimmed === "") return "";
  const normal = normalize(trimmed);
  return normal.length > 1 ? normal.replace(/[\\/]+$/, "") || sep : normal;
}

function walkedWithin(inner: string, outer: string): boolean {
  const rel = relative(outer, inner);
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false;

  return rel.split(/[\\/]/).every((part) => part !== "" && !part.startsWith(".") && !SKIP_DIRS.has(part));
}

export function briefIndexJob(job: IndexJob): IndexJob {
  return { ...job, report: briefReport(job.report) };
}

function briefReport(report: unknown): Record<string, unknown> | null {
  if (!report || typeof report !== "object" || Array.isArray(report)) return null;
  const brief: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(report as Record<string, unknown>)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") brief[key] = value;
    else if (Array.isArray(value)) brief[`${key}Count`] = value.length;
    else if (value && typeof value === "object") {
      for (const [part, count] of Object.entries(value as Record<string, unknown>)) {
        if (typeof count === "number") brief[`${key}${part.charAt(0).toUpperCase()}${part.slice(1)}`] = count;
      }
    }
  }
  const failed = (report as { failed?: unknown }).failed;
  if (Array.isArray(failed)) brief["failed"] = failed.slice(0, BRIEF_FAILED);
  return brief;
}

export function plainIndexError(error: unknown, path: string): string {
  const code = typeof (error as { code?: unknown } | null)?.code === "string" ? (error as { code: string }).code : "";
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const is = (name: string): boolean => code === name || new RegExp(`\\b${name}\\b`).test(message);
  if (is("ENOENT")) {
    return `There is nothing at ${path} any more. It may have been moved, renamed or deleted, or the disk it is on is not connected.`;
  }
  if (is("EPERM") || is("EACCES")) {
    return `This machine will not let the daemon read ${path}. On macOS, grant Full Disk Access to the program running the daemon in System Settings › Privacy & Security, or move the files somewhere it can read.`;
  }
  if (is("ENOTDIR")) return `Part of ${path} is a file where a folder was expected, so it cannot be read.`;
  if (is("ENOSPC")) return "The disk is full, so what was read could not be written down. Free some space, then add the folder again.";
  if (is("EMFILE") || is("ENFILE")) return "Too many files were open at once. Add the folder again in a minute.";
  if (is("ENAMETOOLONG")) return `A name inside ${path} is longer than this machine can open.`;
  if (is("EIO")) return `The disk holding ${path} could not be read. It may be failing, or have been disconnected.`;
  if (/targets a different bundle revision/.test(message)) {
    return "Something else wrote to the store while this read was being saved, so it was not saved. Add the folder again; files already held are not read twice.";
  }
  return message.trim() || "The folder could not be read, and no reason was given.";
}

interface Running {
  job: IndexJob;
  controller: AbortController;

  yielding: boolean;

  stopping: boolean;

  began: number;

  between: boolean;
}

export class IndexJobs {
  private readonly jobs = new Map<string, IndexJob>();
  private readonly order: string[] = [];
  private running: Running | null = null;
  private readonly run: (options: RunOptions) => Promise<unknown>;
  private readonly waitFor: (pace: Pace, signal: AbortSignal, onWaiting: (ms: number) => void) => Promise<number>;
  private readonly waiters = new Map<string, Set<(job: IndexJob) => void>>();

  private readonly journal: string | null;
  private writing: Promise<void> = Promise.resolve();
  private readonly light: (path: string) => boolean;

  private readonly lightness = new Map<string, boolean>();
  private readonly turnMs: number;
  private readonly shareMs: number;

  private readonly hadMs = new Map<string, number>();
  private readonly now: () => number;

  private turnTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    run: (options: RunOptions) => Promise<unknown>,

    waitFor: (pace: Pace, signal: AbortSignal, onWaiting: (ms: number) => void) => Promise<number> = async () => 0,
    options: IndexJobsOptions = {},
  ) {
    this.run = run;
    this.waitFor = waitFor;
    this.journal = options.journal ?? null;
    this.light = options.light ?? (() => false);
    this.turnMs = options.turnMs ?? TURN_MS;
    this.shareMs = options.shareMs ?? SHARE_MS;
    this.now = options.now ?? Date.now;
  }

  async resume(): Promise<number> {
    if (!this.journal) return 0;
    let held: Array<Record<string, unknown>> = [];
    try {
      const parsed = JSON.parse(await readFile(this.journal, "utf8")) as { outstanding?: unknown };
      held = Array.isArray(parsed.outstanding) ? parsed.outstanding.filter((entry) => entry && typeof entry === "object") : [];
    } catch {
      return 0;
    }
    let resumed = 0;
    const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);

    this.gathering = true;
    try {
      for (const entry of held) {
        const path = text(entry["path"]);
        if (path === undefined) continue;
        const jobId = text(entry["jobId"]);
        this.add(path, entry["pace"], entry["purpose"] === "rehear" || entry["purpose"] === "reread" ? entry["purpose"] : "read", {
          origin: entry["origin"] === "person" ? "person" : "background",
          visionModel: text(entry["visionModel"]),
          language: text(entry["language"]),
          ...(jobId !== undefined && /^index-[\w-]+$/.test(jobId) ? { jobId } : {}),
          ...(text(entry["startedAt"]) !== undefined ? { startedAt: text(entry["startedAt"])! } : {}),
          ...(typeof entry["hadMs"] === "number" && Number.isFinite(entry["hadMs"]) && entry["hadMs"] > 0 ? { hadMs: entry["hadMs"] } : {}),
        });
        resumed += 1;
      }
    } finally {
      this.gathering = false;
    }
    void this.pump();
    return resumed;
  }

  private remember(): void {
    const journal = this.journal;
    if (!journal) return;

    const outstanding = this.list()
      .filter((job) => OUTSTANDING.has(job.state) && job.state !== "stopping")
      .map((job) => ({
        jobId: job.jobId,
        path: job.path,
        pace: job.pace,
        purpose: job.purpose,
        origin: job.origin,
        startedAt: job.startedAt,
        ...(this.had(job) > 0 ? { hadMs: Math.round(this.had(job)) } : {}),
        ...(job.visionModel !== null ? { visionModel: job.visionModel } : {}),
        ...(job.language !== null ? { language: job.language } : {}),
      }));
    this.writing = this.writing.then(async () => {
      await mkdir(dirname(journal), { recursive: true });
      await writeFile(`${journal}.tmp`, JSON.stringify({ schema_version: "1.0.0", outstanding }));
      await rename(`${journal}.tmp`, journal);
    }).catch(() => undefined);
  }

  async settled(): Promise<void> {
    await this.writing;
  }

  private closing = false;

  private gathering = false;

  private idleWaiters: Array<() => void> = [];

  async close(): Promise<void> {
    this.closing = true;
    if (this.turnTimer) clearTimeout(this.turnTimer);
    this.turnTimer = null;
    if (this.running) {
      const wound = new Promise<void>((resolve) => this.idleWaiters.push(resolve));
      this.running.controller.abort();
      await wound;
    }
    this.remember();
    await this.settled();
  }

  add(path: string, pace: unknown = undefined, purpose: JobPurpose = "read", options: AddOptions = {}): IndexJob {
    const wanted = path.trim();
    if (wanted === "") throw new IndexJobError("a job needs a folder");
    if (options.jobId !== undefined) {
      const kept = this.jobs.get(options.jobId);
      if (kept) return kept;
    }
    const key = folderKey(wanted);
    const asked = readPace(pace);
    const origin: JobOrigin = options.origin ?? "background";
    const visionModel = options.visionModel?.trim() || null;
    const language = options.language?.trim() || null;

    const alike = (job: IndexJob): boolean =>
      OUTSTANDING.has(job.state) && job.state !== "stopping" && job.purpose === purpose &&
      job.visionModel === visionModel && job.language === language;
    const same = this.list().find((job) => alike(job) && folderKey(job.path) === key);
    if (same) {
      this.raise(same, asked, origin);
      return same;
    }
    const holder = options.folder === true
      ? this.list().find((job) =>
          alike(job) && (job.state === "queued" || job.state === "paused") &&

          (asked === "idle" || job.pace === "fast") && walkedWithin(key, folderKey(job.path)))
      : undefined;
    if (holder) {
      this.raise(holder, "idle", origin);
      return holder;
    }

    const job: IndexJob = {
      jobId: options.jobId ?? `index-${randomUUID()}`,
      path: wanted,
      purpose,
      origin,
      state: "queued",
      pace: asked,
      visionModel,
      language,
      done: 0,
      total: null,
      more: false,
      doing: null,
      step: null,
      stepCode: null,
      stepValues: null,
      startedAt: options.startedAt ?? new Date().toISOString(),
      readingSince: null,
      endedAt: null,
      waitedMs: 0,
      report: null,
      error: null,
      errorDetail: null,
    };
    this.jobs.set(job.jobId, job);
    this.order.push(job.jobId);
    if (options.hadMs !== undefined && options.hadMs > 0) this.hadMs.set(job.jobId, options.hadMs);
    this.remember();
    void this.pump();
    return job;
  }

  private raise(job: IndexJob, pace: Pace, origin: JobOrigin): void {
    let changed = false;
    if (origin === "person" && job.origin !== "person") {
      job.origin = "person";
      changed = true;
    }
    if (pace === "fast" && job.pace !== "fast") {

      job.pace = "fast";
      changed = true;
    }
    if (!changed) return;
    this.remember();
    void this.pump();
  }

  list(): IndexJob[] {
    return this.order.map((id) => this.jobs.get(id)!).filter(Boolean);
  }

  get(jobId: string): IndexJob | null {
    return this.jobs.get(jobId) ?? null;
  }

  isOutstanding(jobId: string): boolean {
    const job = this.jobs.get(jobId);
    return job !== undefined && OUTSTANDING.has(job.state);
  }

  finished(jobId: string, signal?: AbortSignal): Promise<IndexJob | null> {
    const job = this.jobs.get(jobId);
    if (!job) return Promise.resolve(null);
    if (FINISHED.has(job.state)) return Promise.resolve(job);
    return new Promise((resolve) => {
      const waiting = this.waiters.get(jobId) ?? new Set<(job: IndexJob) => void>();
      this.waiters.set(jobId, waiting);
      const settle = (finished: IndexJob | null): void => {
        waiting.delete(done);
        if (waiting.size === 0) this.waiters.delete(jobId);
        signal?.removeEventListener("abort", abandon);
        resolve(finished);
      };
      const done = (finished: IndexJob): void => settle(finished);
      const abandon = (): void => settle(null);
      waiting.add(done);
      if (signal?.aborted) abandon();
      else signal?.addEventListener("abort", abandon, { once: true });
    });
  }

  stop(jobId: string): IndexJob | null {
    const job = this.jobs.get(jobId);
    if (!job) return null;
    if (job.state === "queued" || job.state === "paused") {
      job.state = "stopped";
      this.finish(job);
      this.remember();
      return job;
    }
    const running = this.running;
    if (running?.job.jobId === jobId && !running.stopping) {
      running.stopping = true;
      job.state = "stopping";
      running.controller.abort();
      this.remember();
    }
    return job;
  }

  get busy(): boolean {
    return this.running !== null || this.list().some((job) => job.state === "queued" || job.state === "paused");
  }

  get personWaiting(): boolean {
    return this.list().some((job) => OUTSTANDING.has(job.state) && job.state !== "stopping" && (job.origin === "person" || job.pace === "fast"));
  }

  private upkeepHolds = 0;

  get upkeepHeld(): boolean {
    return this.upkeepHolds > 0;
  }

  holdUpkeep(): () => void {
    this.upkeepHolds += 1;
    this.standAside();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.upkeepHolds -= 1;
      if (this.upkeepHolds === 0) void this.pump();
    };
  }

  private held(job: IndexJob): boolean {
    return this.upkeepHolds > 0 && job.origin !== "person" && job.pace !== "fast";
  }

  private rank(job: IndexJob): number {
    return job.pace === "fast" ? 0 : job.origin === "person" ? 1 : 2;
  }

  private isLight(job: IndexJob): boolean {
    let light = this.lightness.get(job.jobId);
    if (light === undefined) {
      light = this.light(job.path);
      this.lightness.set(job.jobId, light);
    }
    return light;
  }

  private had(job: IndexJob): number {
    const turn = this.running?.job === job ? Math.max(0, this.now() - this.running.began) : 0;
    return (this.hadMs.get(job.jobId) ?? 0) + turn;
  }

  private alike(a: IndexJob, b: IndexJob): boolean {
    return this.rank(a) === this.rank(b) && this.isLight(a) === this.isLight(b);
  }

  private goesBefore(a: IndexJob, b: IndexJob): boolean {
    const [ra, rb] = [this.rank(a), this.rank(b)];
    if (ra !== rb) return ra < rb;
    if (this.isLight(a) !== this.isLight(b)) return this.isLight(a);
    return this.had(a) + this.shareMs < this.had(b);
  }

  private nextUp(): IndexJob | undefined {
    let best: IndexJob | undefined;
    for (const job of this.list()) {
      if (job.state !== "queued" && job.state !== "paused") continue;
      if (this.held(job)) continue;
      if (best === undefined || this.goesBefore(job, best)) best = job;
    }
    return best;
  }

  private standAside(): void {
    const running = this.running;

    if (!running || running.controller.signal.aborted || running.stopping || running.job.pace === "fast") return;

    if (this.held(running.job)) {
      running.yielding = true;
      running.controller.abort();
      return;
    }

    const waiting = this.list().filter((job) => job.state === "queued" || job.state === "paused");
    if (!waiting.some((job) => job.pace === "fast")) {

      const due = Math.min(...waiting.map((job) =>
        this.goesBefore(job, running.job) ? 0
          : this.alike(job, running.job) ? this.had(job) + this.shareMs - this.had(running.job) + 1
            : Number.POSITIVE_INFINITY));
      if (!Number.isFinite(due)) return;
      const left = Math.max(due, running.began + this.turnMs - this.now());
      if (left > 0) {
        if (this.turnTimer) clearTimeout(this.turnTimer);
        this.turnTimer = setTimeout(() => {
          this.turnTimer = null;
          this.standAside();
        }, left);
        this.turnTimer.unref?.();
        return;
      }

      running.yielding = true;

      if (running.between) running.controller.abort();
      return;
    }
    running.yielding = true;
    running.controller.abort();
  }

  private finish(job: IndexJob): void {
    this.hadMs.delete(job.jobId);
    job.endedAt = new Date().toISOString();
    job.doing = null;
    job.step = null;
    job.stepCode = null;
    job.stepValues = null;
    const waiting = this.waiters.get(job.jobId);
    if (waiting) for (const tell of [...waiting]) tell(job);
    this.prune();
  }

  private prune(): void {
    const finished = this.list().filter((job) => FINISHED.has(job.state));
    if (finished.length <= KEPT_FINISHED) return;
    const newestFirst = finished.sort((a, b) => (b.endedAt ?? "").localeCompare(a.endedAt ?? ""));
    const dropped = new Set(newestFirst.slice(KEPT_FINISHED).map((job) => job.jobId));
    for (const id of dropped) {
      this.jobs.delete(id);
      this.lightness.delete(id);
    }
    const kept = this.order.filter((id) => !dropped.has(id));
    this.order.splice(0, this.order.length, ...kept);
  }

  private async pump(): Promise<void> {
    if (this.closing || this.gathering) return;
    if (this.running) {
      this.standAside();
      return;
    }
    const next = this.nextUp();
    if (!next) return;

    const controller = new AbortController();
    const running: Running = { job: next, controller, yielding: false, stopping: false, began: this.now(), between: false };
    this.running = running;

    const countedBefore = next.state === "paused" ? next.total : null;
    let offset: number | null = null;
    next.state = "reading";
    next.readingSince = new Date(this.now()).toISOString();

    try {
      const report = await this.run({
        path: next.path,
        purpose: next.purpose,
        origin: next.origin,
        pace: next.pace,
        ...(next.visionModel !== null ? { visionModel: next.visionModel } : {}),
        ...(next.language !== null ? { language: next.language } : {}),
        signal: controller.signal,
        onProgress: (progress) => {
          offset ??= countedBefore === null ? 0 : Math.max(0, countedBefore - progress.total);
          next.done = offset + progress.done;
          next.total = offset + progress.total;
          next.more = progress.more === true;
          next.doing = progress.path;
          next.step = progress.doing ?? null;
          next.stepCode = progress.step?.code ?? null;
          next.stepValues = progress.step && "values" in progress.step ? { ...progress.step.values } : null;

          if (next.state === "waiting") next.state = "reading";
        },
        beforeEachFile: async (file) => {
          running.between = true;

          this.standAside();
          if (running.yielding && !controller.signal.aborted) controller.abort();

          const pace = file?.heavy === false ? "fast" : next.pace;
          const before = next.waitedMs;

          const waited = await this.waitFor(pace, controller.signal, (ms) => {
            next.waitedMs = before + ms;
            if (next.state === "reading") next.state = "waiting";
          });
          next.waitedMs = before + waited;
          if (next.state === "waiting") next.state = "reading";

          running.between = false;
          return { waitedMs: waited };
        },
      });
      if (this.closing && !running.stopping) {

        next.state = "queued";
      } else if (running.stopping) {
        next.state = "stopped";
        next.report = report ?? null;
      } else if (running.yielding && controller.signal.aborted) {
        next.state = "paused";
      } else {
        next.state = "done";
        next.report = report ?? null;

        if (next.total !== null) next.done = next.total;
      }
    } catch (error) {
      if (this.closing && !running.stopping) {
        next.state = "queued";
        return;
      }
      next.state = running.stopping ? "stopped" : "failed";
      next.error = plainIndexError(error, next.path);
      next.errorDetail = error instanceof Error ? error.message : String(error);
    } finally {
      this.running = null;
      this.hadMs.set(next.jobId, (this.hadMs.get(next.jobId) ?? 0) + Math.max(0, this.now() - running.began));
      if (next.state === "paused" || next.state === "queued") {
        next.doing = null;
        next.step = null;
        next.stepCode = null;
        next.stepValues = null;
      } else {
        this.finish(next);
      }
      this.remember();
      for (const resolve of this.idleWaiters.splice(0)) resolve();

      void this.pump();
    }
  }
}
