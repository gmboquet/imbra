import {
  chip,
  element as el,
  emptyState,
  formatNumber,
  label,
  type PanelContext,
  type PanelDefinition,
  type PanelHandle,
} from "./panel-frame.js";
import { count } from "./presentation.js";
import { t } from "./i18n.js";

/**
 * Commit, acquire, or withdraw — and the parameter value at which the answer changes.
 *
 * The acceptance row asks for utility, feasibility and switch thresholds that recompute, with "assumed
 * costs identified beside the result". The plan is blunter elsewhere: the ending it wants is *"the
 * uncertainty driving that decision, the measurement worth its cost, and exactly what result would
 * trigger commitment or withdrawal"* — which is a threshold, not a number.
 *
 * So the thing this panel refuses to draw is a single precise net present value with nothing beside
 * it. A committee shown "$41.2M" reads a measurement; a committee shown "$41.2M under a $9,000/day rig
 * rate nobody has quoted, and it stops being the best action below $58/bbl" reads a conditional
 * result, which is what it is. Every utility on screen therefore carries its unit, its basis, its
 * assumed costs and — when the run reported one — its spread; and when the run reported no spread the
 * panel says so rather than letting the absence read as precision.
 *
 * **What recomputation here is and is not.** A row may declare a sensitivity: how its utility moves per
 * unit of the scenario parameter. Moving the slider extrapolates linearly along that declared slope.
 * It does not re-run the model, and the panel says as much on screen, because a smooth line through
 * one number and one gradient is an approximation to a result and must not be mistaken for one.
 *
 * The distinctions that must not collapse:
 *
 * | | means |
 * |---|---|
 * | `utility: null` | nobody computed a utility for this action — it is still listed |
 * | `sensitivity: null` | nobody declared how it moves, so away from the base value its utility is *unknown*, not unchanged |
 * | `interval: null` | no spread was reported, so the precision of the number is unknown |
 * | `crossings: []` with a reason | the range was scanned and the preferred action never changes in it |
 * | `scanned: false` | no scan was possible, and the reason says why |
 */

/* --------------------------------------------------------------------------------- the vocabulary */

export interface CostAssumption {
  name: string;
  /** The figure used. `null` when the assumption is qualitative. */
  value: number | null;
  unit: string | null;
  /** Where the figure came from. `null` means nobody recorded a source. */
  source: string | null;
  /**
   * Whether this is a scenario figure rather than a sourced one.
   *
   * The plan is explicit that deepwater costs from the management illustration cannot silently become
   * Penobscot costs. This flag is what stops that: an assumed number is marked assumed on the same
   * line as the result it produced.
   */
  assumed: boolean;
}

export interface ActionRow {
  actionID: string;
  label: string;
  /** Expected utility at the parameter's declared value. `null` when nobody computed one. */
  utility: number | null;
  /** The unit the utility is in. A bare number with no unit is read as money by whoever sees it. */
  unit: string | null;
  feasible: boolean;
  /** Why it is infeasible. Required reading when `feasible` is false. */
  because: string | null;
  /** The costs that produced the number, marked for whether they were sourced or assumed. */
  costs: readonly CostAssumption[];
  /**
   * Change in utility per unit of the scenario parameter, as the run declared it.
   *
   * `null` is not zero. Zero says the run checked and this action does not depend on the parameter;
   * null says nobody said, and the honest consequence is that the utility away from the base value is
   * unknown rather than flat.
   */
  sensitivity: number | null;
  /** The spread reported around the utility at the base value, or null when none was reported. */
  interval: { low: number; high: number } | null;
  fromCallIDs: readonly string[];
}

export interface ScenarioParameter {
  name: string;
  unit: string | null;
  /** The value the utilities were computed at. */
  value: number;
  min: number;
  max: number;
  step: number;
  /** What the parameter covers and what it does not. `null` when nobody wrote it down. */
  because: string | null;
}

