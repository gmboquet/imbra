import {
  chip,
  element,
  emptyState,
  label,
  type PanelDefinition,
} from "./panel-frame.js";
import { count } from "./presentation.js";
import { t } from "./i18n.js";

/**
 * An analysis can stop because it lacks data or an operation. Show the
 * reported reason, any next steps and which details are missing.
 */

export type GapStatus = "cannot-perform-yet" | "needs-data" | "insufficient-evidence";

export const GAP_STATUS_LABEL: Record<GapStatus, string> = {
  "cannot-perform-yet": "cannot perform yet",
  "needs-data": "needs data",
  "insufficient-evidence": "insufficient evidence",
};

export interface MissingCapability {
  name: string;
  /** What it would have to do, in a sentence somebody could build against. */
  wouldDo: string;
  /** How its output would be checked before anything used it. Absent means it cannot be promoted. */
  gate: string | null;
}

export interface MissingData {
  name: string;
  /** Where it would come from, when that is known. */
  from: string | null;
  /** Whether the licence or lane allows it here at all. */
  lane: string | null;
  /** How much the answer would move if it arrived. The reason this is a ranked list. */
  wouldResolve: string | null;
}

export interface GapReport {
  reportID: string;
  question: string;
  status: GapStatus;
  /** What was attempted before concluding this, so a refusal is not mistaken for not trying. */
  attempted: string[];
  missingCapabilities: MissingCapability[];
  missingData: MissingData[];
  /** The plan for closing it. A refusal without one is the failure this is distinguished from. */
  plan: string[];
  fromCallIDs: string[];
}

/**
 * Whether this refusal is the kind that counts as an answer.
 *
 * Four things make it one, and each is checked rather than taken on the report's word: something was
 * attempted, the gap is named, there is a plan, and every capability the plan proposes says how it
 * would be gated. A report missing any of them is still shown — hiding it would be the same erasure —
 * and says which parts it lacks.
 */
export function completeness(report: GapReport): { complete: boolean; missing: string[] } {
  const missing: string[] = [];
  if (report.attempted.length === 0) missing.push("what was attempted");
  if (report.missingCapabilities.length === 0 && report.missingData.length === 0) {
    missing.push("what is missing");
  }
  if (report.plan.length === 0) missing.push("a plan to close it");
  // A capability with no gate is a capability nobody could promote, which makes the plan unfinishable.
  if (report.missingCapabilities.some((item) => item.gate === null)) {
    missing.push("a gate for every proposed capability");
  }
  return { complete: missing.length === 0, missing };
}

/* ---------------------------------------------------------------------------------- the reading */

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((item): item is string => typeof item === "string") : [];

export function readGapReports(raw: unknown): GapReport[] {
  if (!isObject(raw)) return [];
  const list = Array.isArray(raw["gaps"]) ? raw["gaps"] : [];
  const statuses: GapStatus[] = ["cannot-perform-yet", "needs-data", "insufficient-evidence"];
  return list.flatMap((entry): GapReport[] => {
    if (!isObject(entry)) return [];
    const question = str(entry["question"]);
    if (question === null) return [];
    return [
      {
        reportID: str(entry["reportID"]) ?? question.slice(0, 40),
        question,
        status: statuses.find((item) => item === str(entry["status"])) ?? "cannot-perform-yet",
        attempted: strings(entry["attempted"]),
        missingCapabilities: (Array.isArray(entry["missingCapabilities"]) ? entry["missingCapabilities"] : [])
          .flatMap((item): MissingCapability[] => {
            if (!isObject(item)) return [];
            const name = str(item["name"]);
            return name === null
              ? []
              : [{ name, wouldDo: str(item["wouldDo"]) ?? "not stated", gate: str(item["gate"]) }];
          }),
        missingData: (Array.isArray(entry["missingData"]) ? entry["missingData"] : []).flatMap(
          (item): MissingData[] => {
            if (!isObject(item)) return [];
            const name = str(item["name"]);
            return name === null
              ? []
              : [
                  {
                    name,
                    from: str(item["from"]),
                    lane: str(item["lane"]),
                    wouldResolve: str(item["wouldResolve"]),
                  },
                ];
          },
        ),
        plan: strings(entry["plan"]),
        fromCallIDs: strings(entry["fromCallIDs"]),
      },
    ];
  });
}

/* ------------------------------------------------------------------------------------ the panel */

