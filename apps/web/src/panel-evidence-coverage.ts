import {
  chip,
  element,
  emptyState,
  label,
  type PanelContext,
  type PanelDefinition,
  type PanelHandle,
} from "./panel-frame.js";
import { sameSelection, type Selection } from "./selection.js";
import { count } from "./presentation.js";
import { t } from "./i18n.js";

/**
 * What is known at the depth that matters, and what kind of not-known everything else is.
 *
 * The plan asks for one table by name: each well × the source, reservoir and seal intervals, with
 * penetration, logs, core and tests in the cells. It is the concrete answer to "what do we know at the
 * depth that matters?", and it is also the thing that settles the illustration's contradiction — one
 * nearby well reached target, later none did — because the reservoir and the deeper source interval
 * are different targets and a well-level answer cannot say which was meant.
 *
 * The hard part is not the four kinds of evidence. It is the absences, which the plan refuses to let
 * anyone merge:
 *
 * | | means | and it is closed by |
 * |---|---|---|
 * | `not-penetrated` | the wellbore never reached this interval | drilling, and nothing else |
 * | `inaccessible` | it exists, and permission was refused | obtaining the permission |
 * | `not-found` | **this search** did not find it | searching wider |
 * | `never-collected` | the record says it was never acquired | acquiring it |
 * | `unusable` | located, and unfit for this use | re-acquiring or reprocessing |
 *
 * Five states, five different actions, and one blank cell if they are collapsed. `not-found` carries
 * the most weight of the five and is the easiest to lose: it is a statement about the search, not
 * about the world, and it is only meaningful against a stated scope. A matrix with no `searched` list
 * cannot support it at all, and says so rather than letting every `?` quietly read as "there is none".
 *
 * Nothing here invents a cell. A row that skipped a column is materialised as `not-found` against this
 * matrix's own scope, because a blank is read as "no" and that is the substitution the whole exercise
 * exists to prevent.
 */

/* ------------------------------------------------------------------------------------- the states */

export type CoverageState =
  /* held: the four rungs of what a wellbore can actually give you at an interval */
  | "penetrated"
  | "logged"
  | "cored"
  | "tested"
  /* the wellbore's own limit, which is not an absence of evidence but an absence of wellbore */
  | "not-penetrated"
  /* the four kinds of absence, kept apart */
  | "inaccessible"
  | "not-found"
  | "never-collected"
  | "unusable";

/** Every state, in the order the legend and the tally use. */
export const COVERAGE_STATES: readonly CoverageState[] = [
  "penetrated",
  "logged",
  "cored",
  "tested",
  "not-penetrated",
  "inaccessible",
  "not-found",
  "never-collected",
  "unusable",
];

/** The four that mean something is in hand. */
export const HELD_STATES: readonly CoverageState[] = ["penetrated", "logged", "cored", "tested"];

/** The four kinds of absence. `not-penetrated` is deliberately not among them. */
export const ABSENCE_STATES: readonly CoverageState[] = [
  "inaccessible",
  "not-found",
  "never-collected",
  "unusable",
];

export const isHeld = (state: CoverageState): boolean => HELD_STATES.includes(state);
export const isAbsence = (state: CoverageState): boolean => ABSENCE_STATES.includes(state);

/**
 * Each state in words, for the legend and for every cell's title.
 *
 * Written as sentences rather than terms because the difference between two of them is a whole
 * sentence: "we did not find it" and "it was never taken" are opposite findings that a two-word label
 * makes look like synonyms.
 */
export const COVERAGE_LABEL: Record<CoverageState, string> = {
  penetrated: t("evidence.theWellboreReachedThisInterval"),
  logged: t("evidence.wirelineLogsOverThisInterval"),
  cored: t("evidence.coreFromThisIntervalIs"),
  tested: t("evidence.thisIntervalWasFlowTested"),
  "not-penetrated": t("evidence.theWellboreNeverReachedThis"),
  inaccessible: t("evidence.itExistsAndPermissionTo"),
  "not-found": t("evidence.thisSearchDidNotFind"),
  "never-collected": t("evidence.theRecordSaysItWas"),
  unusable: t("evidence.locatedAndUnfitForThis"),
};

