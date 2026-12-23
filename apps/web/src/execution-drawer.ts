import {
  chip,
  element,
  emptyState,
  formatSeconds,
  label,
  type PanelContext,
} from "./panel-frame.js";
import { count } from "./presentation.js";
import { largestOf } from "./extent.js";
import { t } from "./i18n.js";

/**
 * What is actually running, folded away until somebody asks.
 *
 * Two failures shape this file. The first is the drawer that displaces the analysis: execution is a
 * side channel — the reader is looking at a section or a crossplot, and a panel that pushes that off
 * the screen every time a job changes state has made the tool worse at the thing it is for. So this
 * is closed by default and its one visible line has to be worth the strip it occupies.
 *
 * The second is the elapsed time, which is where a status display lies most casually. Three
 * distinctions are kept, and each of them has been collapsed by somebody at some point:
 *
 *   - **A job that never started shows nothing, not zero.** `0.0 s` against a queued job reads as a
 *     job that ran instantly. It has not run at all.
 *   - **A running job shows time so far, and says that it is so far.** A bare `2m 3s` next to a
 *     running job is read as its duration, and the job is still going.
 *   - **A failed job keeps its elapsed time.** Hiding it is the most tempting of the three and the
 *     most costly: how long something ran before it failed is the first thing anybody diagnosing it
 *     wants, and it is the difference between a timeout and an immediate rejection.
 *
 * Timing that does not add up is reported as unknown rather than repaired. A completed job with a
 * start and no finish, or a finish before its start, has something wrong in the record, and the
 * plausible number this could compute instead would hide it.
 *
 * The drawer does not tick on its own. Its clock is read at each render, so a running job's "so far"
 * is as of the last `update` the host asked for; a timer owned in here would keep running under a
 * host that never called `destroy`, and there is no arrangement in which this view is the right place
 * for that decision.
 */

/* -------------------------------------------------------------------------------- the vocabulary */

export type JobState = "queued" | "running" | "completed" | "failed";

const STATES: readonly JobState[] = ["queued", "running", "completed", "failed"];

const STATE_TONE: Record<JobState, "plain" | "warn" | "bad" | "good"> = {
  queued: "plain",
  running: "plain",
  completed: "good",
  failed: "bad",
};

export interface Job {
  jobID: string;
  label: string;
  state: JobState;
  /** Epoch milliseconds, or null when the record carries no start. */
  startedAt: number | null;
  /** Epoch milliseconds, or null when the record carries no finish. */
  finishedAt: number | null;
  /**
   * What the job produced.
   *
   * `null` is a record with no artifact field — nobody said whether it produced any — and `[]` is a
   * record that has the field and it is empty. For a finished job the second is a result: it ran and
   * wrote nothing. For a running job it means nothing has landed yet. Those are three different
   * sentences and the drawer writes whichever one is true.
   */
  artifactIDs: readonly string[] | null;
  /** Why it failed, when the record says. A failure with no reason is shown as exactly that. */
  failure: string | null;
  /** The call this job ran, when the record names one, so the chain can be opened from here. */
  callID: string | null;
}

/**
 * How long a job has taken, or why that is not a question with an answer.
 *
 * `never-started` and `unknown` are kept apart because they send a reader to different places: the
 * first is a job waiting its turn, which is ordinary, and the second is a record that contradicts
 * itself, which is a bug in whatever wrote it.
 */
export type Elapsed =
  | { kind: "measured"; ms: number; stillRunning: boolean }
  | { kind: "never-started"; why: string }
  | { kind: "unknown"; why: string };

export function elapsedOf(job: Job, now: number): Elapsed {
  const { startedAt, finishedAt } = job;

  if (job.state === "queued") {
    if (startedAt === null) {
      return { kind: "never-started", why: "queued, and not started, so there is no time to report" };
    }
    return {
      kind: "unknown",
      why: "reported queued, and carries a start time; the record does not say which of those is right",
    };
  }

  if (job.state === "running") {
    if (startedAt === null) {
      return { kind: "unknown", why: "reported running, with no start time recorded" };
    }
    if (now < startedAt) {
      return { kind: "unknown", why: "the recorded start is later than the current time" };
    }
    return { kind: "measured", ms: now - startedAt, stillRunning: true };
  }

  // Completed or failed. Both are treated identically on purpose: a failure's duration is a finding.
  if (startedAt === null && finishedAt === null) {
    return { kind: "unknown", why: "finished, with neither a start nor a finish time recorded" };
  }
  if (startedAt === null) return { kind: "unknown", why: "finished, with no start time recorded" };
  if (finishedAt === null) return { kind: "unknown", why: "finished, with no finish time recorded" };
  if (finishedAt < startedAt) {
    return { kind: "unknown", why: "the recorded finish is earlier than the recorded start" };
  }
  return { kind: "measured", ms: finishedAt - startedAt, stillRunning: false };
}