export const gapPanel: PanelDefinition = {
  type: "gap",
  get name() {
    return t("panel.gap");
  },
  minWidth: 260,
  minHeight: 180,
  expresses: ["call"],
  mount(body, context) {
    const reports = context.run?.gaps ?? [];
    const stage = element("div", "wb-stage wb-gap");
    body.append(stage);

    if (reports.length === 0) {
      stage.append(
        emptyState(
          context.run?.absences["gap"] ??
            t("geoscience.noRunIsLoadedSo2"),
        ),
      );
      return { subtitle: () => "no gap reports" };
    }

    for (const report of reports) {
      stage.append(reportCard(report, (callID) =>
        context.bus.publish({ kind: "call", callID }, context.instanceID),
      ));
    }

    const complete = reports.filter((report) => completeness(report).complete).length;
    const declined = count(reports.length, "declined question", "declined questions");
    return {
      subtitle: () => `${declined} · ${complete} complete`,
      compact: () => `${declined}. ${complete} of ${reports.length} gap reports complete.`,
      react: (selection) => {
        for (const card of stage.querySelectorAll<HTMLElement>(".wb-gap-card")) {
          card.classList.toggle(
            "is-selected",
            selection?.kind === "call" && (card.dataset["callIds"] ?? "").split(" ").includes(selection.callID),
          );
        }
      },
    };
  },
};

function reportCard(report: GapReport, select: (callID: string) => void): HTMLElement {
  const card = element("div", "wb-gap-card");
  card.dataset["callIds"] = report.fromCallIDs.join(" ");
  const verdict = completeness(report);

  const head = element("div", "wb-gap-head");
  head.append(chip(GAP_STATUS_LABEL[report.status].toUpperCase(), verdict.complete ? "good" : "warn"));
  const reportChip = verdict.complete
    ? chip("COMPLETE REPORT", "good")
    : chip(`MISSING ${verdict.missing.length}`, "bad");
  // The status indicates report completeness only.
  if (verdict.complete) {
    reportChip.setAttribute(
      "title",
      t("geoscience.theRefusalIsCompleteAnd") +
      t("geoscience.whetherAnyPredictionWasValidated"),
    );
  }
  head.append(reportChip);
  card.append(head);
  card.append(element("p", "wb-gap-question", report.question));

  if (!verdict.complete) {
    // Which parts are missing, named. A refusal that is not a complete report is a different result
    // from one that is, and the difference is the whole grading.
    card.append(
      element(
        "p",
        "wb-gap-incomplete",
        // Joined plainly. `join(", no ")` built "it has no what was attempted, no a plan to close
        // it" — the entries are phrases, not nouns that take an article.
        t("geoscience.thisDoesNotYetCount", { value: String(verdict.missing.length === 1
          ? verdict.missing[0]
          : t("geoscience.and", { join: verdict.missing.slice(0, -1).join("; "), at: String(verdict.missing.at(-1)) })) }),
      ),
    );
  }

  if (report.attempted.length > 0) {
    // What was tried, so a refusal is not mistaken for not having tried.
    card.append(section("attempted", report.attempted.map((line) => element("li", "", line))));
  }
  if (report.missingCapabilities.length > 0) {
    card.append(
      section(
        "capability missing",
        report.missingCapabilities.map((item) => {
          const line = element("li", "");
          line.append(element("span", "wb-gap-name", item.name));
          line.append(element("span", "wb-dim", item.wouldDo));
          line.append(
            item.gate === null
              ? chip("NO GATE", "bad")
              : element("span", "wb-gap-gate", t("geoscience.gatedBy", { gate: item.gate })),
          );
          return line;
        }),
      ),
    );
  }
  if (report.missingData.length > 0) {
    card.append(
      section(
        "data missing",
        report.missingData.map((item) => {
          const line = element("li", "");
          line.append(element("span", "wb-gap-name", item.name));
          if (item.from !== null) line.append(element("span", "wb-dim", t("geoscience.from", { from: item.from })));
          // The lane, because restricted data that cannot be used here is a different gap from data
          // nobody has fetched.
          if (item.lane !== null) line.append(chip(item.lane.toUpperCase(), "plain"));
          if (item.wouldResolve !== null) {
            line.append(element("span", "wb-gap-value", t("geoscience.wouldSettle", { wouldResolve: item.wouldResolve })));
          }
          return line;
        }),
      ),
    );
  }
  if (report.plan.length > 0) {
    card.append(section("plan", report.plan.map((line) => element("li", "", line))));
  }

  if (report.fromCallIDs.length > 0) {
    const calls = element("div", "wb-gap-calls");
    calls.append(label("from"));
    for (const callID of report.fromCallIDs) {
      const link = element("button", "wb-link", callID);
      (link as HTMLButtonElement).type = "button";
      link.addEventListener("click", () => select(callID));
      calls.append(link);
    }
    card.append(calls);
  }
  return card;
}

function section(name: string, items: readonly HTMLElement[]): HTMLElement {
  const box = element("div", "wb-gap-section");
  box.append(label(name));
  const list = element("ul", "wb-gap-list");
  for (const item of items) list.append(item);
  box.append(list);
  return box;
}
