import { scientificDraft, type ScientificDraft } from "./scientific-draft.js";
import { chip, element, errorState, label, listOf, textOf, type PanelContext, type PanelDefinition } from "./panel-frame.js";
import { peakOf } from "./extent.js";
import { numberOrNull, numbersIn } from "./read-number.js";
import { t } from "./i18n.js";

/**
 * Fitting a model to observations, and showing how much of the answer the data actually determined.
 *
 * The specification asks for residuals, posterior correlations, and *failed controls shown rather
 * than dropped*. That last clause is the one that decides what this panel looks like: a fit reports
 * four things most workflows discard, and each of them is the reason somebody should not use the
 * number beside it.
 *
 * - **A fit that is too good** for the stated noise. Most tools warn on a poor fit only, so an
 *   overfitted model or an overstated uncertainty sails through as a success.
 * - **Where each number came from.** The model resolution separates "the data says 0.3" from "the
 *   data says nothing and the regularisation says 0.3", and those are indistinguishable in the
 *   parameter vector alone.
 * - **Parameters the data cannot separate.** Their combination is determined and they individually
 *   are not, so quoting either on its own is quoting a number the observations did not fix.
 * - **Damping, named as an assumption.** It pulls the answer toward zero, which is a statement about
 *   the world rather than a numerical detail.
 */

export interface Fit {
  parameters: number[];
  uncertainty: number[];
  chiSquared: number;
  degreesOfFreedom: number;
  reduced: number | null;
  resolution: number[];
  unconstrained: number[];
  tradeoffs: { a: number; b: number; correlation: number }[];
  damping: { lambda: number; because: string } | null;
  says: string;
}

export interface Assimilated {
  state: { value: number; sigma: number };
  innovation: number;
  gain: number;
  consistent: boolean;
  because: string;
}

/*
 * The two replies, read once into shapes where every absence is explicit.
 *
 * The render read raw fields, and an omitted field did one of three wrong things depending on where it
 * landed. A missing `uncertainty` or `resolution` array threw on `fit.uncertainty[n]` after the answer
 * had begun rendering, and the catch replaced a good fit with "The fit could not be run". A missing
 * `consistent` rendered a red INCONSISTENT, because `undefined` is falsy — a verdict against the data
 * that nothing in the reply made. A missing `gain` printed "gain NaN%". Guarding each read where it
 * happened is what kept producing the next one, so the reply is read here and the render reads this.
 */
const numberOrNothing = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const numbers = (v: unknown): (number | null)[] => (Array.isArray(v) ? v.map(numberOrNothing) : []);

/** A fit as the render may read it: the per-parameter arrays can hold a gap where the reply did. */
export type FitRead = Omit<Fit, "parameters" | "uncertainty" | "resolution"> & {
  /**
   * A gap where the reply had no number, kept in place. It was `NaN`, which is a number: the render
   * printed "p1 NaN ± 3.00 50% FROM THE DATA" and computed residuals from it. And filtering the gaps out
   * would renumber every parameter after one — p2's value printed under the name p1.
   */
  parameters: (number | null)[];
  uncertainty: (number | null)[];
  resolution: (number | null)[];
  /** Trade-offs the reply sent without saying which two parameters they relate, counted rather than printed. */
  unreadableTradeoffs: number;
};

const parameterIndex = (v: unknown): number | null => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : null);

export function readFit(raw: Fit): FitRead {
  const r = raw as unknown as Record<string, unknown>;
  return {
    ...raw,
    parameters: numbers(r["parameters"]),
    uncertainty: numbers(r["uncertainty"]),
    resolution: numbers(r["resolution"]),
    unconstrained: Array.isArray(r["unconstrained"]) ? (r["unconstrained"] as unknown[]).filter((v): v is number => typeof v === "number") : [],
    // Both parameters and the correlation, or it is not a trade-off anyone can read: a missing `a`
    // printed "pundefined and p1 move together".
    ...(() => {
      const listed = Array.isArray(r["tradeoffs"]) ? (r["tradeoffs"] as unknown[]) : [];
      const tradeoffs = listed.flatMap((entry) => {
        const pair = (typeof entry === "object" && entry !== null ? entry : {}) as Record<string, unknown>;
        const a = parameterIndex(pair["a"]);
        const b = parameterIndex(pair["b"]);
        const correlation = numberOrNothing(pair["correlation"]);
        return a !== null && b !== null && correlation !== null ? [{ a, b, correlation }] : [];
      });
      return { tradeoffs, unreadableTradeoffs: listed.length - tradeoffs.length };
    })(),
    reduced: numberOrNothing(r["reduced"]),
    says: typeof r["says"] === "string" ? (r["says"] as string) : "The reply carried no summary.",
  };
}