/** The cell's text. Anything not measured is an em dash, and its reason is written beside it. */
export function formatElapsed(elapsed: Elapsed): string {
  if (elapsed.kind !== "measured") return "—";
  return elapsed.stillRunning
    ? t("chat.soFar", { formatSeconds: formatSeconds(elapsed.ms / 1000) })
    : formatSeconds(elapsed.ms / 1000);
}

/**
 * The one line the drawer shows while it is closed.
 *
 * It carries the count of jobs whose timing does not add up, because a reader who never opens the
 * drawer would otherwise take the state counts as complete — and a drawer that only tells the truth
 * once it is expanded is a drawer that mostly does not.
 */
export function summarise(jobs: readonly Job[], now: number): string {
  if (jobs.length === 0) return t("chat.noJobs");
  const counts = STATES.flatMap((state) => {
    const n = jobs.filter((job) => job.state === state).length;
    return n === 0 ? [] : [`${n} ${state}`];
  });
  const parts = [`${count(jobs.length, t("chat.job"))}: ${counts.join(", ")}`];

  const running = jobs.flatMap((job) => {
    const elapsed = elapsedOf(job, now);
    return job.state === "running" && elapsed.kind === "measured" ? [elapsed.ms] : [];
  });
  if (running.length > 0) {
    parts.push(`longest running ${formatSeconds((largestOf(running) ?? 0) / 1000)} so far`);
  }

  const unusable = jobs.filter((job) => elapsedOf(job, now).kind === "unknown").length;
  if (unusable > 0) parts.push(`${unusable} with no usable timing`);
  return parts.join(" · ");
}

/* ----------------------------------------------------------------------------------- the reading */

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() !== "" ? v.trim() : null;

/**
 * A timestamp, as epoch milliseconds, from either of the two shapes that arrive: a number, or an ISO
 * string. Anything else — including a string no clock can parse — is null, because a timestamp this
 * cannot read is not a time and must not become one by way of `NaN`.
 */
