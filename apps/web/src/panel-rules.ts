import { scientificDraft, type ScientificDraft } from "./scientific-draft.js";
import { chip, element, errorState, label, listOf, textOf, type PanelContext, type PanelDefinition } from "./panel-frame.js";
import { t } from "./i18n.js";

/**
 * Standing rules, checked against records, with *unevaluable* held apart from *held*.
 *
 * The distinction this panel exists for: a rule that could not be checked is not a rule that passed.
 * A dataset missing exactly the field a rule is about is the dataset the rule exists for, and a
 * compliance report that shows "0 violations" over records it could not read goes green precisely
 * there. So the counts are never pooled and `clean` is false whenever anything was unevaluable.
 *
 * **A comparison is chosen, not typed.** The eight comparisons are a closed vocabulary and an
 * unrecognised one is refused by the reader rather than defaulted — defaulting a typo to `exists`
 * turns it into a rule that passes on almost everything, which is worse than a rule that is absent.
 */

export interface Check {
  ruleID: string;
  subject: string;
  outcome: "held" | "broken" | "unevaluable" | "not_applicable";
  found: unknown;
  because: string;
}

export interface Report {
  checks: Check[];
  counts: Record<string, number>;
  clean: boolean;
  says: string;
}

export interface RuleRowDraft { id?: string; field: string; comparison: string; value: string; why: string; asText: boolean }
export interface RulesDraft extends RuleRowDraft { records: string; rules?: RuleRowDraft[] }

export interface RulesOptions {
  initialDraft?: ScientificDraft<RulesDraft>;
  check?(body: {
    rules: { id: string; says: string; field: string; comparison: string; value?: unknown; because?: string }[];
    records: { id: string; record: Record<string, unknown> }[];
  }): Promise<Report | { code: string; message: string }>;
}

const COMPARISONS = ["one_of", "exists", "absent", "equals", "not_equals", "at_most", "at_least", "matches"];

const TONE: Record<string, "plain" | "warn" | "bad" | "good"> = {
  held: "good",
  broken: "bad",
  unevaluable: "warn",
  not_applicable: "plain",
};

const DEFAULT_RECORDS = `{"well-7": {"depthReference": "TVDSS"},
 "well-8": {"depthReference": "feet below rig floor"},
 "well-9": {"depth": 3200}}`;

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

