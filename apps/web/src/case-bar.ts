import { scopeSentence, scopeSummary } from "./record-scope.js";
import { chip, element, emptyState, label, type PanelContext, errorState } from "./panel-frame.js";
import { degreeLabel } from "./selection.js";
import { count } from "./presentation.js";
import { t } from "./i18n.js";

/**
 * The case, in one strip: the question, the study area, the evidence revision, the execution state
 * and the selected scenario.
 *
 * This is the line a reader glances at before believing anything else on the screen, which makes it
 * the most dangerous place in the application to render an absence as a blank. A bar showing five
 * confident chips and one gap looks like a case with five facts; a bar showing five confident chips
 * and an empty slot looks like a case with five facts and a rendering bug. Neither reading is
 * available here, because a field that is not known says which *kind* of not-known it is.
 *
 * **Absence has kinds and they are kept apart**, which is the rule the whole product turns on:
 *
 * | | means |
 * |---|---|
 * | `unrecorded` | nobody set it — the record has no such field, or it is `null` |
 * | `empty` | somebody looked: the field is there and holds nothing |
 * | `not-done` | the record explicitly says this was not done |
 * | `not-found` | this search did not find it — **not** that it does not exist |
 *
 * The last two cannot be inferred from a value's shape, so they are only ever produced when the
 * record says them outright. The bar never promotes an `unrecorded` into a `not-done`: "nobody wrote
 * down a scenario" and "this case is not scenario-based" are different statements about the world and
 * only one of them is a decision somebody made.
 *
 * A note on the execution state: what is reported here is what the *case record* claims. The actual
 * queued and running work is in the execution drawer, and if the two disagree that disagreement is
 * visible rather than reconciled — a bar that quietly adopted the drawer's view would erase the fact
 * that the record is stale.
 */

/* -------------------------------------------------------------------------------- the vocabulary */

export type AbsenceKind = "unrecorded" | "empty" | "not-done" | "not-found";

/** What each absence says, spelled out. Shown in the chip's tooltip and used when a record gives no note. */
export const ABSENCE_MEANING: Record<AbsenceKind, string> = {
  unrecorded: t("research.nobodySetThis"),
  empty: t("research.recordedAndHoldsNothing"),
  "not-done": t("research.theRecordSaysThisWas"),
  "not-found": t("research.thisSearchDidNotFind2"),
};

/** The same meanings for several fields at once, as the bar groups them. */
export const ABSENCE_MEANING_PLURAL: Record<AbsenceKind, string> = {
  unrecorded: t("research.nobodySetThese"),
  empty: t("research.recordedAndHoldNothing"),
  "not-done": t("research.theRecordSaysTheseWere"),
  "not-found": t("research.thisSearchDidNotFind"),
};

/** The short word in the chip. Four distinct words, because they are four distinct findings. */
export const ABSENCE_LABEL: Record<AbsenceKind, string> = {
  unrecorded: "NOT SET",
  empty: "SET TO NOTHING",
  "not-done": "NOT DONE",
  "not-found": "NOT FOUND",
};

interface Missing {
  readonly known: false;
  readonly absence: AbsenceKind;
  /** What the record said, or what this reader worked out from the record. Never a fixed apology. */
  readonly note: string | null;
}

/** One field of a case: either a value, or one of the four ways it can be missing. */
export type CaseField<T> = { readonly known: true; readonly value: T } | Missing;

export interface StudyArea {
  /** The area's name, or null when the record gave an extent and never named it. */
  label: string | null;
  /** [west, south, east, north] in the CRS below, or null when no extent was recorded. */
  bbox: [number, number, number, number] | null;
  /**
   * The coordinate reference system for that extent, or null when none was recorded.
   *
   * An extent without a CRS is four numbers, not a place. The bar refuses to send it to the map and
   * says why, rather than guessing WGS 84 and putting a Cobalt Basin box in the Atlantic.
   */
  crs: string | null;
}

export interface EvidenceRevision {
  /** The deltas that make this revision up, in the order the record gives them. */
  deltas: readonly string[];
  /** "D0+D1". Written from the deltas rather than copied from a label the record supplied. */
  label: string;
}

export type ExecutionPhase =
  | "not-started"
  | "queued"
  | "running"
  | "blocked"
  | "completed"
  | "failed";