/**
 * The mark in the cell.
 *
 * Nine distinct marks, none of them blank. A cell that renders as empty space is read as "no", and
 * four of these nine mean four different things that are not "no". The marks carry the distinction
 * without stylesheet help, which matters because a panel whose honesty depends on a colour is a panel
 * that lies in a monochrome screenshot.
 */
export const COVERAGE_MARK: Record<CoverageState, string> = {
  penetrated: t("evidence.pen"),
  logged: t("evidence.log"),
  cored: t("evidence.core"),
  tested: t("evidence.test"),
  "not-penetrated": "—",
  inaccessible: t("evidence.lock"),
  "not-found": "?",
  "never-collected": t("evidence.never"),
  unusable: t("evidence.unfit"),
};

/**
 * What would close this cell, which is the reason the five are not one.
 *
 * A reader deciding between "search harder", "ask the operator", "shoot a survey" and "drill" is
 * choosing between four different budgets. Rendering all four as "missing" hands them no way to
 * choose, and rendering `not-found` as "acquire it" spends money on something that may already exist.
 */
export const COVERAGE_REMEDY: Record<CoverageState, string | null> = {
  penetrated: null,
  logged: null,
  cored: null,
  tested: null,
  "not-penetrated": t("evidence.onlyANewOrDeepened"),
  inaccessible: t("evidence.obtainThePermissionTheRecord"),
  "not-found": t("evidence.widenTheSearchThisSays"),
  "never-collected": t("evidence.acquireItTheRecordSays"),
  unusable: t("evidence.reAcquireOrReprocessIt"),
};

/* -------------------------------------------------------------------------------------- the shape */

export interface CoverageCell {
  state: CoverageState;
  /**
   * Where this was determined, or where the search looked. Never blank.
   *
   * On a `not-found` this is the entire content of the cell: "we searched LOG_MAIN and the 1976
   * final well report" is what makes it a finding rather than an assertion nobody can check.
   */
  source: string;
  /**
   * The call or artifact this cell came from, so the original source opens from the cell.
   *
   * `null` when nothing in the run established it — which is itself common on the absence states, and
   * is why the link is optional rather than a broken button.
   */
  evidenceID: string | null;
  /** Who holds the permission, why it is unfit, what was tested — one line, or nothing. */
  note: string | null;
}

export interface CoverageInterval {
  intervalID: string;
  label: string;
  /**
   * Which part of the petroleum system this interval is.
   *
   * The plan's matrix is well × source/reservoir/seal, and the roles are what make the columns
   * comparable across wells whose formation names differ.
   */
  role: "source" | "reservoir" | "seal" | "other";
}

export interface CoverageWell {
  wellID: string;
  label: string;
  /** Keyed by `intervalID`. A missing key is filled in as `not-found`, never left blank. */
  cells: Record<string, CoverageCell>;
  /**
   * Where the well is, so the map and this matrix can be shown to agree.
   *
   * `null` when the record carries no location — in which case the well is in this table and cannot
   * be pointed at on the map, which is a gap worth seeing rather than a well worth hiding.
   */
  location: { crs: string; bbox: [number, number, number, number] } | null;
}

export interface CoverageMatrix {
  coverageID: string;
  /** The decision branch this coverage answers, from the question-to-evidence matrix. */
  branch: string | null;
  intervals: CoverageInterval[];
  wells: CoverageWell[];
  /**
   * Where the search looked. Without it, no `not-found` in this table means anything.
   *
   * `[]` is legal and is itself the finding: a matrix that records no scope can report that it holds
   * nothing, and cannot report that nothing exists.
   */
  searched: string[];
  /** How far the search reached — area, depth range, dates. `null` when nobody stated one. */
  extent: string | null;
  /** The access regimes checked, so an `inaccessible` cell is something a person can go and unlock. */
  permissions: string[];
}

/* ------------------------------------------------------------------------------------- the counts */

export interface CoverageTally {
  byState: Record<CoverageState, number>;
  /** Cells with something in hand. */
  held: number;
  /** Cells the wellbore never reached. Counted apart: it is not an absence of evidence. */
  notPenetrated: number;
  total: number;
}

