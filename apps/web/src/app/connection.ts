import {
  connectionSummary,
  publicError,
  readOperationalHealth,
  recoveryAdvice,
  submissionNotice,
} from "../operational-health.js";
import { dateIn, t } from "../i18n.js";
import { appendGatewaySettings } from "../local-session.js";
import { install } from "./core.js";
import { element } from "./support.js";

/*
 * The connection to the daemon, said in the status bar and in Settings.
 */

declare module "./core.js" {
  interface WorkbenchApp {
    showConnection(reachable: boolean, because?: "timeout" | "unreachable"): void;
    showConnectionLine(reachable: boolean): void;
    renderConnectionDetails(health: ReturnType<typeof readOperationalHealth>, complaint: string | null): void;
  }
}

install({
  /**
   * Say whether the daemon is answering.
   *
   * In the sidebar rather than in a toast: a toast is a thing that happened, and this is a condition
   * that persists. It has to be visible at the moment somebody is about to trust what is on screen.
   */
  showConnection(reachable: boolean, because: "timeout" | "unreachable" = "unreachable"): void {
    const changed = this.connected !== reachable;
    this.connected = reachable;
    this.disconnectedBecause = reachable ? null : because;
    if (reachable) {
      // A successful read ends the retry schedule and resets the backoff, so the next outage starts
      // from a short delay rather than the long one the previous outage ended on.
      if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
      this.reconnectDelay = 0;
      const status = this.root.querySelector<HTMLElement>("#application-status");
      if (status?.dataset["noticeKind"] === "workbench-connection") {
        status.textContent = ""; status.classList.remove("error");
        delete status.dataset["noticeKind"];
        this.root.querySelector("#application-diagnostics")?.remove();
      }
    }
    // Keep local work reachable while the first connection is pending. After a
    // successful read preserve the actual views, including edits made during an outage.
    this.root.dataset["connected"] = String(reachable);
    this.root.dataset["loaded"] = String(!!this.workbenchRead);
    const chat = this.root.querySelector<HTMLElement>("#messenger-composer");
    if (chat && changed && this.state) this.renderRunControls();
    if (chat && !chat.querySelector(".draft-connection")) {
      const hint = element("div", undefined, "draft-connection");
      const details = element("button", t("app.connectionDetails"));
      details.type = "button";
      details.addEventListener("click", () => this.root.querySelector<HTMLButtonElement>("#open-connection-details")?.click());
      hint.append(element("span", t("shell.chatDraft")), details);
      chat.prepend(hint);
    }
    for (const view of ["info", "team", "resources", "knowledge"]) {
      const panel = this.root.querySelector<HTMLElement>("#panel-" + view);
      if (!panel) continue;
      const previous = panel.querySelector<HTMLElement>(".workspace-offline");
      if (reachable) {
        previous?.remove();
        delete panel.dataset["offlineExpanded"];
        continue;
      }
      if (this.workbenchRead || previous || panel.dataset["offlineExpanded"]) continue;
      const card = element("section", undefined, "workspace-offline");
      const buttons = element("div", undefined, "button-row");
      const retry = element("button", t("app.recheckConnection"), "primary");
      retry.type = "button";
      retry.addEventListener("click", async () => {
        retry.disabled = true;
        try { await this.refresh(true); } finally { retry.disabled = false; }
      });
      const research = element("button", t("shell.offlineResearch"), "secondary");
      research.type = "button";
      research.addEventListener("click", () => this.showView("research"));
      const expand = element("button", t("shell.offlineShow"), "secondary");
      expand.type = "button";
      expand.addEventListener("click", () => {
        panel.dataset["offlineExpanded"] = "true";
        card.remove();
        panel.querySelector<HTMLElement>("h2")?.focus();
      });
      buttons.append(retry, research, expand);
      card.append(element("h3", t("shell.offlineTitle")), element("p", t("shell.offlineHelp")), buttons);
      (panel.querySelector(".view-body") ?? panel).append(card);
    }
    this.showConnectionLine(reachable);
  },

  showConnectionLine(reachable: boolean): void {
    const line = this.root.querySelector<HTMLElement>("#connection-state");
    if (!line) return;
    line.dataset["reachable"] = String(reachable);
    const complaint = this.gateway.sessionComplaint ?? null;
    /*
     * A gateway that ran out of time is not a gateway that is not there.
     *
     * The request layer already separates the two and says so in its own comment; this line threw the
     * distinction away and told somebody to start a daemon that was running — it was loading 32,418
     * stored items, which takes minutes, and during that it answers nothing. Sending them to start a
     * process that is already up is worse than saying nothing, because the obvious next move is to
     * start a second one.
     */
    const health = readOperationalHealth(this.state?.session?.extensions?.["imbra.app:operational_health"]);
    this.renderSubmissionNotices();
    const said = connectionSummary(reachable, this.gateway.where, health, this.disconnectedBecause === "timeout") +
      (complaint === null ? "" : t("app.theSessionFormatIsIncompatible"));
    this.renderConnectionDetails(health, complaint);
    const healthy = reachable && complaint === null && health.history === "ready" && health.submission === "ready";
    const needsAttention = complaint || health.history === "degraded" || health.submission === "blocked";
    const shown = reachable
      ? t(needsAttention ? "shell.attentionLabel" : "app.connectedShort")
      : t(this.disconnectedBecause === "timeout" ? "shell.connectingLabel" : "shell.offlineLabel");
    line.dataset["state"] = healthy ? "ready" : "attention";
    line.title = said;
    if (line.getAttribute("aria-label") !== said) line.setAttribute("aria-label", said);
    if (line.textContent !== shown) line.textContent = shown;
  },

  renderConnectionDetails(health: ReturnType<typeof readOperationalHealth>, complaint: string | null): void {
    const settings = this.root.querySelector<HTMLElement>("#panel-admin");
    if (!settings) return;
    let section = settings.querySelector<HTMLElement>("#connection-details");
    if (!section) {
      section = element("section", undefined, "workspace-connection-health"); section.id = "connection-details";
      section.setAttribute("aria-label", t("app.connectionDetails"));
      section.append(element("h3", t("app.connections")));
      const summary = element("p"); summary.id = "connection-health-summary"; summary.setAttribute("role", "status");
      const advice = element("p"); advice.id = "connection-health-advice";
      const submission = element("p"); submission.id = "connection-submission-status";
      const retry = element("button", t("app.recheckConnection")) as HTMLButtonElement; retry.type = "button";
      retry.addEventListener("click", async () => { retry.disabled = true; try { await this.refresh(true); } finally { retry.disabled = false; } });
      /*
       * Only the check. A "Workspace connection" button sat beside it, found on 2026-09-29: a team's
       * connection at the top of the page for somebody working alone, and a second way into the Team
       * workspace section, which keeps its own.
       */
      const buttons = element("div", undefined, "button-row"); buttons.append(retry);
      section.append(summary, advice, submission, buttons);
      appendGatewaySettings(this.root, section, () => !!(this.sending || this.liveRun() || this.attachments?.length || this.draftFiles?.size));
      // First on the page: in the framed page's body when the page is framed, under its heading when not.
      const body = settings.querySelector<HTMLElement>(".view-body");
      if (body) body.prepend(section); else settings.querySelector("h2")?.after(section);
    }
    const summary = section.querySelector<HTMLElement>("#connection-health-summary");
    // The states in the reader's words: "历史：ready；提交：ready" left the daemon's own spelling in the sentence.
    const state = (value: string): string => ({ ready: t("app.healthReady"), degraded: t("app.healthDegraded"), blocked: t("app.healthBlocked"), unchecked: t("app.healthUnchecked") } as Record<string, string>)[value] ?? value;
    const offline = this.disconnectedBecause != null;
    const said = offline ? connectionSummary(false, this.gateway.where, health, this.disconnectedBecause === "timeout")
      : t("app.mainWorkbenchHistorySubmission", { value: this.gateway.where.trim() || t("app.thisWorkspaceAddressNotReported"), history: state(health.history), submission: state(health.submission) }) +
      (health.checkedAt ? t("app.checked", { checkedAt: dateIn(health.checkedAt) }) : "") + (complaint ? t("app.sessionCompatibility", { complaint }) : "");
    if (summary && summary.textContent !== said) summary.textContent = said;
    const advice = section.querySelector<HTMLElement>("#connection-health-advice");
    const healthMessage = health.history === "degraded" || health.submission === "blocked"
      ? publicError(health.message) : health.message;
    // Only when something needs attention. Healthy, it was two sentences under the status line
    // ("Event history passed integrity and write-access checks. Readiness is reported by the runtime…")
    // saying nothing anybody had to act on.
    const healthy = health.history === "ready" && health.submission === "ready" && health.action === "none";
    if (advice) {
      advice.textContent = offline ? t(this.disconnectedBecause === "timeout" ? "shell.gatewayDelay" : "shell.offlineHelp") : healthy ? "" : `${healthMessage} ${recoveryAdvice(health)}`;
      advice.hidden = !offline && healthy;
    }
    const submission = section.querySelector<HTMLElement>("#connection-submission-status");
    if (submission) {
      const notice = submissionNotice(this.state?.session?.extensions?.["imbra.app:submission"]);
      submission.textContent = notice ?? ""; submission.hidden = notice === null;
    }
    const footer = this.root.querySelector("#connection-state");
    if (footer && !this.root.querySelector("#open-connection-details")) {
      const open = element("button", t("app.connectionDetails")) as HTMLButtonElement; open.id = "open-connection-details"; open.type = "button";
      open.addEventListener("click", () => { this.showView("admin"); section!.tabIndex = -1; section!.focus(); section!.scrollIntoView({ block: "nearest" }); });
      footer.after(open);
    }
  },
});