export interface AssimilatedRead {
  state: { value: number; sigma: number } | null;
  innovation: number | null;
  gain: number | null;
  /** `null` when the reply does not say — which is not the same as saying it is inconsistent. */
  consistent: boolean | null;
  because: string;
}

export function readAssimilated(raw: unknown): AssimilatedRead {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const s = r["state"];
  const value = typeof s === "object" && s !== null ? numberOrNothing((s as Record<string, unknown>)["value"]) : null;
  const sigma = typeof s === "object" && s !== null ? numberOrNothing((s as Record<string, unknown>)["sigma"]) : null;
  return {
    state: value !== null && sigma !== null ? { value, sigma } : null,
    innovation: numberOrNothing(r["innovation"]),
    gain: numberOrNothing(r["gain"]),
    consistent: typeof r["consistent"] === "boolean" ? (r["consistent"] as boolean) : null,
    because: typeof r["because"] === "string" ? (r["because"] as string) : "The reply carried no reason.",
  };
}

export interface InversionDraft {
  rows: Row[]; priorValue: string; priorSigma: string; obsValue: string; obsSigma: string;
}

export interface InversionOptions {
  initialDraft?: ScientificDraft<InversionDraft>;
  fit?(body: {
    parameters: number;
    observations: { id: string; value: number; sigma: number; sensitivity: number[] }[];
  }): Promise<Fit | { code: string; message: string }>;
  /**
   * Fold one new observation into an estimate that already exists.
   *
   * The other mode fits everything at once; this is the sequential question — a measurement arrives
   * and the estimate moves. What it reports beyond the new value is the part usually dropped: how
   * much of the difference was taken and why, and whether the two were consistent at all. An
   * observation that disagrees with the prior by far more than either uncertainty allows is a finding
   * about one of them, and an update that quietly absorbs it is how a bad sensor rewrites a model.
   */
  assimilate?(body: {
    prior: { value: number; sigma: number };
    observation: { value: number; sigma: number };
  }): Promise<Assimilated | { code: string; message: string }>;
}

export interface Row { value: string; sigma: string; sensitivity: string }

/** Two parameters seen only as a sum — the ill-posed case, so the panel opens on what it is for. */
const DEFAULT: Row[] = [
  { value: "10.0", sigma: "0.1", sensitivity: "1, 1" },
  { value: "10.1", sigma: "0.1", sensitivity: "1, 1" },
  { value: "9.9", sigma: "0.1", sensitivity: "1, 1" },
];

function field(placeholder: string, value: string, basis: string): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = placeholder;
  // `label()` renders a span, not a <label for>, so nothing here would name this control to a screen
  // reader — and a placeholder is not an accessible name: it is gone the moment somebody types.
  input.setAttribute("aria-label", placeholder);
  input.value = value;
  input.style.flex = `1 1 ${basis}`;
  input.style.minWidth = "3.5rem";
  input.style.width = "auto";
  return input;
}

/*
 * Sensitivities are read through `numbersIn`, which does not manufacture a zero.
 *
 * The old split produced an empty token for any leading or trailing separator and `Number("")` is 0,
 * so a trailing comma in one row's sensitivities added a phantom parameter the user could not see.
 * Because "+ another observation" copies row 0's text, the typo propagated — and a column of zeros
 * is not rejected by the fit: it is unconstrained, so the damping supplies it and quietly pulls the
 * other parameters with it.
 */

interface Observed { id: string; value: number; sigma: number; sensitivity: number[] }

/**
 * Observed against what the fitted model predicts, in units of the stated uncertainty.
 *
 * The specification asks to "see observed versus simulated data", and standardised is the form that
 * answers it: a residual of 40 means nothing until you know whether sigma was 1 or 100, and dividing
 * by it puts every observation on one axis where the bands are the claim. Inside ±1 is what the
 * stated noise predicts, beyond ±2 is a point the model does not explain — and a plot that hugs the
 * centre line far too tightly is the overfit this panel's verdict already names, now visible.
 *
 * Drawn rather than listed because the shape is the diagnostic: a trend across the index says the
 * model is missing a term, and a single spike says one reading is wrong. Neither is legible in a
 * column of numbers.
 */
