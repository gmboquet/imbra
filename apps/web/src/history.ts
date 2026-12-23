/**
 * The transcripts the harnesses on this machine have already written.
 *
 * A coding harness keeps every session it has run — what was asked, what was thought, which tools were
 * called and whether each worked. That is a record of how this person actually works, and until it is
 * imported the runtime is learning from the handful of calls it has made itself while thousands sit on
 * disk beside it.
 *
 * This panel exists to make that legible *before* anything is taken in. It is somebody's entire
 * working history: the size, the span of dates, and where it goes all belong on screen next to the
 * button, not in a footnote under it.
 */

import { t } from "./i18n.js";
export interface HistorySource {
  harness: string;
  root: string;
  sessions: number;
  bytes: number;
  largestBytes: number;
  newest: string | null;
  oldest: string | null;
  summary: string;
}

function num(source: Record<string, unknown>, key: string): number {
  const value = source[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function text(source: Record<string, unknown>, key: string): string {
  const value = source[key];
  return typeof value === "string" ? value : "";
}

export function readHistorySources(raw: unknown): HistorySource[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const it = entry as Record<string, unknown>;
    if (typeof it["harness"] !== "string") return [];
    return [{
      harness: it["harness"],
      root: text(it, "root"),
      sessions: num(it, "sessions"),
      bytes: num(it, "bytes"),
      largestBytes: num(it, "largest_bytes"),
      newest: typeof it["newest"] === "string" ? it["newest"] : null,
      oldest: typeof it["oldest"] === "string" ? it["oldest"] : null,
      summary: text(it, "summary"),
    }];
  });
}

/** Bytes as somebody reads them, which for gigabytes is not "1503238553". */
export function sizeInWords(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return t("chat.bytes", { bytes });
}

/**
 * What a source amounts to, in one line.
 *
 * The span matters as much as the size: a person deciding whether to import wants to know whether
 * this is last week or the last two years, because that is what decides whether the corpus describes
 * how they work now.
 */
export function sourceLine(source: HistorySource): string {
  const span =
    source.newest && source.oldest
      ? source.newest.slice(0, 10) === source.oldest.slice(0, 10)
        ? t("chat.from", { slice: source.newest.slice(0, 10) })
        : t("chat.fromTo", { slice: source.oldest.slice(0, 10), slice2: source.newest.slice(0, 10) })
      : "";
  return (
    (source.sessions === 1 ? t("chat.session", { sessions: source.sessions, harness: source.harness }) : t("chat.sessions", { sessions: source.sessions, harness: source.harness })) +
    `${sizeInWords(source.bytes)}${span}.`
  );
}

function paragraph(className: string, content: string): HTMLElement {
  const el = document.createElement("p");
  el.className = className;
  el.textContent = content;
  return el;
}

/** Show the time since the last successful read. */
export function lastReadLine(at: string | null, now: number = Date.now()): string | null {
  if (!at) return null;
  const then = Date.parse(at);
  if (!Number.isFinite(then)) return null;
  const minutes = Math.max(0, Math.round((now - then) / 60_000));
  const ago =
    minutes < 1
      ? t("chat.justNow")
      : minutes < 60
        ? (minutes === 1 ? t("chat.minuteAgo", { minutes }) : t("chat.minutesAgo", { minutes }))
        : minutes < 60 * 24
          ? (Math.round(minutes / 60) === 1 ? t("chat.hourAgo", { round: Math.round(minutes / 60) }) : t("chat.hoursAgo", { round: Math.round(minutes / 60) }))
          : (Math.round(minutes / (60 * 24)) === 1 ? t("chat.dayAgo", { round: Math.round(minutes / (60 * 24)) }) : t("chat.daysAgo", { round: Math.round(minutes / (60 * 24)) }));
  return (
    t("chat.theseAreReadAutomaticallyLast", { ago }) +
    t("chat.isForReadingThemNow")
  );
}

export function renderHistory(
  container: HTMLElement,
  sources: readonly HistorySource[],
  lastRead: string | null = null,
): void {
  container.replaceChildren();
  // No heading of its own: Settings draws this into a section whose opening line carries it.

  if (sources.length === 0) {
    container.append(
      paragraph(
        "muted",
        t("chat.noHarnessTranscriptsWereFound") +
          t("chat.freshMachineLooksLike"),
      ),
    );
    return;
  }

  const list = document.createElement("ul");
  list.className = "admin-jobs";
  list.setAttribute("aria-label", t("chat.harnessTranscriptsOnThisMachine"));
  for (const source of sources) {
    const row = document.createElement("li");
    row.dataset.harness = source.harness;
    const name = document.createElement("strong");
    name.textContent = source.harness;
    row.append(name, paragraph("muted", sourceLine(source)));
    // The path, because "on this machine" is a claim somebody should be able to check.
    row.append(paragraph("muted", source.root));
    list.append(row);
  }
  container.append(list);

  /* Explain both uses of imported reasoning before import. It can be attached to a training example and indexed as a searchable passage. */
  container.append(
    paragraph(
      "muted",
      t("chat.importingTakesTheToolCalls") +
        t("chat.workedTogetherWithTheReasoning") +
        t("chat.thatReasoningIsKeptWith") +
        t("chat.theKnowledgeStoreWhatWas") +
        t("chat.markedAsReasoningSoIt") +
        t("chat.canBeRecalledIntoA") +
        t("chat.behindEverythingStaysOnThis"),
    ),
  );

  /*
   * That the daemon already does this, said before the button that also does it.
   *
   * The panel described a button and never mentioned the timer, so a first run showed "Import from
   * these transcripts" above a corpus already holding twenty-five thousand calls nobody had pressed
   * anything for — and somebody reading it would reasonably conclude nothing had been imported. Said
   * only once a scrape has actually happened, because "this is automatic" is a promise and "last read
   * four minutes ago" is a fact.
   */
  const automatic = lastReadLine(lastRead);
  if (automatic) container.append(paragraph("muted", automatic));

  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary";
  button.dataset.importHistory = "true";
  button.setAttribute("aria-label", t("chat.importToolCallsFromThis"));
  button.textContent = t("chat.importFromTheseTranscripts");
  container.append(button);
  container.append(
    paragraph("muted", t("chat.addsOnlyCallsTheCorpus")),
  );
}
