import { t } from "./i18n.js";
import { mergeTokenUsage, type TokenUsage } from "./token-usage.js";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag); node.textContent = text; return node;
}
const number = (value: number | undefined): string => value === undefined ? t("usage.unknown") : value.toLocaleString();

/** One compact disclosure, with provider measurements distinct from budget accounting. */
export function renderTokenUsage(raw: TokenUsage): HTMLElement {
  const usage = mergeTokenUsage(undefined, raw)!;
  const root = el("details"); root.className = "post-manifest token-usage";
  root.dataset["disclosureKey"] = "token-usage";
  root.style.maxWidth = "100%"; root.style.overflowWrap = "anywhere";
  const snapshot = usage.ledgers.length === 1 && !usage.unavailable ? usage.ledgers[0] : undefined;
  root.append(el("summary", snapshot ? t("usage.summary", { remaining: number(snapshot.remainingTokens) }) : t("usage.title")));
  if (usage.unavailable) root.append(el("p", t("usage.unavailable")));
  root.append(el("p", t("usage.scope")));
  for (const ledger of usage.ledgers) {
    const section = el("section");
    section.append(el("p", t("usage.reported", { tokens: number(ledger.reportedTokens), calls: number(ledger.missingUsageCalls) })));
    section.append(el("p", t("usage.budget", { debit: number(ledger.debitedTokens), estimated: number(ledger.conservativeTokens),
      reserved: number(ledger.reservedTokens), remaining: number(ledger.remainingTokens), limit: number(ledger.limit) })));
    if (ledger.overshootTokens > 0) section.append(el("p", t("usage.overshoot", { tokens: number(ledger.overshootTokens) })));
    const identity = el("details"); identity.append(el("summary", t("usage.ledger")), el("p", `${ledger.ledgerId} · ${ledger.revision}`));
    section.append(identity); root.append(section);
  }
  const requests = el("details"); requests.dataset["disclosureKey"] = "token-requests";
  requests.append(el("summary", t("usage.requests", { count: number(usage.requests.length) })), el("p", t("usage.loaded")));
  if (usage.limited) requests.append(el("p", t("usage.limited")));
  for (const receipt of usage.requests) {
    const call = el("details"); call.dataset["disclosureKey"] = `token-request:${receipt.ledgerId}:${receipt.requestId}`;
    call.append(el("summary", `${receipt.servedModel ?? receipt.model} · ${t(`usage.${receipt.completeness}`)}`));
    call.append(el("p", t("usage.inputOutput", { input: number(receipt.reported.inputTokens), output: number(receipt.reported.outputTokens) })));
    if (receipt.dispatched === false) call.append(el("p", t(receipt.phase === "settled" ? "usage.released" : "usage.notDispatched")));
    call.append(el("p", receipt.responseObserved
      ? receipt.servedModel ? t("usage.substitution", { provider: receipt.provider, model: receipt.model, served: receipt.servedModel })
        : t("usage.responded", { provider: receipt.provider, model: receipt.model })
      : t("usage.noResponse", { provider: receipt.provider, model: receipt.model })));
    if (receipt.modelVersion) call.append(el("p", t("usage.version", { version: receipt.modelVersion })));
    call.append(el("p", t("usage.admission", { prompt: number(receipt.promptEstimate), output: number(receipt.outputReservation), debit: number(receipt.chargedTokens) })));
    const c = receipt.context;
    call.append(el("p", t("usage.context", { before: number(c.estimatedBefore), after: number(c.estimatedAfter),
      limit: number(c.inputLimit), window: number(c.windowTokens), dropped: number(c.droppedMessages) })));
    call.append(el("p", t("usage.basis")));
    const id = el("p", `${receipt.ledgerId} / ${receipt.requestId} · ${receipt.revision}`); id.style.overflowWrap = "anywhere";
    call.append(id); requests.append(call);
  }
  root.append(requests); return root;
}