const PHASES: readonly ExecutionPhase[] = [
  "not-started",
  "queued",
  "running",
  "blocked",
  "completed",
  "failed",
];

export interface ExecutionReading {
  /** One of the six this bar understands, or null when the record used a word it does not. */
  phase: ExecutionPhase | null;
  /** Exactly what the record said, kept verbatim so an unrecognised word is still legible. */
  reported: string;
}

export interface ScenarioChoice {
  scenarioID: string;
  label: string;
}

export interface CaseState {
  scope?: unknown;
  caseID: string;
  question: CaseField<string>;
  studyArea: CaseField<StudyArea>;
  evidenceRevision: CaseField<EvidenceRevision>;
  /** What this case is to produce. Part of what makes a case explicit, and rarely recorded. */
  outputs: CaseField<string[]>;
  /** What the workspace may do, from the session's own authority: the stopping boundary. */
  permittedOperations: CaseField<string[]>;
  /** What the case is waiting on before its question can be answered. */
  prerequisites: CaseField<string[]>;
  execution: CaseField<ExecutionReading>;
  scenario: CaseField<ScenarioChoice>;
  /**
   * Every scenario this case defines, or null when it records no list at all.
   *
   * The distinction is the whole reason this is on the state rather than folded into the selection:
   * `[]` is a case that considered scenarios and defines none, `null` is a case that never mentioned
   * them. A reader deciding whether a comparison is possible needs different answers to those.
   */
  scenarios: readonly ScenarioChoice[] | null;
}

/* ----------------------------------------------------------------------------------- the reading */

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() !== "" ? v.trim() : null;

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.flatMap((x) => { const s = str(x); return s === null ? [] : [s]; }) : [];

const found = <T>(value: T): CaseField<T> => ({ known: true, value });
const missing = (absence: AbsenceKind, note: string | null): Missing => ({ known: false, absence, note });

/**
 * An explicit statement of absence, as the record is allowed to write one.
 *
 * `"absent"`, `"not-found"`, or `{ "state": "absent", "why": "…" }`. Only these produce the two
 * absences that cannot be inferred, because "the record says this was not done" is a claim the record
 * has to make. Anything this does not recognise returns null and the caller falls back to reading the
 * value's own shape.
 */
function readMarker(raw: unknown): Missing | null {
  if (typeof raw === "string") {
    if (raw === "absent" || raw === "not-done") return missing("not-done", null);
    if (raw === "not-found") return missing("not-found", null);
    return null;
  }
  if (!object(raw)) return null;
  const state = raw["state"];
  const why = str(raw["why"]);
  if (state === "absent" || state === "not-done") return missing("not-done", why);
  if (state === "not-found") return missing("not-found", why);
  if (state === "none" || state === "empty") return missing("empty", why);
  return null;
}

/**
 * A coordinate at the precision a glance can use.
 */
// One implementation, in `selection.ts` beside the bus contract these labels describe.
const degrees = degreeLabel;

function readBBox(raw: unknown): [number, number, number, number] | null {
  if (!Array.isArray(raw) || raw.length !== 4 || !raw.every(finite)) return null;
  const [a, b, c, d] = raw as number[];
  return [a!, b!, c!, d!];
}

function readQuestion(raw: unknown): CaseField<string> {
  const marker = readMarker(raw);
  if (marker !== null) return marker;
  if (typeof raw !== "string") return missing("unrecorded", "no question was recorded");
  // A blank question field is not the same as no question field. Somebody made the field.
  return raw.trim() === ""
    ? missing("empty", "the case carries a question and it is blank")
    : found(raw.trim());
}

function readStudyArea(raw: unknown): CaseField<StudyArea> {
  const marker = readMarker(raw);
  if (marker !== null) return marker;
  if (typeof raw === "string") {
    return raw.trim() === ""
      ? missing("empty", "the case carries a study area and it is blank")
      : found({ label: raw.trim(), bbox: null, crs: null });
  }
  if (!object(raw)) return missing("unrecorded", "no study area was recorded");
  const name = str(raw["label"]) ?? str(raw["name"]);
  const bbox = readBBox(raw["bbox"]);
  if (name === null && bbox === null) {
    return missing("empty", "the case carries a study area with neither a name nor an extent");
  }
  return found({ label: name, bbox, crs: str(raw["crs"]) });
}

