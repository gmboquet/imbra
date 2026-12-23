import { evidenceReviewDraft, type ResearchEvidence } from "./research-evidence.js";
import { requestResourcePreview } from "./resource-preview-events.js";
import { t } from "./i18n.js";

const node = (tag: string, text = "", className = ""): HTMLElement => {
  const el = document.createElement(tag); el.textContent = text; if (className) el.className = className; return el;
};
const val = (value: unknown): string => typeof value === "string" ? value : JSON.stringify(value);
function disclosure(label: string, key: string): HTMLDetailsElement {
  const details = document.createElement("details"); details.dataset["disclosureKey"] = key;
  details.append(node("summary", label)); return details;
}

export function renderResearchEvidence(brief: ResearchEvidence, draft?: (text: string) => void, artifactUrl?: ((id: string) => string) | null): HTMLElement {
  const card = node("section", "", "research-evidence"); card.setAttribute("aria-label", t("research.evidenceTitle"));
  const concerns = brief.facts.filter(f => f.attention);
  const heading = node("div", "", "research-evidence-heading");
  heading.append(node("strong", t("research.evidenceTitle")), node("span", t("research.evidenceCounts", { files: brief.sources.length, calculations: brief.calculations.length }), "muted"));
  card.append(heading, node("p", t("research.evidenceSeparate"), "muted"));
  if (brief.highlights?.length) {
    const highlights = node("div", "", "research-evidence-highlights");
    for (const id of brief.highlights) {
      const calculation = brief.calculations.find(c => c.id === id)!;
      const tile = node("div", "", "research-evidence-highlight");
      tile.append(node("strong", `[${id}] ${calculation.label.replaceAll("_", " ")}`),
        node("code", `${calculation.expression} = ${Number(calculation.result.toPrecision(8))}`));
      highlights.append(tile);
    }
    card.append(highlights, node("p", t("research.evidenceArithmeticReview"), "muted"));
  }
  if (concerns.length) {
    const issues = node("div", "", "research-evidence-concerns");
    issues.append(node("strong", t("research.evidenceConcerns", { count: concerns.length })));
    const list = node("ul");
    for (const f of concerns.slice(0, 6)) list.append(node("li", `[${f.id}] ${f.pointer.split("/").at(-1)?.replaceAll("_", " ")} = ${val(f.value)}`));
    if (concerns.length > 6) list.append(node("li", t("research.evidenceMoreConcerns", { count: concerns.length - 6 })));
    issues.append(list); card.append(issues);
  }
  if (brief.calculations.length) {
    const details = disclosure(t("research.evidenceCompare", { count: brief.calculations.length }), "evidence-calculations");
    details.append(node("p", t("research.evidenceCalculatedFrom"), "muted"));
    for (const c of brief.calculations) {
      const row = node("div", "", "research-evidence-calculation");
      row.append(node("strong", `[${c.id}] ${c.label.replaceAll("_", " ")}`), node("code", `${c.expression} = ${Number(c.result.toPrecision(8))}`));
      const provenance = disclosure(t("research.evidenceInputsLimits"), `calculation-${c.id}`);
      for (const i of c.inputs) provenance.append(node("p", `${i.source}#${i.pointer} = ${i.value}`));
      provenance.append(node("p", c.scope)); row.append(provenance); details.append(row);
    }
    card.append(details);
  }
  const sources = disclosure(t("research.evidenceInspect", { count: brief.facts.length }), "evidence-sources");
  sources.append(node("p", brief.scope, "muted"));
  for (const source of brief.sources) {
    const file = disclosure(`${source.id} · ${source.label}`, `evidence-source-${source.id}`);
    const identity = node("p", t("research.evidenceDigest", { digest: source.sha256 }), "research-evidence-identity");
    file.append(identity);
    if (artifactUrl) {
      const open = document.createElement("button"); open.type = "button"; open.textContent = t("research.evidenceOpenSource");
      open.addEventListener("click", () => requestResourcePreview(open, { kind: "text", artifactId: source.sha256,
        label: source.label, href: artifactUrl(source.sha256), mediaType: "application/json", sizeBytes: source.bytes }));
      file.append(open);
    }
    const rows = brief.facts.filter(f => f.source === source.id);
    const notes = rows.filter(f => f.kind === "limit" || f.attention);
    if (notes.length) {
      const list = node("ul", "", "research-evidence-limits");
      for (const f of notes) list.append(node("li", `[${f.id}] ${f.pointer}: ${val(f.value)}`));
      file.append(list);
    }
    const table = node("table"); const head = node("thead"), tr = node("tr");
    for (const label of [t("research.evidenceRef"), t("research.evidenceLocation"), t("research.evidenceReported")]) { const th = node("th", label); th.setAttribute("scope", "col"); tr.append(th); }
    head.append(tr); table.append(head); const body = node("tbody");
    for (const f of rows) {
      const row = node("tr"); row.dataset["evidenceRef"] = f.id;
      for (const text of [f.id, f.pointer || "/", val(f.value)]) row.append(node("td", text));
      body.append(row);
    }
    table.append(body); const frame = node("div", "", "research-evidence-table"); frame.tabIndex = 0;
    frame.setAttribute("role", "region"); frame.setAttribute("aria-label", t("research.evidenceReportedValues", { label: source.label })); frame.append(table); file.append(frame);
    if (source.omitted) file.append(node("p", t("research.evidenceOmitted", { count: source.omitted }), "muted"));
    sources.append(file);
  }
  for (const gap of brief.gaps) sources.append(node("p", gap, "research-evidence-gap"));
  card.append(sources);
  if (draft && brief.sources.length) {
    const button = document.createElement("button"); button.type = "button"; button.textContent = t("research.evidenceDraftQuestions");
    button.addEventListener("click", () => draft(evidenceReviewDraft(brief))); card.append(button);
  }
  return card;
}