const zeroCounts = (): Record<CoverageState, number> => ({
  penetrated: 0,
  logged: 0,
  cored: 0,
  tested: 0,
  "not-penetrated": 0,
  inaccessible: 0,
  "not-found": 0,
  "never-collected": 0,
  unusable: 0,
});

/**
 * The nine states, counted apart and never summed into "missing".
 *
 * `held` and `notPenetrated` are rolled up because the four held states are rungs of one ladder and
 * "the well did not get there" is one fact. The four absences are not rolled up anywhere in this
 * file, because each of them is answered by a different action.
 */
export function coverageTally(matrix: CoverageMatrix, intervals: readonly CoverageInterval[] = matrix.intervals): CoverageTally {
  const byState = zeroCounts();
  for (const well of completedCoverage(matrix, intervals)) {
    for (const interval of intervals) {
      const cell = well.cells[interval.intervalID];
      if (cell !== undefined) byState[cell.state] += 1;
    }
  }
  return {
    byState,
    held: HELD_STATES.reduce((sum, state) => sum + byState[state], 0),
    notPenetrated: byState["not-penetrated"],
    total: matrix.wells.length * intervals.length,
  };
}

/**
 * The absences as a sentence, naming only the kinds that occur.
 *
 * Used where there is room for one line and not for a legend. It still names them separately: a
 * compact state that said "9 missing" would have performed the collapse in the one place a reader
 * looks when the panel is too small to show its own table.
 */
export function absenceSentence(tally: CoverageTally): string {
  const parts = ABSENCE_STATES.filter((state) => tally.byState[state] > 0).map(
    (state) => `${tally.byState[state]} ${ABSENCE_PHRASE[state]}`,
  );
  return parts.length === 0 ? "nothing absent" : parts.join(", ");
}

/** Two words for a chip, where the legend below carries the rest. */
const ABSENCE_WORD: Record<CoverageState, string> = {
  penetrated: "penetrated",
  logged: "logged",
  cored: "cored",
  tested: "tested",
  "not-penetrated": "not penetrated",
  inaccessible: "inaccessible",
  "not-found": "not found",
  "never-collected": "never collected",
  unusable: "unusable",
};

/**
 * The longer phrasing, for the places where the words stand alone.
 *
 * The compact state is the reason this exists. A pane below the minimum has no legend and no scope
 * line under it, so "3 not found" there would be read as "3 are not there" — and the compact line is
 * the only thing a reader sees at that size.
 */
const ABSENCE_PHRASE: Record<CoverageState, string> = {
  ...ABSENCE_WORD,
  "not-found": "not found by this search",
  "never-collected": "documented as never collected",
  inaccessible: "inaccessible behind a permission",
  unusable: "located and unusable",
};

/**
 * Every cell filled in, so no cell in the grid can be blank.
 *
 * A row that skipped a column is materialised as `not-found` carrying this matrix's own search scope.
 * The alternative — an empty square — is read as "there is none", which is the one reading the record
 * does not support.
 */
export function completedCoverage(
  matrix: CoverageMatrix,
  intervals: readonly CoverageInterval[] = matrix.intervals,
): CoverageWell[] {
  const scope =
    matrix.searched.length === 0
      ? "this record states no search scope, so nothing here says where it was looked for"
      : `not recorded in ${matrix.searched.join(", ")}`;
  return matrix.wells.map((well) => ({
    ...well,
    cells: Object.fromEntries(
      intervals.map((interval) => [
        interval.intervalID,
        well.cells[interval.intervalID] ?? {
          state: "not-found" as const,
          source: scope,
          evidenceID: null,
          note: null,
        },
      ]),
    ),
  }));
}

export interface CoverageGap {
  wellID: string;
  wellLabel: string;
  intervalID: string;
  intervalLabel: string;
  state: CoverageState;
  source: string;
  note: string | null;
}

/**
 * The absent cells as their own list, grouped by what would close them.
 *
 * A gap inside a full table is a gap nobody reads, and four gaps that need four different actions
 * inside one list is a list nobody can act on. `not-penetrated` is included as its own group because
 * "drill deeper" is an action too, and excluded from any count of missing evidence.
 */
