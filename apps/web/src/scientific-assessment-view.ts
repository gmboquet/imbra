import type { ScientificAssessment, ScientificCriterion } from "@imbra/client-contracts";
import { element } from "./panel-frame.js";
import type { VerifiedAssessments } from "./scientific-assessment-reader.js";
import { t } from "./i18n.js";

const words = (text: string) => text.replaceAll("_", " ");
function button(text: string, run: () => void): HTMLButtonElement {
  const node = element("button", "", text); node.type = "button"; node.addEventListener("click", run); return node;
}
function download(raw: Uint8Array, name: string): void {
  const url = URL.createObjectURL(new Blob([raw as Uint8Array<ArrayBuffer>], { type: "application/json" }));
  const link = element("a"); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function mountScientificAssessments(target: HTMLElement, verified: VerifiedAssessments): { destroy(): void } {
  const { collection, sources } = verified, root = element("section", "science-assessments");
  root.setAttribute("aria-label", t("research.scientificAssessments"));
  const heading = element("h3", "", t("research.scientificAssessments"));
  const binding = element("p", "science-binding", collection.binding
    ? t("research.recordedReceiptImportExternalSolver")
    : t("research.preparedPackageReadOnlyNot"));
  const counts = ["passed", "rejected", "pending", "not_evaluated", "unknown"].flatMap(verdict => {
    const count = collection.assessments.filter(a => a.numerical_assessment.verdict === verdict).length;
    return count ? [`${count} ${words(verdict)}`] : [];
  });
  const summary = element("p", "science-counts", t("research.assessmentsNumerical", { length: collection.assessments.length, join: counts.join(", ") }));
  const label = element("label", "science-picker", t("research.assessment")), select = element("select");
  select.setAttribute("aria-label", t("research.selectScientificAssessment"));
  for (const item of collection.assessments) { const option = element("option", "", `${item.label} · ${words(item.numerical_assessment.verdict)}`); option.value = item.id; select.append(option); }
  label.append(select);
  const detail = element("div", "science-detail"), receipt = element("div", "science-receipt"); receipt.hidden = true;
  root.append(heading, binding, summary, label, detail, receipt); target.replaceChildren(root);
  let active = collection.assessments[0]!;

  function openReceipt(item: ScientificAssessment, trigger: HTMLButtonElement, criterion?: ScientificCriterion): void {
    const raw = sources.get(item.source_receipt.sha256)!;
    detail.hidden = true; receipt.hidden = false; label.hidden = true;
    const back = button(t("research.backToAssessment"), () => { receipt.hidden = true; label.hidden = false; detail.hidden = false; trigger.focus(); });
    receipt.replaceChildren(back, element("h4", "", t("research.sourceReceipt", { label: item.label })), element("p", "science-note", t("research.fileIntegrityAndCriterionValues")));
    receipt.append(element("code", "science-digest", item.source_receipt.sha256));
    if (criterion) receipt.append(element("p", "science-locator", `${criterion.source.json_pointer} = ${String(criterion.value.value)}${criterion.unit ? ` ${criterion.unit}` : ""}`));
    receipt.append(button(t("research.downloadSourceReceipt"), () => download(raw, `receipt-${item.source_receipt.sha256.slice(0, 12)}.json`)));
    const full = new TextDecoder().decode(raw);
    receipt.append(element("pre", "science-source", full.slice(0, 50_000)));
    if (full.length > 50_000) receipt.append(element("p", "science-note", t("research.previewShortenedDownloadTheSource")));
    back.focus();
  }
  function render(item: ScientificAssessment): void {
    active = item; select.value = item.id; receipt.hidden = true; label.hidden = false; detail.hidden = false;
    detail.replaceChildren(element("h4", "", item.label));
    const statuses = element("div", "science-statuses");
    for (const [label, status, reason] of [
      ["Execution", item.execution.status, item.execution.reason],
      ["Numerical assessment", item.numerical_assessment.verdict, item.numerical_assessment.reason],
      ["Predictive assessment", item.predictive_assessment.verdict, item.predictive_assessment.reason],
    ] as const) {
      const box = element("section", `science-status science-status-${status}`);
      box.append(element("span", "science-label", label), element("strong", "", words(status)));
      if (reason) box.append(element("p", "", reason)); statuses.append(box);
    }
    detail.append(statuses);
    const uncertainty = item.uncertainty.weight_kind === "scenario" ? t("research.scenarioWeights") : t("research.bayesianBootstrapPredictiveWeights");
    detail.append(element("p", "science-uncertainty", (item.uncertainty.weights_available === false ? t("research.unavailableCalibratedFloodProbabilityNot", { uncertainty }) : t("research.calibratedFloodProbabilityNotSupplied", { uncertainty }))));
    const scope = element("dl", "science-scope");
    for (const [key, value] of Object.entries(item.scope)) {
      if (value !== null && typeof value === "object") continue;
      scope.append(element("dt", "", words(key)), element("dd", "", value === null ? t("research.notRecorded2") : String(value)));
    }
    detail.append(scope);
    if (item.limitations.length) { const limits = element("ul", "science-limits"); for (const text of item.limitations) limits.append(element("li", "", text)); detail.append(element("h5", "", t("research.limitsOfThisResult")), limits); }
    if (item.criteria.length) {
      detail.append(element("h5", "", t("research.recordedCriteria")));
      const criteria = element("div", "science-criteria");
      for (const c of item.criteria) {
        const row = element("div", "science-criterion");
        const compare = c.comparison ? ` · ${{ lt: "<", lte: "≤", eq: "=", gte: "≥", gt: ">" }[c.comparison.operator]} ${String(c.comparison.threshold)}` : "";
        const source = button(t("research.openCriterion", { id: c.id }), () => openReceipt(item, source, c));
        row.append(element("strong", "", `${c.id} · ${words(c.producer_verdict)}`), element("span", "", `${String(c.value.value)}${c.unit ? ` ${c.unit}` : ""}${compare}`), source); criteria.append(row);
      }
      detail.append(criteria);
    }
    const source = button(t("research.openSourceReceipt"), () => openReceipt(item, source)); detail.append(source);
    const edge = collection.lineage.find(edge => edge.result === item.id);
    if (edge) {
      const predecessor = collection.assessments.find(a => a.id === edge.predecessor)!;
      const line = element("div", "science-lineage"), prior = button(t("research.openPredecessor", { label: predecessor.label }), () => {
        render(predecessor);
        const back = button(t("research.backTo", { label: item.label }), () => { render(item); detail.querySelector<HTMLButtonElement>(".science-predecessor")?.focus(); });
        detail.prepend(back); back.focus();
      });
      prior.className = "science-predecessor"; line.append(element("p", "", edge.reason), prior); detail.append(line);
    }
    const metadata = element("details", "science-metadata"); metadata.append(element("summary", "", t("research.provenanceAndFullScope")));
    const identity = element("dl", "science-scope");
    for (const [key, value] of [
      ["Producer", item.producer], ["Producer run", item.external_identity.producer_run_id], ["Requested model", item.interpretation_model.requested ?? "Not recorded"], ["Reported model", item.interpretation_model.reported ?? "Not recorded"],
      ["Platform import run", collection.binding?.run_id ?? "Unbound"], ["Receipt digest", item.source_receipt.sha256],
    ]) identity.append(element("dt", "", key), element("dd", "", value));
    metadata.append(identity, element("pre", "science-source", JSON.stringify(item.scope, null, 2)));
    metadata.append(button(t("research.downloadOriginalAssessmentCollection"), () => download(sources.get(collection.source_collection.content_sha256)!, "producer-assessments.json")));
    detail.append(metadata);
  }
  select.addEventListener("change", () => render(collection.assessments.find(a => a.id === select.value) ?? active));
  render(active);
  return { destroy: () => root.remove() };
}
