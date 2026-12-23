import { scopeSummary } from "./record-scope.js";
import { chip, element, emptyState, errorState, type PanelContext, type PanelDefinition } from "./panel-frame.js";
import { t } from "./i18n.js";

/**
 * What each fitted capability was established on, and whether that establishment can be trusted.
 *
 * A model that serves traffic looks identical to one that does not, and a score looks identical
 * whether it was measured on held-out data or on data the model had already been shown. This is the
 * panel where those come apart.
 *
 * **`established` is a statement about the measurement, not about the capability.** Nothing here
 * knows which direction of a metric is good — that belongs to the promotion gate, which has an
 * incumbent to compare against. A specialist scoring 0.25 on 1,988 uncontaminated held-out cases is
 * *soundly measured* and probably unusable, and the row has to leave room for both.
 *
 * **`unchecked` is not `established`.** A fit whose evaluation split nobody recorded might be clean;
 * the point is that the record does not say, and the reading that looks reassuring must not be the
 * one it falls into by default.
 */

export interface Qualification {
  capabilityID: string;
  specialist: string;
  serving: boolean;
  standing: { standing: string; needs: string[]; because: string };
  contamination: { checked: string; overlap: number | null; because: string } | null;
  evaluation: { metric: string; score: number; n: number | null; on: { name: string } } | null;
}

export interface QualificationOptions {
  /** Absent on a gateway with no capability registry. */
  qualifications?(): Promise<{ qualifications: unknown[]; count: number; because: string }>;
}

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** How each standing should read. `established` is not "good" — it is "soundly measured". */
const TONE: Record<string, "plain" | "warn" | "bad" | "good"> = {
  established: "good",
  unchecked: "warn",
  not_established: "warn",
  contaminated: "bad",
  unevaluated: "plain",
};

export function readQualifications(raw: unknown): Qualification[] {
  const list = Array.isArray(raw) ? raw : object(raw) && Array.isArray(raw["qualifications"]) ? raw["qualifications"] : [];
  return list.flatMap((item): Qualification[] => {
    if (!object(item)) return [];
    const id = typeof item["capabilityID"] === "string" ? item["capabilityID"].trim() : "";
    const standing = object(item["standing"]) && typeof item["standing"]["standing"] === "string"
      ? {
          standing: item["standing"]["standing"],
          needs: Array.isArray(item["standing"]["needs"])
            ? item["standing"]["needs"].filter((n): n is string => typeof n === "string") : [],
          because: typeof item["standing"]["because"] === "string" ? item["standing"]["because"] : "",
        }
      : null;
    // A capability with no standing has not been judged, and rendering it as a row with an empty
    // verdict would read as a judgement of "nothing wrong".
    if (id === "" || standing === null) return [];
    const evaluation = object(item["evaluation"]) && typeof item["evaluation"]["metric"] === "string"
      && typeof item["evaluation"]["score"] === "number"
      ? {
          metric: item["evaluation"]["metric"],
          score: item["evaluation"]["score"],
          n: typeof item["evaluation"]["n"] === "number" ? item["evaluation"]["n"] : null,
          on: { name: object(item["evaluation"]["on"]) && typeof item["evaluation"]["on"]["name"] === "string"
            ? item["evaluation"]["on"]["name"] : "an unnamed set" },
        }
      : null;
    return [{
      capabilityID: id,
      specialist: typeof item["specialist"] === "string" ? item["specialist"] : id,
      serving: item["serving"] === true,
      standing,
      contamination: object(item["contamination"]) && typeof item["contamination"]["checked"] === "string"
        ? {
            checked: item["contamination"]["checked"],
            overlap: typeof item["contamination"]["overlap"] === "number" ? item["contamination"]["overlap"] : null,
            because: typeof item["contamination"]["because"] === "string" ? item["contamination"]["because"] : "",
          }
        : null,
      evaluation,
    }];
  });
}