export function coverageGaps(
  matrix: CoverageMatrix,
  intervals: readonly CoverageInterval[] = matrix.intervals,
): Map<CoverageState, CoverageGap[]> {
  const grouped = new Map<CoverageState, CoverageGap[]>();
  for (const well of completedCoverage(matrix, intervals)) {
    for (const interval of intervals) {
      const cell = well.cells[interval.intervalID];
      if (cell === undefined || isHeld(cell.state)) continue;
      const held = grouped.get(cell.state) ?? [];
      held.push({
        wellID: well.wellID,
        wellLabel: well.label,
        intervalID: interval.intervalID,
        intervalLabel: interval.label,
        state: cell.state,
        source: cell.source,
        note: cell.note,
      });
      grouped.set(cell.state, held);
    }
  }
  return grouped;
}

/**
 * What this matrix cannot support, said out loud.
 *
 * The two that matter: a `not-found` with no stated scope is not a finding about the subsurface, and
 * an `inaccessible` with no stated permission regime is not something anybody can go and unlock. Both
 * are silent failures otherwise — the table looks complete either way.
 */
export function coverageLimits(matrix: CoverageMatrix): string[] {
  const limits: string[] = [];
  const tally = coverageTally(matrix);
  if (matrix.searched.length === 0 && tally.byState["not-found"] > 0) {
    limits.push(
      "This record states no search scope, so a NOT FOUND here says only that this record has none — " +
        "not that the data does not exist.",
    );
  }
  if (matrix.permissions.length === 0 && tally.byState.inaccessible > 0) {
    limits.push(
      "No access regime is named, so a LOCK cell says the data was withheld without saying who could release it.",
    );
  }
  if (matrix.extent === null) {
    limits.push("No search extent is recorded, so the coverage of this table is unstated.");
  }
  const unplaced = matrix.wells.filter((well) => well.location === null).length;
  if (unplaced > 0) {
    // The acceptance criterion is that the map and this matrix agree. A well with no location cannot
    // be checked against the map at all, which is a different failure from the two disagreeing.
    limits.push(
      `${count(unplaced, "well")} in this table carries no location, so ${
        unplaced === 1 ? "it" : "they"
      } cannot be checked against the map.`,
    );
  }
  return limits;
}

/* ---------------------------------------------------------------------------------- the reading */

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((item): item is string => typeof item === "string") : [];

const ROLES: CoverageInterval["role"][] = ["source", "reservoir", "seal", "other"];

/**
 * A cell, with `not-found` as the only default.
 *
 * Anything this reader does not understand becomes `not-found`, never `never-collected` and never a
 * held state. That asymmetry is deliberate: a record this code could not parse has not been
 * successfully found, and guessing in the other direction would manufacture either evidence or a
 * documented absence out of a typo.
 */
function readCell(raw: unknown): CoverageCell | null {
  if (!object(raw)) return null;
  const state = COVERAGE_STATES.find((item) => item === str(raw["state"]));
  return {
    state: state ?? "not-found",
    source: str(raw["source"]) ?? "source not recorded",
    evidenceID: str(raw["evidenceID"]) ?? str(raw["fromCallID"]),
    note: str(raw["note"]),
  };
}

