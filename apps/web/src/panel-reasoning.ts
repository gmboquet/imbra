import {
  chip,
  element,
  emptyState,
  formatSeconds,
  label,
  type PanelDefinition,
  type PanelContext,
} from "./panel-frame.js";
import { t } from "./i18n.js";
import { BINDING_METHOD_NOTE, type Figure, type ResearchRun } from "./research-run.js";
import { answerBlocks, inlineRuns, type AnswerBlock, type Span } from "./answer-blocks.js";

/**
 * What the model planned, what it concluded, and what the verifier made of it.
 *
 * Three tabs over one run, and the ordering of the honesty requirements in this panel is deliberate: a
 * reader arriving at a rejected run must see that it was rejected before they read a word of the
 * answer. The reference run this was drawn against was rejected because sixteen of thirty-eight
 * quantitative claims could not name the call that produced them, and the screen it was read on
 * rendered that identically to a run that passed.
 *
 * The three markers this panel is required to put on the page:
 *
 *   - a **verdict banner** that a rejected run cannot be mistaken for a successful one;
 *   - an **unsupported marker** on every figure in the answer with no call behind it, inline, at the
 *     figure — not summarised into a count at the bottom;
 *   - **self-assessed** beside the confidence on the decision card, because that number is the model's
 *     own and the verifier does not check it.
 */

type Tab = "plan" | "answer" | "audit";

export const reasoningPanel: PanelDefinition = {
  type: "reasoning",
  get name() { return t("panel.reasoning"); },
  minWidth: 260,
  minHeight: 160,
  expresses: ["call", "claim"],
  mount(body, context) {
    const run = context.run;
    const tabs = element("div", "wb-toolbar wb-tabs");
    const stage = element("div", "wb-stage wb-reasoning");
    body.append(tabs, stage);

    if (run === null) {
      stage.append(emptyState(t("panels.noRunIsLoaded")));
      return { subtitle: () => "no run" };
    }

    /*
     * The verdict, above the tabs and outside them.
     *
     * Not inside the audit tab: a reader who opens the answer tab and never touches the others would
     * otherwise read a rejected conclusion with nothing on screen saying so, which is precisely the
     * failure this panel exists to prevent.
     */
    body.prepend(verdictBanner(run));

    let tab: Tab = readTab(context.params["tab"]);
    const buttons = new Map<Tab, HTMLElement>();
    for (const name of ["plan", "answer", "audit"] as Tab[]) {
      const button = element("button", "wb-tab", name);
      (button as HTMLButtonElement).type = "button";
      button.setAttribute("role", "tab");
      button.addEventListener("click", () => {
        tab = name;
        context.setParams({ ...context.params, tab: name });
        paint();
      });
      buttons.set(name, button);
      tabs.append(button);
    }

    const figureNodes = new Map<string, HTMLElement[]>();
    const claimNodes = new Map<string, HTMLElement>();

    const paint = (): void => {
      for (const [name, button] of buttons) button.setAttribute("aria-selected", String(name === tab));
      stage.replaceChildren();
      figureNodes.clear();
      claimNodes.clear();
      if (tab === "plan") renderPlan(stage, run, context);
      else if (tab === "answer") renderAnswer(stage, run, context, figureNodes);
      else renderAudit(stage, run, context, claimNodes);
      if (tab !== "plan") stage.append(decisionCard(run));
    };

    paint();

    return {
      subtitle: () => {
        const unsupported = run.figures.filter((figure) => figure.supportingCallIDs.length === 0).length;
        const timing =
          run.elapsedSeconds === null
            ? ""
            : ` · ${formatSeconds(run.elapsedSeconds)}${run.toolSeconds === null ? "" : ` (${Math.round((run.toolSeconds / run.elapsedSeconds) * 100)}% in tools)`}`;
        return `${tab} · ${run.figures.length} figures, ${unsupported} with no call${timing}`;
      },
      react: (selection) => {
        for (const nodes of figureNodes.values()) for (const node of nodes) node.classList.remove("is-linked");
        for (const node of claimNodes.values()) node.classList.remove("is-selected");
        if (selection?.kind === "call") {
          const nodes = figureNodes.get(selection.callID) ?? [];
          for (const node of nodes) node.classList.add("is-linked");
          nodes[0]?.scrollIntoView?.({ block: "nearest" });
          return;
        }
        if (selection?.kind === "claim") {
          const node = claimNodes.get(selection.claimID);
          node?.classList.add("is-selected");
          node?.scrollIntoView?.({ block: "nearest" });
        }
      },
    };
  },
};

