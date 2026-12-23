import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { SelectionBus } = await import("../dist/src/selection.js");
const {
  ABSENCE_STATES,
  COVERAGE_LABEL,
  COVERAGE_MARK,
  COVERAGE_REMEDY,
  COVERAGE_STATES,
  HELD_STATES,
  absenceSentence,
  completedCoverage,
  coverageGaps,
  coverageLimits,
  coverageTally,
  evidenceCoveragePanel,
  intervalsFor,
  mountEvidenceCoverage,
  readCoverage,
} = await import("../dist/src/panel-evidence-coverage.js");

/*
 * The interval coverage matrix, checked where the collapse would happen.
 *
 * Nearly every assertion here is one sentence: **the four absences are four findings, not one**. They
 * are read apart, counted apart, marked apart, grouped apart and answered by four different actions,
 * and a test suite for this panel that only checked it rendered would pass on a grid of empty squares
 * — which is precisely the failure the plan spends its strongest language on.
 */

const cell = (state, over = {}) => ({ state, source: "L-30 final well report, p. 44", ...over });

const record = (over = {}) => ({
  coverage: {
    coverageID: "penobscot-intervals",
    branch: "Reservoir quality",
    searched: ["NSDNR well index", "L-30 final well report (1977)"],
    extent: "Penobscot 3D outline, 0–4200 m MD, records 1970–1999",
    permissions: ["NSDNR open file", "operator embargo list"],
    intervals: [
      { intervalID: "dawson", label: "Dawson Canyon", role: "seal" },
      { intervalID: "missisauga", label: "Missisauga", role: "reservoir" },
      { intervalID: "verrill", label: "Verrill Canyon", role: "source" },
    ],
    wells: [
      {
        wellID: "l-30",
        label: "L-30",
        location: { crs: "EPSG:4326", bbox: [44.4, -60.2, 44.5, -60.1] },
        cells: {
          dawson: cell("logged", { evidenceID: "call-11" }),
          missisauga: cell("cored", { evidenceID: "call-12" }),
          verrill: cell("not-penetrated", { source: "TD 3520 m, above the Verrill top" }),
        },
      },
      {
        wellID: "b-41",
        label: "B-41",
        location: { crs: "EPSG:4326", bbox: [44.2, -60.4, 44.3, -60.3] },
        cells: {
          dawson: cell("tested", { evidenceID: "call-20" }),
          missisauga: cell("inaccessible", {
            source: "operator embargo list",
            note: "held by the operator until 2031",
          }),
          verrill: cell("never-collected", {
            source: "1979 final report, section 6: no source-rock sampling programme",
          }),
        },
      },
      {
        wellID: "c-99",
        label: "C-99",
        location: null,
        cells: {
          dawson: cell("unusable", { note: "core slabbed and unlabelled; depths cannot be assigned" }),
          missisauga: cell("not-found", { source: "searched NSDNR well index and the 1981 report" }),
          // verrill omitted on purpose: a skipped column must not render as a blank square
        },
      },
    ],
    ...over,
  },
});

const matrix = (over = {}) => readCoverage(record(over));

function textOf(node) {
  if (!node || typeof node !== "object") return "";
  const own = typeof node.textContent === "string" ? node.textContent : "";
  return [own, ...(node.children ?? []).map(textOf)].join(" ");
}

function mount(options = {}) {
  const body = document.createElement("div");
  const bus = options.bus ?? new SelectionBus();
  const published = [];
  bus.subscribe((selection, origin) => published.push({ selection, origin }));
  const context = {
    instanceID: "coverage-under-test",
    params: options.params ?? {},
    run: options.run ?? null,
    bus,
    setParams() {},
    reveal() {},
  };
  const handle =
    options.coverage === undefined
      ? evidenceCoveragePanel.mount(body, context)
      : mountEvidenceCoverage(body, options.coverage, context);
  return { body, handle, bus, published, text: () => textOf(body) };
}

const nodesWith = (node, wanted) => {
  const found = [];
  const visit = (item) => {
    if (String(item?.className ?? "").split(/\s+/).includes(wanted)) found.push(item);
    for (const child of item?.children ?? []) visit(child);
  };
  visit(node);
  return found;
};

/* ------------------------------------------------------------------------------- the state set */

