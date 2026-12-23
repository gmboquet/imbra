import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();

const { SelectionBus } = await import("../dist/src/selection.js");
const {
  CHANGE_LABEL,
  CHANGE_STATES,
  changesFor,
  compareRevisions,
  downstreamOf,
  evidenceUpdatePanel,
  mountEvidenceUpdate,
  readEvidenceRevisions,
  revisionLimits,
  revisionTally,
} = await import("../dist/src/panel-evidence-update.js");

/*
 * Two snapshots either side of D1, and the four answers that must not become one.
 *
 * The test this file exists for is the third one down: a conclusion that nothing recomputed has
 * *identical numbers* to the one before it, so any comparison that reads values before it checks
 * recomputation files it as "unchanged" — which is the opposite claim. One says the new evidence was
 * put to it and it held; the other says nobody has looked yet. The rest of the file keeps the other
 * three apart, and keeps "unchanged" a result rather than a blank.
 */

const record = (over = {}) => ({
  revisions: {
    pairID: "penobscot-d1",
    release: {
      releaseID: "D1",
      label: "L-30 checkshot, synthetic tie, and the B-41 datum correction",
      arrivedISO: "2026-09-09T09:20:00Z",
      jobIDs: ["job-88", "job-89"],
      items: [
        {
          itemID: "d1-tie",
          label: "L-30 checkshot and synthetic tie",
          kind: "tie",
          evidenceIDs: ["call-70"],
        },
        {
          itemID: "d1-datum-fix",
          label: "B-41 datum correction",
          kind: "correction",
          evidenceIDs: ["call-71"],
        },
      ],
      ...(over.release ?? {}),
    },
    before: {
      snapshotID: "k-4",
      label: "before D1",
      revision: 4,
      takenISO: "2026-09-08T18:00:00Z",
      conclusions: [
        {
          conclusionID: "tie-depth",
          statement: "Top Missisauga at L-30 sits at 3120 m TVDSS",
          value: { amount: 3120, unit: "m" },
          interval: [3090, 3150],
          dependsOn: ["seismic-h1"],
          evidenceIDs: ["call-12"],
          computedAtRevision: 4,
        },
        {
          conclusionID: "resource",
          statement: "Recoverable resource at the Missisauga target",
          value: { amount: 84, unit: "MMbbl" },
          interval: [31, 190],
          action: "acquire",
          dependsOn: ["tie-depth"],
          evidenceIDs: ["call-31"],
          computedAtRevision: 4,
        },
        {
          conclusionID: "charge",
          statement: "The Verrill Canyon source is inside the oil window at the target",
          dependsOn: ["geochem-1"],
          evidenceIDs: ["call-40"],
          computedAtRevision: 4,
        },
        {
          conclusionID: "seal",
          statement: "The Dawson Canyon seal is continuous over the closure",
          dependsOn: ["seismic-h2"],
          evidenceIDs: ["call-50"],
          computedAtRevision: 4,
        },
        {
          conclusionID: "water-depth",
          statement: "Water depth at B-41 is 1290 m",
          value: { amount: 1290, unit: "m" },
          dependsOn: ["d1-datum-fix"],
          evidenceIDs: ["call-60"],
          computedAtRevision: 4,
        },
        {
          conclusionID: "spill",
          statement: "The closure spills at 3260 m",
          value: { amount: 3260, unit: "m" },
          dependsOn: ["tie-depth"],
          evidenceIDs: ["call-33"],
          computedAtRevision: 4,
        },
        {
          conclusionID: "costs",
          statement: "Well cost at this water depth",
          value: { amount: 610, unit: "MUSD" },
          dependsOn: ["market-1"],
          evidenceIDs: ["call-90"],
          computedAtRevision: 4,
        },
      ],
      ...(over.before ?? {}),
    },
    after: {
      snapshotID: "k-5",
      label: "after D1",
      revision: 5,
      takenISO: "2026-09-09T11:05:00Z",
      conclusions: [
        {
          conclusionID: "tie-depth",
          statement: "Top Missisauga at L-30 sits at 3104 m TVDSS",
          value: { amount: 3104, unit: "m" },
          interval: [3096, 3112],
          dependsOn: ["seismic-h1", "d1-tie"],
          evidenceIDs: ["call-12", "call-70"],
          computedAtRevision: 5,
        },
        {
          /*
           * The one that matters. Same number, same interval, same action — because nothing has
           * recomputed it since the tie moved underneath it.
           */
          conclusionID: "resource",
          statement: "Recoverable resource at the Missisauga target",
          value: { amount: 84, unit: "MMbbl" },
          interval: [31, 190],
          action: "acquire",
          dependsOn: ["tie-depth"],
          evidenceIDs: ["call-31"],
          computedAtRevision: 4,
        },
        {
          conclusionID: "charge",
          statement: "The Verrill Canyon source is inside the oil window at the target",
          dependsOn: ["geochem-1"],
          evidenceIDs: ["call-40"],
          computedAtRevision: 4,
          stability: "the maturity window rests on a measurement D1 does not touch",
        },
        {
          conclusionID: "seal",
          statement: "The Dawson Canyon seal is continuous over the closure",
          dependsOn: ["seismic-h2", "d1-tie"],
          evidenceIDs: ["call-50", "call-70"],
          computedAtRevision: 5,
          stability: "the tie moved the top by 16 m, inside the 40 m the seal is mapped over",
        },
        {
          conclusionID: "water-depth",
          statement: "Water depth at B-41 is 1290 m",
          value: { amount: 1290, unit: "m" },
          dependsOn: ["d1-datum-fix"],
          evidenceIDs: ["call-60"],
          computedAtRevision: 5,
          invalidatedBy: "the B-41 datum correction",
        },
        {
          conclusionID: "net-pay",
          statement: "Net pay over the Missisauga at L-30",
          value: { amount: 21.5, unit: "m" },
          interval: [17, 26],
          dependsOn: ["d1-tie"],
          evidenceIDs: ["call-70"],
          computedAtRevision: 5,
        },
        {
          conclusionID: "costs",
          statement: "Well cost at this water depth",
          value: { amount: 680, unit: "MUSD" },
          dependsOn: ["market-1"],
          evidenceIDs: ["call-90"],
          computedAtRevision: 5,
        },
      ],
      ...(over.after ?? {}),
    },
  },
});