function drawResiduals(canvas: HTMLCanvasElement, standardised: number[]): void {
  const context = canvas.getContext("2d");
  if (context === null) return;
  // A canvas ignores `var(--x)` and silently keeps the previous style, which on a fresh context is
  // black; the colours are resolved off the stylesheet here instead.
  const style = getComputedStyle(canvas);
  /*
   * The names this stylesheet actually defines, checked in the running page rather than assumed.
   *
   * `--text-1` and `--line-2` are defined nowhere: every use of them resolved to its fallback, so a
   * hard-coded near-black was doing all the work and none of it followed the theme. `--ink` and
   * `--line` are the real ones, and `--support-between` is shared with the support legend on purpose
   * — the two panels mean the same thing by that colour.
   */
  const ink = style.getPropertyValue("--ink").trim() || "#15201c";
  const faint = style.getPropertyValue("--line").trim() || "rgba(0,0,0,0.18)";
  const warn = style.getPropertyValue("--support-between").trim() || "#b8860b";
  const box = canvas.getBoundingClientRect();
  if (box.width < 1 || box.height < 1) return;
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(box.width * scale));
  canvas.height = Math.max(1, Math.round(box.height * scale));
  context.clearRect(0, 0, canvas.width, canvas.height);

  // Fixed at ±3σ unless something exceeds it, so two fits are comparable and an outlier is not
  // rescaled into looking ordinary.
  /*
   * A single NaN would make `reach` NaN and blank the whole plot silently.
   *
   * It cannot arrive from the guarded path above, but the guard costs one `filter` and the
   * alternative is a picture that vanishes with nothing said.
   */
  const finite = standardised.filter((r) => Number.isFinite(r));
  const reach = Math.max(3, (peakOf(finite) ?? 0) * 1.1);
  const mid = canvas.height / 2;
  const at = (r: number): number => mid - (r / reach) * (mid - 2);

  /*
   * The calm band is filled; the alarming one is a pair of lines.
   *
   * Filling ±2 with the warning colour painted two thirds of the plot in it, so the region where a
   * residual is *expected* to fall read as a warning. Only what falls outside should draw the eye, so
   * ±1 is a quiet wash, ±2 is marked with rules, and a point past ±2 takes the colour itself.
   */
  context.fillStyle = faint;
  context.fillRect(0, at(1), canvas.width, Math.max(1, at(-1) - at(1)));
  context.fillStyle = warn;
  for (const band of [2, -2]) context.fillRect(0, at(band), canvas.width, Math.max(1, scale));
  context.fillStyle = faint;
  context.fillRect(0, mid - 0.5 * scale, canvas.width, Math.max(1, scale));

  const step = canvas.width / Math.max(1, standardised.length);
  for (const [n, r] of standardised.entries()) {
    const x = step * (n + 0.5);
    const clamped = Math.max(-reach, Math.min(reach, r));
    const y = at(clamped);
    context.fillStyle = Math.abs(r) > 2 ? warn : ink;
    // A stem to the centre line, so a run of same-signed residuals — a missing term in the model —
    // reads as a block rather than as scattered dots.
    context.fillRect(x - 1.5 * scale, Math.min(y, mid), 3 * scale, Math.max(2, Math.abs(y - mid)));
    context.beginPath();
    context.arc(x, y, 2.5 * scale, 0, Math.PI * 2);
    context.fill();
  }
}