function readEvidenceRevision(raw: unknown): CaseField<EvidenceRevision> {
  const marker = readMarker(raw);
  if (marker !== null) return marker;
  if (Array.isArray(raw)) {
    const deltas = strings(raw);
    // A list that exists and is empty was compiled by somebody. It is not a missing list.
    return deltas.length === 0
      ? missing("empty", "the case lists its evidence deltas and the list is empty")
      : found({ deltas, label: deltas.join("+") });
  }
  if (typeof raw === "string") {
    if (raw.trim() === "") return missing("empty", "the case carries an evidence revision and it is blank");
    const deltas = raw.split("+").flatMap((part) => { const s = str(part); return s === null ? [] : [s]; });
    return found({ deltas, label: raw.trim() });
  }
  return missing("unrecorded", "no evidence revision was recorded");
}

/**
 * The execution state, refusing to guess.
 *
 * `"IN_PROGRESS"` normalises to `in-progress`, which is not one of the six, so it is reported
 * verbatim with `phase: null` rather than being talked into `running`. Mapping an unfamiliar word
 * onto a familiar one is how a run that was blocked comes to be displayed as finished.
 */
function readExecution(raw: unknown): CaseField<ExecutionReading> {
  const marker = readMarker(raw);
  if (marker !== null) return marker;
  const word = typeof raw === "string" ? raw : object(raw) ? raw["state"] : null;
  if (typeof word !== "string") return missing("unrecorded", "no execution state was recorded");
  if (word.trim() === "") return missing("empty", "the case carries an execution state and it is blank");
  const normalised = word.trim().toLowerCase().replace(/[_\s]+/g, "-");
  return found({
    phase: normalised === "done" ? "completed" : PHASES.find((phase) => phase === normalised) ?? null,
    reported: word.trim(),
  });
}

function readScenario(raw: unknown): ScenarioChoice | null {
  const id = typeof raw === "string" ? str(raw) : object(raw) ? str(raw["scenarioID"]) ?? str(raw["id"]) : null;
  if (id === null) return null;
  const named = object(raw) ? str(raw["label"]) : null;
  return { scenarioID: id, label: named ?? id };
}

/**
 * Which scenario is selected, and — when none is — what that means here.
 *
 * Four different answers hide behind an empty scenario slot, and the note says which one this is:
 * the case defines none, the case defines several and nobody has chosen, the case never mentioned
 * scenarios, or the case names one that is not in its own list. That last is `not-found`: the
 * selection exists and this lookup failed, which is a defect in the record rather than an absence in
 * the world.
 */
function readSelectedScenario(
  raw: unknown,
  scenarios: readonly ScenarioChoice[] | null,
): CaseField<ScenarioChoice> {
  const marker = readMarker(raw);
  if (marker !== null) return marker;
  const selected = readScenario(raw);
  if (selected === null) {
    if (scenarios === null) {
      return missing("unrecorded", "no scenario is selected and the case records none to choose from");
    }
    if (scenarios.length === 0) {
      return missing("empty", "the case records its scenarios and defines none");
    }
    return missing("unrecorded", `${count(scenarios.length, "scenario")} defined; none is selected`);
  }
  if (scenarios === null) return found(selected);
  const match = scenarios.find((item) => item.scenarioID === selected.scenarioID);
  if (match === undefined) {
    return missing(
      "not-found",
      `the case selects "${selected.scenarioID}", which is not among the ` +
        `${count(scenarios.length, "scenario")} it defines`,
    );
  }
  return found(match);
}

/**
 * A plain list of words a case declares: its outputs, what it may do, what it is waiting on.
 *
 * The three the specification asks for that this record did not carry. All three go through one
 * reader because the distinction that matters is the same for each and is not about their contents:
 * a list that exists and is empty was compiled by somebody and says the case declares none, while an
 * absent key means nobody was ever asked. Rendering those the same way is how a case that states
 * nothing comes to look like a case that states nothing is required.
 */
