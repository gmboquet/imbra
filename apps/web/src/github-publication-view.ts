import type { ClientGateway } from "./gateway.js";
import type { GitHubConnection, GitHubStatus } from "./code-project-state.js";
import { externalLink } from "./external-link.js";
import { t } from "./i18n.js";
import { publicationBlock, publicationInput, readPublicationEnvelope, readPublications, samePublication,
  type PublicationDraft, type PublicationReview } from "./github-publication.js";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = ""): HTMLElementTagNameMap[K] => {
  const n = document.createElement(tag); n.textContent = text; return n;
};
const label = (name: string, field: HTMLElement): HTMLLabelElement => { const n = el("label", name); n.append(field); return n; };
const fact = (root: HTMLElement, name: string, value: string): void => { root.append(el("dt", name), el("dd", value)); };
const stateName = (state: PublicationReview["state"]): string => ({ prepared: t("teamrun.publicationPrepared"), publishing: t("teamrun.publicationPublishing"), uncertain: t("teamrun.publicationUncertain"), published: t("teamrun.publicationPublished") })[state];

/** One store per repository survives closing the dialog and switching projects. */
export function mountGitHubPublication(root: HTMLElement, project: string, connection: GitHubConnection, gateway: ClientGateway, state: PublicationDraft) {
  const section = el("details"); section.className = "team-github-publication";
  section.append(el("summary", t("teamrun.publicationTitle")), el("p", t("teamrun.publicationHelp")));
  const refresh = el("button", t("teamrun.publicationRefresh")); refresh.type = "button";
  const message = el("p"), gate = el("p"), form = el("form"), branch = el("input"), title = el("input"), body = el("textarea");
  message.setAttribute("role", "status"); branch.required = title.required = true; branch.maxLength = title.maxLength = 200; body.maxLength = 20000; body.rows = 4;
  branch.autocomplete = "off"; branch.spellcheck = false; branch.placeholder = t("actions.example");
  branch.value = state.input.branch; title.value = state.input.title; body.value = state.input.body;
  const prepare = el("button", t("teamrun.publicationPrepare")); prepare.type = "submit";
  form.append(label(t("teamrun.publicationBranch"), branch), label(t("teamrun.publicationPRTitle"), title), label(t("teamrun.publicationBody"), body), prepare);
  const review = el("div"), history = el("details"); history.append(el("summary", t("teamrun.publicationHistory")));
  const records = el("div"); history.append(records);
  section.append(refresh, message, gate, form, review, history); root.append(section);
  let disposed = false;
  const notify = (): void => { for (const listener of state.listeners) listener(); };
  const outstanding = (): boolean => state.prepareUnknown || state.uncertain.size > 0 || state.records.some(r => r.state === "uncertain" || r.state === "publishing");
  function retain(value: PublicationReview): void {
    const previous = state.records.find(r => r.id === value.id);
    if (previous && !samePublication(previous, value)) throw new Error(t("teamrun.publicationInvalid"));
    state.records = [value, ...state.records.filter(r => r.id !== value.id)];
  }
  function render(): void {
    if (disposed) return;
    const busy = state.pending !== null, block = publicationBlock(state.status);
    branch.disabled = title.disabled = body.disabled = busy;
    refresh.disabled = busy; prepare.disabled = busy || !state.ready || outstanding() || !!block || !branch.value || !title.value.trim();
    message.textContent = state.message;
    gate.textContent = outstanding() ? t("teamrun.publicationReconcileFirst") : block ?? t("teamrun.publicationReviewReady");
    review.replaceChildren(); records.replaceChildren();
    if (state.review) renderReview(state.review);
    if (!state.records.length) records.append(el("p", state.ready ? t("teamrun.publicationEmpty") :
      state.pending === "refresh" ? t("teamrun.publicationLoading") : t("teamrun.publicationUnavailable")));
    for (const item of state.records) {
      const row = el("div"); row.className = "team-publication-record";
      row.append(el("p", `${stateName(state.uncertain.has(item.id) ? "uncertain" : item.state)} · ${item.branch}`), el("p", `${t("teamrun.publicationRecordedHead")}: ${item.head}`));
      if (item.pullRequest) row.append(externalLink(item.pullRequest.url, t("teamrun.publicationOpenPR", { number: item.pullRequest.number })));
      const inspect = el("button", t("teamrun.publicationOpenReview")); inspect.type = "button"; inspect.disabled = busy;
      inspect.addEventListener("click", () => { state.review = item; state.message = ""; notify(); }); row.append(inspect); records.append(row);
    }
  }
  function renderReview(value: PublicationReview): void {
    review.append(el("h4", t("teamrun.publicationExactReview")));
    const facts = el("dl"); facts.className = "team-project-facts";
    for (const [name, val] of [[t("teamrun.githubRepository"), value.repository], [t("teamrun.publicationBranch"), value.branch], [t("teamrun.publicationBase"), value.base],
      [t("teamrun.publicationRecordedHead"), value.head], [t("teamrun.publicationBaseCommit"), value.expectedBase],
      [t("teamrun.publicationExpectedBranch"), value.expectedBranch ?? t("teamrun.publicationNewBranch")], [t("teamrun.publicationReviewId"), value.id]]) fact(facts, name!, val!);
    review.append(facts, el("h4", t("teamrun.publicationPRTitle")), el("p", value.title), el("h4", t("teamrun.publicationBody")), el("pre", value.body || t("teamrun.publicationNoBody")),
      el("h4", t("teamrun.paths")), el("pre", value.paths.join("\n")), el("h4", t("teamrun.publicationExactPatch")));
    const patch = el("pre", value.patch); patch.className = "team-publication-patch"; patch.tabIndex = 0; patch.setAttribute("aria-label", t("teamrun.publicationExactPatch")); review.append(patch);
    if (value.state === "published") {
      review.append(el("p", t("teamrun.publicationHistorical")), el("p", value.pullRequest?.draft ? t("teamrun.publicationDraftReceipt") : t("teamrun.publicationReadyReceipt")));
      if (value.pullRequest) review.append(externalLink(value.pullRequest.url, t("teamrun.publicationOpenPR", { number: value.pullRequest.number })));
      return;
    }
    const reconcile = state.uncertain.has(value.id) || value.state === "uncertain" || value.state === "publishing";
    const block = publicationBlock(state.status, value, reconcile);
    review.append(el("p", reconcile ? t("teamrun.publicationRetryHelp") : t("teamrun.publicationSendHelp")));
    if (block) review.append(el("p", block));
    const publish = el("button", reconcile ? t("teamrun.publicationRetry") : t("teamrun.publicationPublish")); publish.type = "button";
    publish.disabled = !!state.pending || !state.ready || !!block || (!reconcile && outstanding());
    publish.addEventListener("click", () => { void send(value); }); review.append(publish);
  }
  async function refreshRecords(explicit: boolean): Promise<void> {
    if (state.pending) return;
    state.pending = "refresh"; state.message = t("teamrun.publicationLoading"); notify();
    try {
      const values = readPublications(await gateway.githubPublications(project), connection);
      for (const value of values) {
        const previous = state.records.find(r => r.id === value.id);
        if (previous && !samePublication(previous, value)) throw new Error(t("teamrun.publicationInvalid"));
      }
      // A missing unknown review is not evidence that no remote effect happened.
      state.records = [...values, ...state.records.filter(r => state.uncertain.has(r.id) && !values.some(v => v.id === r.id))];
      for (const value of values) if (value.state === "prepared" || value.state === "published") state.uncertain.delete(value.id);
      if (state.review) state.review = state.records.find(r => r.id === state.review!.id) ?? null;
      if (explicit) state.prepareUnknown = false;
      state.ready = true; state.message = t("teamrun.publicationRefreshed");
    } catch (error) { state.ready = false; state.message = `${t("teamrun.publicationUnavailable")} ${error instanceof Error ? error.message : ""}`; }
    finally { state.pending = null; notify(); }
  }
  for (const field of [branch, title, body]) field.addEventListener("input", () => {
    state.input = { branch: branch.value, title: title.value, body: body.value }; state.review = null; notify();
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (state.pending || !state.ready || outstanding() || publicationBlock(state.status)) return;
    let input;
    try { input = publicationInput(state.input, connection); }
    catch (error) { state.message = (error as Error).message; notify(); return; }
    state.pending = "prepare"; state.message = t("teamrun.publicationPreparing"); notify();
    void gateway.prepareGitHubPublication(project, input).then(raw => {
      const value = readPublicationEnvelope(raw, connection);
      if (value.state !== "prepared" || value.branch !== input.branch || value.title !== input.title || value.body !== input.body) throw new Error(t("teamrun.publicationInvalid"));
      retain(value); state.review = value; state.message = publicationBlock(state.status, value) ?? t("teamrun.publicationPreparedHelp");
    }).catch(error => { state.prepareUnknown = true; state.message = `${t("teamrun.publicationPrepareFailed")} ${error instanceof Error ? error.message : ""}`; })
      .finally(() => { state.pending = null; notify(); });
  });
  async function send(value: PublicationReview): Promise<void> {
    const reconcile = state.uncertain.has(value.id) || value.state === "uncertain" || value.state === "publishing";
    if (state.pending || !state.ready || value.state === "published" || publicationBlock(state.status, value, reconcile) || (!reconcile && outstanding())) return;
    state.pending = "publish"; state.message = t("teamrun.publicationSending"); notify();
    try {
      const result = readPublicationEnvelope(await gateway.publishGitHubPublication(project, value.id), connection);
      if (!samePublication(value, result)) throw new Error(t("teamrun.publicationInvalid"));
      retain(result); state.review = result;
      if (result.state === "published") { state.uncertain.delete(value.id); state.message = t("teamrun.publicationDone"); }
      else { state.uncertain.add(value.id); state.message = t("teamrun.publicationUnknown"); }
    } catch (error) {
      state.uncertain.add(value.id); state.message = `${t("teamrun.publicationUnknown")} ${error instanceof Error ? error.message : ""}`;
    } finally { state.pending = null; notify(); }
  }
  refresh.addEventListener("click", () => { void refreshRecords(true); });
  state.listeners.add(render); state.status = null; render(); void refreshRecords(false);
  return { updateStatus(status: GitHubStatus | null): void { state.status = status; notify(); }, dispose(): void { disposed = true; state.listeners.delete(render); } };
}