function readBBox(raw: unknown): CoverageWell["location"] {
  if (!object(raw)) return null;
  const crs = str(raw["crs"]);
  const bbox = raw["bbox"];
  if (crs === null || !Array.isArray(bbox) || bbox.length !== 4) return null;
  if (!bbox.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  /*
   * Latitude first, per the selection bus — and unconverted, because nothing produces this field.
   *
   * The daemon's one `bbox` is the study area, in OGC order, converted in `case-bar.ts`. If a
   * producer is ever wired for this record it will almost certainly emit OGC too, and passing it
   * through would publish a transposed box: swapping a rectangle's axes gives another valid
   * rectangle in the wrong hemisphere, which nothing downstream refuses. Convert here when that
   * producer appears; the four names below are deliberate, so the order cannot be read as decided.
   */
  const [south, west, north, east] = bbox as number[];
  return { crs, bbox: [south!, west!, north!, east!] };
}

/**
 * Read a coverage matrix, or nothing.
 *
 * Refused outright when it has no intervals: the columns are the whole claim of this table, and a
 * well-level answer is exactly the answer the plan says not to give. Wells may be `[]` — somebody
 * looked and there were none — and that renders as an empty table with its scope above it, which is a
 * different statement from no table at all.
 */
export function readCoverage(raw: unknown): CoverageMatrix | null {
  if (!object(raw)) return null;
  // Either a document that carries one under `coverage`, or the matrix itself.
  const entry = object(raw["coverage"]) ? raw["coverage"] : raw;
  const intervals = (Array.isArray(entry["intervals"]) ? entry["intervals"] : []).flatMap(
    (item): CoverageInterval[] => {
      if (!object(item)) return [];
      const intervalLabel = str(item["label"]);
      if (intervalLabel === null) return [];
      return [
        {
          intervalID: str(item["intervalID"]) ?? intervalLabel,
          label: intervalLabel,
          role: ROLES.find((role) => role === str(item["role"])) ?? "other",
        },
      ];
    },
  );
  if (intervals.length === 0) return null;

  const wells = (Array.isArray(entry["wells"]) ? entry["wells"] : []).flatMap(
    (item): CoverageWell[] => {
      if (!object(item)) return [];
      const wellLabel = str(item["label"]);
      if (wellLabel === null) return [];
      const cells: Record<string, CoverageCell> = {};
      if (object(item["cells"])) {
        for (const [intervalID, value] of Object.entries(item["cells"])) {
          const cell = readCell(value);
          if (cell !== null) cells[intervalID] = cell;
        }
      }
      return [
        {
          wellID: str(item["wellID"]) ?? wellLabel,
          label: wellLabel,
          cells,
          location: readBBox(item["location"]),
        },
      ];
    },
  );

  return {
    coverageID: str(entry["coverageID"]) ?? "coverage",
    branch: str(entry["branch"]),
    intervals,
    wells,
    searched: strings(entry["searched"]),
    extent: str(entry["extent"]),
    permissions: strings(entry["permissions"]),
  };
}

/* -------------------------------------------------------------------------------------- the panel */

/** Which columns a filter value selects. `all`, `role:<role>` or `id:<intervalID>`. */
export function intervalsFor(matrix: CoverageMatrix, filter: string): CoverageInterval[] {
  if (filter.startsWith("role:")) {
    const role = filter.slice(5);
    const chosen = matrix.intervals.filter((interval) => interval.role === role);
    return chosen.length === 0 ? matrix.intervals : chosen;
  }
  if (filter.startsWith("id:")) {
    const id = filter.slice(3);
    const chosen = matrix.intervals.filter((interval) => interval.intervalID === id);
    return chosen.length === 0 ? matrix.intervals : chosen;
  }
  return matrix.intervals;
}

export function mountEvidenceCoverage(
  body: HTMLElement,
  coverage: CoverageMatrix,
  context: PanelContext,
): PanelHandle {
  const toolbar = element("div", "wb-toolbar coverage-toolbar");
  const stage = element("div", "wb-stage coverage");
  body.append(toolbar, stage);

  let filter = typeof context.params["interval"] === "string" ? context.params["interval"] : "all";

  const picker = document.createElement("select");
  picker.className = "wb-select coverage-picker";
  picker.setAttribute("aria-label", t("evidence.whichIntervals"));
  const options: Array<[string, string]> = [["all", "all intervals"]];
  for (const role of ROLES) {
    if (coverage.intervals.some((interval) => interval.role === role)) {
      options.push([`role:${role}`, `${role} intervals`]);
    }
  }
  for (const interval of coverage.intervals) {
    options.push([`id:${interval.intervalID}`, interval.label]);
  }
  for (const [value, text] of options) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = text;
    picker.append(option);
  }
  if (!options.some(([value]) => value === filter)) filter = "all";
  picker.value = filter;
  toolbar.append(label("interval"), picker);

  const counts = element("div", "coverage-counts");
  toolbar.append(counts);

  const scopeBox = element("div", "coverage-scope");
  const limitBox = element("div", "coverage-limits");
  const scroll = element("div", "coverage-scroll");
  const legendBox = element("div", "coverage-legend");
  const gapBox = element("div", "coverage-gaps");
  stage.append(scopeBox, limitBox, scroll, legendBox, gapBox);

  const select = (selection: Selection): void => context.bus.publish(selection, context.instanceID);

  const paint = (): void => {
    const shown = intervalsFor(coverage, filter);
    paintCounts(counts, coverageTally(coverage, shown), shown.length !== coverage.intervals.length);
    paintScope(scopeBox, coverage);
    paintLimits(limitBox, coverage);
    paintGrid(scroll, coverage, shown, select);
    paintLegend(legendBox, coverage, shown);
    paintGaps(gapBox, coverage, shown);
  };

  picker.addEventListener("change", () => {
    filter = picker.value === "" ? "all" : picker.value;
    context.setParams({ ...context.params, interval: filter });
    paint();
  });
  paint();

  return {
    subtitle: () => {
      const shown = intervalsFor(coverage, filter);
      const tally = coverageTally(coverage, shown);
      return (
        `${count(coverage.wells.length, "well")} × ${count(shown.length, "interval")} · ` +
        `${tally.held} held · ${absenceSentence(tally)}`
      );
    },
    compact: () => {
      const shown = intervalsFor(coverage, filter);
      const tally = coverageTally(coverage, shown);
      return (
        `${coverage.branch ?? "Evidence coverage"}: ${tally.held} of ${tally.total} well-interval ` +
        `cells hold something, ${tally.notPenetrated} were never reached by the bit, and the rest are ` +
        `${absenceSentence(tally)} — four different problems, not one.`
      );
    },
    react: (selection) => {
      for (const cell of scroll.querySelectorAll<HTMLElement>(".coverage-cell")) {
        cell.classList.toggle(
          "is-selected",
          selection?.kind === "call" && cell.dataset["callId"] === selection.callID,
        );
      }
      for (const row of scroll.querySelectorAll<HTMLElement>(".coverage-row")) {
        const well = coverage.wells.find((item) => item.wellID === row.dataset["wellId"]);
        const at = well?.location ?? null;
        row.classList.toggle(
          "is-selected",
          at !== null && sameSelection(selection, { kind: "region", bbox: at.bbox, crs: at.crs }),
        );
      }
    },
  };
}