function readWordList(raw: unknown, what: string): CaseField<string[]> {
  const marker = readMarker(raw);
  if (marker !== null) return marker;
  if (Array.isArray(raw)) {
    const words = strings(raw);
    /*
     * A list of things this cannot read is not an empty list.
     *
     * `strings` drops anything that is not a string, so `outputs: [{name: "map"}, {name: "report"}]`
     * came out as zero words and the bar announced "the case lists its outputs and the list is empty"
     * — stating that the case declares no outputs when it declares two. That is the third state this
     * function exists to keep apart, collapsed into the one that reads as settled.
     */
    if (words.length === 0 && raw.length > 0) {
      return missing("not-found", `the case lists ${raw.length} ${what} and none of them is text this can read`);
    }
    return words.length === 0
      ? missing("empty", `the case lists its ${what} and the list is empty`)
      : found(words);
  }
  if (typeof raw === "string") {
    const one = str(raw);
    return one === null
      ? missing("empty", `the case carries ${what} and it is blank`)
      : found([one]);
  }
  return missing("unrecorded", `nothing records this case's ${what}`);
}

const CASE_KEYS = [
  "caseID",
  "question",
  "studyArea",
  "evidenceRevision",
  "execution",
  "scenario",
  "scenarios",
  "outputs",
  "permittedOperations",
  "prerequisites",
] as const;

/**
 * Read a case, or say there is no case.
 *
 * `null` here means one thing only: nothing in what arrived describes a case. It is never returned
 * for a case whose fields are missing — that case exists and its fields say, one by one, how they are
 * missing. Collapsing the two would put "no case is loaded" on screen for a case somebody opened and
 * has not filled in, and the reader would go looking for the wrong problem.
 */
export function readCaseState(raw: unknown): CaseState | null {
  if (!object(raw)) return null;
  const source = object(raw["case"]) ? raw["case"] : raw;
  if (!CASE_KEYS.some((key) => key in source)) return null;

  const scenarios = Array.isArray(source["scenarios"])
    ? source["scenarios"].flatMap((item) => { const s = readScenario(item); return s === null ? [] : [s]; })
    : null;

  // The question stands in for an unnamed case, the way a gap report's question stands in for a
  // missing report id — and when there is no question either, the id says outright that the record
  // carried none rather than being a blank string two different cases would share.
  const asked = str(source["question"]);

  return {
    ...(raw["scope"] !== undefined ? { scope: raw["scope"] } : {}),
    caseID: str(source["caseID"]) ?? (asked === null ? "unidentified case" : asked.slice(0, 40)),
    question: readQuestion(source["question"]),
    studyArea: readStudyArea(source["studyArea"]),
    evidenceRevision: readEvidenceRevision(source["evidenceRevision"]),
    outputs: readWordList(source["outputs"], "outputs"),
    permittedOperations: readWordList(source["permittedOperations"], "permitted operations"),
    prerequisites: readWordList(source["prerequisites"], "unresolved prerequisites"),
    execution: readExecution(source["execution"]),
    scenario: readSelectedScenario(source["scenario"], scenarios),
    scenarios,
  };
}

/* --------------------------------------------------------------------------------- the rendering */

const PHASE_TONE: Record<ExecutionPhase, "plain" | "warn" | "bad" | "good"> = {
  "not-started": "plain",
  queued: "plain",
  running: "plain",
  blocked: "warn",
  completed: "good",
  failed: "bad",
};

const ABSENCE_TONE: Record<AbsenceKind, "plain" | "warn" | "bad" | "good"> = {
  unrecorded: "warn",
  empty: "plain",
  "not-done": "plain",
  "not-found": "warn",
};

/** The chip and the sentence that go where a value would have been. Never one without the other. */
function absence(field: Missing): HTMLElement[] {
  const mark = chip(ABSENCE_LABEL[field.absence], ABSENCE_TONE[field.absence]);
  mark.classList.add("case-bar-absence", `case-bar-absence-${field.absence}`);
  mark.setAttribute("title", ABSENCE_MEANING[field.absence]);
  return [mark, element("span", "case-bar-why", field.note ?? ABSENCE_MEANING[field.absence])];
}

/**
 * One of the three word lists, rendered whatever its state.
 *
 * Always drawn, including when nothing recorded it — that is the whole point. A case bar that showed
 * only the fields somebody had filled in looked complete while missing three of the five things the
 * specification says make a case explicit, and a reader had no way to tell the difference between a
 * case that declares no outputs and a case nobody asked.
 */
function wordListField(name: string, className: string, state: CaseField<string[]>): HTMLElement {
  if (!state.known) return field(name, className, absence(state));
  return field(name, className, [element("span", "case-bar-value", state.value.join(", "))]);
}