export interface ActionTable {
  tableID: string;
  /** The one parameter this table declares as adjustable. `null` when it declares none. */
  parameter: ScenarioParameter | null;
  /** The actions. Empty means the table was built and lists none. */
  rows: readonly ActionRow[];
  /** How the utilities were produced. Named, because a number whose method is off screen is a number a reader takes for a different one. */
  basis: string | null;
  /** What the reported spreads are — a posterior interval, a scenario range, something else. */
  intervalBasis: string | null;
}

/* ------------------------------------------------------------------------------------ the reading */

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function readCosts(raw: unknown): CostAssumption[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry): CostAssumption[] => {
    if (!object(entry)) return [];
    const name = str(entry["name"]);
    if (name === null) return [];
    return [{
      name,
      value: num(entry["value"]),
      unit: str(entry["unit"]),
      source: str(entry["source"]),
      /*
       * Assumed unless a source says otherwise.
       *
       * Defaulting the other way would let a figure acquire provenance by omission, which is exactly
       * how an illustration's day rate ends up quoted as a Penobscot cost.
       */
      assumed: entry["assumed"] === true || str(entry["source"]) === null,
    }];
  });
}

function readParameter(raw: unknown): ScenarioParameter | null {
  if (!object(raw)) return null;
  const name = str(raw["name"]);
  const value = num(raw["value"]);
  const min = num(raw["min"]);
  const max = num(raw["max"]);
  if (name === null || value === null || min === null || max === null) return null;
  // A range that is not a range cannot be scanned and cannot be scrubbed; refusing it here is what
  // stops a slider being drawn over one point.
  if (!(min < max)) return null;
  const step = num(raw["step"]);
  return {
    name,
    unit: str(raw["unit"]),
    value,
    min,
    max,
    step: step !== null && step > 0 ? step : (max - min) / 100,
    because: str(raw["because"]),
  };
}

function readInterval(raw: unknown): { low: number; high: number } | null {
  if (!object(raw)) return null;
  const low = num(raw["low"]);
  const high = num(raw["high"]);
  if (low === null || high === null || low > high) return null;
  return { low, high };
}

/**
 * Read a comparison table, or say there is none.
 *
 * `null` means no table was supplied — nobody built the comparison. A table whose `rows` are empty is
 * a different thing: the comparison was built and lists no actions, which is a finding about the case.
 */
export function readActionTable(raw: unknown): ActionTable | null {
  if (!object(raw)) return null;
  const rows = raw["rows"];
  if (!Array.isArray(rows)) return null;
  return {
    tableID: str(raw["tableID"]) ?? "actions",
    parameter: readParameter(raw["parameter"]),
    rows: rows.flatMap((entry): ActionRow[] => {
      if (!object(entry)) return [];
      const label = str(entry["label"]);
      if (label === null) return [];
      return [{
        actionID: str(entry["actionID"]) ?? label,
        label,
        utility: num(entry["utility"]),
        unit: str(entry["unit"]),
        // Feasible only when the table says so. An unstated feasibility is not a green light, and a
        // row that defaulted to feasible could win a comparison it was never admitted to.
        feasible: entry["feasible"] === true,
        because: str(entry["because"]),
        costs: readCosts(entry["costs"]),
        sensitivity: num(entry["sensitivity"]),
        interval: readInterval(entry["interval"]),
        fromCallIDs: Array.isArray(entry["fromCallIDs"])
          ? entry["fromCallIDs"].filter((c): c is string => typeof c === "string")
          : [],
      }];
    }),
    basis: str(raw["basis"]),
    intervalBasis: str(raw["intervalBasis"]),
  };
}

/* -------------------------------------------------------------------------------- the arithmetic */