export const evidenceCoveragePanel: PanelDefinition = {
  type: "evidence-coverage",
  get name() {
    return "Evidence coverage";
  },
  minWidth: 320,
  minHeight: 220,
  /*
   * `region` as well as `call`, because the acceptance criterion is that the map and this matrix
   * agree. A well row publishes its footprint and highlights when the map publishes the same one; a
   * panel that expressed only `call` would dim itself the moment somebody clicked the well on the map.
   */
  expresses: ["call", "region"],
  mount(body, context) {
    const coverage = readCoverage(context.run) ?? readCoverage(context.params);
    if (coverage === null) {
      const stage = element("div", "wb-stage coverage");
      body.append(stage);
      stage.append(
        emptyState(
          context.run?.absences["evidence-coverage"] ??
            (context.run === null
              ? t("evidence.noRunIsLoadedSo")
              : t("evidence.thisRunBuiltNoInterval") +
                t("evidence.saysNothingAboutWhatThe")),
        ),
      );
      return { subtitle: () => "no coverage matrix" };
    }
    return mountEvidenceCoverage(body, coverage, context);
  },
};

/* ------------------------------------------------------------------------------------- the paints */

function paintCounts(box: HTMLElement, tally: CoverageTally, filtered: boolean): void {
  box.replaceChildren();
  box.append(chip(`${tally.held} HELD`, "good"));
  box.append(chip(`${tally.notPenetrated} NOT PENETRATED`, "plain"));
  /*
   * One chip per kind of absence, always, including the zeroes.
   *
   * Hiding a zero would make "we searched and found nothing" and "we never looked" render identically
   * — as an absent chip — which is the collapse this panel exists to prevent, performed in the
   * summary line rather than the table.
   */
  for (const state of ABSENCE_STATES) {
    box.append(
      chip(
        `${tally.byState[state]} ${ABSENCE_WORD[state].toUpperCase()}`,
        tally.byState[state] === 0 ? "plain" : state === "not-found" ? "warn" : "bad",
      ),
    );
  }
  if (filtered) box.append(chip("SHOWING SOME COLUMNS", "warn"));
}