const readTab = (raw: unknown): Tab =>
  raw === "plan" || raw === "answer" || raw === "audit" ? raw : "answer";

/**
 * The banner. Green for a pass, red for a rejection, and neither for a run that was never judged.
 *
 * The third state matters as much as the other two: a run with no verdict has not passed, and colouring
 * it green because nothing said otherwise is how an unchecked answer comes to look approved.
 */
function verdictBanner(run: ResearchRun): HTMLElement {
  const box = element("div", "wb-verdict");
  if (run.verdictPassed === false) {
    box.classList.add("is-rejected");
    box.append(chip("REJECTED", "bad"));
  } else if (run.verdictPassed === true) {
    box.classList.add("is-passed");
    box.append(chip("PASSED", "good"));
  } else {
    box.append(chip("NO VERDICT", "warn"));
  }
  if (run.stoppedReason !== null) box.append(element("span", "wb-verdict-why", run.stoppedReason));
  const unsupported = run.figures.filter((figure) => figure.supportingCallIDs.length === 0).length;
  if (run.figures.length > 0) {
    box.append(
      element(
        "span",
        "wb-verdict-count",
        t("panels.ofFiguresInTheAnswer", { unsupported, length: run.figures.length }),
      ),
    );
  }
  return box;
}

/* --------------------------------------------------------------------------------------- the plan */

function renderPlan(stage: HTMLElement, run: ResearchRun, context: PanelContext): void {
  if (run.plan.length === 0) {
    stage.append(emptyState(t("panels.thisRunPublishedNoDecomposition")));
    return;
  }
  const notRun = run.plan.filter((step) => step.state === "not_run").length;
  const unlinked = run.plan.filter((step) => step.state === "unlinked").length;
  stage.append(
    element(
      "p",
      "wb-note",
      t("panels.stepsNamedWorkNoCall", { length: run.plan.length, notRun, unlinked }) +
        t("panels.whetherTheyRanCannotBe"),
    ),
  );
  const list = element("ol", "wb-plan");
  for (const step of run.plan) {
    const item = element("li", `wb-plan-row is-${step.state.replace("_", "-")}`);
    item.append(element("span", "wb-plan-n", String(step.ordinal)));
    item.append(element("span", "wb-plan-text", step.text));
    if (step.state === "not_run") item.append(chip("NOT RUN", "bad"));
    if (step.state === "unlinked") item.append(chip("NOT LINKED", "warn"));
    if (step.reason !== null) item.append(element("span", "wb-dim", step.reason));
    for (const callID of step.callIDs.slice(0, 6)) {
      const link = element("button", "wb-link", callID);
      (link as HTMLButtonElement).type = "button";
      link.addEventListener("click", () => context.bus.publish({ kind: "call", callID }, context.instanceID));
      item.append(link);
    }
    if (step.callIDs.length > 6) item.append(label(`and ${step.callIDs.length - 6} more`));
    list.append(item);
  }
  stage.append(list);
}

/* ------------------------------------------------------------------------------------- the answer */

/**
 * The final text, with every quantitative figure underlined and reachable.
 *
 * A figure with no call behind it gets the unsupported marker where it sits, not in a footnote. The
 * binding method is printed above the text because the two methods are not equally strong and a reader
 * has to know which one produced the underlines they are about to trust.
 *
 * A negative finding is an answer. This tab renders whatever text the run produced and never falls back
 * to an empty state on the strength of the conclusion being "no".
 */
function renderAnswer(
  stage: HTMLElement,
  run: ResearchRun,
  context: PanelContext,
  figureNodes: Map<string, HTMLElement[]>,
): void {
  if (run.answer === "") {
    stage.append(emptyState(run.absences["reasoning"] ?? t("panels.thisRunProducedNoFinal")));
    return;
  }
  stage.append(element("p", "wb-note", BINDING_METHOD_NOTE[run.figureMethod]));

  const prose = element("div", "wb-answer");
  for (const block of answerBlocks(run.answer)) {
    prose.append(renderBlock(block, run, context, figureNodes));
  }
  stage.append(prose);
}

