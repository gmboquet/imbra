import { scopeSummary } from "./record-scope.js";
import { chip, element, emptyState, errorState, label, type PanelContext, type PanelDefinition, listOf } from "./panel-frame.js";
import { t } from "./i18n.js";

/**
 * What this workspace has read, and what an absence in it is entitled to mean.
 *
 * Every other panel shows what the store *holds*. This is the one that shows what was *looked at* —
 * and the difference is the whole content of a negative result. "There is no seismic data for this
 * block" and "nothing here has ever looked for seismic data for this block" are the same empty screen
 * everywhere else in the product, and they are not the same finding.
 *
 * So the question this panel actually answers is the second one. Given a thing and a place, it asks
 * the daemon what the record entitles a claim of absence to say, and shows the answer with its
 * reason: `not_searched` when no pass covers the place, `unavailable` when a file was found and could
 * not be read, `not_collected` when this machine lacks what would read it. `confirmed_absent` never
 * appears, because an inventory of what was read cannot establish that a thing does not exist.
 *
 * **A source that was read and held nothing is not a failure.** It is a finding about that source,
 * and the row says so rather than looking like an error.
 */

export type Kind = "folder" | "file" | "database" | "service" | "stream";

/**
 * A source as the inventory recorded it. The counts are null where the row did not carry them, and the
 * kind is null where it named none or one this panel does not know.
 *
 * Both used to be filled in. An omitted `admitted` rendered "0 READ" — a claim that a pass read nothing
 * from the source — and an omitted or unfamiliar kind rendered FOLDER. Neither is in the record.
 */
export interface Coverage {
  source: string;
  kind: Kind | null;
  lastSeen: string;
  passes: number | null;
  admitted: number | null;
  declined: number | null;
  defeated: number | null;
  deferred: number | null;
  says: string;
}

export interface Entitlement {
  kind: string;
  sources: string[];
  because: string;
}

/** What the panel needs from the outside. Both absent on a gateway with no inventory route. */
export interface SourcesOptions {
  sources?(): Promise<{ sources: Coverage[]; because: string }>;
  absence?(what: string, where: string | null): Promise<{ entitlement: Entitlement }>;
}

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const number = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

const listed = (raw: unknown): unknown[] =>
  Array.isArray(raw) ? raw : object(raw) && Array.isArray(raw["sources"]) ? raw["sources"] : [];

/** Read a coverage row, refusing one with no source or no date. */
export function readCoverage(raw: unknown): Coverage[] {
  const list = listed(raw);
  return list.flatMap((item): Coverage[] => {
    if (!object(item)) return [];
    const source = typeof item["source"] === "string" ? item["source"].trim() : "";
    const lastSeen = typeof item["lastSeen"] === "string" ? item["lastSeen"] : "";
    // A pass with no date cannot make a gap stale, which is most of what a pass is for.
    if (source === "" || lastSeen === "") return [];
    const kind = item["kind"];
    return [{
      source,
      kind: kind === "folder" || kind === "file" || kind === "database" || kind === "service" || kind === "stream" ? kind : null,
      lastSeen,
      passes: number(item["passes"]),
      admitted: number(item["admitted"]),
      declined: number(item["declined"]),
      defeated: number(item["defeated"]),
      deferred: number(item["deferred"]),
      says: typeof item["says"] === "string" ? item["says"] : "",
    }];
  });
}

/**
 * How many rows the inventory listed that are not coverage records — no source, no date, or not a row.
 *
 * They are not drawn, because a pass with no source names nothing and one with no date cannot make a
 * gap stale. They are counted, because dropping them without a word made an inventory of three
 * unreadable rows read "nothing read" in the title bar, which is the phrase for an empty inventory.
 */
export function unlistedCoverage(raw: unknown): number {
  return listed(raw).length - readCoverage(raw).length;
}