/** Effects as a reader says them. A word this does not know is shown as written. */
const EFFECT_WORDS: Record<string, string> = {
  pure: "compute", read: "read the workspace", write: "change the workspace", external: "reach outside this machine",
};

function permittedField(state: CaseField<string[]>): HTMLElement {
  if (!state.known) return field("may do", "case-bar-permitted", absence(state));
  const words = element("span", "case-bar-value", state.value.map((effect) => EFFECT_WORDS[effect] ?? effect).join(", "));
  words.setAttribute("title", state.value.join(", "));
  return field("may do", "case-bar-permitted", [words]);
}

/**
 * The fields the record does not fill, one line for each kind of not-known.
 *
 * Every field used to be drawn with its own chip and sentence, so a case with three fields filled read
 * as a wall of NOT SET. The rule that mattered is kept — every missing field is named, and which kind of
 * missing it is stays on screen in its own word — while the facts that are known come first. A note the
 * record gave is kept on the name, and written out where it is a decision or a failed search.
 */
function missingLine(kind: AbsenceKind, fields: readonly { name: string; note: string | null }[]): HTMLElement {
  const box = element("div", `case-bar-missing case-bar-missing-${kind}`);
  const mark = chip(ABSENCE_LABEL[kind], ABSENCE_TONE[kind]);
  mark.classList.add("case-bar-absence", `case-bar-absence-${kind}`);
  mark.setAttribute("title", ABSENCE_MEANING[kind]);
  const names = element("span", "case-bar-missing-names");
  const said = kind === "not-done" || kind === "not-found";
  for (const { name, note } of fields) {
    const item = element("span", "case-bar-missing-name", said && note ? `${name} — ${note}` : name);
    if (note) item.setAttribute("title", note);
    names.append(item);
  }
  box.append(mark, names, element("span", "case-bar-why", fields.length === 1 ? ABSENCE_MEANING[kind] : ABSENCE_MEANING_PLURAL[kind]));
  return box;
}

function field(name: string, className: string, contents: readonly HTMLElement[]): HTMLElement {
  const box = element("div", `case-bar-field ${className}`);
  box.append(label(name));
  for (const item of contents) box.append(item);
  return box;
}

function questionField(state: CaseField<string>): HTMLElement {
  if (!state.known) return field("question", "case-bar-question", absence(state));
  const text = element("span", "case-bar-value", state.value);
  text.setAttribute("title", state.value);
  return field("question", "case-bar-question", [text]);
}

/**
 * The study area, and the one control on this bar.
 *
 * The control is offered only when the area can actually be placed, and when it cannot the reason is
 * written next to it rather than left to a disabled grey rectangle. A disabled control with no
 * explanation is indistinguishable from a broken one, and the reader's next move — reload, complain,
 * or go and fetch a CRS — depends entirely on which it is.
 */
