import { scientificDraft, type ScientificDraft } from "./scientific-draft.js";
import { chip, element, errorState, label, listOf, textOf, type PanelContext, type PanelDefinition } from "./panel-frame.js";
import { numberOrNull, settingsIn } from "./read-number.js";
import { t } from "./i18n.js";

/**
 * Whether two numbers computed under a standard can be put beside each other.
 *
 * The failure this exists for is the quiet one: two results that both cite the same standard, are
 * both correct, and cannot be compared. Three ways that happens, and only the first is ever noticed.
 *
 * - **Different formulas.** Caught by anyone reading the labels.
 * - **Different versions.** Both correct under their own version; together neither. What changed
 *   between them decides how much it matters, so the reply names it — and says outright when nothing
 *   records what changed, because an unknown difference is not a small one.
 * - **The same version with different parameters.** The one that survives every review, because both
 *   sides can point at the same standard and both are right. Citing a standard is not the same as
 *   making the same choices inside it.
 *
 * **`comparable: false` is not a failure.** It is the answer, and the difference it names is usually
 * the finding. The panel leads with what separates them rather than with a red mark.
 */

export interface Comparison {
  comparable: boolean;
  reason: string;
  changes: string[];
  says: string;
}

export interface StandardsDraft {
  sides: { value: string; formula: string; version: string; params: string }[]; formula: string;
}

export interface StandardsOptions {
  initialDraft?: ScientificDraft<StandardsDraft>;
  comparable?(body: unknown): Promise<Comparison | { code: string; message: string }>;
}

const REASONS: Record<string, string> = {
  same_version: "same formula, same version, same parameters",
  different_formula: "different formulas",
  different_version: "different versions of the same formula",
  different_parameters: "same version, different choices within it",
};

/**
 * A real shape of this problem: two net-pay figures under one standard, cut at different porosities.
 *
 * Chosen because it is the case that gets through review — both sides cite net-pay 2.1.0 and both
 * are right.
 */
const FORMULA = `{"id": "net-pay", "computes": "net pay thickness", "issuedBy": null,
 "versions": [
  {"version": "2.0.0", "from": "2019-01-01", "changed": null, "parameters": []},
  {"version": "2.1.0", "from": "2022-06-01",
   "changed": "the shale cutoff became a required input rather than a default",
   "parameters": [
    {"name": "porosityCutoff", "says": "the porosity below which a foot is not counted as pay"},
    {"name": "vshaleCutoff", "says": "the shale volume above which a foot is not counted"}]}]}`;

function field(placeholder: string, value: string, basis: string): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = placeholder;
  // `label()` renders a span, not a <label for>, so nothing here would name this control to a screen
  // reader — and a placeholder is not an accessible name: it is gone the moment somebody types.
  input.setAttribute("aria-label", placeholder);
  input.value = value;
  input.style.flex = `1 1 ${basis}`;
  input.style.minWidth = "4rem";
  input.style.width = "auto";
  return input;
}

/*
 * Parameters are read through `settingsIn`, which reports what it could not read.
 *
 * Dropping an unreadable entry silently was this panel's worst possible failure: `porosityCutoff:
 * 0.08` typed with a colon instead of `=` sent `{}` from both sides, the comparison found nothing to
 * differ over, and two net-pay figures cut at different porosities came back green under "same
 * formula, same version, same parameters" — verbatim the case the panel exists to catch.
 */