function paintScope(box: HTMLElement, matrix: CoverageMatrix): void {
  box.replaceChildren();
  if (matrix.branch !== null) {
    box.append(element("p", "coverage-branch", t("evidence.decisionBranch", { branch: matrix.branch })));
  }
  box.append(
    element(
      "p",
      "coverage-searched",
      matrix.searched.length === 0
        ? t("evidence.searchedNothingRecorded")
        : t("evidence.searchedABelowMeansNot", { join: matrix.searched.join(" · ") }),
    ),
  );
  box.append(
    element(
      "p",
      "coverage-extent",
      matrix.extent === null
        ? t("evidence.coverageOfThatSearchNot")
        : t("evidence.coverageOfThatSearch", { extent: matrix.extent }),
    ),
  );
  box.append(
    element(
      "p",
      "coverage-permissions",
      matrix.permissions.length === 0
        ? t("evidence.permissionsCheckedNoneRecorded")
        : t("evidence.permissionsChecked", { join: matrix.permissions.join(" · ") }),
    ),
  );
}

function paintLimits(box: HTMLElement, matrix: CoverageMatrix): void {
  box.replaceChildren();
  for (const line of coverageLimits(matrix)) {
    box.append(element("p", "coverage-limit", line));
  }
}

/**
 * The grid, inside its own horizontal scroller.
 *
 * The wrapper is not cosmetic. A twelve-well by nine-interval table that widens its own pane pushes
 * the interval picker and the counts off the right edge, and a panel that has scrolled away its own
 * controls cannot be got back to without scrolling something the reader did not mean to scroll.
 */
function paintGrid(
  box: HTMLElement,
  matrix: CoverageMatrix,
  intervals: readonly CoverageInterval[],
  select: (selection: Selection) => void,
): void {
  box.replaceChildren();
  const grid = element("div", "coverage-grid");
  /*
   * The column count as an attribute rather than through the CSSOM.
   *
   * `style.setProperty` is the same thing and cannot be exercised outside a browser, which would put
   * the one line that decides the table's shape beyond the reach of every test in this repository.
   * Written this way it is checkable, and the stylesheet reads `var(--coverage-columns)` either way.
   */
  grid.dataset["columns"] = String(intervals.length);
  grid.setAttribute("style", `--coverage-columns: ${intervals.length}`);

  const head = element("div", "coverage-row coverage-head");
  head.append(element("span", "coverage-well", t("evidence.well")));
  for (const interval of intervals) {
    const column = element("span", `coverage-column is-${interval.role}`);
    column.append(element("span", "coverage-column-label", interval.label));
    column.append(element("span", "coverage-column-role", interval.role));
    head.append(column);
  }
  grid.append(head);

  if (matrix.wells.length === 0) {
    // `[]` wells: somebody looked and there were none. Said in words, because an empty grid under a
    // filled header reads as a rendering failure.
    grid.append(
      element(
        "div",
        "coverage-none",
        t("evidence.noWellsAreInThis"),
      ),
    );
  }

  for (const well of completedCoverage(matrix, intervals)) {
    const row = element("div", "coverage-row");
    row.dataset["wellId"] = well.wellID;
    const at = well.location;
    if (at === null) {
      const name = element("span", "coverage-well is-unplaced");
      name.append(element("span", "coverage-well-label", well.label));
      name.append(chip("NO LOCATION", "warn"));
      name.title = t("evidence.thisWellCarriesNoLocation");
      row.append(name);
    } else {
      const name = element("button", "coverage-well is-linked");
      name.type = "button";
      name.append(element("span", "coverage-well-label", well.label));
      name.title = t("evidence.showOnTheMap", { label: well.label, crs: at.crs });
      name.addEventListener("click", () => select({ kind: "region", bbox: at.bbox, crs: at.crs }));
      row.append(name);
    }
    for (const interval of intervals) {
      row.append(cellNode(well.cells[interval.intervalID]!, select));
    }
    grid.append(row);
  }
  box.append(grid);
}