export function mountInversion(
  body: HTMLElement,
  options: InversionOptions,
  _context: PanelContext,
): { subtitle(): string; destroy(): void } {
  const stage = element("div", "wb-stage inv");
  body.append(stage);
  let subtitle = "no fit";

  if (options.fit === undefined) {
    stage.append(element("p", "inv-why",
      t("geoscience.thisGatewayCannotFitA")));
    return { subtitle: () => subtitle, destroy: () => stage.remove() };
  }

  let mode: "fit" | "assimilate" = "fit";
  /** What was actually sent, kept so the returned parameters can be put back through it. */
  let sent: Observed[] = [];
  /*
   * The latest ask wins, and here that matters more than anywhere else in the workbench.
   *
   * Every other panel's stale reply replaces a caption. This one computes residuals as the sent
   * observations minus the returned parameters, and `sent` is overwritten on each submit — so a slow
   * first reply landing after a second one plotted the *new* observations against the *old* fit. The
   * picture this panel calls "the one thing a parameter vector cannot show" was then two different
   * fits subtracted from each other, with nothing on screen to say so.
   */
  let turn = 0;
  const rows: Row[] = DEFAULT.map((r) => ({ ...r }));
  const editor = element("div", "inv-rows");
  const answer = element("div", "inv-answer");

  // The sequential case, opening on an observation that disagrees with the prior but not absurdly.
  const priorValue = field(t("geoscience.priorValue"), "2400", "4rem");
  const priorSigma = field(t("geoscience.required"), "100", "4rem");
  const obsValue = field(t("geoscience.observed"), "2550", "4rem");
  const obsSigma = field(t("geoscience.required"), "25", "4rem");
  const priorLine = element("div", "inv-row");
  priorLine.append(priorValue, priorSigma);
  const obsLine = element("div", "inv-row");
  obsLine.append(obsValue, obsSigma);
  const seqBlock = element("div", "inv-seq");
  seqBlock.append(label("the estimate you already have"), priorLine,
    label("the measurement that just arrived"), obsLine);
  seqBlock.hidden = true;

  const paint = (): void => {
    editor.replaceChildren();
    for (const [n, row] of rows.entries()) {
      const line = element("div", "inv-row");
      const value = field(t("geoscience.value"), row.value, "4rem");
      // Required, and the reason is on the placeholder: without it nothing can be weighted against
      // anything, and treating every reading as equally trustworthy is what makes an outlier decide.
      const sigma = field(t("geoscience.required"), row.sigma, "4rem");
      const sensitivity = field(t("geoscience.sensitivityEG11"), row.sensitivity, "7rem");
      value.addEventListener("input", () => { rows[n]!.value = value.value; });
      sigma.addEventListener("input", () => { rows[n]!.sigma = sigma.value; });
      sensitivity.addEventListener("input", () => { rows[n]!.sensitivity = sensitivity.value; });
      line.append(value, sigma, sensitivity);
      editor.append(line);
    }
  };

  const add = element("button", "inv-add", t("geoscience.anotherObservation"));
  add.setAttribute("type", "button");
  add.addEventListener("click", () => {
    draft.edited();
    rows.push({ value: "", sigma: "", sensitivity: rows[0]?.sensitivity ?? "1" });
    paint();
  });

  const run = element("button", "inv-go", t("geoscience.fit"));
  run.setAttribute("type", "submit");

  const fitTab = element("button", "inv-mode on", t("geoscience.fitAllAtOnce"));
  const seqTab = element("button", "inv-mode", t("geoscience.foldInOneMeasurement"));
  for (const tab of [fitTab, seqTab]) tab.setAttribute("type", "button");
  const fitBlock = element("div", "inv-fit");
  const modes = element("div", "inv-modes");
  const choose = (next: "fit" | "assimilate"): void => {
    mode = next;
    fitTab.className = next === "fit" ? "inv-mode on" : "inv-mode";
    seqTab.className = next === "assimilate" ? "inv-mode on" : "inv-mode";
    fitBlock.hidden = next !== "fit";
    seqBlock.hidden = next !== "assimilate";
    // In the accessibility tree too, not only in the tint.
    fitTab.setAttribute("aria-pressed", String(next === "fit"));
    seqTab.setAttribute("aria-pressed", String(next === "assimilate"));
    run.textContent = next === "fit" ? t("geoscience.fit") : t("geoscience.foldItIn");
  };
  fitTab.addEventListener("click", () => choose("fit"));
  seqTab.addEventListener("click", () => choose("assimilate"));
  modes.append(fitTab, seqTab);

  const form = element("form", "inv-form");
  fitBlock.append(label("observations: value, its uncertainty, and how each parameter contributes"),
    editor, add);
  form.append(modes, fitBlock, seqBlock, run);
  const draft = scientificDraft<InversionDraft>(form, {
    exampleName: "fit and sequential update example",
    read: () => ({ rows, priorValue: priorValue.value, priorSigma: priorSigma.value,
      obsValue: obsValue.value, obsSigma: obsSigma.value }),
    replace: (values) => {
      ++turn; answer.replaceChildren(); sent = []; subtitle = "draft inputs";
      rows.splice(0, rows.length, ...values.rows);
      priorValue.value = values.priorValue; priorSigma.value = values.priorSigma;
      obsValue.value = values.obsValue; obsSigma.value = values.obsSigma; paint();
    },
    empty: () => ({ rows: [{ value: "", sigma: "", sensitivity: "" }],
      priorValue: "", priorSigma: "", obsValue: "", obsSigma: "" }),
    ...(options.initialDraft === undefined ? {} : { initial: options.initialDraft }),
  });
  stage.append(draft.element, form, draft.receipt, answer);
  paint();
  if (options.assimilate === undefined) modes.hidden = true;

  const show = (fit: FitRead): void => {
    answer.replaceChildren();
    /*
     * The verdict first, and both directions of it.
     *
     * A fit far outside the stated noise and a fit suspiciously *inside* it are both findings; only
     * the first is usually reported, so an overfitted model reads as a success.
     */
    /*
     * An absent key is not a number, and `=== null` does not catch it.
     *
     * A reply that simply omits `reduced` rendered CONSISTENT — asserting the fit agrees with a noise
     * level the reply never mentioned — while the same reply with an explicit `reduced: null`
     * correctly said UNTESTABLE. Two ways of saying the same thing, given opposite verdicts.
     */
    const reduced = typeof fit.reduced === "number" && Number.isFinite(fit.reduced) ? fit.reduced : null;
    const verdict = reduced === null ? "UNTESTABLE"
      : reduced > 3 ? "POOR FIT"
      : reduced < 0.3 ? "TOO GOOD"
      : "CONSISTENT";
    answer.append(chip(verdict, verdict === "CONSISTENT" ? "good" : verdict === "POOR FIT" ? "bad" : "warn"));
    answer.append(element("p", "inv-why", fit.says));

    const unconstrained = listOf(fit.unconstrained).items.filter((v): v is number => typeof v === "number");
    const tradeoffs = fit.tradeoffs;
    for (const [n, value] of fit.parameters.entries()) {
      const line = element("div", "inv-param");
      line.append(element("span", "inv-pname", `p${n}`));
      if (value === null) {
        // Under its own index, so the parameters after it keep their names.
        line.append(element("span", "inv-pval", t("geoscience.notReturnedByTheFit")));
        line.append(chip("NO VALUE", "bad"));
        answer.append(line);
        continue;
      }
      /*
       * An uncertainty the fit did not report is said to be missing, not printed as zero.
       *
       * `?? 0` rendered such a parameter as "10.000 ± 0.00" — perfectly determined — in the one panel
       * whose whole argument is that a substituted zero is a lie.
       */
      const sigma = fit.uncertainty[n];
      line.append(element("span", "inv-pval",
        typeof sigma === "number" && Number.isFinite(sigma)
          ? `${value.toPrecision(5)} ± ${sigma.toPrecision(3)}`
          : t("geoscience.noUncertaintyReported", { toPrecision: value.toPrecision(5) })));
      // Absent is not zero here either: `?? 0` reported a parameter the fit said nothing about as
      // nought per cent from the data, which is a measurement rather than a silence.
      const reported = fit.resolution[n];
      const resolution = typeof reported === "number" && Number.isFinite(reported) ? reported : null;
      // The number that says whether this is a measurement or the damping's assumption wearing one.
      line.append(chip(
        unconstrained.includes(n) ? "INVISIBLE TO THE DATA"
          : resolution === null ? "RESOLUTION NOT REPORTED"
          : `${Math.round(resolution * 100)}% FROM THE DATA`,
        unconstrained.includes(n) ? "bad"
          : resolution === null ? "plain"
          : resolution > 0.5 + 1e-9 ? "good" : "warn",
      ));
      answer.append(line);
    }

    for (const pair of tradeoffs) {
      answer.append(element("p", "inv-trade",
        t("geoscience.pAndPMoveTogether", { a: pair.a, b: pair.b, toFixed: pair.correlation.toFixed(2) }) +
        t("geoscience.combinationIsDeterminedAndThey")));
    }
    if (fit.unreadableTradeoffs > 0) {
      answer.append(element("p", "inv-trade",
        t("geoscience.cameWithout", { value: fit.unreadableTradeoffs === 1 ? t("geoscience.oneTradeOff") : t("geoscience.tradeOffs", { unreadableTradeoffs: fit.unreadableTradeoffs }) }) +
        t("geoscience.theTwoParametersAndCorrelation") +
        (fit.unreadableTradeoffs === 1 ? t("geoscience.isNotShown") : t("geoscience.areNotShown"))));
    }
    /*
     * Present, not merely non-null.
     *
     * `!== null` passes on an *omitted* key and then throws reading `.because` — the same
     * absent-versus-empty distinction this file handles per-element for the uncertainties thirty rows
     * above, applied to an object instead of a number.
     */
    const dampingWhy = typeof fit.damping === "object" && fit.damping !== null
      ? textOf((fit.damping as { because?: unknown }).because) : null;
    if (dampingWhy !== null) answer.append(element("p", "inv-damp", dampingWhy));

    /*
     * The residuals, which are the one thing a parameter vector cannot show.
     *
     * Computed here from what was sent and what came back rather than asked for, because the forward
     * model is linear and stated in the request: the prediction is the sensitivity row dotted with
     * the fitted parameters, and nothing else is needed. A reduced chi-squared of 1.0 is reported by
     * a model that fits every point moderately and by one that fits half perfectly and half not at
     * all; those are different situations and only this tells them apart.
     */
    /*
     * Drawn only where every observation can actually be put back through the fit.
     *
     * `fit.parameters[i] ?? 0` treated a parameter the fit did not return as contributing nothing, so
     * a daemon that collapsed an ill-posed pair to one parameter produced a textbook healthy plot —
     * "3 of 3 within ±1" — for a model that silently dropped a term. And a `±` of zero divided into a
     * residual of exactly 0, drawing a dot on the centre line and counting it as agreement, under a
     * sentence about uncertainties that were never used. Both are the substituted zero this file
     * removes from the parameter line thirty lines above, arriving in the picture instead.
     */
    const returned = fit.parameters.filter((v): v is number => v !== null);
    const parameters = fit.parameters.length === returned.length ? returned : null;
    const widthsAgree = sent.every((o) => o.sensitivity.length === fit.parameters.length);
    const sigmasUsable = sent.every((o) => o.sigma > 0);
    if (sent.length > 0 && parameters !== null && parameters.length > 0 && widthsAgree && sigmasUsable) {
      const standardised = sent.map((o) => {
        const predicted = o.sensitivity.reduce((sum, s, i) => sum + s * parameters[i]!, 0);
        return (o.value - predicted) / o.sigma;
      });
      const beyondTwo = standardised.filter((r) => Math.abs(r) > 2).length;
      const within = standardised.filter((r) => Math.abs(r) <= 1).length;
      answer.append(element("p", "inv-resid-head", t("geoscience.observedPredictedInUnitsOf")));
      const residCanvas = document.createElement("canvas");
      residCanvas.className = "inv-resid";
      residCanvas.setAttribute("role", "img");
      residCanvas.setAttribute("aria-label",
        t("geoscience.residualsWithinOneSigmaBeyond", { length: sent.length, within, beyondTwo }));
      answer.append(residCanvas);
      // After append, so the canvas has a box to size from.
      drawResiduals(residCanvas, standardised);
      answer.append(element("p", "inv-why",
        t("geoscience.ofWithin1Beyond2", { within, length: sent.length, beyondTwo }) +
        (beyondTwo > 0
          ? t("geoscience.aPointOutside2Is") +
            t("geoscience.eitherTheReadingIsWrong")
          : within === sent.length && sent.length > 2
            ? t("geoscience.everyPointInside1Is") +
              t("geoscience.isAReasonToDoubt")
            : t("geoscience.aSpreadOfAboutThis"))));
    }
    if (sent.length > 0 && parameters === null) {
      const missing = fit.parameters.flatMap((v, n) => (v === null ? [`p${n}`] : []));
      answer.append(element("p", "inv-why",
        t("geoscience.noResidualsTheFitDid", { join: missing.join(", ") }) +
        t("geoscience.theModelWouldNeedA") +
        t("geoscience.assumptionThatMakesADropped")));
    }
    if (sent.length > 0 && parameters !== null && parameters.length > 0 && !(widthsAgree && sigmasUsable)) {
      answer.append(element("p", "inv-why",
        !widthsAgree
          ? t("geoscience.noResidualsTheFitReturned", { length: parameters.length }) +
            (parameters.length === 1 ? t("geoscience.andTheObservationsDescribe") : t("geoscience.sAndTheObservationsDescribe")) +
            t("geoscience.puttingThemBackThroughThe", { value: sent[0]?.sensitivity.length ?? 0 }) +
            t("geoscience.theFitDidNotReport") +
            t("geoscience.aDroppedParameterLookLike")
          : t("geoscience.noResidualsAtLeastOne") +
            t("geoscience.dividingByItWouldDraw") +
            t("geoscience.flipTheSignOfIts")));
    }
    subtitle = verdict.toLowerCase();
  };

  form.addEventListener("submit", (event) => {
    event.preventDefault();

    // Before every refusal below, so a reply in flight cannot replace one of them.
    const mine = ++turn;

    if (mode === "assimilate") {
      // `Number("")` is 0 and 0 is finite, so the old guard passed on an empty box and sent a
      // fabricated `0 ± 0` — which the daemon refused, and which this panel then displayed under
      // CANNOT FOLD IN, reporting a blank text box as a fact about the measurement.
      const read = [priorValue, priorSigma, obsValue, obsSigma].map((f) => numberOrNull(f.value));
      /*
       * The same refusal the fit makes, which this branch never got.
       *
       * It checked only for null, so a `±` of zero or a negative one went to the daemon and came back
       * as `2550.00 ± 0.00` — a fabricated exact estimate presented as an inference — under a gain of
       * 100%. The fit path beside it already refuses this, with a comment about weighting an
       * observation infinitely.
       */
      const sigmasBad = [read[1], read[3]].some((s) => typeof s === "number" && s <= 0);
      if (sigmasBad) {
        answer.replaceChildren(chip("UNCERTAINTY NOT USABLE", "bad"), element("p", "inv-why",
          t("geoscience.bothUncertaintiesMustBeGreater") +
          t("geoscience.resultIsTheOtherValue") +
          t("geoscience.backwards")));
        subtitle = "uncertainty not usable";
        return;
      }
      /*
       * Two different answers, told apart.
       *
       * A gateway with no route and a reader who left a box blank were one branch with one message
       * and no subtitle, so the title bar kept the previous run's "consistent" over a body saying
       * nothing had been folded in — the same defect as the `.catch` below, in its sibling.
       */
      if (options.assimilate === undefined) {
        answer.replaceChildren(chip("NO ROUTE", "warn"), element("p", "inv-why",
          t("geoscience.thisGatewayCannotFoldOne") +
          t("geoscience.wouldMoveThatIsA")));
        subtitle = "cannot fold in here";
        return;
      }
      if (read.some((n) => n === null)) {
        answer.replaceChildren(chip("INCOMPLETE", "bad"), element("p", "inv-why",
          t("geoscience.bothThePriorAndThe") +
          t("geoscience.uncertaintiesNothingDecidesHowMuch") +
          t("geoscience.preferenceRatherThanAnInference")));
        subtitle = "incomplete";
        return;
      }
      sent = [];
      answer.replaceChildren(element("p", "inv-why", t("geoscience.folding")));
      subtitle = "folding…";
      draft.submitted();
      void options.assimilate({
        prior: { value: read[0]!, sigma: read[1]! },
        observation: { value: read[2]!, sigma: read[3]! },
      })
        .then((reply) => {
          if (mine !== turn) return;
          answer.replaceChildren();
          if ("code" in reply) {
            answer.append(chip("CANNOT FOLD IN", "bad"), element("p", "inv-why", reply.message));
            subtitle = "cannot fold in";
            return;
          }
          /*
           * Consistency leads, not the new number.
           *
           * An observation that disagrees with the prior by more than both uncertainties allow says
           * something is wrong with one of them, and the updated value is the least useful thing to
           * report about it. Most workflows print the new estimate and nothing else, which is how a
           * failing sensor walks a model somewhere it has no business being.
           */
          const read = readAssimilated(reply);
          answer.append(read.consistent === null
            ? chip("CONSISTENCY NOT STATED", "warn")
            : chip(read.consistent ? "CONSISTENT" : "INCONSISTENT", read.consistent ? "good" : "bad"));
          const line = element("div", "inv-param");
          line.append(
            element("span", "inv-pname", t("geoscience.estimate")),
            element("span", "inv-pval", read.state === null
              ? t("geoscience.noUpdatedEstimateWasReturned")
              : `${read.state.value.toPrecision(6)} ± ${read.state.sigma.toPrecision(3)}`));
          answer.append(line);
          answer.append(element("p", "inv-why", read.because));
          // Stated outright: the gain is the whole content of the update and it is invisible in the
          // result, which looks the same whether 5% or 95% of the difference was taken.
          /*
           * One rounding, and its complement, so the two halves sum to a hundred.
           *
           * Rounding both independently produced "13% of the difference taken and 88% of the prior
           * kept" — a sentence that asserts a complement and then contradicts itself, which is the
           * kind of thing a reader notices and stops trusting the rest of the panel over.
           */
          if (read.gain !== null) {
            const taken = Math.round(read.gain * 100);
            answer.append(element("p", "inv-trade",
              `${read.innovation === null ? t("geoscience.innovationNotReported") : t("geoscience.innovation", { toPrecision: read.innovation.toPrecision(4) })}; ` +
              t("geoscience.gainSoOfTheDifference", { taken }) +
              t("geoscience.ofThePriorWasKept", { value: 100 - taken })));
          } else {
            answer.append(element("p", "inv-trade",
              t("geoscience.theReplyDidNotSay")));
          }
          subtitle = read.consistent === null ? "consistency not stated" : read.consistent ? "consistent" : "inconsistent";
        })
        .catch(() => {
          if (mine !== turn) return;
          answer.replaceChildren(errorState(t("geoscience.thatCouldNotBeFolded"), "POST v1/inversion/assimilate" /* i18n-exempt: an identifier, the same in every language */));
          // Otherwise a second attempt that fails leaves the first one's "consistent" in the title bar
          // over a body saying nothing was folded in — and the dock shows both at once.
          subtitle = "could not be folded in";
        });
      return;
    }

    const usable = rows.flatMap((row, n) => {
      const value = numberOrNull(row.value);
      const sigma = numberOrNull(row.sigma);
      const read = numbersIn(row.sensitivity);
      // A negative uncertainty is not an uncertainty. It was passed through to the daemon as one,
      // where it weights an observation backwards.
      // `<= 0`: a zero uncertainty weights an observation infinitely, and letting it into the fit
      // produced a verdict computed from it and *then* a refusal to divide by it for the residuals.
      if (value === null || sigma === null || sigma <= 0 || read.rejected.length > 0 || read.values.length === 0) return [];
      return [{ id: `o${n}`, value, sigma, sensitivity: read.values }];
    });
    const width = usable[0]?.sensitivity.length ?? 0;
    /*
     * Every row must state the same number of sensitivities, checked here rather than at the daemon.
     *
     * The width was taken from the first usable row alone and the rows were never compared with each
     * other, so a typo in one of them came back as ILL-POSED — a verdict about the inverse problem
     * for what is a mis-typed form.
     */
    /*
     * A row somebody started and did not finish is named, not quietly dropped.
     *
     * Skipping it is right — the alternative was sending a fabricated `0 ± 0` — but doing it in
     * silence means a value the reader typed did not reach the fit and nothing said so, which is the
     * same sin one step further on.
     */
    const started = rows.filter((row) =>
      row.value.trim() !== "" || row.sigma.trim() !== "" || row.sensitivity.trim() !== "");
    const dropped = started.length - usable.length;
    const ragged = usable.filter((o) => o.sensitivity.length !== width);
    if (ragged.length > 0) {
      answer.replaceChildren(chip("ROWS DISAGREE", "bad"), element("p", "inv-why",
        (width === 1 ? t("geoscience.theFirstObservationStatesSensitivity", { width }) : t("geoscience.theFirstObservationStatesSensitivities", { width })) +
        (ragged.length === 1 ? t("geoscience.otherStateADifferentNumber", { length: ragged.length }) : t("geoscience.othersStateADifferentNumber", { length: ragged.length })) +
        t("geoscience.describesTheSameParametersSo") +
        t("geoscience.toAddOneAndThe")));
      subtitle = "rows disagree";
      return;
    }
    /*
     * Unreachable, and kept: it is what narrows `options.fit` for the call below.
     *
     * `mountInversion` returns before this form exists when `fit` is absent, so no reader can produce
     * this refusal — unlike the assimilate branch above, whose route is optional while its form is on
     * screen. Deleting it needs a non-null assertion in its place, which trades a refusal nobody sees
     * for a claim nobody checks. It is written as the answer it would be if that earlier return ever
     * moved, and the subtitle is set for the same reason.
     */
    if (options.fit === undefined) {
      answer.replaceChildren(chip("NO ROUTE", "warn"), element("p", "inv-why",
        t("geoscience.thisGatewayCannotFitParameters") +
        t("geoscience.supportsAMissingRouteNot")));
      subtitle = "cannot fit here";
      return;
    }
    if (usable.length === 0 || width === 0) {
      answer.replaceChildren(chip("INCOMPLETE", "bad"), element("p", "inv-why",
        t("geoscience.everyObservationNeedsAValue") +
        t("geoscience.withNoUncertaintyCannotBe") +
        t("geoscience.decideTheModel")));
      subtitle = "incomplete";
      return;
    }
    sent = usable;
    // The caption follows the body: leaving the last run's verdict here puts a finished
    // answer over a body saying the next one is still being computed.
    answer.replaceChildren(element("p", "inv-why", t("geoscience.fitting")));
    subtitle = "fitting…";
    const note = dropped > 0
      ? (dropped === 1 ? t("geoscience.observationHadSomethingTypedIn", { dropped }) : t("geoscience.observationsHadSomethingTypedIn", { dropped })) +
        t("geoscience.uncertaintyAndASensitivitySo")
      : null;
    draft.submitted();
    void options.fit({ parameters: width, observations: usable })
      .then((reply) => {
        if (mine !== turn) return;
        if ("code" in reply) {
          // An ill-posed problem is a well-formed answer. Showing it as an error would read as the
          // panel failing rather than the observations not determining the model.
          answer.replaceChildren(chip("ILL-POSED", "bad"), element("p", "inv-why", reply.message));
          /*
           * The dropped rows are named here too, and this is the branch where it matters most.
           *
           * The note was appended only after a successful fit, so a row that never left the browser —
           * a stray comma is enough — left two identical observations going to the daemon and the
           * reader being told the observations do not determine the model. That is a verdict about
           * the physics for what is a typo, which is the failure ROWS DISAGREE exists to prevent,
           * reached by a different door.
           */
          if (note !== null) answer.append(element("p", "inv-why", note));
          subtitle = "ill-posed";
          return;
        }
        show(readFit(reply));
        if (note !== null) answer.append(element("p", "inv-why", note));
      })
      .catch(() => {
        if (mine !== turn) return;
        answer.replaceChildren(errorState(t("geoscience.theFitCouldNotBe"), "POST v1/inversion/fit" /* i18n-exempt: an identifier, the same in every language */));
        subtitle = "could not be run";
      });
  });

  return { subtitle: () => subtitle, destroy: () => stage.remove() };
}

export const inversionPanel: PanelDefinition = {
  type: "inversion",
  get name() {
    return "Fit and resolution";
  },
  minWidth: 300,
  minHeight: 260,
  expresses: [],
  mount(body, context) {
    const options = (context.params["inversion"] ?? {}) as InversionOptions;
    return mountInversion(body, options, context);
  },
};