export function mountStandards(
  body: HTMLElement,
  options: StandardsOptions,
  _context: PanelContext,
): { subtitle(): string; destroy(): void } {
  const stage = element("div", "wb-stage std");
  body.append(stage);
  let subtitle = "nothing compared";

  if (options.comparable === undefined) {
    stage.append(element("p", "std-why",
      t("panels.thisGatewayHoldsNoVersioned")));
    return { subtitle: () => subtitle, destroy: () => stage.remove() };
  }

  // The later ask wins; otherwise a slow first reply lands on top of a fast second one.
  let turn = 0;
  const sides = [
    { value: field(t("panels.value"), "0.18", "4rem"), formula: field(t("panels.formula"), "net-pay", "6rem"),
      version: field(t("panels.version"), "2.1.0", "5rem"),
      params: field(t("panels.parametersEGPorositycutoff02"), "porosityCutoff=0.08, vshaleCutoff=0.5", "12rem") },
    { value: field(t("panels.value"), "0.22", "4rem"), formula: field(t("panels.formula"), "net-pay", "6rem"),
      version: field(t("panels.version"), "2.1.0", "5rem"),
      params: field(t("panels.parametersEGPorositycutoff0"), "porosityCutoff=0.10, vshaleCutoff=0.5", "12rem") },
  ];

  const form = element("form", "std-form");
  for (const [n, side] of sides.entries()) {
    form.append(label(n === 0 ? "the first result" : "the second"));
    const line = element("div", "std-row");
    line.append(side.value, side.formula, side.version);
    form.append(line, side.params);
  }

  const formula = document.createElement("textarea");
  formula.className = "std-formula";
  formula.setAttribute("aria-label", t("panels.theFormulaAndItsVersions"));
  formula.rows = 5;
  formula.value = FORMULA;
  /*
   * The formula record is optional and the panel says what is lost without it.
   *
   * Without it a version difference still comes back as not comparable, but with "nothing records
   * what changed" instead of the change itself — and an unknown difference is not a small one.
   */
  form.append(label("the formula, so a version difference can say what changed"), formula);

  const run = element("button", "std-go", t("panels.compareThem"));
  run.setAttribute("type", "submit");
  form.append(run);
  const answer = element("div", "std-answer");
  const draft = scientificDraft<StandardsDraft>(form, {
    exampleName: "versioned standard comparison example",
    read: () => ({ sides: sides.map((side) => ({ value: side.value.value, formula: side.formula.value,
      version: side.version.value, params: side.params.value })), formula: formula.value }),
    replace: (values) => {
      ++turn; answer.replaceChildren(); subtitle = "draft inputs";
      sides.forEach((side, index) => {
        const value = values.sides[index];
        side.value.value = value?.value ?? ""; side.formula.value = value?.formula ?? "";
        side.version.value = value?.version ?? ""; side.params.value = value?.params ?? "";
      });
      formula.value = values.formula;
    },
    empty: () => ({ sides: [{ value: "", formula: "", version: "", params: "" },
      { value: "", formula: "", version: "", params: "" }], formula: "" }),
    ...(options.initialDraft === undefined ? {} : { initial: options.initialDraft }),
  });
  stage.append(draft.element, form, draft.receipt, answer);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (options.comparable === undefined) return;
    /*
     * Bumped before every refusal, not only before a request.
     *
     * Incrementing it beside the send left each early return with the previous turn still current,
     * so an in-flight reply passed the guard and replaced the refusal — a slow valid comparison
     * landing on top of PARAMETERS NOT READ and painting the green "same parameters" this panel
     * exists to prevent.
     */
    const mine = ++turn;
    let formulas: unknown[] = [];
    if (formula.value.trim() !== "") {
      try {
        const read: unknown = JSON.parse(formula.value);
        formulas = Array.isArray(read) ? read : [read];
      } catch {
        answer.replaceChildren(element("p", "std-why",
          t("panels.theFormulaIsNotJson") +
          t("panels.thenSayThatNothingRecords")));
        // Its siblings in this handler set one; on a second submit this left the first comparison's
        // verdict standing over a body saying the input could not be read.
        subtitle = "formula is not JSON";
        return;
      }
    }
    const read = [0, 1].map((n) => settingsIn(sides[n]!.params.value));
    const unreadable = read.flatMap((r, n) => r.rejected.map((entry) => `${n === 0 ? "first" : "second"}: ${entry}`));
    if (unreadable.length > 0) {
      answer.replaceChildren(chip("PARAMETERS NOT READ", "bad"), element("p", "std-why",
        t("panels.eachParameterMustBeWritten", { join: unreadable.join("; ") }) +
        t("panels.wouldFindNothingToDiffer") +
        t("panels.whichIsTheOneMistake")));
      subtitle = "parameters not read";
      return;
    }
    const values = [0, 1].map((n) => numberOrNull(sides[n]!.value.value));
    if (values.some((v) => v === null)) {
      answer.replaceChildren(chip("NO VALUE", "bad"), element("p", "std-why",
        t("panels.eachSideNeedsAValue") +
        t("panels.resultAgainstSomethingNobodyComputed")));
      subtitle = "no value";
      return;
    }
    const side = (n: number): Record<string, unknown> => ({
      value: values[n]!,
      formulaID: sides[n]!.formula.value.trim(),
      version: sides[n]!.version.value.trim(),
      parameters: read[n]!.values,
    });
    answer.replaceChildren(element("p", "std-why", t("panels.comparing")));
    subtitle = "comparing…";
    draft.submitted();
    void options.comparable({ a: side(0), b: side(1), formulas })
      .then((reply) => {
        if (mine !== turn) return;
        answer.replaceChildren();
        if ("code" in reply) {
          answer.append(chip("BAD STANDARD", "bad"), element("p", "std-why", reply.message));
          subtitle = "bad standard";
          return;
        }
        /*
         * The reason leads, not the verdict.
         *
         * "Not comparable" alone sends somebody looking for a mistake; "same version, different
         * choices within it" tells them what to go and settle. The chip carries the reason and the
         * tone stays neutral where the answer is simply a difference rather than an error.
         */
        const reason = textOf(reply.reason) ?? "reason not stated";
        const changes = listOf(reply.changes).items.filter((c): c is string => typeof c === "string");
        /*
         * Comparable, not comparable, or not said. An omitted `comparable` was falsy and read as the
         * answer "not comparable" — with its warning tone and its note about unrecorded changes — about
         * two values the reply had passed no judgement on.
         */
        const comparable = typeof reply.comparable === "boolean" ? reply.comparable : null;
        answer.append(comparable === null
          ? chip("COMPARABILITY NOT STATED", "warn")
          : chip(
            (REASONS[reason] ?? reason).toUpperCase(),
            comparable ? "good" : reply.reason === "different_formula" ? "bad" : "warn",
          ));
        answer.append(element("p", "std-why", textOf(reply.says) ?? t("panels.theReplyCarriedNoSummary")));
        for (const change of changes) {
          answer.append(element("p", "std-change", change));
        }
        if (comparable === false && changes.length === 0 && reason === "different_version") {
          answer.append(element("p", "std-why",
            t("panels.nothingHereRecordsWhatChanged") +
            t("panels.unknownWhichIsNotThe")));
        }
        subtitle = comparable === null ? "comparability not stated" : comparable ? "comparable" : (REASONS[reason] ?? reason);
      })
      .catch(() => {
        if (mine !== turn) return;
        answer.replaceChildren(errorState(t("panels.theyCouldNotBeCompared"), "POST v1/standards/comparable" /* i18n-exempt: an identifier, the same in every language */));
        subtitle = "could not be compared";
      });
  });

  return { subtitle: () => subtitle, destroy: () => stage.remove() };
}

export const standardsPanel: PanelDefinition = {
  type: "standards",
  get name() {
    return "Comparable?";
  },
  minWidth: 300,
  minHeight: 280,
  expresses: [],
  mount(body, context) {
    const options = (context.params["standards"] ?? {}) as StandardsOptions;
    return mountStandards(body, options, context);
  },
};