function studyAreaField(whole: CaseState, context: PanelContext): HTMLElement {
  const state = whole.studyArea;
  if (!state.known) return field("study area", "case-bar-area", absence(state));
  const area = state.value;
  const parts: HTMLElement[] = [];
  parts.push(
    area.label === null
      ? element("span", "case-bar-value case-bar-unnamed", t("research.extentOnlyNeverNamed"))
      : element("span", "case-bar-value", area.label),
  );

  /*
   * "use this area", not "show on map", because that is what pressing it does.
   *
   * It publishes the study area to the selection bus. Decision setup, the spatial queries and the support
   * panel act on a region, so the press is useful — but the map panel reacts only to a calculation and
   * draws nothing for a region, and a workspace with no georeferenced layers has no map frame to draw
   * on at all. Pressing "show on map" and then opening the map found "No georeferenced layers in this
   * run": a button naming a result it cannot produce. Drawing a region on the map is not built, and the
   * label no longer says it is.
   */
  const button = element("button", "case-bar-area-link", t("caseBar.useArea"));
  button.setAttribute("title", t("caseBar.useAreaTitle"));
  button.type = "button";
  if (area.bbox !== null && area.crs !== null) {
    /*
     * The daemon's study area is OGC order; the selection bus is latitude first.
     *
     * This published `area.bbox` unchanged, so "show on map" handed a longitude-first box to a bus
     * every other publisher fills latitude-first — and the decision panel, whose inputs are labelled
     * south/west/north/east, refused a perfectly good study area with "Latitudes must lie between
     * −90 and 90". This is the one place the two conventions meet, and it converts.
     */
    const [west, south, east, north] = area.bbox;
    const crs = area.crs;
    /*
     * Labelled, because the same box is printed in two orders in two places.
     *
     * This showed "west, south to east, north" and the selection strip shows the same extent
     * latitude-first, both as four bare numbers — so a reader comparing them saw two different boxes.
     * Naming the edges costs four characters and removes the question entirely.
     */
    parts.push(element("span", "case-bar-extent",
      t("research.wSToEN", { degrees: degrees(west), degrees2: degrees(south), degrees3: degrees(east), degrees4: degrees(north), crs })));
    button.addEventListener("click", () => {
      /*
       * The extent goes with the revision it was read under, and with the conversion applied above.
       *
       * Published bare, this was four numbers: a panel adopting them — decision setup writes them
       * straight into a target area — had no way to record which evidence they described, so a target
       * area checked against D0 and a target area checked against D0+D1 were stored identically. The
       * conversion is named for the same reason it is commented: a transposed box is still a valid
       * box, so the only way a reader catches one is by seeing that an axis swap happened.
       */
      context.bus.publish({
        kind: "region",
        bbox: [south, west, north, east],
        crs,
        source: {
          artifactID: whole.caseID,
          revision: whole.evidenceRevision.known ? whole.evidenceRevision.value.label : null,
          through: ["study area as recorded", "OGC longitude-first to latitude-first"],
        },
      }, context.instanceID);
    });
    parts.push(button);
  } else {
    const why =
      area.bbox === null
        ? t("research.noExtentWasRecordedSo")
        : t("research.theExtentHasNoCrs");
    button.disabled = true;
    button.setAttribute("title", why);
    parts.push(button, element("span", "case-bar-why", why));
  }
  return field("study area", "case-bar-area", parts);
}

/** Show the snapshot revision number and the date in the reader's local time. */
export function readableRevision(label: string): string {
  return label
    .replace(/\bsnapshot knowledge-(\d+)\b/, "knowledge revision $1")
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})/g, (instant) => {
      const when = new Date(instant);
      return Number.isNaN(when.getTime()) ? instant : when.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    });
}

function evidenceField(state: CaseField<EvidenceRevision>): HTMLElement {
  if (!state.known) return field("evidence", "case-bar-evidence", absence(state));
  const text = element("span", "case-bar-value", readableRevision(state.value.label));
  text.setAttribute("title", `${state.value.label} · ${count(state.value.deltas.length, t("research.delta"))}: ${state.value.deltas.join(", ")}`);
  return field("evidence", "case-bar-evidence", [text]);
}

function executionField(state: CaseField<ExecutionReading>): HTMLElement {
  if (!state.known) return field("execution", "case-bar-execution", absence(state));
  const reading = state.value;
  if (reading.phase === null) {
    /*
     * A word this bar does not know. It is shown as it was written, and marked as unread rather than
     * squeezed into the nearest familiar state — the failure being avoided is a case reported as
     * `awaiting_review` appearing on screen as "running".
     */
    const mark = chip(reading.reported.toUpperCase(), "warn");
    mark.classList.add("case-bar-unrecognised");
    /*
     * The reason rides on the chip rather than beside it. Spelled out inline it was a sentence about
     * the bar's own vocabulary sitting in the header of every run that reported an unfamiliar state —
     * the reader's eye had to cross it to reach the run. Same rule the progress strip follows: the
     * fact is on the page, the explanation is one hover away.
     */
    mark.setAttribute("title", t("research.thisBarDoesNotRecognise"));
    return field("execution", "case-bar-execution", [mark]);
  }
  const mark = chip(reading.phase.replace("-", " ").toUpperCase(), PHASE_TONE[reading.phase]);
  mark.classList.add("case-bar-phase", `case-bar-phase-${reading.phase}`);
  return field("execution", "case-bar-execution", [mark]);
}

function scenarioField(state: CaseField<ScenarioChoice>): HTMLElement {
  if (!state.known) return field("scenario", "case-bar-scenario", absence(state));
  const text = element("span", "case-bar-value", state.value.label);
  text.dataset["scenarioId"] = state.value.scenarioID;
  return field("scenario", "case-bar-scenario", [text]);
}