function cellNode(cell: CoverageCell, select: (selection: Selection) => void): HTMLElement {
  const detail = [COVERAGE_LABEL[cell.state], cell.source, cell.note, COVERAGE_REMEDY[cell.state]]
    .filter((line): line is string => line !== null)
    .join("\n");
  const evidenceID = cell.evidenceID;
  if (evidenceID === null) {
    const node = element("span", `coverage-cell is-${cell.state}`);
    node.append(element("span", "coverage-mark", COVERAGE_MARK[cell.state]));
    node.title = detail;
    return node;
  }
  // Linked cells are buttons, because "original source opens from the selected claim" is an
  // acceptance criterion and a div with a click handler cannot be reached from a keyboard.
  const node = element("button", `coverage-cell is-${cell.state} is-linked`);
  node.type = "button";
  node.append(element("span", "coverage-mark", COVERAGE_MARK[cell.state]));
  node.title = detail;
  node.dataset["callId"] = evidenceID;
  node.addEventListener("click", () => select({ kind: "call", callID: evidenceID }));
  return node;
}

/**
 * The legend, naming every state in words.
 *
 * Every state, not only the ones present: a reader who cannot see `never-collected` anywhere in the
 * table still needs to know it is a state this table can express, or its absence reads as the tool
 * not having the concept.
 */
function paintLegend(
  box: HTMLElement,
  matrix: CoverageMatrix,
  intervals: readonly CoverageInterval[],
): void {
  box.replaceChildren();
  const tally = coverageTally(matrix, intervals);
  const head = element("div", "coverage-legend-head");
  head.append(label("what the marks mean"));
  head.append(
    element(
      "span",
      "coverage-legend-note",
      t("evidence.theLastFourAreFour"),
    ),
  );
  box.append(head);
  for (const state of COVERAGE_STATES) {
    const item = element("div", `coverage-legend-item is-${state}`);
    item.append(element("span", "coverage-mark", COVERAGE_MARK[state]));
    item.append(element("span", "coverage-legend-label", COVERAGE_LABEL[state]));
    const remedy = COVERAGE_REMEDY[state];
    if (remedy !== null) item.append(element("span", "coverage-legend-remedy", remedy));
    item.append(element("span", "coverage-legend-count", `${tally.byState[state]}`));
    box.append(item);
  }
}

/** The absent cells, grouped by the action that would close them. */
function paintGaps(
  box: HTMLElement,
  matrix: CoverageMatrix,
  intervals: readonly CoverageInterval[],
): void {
  box.replaceChildren();
  const grouped = coverageGaps(matrix, intervals);
  const head = element("div", "coverage-gaps-head");
  head.append(label("what is not here"));
  const absent = ABSENCE_STATES.reduce((sum, state) => sum + (grouped.get(state)?.length ?? 0), 0);
  head.append(
    element(
      "span",
      "coverage-gaps-note",
      absent === 0
        ? t("evidence.everyIntervalThatWasDrilled")
        : t("evidence.withNoEvidenceInHand", { count: count(absent, t("evidence.cell")), count2: count(
            ABSENCE_STATES.filter((state) => (grouped.get(state)?.length ?? 0) > 0).length,
            "kind",
          ) }),
    ),
  );
  box.append(head);

  for (const state of COVERAGE_STATES) {
    const gaps = grouped.get(state);
    if (gaps === undefined || gaps.length === 0) continue;
    const group = element("div", `coverage-gap-group is-${state}`);
    const groupHead = element("div", "coverage-gap-head");
    groupHead.append(chip(COVERAGE_MARK[state], state === "not-penetrated" ? "plain" : "bad"));
    groupHead.append(element("span", "coverage-gap-label", COVERAGE_LABEL[state]));
    const remedy = COVERAGE_REMEDY[state];
    if (remedy !== null) groupHead.append(element("span", "coverage-gap-remedy", remedy));
    group.append(groupHead);
    for (const gap of gaps) {
      const line = element("div", "coverage-gap");
      line.append(element("span", "coverage-gap-well", `${gap.wellLabel} · ${gap.intervalLabel}`));
      line.append(element("span", "coverage-gap-source", gap.source));
      if (gap.note !== null) line.append(element("span", "coverage-gap-note", gap.note));
      group.append(line);
    }
    box.append(group);
  }
}