test("the nine states are nine, and the four absences are not among the held", () => {
  assert.equal(COVERAGE_STATES.length, 9);
  assert.deepEqual([...HELD_STATES], ["penetrated", "logged", "cored", "tested"]);
  assert.deepEqual([...ABSENCE_STATES], ["inaccessible", "not-found", "never-collected", "unusable"]);
  // The wellbore's own limit is not an absence of evidence, and nothing that counts absences may
  // count it: "we never drilled that deep" is answered by a rig, not by a search or a permission.
  assert.ok(!ABSENCE_STATES.includes("not-penetrated"));
});

test("every state has a mark, and no two states share one", () => {
  /*
   * The marks are what keeps the distinction alive without a stylesheet. A panel whose honesty is
   * carried by four shades of grey has already lost it in a printed page, a screenshot, or the ten
   * minutes before somebody writes the CSS.
   */
  const marks = COVERAGE_STATES.map((state) => COVERAGE_MARK[state]);
  assert.equal(new Set(marks).size, 9, `two states share a mark: ${marks.join(" ")}`);
  for (const mark of marks) assert.ok(mark.trim() !== "", "no state may render as an empty cell");
});

test("each absence is named in words, and not-found says it is about the search", () => {
  const words = ABSENCE_STATES.map((state) => COVERAGE_LABEL[state]);
  assert.equal(new Set(words).size, 4, "four states must not share a sentence");
  assert.match(COVERAGE_LABEL["not-found"], /this search did not find it/);
  assert.match(COVERAGE_LABEL["not-found"], /not the same as it not existing/);
  assert.match(COVERAGE_LABEL["never-collected"], /never acquired/);
  assert.match(COVERAGE_LABEL["inaccessible"], /permission/);
  assert.match(COVERAGE_LABEL["unusable"], /unfit/);
});

test("each absence is closed by a different action, which is why they are not one state", () => {
  const remedies = [...ABSENCE_STATES, "not-penetrated"].map((state) => COVERAGE_REMEDY[state]);
  assert.equal(new Set(remedies).size, 5, "two absences may not propose the same action");
  assert.ok(remedies.every((line) => line !== null));
  assert.match(COVERAGE_REMEDY["not-found"], /Widen the search/);
  assert.match(COVERAGE_REMEDY["never-collected"], /no search will find it/);
  for (const state of HELD_STATES) assert.equal(COVERAGE_REMEDY[state], null);
});

/* ---------------------------------------------------------------------------------- the reading */

test("a coverage record with no intervals is refused", () => {
  // The columns are the whole claim. A well-level answer is the answer the plan says not to give,
  // because the reservoir and the deeper source interval are different targets.
  assert.equal(readCoverage(record({ intervals: [] })), null);
  assert.equal(readCoverage({ coverage: { wells: [] } }), null);
  assert.equal(readCoverage(null), null);
  assert.equal(readCoverage(42), null);
});

test("a matrix is read with its scope, its extent and its permissions", () => {
  const read = matrix();
  assert.equal(read.branch, "Reservoir quality");
  assert.equal(read.intervals.length, 3);
  assert.equal(read.wells.length, 3);
  assert.deepEqual(read.searched, ["NSDNR well index", "L-30 final well report (1977)"]);
  assert.deepEqual(read.permissions, ["NSDNR open file", "operator embargo list"]);
  assert.match(read.extent, /0–4200 m MD/);
});

test("an unreadable state becomes not-found, never a held state and never never-collected", () => {
  /*
   * The direction of the guess is the point. A record this reader could not parse has not been
   * successfully found; guessing the other way would manufacture either evidence or a documented
   * absence out of a typo, and a documented absence is what stops somebody re-searching.
   */
  const read = readCoverage(
    record({
      wells: [{ wellID: "x", label: "X-1", cells: { dawson: { state: "probably fine" } } }],
    }),
  );
  assert.equal(read.wells[0].cells["dawson"].state, "not-found");
  assert.equal(read.wells[0].cells["dawson"].source, "source not recorded");
});

test("a missing extent and a missing location stay null rather than becoming plausible defaults", () => {
  const read = matrix({ extent: undefined });
  assert.equal(read.extent, null);
  assert.equal(read.wells.find((well) => well.wellID === "c-99").location, null);
});

/* ------------------------------------------------------------------------------ the missing cell */