/**
 * This row's utility at a parameter value, or `null` where it is genuinely unknown.
 *
 * The `null` in the middle branch is the whole point. An action whose sensitivity was never declared
 * has an unknown utility away from the value it was computed at — not the same utility. Carrying the
 * base number sideways would let a row that nobody analysed win a comparison at a price it was never
 * evaluated at, and it would look exactly like a row that had been.
 */
export function utilityAt(row: ActionRow, parameter: ScenarioParameter, at: number): number | null {
  if (row.utility === null) return null;
  if (at === parameter.value) return row.utility;
  if (row.sensitivity === null) return null;
  return row.utility + row.sensitivity * (at - parameter.value);
}

export interface Preference {
  /** The preferred action at this value, or null when nothing can be ranked. */
  row: ActionRow | null;
  /** Rows level with the leader. A tie presented as a win is a decision the numbers did not make. */
  tied: readonly ActionRow[];
  /** Why there is no preferred action. Null when there is one. */
  because: string | null;
  /** Rows left out of the ranking, each with the reason. Never silently dropped. */
  unranked: readonly { row: ActionRow; because: string }[];
}

/**
 * Whether two utilities are distinguishable at the precision the panel prints.
 *
 * `formatNumber` shows six significant figures, and exact equality is the wrong test for a tie at the
 * threshold: at the crossing of two lines the two utilities differ by a few parts in 10^16 of floating
 * point noise, so a strict comparison declared one of them the winner while the screen showed the
 * reader two identical numbers. Found by looking at the rendered panel, not by the arithmetic.
 *
 * The threshold is a tenth of the last printed digit, so anything called level here either prints the
 * same or prints one digit apart.
 */
function level(left: number, right: number): boolean {
  const scale = Math.max(Math.abs(left), Math.abs(right));
  return scale === 0 ? left === right : Math.abs(left - right) <= scale * 1e-6;
}

export function preferredAt(table: ActionTable, at: number): Preference {
  const parameter = table.parameter;
  const unranked: { row: ActionRow; because: string }[] = [];
  const ranked: { row: ActionRow; utility: number }[] = [];

  for (const row of table.rows) {
    if (!row.feasible) {
      unranked.push({
        row,
        because: row.because ?? "ruled out, with no recorded reason",
      });
      continue;
    }
    if (row.utility === null) {
      unranked.push({ row, because: "no utility was computed for it" });
      continue;
    }
    if (parameter === null) {
      ranked.push({ row, utility: row.utility });
      continue;
    }
    const value = utilityAt(row, parameter, at);
    if (value === null) {
      unranked.push({
        row,
        because:
          `its utility was computed at ${formatNumber(parameter.value)} and no sensitivity was ` +
          "declared, so its value here is unknown rather than unchanged",
      });
      continue;
    }
    ranked.push({ row, utility: value });
  }

  if (ranked.length === 0) {
    return {
      row: null,
      tied: [],
      because:
        table.rows.length === 0
          ? "This comparison lists no actions."
          : "No action can be ranked here. Every row is either infeasible or has no utility at this value.",
      unranked,
    };
  }

  const best = ranked.reduce((left, right) => (right.utility > left.utility ? right : left));
  const tied = ranked.filter((entry) => entry !== best && level(entry.utility, best.utility)).map((e) => e.row);
  return { row: best.row, tied, because: null, unranked };
}

export interface Crossing {
  /** The parameter value at which the preferred action changes. */
  at: number;
  from: string;
  to: string;
}

export interface ThresholdScan {
  /** Whether a scan was possible at all. */
  scanned: boolean;
  /** Every value in range where the leader changes, in order. */
  crossings: readonly Crossing[];
  /** Why there are none, or why no scan ran. Never null when `crossings` is empty. */
  because: string | null;
  /** Actions the scan could not include, and why. A threshold over half the options is not the threshold. */
  excluded: readonly string[];
}