function readTime(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function readJob(raw: unknown): Job | null {
  if (!object(raw)) return null;
  const name = str(raw["label"]) ?? str(raw["name"]);
  if (name === null) return null;
  /*
   * No recognised state, no job.
   *
   * There is no safe default. `queued` would put work on screen that may have finished hours ago;
   * `failed` would raise an alarm nothing supports. A job whose state cannot be read is refused and
   * counted, so the drawer can say a record it was given was unreadable.
   */
  const reported = str(raw["state"]) ?? str(raw["status"]);
  const state = STATES.find((item) => item === reported?.toLowerCase());
  if (state === undefined) return null;

  const artifacts = raw["artifactIDs"] ?? raw["artifacts"];
  return {
    jobID: str(raw["jobID"]) ?? str(raw["id"]) ?? name,
    label: name,
    state,
    startedAt: readTime(raw["startedAt"] ?? raw["started"]),
    finishedAt: readTime(raw["finishedAt"] ?? raw["finished"]),
    // Absent stays null. `[]` is a job that produced nothing and null is a job nobody recorded
    // artifacts for, and the row says whichever it is rather than one sentence covering both.
    artifactIDs: Array.isArray(artifacts)
      ? artifacts.flatMap((item) => {
          const id = str(item) ?? (object(item) ? str(item["artifactID"]) ?? str(item["id"]) : null);
          return id === null ? [] : [id];
        })
      : null,
    failure: str(raw["failure"]) ?? str(raw["error"]),
    callID: str(raw["callID"]),
  };
}

/** Read the job list. Accepts `{ jobs: [...] }` or the array on its own. */
export function readJobs(raw: unknown): Job[] {
  const list = Array.isArray(raw) ? raw : object(raw) && Array.isArray(raw["jobs"]) ? raw["jobs"] : [];
  return list.flatMap((item) => {
    const job = readJob(item);
    return job === null ? [] : [job];
  });
}

/** How many declared jobs this reader would not read. Shown, so none of them vanishes quietly. */
export function refusedJobs(raw: unknown, jobs: readonly Job[]): number {
  const list = Array.isArray(raw) ? raw : object(raw) && Array.isArray(raw["jobs"]) ? raw["jobs"] : [];
  return list.length - jobs.length;
}

/* --------------------------------------------------------------------------------- the rendering */

export interface ExecutionDrawerHandle {
  update(next: readonly Job[], refused?: number): void;
  destroy(): void;
}

export interface ExecutionDrawerOptions {
  /** The clock. Injected so a render can be checked against a fixed time rather than the wall. */
  now?: () => number;
  /** How many declared jobs `readJobs` refused; from `refusedJobs`. */
  refused?: number;
}

export function mountExecutionDrawer(
  host: HTMLElement,
  jobs: readonly Job[],
  context: PanelContext,
  options: ExecutionDrawerOptions = {},
): ExecutionDrawerHandle {
  const clock = options.now ?? Date.now;
  const root = element("div", "execution-drawer");
  host.append(root);

  const render = (next: readonly Job[], refused: number): void => {
    root.replaceChildren();
    const now = clock();

    const details = element("details", "execution-details");
    // No `open` attribute, and none is ever set from in here. The reader opens it; the drawer does
    // not open itself because a job changed state and take the analysis off the screen to do it.
    const summary = element("summary", "execution-summary");
    summary.append(
      element(
        "span",
        "execution-summary-line",
        next.length === 0 ? emptyJobsLine(context) : summarise(next, now),
      ),
    );
    if (refused > 0) summary.append(chip(`${refused} UNREADABLE`, "bad"));
    details.append(summary);

    const body = element("div", "execution-body");
    if (next.length === 0) {
      body.append(emptyState(emptyJobsReason(context)));
    } else {
      const list = element("ul", "execution-list");
      for (const job of next) list.append(jobItem(job, now, context));
      body.append(list);
    }
    if (refused > 0) {
      const line = element("p", "execution-refused");
      line.append(chip(`${refused} UNREADABLE`, "bad"));
      line.append(
        element(
          "span",
          "execution-why",
          t("chat.couldNotBeReadA", { count: count(refused, t("chat.declaredJob")) }) +
            t("chat.stateThisDrawerDoesNot"),
        ),
      );
      body.append(line);
    }
    details.append(body);
    root.append(details);
  };

  render(jobs, options.refused ?? 0);
  return {
    update: (next, refused = 0) => render(next, refused),
    destroy: () => root.remove(),
  };
}

/*
 * "Nothing is running" and "nothing is loaded" are different sentences, and the drawer has both facts
 * to hand. A run that queued no jobs is a finding about the run; no run at all is a fact about the
 * window, and a reader shown the first when the second is true goes looking for a scheduler problem.
 */
const emptyJobsLine = (context: PanelContext): string =>
  context.run === null ? t("chat.noRunIsLoaded") : t("chat.thisRunQueuedNoJobs2");

const emptyJobsReason = (context: PanelContext): string =>
  context.run === null
    ? t("chat.noRunIsLoadedSo")
    : t("chat.thisRunQueuedNoJobs");

function jobItem(job: Job, now: number, context: PanelContext): HTMLElement {
  const item = element("li", "execution-job");
  item.dataset["jobId"] = job.jobID;
  item.dataset["state"] = job.state;

  const head = element("div", "execution-job-head");
  if (job.callID === null) {
    head.append(element("span", "execution-job-label", job.label));
  } else {
    const open = element("button", "execution-job-label execution-job-open", job.label);
    open.type = "button";
    open.dataset["callId"] = job.callID;
    const callID = job.callID;
    open.addEventListener("click", () => context.bus.publish({ kind: "call", callID }, context.instanceID));
    head.append(open);
  }

  const state = chip(job.state.toUpperCase(), STATE_TONE[job.state]);
  state.classList.add("execution-state", `execution-state-${job.state}`);
  head.append(state);

  const elapsed = elapsedOf(job, now);
  const reading = element("span", "execution-elapsed", formatElapsed(elapsed));
  reading.classList.add(`execution-elapsed-${elapsed.kind}`);
  head.append(reading);
  // A dash with no explanation is the thing this file exists to prevent: it reads as a bug in the
  // display rather than as a statement about the job.
  if (elapsed.kind !== "measured") head.append(element("span", "execution-why", elapsed.why));
  item.append(head);

  if (job.state === "failed") {
    const line = element("p", "execution-failure");
    if (job.failure === null) {
      line.append(chip("NO REASON RECORDED", "warn"));
      line.append(
        element("span", "execution-why", t("chat.theJobFailedAndThe")),
      );
    } else {
      line.append(element("span", "execution-failure-text", job.failure));
    }
    item.append(line);
  }

  if (job.callID === null) {
    const line = element("p", "execution-no-call");
    line.append(chip("NO CALL ID", "plain"));
    line.append(
      element(
        "span",
        "execution-why",
        t("chat.thisJobNamesNoCall"),
      ),
    );
    item.append(line);
  }

  item.append(artifactLine(job));
  return item;
}

function artifactLine(job: Job): HTMLElement {
  const line = element("p", "execution-artifacts");
  line.append(label("artifacts"));
  if (job.artifactIDs === null) {
    line.append(chip("NOT RECORDED", "plain"));
    line.append(
      element(
        "span",
        "execution-why",
        t("chat.theJobHasNoArtifact"),
      ),
    );
    return line;
  }
  if (job.artifactIDs.length === 0) {
    // An empty list means different things before and after the job ran, and the record supports
    // saying which: nothing has landed yet, or it finished and wrote nothing.
    const finished = job.state === "completed" || job.state === "failed";
    line.append(chip(finished ? "PRODUCED NONE" : "NONE YET", "plain"));
    line.append(
      element(
        "span",
        "execution-why",
        finished
          ? t("chat.theJobHasAnArtifact2")
          : t("chat.theJobHasAnArtifact"),
      ),
    );
    return line;
  }
  for (const artifactID of job.artifactIDs) {
    line.append(element("code", "execution-artifact", artifactID));
  }
  return line;
}
