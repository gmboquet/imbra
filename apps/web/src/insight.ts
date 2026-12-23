import { readCalibrationProvenance, scopeSummary, type CalibrationProvenance } from "./record-scope.js";
import { t } from "./i18n.js";
import { stepText } from "./index-step.js";
/**
 * Two things the daemon computes about itself that nobody could previously see.
 *
 * **What this workspace is about.** The knowledge store could list what it held and say where each
 * item came from, and nothing about what any of it concerned. A list of 1,429 passages is not an
 * answer to "what do you know?".
 *
 * **Whether the confidence numbers mean anything.** Every claim in this app carries a confidence, and
 * the design notes have said all along that those numbers are ordinal rather than calibrated. That was
 * an honest disclaimer nobody could check. The daemon now measures it, so the disclaimer is a
 * measurement and can stop being true.
 */

export interface Subject {
  term: string;
  items: number | null;
  /** Subjects it travels with, so a word is seen in company rather than alone. */
  with: string[];
}

export interface Ontology {
  /**
   * Whether the daemon published this at all. An older one does not, and that is not an empty store:
   * without the flag both rendered "Nothing has been stored yet." over a workspace full of documents.
   */
  present: boolean;
  items: number | null;
  verdict: string;
  subjects: Subject[];
  /**
   * Whether these are sections the documents named, or terms that happened to cluster.
   *
   * Two different kinds of claim, and the panel says different things about them. Absent from an older
   * daemon, which never had headings to state — so the weaker reading is the safe default.
   */
  basis?: "stated" | "inferred";
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");
/*
 * A figure the record states, or null. A reader that turned every omitted count into 0 made a calibration bin
 * with no figures read "Expected 0%, actually 0% over 0 pieces — exactly as expected", an ontology with
 * no count read "— 0 items", and neither is a thing that was measured.
 */
const count = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function readOntology(raw: unknown): Ontology {
  const present = typeof raw === "object" && raw !== null && !Array.isArray(raw);
  const root = (present ? raw : {}) as Record<string, unknown>;
  const subjects = Array.isArray(root["subjects"]) ? root["subjects"] : [];
  return {
    present,
    items: count(root["items"]),
    verdict: text(root["verdict"]),
    // "stated" only when the daemon says so. Anything else — an older daemon, a missing field, a
    // value nobody recognises — reads as the weaker claim, which is the safe direction to be wrong in.
    basis: root["basis"] === "stated" ? "stated" : "inferred",
    subjects: subjects.flatMap((entry) => {
      const row = entry as Record<string, unknown>;
      const term = text(row["term"]);
      if (term === "") return [];
      const withRaw = Array.isArray(row["with"]) ? row["with"] : [];
      return [{ term, items: count(row["items"]), with: withRaw.map(text).filter(Boolean) }];
    }),
  };
}

export interface Calibration {
  provenance?: CalibrationProvenance;
  /** How many questions it was measured over. `null` when the record does not say. */
  n: number | null;
  ece: number | null;
  brier: number | null;
  verdict: string;
  bins: Array<{ from: number | null; to: number | null; n: number | null; predicted: number | null; observed: number | null }>;
  /** Whether the daemon published any of this. An older one says nothing, which is not a measurement. */
  present: boolean;
}

export function readCalibration(raw: unknown): Calibration {
  if (raw === null || typeof raw !== "object") {
    return { n: 0, ece: null, brier: null, verdict: "", bins: [], present: false };
  }
  const root = raw as Record<string, unknown>;
  const bins = Array.isArray(root["bins"]) ? root["bins"] : [];
  const rate = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    // `rate` rather than `num`: an omitted `n` is not a calibration measured over nothing, and
    // `panel-calibration` printed "off by 11 points over 0" from exactly that.
    ...("scope" in root || "target" in root ? { provenance: readCalibrationProvenance(root) } : {}),
    n: rate(root["n"]),
    ece: rate(root["ece"]),
    brier: rate(root["brier"]),
    verdict: text(root["verdict"]),
    bins: bins.flatMap((entry) => {
      const b = entry as Record<string, unknown>;
      return [{ from: count(b["from"]), to: count(b["to"]), n: count(b["n"]), predicted: count(b["predicted"]), observed: count(b["observed"]) }];
    }),
    present: true,
  };
}

/**
 * How a bin reads to somebody who has never met an expected calibration error.
 *
 * "predicted 80%, actually 55%" is a sentence anybody can act on. The ECE is shown too, once, for
 * whoever wants the single figure -- but the table is the thing a reader can check the verdict against,
 * and a verdict nobody can check is an assertion.
 */
const itemsIn = (n: number | null): string =>
  n === null ? t("research.anUnstatedNumberOfItems") : `${n} ${n === 1 ? t("research.item") : t("research.items")}`;

