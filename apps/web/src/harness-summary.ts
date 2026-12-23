import { parseCanonicalJson } from "@imbra/client-contracts";
import { t } from "./i18n.js";
import { element } from "./panel-frame.js";

// CLI --json exports references, not the underlying receipts. A preview can check
// the shape of this envelope, but only the harness can replay a trusted store.
export const MAX_HARNESS_BYTES = 8 * 1024 * 1024;
const SHA256 = /^[a-f0-9]{64}$/;
const statuses = ["completed", "step_limit", "cancelled", "budget_exhausted", "provider_error"];

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function label(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 1024;
}
function digest(value: unknown): value is string {
  return typeof value === "string" && SHA256.test(value);
}
function receipt(value: unknown): boolean {
  return object(value) && value["schema_id"] === "imbra.harness.receipt/v1" &&
    value["schema_version"] === "1.0.0" && digest(value["content_sha256"]) &&
    value["artifact_id"] === "sha256:" + value["content_sha256"];
}

export function readHarnessSummary(text: string) {
  const invalid = new Error(t("research.harnessInvalid"));
  if (text.length > MAX_HARNESS_BYTES) throw invalid;
  let raw: unknown;
  try { raw = parseCanonicalJson(text); } catch { throw invalid; }
  if (!object(raw) || !digest(raw["digest"]) || !object(raw["run"])) throw invalid;
  const run = raw["run"];
  if (run["schema"] !== "imbra.harness.run/v1" || !label(run["session_id"]) ||
      !label(run["provider_id"]) || !label(run["harness_version"]) || !digest(run["request_sha256"]) ||
      !label(run["model"]) || typeof run["text"] !== "string" || run["text"].length > 2_000_000 ||
      typeof run["status"] !== "string" || !statuses.includes(run["status"]) ||
      !Array.isArray(run["receipts"]) || run["receipts"].length < 1 ||
      run["receipts"].length > 160 || !run["receipts"].every(receipt)) throw invalid;
  return {
    status: run["status"], model: run["model"], version: run["harness_version"],
    text: run["text"], receipts: run["receipts"].length, digest: raw["digest"],
  };
}

export function harnessPreview(summary: ReturnType<typeof readHarnessSummary>): HTMLElement {
  const title = t("research.harnessTitle");
  const article = element("article", "rw-answer harness-summary");
  article.setAttribute("aria-label", title);
  article.tabIndex = 0;
  const facts = element("dl", "rw-result-facts");
  const row = (name: string, value: string) => facts.append(element("dt", "", name), element("dd", "", value));
  row(t("research.harnessStatus"), t("research.harnessState", { status: summary.status }));
  row(t("research.harnessModel"), summary.model);
  row(t("research.harnessVersion"), summary.version);
  row(t("research.harnessReceipts"), String(summary.receipts));
  row(t("research.harnessDigest"), summary.digest);
  const card = element("div", "rw-result-summary");
  const notice = element("p", "", t("research.harnessNotice"));
  notice.id = "harness-preview-notice";
  article.setAttribute("aria-describedby", notice.id);
  card.append(element("h3", "", title), notice, facts);
  article.append(card, element("h4", "", t("research.harnessOutput")),
    element("p", "", summary.text || t("research.harnessEmpty")));
  return article;
}
