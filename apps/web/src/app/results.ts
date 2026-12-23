import { nothingHasRun } from "../workbench-models.js";
import { approvalChoices, approvalReason, standingTool } from "../interaction-model.js";
import { layout, operationOf, shapeOf } from "../decomposition.js";
import { t } from "../i18n.js";
import { install } from "./core.js";
import { $, element, formatBytes, effectsInWords, expiryInWords } from "./support.js";
import { openInBrowser } from "../external-link.js";

/*
 * A run's program, result, approvals and artifacts.
 */

declare module "./core.js" {
  interface WorkbenchApp {
    renderProgram(): void;
    renderResult(): void;
    showApprovalCount(waiting: number): void;
    renderApprovals(): void;
    renderArtifacts(): void;
  }
}

install({
  renderProgram(): void {
    const list = $<HTMLOListElement>(this.root, "#program-list");
    list.replaceChildren();
    const shapeLine = this.root.querySelector<HTMLElement>("#program-shape");
    // A daemon that has done nothing publishes a placeholder plan. Describing its shape would be
    // describing the shape of nothing; see nothingHasRun.
    if (nothingHasRun(this.state)) {
      if (shapeLine) shapeLine.textContent = t("app.nothingHasRunHereYet");
      return;
    }
    // The plan's shape, said once above it. A flat numbered list of operations threw away the two facts
    // the program actually carries — what waits on what, and which pieces became problems of their own —
    // so a run that broke a question into six and delegated three looked like a run that did one thing.
    const rows = layout(this.state.program.nodes as never);
    if (shapeLine) shapeLine.textContent = shapeOf(rows);

    for (const [index, row] of rows.entries()) {
      const node = row.node;
      const work = this.state.execution.work.find((item) => item.node_id === node.node_id);
      const item = element("li", undefined, "program-node");
      item.dataset["depth"] = String(row.depth);
      if (row.delegated) item.dataset["delegated"] = "true";
      const number = element("span", index + 1, "node-number");
      const body = element("div");
      body.append(
        element("strong", node.operation),
        element("span", operationOf(node as never), "muted"),
      );
      // Where the work went. A node that opened a problem of its own did not run a step; it handed the
      // step to somebody else, and a reader looking for what happened needs to follow it there.
      if (row.delegated) {
        body.append(element("span", "handed to another agent — opened its own problem", "muted"));
      }
      if (row.waitsFor.length > 0) {
        body.append(element("span", `waits for ${row.waitsFor.join(", ")}`, "muted"));
      }
      // A node with no work record has not been observed doing anything — which is not the same as
      // waiting to start. Defaulting to "pending" left "respond / deterministic synthesis / Pending"
      // sitting beside "Result: Satisfied" minutes after the answer had arrived, so the screen asserted
      // both that the run was finished and that it had not begun.
      const runFinished =
        this.state.execution.status !== "running" && this.state.execution.status !== "pending";
      const shown = work?.status ?? (runFinished ? "unchecked" : "pending");
      const status = element(
        "span",
        shown,
        `status ${shown}`,
      );
      status.setAttribute("aria-label", t("app.status", { textContent: status.textContent }));
      item.append(number, body, status);
      list.append(item);
    }
    $(this.root, "#program-revision").textContent = String(this.state.program.revision);
    // Short enough to read, whole on hover. A 36-character UUID sitting in the corner is not something
    // anybody reads — it is noise that makes the panel look like a debugger — but it is the one string
    // that identifies this run in a log, so it is kept where it can be copied rather than discarded.
    const run = this.root.querySelector<HTMLElement>("#run-id");
    if (run) {
      const id = this.state.execution.run_id;
      run.textContent = id === "" ? t("app.noneYet") : id.replace(/^run-/, "").slice(0, 8);
      run.title = id;
    }
  },

  renderResult(): void {
    const result = this.state.result;
    // Whether anything was actually looked at: a run that delegated has pieces the runtime assessed,
    // and one answered directly has none.
    const hasCheckedWork = (this.state.execution?.work?.length ?? 0) > 0;
    const idle = nothingHasRun(this.state);
    const active = this.state.execution.status === "running" || this.state.execution.status === "pending";
    const resultLabel = idle ? t("app.nothingYet") : active && result.output === null ? t("app.awaitingResult") : result.status;
    /*
     * No verdict where there has been nothing to judge.
     *
     * The daemon's placeholder Result carries `insufficient`, which is correct as a wire value and
     * wrong as the first word somebody reads: a workspace nobody has asked anything opens on a
     * failure. The status element keeps its place so the layout does not move when a run starts.
     */
    $(this.root, "#result-status").textContent = resultLabel;
    $(this.root, "#result-status").className = idle ? "status idle" : `status ${result.status}`;
    const limitations = $<HTMLUListElement>(this.root, "#limitations");
    // A heading with nothing under it reads as a panel that failed to load. "Nothing was held back" is
    // a different statement from silence, and it is the one that is true.
    /* An empty limitations list alone does not show that the answer was checked. */
    const nothingChecked =
      result.limitations.length === 0 &&
      result.unresolved.length === 0 &&
      (result.evidence?.length ?? 0) === 0 &&
      !hasCheckedWork;
    const nothingHeldBack =
      result.limitations.length === 0 && result.unresolved.length === 0
        ? [
            element(
              "li",
              nothingChecked
                ? active ? "The run is still in progress. No verification or final result has been recorded yet." : "No verification was recorded for this result. Review its sources and execution in Activity."
                : "Nothing was recorded as a limitation.",
              "empty-state",
            ),
          ]
        : [];
    if (idle) {
      limitations.replaceChildren(
        element("li", "Nothing has run here yet, so there is nothing to report.", "empty-state"),
      );
      $<HTMLUListElement>(this.root, "#evidence-list").replaceChildren(
        element("li", "Nothing has run here yet.", "empty-state"),
      );
      return;
    }
    limitations.replaceChildren(
      ...nothingHeldBack,
      ...result.limitations.map((item) => element("li", item)),
      ...result.unresolved.map((item) => element("li", `Unresolved: ${item}`)),
    );
    const evidence = $<HTMLUListElement>(this.root, "#evidence-list");
    evidence.replaceChildren();
    // Said rather than left blank. "Evidence artifacts" over an empty box is indistinguishable from a
    // panel that failed to load, and a run that produced no evidence is an ordinary, reportable state.
    if (result.evidence.length === 0) {
      evidence.append(element("li", active ? "No evidence artifacts have been recorded yet." : "No evidence artifacts were recorded for this run.", "empty-state"));
    }
    for (const item of result.evidence) {
      const row = element("li");
      row.append(
        element("strong", item.artifact_id),
        element("span", `${item.schema_id} · ${formatBytes(item.size_bytes)}`, "muted"),
      );
      evidence.append(row);
    }
  },

  /**
   * How many approvals are waiting, on Chat — where they are answered — and nothing when none are.
   *
   * Hide the badge when the chat has no pending approvals.
   */
  showApprovalCount(waiting: number): void {
    const badge = this.root.querySelector<HTMLElement>("#approval-count");
    if (!badge) return;
    badge.textContent = waiting > 0 ? String(waiting) : "";
    badge.hidden = waiting === 0;
  },

  renderApprovals(): void {
    this.renderResearchAttention();
    const inbox = $<HTMLDivElement>(this.root, "#approval-list");
    inbox.replaceChildren();
    if (this.state.approvals.length === 0) {
      inbox.append(element("p", "No approvals are waiting.", "empty-state"));
      this.showApprovalCount(0);
      return;
    }
    this.showApprovalCount(this.state.approvals.length);
    for (const approval of this.state.approvals) {
      const card = element("article", undefined, "approval-card");
      const heading = element("h3", approval.action);
      // Absent when it would only repeat the heading; see approvalReason.
      const explanation = approvalReason(approval.action, approval.reason);
      const reason = explanation === null ? null : element(explanation.includes("\n") ? "pre" : "p", explanation, "approval-detail");
      const scope = element(
        "p",
        `Would be allowed to: ${effectsInWords(approval.requested_authority.allowed_effects)} · ` +
          expiryInWords(approval.expires_at),
        "muted",
      );
      // "No rollback supplied" states an absence without saying whether it matters. It does: it means
      // this cannot be undone afterwards, which is the whole reason to read the card before answering.
      const rollback = element(
        "p",
        approval.rollback ?? "If you allow this, there is no recorded way to undo it.",
        "rollback",
      );
      const actions = element("div", undefined, "button-row");
      // A lapsed approval offers only a dismissal; see approvalChoices.
      const choices = approvalChoices(approval.expires_at);
      for (const { label, state, kind } of choices) {
        const button = element("button", label, kind);
        button.type = "button";
        button.addEventListener("click", () => this.decideApproval(approval, state));
        actions.append(button);
      }
      /*
       * The answer to being asked the same thing four times.
       *
       * A run that decomposes into four pieces asks four times to write four files, and every one has
       * to be answered inside three minutes or the piece fails. Offered only where it is safe to
       * offer: writes stay inside the workspace, and anything that reaches outside it — a subprocess —
       * is asked about every time however tedious that is, so no button here proposes otherwise.
       *
       * Beside the ordinary answers rather than instead of them, and quiet, because the considered
       * answer to one request is still the right default.
       */
      const standing = standingTool(approval.requested_authority.allowed_effects);
      if (standing !== null && choices.some((c) => c.state === "approved")) {
        const always = element("button", `Allow ${standing}s for the rest of this run`, "secondary");
        always.type = "button";
        always.title = t("app.recordedAndItEndsWhen");
        always.addEventListener("click", () => void this.standApproval(approval, standing));
        actions.append(always);
      }
      card.append(heading, ...(reason ? [reason] : []), scope, rollback, actions);
      inbox.append(card);
    }
  },

  renderArtifacts(): void {
    const body = $<HTMLTableSectionElement>(this.root, "#artifact-list");
    body.replaceChildren();
    for (const artifact of this.state.artifacts) {
      const row = document.createElement("tr");
      const identity = document.createElement("th");
      identity.scope = "row";
      // A link, and shortened. A 64-character hash printed in full told a reader nothing about which
      // file it was and could not be opened, copied or saved — the one thing a person wants from a
      // table of things a run produced.
      /*
       * A link only where there is something to open.
       *
       * `messenger-view.ts` already takes this position about attachments — a deployment that cannot
       * serve the bytes should say a file exists rather than offer a link to nothing — and this table
       * did not. Worse, it asked for the URL unconditionally, so a gateway that serves no bytes threw
       * here, took the whole of `render()` down with it, and left the application announcing that it
       * was not connected to a daemon it had just read from successfully.
       */
      const href = this.gateway.artifactUrl(artifact.artifact_id);
      const name = `${artifact.artifact_id.slice(0, 12)}…`;
      if (href === "") {
        const held = element("span", name);
        held.title = t("app.thisGatewayDoesNotServe", { artifact_id: artifact.artifact_id });
        identity.append(held);
      } else {
        const open = document.createElement("a");
        open.href = href;
        open.textContent = name;
        open.title = artifact.artifact_id;
        open.rel = "noreferrer";
        // A new tab, not this one. Following it in place replaced the entire workbench with a bare
        // page on the daemon's port containing one word, with no header and no way back except the
        // browser's Back button — which a desktop window does not obviously have.
        open.target = "_blank";
        // And in the desktop app, whose window has no second window to give it, in the person's browser.
        open.addEventListener("click", (event) => { if (openInBrowser(open.href)) event.preventDefault(); });
        identity.append(open);
      }
      row.append(
        identity,
        element("td", artifact.media_type),
        element("td", formatBytes(artifact.size_bytes)),
        element("td", `r${artifact.revision}`),
      );
      body.append(row);
    }
  },
});
