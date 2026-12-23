import type { IndexJob } from "./gateway.js";
import { dateIn, format, t } from "./i18n.js";
import { iconButton } from "./icons.js";
import { listTime } from "./conversation-view.js";
import { stepText } from "./index-step.js";

/**
 * What the daemon is reading in the background: each folder, how far it has got, and a way to stop it.
 *
 * Most reading here is nobody's request -- a folder added days ago that gained a file, recordings heard
 * again with a better model, older readings read again by a better decoder, a read the last restart cut
 * off -- and all of it ran where nobody could see it. A long read that looks stuck and one that is
 * politely waiting for the machine to be free are told apart here, by the time it has spent waiting.
 */
export interface IndexJobsSource {
  listIndexJobs(): Promise<IndexJob[]>;
  stopIndexJob(jobId: string): Promise<void>;
  /** What the last listing said is still to be read for meaning, where the daemon says. */
  meaningProgress?(): { pending: number; reading: boolean } | null;
}

export interface IndexJobsView {
  refresh(): Promise<void>;
  destroy(): void;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = ""): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  node.textContent = text;
  if (cls) node.className = cls;
  return node;
};

const OUTSTANDING = new Set(["queued", "reading", "waiting", "paused", "stopping"]);
/** A read already told to stop is finishing the file it is on; offering Stop again would do nothing. */
const STOPPABLE = new Set(["queued", "reading", "waiting", "paused"]);
const SHOWN_FINISHED = 4;
/** How many files that could not be read are named under a finished read. */
const SHOWN_FAILED = 3;

/** Label chat upload folders by their origin and other folders by their name. */
function folderName(path: string): string {
  const trimmed = path.replace(/\/+$/, "");
  if (/[\\/]\.(?:imbra-gateway|mixle-agent)[\\/]daemon[\\/](?:dropped|upload-groups)[\\/][0-9a-f]{16,}$/.test(trimmed)) return t("library.jobFilesFromAChat");
  const parts = trimmed.split("/");
  return parts[parts.length - 1] || path;
}

function minutes(ms: number): string {
  const whole = Math.round(ms / 60_000);
  return whole < 1 ? t("library.jobUnderAMinute") : format("library.jobMinutes", { n: whole });
}

/** The parts of a finished report this panel shows, read defensively: a listing carries only a summary. */
function reportOf(job: IndexJob): { summary: string | null; failed: Array<{ path: string; because: string }>; failedCount: number } {
  const report = job.report && typeof job.report === "object" && !Array.isArray(job.report) ? job.report as Record<string, unknown> : {};
  const failed = Array.isArray(report["failed"])
    ? report["failed"].filter((row): row is { path: string; because: string } =>
      !!row && typeof row === "object" && typeof (row as { path?: unknown }).path === "string" && typeof (row as { because?: unknown }).because === "string")
    : [];
  const counted = typeof report["failedCount"] === "number" ? report["failedCount"] : failed.length;
  const summary = typeof report["summary"] === "string" && report["summary"].trim() !== "" ? report["summary"].trim() : null;
  return { summary, failed, failedCount: Math.max(counted, failed.length) };
}

/**
 * What an automatic check read, from its counts; null when the report carries none.
 *
 * And what it retired: a check that found a file deleted and took its passages out of the store said
 * "Nothing new to read" (2026-10-01), when a passage leaving the store is the change somebody may come
 * looking for.
 */
function briefOf(job: IndexJob): string | null {
  const report = job.report && typeof job.report === "object" && !Array.isArray(job.report) ? job.report as Record<string, unknown> : {};
  const indexed = report["indexed"], passages = report["passages"];
  if (typeof indexed !== "number" || typeof passages !== "number") return null;
  // Not the empty files, which are read again on every check and say nothing new each time.
  const files = indexed - (typeof report["emptyCount"] === "number" ? report["emptyCount"] : 0);
  const retired = typeof report["gonePassages"] === "number" ? report["gonePassages"] : 0;
  const gone = typeof report["goneFiles"] === "number" ? report["goneFiles"] : 0;
  // Read again and found as the store holds it: "1 file read into 0 passages" read as a file holding nothing.
  const current = typeof report["current"] === "number" ? report["current"] : 0;
  const said = [
    ...(files > 0 ? [passages === 0 && current > 0
      ? format("library.jobCurrentBrief", { files, passages: current })
      : format("library.jobReadBrief", { files, passages })] : []),
    ...(retired > 0 ? [format("library.jobRetiredBrief", { files: gone, passages: retired })] : []),
  ];
  return said.length > 0 ? said.join(" · ") : t("library.jobNothingNew");
}