/**
 * Where, in the declared range, the preferred action changes.
 *
 * Solved rather than sampled. Each projectable row is a straight line in the parameter — utility at
 * the base value, plus a declared slope — so every candidate crossing is the exact solution of one
 * pair, and the leader on either side of each candidate is checked before a crossing is reported. A
 * sampled scan would put the threshold at whichever sample happened to be nearest, and a threshold
 * reported to two decimals that is really the grid spacing is a number somebody will quote.
 *
 * A row that declares no sensitivity is *excluded and named*, not treated as flat. Its behaviour away
 * from the base value is unknown, and a scan that assumed it constant would report a threshold derived
 * from an assumption nobody made.
 */
export function thresholdScan(table: ActionTable): ThresholdScan {
  const parameter = table.parameter;
  if (parameter === null) {
    return {
      scanned: false,
      crossings: [],
      because: "This comparison declares no adjustable parameter, so there is nothing for a preference to switch on.",
      excluded: [],
    };
  }

  const excluded: string[] = [];
  const lines: { row: ActionRow; intercept: number; slope: number }[] = [];
  for (const row of table.rows) {
    if (!row.feasible) {
      excluded.push(`${row.label}: infeasible — ${row.because ?? "no reason recorded"}`);
      continue;
    }
    if (row.utility === null) {
      excluded.push(`${row.label}: no utility was computed for it`);
      continue;
    }
    if (row.sensitivity === null) {
      excluded.push(
        `${row.label}: no sensitivity to ${parameter.name} was declared, so it cannot be projected — ` +
        "excluded rather than assumed flat",
      );
      continue;
    }
    lines.push({
      row,
      intercept: row.utility - row.sensitivity * parameter.value,
      slope: row.sensitivity,
    });
  }

  if (lines.length < 2) {
    return {
      scanned: false,
      crossings: [],
      because:
        lines.length === 0
          ? `No action can be projected across ${parameter.name}, so no threshold can be found.`
          : `Only ${lines[0]!.row.label} can be projected across ${parameter.name}. A switch needs two.`,
      excluded,
    };
  }

  const at = (line: { intercept: number; slope: number }, x: number): number => line.intercept + line.slope * x;
  const leaderAt = (x: number): string => {
    const best = lines.reduce((left, right) => (at(right, x) > at(left, x) ? right : left));
    return best.row.actionID;
  };
  const nameOf = (actionID: string): string =>
    lines.find((line) => line.row.actionID === actionID)?.row.label ?? actionID;

  const candidates = new Set<number>();
  for (let i = 0; i < lines.length; i += 1) {
    for (let j = i + 1; j < lines.length; j += 1) {
      const a = lines[i]!;
      const b = lines[j]!;
      // Parallel lines never cross. Reporting a crossing for them would be reporting a division by
      // zero as a price.
      if (a.slope === b.slope) continue;
      const x = (b.intercept - a.intercept) / (a.slope - b.slope);
      if (x > parameter.min && x < parameter.max) candidates.add(x);
    }
  }

  const boundaries = [...candidates].sort((a, b) => a - b);
  const edges = [parameter.min, ...boundaries, parameter.max];
  const crossings: Crossing[] = [];
  let previous = leaderAt((edges[0]! + edges[1]!) / 2);
  for (let index = 1; index < edges.length - 1; index += 1) {
    const after = leaderAt((edges[index]! + edges[index + 1]!) / 2);
    if (after !== previous) {
      crossings.push({ at: edges[index]!, from: nameOf(previous), to: nameOf(after) });
      previous = after;
    }
  }

  if (crossings.length === 0) {
    const leader = nameOf(leaderAt((parameter.min + parameter.max) / 2));
    return {
      scanned: true,
      crossings: [],
      /*
       * "No threshold" is a result and is written as one.
       *
       * The requirement is explicit that a threshold which is not there must not be drawn. The
       * sentence therefore names the range that was searched, so a reader can see that the answer is
       * about this range and not about the parameter in general.
       */
      /*
       * "Among the actions this scan can project" — because that is not all of them.
       *
       * A row declaring no sensitivity is excluded and named, so the scan's leader is the best of the
       * projectable subset while the lead above is the best overall. With the highest-utility action
       * excluded, the two disagreed in the same view: PREFERRED HERE on one row, and beneath it "the
       * other is preferred across the whole declared range". Both were true of different sets and
       * neither said which set it meant.
       */
      because:
        (excluded.length === 0
          ? `${leader} is preferred across the whole declared range, `
          : `Among the ${count(table.rows.length - excluded.length, "action")} whose behaviour this ` +
            `parameter is declared to affect, ${leader} is preferred across the whole declared range, `) +
        `${formatNumber(parameter.min)} to ${formatNumber(parameter.max)}` +
        `${parameter.unit === null ? "" : ` ${parameter.unit}`}. No value in that range changes it.`,
      excluded,
    };
  }

  return { scanned: true, crossings, because: null, excluded };
}