const pair = (over = {}) => readEvidenceRevisions(record(over));
const statusMap = (changes) => Object.fromEntries(changes.map((c) => [c.conclusionID, c.status]));
const find = (changes, id) => changes.find((change) => change.conclusionID === id);

function textOf(node) {
  if (!node || typeof node !== "object") return "";
  const own = typeof node.textContent === "string" ? node.textContent : "";
  return [own, ...(node.children ?? []).map(textOf)].join(" ");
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

function mount(options = {}) {
  const body = document.createElement("div");
  const bus = options.bus ?? new SelectionBus();
  const published = [];
  bus.subscribe((selection, origin) => published.push({ selection, origin }));
  const context = {
    instanceID: "revision-under-test",
    params: options.params ?? {},
    run: options.run ?? null,
    bus,
    setParams() {},
    reveal() {},
  };
  const handle =
    options.pair === undefined
      ? evidenceUpdatePanel.mount(body, context)
      : mountEvidenceUpdate(body, options.pair, context);
  return { body, handle, bus, published, text: () => textOf(body) };
}

/* ---------------------------------------------------------------------------------- the reading */

test("a snapshot with no knowledge revision takes the whole pair with it", () => {
  /*
   * The revision is this file's coordinate frame. Every staleness judgement is measured against it,
   * so a snapshot without one cannot be rendered with a guessed number — the guess would decide
   * whether conclusions are stale or current, which is the entire output.
   */
  assert.equal(readEvidenceRevisions(record({ after: { revision: undefined } })), null);
  assert.equal(readEvidenceRevisions(record({ before: { revision: "four" } })), null);
  assert.equal(readEvidenceRevisions({ revisions: { release: { releaseID: "D1" } } }), null);
  assert.equal(readEvidenceRevisions(null), null);
});

test("a release must be identifiable, and its emptiness is preserved rather than filled in", () => {
  assert.equal(readEvidenceRevisions(record({ release: { releaseID: undefined, label: undefined } })), null);
  const read = pair({ release: { items: [], jobIDs: [] } });
  assert.deepEqual(read.release.items, []);
  assert.deepEqual(read.release.jobIDs, []);
  assert.equal(read.release.arrivedISO, "2026-09-09T09:20:00Z");
});

test("a number with no unit is not a value, and a malformed interval is not a zero-width one", () => {
  const read = readEvidenceRevisions(
    record({
      after: {
        revision: 5,
        conclusions: [
          { conclusionID: "x", statement: "X", value: { amount: 4 }, interval: [9] },
          { conclusionID: "y", statement: "Y", value: { amount: 4, unit: "m" }, interval: [9, 2] },
        ],
      },
    }),
  );
  assert.equal(read.after.conclusions[0].value, null, "an unlabelled figure in a comparison table is a lie");
  assert.equal(read.after.conclusions[0].interval, null);
  // An inverted interval is not an interval; null is what "nothing computed one" looks like.
  assert.equal(read.after.conclusions[1].interval, null);
  assert.deepEqual(read.after.conclusions[1].value, { amount: 4, unit: "m" });
});

test("an unrecorded computation stamp stays null rather than becoming the current revision", () => {
  const read = pair({
    after: { revision: 5, conclusions: [{ conclusionID: "x", statement: "X" }] },
  });
  assert.equal(read.after.conclusions[0].computedAtRevision, null);
  assert.equal(read.after.conclusions[0].stability, null);
  assert.equal(read.after.conclusions[0].invalidatedBy, null);
});

/* ------------------------------------------------------------------------------------- the four */

test("the six states are six different sentences, and none of them is a blank", () => {
  assert.equal(CHANGE_STATES.length, 6);
  const words = CHANGE_STATES.map((status) => CHANGE_LABEL[status]);
  assert.equal(new Set(words).size, 6);
  /*
   * `unchanged` deliberately no longer claims a recomputation.
   *
   * It covers two situations the row's own reason already separates — the release reached this
   * conclusion and did not move it, or the release does not reach it and it was never expected to —
   * and only the first involved recomputing anything. The assertion now holds the label to saying
   * what is common to both, and to pointing at the row for which of them it is.
   */
  assert.match(CHANGE_LABEL.unchanged, /the same as before/);
  assert.doesNotMatch(CHANGE_LABEL.unchanged, /recomputed on the new evidence/);
  assert.match(CHANGE_LABEL.stale, /nothing has recomputed it/);
  assert.match(CHANGE_LABEL.invalidated, /earlier snapshot is kept/);
  assert.match(CHANGE_LABEL.added, /did not exist before/);
});

test("each conclusion gets one of the four, and the extra two are not smuggled into changed", () => {
  assert.deepEqual(statusMap(compareRevisions(pair())), {
    "tie-depth": "changed",
    resource: "stale",
    charge: "unchanged",
    seal: "unchanged",
    "water-depth": "invalidated",
    "net-pay": "added",
    costs: "changed",
    spill: "withdrawn",
  });
});

test("a conclusion nothing recomputed is stale, not unchanged, even though its numbers are identical", () => {
  /*
   * The whole file is here. `resource` has the same value, the same interval and the same action as
   * before D1 — precisely because nothing has recomputed it since the tie moved underneath it. A
   * comparison that read values before it checked recomputation would report "we put the new evidence
   * to it and it held", which is the opposite of what happened.
   */
  const change = find(compareRevisions(pair()), "resource");
  assert.equal(change.status, "stale");
  assert.deepEqual(change.deltas, [], "nothing moved, and that is exactly why it is not unchanged");
  assert.equal(change.downstream, true);
  assert.deepEqual(change.touchedBy, ["d1-tie"]);
  assert.match(change.reason, /Computed at revision 4; the case is at 5/);
  assert.match(change.reason, /nothing has recomputed it/);
});

test("an unstamped conclusion is treated as stale, and the panel says the treatment is a treatment", () => {
  // "No record of recomputation" is not "not recomputed". Assuming it current would be the worse of
  // the two guesses, so it is called stale — and the sentence says which of the two this is.
  const change = find(
    compareRevisions(
      pair({
        after: {
          revision: 5,
          conclusions: [
            {
              conclusionID: "resource",
              statement: "Recoverable resource at the Missisauga target",
              value: { amount: 84, unit: "MMbbl" },
              interval: [31, 190],
              action: "acquire",
              dependsOn: ["d1-tie"],
              evidenceIDs: ["call-31"],
            },
          ],
        },
      }),
    ),
    "resource",
  );
  assert.equal(change.status, "stale");
  assert.match(change.reason, /does not say when this was computed/);
  assert.match(change.reason, /treated as stale rather than assumed current/);
});

test("an unchanged conclusion is a result, and carries the reason it held", () => {
  const change = find(compareRevisions(pair()), "seal");
  assert.equal(change.status, "unchanged");
  assert.equal(change.downstream, true, "it must be reached, or its stability says nothing");
  assert.match(change.reason, /d1-tie reaches it and did not move it/);
  assert.match(change.reason, /inside the 40 m the seal is mapped over/);
});

test("an unchanged conclusion with no recorded reason says so rather than inventing one", () => {
  const change = find(
    compareRevisions(
      pair({
        after: {
          revision: 5,
          conclusions: [
            {
              conclusionID: "seal",
              statement: "The Dawson Canyon seal is continuous over the closure",
              dependsOn: ["seismic-h2", "d1-tie"],
              evidenceIDs: ["call-50"],
              computedAtRevision: 5,
            },
          ],
        },
      }),
    ),
    "seal",
  );
  assert.equal(change.status, "unchanged");
  assert.match(change.reason, /No reason for the stability is recorded/);
  assert.match(change.reason, /the numbers match and not why they held/);
});

test("an invalidation beats a stale stamp and keeps the earlier snapshot", () => {
  const change = find(compareRevisions(pair()), "water-depth");
  assert.equal(change.status, "invalidated");
  assert.match(change.reason, /the B-41 datum correction removed its support/);
  assert.match(change.reason, /nothing here deletes what was concluded before/);
  assert.ok(change.before !== null, "the before-snapshot conclusion is still carried");
});

test("added is not changed, and withdrawn is not invalidated", () => {
  const changes = compareRevisions(pair());
  const added = find(changes, "net-pay");
  assert.equal(added.status, "added");
  assert.equal(added.before, null);
  assert.match(added.reason, /cannot be said to have changed/);

  const gone = find(changes, "spill");
  assert.equal(gone.status, "withdrawn");
  assert.equal(gone.after, null);
  assert.match(gone.reason, /has not been refuted/);
});

test("a conclusion that moved without being reached says so", () => {
  // Something else moved it, and reporting it as a consequence of D1 would credit the release with a
  // change it did not cause.
  const change = find(compareRevisions(pair()), "costs");
  assert.equal(change.status, "changed");
  assert.equal(change.downstream, false);
  assert.match(change.reason, /D1 does not reach this conclusion, and it moved anyway/);
  assert.deepEqual(change.deltas, ["610 MUSD → 680 MUSD"]);
});

test("what moved is itemised, including an interval that tightened", () => {
  const change = find(compareRevisions(pair()), "tie-depth");
  assert.equal(change.status, "changed");
  assert.ok(change.deltas.some((line) => /3120 m → 3104 m/.test(line)));
  assert.ok(change.deltas.some((line) => /interval 3090 to 3150 → 3096 to 3112/.test(line)));
  assert.ok(change.deltas.some((line) => /statement was rewritten/.test(line)));
});

test("new support with no movement is unchanged, not changed", () => {
  /*
   * A conclusion that now also rests on the new tie and did not move is the strongest result on the
   * screen. Counting the extra evidence as a change would bury it among the things that moved.
   */
  const change = find(compareRevisions(pair()), "seal");
  assert.equal(change.status, "unchanged");
  assert.deepEqual(change.evidenceAdded, ["call-70"]);
  assert.deepEqual(change.deltas, []);
});

/* -------------------------------------------------------------------------------------- the reach */

test("reach is derived from the dependency graph, and it is transitive", () => {
  const reach = downstreamOf(pair());
  // resource → tie-depth → d1-tie. Two hops, and the release never names the resource estimate.
  assert.deepEqual(reach.get("resource"), ["d1-tie"]);
  assert.deepEqual(reach.get("tie-depth"), ["d1-tie"]);
  assert.deepEqual(reach.get("water-depth"), ["d1-datum-fix"]);
  assert.deepEqual(reach.get("charge"), [], "nothing that arrived touches the maturity conclusion");
  assert.deepEqual(reach.get("costs"), []);
  // A withdrawn conclusion is walked too, so a release that removed one can be shown to have done it.
  assert.deepEqual(reach.get("spill"), ["d1-tie"]);
});

test("a release that declares no contents reaches nothing, rather than everything", () => {
  const reach = downstreamOf(pair({ release: { items: [] } }));
  for (const [, items] of reach) assert.deepEqual(items, []);
});

test("the tally counts the six apart and splits reached from untouched", () => {
  const tally = revisionTally(compareRevisions(pair()));
  assert.deepEqual(tally.byStatus, {
    changed: 2,
    unchanged: 2,
    stale: 1,
    invalidated: 1,
    added: 1,
    withdrawn: 1,
  });
  assert.equal(tally.total, 8);
  assert.equal(tally.downstream + tally.untouched, tally.total);
  assert.equal(tally.untouched, 2, "charge and costs");
});

/* ------------------------------------------------------------------------------------ the limits */

test("a release with no recorded jobs cannot claim anything was recomputed", () => {
  // The acceptance criterion is that real jobs execute. Two documents that differ are not evidence
  // that anything ran.
  const limits = revisionLimits(pair({ release: { jobIDs: [] } }));
  assert.ok(limits.some((line) => /records no jobs/.test(line)), limits.join(" | "));
});

test("two snapshots at the same revision cannot show a recomputation", () => {
  const limits = revisionLimits(pair({ after: { revision: 4 } }));
  assert.ok(limits.some((line) => /Both snapshots carry knowledge revision 4/.test(line)), limits.join(" | "));
});

test("unstamped conclusions are counted where a reader can see how much is treatment", () => {
  const limits = revisionLimits(
    pair({ after: { revision: 5, conclusions: [{ conclusionID: "x", statement: "X" }] } }),
  );
  assert.ok(limits.some((line) => /1 conclusion carries no computation stamp/.test(line)), limits.join(" | "));
  assert.ok(limits.some((line) => /not an observation/.test(line)));
});

test("a complete pair raises none of those limits", () => {
  assert.deepEqual(revisionLimits(pair()), []);
});

/* ------------------------------------------------------------------------------------- the panel */

test("every conclusion is on the page, with the reason for its status", () => {
  const panel = mount({ pair: pair() });
  const entries = nodesWith(panel.body, "revision-entry");
  assert.equal(entries.length, 8);
  for (const entry of entries) {
    const why = nodesWith(entry, "revision-why")[0];
    assert.ok(why && String(why.textContent).trim() !== "", "a status with no reason is an assertion");
  }
});

test("the four statuses render four different chips and four different classes", () => {
  const panel = mount({ pair: pair() });
  const seen = new Map();
  for (const entry of nodesWith(panel.body, "revision-entry")) {
    for (const status of CHANGE_STATES) {
      if (entry.classList.contains(`is-${status}`)) seen.set(status, textOf(entry));
    }
  }
  for (const status of ["changed", "unchanged", "stale", "invalidated"]) {
    assert.ok(seen.has(status), `${status} never reached the page`);
    assert.match(seen.get(status), new RegExp(status.toUpperCase()));
  }
  // The one that matters visually: the stale row must not be wearing the unchanged mark.
  assert.ok(!/UNCHANGED/.test(seen.get("stale")));
});

test("the comparison sits inside its own horizontal scroller", () => {
  const panel = mount({ pair: pair() });
  const scroll = nodesWith(panel.body, "revision-scroll")[0];
  assert.ok(scroll, "four columns of statements and numbers outgrow a docked pane");
  assert.equal(nodesWith(scroll, "revision-table").length, 1);
  assert.equal(nodesWith(scroll, "revision-picker").length, 0, "the filter must stay outside it");
});

test("the conclusions are grouped into what the release reaches and what it does not", () => {
  const panel = mount({ pair: pair() });
  const heads = nodesWith(panel.body, "revision-group-head").map(textOf);
  assert.ok(heads.some((line) => /reached by D1/.test(line)), heads.join(" | "));
  assert.ok(heads.some((line) => /untouched by D1/.test(line)), heads.join(" | "));
  assert.ok(
    heads.some((line) => /their stability says nothing about the release/.test(line)),
    "an untouched conclusion that did not move says nothing about D1, and must say so",
  );
});

test("clicking a conclusion publishes it, and clicking its evidence opens the call", () => {
  const panel = mount({ pair: pair() });
  const statement = nodesWith(panel.body, "revision-statement")[0];
  statement.dispatch("click");
  assert.equal(panel.published.at(-1).selection.kind, "claim");

  const link = nodesWith(panel.body, "revision-evidence-link")[0];
  link.dispatch("click");
  assert.equal(panel.published.at(-1).selection.kind, "call");
  assert.match(panel.published.at(-1).selection.callID, /^call-\d+$/);
});

test("evidence introduced by the release is marked as new where it appears", () => {
  const panel = mount({ pair: pair() });
  const fresh = nodesWith(panel.body, "revision-evidence-link").filter((node) =>
    node.classList.contains("is-new"),
  );
  assert.ok(fresh.length > 0, "the new evidence must be visible as new on the conclusions it reached");
  assert.ok(fresh.every((node) => /^call-7\d$/.test(String(node.textContent))));
});

test("a release that ran no jobs says so on the page", () => {
  const panel = mount({ pair: pair({ release: { jobIDs: [] } }) });
  assert.match(panel.text(), /NO JOBS RECORDED/);
  assert.match(panel.text(), /records no jobs/);
});

test("the earlier snapshot is stated to be retained, not implied", () => {
  const panel = mount({ pair: pair() });
  assert.match(panel.text(), /snapshot is retained at revision 4/);
  assert.match(panel.text(), /Nothing here deletes what was concluded before the release/);
});

test("a conclusion with no interval says nothing computed one, rather than drawing a dash", () => {
  const panel = mount({ pair: pair() });
  const absent = nodesWith(panel.body, "revision-interval").filter((node) =>
    node.classList.contains("is-absent"),
  );
  assert.ok(absent.length > 0);
  assert.equal(String(absent[0].textContent), "no interval computed");
});

test("the legend names all six states in words", () => {
  const panel = mount({ pair: pair() });
  const legend = textOf(nodesWith(panel.body, "revision-legend")[0]);
  for (const status of CHANGE_STATES) assert.ok(legend.includes(CHANGE_LABEL[status]), status);
  assert.match(legend, /Unchanged is a result/);
});

test("the filter narrows to one status without losing the rest of the comparison", () => {
  const changes = compareRevisions(pair());
  assert.equal(changesFor(changes, "stale").length, 1);
  assert.equal(changesFor(changes, "unchanged").length, 2);
  assert.equal(changesFor(changes, "downstream").length, 6);
  assert.equal(changesFor(changes, "untouched").length, 2);
  assert.equal(changesFor(changes, "all").length, 8);

  const panel = mount({ pair: pair(), params: { show: "stale" } });
  assert.equal(nodesWith(panel.body, "revision-entry").length, 1);
  // The counts stay whole: a filtered view that also filtered its totals would hide the invalidations.
  assert.match(panel.text(), /1 INVALIDATED/);
});

test("reacting to a selection highlights, and does not rebuild", () => {
  const panel = mount({ pair: pair() });
  const before = nodesWith(panel.body, "revision-entry").length;
  panel.handle.react({ kind: "claim", claimID: "resource" }, "elsewhere");
  const selected = nodesWith(panel.body, "revision-entry").filter((node) =>
    node.classList.contains("is-selected"),
  );
  assert.equal(selected.length, 1);
  assert.equal(nodesWith(panel.body, "revision-entry").length, before);

  panel.handle.react({ kind: "call", callID: "call-70" }, "chain");
  assert.ok(
    nodesWith(panel.body, "revision-entry").filter((node) => node.classList.contains("is-selected"))
      .length >= 2,
    "the new evidence should light up every conclusion that rests on it",
  );
});

test("the subtitle and the compact line keep the four apart", () => {
  const panel = mount({ pair: pair() });
  assert.match(panel.handle.subtitle(), /2 changed/);
  assert.match(panel.handle.subtitle(), /2 unchanged/);
  assert.match(panel.handle.subtitle(), /1 stale/);
  assert.match(panel.handle.subtitle(), /1 invalidated/);
  const compact = panel.handle.compact();
  assert.match(compact, /2 held with a reason/);
  assert.match(compact, /not the same as either of the first two/);
});

/* -------------------------------------------------------------------------------- the empty case */

test("no snapshot pair is nobody having compared them, not a stable case", () => {
  const panel = mount();
  assert.match(panel.text(), /No run is loaded/);
  assert.equal(panel.handle.subtitle(), "no snapshot pair");

  const withRun = mount({ run: { absences: {} } });
  assert.match(withRun.text(), /it says nobody has compared them/);
});

test("a run that explains its own absence is quoted rather than second-guessed", () => {
  const panel = mount({ run: { absences: { "evidence-update": "D1 has not been released yet." } } });
  assert.match(panel.text(), /D1 has not been released yet/);
});

test("the panel declares the selections it can express", () => {
  assert.deepEqual(evidenceUpdatePanel.expresses, ["claim", "call"]);
  assert.equal(evidenceUpdatePanel.type, "evidence-update");
  assert.equal(evidenceUpdatePanel.name, "Evidence update");
});