export function mountRules(
  body: HTMLElement,
  options: RulesOptions,
  _context: PanelContext,
): { subtitle(): string; destroy(): void } {
  const stage = element("div", "wb-stage rules");
  body.append(stage);
  let subtitle = "nothing checked";

  if (options.check === undefined) {
    stage.append(element("p", "rules-why",
      t("evidence.thisGatewayCannotCheckRules")));
    return { subtitle: () => subtitle, destroy: () => stage.remove() };
  }

  // The later ask wins; every reply replaces the whole answer, so order has to be enforced.
  let turn = 0;
  const records = document.createElement("textarea"); records.className = "rules-records";
  records.setAttribute("aria-label", t("evidence.recordsToCheckAsJson")); records.rows = 4; records.value = DEFAULT_RECORDS;
  const form = element("form", "rules-form"), rowsHost = element("div", "rules-rows"), answer = element("div", "rules-answer");
  const rows: { id: string; node: HTMLElement; read(): RuleRowDraft }[] = []; let nextId = 0;
  const changed = () => { ++turn; answer.replaceChildren(); subtitle = "draft inputs"; };
  function addRow(value: RuleRowDraft = { field: "", comparison: "exists", value: "", why: "", asText: false }) {
    let id = value.id; if (id === undefined) { do { id = `rule-${++nextId}`; } while (rows.some(row => row.id === id)); }
    const group = element("fieldset", "rules-rule"), legend = element("legend", "", id);
    const ruleField = field(t("evidence.fieldEGDepthreference"), value.field, "8rem"), comparison = document.createElement("select");
    comparison.className = "rules-cmp"; comparison.setAttribute("aria-label", t("evidence.theComparisonThisRuleMakes"));
    for (const name of COMPARISONS) { const option = document.createElement("option"); option.value = name; option.textContent = name.replace(/_/g, " "); comparison.append(option); }
    comparison.value = value.comparison;
    const input = field(t("evidence.valueEGMdTvd"), value.value, "8rem"), why = field(t("evidence.whyItMattersCarriedOnto"), value.why, "12rem");
    const asText = document.createElement("input"); asText.type = "checkbox"; asText.checked = value.asText; asText.className = "rules-tick";
    const asTextLine = element("label", "rules-tickline"); asTextLine.append(asText, element("span", "rules-word", t("evidence.compareValuesAsText")));
    const line = element("div", "rules-row"); line.append(ruleField, comparison, input);
    const remove = element("button", "secondary", t("evidence.removeRule")); remove.type = "button"; remove.setAttribute("aria-label", t("evidence.remove", { id }));
    const row = { id, node: group, read: () => ({ id, field: ruleField.value, comparison: comparison.value, value: input.value, why: why.value, asText: asText.checked }) };
    remove.addEventListener("click", () => { rows.splice(rows.indexOf(row), 1); group.remove(); changed(); draft.edited(); });
    group.append(legend, line, why, asTextLine, remove); rows.push(row); rowsHost.append(group);
    return ruleField;
  }
  addRow({ field: "depthReference", comparison: "one_of", value: "MD, TVD, TVDSS", why: "A depth with no reference cannot be compared.", asText: false });
  const add = element("button", "secondary", t("evidence.addRule")); add.type = "button";
  add.addEventListener("click", () => { addRow().focus(); changed(); draft.edited(); });
  const run = element("button", "rules-go", t("evidence.check")); run.setAttribute("type", "submit");
  form.append(label("rules"), rowsHost, add, label("records"), records, run);
  const draft = scientificDraft<RulesDraft>(form, {
    exampleName: "depth-reference rule example",
    read: () => ({ ...(rows[0]?.read() ?? { field: "", comparison: "exists", value: "", why: "", asText: false }), records: records.value, rules: rows.map(row => row.read()) }),
    replace: (value) => { changed(); rows.splice(0); rowsHost.replaceChildren(); for (const row of value.rules ?? [value]) addRow(row); records.value = value.records; },
    empty: () => ({ field: "", comparison: "exists", value: "", why: "", records: "", asText: false, rules: [] }),
    ...(options.initialDraft === undefined ? {} : { initial: options.initialDraft }),
  });
  form.addEventListener("input", changed); form.addEventListener("change", changed);
  stage.append(draft.element, form, draft.receipt, answer);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    // Bumped before the shape refusals below, so a reply already in flight cannot replace one.
    const mine = ++turn;
    /*
     * The shape is checked, not just the syntax.
     *
     * Only `JSON.parse` was guarded, and the shape check was a bare `Object.entries` further down —
     * past the point where the panel had already printed "checking…". `JSON.parse("null")` succeeds
     * and `Object.entries(null)` throws, so typing `null` left the panel saying "checking…" forever
     * with an uncaught error in the console and no request ever sent. The non-throwing shapes were no
     * better: `[1,2,3]` became three records with ids "0","1","2", and `"hello"` became five
     * single-character ones.
     */
    let parsed: unknown;
    try {
      parsed = JSON.parse(records.value);
    } catch {
      answer.replaceChildren(element("p", "rules-why",
        t("evidence.theRecordsAreNotJson")));
      // Every refusal here, because the second submit is the one that matters: without it the first
      // answer's "0 broken, 1 unchecked" stays in the title bar over a body saying the input is not
      // readable at all.
      subtitle = "records are not JSON";
      return;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      answer.replaceChildren(element("p", "rules-why",
        t("evidence.theRecordsMustBeAn") +
        `${parsed === null ? t("evidence.null") : Array.isArray(parsed) ? t("evidence.anArray") : `a ${typeof parsed}`}.` +
        // Only where it applies: the ids-0-1-2 warning is about a list, and printing it over `null`
        // explains a mistake the reader did not make.
        (Array.isArray(parsed)
          ? t("evidence.aListWouldBeChecked")
          : "")));
      subtitle = "records are not an object";
      return;
    }
    const entries = Object.entries(parsed as Record<string, unknown>);
    const notRecords = entries.filter(([, r]) => typeof r !== "object" || r === null || Array.isArray(r));
    if (notRecords.length > 0) {
      answer.replaceChildren(element("p", "rules-why",
        `${notRecords.map(([id]) => id).slice(0, 4).join(", ")} ` +
        (notRecords.length === 1 ? t("evidence.isNotRecordsEachValue") : t("evidence.areNotRecordsEachValue")) +
        t("evidence.toValueARuleChecked") +
        t("evidence.aboutTheInputRatherThan")));
      subtitle = "not all records";
      return;
    }
    const rules: { id: string; says: string; field: string; comparison: string; value?: unknown; because?: string }[] = [];
    const ids = new Set<string>();
    for (const row of rows) {
      const value = row.read(), chosen = value.comparison, ruleField = value.field.trim();
      if (!row.id.trim() || ids.has(row.id) || !ruleField || !COMPARISONS.includes(chosen)) {
        answer.replaceChildren(element("p", "rules-why", t("evidence.everyRuleNeedsAUnique"))); subtitle = "check rule inputs"; return;
      }
      ids.add(row.id);
      const asOne = (text: string): unknown => value.asText || text === "" || !Number.isFinite(Number(text)) ? text : Number(text);
      const raw = value.value.trim();
      const asValue = chosen === "one_of" ? raw.split(",").map(v => v.trim()).filter(Boolean).map(asOne) : asOne(raw);
      if (chosen === "one_of" && (asValue as unknown[]).length === 0) { answer.replaceChildren(element("p", "rules-why", t("evidence.enterAtLeastOnePermitted", { id: row.id }))); subtitle = "check rule inputs"; return; }
      rules.push({ id: row.id, says: value.why.trim() || ruleField, field: ruleField, comparison: chosen,
        ...(chosen === "exists" || chosen === "absent" ? {} : { value: asValue }), ...(value.why.trim() ? { because: value.why.trim() } : {}) });
    }
    if (!rules.length || !entries.length || entries.some(([id]) => !id.trim())) { answer.replaceChildren(element("p", "rules-why", t("evidence.addAtLeastOneRule"))); subtitle = "inputs required"; return; }
    const expected = new Set(rules.flatMap(rule => entries.map(([id]) => JSON.stringify([rule.id, id]))));

    answer.replaceChildren(element("p", "rules-why", t("evidence.checking")));
    subtitle = "checking…";
    draft.submitted();
    void options.check!({
      rules,
      records: Object.entries(parsed).map(([id, record]) => ({ id, record })),
    })
      .then((reply) => {
        if (mine !== turn) return;
        answer.replaceChildren();
        if ("code" in reply) {
          answer.append(chip("BAD RULE", "bad"), element("p", "rules-why", reply.message));
          subtitle = "bad rule";
          return;
        }
        /*
         * `clean` is the headline and it is strict on purpose.
         *
         * It is false whenever anything was unevaluable, because "no violations found" over records
         * that could not be checked is the most misleading true statement a compliance report makes.
         */
        const read = listOf(reply.checks);
        /*
         * Every check the reply listed, including one whose outcome is missing or unfamiliar.
         *
         * Dropping those left the count to the ones that remained, so a reply whose only checks had no
         * outcome — and whose own `clean` said false — rendered a green CLEAN. And an outcome word this
         * panel does not know, "violated" say, is not a rule that held. A missing outcome reads as not
         * checked; an unknown one keeps its own word on the row and counts as not checked too.
         */
        const checks = read.items
          .filter((c): c is Check => typeof c === "object" && c !== null)
          .map((c) => (typeof c.outcome === "string" ? c : { ...c, outcome: "unevaluable" as const }));
        // An entry that is not a check at all is still one the reply sent and nobody can say held:
        // `checks: [null]` filtered to nothing and headlined CLEAN over a reply whose own `clean` was false.
        const unreadable = read.items.length - checks.length;
        const received = new Set(checks.filter(check => expected.has(JSON.stringify([check.ruleID, check.subject]))).map(check => JSON.stringify([check.ruleID, check.subject])));
        const missing = expected.size - received.size;
        const unexpected = checks.filter(check => !expected.has(JSON.stringify([check.ruleID, check.subject]))).length;
        const duplicate = checks.length - new Set(checks.map(check => JSON.stringify([check.ruleID, check.subject]))).size;

        if (read.absent) {
          // No list of checks is not a clean report; it is a reply that did not say.
          answer.append(chip("NO CHECKS RETURNED", "warn"), element("p", "rules-why",
            t("evidence.theReplyCarriedNoChecks")));
          subtitle = "no checks returned";
          return;
        }
        /*
         * Counted here, not taken from the reply.
         *
         * `reply.clean` was the one number this panel trusted, and it contradicted the subtitle built
         * from the very same checks: CLEAN above a row reading UNEVALUABLE, beside "0 broken,
         * 1 unchecked". A rule nobody could evaluate is not a rule that held.
         */
        const brokenNow = checks.filter((c) => c.outcome === "broken").length;
        // Anything that is not a known pass and not a known failure is not a check that held.
        const uncheckedNow = Math.max(unreadable, missing, unexpected) + duplicate + checks.filter((c) =>
          c.outcome !== "broken" && c.outcome !== "held" && c.outcome !== "not_applicable").length;
        /*
         * CLEAN only when there is something that held and nothing that contradicts it — including the
         * reply's own `clean`, which is never taken to raise a verdict and is always allowed to lower one.
         */
        answer.append(brokenNow > 0
          ? chip(`${brokenNow} BROKEN`, "bad")
          : checks.length === 0 && unreadable === 0
            ? chip("NOTHING CHECKED", "warn")
            : uncheckedNow > 0
              ? chip(`${uncheckedNow} NOT CHECKED`, "warn")
              : reply.clean === false
                ? chip("NOT CLEAN BY THE REPLY'S ACCOUNT", "warn")
                : chip("CLEAN", "good"));
        if (missing > 0) answer.append(element("p", "rules-why", t("evidence.expectedRuleAndRecordOutcomes", { missing })));
        if (duplicate > 0) answer.append(element("p", "rules-why", t("evidence.theReplyRepeatsSomeRule")));
        answer.append(element("p", "rules-why", textOf(reply.says) ?? t("evidence.theReplyCarriedNoSummary")));
        for (const check of checks) {
          const line = element("div", "rules-check");
          line.append(element("span", "rules-subject", `${textOf(check.ruleID) ?? t("evidence.ruleNotNamed")} · ${textOf(check.subject) ?? t("evidence.recordNotNamed")}`));
          line.append(chip(check.outcome.replace(/_/g, " ").toUpperCase(), TONE[check.outcome] ?? "plain"));
          line.append(element("p", "rules-why", textOf(check.because) ?? t("evidence.theCheckCarriedNoReason")));
          answer.append(line);
        }
        if (unreadable > 0) {
          answer.append(element("p", "rules-why",
            t("evidence.inTheReplyCouldNot", { value: unreadable === 1 ? t("evidence.oneCheck") : t("evidence.checks", { unreadable }) }) +
            (unreadable === 1 ? t("evidence.isCountedAsNotChecked") : t("evidence.areCountedAsNotChecked"))));
        }
        // Counted from the checks rather than from a field the reply need not send. Reading
        // `reply.counts` raw threw here — after the answer had rendered — and the catch then replaced
        // a correct result with "The rules could not be checked."
        subtitle = `${brokenNow} broken, ${uncheckedNow} unchecked`;
      })
      .catch(() => {
        if (mine !== turn) return;
        answer.replaceChildren(errorState(t("evidence.theRulesCouldNotBe"), "POST v1/rules/check" /* i18n-exempt: an identifier, the same in every language */));
        subtitle = "could not be checked";
      });
  });

  return { subtitle: () => subtitle, destroy: () => { ++turn; stage.remove(); } };
}

export const rulesPanel: PanelDefinition = {
  type: "rules",
  get name() {
    return "Rules";
  },
  minWidth: 300,
  minHeight: 260,
  expresses: [],
  mount(body, context) {
    const options = (context.params["rules"] ?? {}) as RulesOptions;
    return mountRules(body, options, context);
  },
};