/**
 * Finished reads, newest first, with those that say the same about the same path kept once and counted.
 *
 * A file sent with three messages was read three times, and the list said so three times, each row
 * "weekly-flows.csv · 1 file the same as one already read elsewhere." (2026-10-01): the repeats said
 * nothing the newest did not, and pushed the reads that did say something off the end of a short list.
 */
export function distinctFinished(jobs: readonly IndexJob[]): Array<{ job: IndexJob; times: number }> {
  const kept: Array<{ job: IndexJob; times: number }> = [];
  const byKey = new Map<string, { job: IndexJob; times: number }>();
  const newestFirst = [...jobs].sort((a, b) => (b.endedAt ?? "").localeCompare(a.endedAt ?? ""));
  for (const job of newestFirst) {
    const key = JSON.stringify([job.path, job.state, job.purpose ?? "", job.origin ?? "", reportOf(job).summary ?? "", job.error ?? ""]);
    const seen = byKey.get(key);
    if (seen) { seen.times += 1; continue; }
    const entry = { job, times: 1 };
    byKey.set(key, entry);
    kept.push(entry);
  }
  return kept;
}

/** One line saying where a job stands, in the words the panel uses. */
export function jobStatus(job: IndexJob, now = Date.now()): string {
  if (job.state === "queued") return t("library.jobQueued");
  if (job.state === "waiting") return t("library.jobWaitingForMachine");
  if (job.state === "paused") return t("library.jobPaused");
  if (job.state === "stopping") return t("library.jobStopping");
  if (job.state === "reading") {
    /*
     * No file to read, and something still to do.
     *
     * Found on 2026-09-29: a read resumed after a restart had no files left to read, only the figures the
     * stopped read owed, and it said "0 of 0 files" beside "describing figure 1 of 3" for minutes.
     */
    if (job.total === 0) return t("library.jobFinishing");
    // A pass that is not the whole folder says so: "of 2000" was the walk's limit, not the folder's size.
    if (typeof job.total === "number") return format(job.more === true ? "library.jobProgressMore" : "library.jobProgress", { done: job.done ?? 0, total: job.total });
    /*
     * Before the first file, the daemon goes through the whole folder and fingerprints every file, and
     * says nothing while it does. "Counting files…" for all of that read as stuck; how long it has been
     * looking is what tells slow from stuck.
     */
    const since = job.readingSince ? Date.parse(job.readingSince) : Number.NaN;
    return Number.isFinite(since) ? t("library.jobLooking", { time: minutes(Math.max(0, now - since)) }) : t("library.jobCounting");
  }
  if (job.state === "failed") return format("library.jobFailed", { reason: job.error ?? t("library.jobNoReason") });
  if (job.state === "stopped") return t("library.jobStoppedKept");
  if (job.state === "done") return t("library.jobDone");
  // A state a newer daemon has and this client does not know: its own word, rather than "Done".
  return String(job.state);
}

