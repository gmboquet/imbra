/** A change receipt cannot establish the full context. */
import { t } from "./i18n.js";
export interface ContextReceipt {
  type: "snapshot" | "change";
  payload: Record<string, unknown>;
  recordedEvent?: { id: string; streamId: string; sequence: number };
}
type Entry = Record<string, unknown>;
const rows = (value: unknown): Entry[] => Array.isArray(value)
  ? value.filter((row): row is Entry => !!row && typeof row === "object" && !Array.isArray(row)) : [];
const text = (value: unknown, fallback: string): string => typeof value === "string" && value.trim() ? value : fallback;
const count = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, content = "", cls = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag); node.textContent = content; node.className = cls; return node;
}
/**
 * Entries that read the same, each said once with how many there are.
 *
 * Each passage of a file is its own entry, labelled with the file, so a three-row table read
 * "gauges.csv (read from the file)" four times over in a list of eight (2026-09-30). The heading still
 * counts every entry.
 */
export function collapsedEntries(entries: readonly Entry[], detail: (entry: Entry) => string): Array<{ entry: Entry; times: number }> {
  const seen = new Map<string, { entry: Entry; times: number }>();
  for (const entry of entries) {
    const key = JSON.stringify([entry["kind"] ?? null, entry["label"] ?? null, detail(entry)]);
    const held = seen.get(key);
    if (held) held.times += 1;
    else seen.set(key, { entry, times: 1 });
  }
  return [...seen.values()];
}

export function renderContextReceipt(receipt: ContextReceipt): HTMLElement {
  const p = receipt.payload, snapshot = receipt.type === "snapshot";
  const available = rows(p[snapshot ? "included" : "entered"]), missing = rows(p[snapshot ? "excluded" : "left"]);
  const root = el("section", "", "context-receipt"); root.setAttribute("aria-label", t("research.contextCoverage"));
  root.append(el("strong", missing.length ? `${missing.length} ${snapshot ? t("research.leftOut2") : t("research.removedFromContext")}` : t("research.checkCoverageForYourTask"), "context-status"));
  // What a message was given says so in its heading; only a list of changes needs a line saying what it is.
  if (!snapshot) root.append(el("p", t("research.thisReceiptShowsChangesSince"), "muted"));
  const groups = el("div", "", "context-groups");
  const group = (title: string, entries: Entry[], absent: string, missingGroup = false) => {
    const section = el("section", "", missingGroup ? "context-missing" : "context-available"); section.append(el("h4", `${title} · ${entries.length}`));
    if (!entries.length) section.append(el("p", absent, "muted"));
    const detail = (entry: Entry): string => missingGroup ? text(entry["because"], t("research.reasonNotReported")) : text(entry["transformation"], "Transformation not reported");
    for (const { entry, times } of collapsedEntries(entries, detail)) {
      const row = el("div", "", "context-source");
      const label = text(entry["label"], t("research.unnamedSource"));
      row.append(el("span", text(entry["kind"], "Source").replaceAll("_", " "), "context-kind"), el("strong", times > 1 ? `${label} ×${times}` : label),
        el("span", detail(entry), "muted"));
      section.append(row);
    }
    groups.append(section);
  };
  group(snapshot ? t("research.availableToThisMessage") : t("research.added"), available, t("research.noEntriesReported"));
  group(snapshot ? t("research.leftOut") : t("research.removed"), missing, t("research.nothingLeftOut"), true);
  root.append(groups);
  const retreated = count(p["retreated"]);
  if (retreated) root.append(el("p", t("research.piecesWereSummarizedCheckThat", { retreated }), "context-status"));
  root.append(el("p", t("research.needMoreContextAttachA"), "muted"));
  const ask = el("button", t("research.checkWhatEvidenceIsMissing"), "secondary"); ask.type = "button";
  ask.dataset["contextQuestion"] = `Check whether there is enough evidence to answer my last question. Identify missing or unsupported source material${missing.length ? `, including ${missing.map(entry => text(entry["label"], "unnamed source")).join(", ").slice(0, 900)}` : ""}. Retrieve what is available and tell me what I need to add. Keep uncertainty explicit.`;
  root.append(ask);
  const technical = el("details"); technical.dataset["disclosureKey"] = "context-size"; technical.append(el("summary", t("research.modelAndContextSize")));
  const total = count(p[snapshot ? "total_tokens" : "tokens_after"]), budget = count(p["budget_tokens"]);
  const estimated = p["total_tokens_estimated"] === true, accountingNote = text(p["token_accounting_note"], "");
  technical.append(el("p", `${text(p["receiving_model"], t("research.modelNotReported"))} · ${total === null ? t("research.sizeNotReported") : (estimated ? t("research.estimatedTokens", { toLocaleString: total.toLocaleString() }) : t("research.tokens", { toLocaleString: total.toLocaleString() }))}${budget === null ? "" : t("research.capacity", { toLocaleString: budget.toLocaleString() })}`));
  if (accountingNote) technical.append(el("p", accountingNote, "context-accounting-note muted"));
  // A scoped entry ledger must not masquerade as measured whole-prompt window usage.
  if (snapshot && total !== null && budget !== null && budget > 0 && !accountingNote) {
    const meter = el("meter"); meter.min = 0; meter.max = budget; meter.value = Math.min(total, budget);
    meter.setAttribute("aria-label", estimated ? t("research.estimatedContextWindowUseNot") : t("research.contextWindowUseNotEvidence")); technical.append(meter);
    if (total > budget) technical.append(el("p", t("research.theReportedContextExceedsThe")));
  }
  technical.append(el("p", accountingNote ? t("research.theRecordedSizeDoesNot") : t("research.windowUsageMeasuresSizeIt"), "muted")); root.append(technical);
  return root;
}
