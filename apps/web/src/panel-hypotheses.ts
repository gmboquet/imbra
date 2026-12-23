import { chip, element, errorState, label, listOf, textOf, type PanelContext, type PanelDefinition } from "./panel-frame.js";
import { scientificDraft, type ScientificDraft } from "./scientific-draft.js";
import { numberOrNull } from "./read-number.js";
import { t } from "./i18n.js";

/**
 * Competing explanations, held side by side, and what follows if each were true.
 *
 * The one panel here that is a *form* rather than a view over the store, and deliberately: a set of
 * hypotheses is somebody's argument about a particular question, not state the workspace holds. A
 * panel that read them from somewhere would be showing one argument forever, when the point is that
 * a case has several and they are compared rather than merged.
 *
 * Two things it exists to put on screen:
 *
 * - **The belief left over for explanations nobody listed.** A set of three posteriors summing to 1
 *   asserts that one of the three is true. Unless somebody has established that, the remainder is
 *   real and is where "we have not thought of it yet" lives — and a tidy three-bar chart destroys it.
 * - **The prediction averaged over which explanation is true**, beside what the most probable one
 *   alone predicts. On a 55/45 split between 12 and 40 those are 25 and 12, and a workflow without
 *   this reports the second.
 */

export interface HypothesisRow {
  id: string;
  statement: string;
  prior: number;
  /** What this hypothesis predicts, when the argument is about a quantity. */
  predicts: number | null;
}

export interface Posterior {
  id: string;
  statement: string;
  prior: number;
  posterior: number;
  movedBy: number;
  because: string;
}

export interface Belief {
  posteriors: Posterior[];
  remainder: number;
  exhaustive: boolean;
  damped: string[];
  says: string;
  prediction?: {
    expected: number; betweenModel: number; ifBest: number; bestID: string;
    range: [number, number]; uncovered: number; says: string;
  };
}

export interface EvidenceRow {
  id: string;
  what: string;
  /** P(evidence | hypothesis), keyed by hypothesis id. A hypothesis it says nothing about is absent. */
  likelihoods: Record<string, number>;
  /** What this shares a source with, so one observation is not counted twice. */
  sourceGroup: string;
}

export interface HypothesesDraft {
  rows: HypothesisRow[]; evidence: EvidenceRow[]; quantity: string; unit: string; exhaustive: boolean;
}

export interface HypothesesOptions {
  initialDraft?: ScientificDraft<HypothesesDraft>;
  believe?(body: {
    hypotheses: { id: string; statement: string; prior: number }[];
    evidence: unknown[];
    exhaustive: boolean;
    prediction?: { what: string; unit?: string; under: Record<string, number> };
  }): Promise<Belief | { code: string; message: string }>;
}

const DEFAULT: HypothesisRow[] = [
  { id: "structural", statement: "a four-way structural closure", prior: 0.4, predicts: 40 },
  { id: "strat", statement: "a stratigraphic pinch-out", prior: 0.35, predicts: 12 },
];

function field(placeholder: string, value: string, width: string): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = placeholder;
  // `label()` renders a span, not a <label for>, so nothing here would name this control to a screen
  // reader — and a placeholder is not an accessible name: it is gone the moment somebody types.
  input.setAttribute("aria-label", placeholder);
  input.value = value;
  input.style.flex = `1 1 ${width}`;
  input.style.minWidth = "4rem";
  input.style.width = "auto";
  return input;
}