export function binLine(bin: Calibration["bins"][number]): string {
  if (bin.predicted === null || bin.observed === null || bin.n === null) {
    return t("research.aBinTheRecordGives");
  }
  const gap = Math.round(Math.abs(bin.observed - bin.predicted) * 100);
  const direction = bin.observed >= bin.predicted ? t("research.better") : t("research.worse");
  // `bin.n` was pluralised and the gap was not, so a one-point gap read "1 points worse than expected".
  const shape = gap === 0
    ? t("research.exactlyAsExpected")
    : (gap === 1 ? t("research.pointThanExpected", { gap, direction }) : t("research.pointsThanExpected", { gap, direction }));
  return (bin.n === 1 ? t("research.expectedActuallyOverPiece", { round: Math.round(bin.predicted * 100), round2: Math.round(bin.observed * 100), n: bin.n, shape }) : t("research.expectedActuallyOverPieces", { round: Math.round(bin.predicted * 100), round2: Math.round(bin.observed * 100), n: bin.n, shape }));
}

function paragraph(className: string, body: string): HTMLParagraphElement {
  const el = document.createElement("p");
  el.className = className;
  el.textContent = body;
  return el;
}

/**
 * The words that cluster in this store, and honestly not more than that.
 *
 * This panel used to be headed "What this workspace is about" and to call these subjects. On a store
 * of 159 passages of this project's own documentation it led with "scrolled", "abstains", "actively",
 * "outnumber" and "harmful" — every one a true fact about the vocabulary and none of them a subject.
 * The statistic underneath is pointwise mutual information over stemmed terms, which measures which
 * words keep company with which, and that is a genuinely different question from what a corpus is
 * about: an adverb that appears throughout one document clusters beautifully.
 *
 * Four ways of separating the two were measured on that store and all four failed. Requiring a term to
 * span several source files did not ("harmful" spans four). Counting how often a word follows a
 * determiner works cleanly for common words — "rather" 0.00, "corpus" 0.64 — and has no power at all
 * on the three-to-nine-occurrence words that are the actual problem, and passes adjectives on "a brief
 * description". A local model asked to sort nouns from the rest answered YES to all twenty-nine.
 * Comparing each term's embedding to the passages it appears in came out very nearly inverted:
 * "calibrated" scored 0.597 and "sidebar", a real subject, scored 0.386.
 *
 * Doing it properly needs linguistic knowledge this machine does not have. So the heading now says
 * what the statistic measures, and the list is presented as a way into the store rather than as its
 * shape — a noisy word beside a count of items a reader can go and look at costs them a glance, while
 * a noisy word presented as the subject of their workspace costs them their trust in the panel.
 */
export function renderOntology(container: HTMLElement, ontology: Ontology): void {
  container.replaceChildren();
  /*
   * Two claims, two headings.
   *
   * When the documents name their own sections, these *are* the subjects — written by somebody who
   * knew what the pages under them were about, correct by construction, needing no threshold and no
   * apology. When they do not, this falls back to terms that cluster, which is a much weaker thing
   * and is described as one. Using the same words for both would present the guess as though it were
   * the fact.
   */
  const stated = ontology.basis === "stated";
  const heading = document.createElement("h3");
  /*
   * Three headings, because an empty store is a third state and not a weak version of the second.
   *
   * Both of the headings below describe a *result*: sections the documents named, or terms that turned
   * out to cluster. With nothing stored there is no result to describe, and the fallback wording won:
   * a first run opened the Knowledge tab on "Words that keep company here" above "Nothing has been
   * stored yet." A newcomer reads a sentence about word company over a panel saying there is nothing,
   * and learns neither what the panel is for nor that they are the one who fills it.
   */
  heading.textContent =
    ontology.items === 0 || ontology.items === null
      ? t("research.whatThisWorkspaceIsAbout")
      : stated
        ? t("research.whatThisWorkspaceIsAbout")
        : t("research.wordsThatKeepCompanyHere");
  /*
   * The sentence under the heading says what is true, and "nothing stored" is true only of a store that
   * says it holds nothing. A reply with no verdict printed it above a thirty-five-section list, and a
   * daemon that publishes no ontology at all printed it too.
   */
  const says = !ontology.present
    ? t("research.thisDaemonDoesNotSay")
    : ontology.verdict !== ""
      ? ontology.verdict
      : ontology.items === 0 && ontology.subjects.length === 0
        ? t("research.nothingHasBeenStoredYet")
        : ontology.items !== null
          ? t("research.storedTheDaemonSentNo", { itemsIn: itemsIn(ontology.items) })
          : t("research.theDaemonSentNoSummary");
  container.append(heading, paragraph("muted", says));
  if (ontology.subjects.length === 0) return;
  container.append(
    paragraph(
      "muted",
      stated
        ? t("research.theSectionsTheseDocumentsDivide") +
            t("research.underEachWrittenByWhoever")
        : t("research.termsThatAppearTogetherMore") +
            t("research.itemsEachIsInA") +
            t("research.measuredAndWhetherAWord"),
    ),
  );

  const list = document.createElement("ul");
  list.className = "admin-list";
  list.setAttribute("aria-label", t("research.termsThatAppearTogetherIn"));
  for (const subject of ontology.subjects) {
    const row = document.createElement("li");
    row.dataset["subject"] = subject.term;
    const name = document.createElement("strong");
    name.textContent = subject.term;
    const detail = document.createElement("span");
    detail.className = "muted";
    // The neighbours are the point. A bare word is a search term; a word with its company is a topic.
    detail.textContent =
      subject.with.length > 0
        ? t("research.with", { itemsIn: itemsIn(subject.items), join: subject.with.join(", ") })
        : ` — ${itemsIn(subject.items)}`;
    row.append(name, detail);
    list.append(row);
  }
  container.append(list);
}