/** How each entitlement should read on screen. The word is the daemon's; the tone is the panel's. */
const TONE: Record<string, "plain" | "warn" | "bad" | "good"> = {
  not_searched: "warn",
  not_found_in_scope: "plain",
  not_collected: "warn",
  unavailable: "bad",
  restricted: "bad",
  confirmed_absent: "good",
};

function row(coverage: Coverage): HTMLElement {
  const line = element("div", "src-row");
  line.append(element("span", "src-name", coverage.source));
  line.append(coverage.kind === null ? chip("KIND NOT STATED", "plain") : chip(coverage.kind.toUpperCase(), "plain"));
  line.append(coverage.admitted === null
    ? chip("READ COUNT NOT STATED", "warn")
    : chip(`${coverage.admitted} READ`, coverage.admitted > 0 ? "good" : "plain"));
  // Three different failures, three different chips. Pooling them into one "problems" count is how a
  // reader stops being able to tell an unreadable file from a missing decoder.
  if (coverage.defeated !== null && coverage.defeated > 0) line.append(chip(`${coverage.defeated} UNREADABLE`, "bad"));
  if (coverage.deferred !== null && coverage.deferred > 0) line.append(chip(`${coverage.deferred} WAITING`, "warn"));
  if (coverage.declined !== null && coverage.declined > 0) line.append(chip(`${coverage.declined} DECLINED`, "plain"));
  // Absent is not none: a row without these counts has not said nothing failed.
  if (coverage.defeated === null || coverage.deferred === null || coverage.declined === null) {
    line.append(chip("FAILURES NOT STATED", "warn"));
  }
  line.append(element("span", "src-when", t("panels.lastRead", { slice: coverage.lastSeen.slice(0, 10) })));
  if (coverage.says !== "") line.append(element("p", "src-why", coverage.says));
  return line;
}