/**
 * Mount the bar, and hand back the two things a host needs: a way to say the case changed, and a way
 * to take it off the page again.
 *
 * `update` rebuilds. There is nothing here to lose by rebuilding — no scroll position, no sort order,
 * no brush — which is why this is allowed to do what a panel reacting to a selection must never do.
 */
/**
 * What the bar can be showing, which is more than "a case" or "no case".
 *
 * It was mounted with `null` while the case was being fetched, and `null` renders "No case is
 * loaded" — so the bar announced a confident absence during every load. And a failed fetch left it
 * there on purpose, under a comment saying a failed fetch is not "no case" and that leaving the bar
 * as it was is the honest outcome: what it already said was "no case". Loading and failing are their
 * own states, and neither is allowed to read as an answer.
 */
export type CaseBarState =
  | { kind: "loading" }
  | { kind: "failed"; request: string; why: string }
  | { kind: "loaded"; state: CaseState | null };

export function mountCaseBar(
  host: HTMLElement,
  state: CaseState | null,
  context: PanelContext,
): { update(next: CaseState | null): void; show(next: CaseBarState): void; destroy(): void } {
  const root = element("div", "case-bar");
  host.append(root);

  const render = (next: CaseState | null): void => {
    root.replaceChildren();
    root.removeAttribute("title");
    root.dataset["caseId"] = next === null ? "" : next.caseID;
    if (next === null) {
      /*
       * No case at all is one statement, made once. Five empty chips would be five statements, each
       * of them false: they would say the case exists and has no question, no area, no revision.
       */
      root.append(
        emptyState(
          t("research.noCaseIsLoadedSo") +
            t("research.permittedOperationsUnresolvedPrerequisitesExecut"),
        ),
      );
      return;
    }
    /*
     * The scope is this bar's own vocabulary — which of these facts describe the run and which
     * describe the whole workspace — and it is the same sentence on every case of the same shape.
     * Written out it was the first thing on the screen, ahead of the question it qualifies, on every
     * read; a reader crossed a sentence about the bar to reach the run. It now follows the rule the
     * rest of this file already follows: the fact is on the page, the explanation is one hover away.
     */
    root.setAttribute("title", `${scopeSentence(next.scope)}\n\n${scopeSummary(next.scope)}`);
    /*
     * Two tiers, because eight equal fields is a wall and not a bar.
     *
     * The question is what the run *is*, and it was one small field among eight, clipped to a line
     * and read at the same size as the evidence revision beside it. It is the headline now, with the
     * execution chip beside it; everything that qualifies it — the area, the evidence, what the run
     * may do, and every field nobody set — sits under it in the bar's small type. Nothing left the
     * bar: the same facts are on the same strip, in the order a reader needs them.
     */
    const head = element("div", "case-bar-head");
    const facts = element("div", "case-bar-facts");
    root.append(head, facts);
    const missing = new Map<AbsenceKind, { name: string; note: string | null }[]>();
    const place = (name: string, state: CaseField<unknown>, draw: () => HTMLElement, into: HTMLElement = facts): void => {
      if (state.known) { into.append(draw()); return; }
      missing.set(state.absence, [...(missing.get(state.absence) ?? []), { name, note: state.note }]);
    };
    place("question", next.question, () => questionField(next.question), head);
    place("execution", next.execution, () => executionField(next.execution), head);
    place("study area", next.studyArea, () => studyAreaField(next, context));
    place("evidence", next.evidenceRevision, () => evidenceField(next.evidenceRevision));
    place("outputs", next.outputs, () => wordListField("outputs", "case-bar-outputs", next.outputs));
    place("may do", next.permittedOperations, () => permittedField(next.permittedOperations));
    place("waiting on", next.prerequisites, () => wordListField("waiting on", "case-bar-prerequisites", next.prerequisites));
    place("scenario", next.scenario, () => scenarioField(next.scenario));
    for (const [kind, fields] of missing) facts.append(missingLine(kind, fields));
  };

  const show = (next: CaseBarState): void => {
    if (next.kind === "loaded") {
      render(next.state);
      return;
    }
    root.replaceChildren();
    root.removeAttribute("title");
    root.dataset["caseId"] = "";
    root.append(next.kind === "loading"
      ? emptyState(t("research.readingTheCase"))
      : errorState(t("research.theCaseCouldNotBe", { why: next.why }), next.request));
  };

  render(state);
  return { update: render, show, destroy: () => root.remove() };
}