function row(item: Qualification): HTMLElement {
  const line = element("div", "qual-row");
  const head = element("div", "qual-head");
  head.append(element("span", "qual-name", item.specialist));
  head.append(chip(item.standing.standing.replace(/_/g, " ").toUpperCase(), TONE[item.standing.standing] ?? "plain"));
  /*
   * The serving badge is the one a reader should see first.
   *
   * A specialist that is answering traffic and cannot be shown uncontaminated is a different
   * situation from one sitting unused in the same state, and the two look identical without this.
   */
  if (item.serving) head.append(chip("SERVING", item.standing.standing === "established" ? "good" : "bad"));
  line.append(head);

  if (item.evaluation !== null) {
    line.append(element("p", "qual-metric",
      t("panels.over", { metric: item.evaluation.metric, score: item.evaluation.score }) +
      t("panels.case", { value: item.evaluation.n === null ? t("panels.anUnrecordedNumberOf") : item.evaluation.n }) +
      (item.evaluation.n === 1 ? t("panels.from2", { name: item.evaluation.on.name }) : t("panels.sFrom", { name: item.evaluation.on.name }))));
  }
  line.append(element("p", "qual-why", item.standing.because));
  /*
   * The contamination sentence only when the standing does not already carry it.
   *
   * `standingOf` builds its own reason by quoting the contamination reason, so printing both put the
   * same words on screen twice — which reads as two separate findings and makes a row look longer
   * and more alarming than it is.
   */
  if (item.contamination !== null
    && item.contamination.checked !== "clean"
    && !item.standing.because.includes(item.contamination.because.slice(0, 40))) {
    line.append(element("p", "qual-why", item.contamination.because));
  }
  for (const need of item.standing.needs) {
    line.append(element("p", "qual-need", t("panels.needs", { need })));
  }
  return line;
}

export function mountQualification(
  body: HTMLElement,
  options: QualificationOptions,
  _context: PanelContext,
): { subtitle(): string; destroy(): void } {
  const stage = element("div", "wb-stage qual");
  body.append(stage);
  let subtitle = "reading…";

  if (options.qualifications === undefined) {
    stage.append(emptyState(
      t("panels.thisGatewayHasNoCapability") +
      t("panels.onWhichIsDifferentFrom")));
    subtitle = "no registry here";
    return { subtitle: () => subtitle, destroy: () => stage.remove() };
  }

  void options.qualifications()
    .then((read) => {
      const items = readQualifications(read);
      // Said outright, because an empty registry and an absent one read identically otherwise.
      if (items.length === 0) subtitle = "nothing fitted";
      stage.replaceChildren(element("p", "record-scope", scopeSummary((read as unknown as { scope?: unknown }).scope)));
      if (items.length === 0) {
        stage.append(emptyState(read.because));
        return;
      }
      const established = items.filter((i) => i.standing.standing === "established").length;
      const servingUnsound = items.filter((i) => i.serving && i.standing.standing !== "established");
      subtitle = `${established} of ${items.length} established`;
      stage.append(element("p", "qual-summary", read.because));
      if (servingUnsound.length > 0) {
        // Said once, at the top, because it is the finding a reader should not have to assemble by
        // reading every row.
        stage.append(element("p", "qual-alarm",
          (servingUnsound.length === 1 ? t("panels.specialistIsAnsweringTraffic", { length: servingUnsound.length }) : t("panels.specialistsAreAnsweringTraffic", { length: servingUnsound.length })) +
          t("panels.withoutASoundEstablishment") + servingUnsound.map((i) => i.specialist).join(", ") + "."));
      }
      for (const item of items) stage.append(row(item));
    })
    .catch(() => {
      stage.replaceChildren(errorState(t("panels.theCapabilityRegistryCouldNot"), "GET v1/capabilities/qualifications" /* i18n-exempt: an identifier, the same in every language */));
      // "nothing fitted" says the registry was read and held nothing. It was not read at all.
      subtitle = "could not be read";
    });

  return { subtitle: () => subtitle, destroy: () => stage.remove() };
}

export const qualificationPanel: PanelDefinition = {
  type: "qualification",
  get name() {
    return "Established on";
  },
  minWidth: 300,
  minHeight: 220,
  expresses: [],
  mount(body, context) {
    const options = (context.params["qualification"] ?? {}) as QualificationOptions;
    return mountQualification(body, options, context);
  },
};
