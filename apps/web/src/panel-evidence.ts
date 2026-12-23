import {
  chip,
  element,
  emptyState,
  formatNumber,
  label,
  value as valueCell,
  type PanelDefinition,
} from "./panel-frame.js";
import { t } from "./i18n.js";
import { spanOf } from "./extent.js";
import { numberOrNull } from "./read-number.js";
import { count } from "./presentation.js";
import {
  fusionsIn,
  short,
  whatIf,
  type Fusion,
  type Source,
  type WhatIf,
} from "./evidence.js";
import type { Check } from "./derivation.js";

/**
 * Where independent estimates were combined, with the combining shown.
 *
 * Its own panel rather than a badge on another one, because this operation fails in its own way: the
 * posterior variance falls as estimates arrive whether or not they agree, so the number a reader
 * takes for confidence tightens exactly when the sources are pulling apart. The judgement a reader
 * has to make is whether the intervals overlap, and that is a picture — hence the number line, drawn
 * so it can be read without any digit on the page.
 *
 * The panel checks the tool rather than reprinting it. The precision identity is four lines and
 * reproduces `fuse_estimates` exactly in every recorded run, so it is recomputed here every time and
 * the agreement is stated. And the weights are carried in two columns, as reported and as
 * recomputed, because in the reference run they disagree by a factor of four and a reader who
 * assumes the label means what it says will get the wrong answer about which source drove the
 * result.
 */

export const evidencePanel: PanelDefinition = {
  type: "evidence",
  get name() { return t("panel.evidence"); },
  minWidth: 300,
  minHeight: 200,
  expresses: ["call"],
  mount(body, context) {
    const run = context.run;
    const toolbar = element("div", "wb-toolbar");
    const stage = element("div", "wb-stage wb-evidence");
    body.append(toolbar, stage);

    const fusions = run === null ? [] : fusionsIn(run.calls);
    if (fusions.length === 0) {
      stage.append(
        emptyState(
          run === null
            ? t("evidence.noRunIsLoaded")
            : t("evidence.thisRunCombinedNoIndependent"),
        ),
      );
      return { subtitle: () => "no fusions" };
    }

    const picker = document.createElement("select");
    picker.className = "wb-select";
    picker.setAttribute("aria-label", t("evidence.whichCombinationToShow"));
    for (const [index, fusion] of fusions.entries()) {
      const option = document.createElement("option");
      option.value = String(index);
      option.textContent = `${fusion.callID} · ${count(fusion.sources.length, t("evidence.source"))}`;
      picker.append(option);
    }
    toolbar.append(label("combined at"), picker);
    if (fusions.length > 1) {
      /*
       * Two identical fusions in one run is a finding, not a duplicate to hide.
       *
       * The reference run fuses the same two estimates twice, at call 92 and again at call 136, with
       * byte-identical arguments and results. Showing one would erase the fact that the model
       * recomputed a number it already had.
       */
      toolbar.append(
        element("span", "wb-note", t("evidence.inThisRun", { count: count(fusions.length, t("evidence.combination")) })),
      );
    }

    let showing = readIndex(context.params["fusion"], fusions.length);
    picker.value = String(showing);
    // What a reader typed, kept per fusion so switching away and back does not lose it.
    const edits = new Map<number, Map<string, number>>();

    const paint = (): void => {
      const fusion = fusions[showing]!;
      const overrides = edits.get(showing) ?? new Map<string, number>();
      stage.replaceChildren(
        recordedResult(fusion),
        sourcesTable(fusion, context),
        numberLine(fusion, overrides.size > 0 ? whatIf(fusion, overrides) : null),
        arithmetic(fusion),
        weightsNote(fusion),
        abstainTest(fusion),
        ...(fusion.flaggedPairs.length > 0 ? [flagged(fusion)] : []),
        whatIfBlock(fusion, overrides, (labelName, variance) => {
          const held = new Map(overrides);
          if (variance === null) held.delete(labelName);
          else held.set(labelName, variance);
          edits.set(showing, held);
          paint();
        }),
      );
    };

    picker.addEventListener("change", () => {
      showing = readIndex(picker.value, fusions.length);
      context.setParams({ ...context.params, fusion: showing });
      paint();
    });
    paint();

    return {
      subtitle: () => subtitleOf(fusions[showing]!),
      compact: () => compactOf(fusions[showing]!),
      react: (selection) => {
        for (const row of stage.querySelectorAll<HTMLElement>(".wb-ev-row")) {
          row.classList.toggle(
            "is-selected",
            selection?.kind === "call" && row.dataset["callId"] === selection.callID,
          );
        }
      },
    };
  },
};