/** Whether the confidence numbers this app shows may be quoted or only compared. */
export function renderCalibration(container: HTMLElement, calibration: Calibration, options: { headed?: boolean } = {}): void {
  container.replaceChildren();
  // Settings passes `headed: false`: its section's opening line already carries this heading.
  if (options.headed !== false) {
    const heading = document.createElement("h3");
    heading.textContent = t("research.whetherTheseConfidenceNumbersMean");
    container.append(heading);
  }

  if (!calibration.present) {
    container.append(paragraph("muted", t("research.thisDaemonDoesNotMeasure")));
    return;
  }

  const provenance = calibration.provenance;
  container.append(paragraph("record-scope muted", scopeSummary(provenance?.scope)));
  const about = document.createElement("details"); about.className = "calibration-provenance";
  const summary = document.createElement("summary"); summary.textContent = t("research.whatThisCalibrationMeasures"); about.append(summary);
  for (const [name, value] of [["Target", provenance?.target], ["Model", provenance?.model], ["Dataset", provenance?.dataset], ["Split", provenance?.split], ["Method", provenance?.method], ["Generated", provenance?.generatedAt]]) {
    about.append(paragraph("muted", `${name}: ${value ?? t("research.notRecorded")}.`));
  }
  if (provenance?.receipts.length) for (const receipt of provenance.receipts) {
    about.append(paragraph("muted", (receipt.available ? t("research.sourceReceiptAvailableSha256", { path: receipt.path, value: receipt.sha256 ?? t("research.notRecorded") }) : t("research.sourceReceiptUnavailableSha256", { path: receipt.path, value: receipt.sha256 ?? t("research.notRecorded") }))));
  } else about.append(paragraph("muted", t("research.sourceReceiptsNotRecorded")));
  container.append(about);
  const verdict = paragraph("admin-verdict", calibration.verdict);
  verdict.dataset["calibration"] = calibration.ece === null ? "unmeasured" : "measured";
  container.append(verdict);

  if (calibration.ece !== null) {
    container.append(
      paragraph("muted", t("research.expectedCalibrationError", { ece: calibration.ece }) +
        (calibration.brier === null ? t("research.noBrierScoreReported") : t("research.brierScore", { brier: calibration.brier }))),
    );
  }

  if (calibration.bins.length === 0) return;
  const list = document.createElement("ul");
  list.className = "admin-list";
  list.setAttribute("aria-label", t("research.howPredictionsComparedWithOutcomes"));
  for (const bin of calibration.bins) {
    const row = document.createElement("li");
    row.dataset["bin"] = `${bin.from}-${bin.to}`;
    row.textContent = binLine(bin);
    list.append(row);
  }
  container.append(list);
}

/**
 * The one line under the "add a folder" control: what reading them saved, or what one is doing now.
 *
 * Two claims share a line because they are never both the interesting one. While a folder is being
 * read, "file 12 of 55 — describing a screenshot with base3.6:27b" is the only thing anybody wants;
 * the saving is a number to look at afterwards and does not change meanwhile.
 *
 * Adding a folder of screenshots to this workspace ran for hours with nothing on screen — no count, no
 * event, nothing between the button and a summary. The only way to tell a working index from a stuck
 * one was `lsof` on the daemon, which is the same defect the transcript had before tool calls were
 * shown, in the one panel where a long wait is the normal case.
 */
export interface IndexingLine {
  text: string;
  /** Whether this is work in flight, which the panel marks and animates. */
  working: boolean;
}

export function indexingLine(raw: unknown): IndexingLine {
  if (typeof raw !== "object" || raw === null) return { text: "", working: false };
  const extension = raw as { summary?: unknown; indexing?: unknown; indexing_now?: unknown };
  const doing = typeof extension.indexing === "string" ? extension.indexing.trim() : "";
  // Work in flight wins. A saving measured before this run began is still true and is not the answer
  // to "is it stuck".
  if (doing !== "") {
    // Its parts, where the daemon sends them, so the line is said in the interface's language.
    const now = extension.indexing_now as { step?: { code?: unknown; values?: unknown }; path?: unknown; done?: unknown; total?: unknown } | undefined;
    const step = now?.step ? stepText(now.step.code, now.step.values ?? null, null) : null;
    if (step && typeof now?.path === "string" && typeof now.done === "number" && typeof now.total === "number") {
      // `done` counts files finished, so describing the figures of the last one is "2 of 1" unclamped.
      return { text: t("library.readingNow", { step, file: now.path, n: Math.min(now.done + 1, now.total), total: now.total }), working: true };
    }
    return { text: `Reading — ${doing}`, working: true };
  }
  const summary = typeof extension.summary === "string" ? extension.summary : "";
  return { text: summary, working: false };
}