/* -------------------------------------------------------------------------------------- the panel */

export function mountActionComparison(
  body: HTMLElement,
  table: ActionTable | null,
  context: PanelContext,
): PanelHandle {
  const root = el("div", "action");
  body.append(root);

  if (table === null) {
    root.append(emptyState(
      t("evidence.noActionComparisonHasBeen") +
      t("evidence.thisCaseThatIsDifferent"),
    ));
    return {
      subtitle: () => "no comparison",
      compact: () => "No action comparison has been built for this case.",
    };
  }

  const parameter = table.parameter;
  const given = Number(context.params["at"]);
  let at = parameter === null
    ? 0
    : Number.isFinite(given) && given >= parameter.min && given <= parameter.max
      ? given
      : parameter.value;

  const scan = thresholdScan(table);
  const results = el("div", "action-results");
  let selected: string | null = null;
  /** Rewrite the readout beside the slider. Replaced below when a parameter exists to read out. */
  let say: () => void = () => {};

  /** The parts that change with the slider. Everything else is built once and left alone. */
  function paint(): void {
    results.replaceChildren();
    const preference = preferredAt(table!, at);

    const lead = el("div", "action-lead");
    if (preference.row === null) {
      lead.append(el("p", "action-none", preference.because ?? t("evidence.nothingCanBeRankedHere")));
    } else {
      lead.append(el("span", "action-lead-label", t("evidence.preferredHere")));
      lead.append(el("span", "action-lead-name", preference.row.label));
      if (preference.tied.length > 0) {
        // A tie shown as a win is a decision the numbers did not make.
        lead.append(chip("TIED", "warn"));
        lead.append(el("span", "action-note",
          t("evidence.levelWithAtThisValue", { join: preference.tied.map((row) => row.label).join(", ") })));
      }
    }
    results.append(lead);

    const rows = el("div", "action-rows");
    for (const row of table!.rows) {
      const card = el("div", "action-row");
      card.dataset["actionId"] = row.actionID;
      card.dataset["callIds"] = row.fromCallIDs.join(" ");
      if (row.actionID === selected) card.dataset["active"] = "true";

      const head = el("div", "action-row-head");
      head.append(el("span", "action-row-label", row.label));
      head.append(row.feasible ? chip("FEASIBLE", "good") : chip("INFEASIBLE", "bad"));
      if (row.actionID === preference.row?.actionID) head.append(chip("PREFERRED", "good"));
      card.append(head);

      if (!row.feasible) {
        // The reason sits on the row it disqualifies. A row struck out with the reason elsewhere is a
        // narrowed choice presented as the whole one.
        card.append(el("div", "action-why", row.because ?? t("evidence.ruledOutWithNoRecorded")));
      }

      const figure = el("div", "action-figure");
      const value = parameter === null ? row.utility : utilityAt(row, parameter, at);
      if (value === null) {
        figure.append(el("span", "action-unknown",
          row.utility === null
            ? t("evidence.noUtilityWasComputedFor")
            : t("evidence.unknownAtThisValueComputed", { formatNumber: formatNumber(parameter!.value) }) +
              t("evidence.withNoDeclaredSensitivity", { value: parameter!.unit === null ? "" : ` ${parameter!.unit}` })));
      } else {
        figure.append(el(
          "span",
          "action-utility",
          // The unit travels with the number, always. A bare figure in a decision panel is read as
          // money by whoever is looking at it, and usually as the currency they happen to think in.
          `${formatNumber(value)}${row.unit === null ? "" : ` ${row.unit}`}`,
        ));
        if (row.unit === null) figure.append(chip("NO UNIT", "bad"));
        if (row.interval === null) {
          /*
           * The clause the plan is explicit about.
           *
           * A single precise figure with nothing beside it reads as a measurement. Saying that no
           * spread was reported is not a hedge; it is the difference between a number whose precision
           * is known and one whose precision is simply unstated.
           */
          figure.append(el("span", "action-spread", t("evidence.noSpreadWasReportedSo")));
        } else if (parameter !== null && at !== parameter.value) {
          figure.append(el("span", "action-spread",
            t("evidence.spreadToReportedAt", { formatNumber: formatNumber(row.interval.low), formatNumber2: formatNumber(row.interval.high) }) +
            t("evidence.onlyAndNotProjectedHere", { formatNumber: formatNumber(parameter.value) })));
        } else {
          figure.append(el("span", "action-spread",
            t("evidence.spreadTo", { formatNumber: formatNumber(row.interval.low), formatNumber2: formatNumber(row.interval.high) }) +
            `${table!.intervalBasis === null ? t("evidence.onAnUnstatedBasis") : ` (${table!.intervalBasis})`}`));
        }
        if (parameter !== null && at !== parameter.value && row.sensitivity !== null) {
          figure.append(el("span", "action-note",
            t("evidence.extrapolatedAlongADeclaredPer", { formatNumber: formatNumber(row.sensitivity) }) +
            t("evidence.theModelWasNotRe", { value: parameter.unit ?? t("evidence.unit") })));
        }
      }
      card.append(figure);

      const costs = el("div", "action-costs");
      costs.append(label("costs assumed"));
      if (row.costs.length === 0) {
        // Empty is not "free". Somebody built the row and recorded no costs against it.
        costs.append(el("span", "action-unknown",
          t("evidence.noCostAssumptionsAreRecorded")));
      } else {
        for (const cost of row.costs) {
          const line = el("span", "action-cost");
          line.append(el("span", "action-cost-name", cost.name));
          line.append(el("span", "action-cost-value",
            cost.value === null ? t("evidence.noFigure") : `${formatNumber(cost.value)}${cost.unit === null ? "" : ` ${cost.unit}`}`));
          line.append(cost.assumed ? chip("ASSUMED", "warn") : chip("SOURCED", "good"));
          if (cost.source !== null) line.append(el("span", "action-cost-source", cost.source));
          costs.append(line);
        }
      }
      card.append(costs);

      if (row.fromCallIDs.length > 0) {
        const calls = el("div", "action-calls");
        calls.append(label("from"));
        for (const callID of row.fromCallIDs) {
          const link = el("button", "action-link", callID) as HTMLButtonElement;
          link.type = "button";
          link.addEventListener("click", () => context.bus.publish({ kind: "call", callID }, context.instanceID));
          calls.append(link);
        }
        card.append(calls);
      }
      rows.append(card);
    }
    results.append(rows);

    if (preference.unranked.length > 0) {
      const left = el("div", "action-unranked");
      left.append(label("not ranked here"));
      for (const entry of preference.unranked) {
        left.append(el("p", "action-unknown", `${entry.row.label}: ${entry.because}.`));
      }
      results.append(left);
    }
  }

  /* ----------------------------------------------------------------------------------- the head */

  const head = el("div", "action-head");
  head.append(el("h4", "action-heading", t("evidence.commitAcquireWithdraw")));
  head.append(el(
    "p",
    "action-basis",
    table.basis === null
      // A number whose method is off screen is a number a reader takes for a different one.
      ? t("evidence.howTheseUtilitiesWereProduced")
      : t("evidence.utilitiesProducedBy", { basis: table.basis }),
  ));
  head.append(el(
    "p",
    "action-note",
    t("evidence.theseAreConditionalFiguresEvery") +
    t("evidence.isAValuationOfThis"),
  ));
  root.append(head);

  /* -------------------------------------------------------------------------------- the scenario */

  const scenario = el("div", "action-scenario");
  const readout = el("span", "action-readout");
  if (parameter === null) {
    /*
     * A disabled control that says why, on the same line.
     *
     * Rendering the slider and letting it do nothing would be worse; rendering nothing would leave a
     * reader looking for the adjustment the acceptance row promises. So the control is here, plainly
     * unusable, with the reason next to it.
     */
    const dead = el("input", "action-slider") as HTMLInputElement;
    dead.type = "range";
    dead.disabled = true;
    dead.setAttribute("aria-label", t("evidence.scenarioParameter"));
    scenario.append(dead);
    scenario.append(el("span", "action-unknown",
      t("evidence.thisComparisonDeclaresNoAdjustable") +
      t("evidence.theFiguresBelowStandAt")));
  } else {
    const slider = el("input", "action-slider") as HTMLInputElement;
    slider.type = "range";
    slider.min = String(parameter.min);
    slider.max = String(parameter.max);
    slider.step = String(parameter.step);
    slider.value = String(at);
    slider.setAttribute("aria-label", `${parameter.name}${parameter.unit === null ? "" : t("evidence.in", { unit: parameter.unit })}`);
    say = (): void => {
      readout.textContent =
        `${parameter.name} ${formatNumber(at)}${parameter.unit === null ? "" : ` ${parameter.unit}`}` +
        `${at === parameter.value ? t("evidence.theValueTheUtilitiesWere") : ""}`;
    };
    slider.addEventListener("input", () => {
      at = Number(slider.value);
      context.setParams({ ...context.params, at });
      say();
      // Only the results repaint. Rebuilding the slider under the reader's finger loses the drag.
      paint();
    });
    scenario.append(slider, readout);
    say();

    const reset = el("button", "action-reset", t("evidence.backToTheComputedValue")) as HTMLButtonElement;
    reset.type = "button";
    reset.addEventListener("click", () => {
      at = parameter.value;
      slider.value = String(at);
      context.setParams({ ...context.params, at });
      say();
      paint();
    });
    scenario.append(reset);
    scenario.append(el(
      "p",
      "action-note",
      parameter.because === null
        ? t("evidence.nothingRecordsWhatCoversOr", { name: parameter.name })
        : parameter.because,
    ));
  }
  root.append(scenario);

  /* ------------------------------------------------------------------------------- the threshold */

  const thresholds = el("div", "action-thresholds");
  thresholds.append(label("switch threshold"));
  if (!scan.scanned) {
    thresholds.append(el("p", "action-unknown", scan.because ?? t("evidence.noScanWasPossible")));
  } else if (scan.crossings.length === 0) {
    // Said, not drawn. A threshold that is not there must not appear as a mark on a scale.
    thresholds.append(el("p", "action-nothreshold", scan.because ?? t("evidence.noSwitchWasFoundIn")));
  } else {
    for (const crossing of scan.crossings) {
      const line = el("div", "action-threshold");
      line.append(el("span", "action-threshold-at",
        `${formatNumber(crossing.at)}${parameter?.unit === null || parameter === null ? "" : ` ${parameter.unit}`}`));
      line.append(el("span", "action-threshold-what", `${crossing.from} → ${crossing.to}`));
      if (parameter !== null) {
        const jump = el("button", "action-jump", t("evidence.goThere")) as HTMLButtonElement;
        jump.type = "button";
        jump.addEventListener("click", () => {
          at = crossing.at;
          const slider = root.querySelector<HTMLInputElement>(".action-slider");
          if (slider) slider.value = String(at);
          context.setParams({ ...context.params, at });
          say();
          paint();
        });
        line.append(jump);
      }
      thresholds.append(line);
    }
  }
  if (scan.excluded.length > 0) {
    // Which actions the scan could not include. A threshold computed over a subset is not the
    // threshold, and the reader has to be able to see the subset.
    const missed = el("div", "action-excluded");
    missed.append(label("left out of the scan"));
    for (const line of scan.excluded) missed.append(el("p", "action-unknown", line));
    thresholds.append(missed);
  }
  root.append(thresholds);

  root.append(results);
  paint();

  return {
    subtitle: () => {
      const preference = preferredAt(table, at);
      const where = parameter === null
        ? ""
        : ` at ${formatNumber(at)}${parameter.unit === null ? "" : ` ${parameter.unit}`}`;
      if (preference.row === null) return `nothing ranked${where}`;
      // A tie in the title bar too. The strip is where a reader glances, and a lead that is not there
      // is exactly the thing a glance would carry away.
      return `${preference.row.label}${preference.tied.length > 0 ? " (tied)" : ""}${where}`;
    },
    compact: () => {
      const preference = preferredAt(table, at);
      const preferred = preference.row;
      /*
       * Every crossing the preferred action takes part in, and whether the scan covered it at all.
       *
       * Only `crossings[0]` was checked. With A→B at 80 and B→C at 90, viewed at 100, C is preferred and
       * takes part in the switch at 90 — and the line said "C preferred, with no switch in the declared
       * range that changes it", because the first crossing did not involve it. And an action the scan
       * excluded (infeasible, no utility, no declared sensitivity) was told it had "no switch", a result
       * about a projection that was never made for it.
       */
      const excluded = preferred !== null && scan.excluded.some((line) => line.startsWith(`${preferred.label}:`));
      const involving = preferred === null
        ? []
        : scan.crossings.filter((c) => c.from === preferred.label || c.to === preferred.label);
      const tail = preferred === null ? ""
        : excluded ? ", which the threshold scan does not cover"
        : involving.length === 0 ? ", with no switch in the declared range that changes it"
        : `, switching at ${involving.map((c) => formatNumber(c.at)).join(" and ")}`;
      return (
        `${count(table.rows.length, "action")} compared; ` +
        `${preferred === null ? "none preferred" : `${preferred.label} preferred`}${tail}.`
      );
    },
    react: (selection) => {
      // Highlight in place. Repainting here would drop the slider the reader is holding.
      if (selection === null || selection.kind !== "call") return;
      selected = table.rows.find((row) => row.fromCallIDs.includes(selection.callID))?.actionID ?? null;
      for (const card of root.querySelectorAll<HTMLElement>(".action-row")) {
        if (card.dataset["actionId"] === selected) card.dataset["active"] = "true";
        else delete card.dataset["active"];
      }
    },
  };
}

/**
 * The panel, as the dock sees it.
 *
 * `expresses: ["call"]` because every utility here should be traceable to the execution that produced
 * it — selecting that call anywhere in the workbench brings the action it fed into forward.
 */
export const actionComparisonPanel: PanelDefinition = {
  type: "action-comparison",
  get name() {
    return "Action comparison";
  },
  minWidth: 340,
  minHeight: 260,
  expresses: ["call"],
  mount(body, context) {
    const run = context.run as unknown as Record<string, unknown> | null;
    const supplied = context.params["actionTable"] ?? run?.["actionTable"] ?? run?.["action_table"];
    return mountActionComparison(body, readActionTable(supplied), context);
  },
};