function readIndex(raw: unknown, length: number): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isInteger(n) && n >= 0 && n < length ? n : 0;
}

function subtitleOf(fusion: Fusion): string {
  return [
    `${count(fusion.sources.length, "source")}`,
    fusion.abstain.usable ? `posterior ${formatNumber(fusion.reportedMean)}` : "abstained",
    `local diagnostic ${fusion.meanCheck.state}`,
    fusion.weights.verdict === "differ" ? "weights differ" : null,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
}

function compactOf(fusion: Fusion): string {
  return (
    `${count(fusion.sources.length, "source")} combined at ${fusion.callID}: ` +
    (fusion.abstain.usable
      ? `${formatNumber(fusion.reportedMean)} ± ${formatNumber(fusion.reportedSd)}, ` +
        `local diagnostic ${fusion.meanCheck.state}; no scientific verdict is inferred.`
      : "abstained — the sources disagree beyond their stated uncertainty.")
  );
}

/** The producer's number is primary; a local calculation can never fill an absent recorded result. */
function recordedResult(fusion: Fusion): HTMLElement {
  const box = element("div", "wb-ev-block wb-ev-recorded");
  box.dataset["computationScope"] = "producer-record";
  box.append(label("recorded tool result"));
  box.append(element("p", "wb-note", !fusion.abstain.usable
    ? t("evidence.theProducerAbstainedItsFused")
    : fusion.reportedMean === null
      ? t("evidence.noFusedMeanWasRecorded")
      : t("evidence.recordedMeanRecordedVarianceRecorded", { formatNumber: formatNumber(fusion.reportedMean), formatNumber2: formatNumber(fusion.reportedVariance), formatNumber3: formatNumber(fusion.reportedSd) })));
  box.append(element("p", "wb-note", t("evidence.localArithmeticAndWhatIf")));
  return box;
}

/* ------------------------------------------------------------------------------------- sources */

function sourcesTable(fusion: Fusion, context: { bus: { publish(s: unknown, o?: string): void }; instanceID: string }): HTMLElement {
  const box = element("div", "wb-ev-block");
  const head = element("div", "wb-progress-head");
  head.append(label("sources"));
  head.append(
    element(
      "span",
      "wb-progress-head-note",
      fusion.binding === "literal-match"
        ? t("evidence.theCallColumnIsMatched")
        : t("evidence.noSourceCouldBeTied"),
    ),
  );
  box.append(head);

  /*
   * The table scrolls itself rather than spilling out of the pane.
   *
   * Seven columns do not fit a 290-pixel panel, and the one that fell off the right edge was `from` —
   * the provenance column. A panel whose overflow silently deletes the provenance is worse than one
   * that asks the reader to scroll.
   */
  const scroller = element("div", "wb-ev-scroll");
  const table = element("div", "wb-ev-table");
  const header = element("div", "wb-ev-row is-head");
  /*
   * Written in the case they render in, rather than uppercased by the stylesheet.
   *
   * `text-transform: uppercase` turned the σ column into Σ — the standard deviation rendered as the
   * summation sign, in a panel whose arithmetic block uses both a few lines further down.
   */
  for (const [text, className] of [
    ["SOURCE", ""],
    ["VALUE", "is-num"],
    ["σ", "is-num"],
    ["VARIANCE", "is-num"],
    ["WEIGHT REPORTED", "is-num"],
    ["WEIGHT RECOMPUTED LOCALLY", "is-num"],
    ["FROM", ""],
  ] as const) {
    header.append(element("span", `wb-td ${className}`, text));
  }
  table.append(header);

  for (const source of fusion.sources) {
    const row = element("div", "wb-ev-row");
    const name = element("span", "wb-td");
    name.append(element("span", "", source.label));
    // The prior is a source like any other, and saying which one it is stops it reading as data.
    if (source.isPrior) name.append(chip("PRIOR", "plain"));
    row.append(name);
    row.append(valueCell(formatNumber(source.value), "wb-td"));
    row.append(valueCell(formatNumber(source.sigma), "wb-td"));
    row.append(valueCell(formatNumber(source.variance), "wb-td"));
    /*
     * Two weight columns, never one.
     *
     * The reported column comes from the upstream library and in this run is not a normalised
     * precision — 1.8035 against 0.0423 where the precisions stand at 11 to 1. Rendering either one
     * under the other's heading is the failure this panel exists to avoid.
     */
    const reported = valueCell(source.reportedWeight === null ? "—" : formatNumber(source.reportedWeight), "wb-td");
    if (source.reportedWeight === null) reported.classList.add("wb-dim");
    row.append(reported);
    const mine = valueCell(formatNumber(source.recomputedWeight), "wb-td");
    if (fusion.weights.verdict === "differ" && source.reportedWeight !== null) {
      mine.classList.add("is-disagreeing");
      reported.classList.add("is-disagreeing");
    }
    row.append(mine);

    const from = element("span", "wb-td wb-dim");
    if (source.fromCallID === null) {
      // Not "unsourced" and not blank: a value that reaches no call may be an input somebody stated,
      // which is a different thing from a value nobody can account for.
      from.append(chip("NO CALL", "warn"));
    } else {
      from.append(element("span", "", `${source.fromCallID}${source.modality ? ` · ${source.modality}` : ""}`));
      row.dataset["callId"] = source.fromCallID;
      row.addEventListener("click", () =>
        context.bus.publish({ kind: "call", callID: source.fromCallID }, context.instanceID),
      );
      row.classList.add("is-linked");
    }
    row.append(from);
    table.append(row);
  }
  scroller.append(table);
  box.append(scroller);
  return box;
}

/* --------------------------------------------------------------------------------- number line */

/**
 * Every source as mean ± σ, on one axis.
 *
 * Overlap, or its absence, is the entire judgement — and it is a judgement about shapes, which is why
 * it is drawn rather than tabulated. The posterior goes on last and filled, so a reader can see at a
 * glance whether the answer sits inside the evidence or between two things that do not touch.
 */
function numberLine(fusion: Fusion, hypothetical: WhatIf | null): HTMLElement {
  const box = element("div", "wb-ev-block");
  const head = element("div", "wb-progress-head");
  head.append(label("sources on one axis"));
  head.append(element("span", "wb-progress-head-note", t("evidence.eachBarIsOne")));
  box.append(head);

  // Interval conversion uses only recorded uncertainty, never the local precision-fit variance.
  const reportedSpread = fusion.reportedSd !== null && fusion.reportedSd >= 0
    ? fusion.reportedSd
    : fusion.reportedVariance !== null && fusion.reportedVariance >= 0 ? Math.sqrt(fusion.reportedVariance) : null;
  const points = fusion.sources.map((source) => ({ centre: source.value, spread: source.sigma }));
  if (fusion.reportedMean !== null && reportedSpread !== null && fusion.abstain.usable) {
    points.push({ centre: fusion.reportedMean, spread: reportedSpread });
  }
  if (hypothetical?.hypothetical === true && hypothetical.mean !== null && hypothetical.variance !== null && hypothetical.variance >= 0) {
    points.push({ centre: hypothetical.mean, spread: Math.sqrt(hypothetical.variance) });
  }
  const bounds = spanOf(points.flatMap((p) => [p.centre - p.spread, p.centre + p.spread]));
  let low = bounds?.low ?? 0;
  let high = bounds?.high ?? 0;
  if (!(high > low)) {
    // Every source identical: an axis of zero width would put every bar at the same pixel and read
    // as a rendering failure rather than as perfect agreement.
    low -= 1;
    high += 1;
  }
  const pad = (high - low) * 0.06;
  low -= pad;
  high += pad;
  const at = (v: number): number => ((v - low) / (high - low)) * 100;

  const axis = element("div", "wb-ev-axis");
  /*
   * The name in its own gutter rather than floated over the track.
   *
   * Drawn on top of the bars it was unreadable in both directions at once — the label competing with
   * the interval, and the interval hidden behind the label. Two columns costs seven characters of
   * width and makes both legible.
   */
  const draw = (
    name: string,
    centre: number,
    spread: number,
    className: string,
    title: string,
  ): HTMLElement => {
    const lane = element("div", `wb-ev-lane ${className}`);
    lane.append(element("span", "wb-ev-lane-label", name));
    const track = element("span", "wb-ev-track");
    const bar = element("span", "wb-ev-bar");
    bar.style.left = `${at(centre - spread).toFixed(3)}%`;
    bar.style.width = `${Math.max(at(centre + spread) - at(centre - spread), 0.4).toFixed(3)}%`;
    const tick = element("span", "wb-ev-tick");
    tick.style.left = `${at(centre).toFixed(3)}%`;
    track.append(bar, tick);
    lane.append(track);
    lane.title = title;
    return lane;
  };

  for (const source of fusion.sources) {
    const lane = draw(
      source.label,
      source.value,
      source.sigma,
      source.isPrior ? "is-prior" : "is-source",
      `${source.label}: ${formatNumber(source.value)} ± ${formatNumber(source.sigma)}`,
    );
    if (source.fromCallID !== null) lane.dataset["callId"] = source.fromCallID;
    axis.append(lane);
  }
  if (fusion.reportedMean !== null && reportedSpread !== null && fusion.abstain.usable) {
    const lane = draw(
      t("evidence.recordedPosterior2"), fusion.reportedMean, reportedSpread, "is-posterior",
      t("evidence.recordedPosterior", { formatNumber: formatNumber(fusion.reportedMean), formatNumber2: formatNumber(reportedSpread) }),
    );
    lane.dataset["computationScope"] = "producer-record";
    axis.append(lane);
  }
  if (hypothetical?.hypothetical === true && hypothetical.mean !== null && hypothetical.variance !== null && hypothetical.variance >= 0) {
    const lane = draw(
      t("evidence.localWhatIf2"), hypothetical.mean, Math.sqrt(hypothetical.variance), "is-whatif",
      t("evidence.localWhatIf", { formatNumber: formatNumber(hypothetical.mean), formatNumber2: formatNumber(Math.sqrt(hypothetical.variance)) }),
    );
    lane.dataset["computationScope"] = "local-diagnostic";
    axis.append(lane);
  }
  if (fusion.reportedSd === null && reportedSpread !== null) {
    box.append(element("p", "wb-note", t("evidence.theRecordedIntervalDisplaysThe")));
  }

  const scale = element("div", "wb-ev-scale");
  scale.append(element("span", "wb-num", formatNumber(low)), element("span", "wb-num", formatNumber(high)));
  box.append(axis, scale);
  return box;
}

/* ------------------------------------------------------------------------------- the arithmetic */

/**
 * The identity, written out, with this view's answer beside the tool's.
 *
 * "Fused" is not something a reader can check and `Σπᵢxᵢ / Σπᵢ` is. The recomputation runs every
 * time rather than being cached from a passing test, because a check that only ever ran once is a
 * claim about the past.
 */
function arithmetic(fusion: Fusion): HTMLElement {
  const box = element("div", "wb-ev-block");
  const head = element("div", "wb-progress-head");
  box.dataset["computationScope"] = "local-diagnostic";
  head.append(label("local arithmetic diagnostic"));
  head.append(element("span", "wb-progress-head-note", t("evidence.recomputedHereFromTheSame")));
  box.append(head);

  /*
   * An abstained posterior is withheld from every column, including this one.
   *
   * The check row's job is to print the tool's number beside this view's, which is exactly what makes
   * it a leak: found by writing the test, a withheld `455.5` came straight back out of `tool 455.5 ·
   * here 455`. Suppressing the number on the axis and printing it in the arithmetic is not
   * withholding it. So the posterior steps and their values come off the page, and what remains is
   * the part a reader can still use — the precisions, and whether the arithmetic was sound.
   */
  const withheld = !fusion.abstain.usable;
  const shown = withheld
    ? fusion.steps.filter((step) => !step.name.startsWith("posterior "))
    : fusion.steps;

  const rows = element("div", "wb-ev-steps");
  for (const step of shown) {
    const row = element("div", "wb-ev-step");
    row.append(element("span", "wb-ev-step-name", step.name));
    const expression = element("code", "wb-ev-step-expr wb-comp-expression", step.expression);
    expression.tabIndex = 0;
    expression.setAttribute("role", "region");
    expression.setAttribute("aria-label", t("evidence.scientificFormula"));
    row.append(expression);
    // Six figures, matching the check row below: `249.3` beside `tool 249.312` reads as two numbers.
    row.append(valueCell(formatNumber(step.value), "wb-ev-step-value"));
    rows.append(row);
  }
  box.append(rows);

  const checks = element("div", "wb-ev-checks");
  if (withheld) {
    const row = element("div", "wb-ev-check");
    row.append(element("span", "wb-ev-step-name", t("evidence.posterior")));
    row.append(chip("WITHHELD", "bad"));
    // The verdict without the figures: whether the tool's arithmetic held up is still worth knowing,
    // and saying it in a word costs a reader nothing they were entitled to copy.
    row.append(
      element(
        "span",
        "wb-dim",
        fusion.meanCheck.state === "agrees"
          ? t("evidence.theRunAbstainedThisView")
          : (fusion.meanCheck.state === "differs" ? t("evidence.theRunAbstainedTheRecomputation") : t("evidence.theRunAbstainedTheRecomputation2")),
      ),
    );
    checks.append(row);
  } else {
    checks.append(checkRow(t("evidence.posteriorMean"), fusion.meanCheck));
    checks.append(checkRow(t("evidence.posteriorVariance"), fusion.varianceCheck));
  }
  box.append(checks);
  return box;
}

function checkRow(name: string, check: Check): HTMLElement {
  const row = element("div", "wb-ev-check");
  row.append(element("span", "wb-ev-step-name", name));
  if (check.state === "agrees") {
    row.append(chip("LOCAL CHECK AGREES", "plain"));
    row.append(element("span", "wb-dim", t("evidence.toolHere", { formatNumber: formatNumber(check.reported), formatNumber2: formatNumber(check.recomputed) })));
  } else if (check.state === "differs") {
    row.append(chip("LOCAL CHECK DIFFERS", "warn"));
    // Both numbers, because a mismatch with one of them hidden is an accusation nobody can check.
    row.append(
      element(
        "span",
        "",
        t("evidence.toolHereOffBy", { formatNumber: formatNumber(check.reported), formatNumber2: formatNumber(check.recomputed), formatNumber3: formatNumber(check.residual) }),
      ),
    );
  } else {
    row.append(chip("NOT CHECKED", "warn"));
    row.append(element("span", "wb-dim", check.why));
  }
  return row;
}

/* --------------------------------------------------------------------------------------- weights */

function weightsNote(fusion: Fusion): HTMLElement {
  const box = element("div", "wb-ev-block");
  const head = element("div", "wb-progress-head");
  box.dataset["computationScope"] = "local-diagnostic";
  head.append(label("local weight comparison"));
  head.append(
    element(
      "span",
      "wb-progress-head-note",
      fusion.weights.verdict === "differ"
        ? t("evidence.reportedAndRecomputedDisagree")
        : fusion.weights.verdict === "match"
          ? t("evidence.reportedAndRecomputedAgree")
          : t("evidence.noneReported"),
    ),
  );
  box.append(head);
  if (fusion.weights.verdict === "differ") box.append(chip("LOCAL CHECK: NOT PRECISION WEIGHTS", "warn"));
  box.append(element("p", "wb-note", fusion.weights.why));
  if (fusion.weights.reportedSum !== null) {
    box.append(
      element(
        "p",
        "wb-note",
        t("evidence.theReportedWeightsSumTo", { formatNumber: formatNumber(fusion.weights.reportedSum) }) +
          (fusion.weights.unweighted.length > 0
            ? t("evidence.andNoneIsGivenFor", { join: fusion.weights.unweighted.join(", ") })
            : "."),
      ),
    );
  }
  return box;
}

/* ---------------------------------------------------------------------------------- the abstain test */

/**
 * The abstention rule, drawn as the test it is.
 *
 * The tool's own note says a fused number should not be used when the sources disagree beyond their
 * stated uncertainty. That makes it a rule rather than a remark, so when it fires the number is
 * removed from the page — not struck through and left selectable. An annotated number is still a
 * number somebody copies.
 */
function abstainTest(fusion: Fusion): HTMLElement {
  const { abstain } = fusion;
  const box = element("div", "wb-ev-block");
  const head = element("div", "wb-progress-head");
  box.dataset["computationScope"] = "producer-record";
  head.append(label("recorded producer agreement test"));
  box.append(head);

  if (abstain.disagreementSigma === null || abstain.thresholdSigma === null) {
    box.append(element("p", "wb-note", t("evidence.thisCallRecordedNoAgreement")));
    return box;
  }

  const ceiling = Math.max(abstain.thresholdSigma, abstain.disagreementSigma) * 1.25;
  const track = element("div", "wb-ev-abstain");
  const fill = element("span", `wb-ev-abstain-fill${abstain.abstained === true ? " is-over" : ""}`);
  fill.style.width = `${Math.min((abstain.disagreementSigma / ceiling) * 100, 100).toFixed(3)}%`;
  const mark = element("span", "wb-ev-abstain-threshold");
  mark.style.left = `${Math.min((abstain.thresholdSigma / ceiling) * 100, 100).toFixed(3)}%`;
  mark.title = t("evidence.abstainAbove", { formatNumber: formatNumber(abstain.thresholdSigma) });
  track.append(fill, mark);
  box.append(track);

  const line = element("div", "wb-ev-abstain-line");
  line.append(
    element(
      "span",
      "wb-num",
      t("evidence.apartThreshold", { formatNumber: formatNumber(abstain.disagreementSigma), formatNumber2: formatNumber(abstain.thresholdSigma) }),
    ),
  );
  line.append(
    abstain.abstained === true
      ? chip("ABSTAINED", "bad")
      : abstain.abstained === false
        ? chip("WITHIN TOLERANCE", "good")
        : chip("NO VERDICT", "warn"),
  );
  box.append(line);

  if (!abstain.usable) {
    box.append(
      element(
        "p",
        "wb-ev-withheld",
        t("evidence.noFusedValueTheSources") +
          t("evidence.noteSaysTheFusedNumber") +
          t("evidence.throughBecauseANumberOn"),
      ),
    );
  }
  if (abstain.note !== null) box.append(element("p", "wb-note", abstain.note));
  return box;
}

function flagged(fusion: Fusion): HTMLElement {
  const box = element("div", "wb-ev-block");
  const head = element("div", "wb-progress-head");
  head.append(label("flagged pairs"));
  head.append(element("span", "wb-progress-head-note", count(fusion.flaggedPairs.length, t("evidence.pair"))));
  box.append(head);
  for (const pair of fusion.flaggedPairs) {
    const row = element("div", "wb-ev-flagged");
    row.append(element("span", "", `${pair.a} ↔ ${pair.b}`));
    row.append(valueCell(pair.sigma === null ? t("evidence.notStated") : `${formatNumber(pair.sigma)} σ`));
    box.append(row);
  }
  return box;
}

/* -------------------------------------------------------------------------------------- what-if */

/**
 * A variance somebody typed, and the posterior it would give.
 *
 * Beside the recorded result, never over it. Editing a variance is how a reader asks how much of a
 * conclusion rests on one source, and the answer means nothing unless the recorded number is still on
 * screen to compare against. The result carries `hypothetical` and is marked on the page, so nothing
 * downstream — and no reader skimming — can take it for something a tool produced.
 */
function whatIfBlock(
  fusion: Fusion,
  overrides: ReadonlyMap<string, number>,
  change: (label: string, variance: number | null) => void,
): HTMLElement {
  const box = element("div", "wb-ev-block");
  const head = element("div", "wb-progress-head");
  box.dataset["computationScope"] = "local-diagnostic";
  head.append(label("what if a variance were different"));
  head.append(element("span", "wb-progress-head-note", t("evidence.neverReplacesTheRecordedResult")));
  box.append(head);

  const fields = element("div", "wb-ev-whatif-fields");
  for (const source of fusion.sources) {
    const field = element("label", "wb-field");
    field.append(element("span", "wb-progress-legend-text", source.label));
    const input = document.createElement("input");
    input.type = "number";
    input.className = "wb-input";
    input.step = "any";
    input.min = "0";
    input.value = String(overrides.get(source.label) ?? source.variance);
    input.setAttribute("aria-label", t("evidence.varianceFor", { label: source.label }));
    input.addEventListener("change", () => {
      /*
       * Read, not coerced. A `type="number"` box hands back "" when it is cleared or holds something
       * the browser will not parse, and `Number("")` is 0 — caught here today only because the guard
       * happens to be `> 0`. Written `>= 0` some later day, a cleared box becomes a variance of zero,
       * which claims a source is exact and would dominate every fusion it enters.
       */
      const typed = numberOrNull(input.value);
      // Back to the recorded value clears the override rather than pinning a what-if that says
      // nothing, so the panel returns to showing only what happened.
      change(source.label, typed !== null && typed > 0 && typed !== source.variance ? typed : null);
    });
    field.append(input);
    fields.append(field);
  }
  box.append(fields);

  if (overrides.size === 0) {
    box.append(element("p", "wb-note", t("evidence.unchangedThePanelIsShowing")));
    return box;
  }

  const result = whatIf(fusion, overrides);
  const banner = element("div", "wb-ev-whatif");
  banner.append(chip("WHAT-IF", "warn"));
  banner.append(
    element(
      "span",
      "",
      result.mean === null || result.variance === null
        ? t("evidence.thoseVariancesDoNotGive")
        : `${formatNumber(result.mean)} ± ${formatNumber(Math.sqrt(result.variance))}`,
    ),
  );
  banner.append(
    element(
      "span",
      "wb-dim",
      fusion.abstain.usable
        ? t("evidence.againstTheRecorded", { formatNumber: formatNumber(fusion.reportedMean), formatNumber2: formatNumber(fusion.reportedSd) })
        : t("evidence.theRecordedResultWasWithheld"),
    ),
  );
  box.append(banner);
  box.append(
    element(
      "p",
      "wb-note",
      t("evidence.notAResultThisWas") +
        result.changed
          .map((edit) => `${edit.label} ${formatNumber(edit.from)} → ${formatNumber(edit.to)}`)
          .join("; "),
    ),
  );
  return box;
}