export function mountHypotheses(
  body: HTMLElement,
  options: HypothesesOptions,
  _context: PanelContext,
): { subtitle(): string; destroy(): void } {
  const stage = element("div", "wb-stage hyp");
  body.append(stage);
  let subtitle = "no argument";

  if (options.believe === undefined) {
    stage.append(element("p", "hyp-why",
      t("evidence.thisGatewayCannotHoldCompeting") +
      t("evidence.sendWhatSomebodyWroteIn")));
    return { subtitle: () => subtitle, destroy: () => stage.remove() };
  }

  // The later ask wins. Every other form panel has this; without it a slow first reply lands second
  // and paints the posteriors for priors the reader has already corrected, with the form showing one
  // set of numbers and the bars showing another.
  let turn = 0;
  const rows: HypothesisRow[] = DEFAULT.map((r) => ({ ...r }));
  /*
   * Evidence, without which this panel could not do the one thing it is named for.
   *
   * `evidence: []` was sent on every request, so every posterior came back equal to its prior with
   * `movedBy: 1` — the bars were the priors, relabelled. A button reading "Update belief" that
   * cannot update a belief is worse than no button, because the numbers beside it look like they
   * moved for a reason.
   *
   * A likelihood left blank is *omitted* rather than sent as 1, which the contract is explicit about:
   * omitted means this observation says nothing about that hypothesis, while 1 asserts the
   * observation was certain under it and pushes every other hypothesis down.
   */
  const evidence: EvidenceRow[] = [
    { id: "e1", what: "a bright amplitude at the crest", likelihoods: { structural: 0.7, strat: 0.2 }, sourceGroup: "" },
  ];
  const evidenceEditor = element("div", "hyp-rows");
  const editor = element("div", "hyp-rows");
  const answer = element("div", "hyp-answer");
  const exhaustive = document.createElement("input");
  exhaustive.type = "checkbox";
  exhaustive.className = "hyp-tick";
  // No aria-label: the wrapping <label> supplies the name, so it matches what is on screen.
  const quantity = field(t("evidence.whatIsPredictedEG"), "net pay", "8rem");
  const unit = field(t("evidence.unit"), "m", "3rem");

  const paintEditor = (): void => {
    editor.replaceChildren();
    for (const [n, row] of rows.entries()) {
      const line = element("div", "hyp-row");
      const statement = field(t("evidence.theExplanation"), row.statement, "10rem");
      const prior = field(t("evidence.prior"), Number.isFinite(row.prior) ? String(row.prior) : "", "3rem");
      const predicts = field(t("evidence.predicts"), row.predicts === null ? "" : String(row.predicts), "3rem");
      statement.addEventListener("input", () => { rows[n]!.statement = statement.value; });
      // `Number("")` is 0, and a prior of zero asserts the explanation is impossible — which is a
      // strong claim to make on somebody's behalf because they cleared a box. NaN keeps the row
      // unusable and named below rather than silently renormalising the others around it.
      prior.addEventListener("input", () => { rows[n]!.prior = numberOrNull(prior.value) ?? Number.NaN; });
      // Blank means "this explanation predicts nothing", which is a real state. Unreadable is not the
      // same thing, and dropping it silently computed the model average over a subset of the set.
      predicts.addEventListener("input", () => {
        rows[n]!.predicts = predicts.value.trim() === "" ? null : numberOrNull(predicts.value) ?? Number.NaN;
      });
      line.append(statement, prior, predicts);
      editor.append(line);
    }
  };

  const paintEvidence = (): void => {
    evidenceEditor.replaceChildren();
    for (const [n, item] of evidence.entries()) {
      const line = element("div", "hyp-row");
      const what = field(t("evidence.whatWasObserved"), item.what, "10rem");
      what.addEventListener("input", () => { evidence[n]!.what = what.value; });
      line.append(what);
      // One likelihood box per hypothesis, labelled by it, so a reader can see which column is which
      // and leave blank the ones this observation says nothing about.
      for (const hypothesis of rows) {
        const box = field(`P(e | ${hypothesis.id})`, String(item.likelihoods[hypothesis.id] ?? ""), "5rem");
        /*
         * Blank removes the likelihood; unreadable is kept as NaN and named below.
         *
         * Deleting on both made a typo indistinguishable from a deliberate omission — and omission has
         * a specific meaning here, that this observation says nothing about that explanation. Typing a
         * decimal comma into both boxes sent `evidence: []` and the panel answered "nothing moved: no
         * observation here says anything about any of these explanations", reporting a typo as a
         * statement about the evidence.
         */
        box.addEventListener("input", () => {
          const text = box.value.trim();
          if (text === "") { delete evidence[n]!.likelihoods[hypothesis.id]; return; }
          evidence[n]!.likelihoods[hypothesis.id] = numberOrNull(text) ?? Number.NaN;
        });
        line.append(box);
      }
      const shared = field(t("evidence.sharesASourceWith"), item.sourceGroup, "7rem");
      shared.addEventListener("input", () => { evidence[n]!.sourceGroup = shared.value; });
      line.append(shared);
      evidenceEditor.append(line);
    }
  };

  const addEvidence = element("button", "hyp-add", t("evidence.anotherObservation"));
  addEvidence.setAttribute("type", "button");
  addEvidence.addEventListener("click", () => {
    draft.edited();
    evidence.push({ id: `e${evidence.length + 1}`, what: "", likelihoods: {}, sourceGroup: "" });
    paintEvidence();
  });

  const add = element("button", "hyp-add", t("evidence.anotherExplanation"));
  add.setAttribute("type", "button");
  add.addEventListener("click", () => {
    draft.edited();
    rows.push({ id: `h${rows.length + 1}`, statement: "", prior: 0.1, predicts: null });
    paintEditor();
    // The likelihood columns are named after the hypotheses, so a new hypothesis needs a new column.
    paintEvidence();
  });

  const run = element("button", "hyp-go", t("evidence.updateBelief"));
  run.setAttribute("type", "submit");
  const form = element("form", "hyp-form");
  // A <label>, as the rules and coupled panels use: the words become clickable and the accessible
  // name contains the visible text rather than a shortened paraphrase of it.
  const tickLine = element("label", "hyp-tickline");
  tickLine.append(exhaustive, element("span", "hyp-word",
    t("evidence.theseAreAllTheExplanations")));
  /*
   * The prediction inputs in their own row.
   *
   * The form is a column, so `flex: 1 1 8rem` on a child applies to the *vertical* axis: the two
   * inputs stretched to fill the panel's height and the submit button fell off the bottom. A row
   * container puts the main axis back where the basis was meant to apply.
   */
  const predictionLine = element("div", "hyp-row");
  predictionLine.append(quantity, unit);
  form.append(label("explanations, priors, and what each predicts"), editor, add,
    label("observations, and how likely each is under each explanation"), evidenceEditor, addEvidence,
    label("prediction"), predictionLine, tickLine, run);
  const draft = scientificDraft<HypothesesDraft>(form, {
    exampleName: "competing explanations example",
    read: () => ({ rows, evidence, quantity: quantity.value, unit: unit.value, exhaustive: exhaustive.checked }),
    replace: (value) => {
      ++turn; answer.replaceChildren(); subtitle = "draft inputs";
      rows.splice(0, rows.length, ...value.rows); evidence.splice(0, evidence.length, ...value.evidence);
      quantity.value = value.quantity; unit.value = value.unit; exhaustive.checked = value.exhaustive;
      paintEditor(); paintEvidence();
    },
    empty: () => ({ rows: [{ id: "h1", statement: "", prior: Number.NaN, predicts: null }],
      evidence: [{ id: "e1", what: "", likelihoods: {}, sourceGroup: "" }], quantity: "", unit: "", exhaustive: false }),
    ...(options.initialDraft === undefined ? {} : { initial: options.initialDraft }),
  });
  stage.append(draft.element, form, draft.receipt, answer);
  paintEditor();
  paintEvidence();

  const bar = (posterior: Posterior | null, remainder: number): HTMLElement => {
    const line = element("div", "hyp-bar");
    // An explanation the reply returned no posterior for is listed without a bar: a bar of zero width
    // would be a claim that belief in it went to nothing.
    if (posterior !== null && !(typeof posterior.posterior === "number" && Number.isFinite(posterior.posterior))) {
      line.append(element("span", "hyp-label", textOf(posterior.statement) ?? t("evidence.anExplanationTheReplyDid")),
        chip("POSTERIOR NOT RETURNED", "warn"));
      return line;
    }
    const share = posterior === null ? remainder : posterior.posterior;
    const fill = element("span", posterior === null ? "hyp-fill hyp-rest" : "hyp-fill");
    fill.style.width = `${Math.max(1, Math.round(share * 100))}%`;
    line.append(element("span", "hyp-label",
      posterior === null ? t("evidence.explanationsNobodyListed") : posterior.statement));
    line.append(fill, chip(`${Math.round(share * 100)}%`, posterior === null ? "warn" : "plain"));
    return line;
  };

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const mine = ++turn;
    const usable = rows.filter((r) => r.statement.trim() !== "" && Number.isFinite(r.prior));
    if (options.believe === undefined) return;
    /*
     * An explanation that cannot be sent is named, not dropped.
     *
     * A prior that will not parse took the whole hypothesis out of the request, out of the posterior
     * set and off the screen with nothing said — and the remaining priors were renormalised and
     * presented as the answer, so belief that belonged to a missing explanation was quietly
     * redistributed to the others.
     */
    const named = rows.filter((r) => r.statement.trim() !== "");
    const badLikelihoods = evidence.flatMap((item) =>
      Object.entries(item.likelihoods)
        .filter(([, value]) => !Number.isFinite(value))
        .map(([id]) => `${item.what.trim() || item.id} under ${id}`));
    if (badLikelihoods.length > 0) {
      answer.replaceChildren(chip("LIKELIHOOD NOT A NUMBER", "bad"), element("p", "hyp-why",
        t("evidence.aLikelihoodThatCannotBe", { join: badLikelihoods.join(", ") }) +
        t("evidence.saysNothingAndDroppingIt")));
      subtitle = "likelihood not a number";
      return;
    }
    const badPredicts = named.filter((r) => r.predicts !== null && !Number.isFinite(r.predicts));
    if (badPredicts.length > 0) {
      answer.replaceChildren(chip("PREDICTION NOT A NUMBER", "bad"), element("p", "hyp-why",
        `${badPredicts.map((r) => `"${r.statement.trim().slice(0, 40)}"`).join(", ")} ` +
        (badPredicts.length === 1 ? t("evidence.hasAPredictionThatCannot") : t("evidence.haveAPredictionThatCannot")) +
        (badPredicts.length === 1 ? t("evidence.itOutWouldAverageOver") : t("evidence.themOutWouldAverageOver")) +
        t("evidence.leftAndPresentTheResult")));
      subtitle = "prediction not a number";
      return;
    }
    const dropped = named.filter((r) => !Number.isFinite(r.prior));
    if (dropped.length > 0) {
      answer.replaceChildren(chip("PRIOR NOT A NUMBER", "bad"), element("p", "hyp-why",
        `${dropped.map((r) => `"${r.statement.trim().slice(0, 40)}"`).join(", ")} ` +
        (dropped.length === 1 ? t("evidence.hasNoReadablePriorLeaving") : t("evidence.haveNoReadablePriorLeaving")) +
        (dropped.length === 1 ? t("evidence.itOutWouldShareThat") : t("evidence.themOutWouldShareThat")) +
        t("evidence.presentTheResultAsAn")));
      subtitle = "prior not a number";
      return;
    }
    if (usable.length === 0) {
      answer.replaceChildren(element("p", "hyp-why",
        t("evidence.noExplanationHereHasBoth") +
        t("evidence.sideAPriorIsRequired")));
      subtitle = "nothing to compare";
      return;
    }
    const under: Record<string, number> = {};
    for (const row of usable) if (row.predicts !== null) under[row.id] = row.predicts;
    answer.replaceChildren(element("p", "hyp-why", t("evidence.updating")));
    // What was sent, read at the moment of sending: the box can change before the reply arrives.
    const sentExhaustive = exhaustive.checked;
    draft.submitted();
    void options.believe({
      hypotheses: usable.map((r) => ({ id: r.id, statement: r.statement, prior: r.prior })),
      evidence: evidence.flatMap((item) => {
        const likelihoods = Object.fromEntries(
          Object.entries(item.likelihoods).filter(([id]) => usable.some((r) => r.id === id)));
        // An observation with no likelihood under any listed hypothesis says nothing and is left out
        // rather than sent as an empty update, which would report movement that did not happen.
        if (item.what.trim() === "" || Object.keys(likelihoods).length === 0) return [];
        return [{
          id: item.id,
          what: item.what.trim(),
          likelihoods,
          ...(item.sourceGroup.trim() === "" ? {} : { sourceGroup: item.sourceGroup.trim() }),
        }];
      }),
      exhaustive: sentExhaustive,
      ...(Object.keys(under).length > 0
        ? { prediction: { what: quantity.value.trim() || "the prediction", unit: unit.value.trim(), under } }
        : {}),
    })
      .then((reply) => {
        if (mine !== turn) return;
        answer.replaceChildren();
        if ("code" in reply) {
          /*
           * An incoherent set is a well-formed answer, not a failure.
           *
           * Priors summing past 1, or an exhaustive set that does not sum to 1, are the two mistakes
           * this most wants to catch — showing them as an error dialog would read as the panel being
           * broken rather than the argument being.
           */
          answer.append(chip("INCOHERENT", "bad"), element("p", "hyp-why", reply.message));
          subtitle = "incoherent";
          return;
        }
        const read = listOf(reply.posteriors);
        /*
         * Every explanation the reply sent back, including one without its posterior.
         *
         * Filtering those out renormalised nothing and hid the explanation: the bars left behind read as
         * the whole set, with the missing one's share nowhere, which is the redistribution this panel
         * refuses to do when a prior will not parse.
         */
        const posteriors = read.items.filter((p): p is Posterior => typeof p === "object" && p !== null);
        if (read.absent) {
          answer.append(chip("NO POSTERIORS RETURNED", "warn"), element("p", "hyp-why",
            t("evidence.theReplyCarriedNoPosteriors")));
          subtitle = "no posteriors returned";
          return;
        }
        subtitle = `${posteriors.length} explanations`;
        for (const posterior of posteriors) answer.append(bar(posterior, 0));
        // Always drawn when it is non-zero, because a set of bars summing to 100% asserts that one of
        // them is true, and that is exactly what an inexhaustive set has not established.
        const remainder = typeof reply.remainder === "number" && Number.isFinite(reply.remainder) ? reply.remainder : null;
        if (remainder !== null && remainder > 0.005) answer.append(bar(null, remainder));
        // And when a set sent as not exhaustive comes back without it, that is said: the missing bar
        // would otherwise read as nothing left for the explanations nobody listed.
        if (remainder === null && !sentExhaustive) {
          answer.append(element("p", "hyp-why",
            t("evidence.theReplyDidNotSay2") +
            t("evidence.aboveAreNotTheWhole")));
        }
        /*
         * Whether anything moved, said outright.
         *
         * `movedBy` is 1 when the evidence said nothing about a hypothesis, so a set where every
         * ratio is 1 is a set of priors wearing the word "posterior". That is what this panel showed
         * for its whole life before it could take evidence, and it should be visible when it happens
         * again rather than inferred from bars that look like an answer.
         */
        if (posteriors.length > 0 && posteriors.every((p) => typeof p.movedBy === "number" && Math.abs(p.movedBy - 1) < 1e-9)) {
          answer.append(element("p", "hyp-why",
            t("evidence.nothingMovedNoObservationHere") +
            t("evidence.theseAreThePriorsNormalised")));
        }
        answer.append(element("p", "hyp-why", reply.says));
        /*
         * A prediction that is present, not merely not-undefined.
         *
         * `prediction: null` passed `!== undefined`, and reading `.says` off it threw after every
         * posterior bar had been drawn — so the catch replaced a complete, correct answer with
         * "Belief could not be updated." `panel-inversion` guards the mirror case and its comment
         * describes this exact bug.
         */
        const predicts = textOf((reply.prediction as { says?: unknown } | null | undefined)?.says);
        if (predicts !== null) answer.append(element("p", "hyp-predicts", predicts));
      })
      .catch(() => {
        if (mine !== turn) return;
        answer.replaceChildren(errorState(t("evidence.beliefCouldNotBeUpdated"), "POST v1/hypotheses/belief" /* i18n-exempt: an identifier, the same in every language */));
        // The subtitle summarises this box. Left alone it keeps the previous run's "3 explanations"
        // above a body saying nothing was computed.
        subtitle = "belief could not be updated";
      });
  });

  return { subtitle: () => subtitle, destroy: () => stage.remove() };
}

export const hypothesesPanel: PanelDefinition = {
  type: "hypotheses",
  get name() {
    return "Competing explanations";
  },
  minWidth: 300,
  minHeight: 260,
  expresses: [],
  mount(body, context) {
    const options = (context.params["hypotheses"] ?? {}) as HypothesesOptions;
    return mountHypotheses(body, options, context);
  },
};