export function mountSources(
  body: HTMLElement,
  options: SourcesOptions,
  _context: PanelContext,
): { subtitle(): string; destroy(): void } {
  const stage = element("div", "wb-stage sources");
  body.append(stage);
  const scope = element("p", "record-scope muted", scopeSummary(undefined)); stage.append(scope);

  const list = element("div", "src-list");
  const askBox = element("form", "src-ask");
  const what = document.createElement("input");
  what.type = "text";
  what.placeholder = t("panels.whatEGAPorosity");
  what.className = "src-what";
  const where = document.createElement("input");
  where.type = "text";
  where.placeholder = t("panels.whereOptionalAPath");
  where.className = "src-where";
  const ask = element("button", "src-go", t("panels.whatWouldAnAbsenceMean"));
  ask.setAttribute("type", "submit");
  askBox.append(label("ask"), what, where, ask);
  const answer = element("div", "src-answer");
  stage.append(askBox, answer, list);

  let count = 0;
  /** Rows the inventory listed that could not be drawn; see `unlistedCoverage`. */
  let unlisted = 0;
  /*
   * Separate from `count === 0`, because the two are different answers.
   *
   * "nothing read" says the inventory was read and listed nothing. A failed request leaves `count` at
   * its initial 0 and says that instead — the one substitution this workspace exists to refuse, made
   * in the title bar of the panel about what was looked at.
   */
  let failed = false;
  /** No route at all, which is neither a failed read nor an empty one. */
  let absent = false;
  /*
   * Still reading, which is a fourth state and was being reported as the third.
   *
   * The no-route branch was given its own string and the loading window kept "nothing read" — so the
   * content claim moved rather than went away, and a slow inventory read as an inventory that listed
   * nothing. `paint` clears it, because painting is what having looked means here.
   */
  let reading = options.sources !== undefined;
  const paint = (sources: Coverage[], because: string, skipped = 0): void => {
    count = sources.length;
    unlisted = skipped;
    reading = false;
    list.replaceChildren();
    const note = skipped > 0
      ? element("p", "src-why",
        t("panels.inTheInventoryHadNo", { value: skipped === 1 ? t("panels.oneRow") : t("panels.rows", { skipped }) }) +
        (skipped === 1 ? t("panels.isNotListed") : t("panels.areNotListed")))
      : null;
    if (sources.length === 0) {
      list.append(emptyState(because));
      if (note) list.append(note);
      return;
    }
    list.append(element("p", "src-summary", because));
    for (const coverage of sources) list.append(row(coverage));
    if (note) list.append(note);
  };

  if (options.sources === undefined) {
    paint([], t("panels.thisGatewayHasNoSource") +
      t("panels.isDifferentFromSayingNothing"));
    // `paint([])` leaves `count` at 0, which the subtitle reads as "nothing read" — the phrase for
    // looked-and-found-none, about an inventory this gateway has no way to look at.
    absent = true;
  } else {
    void options.sources()
      .then((read) => {
        scope.textContent = scopeSummary((read as { scope?: unknown }).scope);
        paint(readCoverage(read), read.because, unlistedCoverage(read));
      })
      .catch(() => {
        list.replaceChildren(errorState(t("panels.theSourceInventoryCouldNot"), t("panels.getV1Sources")));
        failed = true;
        reading = false;
      });
  }

  /*
   * The later ask wins, which every sibling panel already enforces and this one did not.
   *
   * Ask about a porosity log, ask about a seismic line, and if the first reply arrives second it
   * overwrites the second answer — leaving "Nothing here has ever looked for a porosity log" beside a
   * box reading "a seismic line". Every `then` here replaces the whole answer, so the *slower* reply
   * wins without this.
   */
  let turn = 0;

  askBox.addEventListener("submit", (event) => {
    event.preventDefault();
    const thing = what.value.trim();
    if (thing === "" || options.absence === undefined) return;
    const mine = ++turn;
    answer.replaceChildren(element("p", "src-why", t("panels.asking")));
    void options.absence(thing, where.value.trim() === "" ? null : where.value.trim())
      .then((read) => {
        if (mine !== turn) return;
        const entitlement = read.entitlement;
        answer.replaceChildren();
        // A kind, or the plain statement that none was given. Read raw, a missing kind threw on
        // `.replace` and the catch said the question could not be answered, which it had been.
        const kind = typeof entitlement.kind === "string" ? entitlement.kind : null;
        answer.append(kind === null
          ? chip("KIND NOT STATED", "warn")
          : chip(kind.replace(/_/g, " ").toUpperCase(), TONE[kind] ?? "plain"));
        answer.append(element("p", "src-why", entitlement.because));
        // `listOf`, because a reply that omits `sources` is a reply that named no source — not a
        // request that failed. Read raw, it threw *after* NOT SEARCHED and its reason were on screen,
        // and the catch then replaced a correct answer with "That question could not be answered."
        const from = listOf(entitlement.sources).items.filter((s): s is string => typeof s === "string");
        if (from.length > 0) {
          answer.append(element("p", "src-why", t("panels.from", { join: from.join(", ") })));
        }
      })
      .catch(() => {
        if (mine !== turn) return;
        answer.replaceChildren(errorState(t("panels.thatQuestionCouldNotBe"), "GET v1/sources/absence" /* i18n-exempt: an identifier, the same in every language */));
      });
  });

  return {
    subtitle: () =>
      absent ? "no inventory here"
        : failed ? "could not be read"
        : reading ? "reading…"
        : count === 0 && unlisted > 0 ? `${unlisted} unreadable row${unlisted === 1 ? "" : "s"}`
        : count === 0 ? "nothing read"
        : `${count} source${count === 1 ? "" : "s"}`,
    destroy: () => stage.remove(),
  };
}

export const sourcesPanel: PanelDefinition = {
  type: "sources",
  get name() {
    return "Sources read";
  },
  minWidth: 320,
  minHeight: 240,
  expresses: [],
  mount(body, context) {
    const options = (context.params["sources"] ?? {}) as SourcesOptions;
    return mountSources(body, options, context);
  },
};