/** One block of the answer, rendered as what it is. Nothing is interpreted as markup. */
function renderBlock(
  block: AnswerBlock,
  run: ResearchRun,
  context: PanelContext,
  figureNodes: Map<string, HTMLElement[]>,
): HTMLElement {
  const inline = (span: Span, into: HTMLElement): HTMLElement => {
    for (const run_ of inlineRuns(run.answer, span, run.figures)) {
      const text = run.answer.slice(run_.start, run_.end);
      if (run_.kind === "figure") {
        const figure = run.figures[run_.index];
        if (figure) into.append(figureNode(figure, context, figureNodes));
        continue;
      }
      if (run_.kind === "text") {
        into.append(document.createTextNode(text));
        continue;
      }
      const tag = run_.kind === "strong" ? "strong" : run_.kind === "emphasis" ? "em" : "code";
      into.append(element(tag, run_.kind === "code" ? "wb-inline-code" : "", text));
    }
    return into;
  };

  switch (block.kind) {
    case "heading":
      return inline(block, element(`h${block.level}` as "h1" | "h2" | "h3", "wb-answer-heading"));
    case "rule":
      return element("hr", "wb-answer-rule");
    case "code": {
      const pre = element("pre", "wb-answer-code");
      pre.append(element("code", "", run.answer.slice(block.start, block.end)));
      return pre;
    }
    case "list": {
      const list = element(block.ordered ? "ol" : "ul", "wb-answer-list");
      for (const item of block.items) list.append(inline(item, element("li")));
      return list;
    }
    case "table": {
      /*
       * A real table, because the answer's measurements are in one.
       *
       * Wrapped in its own scroller: a six-column table of coordinates is wider than a docked panel,
       * and a panel whose contents force the whole workspace to scroll sideways is a worse failure
       * than a table nobody can read.
       */
      const box = element("div", "wb-answer-tablebox");
      const table = element("table", "wb-answer-table");
      const head = element("thead");
      const headRow = element("tr");
      for (const cell of block.header) headRow.append(inline(cell, element("th")));
      head.append(headRow);
      const body = element("tbody");
      for (const row of block.rows) {
        const line = element("tr");
        for (const cell of row) {
          const text = run.answer.slice(cell.start, cell.end);
          // Right-aligned when it is a number, so a column of measurements lines up on its decimal.
          const numeric = /^[-+]?[\d.,]+\s*%?$/.test(text.replace(/\*/g, "").trim());
          line.append(inline(cell, element("td", numeric ? "is-num" : "")));
        }
        body.append(line);
      }
      table.append(head, body);
      box.append(table);
      return box;
    }
    case "paragraph":
      return inline(block, element("p", "wb-answer-p"));
  }
}

function figureNode(
  figure: Figure,
  context: PanelContext,
  figureNodes: Map<string, HTMLElement[]>,
): HTMLElement {
  const supported = figure.supportingCallIDs.length > 0;
  const node = element("button", `wb-figure${supported ? "" : " is-unsupported"}`, figure.text);
  (node as HTMLButtonElement).type = "button";
  node.title = supported
    ? t("panels.reaches", { join: figure.supportingCallIDs.slice(0, 4).join(", ") })
    : figure.found === "argument"
      ? // Reachable and not sourced. The verifier draws this line itself, and so does the marker.
        t("panels.noCallReturnedThisValue")
      : t("panels.noCallInThisRun3");
  if (!supported) node.append(element("sup", "wb-unsupported-mark", "!"));
  node.addEventListener("click", () => {
    const callID = figure.supportingCallIDs[0];
    if (callID) context.bus.publish({ kind: "call", callID }, context.instanceID);
  });
  for (const callID of figure.supportingCallIDs) {
    const held = figureNodes.get(callID) ?? [];
    held.push(node);
    figureNodes.set(callID, held);
  }
  return node;
}

/* -------------------------------------------------------------------------------------- the audit */