export function mountIndexJobs(host: HTMLElement, source: IndexJobsSource, pollMs = 3_000): IndexJobsView {
  const heading = el("div", "", "catalog-heading");
  const title = el("h3", t("library.jobsHeading"));
  const list = el("ul", "", "index-jobs");
  const status = el("p", "", "muted");
  status.setAttribute("role", "status");
  const reload = iconButton("refresh", t("library.jobsRefresh"), () => void refresh());
  heading.append(title, reload);
  host.append(heading, status, list);
  let destroyed = false;
  let pending = false;

  const row = (job: IndexJob, times = 1): HTMLLIElement => {
    const item = el("li", "", `index-job index-job-${job.state}`);
    const line = el("div", "", "index-job-line");
    const name = el("strong", folderName(job.path));
    name.title = job.path;
    /*
     * Which reads nobody asked for, and when each one ended.
     *
     * The daemon checks every added folder each quarter of an hour, so the list filled with rows
     * reading "corpus · Done" twice over: the check it ran by itself and the read somebody asked for,
     * indistinguishable, with no sign of which was the recent one.
     */
    const automatic = job.origin === "background" && job.purpose !== "rehear" && job.purpose !== "reread";
    const what = el("span", job.purpose === "rehear" ? t("library.jobRehear") : job.purpose === "reread" ? t("library.jobReread")
      : automatic ? t("library.jobAutomatic") : "", "muted");
    const ended = !OUTSTANDING.has(job.state) && job.endedAt ? listTime(job.endedAt) : "";
    const where = el("span", ended ? `${jobStatus(job)} · ${ended}` : jobStatus(job), "index-job-state");
    if (ended) where.title = dateIn(job.endedAt!);
    if (times > 1) {
      where.textContent = `${where.textContent} · ${format("library.jobTimes", { n: times })}`;
      where.title = format("library.jobTimesHint", { n: times });
    }
    // The error as it was raised, for whoever needs more than the plain words.
    if (job.state === "failed" && job.errorDetail) where.title = job.errorDetail;
    line.append(name, what, where);
    if (STOPPABLE.has(job.state)) {
      const stop = el("button", t("library.jobStop"), "secondary");
      stop.type = "button";
      stop.addEventListener("click", () => {
        stop.disabled = true;
        void source.stopIndexJob(job.jobId)
          .catch((error: unknown) => { status.textContent = error instanceof Error ? error.message : String(error); stop.disabled = false; })
          .finally(() => void refresh());
      });
      line.append(stop);
    }
    item.append(line);
    if (job.state === "reading" && typeof job.total === "number" && job.total > 0) {
      const bar = el("progress");
      bar.max = job.total;
      bar.value = Math.min(job.total, job.done ?? 0);
      bar.setAttribute("aria-label", jobStatus(job));
      item.append(bar);
    }
    const detail: string[] = [];
    const step = stepText(job.stepCode, job.stepValues, job.step);
    if (job.doing) detail.push(format("library.jobNow", { file: job.doing }) + (step ? ` · ${step}` : ""));
    if ((job.waitedMs ?? 0) >= 60_000) detail.push(format("library.jobWaited", { time: minutes(job.waitedMs ?? 0) }));
    if (job.pace === "idle" && OUTSTANDING.has(job.state)) detail.push(t("library.jobIdlePace"));
    if (detail.length > 0) item.append(el("p", detail.join(" · "), "muted index-job-detail"));
    /*
     * What a finished read found, and what it could not read, named. "Done" was all a read said however
     * it went, so a folder whose every recording failed to transcribe looked exactly like one that was read.
     */
    if (job.state === "done" || job.state === "stopped") {
      const { summary, failed, failedCount } = reportOf(job);
      /*
       * A check nobody asked for says what it read, and the rest on hover. Each one ended "…, 14 unchanged,
       * empty-notes.txt is empty, 2 cannot be read as they are", the same tail every few minutes once
       * the folders were watched; the Watched folders list already says which files cannot be read.
       */
      const said = automatic ? briefOf(job) ?? summary : summary;
      if (said) {
        const line = el("p", said, "muted index-job-detail");
        if (summary) line.title = summary;
        item.append(line);
      }
      if (failed.length > 0) {
        const missed = el("ul", "", "index-job-unread");
        for (const file of failed.slice(0, SHOWN_FAILED)) missed.append(el("li", t("library.jobNotRead", { file: file.path, reason: file.because })));
        if (failedCount > SHOWN_FAILED) missed.append(el("li", t("library.jobMoreNotRead", { n: failedCount - SHOWN_FAILED }), "muted"));
        item.append(missed);
      }
    }
    return item;
  };

  async function refresh(): Promise<void> {
    if (destroyed || pending) return;
    pending = true;
    try {
      const jobs = await source.listIndexJobs();
      const outstanding = jobs.filter((job) => OUTSTANDING.has(job.state));
      const finished = distinctFinished(jobs.filter((job) => !OUTSTANDING.has(job.state))).slice(0, SHOWN_FINISHED);
      /*
       * And the reading for meaning, while any is left: the one part of the daemon's own work nothing
       * showed, which stood still for days behind a folder read while four in five items could not be
       * found by meaning (2026-09-30).
       */
      const meaning = source.meaningProgress?.() ?? null;
      const meaningRow = meaning && meaning.pending > 0
        ? [el("li", format(meaning.reading ? "library.meaningReading" : "library.meaningWaiting", { count: meaning.pending.toLocaleString() }), "index-job index-job-meaning muted")]
        : [];
      list.replaceChildren(...outstanding.map((job) => row(job)), ...meaningRow, ...finished.map(({ job, times }) => row(job, times)));
      status.textContent = outstanding.length === 0 && meaningRow.length === 0 ? t("library.jobsNone") : "";
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      pending = false;
    }
  }

  // Polled only while it can be seen: a queue nobody is looking at is not worth a request every few seconds.
  const timer = setInterval(() => {
    if (host.isConnected && host.getClientRects().length > 0) void refresh();
  }, pollMs);
  // Never the reason a process stays up (a test, a server-side render): the poll is only for eyes.
  (timer as unknown as { unref?: () => void }).unref?.();
  void refresh();

  return {
    refresh,
    destroy() {
      destroyed = true;
      clearInterval(timer);
      host.replaceChildren();
    },
  };
}