test("a skipped column is filled in as not-found against this matrix's own scope, not left blank", () => {
  const read = matrix();
  const c99 = completedCoverage(read).find((well) => well.wellID === "c-99");
  const filled = c99.cells["verrill"];
  assert.equal(filled.state, "not-found", "a blank is read as 'no', which the record does not support");
  assert.match(filled.source, /NSDNR well index/, "it must carry where the search looked");
  assert.notEqual(filled.state, "never-collected", "nobody said it was never collected");
});

test("with no search scope, a materialised cell says so instead of naming a scope it does not have", () => {
  const read = matrix({ searched: [] });
  const c99 = completedCoverage(read).find((well) => well.wellID === "c-99");
  assert.match(c99.cells["verrill"].source, /states no search scope/);
});

/* ------------------------------------------------------------------------------------ the counts */

test("the nine states are counted apart and nothing sums the four absences", () => {
  const tally = coverageTally(matrix());
  assert.deepEqual(tally.byState, {
    penetrated: 0,
    logged: 1,
    cored: 1,
    tested: 1,
    "not-penetrated": 1,
    inaccessible: 1,
    "not-found": 2, // one recorded, one materialised from the skipped column
    "never-collected": 1,
    unusable: 1,
  });
  assert.equal(tally.held, 3);
  assert.equal(tally.notPenetrated, 1);
  assert.equal(tally.total, 9);
  // No rolled-up "missing": a reader deciding whether to commission core has to see which four.
  assert.ok(!("missing" in tally), "a summed absence field is the collapse this panel exists to stop");
  assert.ok(!("absent" in tally));
});

test("the one-line summary names each kind of absence rather than adding them up", () => {
  const line = absenceSentence(coverageTally(matrix()));
  assert.match(line, /2 not found by this search/);
  assert.match(line, /1 inaccessible/);
  assert.match(line, /1 documented as never collected/);
  assert.match(line, /1 located and unusable/);
  assert.ok(!/\b5 missing\b/.test(line), `the four were summed: ${line}`);
});

test("nothing absent is said in words, not left as an empty summary", () => {
  const clean = matrix({
    wells: [{ wellID: "a", label: "A-1", cells: { dawson: cell("logged"), missisauga: cell("cored"), verrill: cell("tested") } }],
  });
  assert.equal(absenceSentence(coverageTally(clean)), "nothing absent");
});

/* -------------------------------------------------------------------------------------- the gaps */

test("the gaps are grouped by state, so two different findings never land in one list", () => {
  const grouped = coverageGaps(matrix());
  assert.equal(grouped.get("not-found").length, 2);
  assert.equal(grouped.get("never-collected").length, 1);
  assert.equal(grouped.get("inaccessible").length, 1);
  assert.equal(grouped.get("unusable").length, 1);
  assert.equal(grouped.get("not-penetrated").length, 1);
  // and each gap keeps the sentence that makes it checkable
  assert.match(grouped.get("inaccessible")[0].note, /held by the operator/);
  assert.match(grouped.get("never-collected")[0].source, /no source-rock sampling programme/);
});

test("a held cell is never a gap", () => {
  const grouped = coverageGaps(matrix());
  for (const state of HELD_STATES) assert.equal(grouped.get(state), undefined);
});

/* ------------------------------------------------------------------------------------ the limits */

test("a not-found with no stated scope is declared unsupportable", () => {
  const limits = coverageLimits(matrix({ searched: [] }));
  assert.ok(
    limits.some((line) => /NOT FOUND here says only that this record has none/.test(line)),
    limits.join(" | "),
  );
});

test("an inaccessible cell with no named access regime says nobody can unlock it", () => {
  const limits = coverageLimits(matrix({ permissions: [] }));
  assert.ok(limits.some((line) => /without saying who could release it/.test(line)), limits.join(" | "));
});

test("a well with no location is counted, because the map and this table cannot then be compared", () => {
  const limits = coverageLimits(matrix());
  assert.ok(limits.some((line) => /1 well in this table carries no location/.test(line)), limits.join(" | "));
});