function renderAudit(
  stage: HTMLElement,
  run: ResearchRun,
  context: PanelContext,
  claimNodes: Map<string, HTMLElement>,
): void {
  const bar = element("div", "wb-toolbar");
  const onlyUnsupported = document.createElement("input");
  onlyUnsupported.type = "checkbox";
  const wrap = element("label", "wb-field");
  wrap.append(onlyUnsupported, label("unsupported only"));
  bar.append(wrap);
  stage.append(bar);

  const list = element("div", "wb-claims");
  stage.append(list);

  const paint = (): void => {
    list.replaceChildren();
    claimNodes.clear();
    const figures = run.figures.filter(
      (figure) => !onlyUnsupported.checked || figure.supportingCallIDs.length === 0,
    );
    const claims = run.claims.filter(
      (claim) => !onlyUnsupported.checked || claim.verdict === "unsupported",
    );

    if (run.claims.length > 0) {
      list.append(element("div", "wb-popover-label", t("panels.theVerifierSClaims")));
      for (const claim of claims) {
        const row = element("div", "wb-claim");
        row.append(element("span", "wb-claim-text", claim.text));
        if (claim.verdict === "unsupported") row.append(chip("UNSUPPORTED", "bad"));
        else if (claim.verdict === "supported") row.append(chip("SUPPORTED", "good"));
        else row.append(chip("NO VERDICT", "warn"));
        if (claim.supportingCallIDs === null) {
          // Nobody recorded a binding, which is a different finding from a binding that is empty.
          row.append(label("no call binding recorded"));
        } else if (claim.supportingCallIDs.length === 0) {
          row.append(label("bound to no call"));
        } else {
          for (const callID of claim.supportingCallIDs.slice(0, 4)) {
            const link = element("button", "wb-link", callID);
            (link as HTMLButtonElement).type = "button";
            link.addEventListener("click", () =>
              context.bus.publish({ kind: "call", callID }, context.instanceID),
            );
            row.append(link);
          }
        }
        row.addEventListener("click", () =>
          context.bus.publish({ kind: "claim", claimID: claim.claimID }, context.instanceID),
        );
        claimNodes.set(claim.claimID, row);
        list.append(row);
      }
      if (claims.length === 0) {
        list.append(emptyState(t("panels.everyClaimTheVerifierExamined")));
      }
    }

    list.append(element("div", "wb-popover-label", t("panels.figuresInTheAnswer")));
    if (figures.length === 0) {
      list.append(
        emptyState(
          onlyUnsupported.checked
            ? t("panels.everyFigureInTheAnswer")
            : t("panels.theAnswerContainsNoQuantitative"),
        ),
      );
      return;
    }
    for (const figure of figures) {
      const row = element("div", "wb-claim");
      row.append(element("span", "wb-claim-text", figure.text));
      if (figure.supportingCallIDs.length === 0) {
        row.append(chip(figure.found === "argument" ? "ARGUMENT ONLY" : "NO CALL", "bad"));
      } else {
        row.append(label(figure.supportingCallIDs.slice(0, 3).join(", ")));
      }
      row.addEventListener("click", () => {
        const callID = figure.supportingCallIDs[0];
        if (callID) context.bus.publish({ kind: "call", callID }, context.instanceID);
      });
      list.append(row);
    }
  };

  onlyUnsupported.addEventListener("change", paint);
  paint();
}

/* ----------------------------------------------------------------------------------- the decision */

/**
 * The typed decision, as a card that stays put.
 *
 * The confidence is labelled self-assessed every time it appears. It is the model's own number, the
 * verifier does not check it, and a run whose claims were rejected can still carry a 0.68 — which reads
 * as a measurement unless something on the card says whose it is.
 */
function decisionCard(run: ResearchRun): HTMLElement {
  const card = element("div", "wb-decision");
  if (run.decision === null) {
    card.append(emptyState(t("panels.thisRunProducedNoTyped")));
    return card;
  }
  const head = element("div", "wb-decision-head");
  head.append(element("strong", "wb-decision-value", run.decision.value || t("panels.noValue")));
  if (run.decision.confidence !== null) {
    head.append(element("span", "wb-num", run.decision.confidence.toFixed(2)));
    head.append(chip("SELF-ASSESSED", "warn"));
  }
  card.append(head);
  if (run.decision.reason !== null) card.append(element("p", "wb-decision-reason", run.decision.reason));
  if (run.decision.keyUncertainty !== null) {
    card.append(label("key uncertainty"));
    card.append(element("p", "wb-decision-reason", run.decision.keyUncertainty));
  }
  return card;
}
