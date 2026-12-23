import { element as el, emptyState, type PanelContext, type PanelDefinition, type PanelHandle } from "./panel-frame.js";
import { t } from "./i18n.js";
import { gateStatus, summarise, type CapabilityRecord } from "./capability-record.js";

/**
 * The capability record, reachable from the result that used it.
 *
 * The plan asks for "a compact capability record accessible from the relevant result: why the tool
 * was needed, who/which model authored it, what was tested, and what it produced" — and adds that the
 * workbench must not become a code editor. So this shows provenance and refuses to show source: the
 * digest is here for comparison, the code is not, because a panel that displayed the code would
 * invite editing it and the review that matters happened elsewhere.
 *
 * What it will not do is render a green tick. The gate has five parts and the interesting state is
 * almost always partial — authored but unreviewed, or tested against expectations the author also
 * wrote. A single badge would hide exactly the distinction the requirement exists to enforce, so the
 * panel lists what is established and what is outstanding as two separate columns and lets the reader
 * see which is longer.
 */
export function mountCapability(
  body: HTMLElement,
  records: readonly CapabilityRecord[],
  context: PanelContext,
): PanelHandle {
  const root = el("div", "capability");
  body.append(root);
  let selected = String(context.params["capabilityID"] ?? records[0]?.capabilityID ?? "");

  function render(): void {
    root.replaceChildren();
    if (records.length === 0) {
      root.append(emptyState(
        // Not "no capabilities". The run may not have needed one, and that is a different fact from a
        // run whose tool provenance was never recorded.
        t("panels.noModelAuthoredCapabilityHas"),
      ));
      return;
    }

    root.dataset["computationScope"] = "local-checklist";
    root.append(el("p", "muted", t("panels.localChecklistOfRecordedProvenance")));
    const list = el("div", "capability-list");
    for (const record of records) {
      const button = el("button", "capability-row") as HTMLButtonElement;
      button.type = "button";
      button.dataset["capability"] = record.capabilityID;
      if (record.capabilityID === selected) button.dataset["active"] = "true";
      const status = gateStatus(record);
      button.append(
        el("span", "capability-name", record.label),
        el("small", "capability-summary", summarise(record)),
      );
      // The count of what is outstanding, on the row, so a list of five tools shows at a glance which
      // one is finished without opening each.
      button.append(el(
        "span",
        status.met ? "capability-mark capability-met" : "capability-mark",
        status.met ? t("panels.checklistPresent") : t("panels.checklistGaps", { length: status.outstanding.length }),
      ));
      button.addEventListener("click", () => {
        selected = record.capabilityID;
        context.setParams({ ...context.params, capabilityID: selected });
        render();
      });
      list.append(button);
    }
    root.append(list);

    const record = records.find((r) => r.capabilityID === selected) ?? records[0]!;
    const detail = el("div", "capability-detail");
    root.append(detail);

    detail.append(el("h4", "capability-heading", record.label));
    detail.append(el("p", "capability-need", record.need));

    const status = gateStatus(record);

    /*
     * Two columns, never one badge.
     *
     * "Authored by a model, reviewed by nobody, tested against expectations the author also wrote,
     * never run" is a real state and a single tick would render it identically to a finished one.
     */
    const columns = el("div", "capability-columns");
    const established = el("div", "capability-column");
    established.append(el("h5", "", t("panels.recorded", { length: status.established.length })));
    if (status.established.length === 0) {
      established.append(el("p", "muted", t("panels.nothingYet")));
    } else {
      for (const line of status.established) established.append(el("p", "capability-good", line));
    }
    const outstanding = el("div", "capability-column");
    outstanding.append(el("h5", "", t("panels.outstanding", { length: status.outstanding.length })));
    if (status.outstanding.length === 0) {
      outstanding.append(el("p", "muted", t("panels.noLocalChecklistGapsProducer")));
    } else {
      for (const line of status.outstanding) outstanding.append(el("p", "capability-bad", line));
    }
    columns.append(established, outstanding);
    detail.append(columns);

    if (record.tests !== null && record.tests.length > 0) {
      const table = el("table", "capability-tests");
      const head = el("tr");
      for (const heading of ["Test", "Outcome", "Expectation set"]) head.append(el("th", "", heading));
      table.append(head);
      for (const test of record.tests) {
        const row = el("tr");
        row.append(el("td", "", test.name));
        row.append(el("td", `capability-outcome-${test.outcome}`, test.outcome));
        // Spelled out rather than ticked. "Independently" and "by the author" are the difference
        // between a qualification and a consistency check, and a symbol would flatten them.
        row.append(el(
          "td",
          test.independent ? "capability-good" : "capability-bad",
          test.independent ? t("panels.independently") : test.because ?? t("panels.byWhoeverWroteTheImplementation"),
        ));
        table.append(row);
      }
      // Wrapped, so a narrow pane scrolls the table rather than the panel.
      const scroll = el("div", "capability-tests-scroll");
      scroll.append(table);
      detail.append(scroll);
    }

    if (record.usedBy !== null && record.usedBy.length > 0) {
      const used = el("div", "capability-used");
      used.append(el("span", "", t("panels.usedBy")));
      for (const id of record.usedBy) {
        const link = el("button", "capability-link", id) as HTMLButtonElement;
        link.type = "button";
        // The point of the whole panel: from a tool's record to the run that used it, and from there
        // to the result that depends on it.
        link.addEventListener("click", () => context.bus.publish({ kind: "call", callID: id }, context.instanceID));
        used.append(link);
      }
      detail.append(used);
    }

    const provenance: string[] = [];
    if (record.sourceSHA256) provenance.push(`Source SHA-256 ${record.sourceSHA256.slice(0, 16)}…`);
    if (record.registeredAt) provenance.push(`Registered ${record.registeredAt}`);
    if (record.author?.usage) {
      provenance.push(`${record.author.usage.input} in / ${record.author.usage.output} out tokens`);
    }
    if (provenance.length > 0) detail.append(el("p", "capability-provenance", provenance.join(" · ")));
    detail.append(el(
      "p",
      "muted",
      // Said so nobody looks for a code view that is deliberately absent.
      t("panels.theSourceIsNotShown") +
      t("panels.theCodeAndItsReview"),
    ));
  }

  render();

  return {
    subtitle: () => {
      const record = records.find((r) => r.capabilityID === selected);
      return record ? record.label : `${records.length} capabilities`;
    },
    compact: () => {
      const unmet = records.filter((r) => !gateStatus(r).met).length;
      // `author: null` means nobody recorded who wrote it, which the record's own header says is not
      // the same as "a model wrote it" — and compact view is where that distinction is invisible.
      const authored = records.filter((r) => r.author !== null).length;
      const unattributed = records.length - authored;
      return `${records.length} capabilit${records.length === 1 ? "y" : "ies"}, ` +
        `${unmet} with local checklist gaps; producer qualification is separate` +
        (unattributed > 0 ? `, ${unattributed} with no author recorded` : "");
    },
    react(selection) {
      // Follow a call selection to the capability that produced it, without rebuilding the list.
      // Null is a cleared selection, which is not a reason to move: a reader who dismissed a
      // highlight has not asked to be taken somewhere else.
      if (selection === null || selection.kind !== "call") return;
      const callID = selection.callID;
      const match = records.find((r) => r.usedBy?.includes(callID) === true);
      if (match && match.capabilityID !== selected) {
        selected = match.capabilityID;
        render();
      }
    },
  };
}

/**
 * The panel, as the dock sees it.
 *
 * `expresses: ["call"]` so selecting a run anywhere in the workbench brings the tool that produced it
 * forward. That is the link the requirement is really about: from a number in a result, to the
 * software behind it, to what was checked about that software.
 */
export const capabilityPanel: PanelDefinition = {
  type: "capability",
  get name() {
    return t("panel.capability");
  },
  minWidth: 300,
  minHeight: 220,
  expresses: ["call"],
  mount(body, context) {
    return mountCapability(body, context.run?.capabilities ?? [], context);
  },
};