test("a matrix with everything stated raises none of those limits", () => {
  const complete = matrix({
    wells: [
      {
        wellID: "l-30",
        label: "L-30",
        location: { crs: "EPSG:4326", bbox: [44.4, -60.2, 44.5, -60.1] },
        cells: { dawson: cell("logged"), missisauga: cell("cored"), verrill: cell("tested") },
      },
    ],
  });
  assert.deepEqual(coverageLimits(complete), []);
});

/* ------------------------------------------------------------------------------------- the panel */

test("every cell in the grid carries a mark; none of them is a blank square", () => {
  const panel = mount({ coverage: matrix() });
  const cells = nodesWith(panel.body, "coverage-cell");
  assert.equal(cells.length, 9, "three wells by three intervals");
  for (const node of cells) {
    assert.ok(textOf(node).trim() !== "", "an empty cell is read as 'no'");
  }
});

test("the four absences render four different marks and four different classes", () => {
  const panel = mount({ coverage: matrix() });
  const seen = new Map();
  for (const node of nodesWith(panel.body, "coverage-cell")) {
    for (const state of COVERAGE_STATES) {
      if (node.classList.contains(`is-${state}`)) seen.set(state, textOf(node).trim());
    }
  }
  const absences = ABSENCE_STATES.map((state) => seen.get(state));
  assert.equal(new Set(absences).size, 4, `the four absences rendered as ${absences.join(" / ")}`);
  // and none of them looks like the wellbore never getting there
  assert.ok(!absences.includes(seen.get("not-penetrated")));
});

test("the wide table sits inside its own horizontal scroller", () => {
  // A panel that widens its own pane pushes the interval picker off the right-hand edge, after which
  // the only way back is to scroll a control the reader can no longer see.
  const panel = mount({ coverage: matrix() });
  const scroll = nodesWith(panel.body, "coverage-scroll")[0];
  assert.ok(scroll, "the grid needs an overflow-x container of its own");
  assert.ok(nodesWith(scroll, "coverage-grid").length === 1, "the grid must be inside it");
  assert.equal(nodesWith(scroll, "coverage-picker").length, 0, "the controls must stay outside it");
});

test("the legend names every state in words, including the ones this matrix has none of", () => {
  const panel = mount({ coverage: matrix() });
  const legend = nodesWith(panel.body, "coverage-legend")[0];
  const words = textOf(legend);
  for (const state of COVERAGE_STATES) {
    assert.ok(words.includes(COVERAGE_LABEL[state]), `the legend omits ${state}`);
  }
  // `penetrated` occurs nowhere in this matrix and is still named: a state a reader cannot see is
  // otherwise read as a state the tool does not have.
  assert.ok(words.includes(COVERAGE_LABEL["penetrated"]));
});

test("clicking a cell's evidence publishes the call it came from", () => {
  const panel = mount({ coverage: matrix() });
  const linked = nodesWith(panel.body, "coverage-cell").filter((node) =>
    node.classList.contains("is-linked"),
  );
  assert.equal(linked.length, 3, "three cells in this fixture carry an evidence id");
  linked[0].dispatch("click");
  assert.deepEqual(panel.published.at(-1).selection, { kind: "call", callID: "call-11" });
});

test("a cell with no evidence id is not a broken button", () => {
  const panel = mount({ coverage: matrix() });
  const unlinked = nodesWith(panel.body, "coverage-cell").find(
    (node) => !node.classList.contains("is-linked"),
  );
  assert.equal(unlinked.tagName, "span");
  assert.equal(unlinked.dispatch("click"), 0, "nothing should be bound to a cell with no source to open");
});

test("a well row publishes its footprint, so the map and this table can be compared", () => {
  const panel = mount({ coverage: matrix() });
  const placed = nodesWith(panel.body, "coverage-well").filter((node) =>
    node.classList.contains("is-linked"),
  );
  assert.equal(placed.length, 2, "the third well has no location and must not pretend to");
  placed[0].dispatch("click");
  assert.deepEqual(panel.published.at(-1).selection, {
    kind: "region",
    bbox: [44.4, -60.2, 44.5, -60.1],
    crs: "EPSG:4326",
  });
});

test("a well with no location says so instead of being dropped from the table", () => {
  const panel = mount({ coverage: matrix() });
  const unplaced = nodesWith(panel.body, "coverage-well").find((node) =>
    node.classList.contains("is-unplaced"),
  );
  assert.ok(unplaced, "an unplaceable well still belongs in the coverage matrix");
  assert.match(textOf(unplaced), /NO LOCATION/);
});

test("reacting to a selection highlights, and does not rebuild", () => {
  const panel = mount({ coverage: matrix() });
  const before = nodesWith(panel.body, "coverage-cell").length;
  panel.handle.react({ kind: "call", callID: "call-12" }, "somewhere-else");
  const selected = nodesWith(panel.body, "coverage-cell").filter((node) =>
    node.classList.contains("is-selected"),
  );
  assert.equal(selected.length, 1);
  assert.equal(nodesWith(panel.body, "coverage-cell").length, before, "react must not re-render");

  panel.handle.react({ kind: "region", bbox: [44.2, -60.4, 44.3, -60.3], crs: "EPSG:4326" }, "map");
  const rows = nodesWith(panel.body, "coverage-row").filter((node) =>
    node.classList.contains("is-selected"),
  );
  assert.equal(rows.length, 1, "the map's region must find its well in this table");
});

test("the scope, the coverage and the permissions are all on the page", () => {
  const panel = mount({ coverage: matrix() });
  const text = panel.text();
  assert.match(text, /Searched: NSDNR well index/);
  assert.match(text, /Coverage of that search: Penobscot 3D outline/);
  assert.match(text, /Permissions checked: NSDNR open file/);
});

test("an unstated scope, extent or permission is stated as unstated", () => {
  const panel = mount({ coverage: matrix({ searched: [], extent: undefined, permissions: [] }) });
  assert.match(panel.text(), /Searched: nothing recorded/);
  assert.match(panel.text(), /Coverage of that search: not stated/);
  assert.match(panel.text(), /Permissions checked: none recorded/);
});

test("the subtitle and the compact line keep the four apart", () => {
  const panel = mount({ coverage: matrix() });
  assert.match(panel.handle.subtitle(), /3 held/);
  assert.match(panel.handle.subtitle(), /2 not found by this search/);
  const compact = panel.handle.compact();
  assert.match(compact, /2 not found by this search/);
  assert.match(compact, /1 documented as never collected/);
  assert.match(compact, /four different problems, not one/);
});

test("an empty well list is an empty search result, said in words", () => {
  const panel = mount({ coverage: matrix({ wells: [] }) });
  assert.match(panel.text(), /empty search result, not an empty table/);
});

/* ----------------------------------------------------------------------------------- the columns */

test("selecting one interval narrows the columns and the counts follow", () => {
  const read = matrix();
  assert.equal(intervalsFor(read, "all").length, 3);
  assert.deepEqual(intervalsFor(read, "role:source").map((i) => i.intervalID), ["verrill"]);
  assert.deepEqual(intervalsFor(read, "id:missisauga").map((i) => i.intervalID), ["missisauga"]);
  // A filter naming nothing falls back to everything rather than showing an empty table that would
  // read as "no coverage".
  assert.equal(intervalsFor(read, "id:nonexistent").length, 3);

  const panel = mount({ coverage: read, params: { interval: "role:source" } });
  assert.equal(nodesWith(panel.body, "coverage-cell").length, 3, "one column, three wells");
  assert.match(panel.text(), /SHOWING SOME COLUMNS/);
});

/* -------------------------------------------------------------------------------- the empty case */

test("no coverage matrix is a missing table, not a finding about the archive", () => {
  const panel = mount();
  const text = panel.text();
  assert.match(text, /No run is loaded/);
  assert.equal(panel.handle.subtitle(), "no coverage matrix");

  const withRun = mount({ run: { absences: {} } });
  assert.match(withRun.text(), /says nothing about what the archive holds/);
});

test("a run that explains its own absence is quoted rather than second-guessed", () => {
  const panel = mount({ run: { absences: { "evidence-coverage": "The well index was offline." } } });
  assert.match(panel.text(), /The well index was offline/);
});

test("the panel declares the selections it can express", () => {
  // `region` as well as `call`: a matrix that dimmed when the map published a well would break the
  // one acceptance criterion it has, which is that the two agree.
  assert.deepEqual(evidenceCoveragePanel.expresses, ["call", "region"]);
  assert.equal(evidenceCoveragePanel.type, "evidence-coverage");
  assert.equal(evidenceCoveragePanel.name, "Evidence coverage");
});
