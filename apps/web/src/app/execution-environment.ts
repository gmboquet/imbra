import { t } from "../i18n.js";
import { install } from "./core.js";
import { executionRequest, readExecutionCatalog, type ExecutionRequest } from "../execution-environment.js";

declare module "./core.js" {
  interface WorkbenchApp {
    bindExecutionEnvironment(): void;
    showExecutionEnvironment(): void;
    questionExecutionRequest(): ExecutionRequest;
    chatWorkingFolder(): string | null;
    restoreExecutionEnvironment(): void;
  }
}
install({
  chatWorkingFolder(): string | null {
    const policy = this.stored?.conversations.find(c => c.id === this.activeConversation) ?? this.unsavedPolicy;
    return typeof policy?.workingFolder === "string" ? policy.workingFolder : null;
  },
  restoreExecutionEnvironment(): void {
    const policy = this.stored?.conversations.find(c => c.id === this.activeConversation) ?? this.unsavedPolicy;
    this.questionExecutionProfile = typeof policy?.executionProfile === "string" ? policy.executionProfile : null;
    this.showExecutionEnvironment();
  },
  questionExecutionRequest(): ExecutionRequest {
    if (this.root?.dataset?.["localText"]) return executionRequest(
      readExecutionCatalog(this.state.session.extensions["imbra.app:execution_environments"]), "native", null, this.approvalMode);
    return executionRequest(readExecutionCatalog(this.state.session.extensions["imbra.app:execution_environments"]),
      this.preferences.load().defaultExecutionProfile, this.questionExecutionProfile, this.approvalMode, this.chatWorkingFolder());
  },
  bindExecutionEnvironment(): void {
    const question = this.root.querySelector<HTMLSelectElement>("#question-execution");
    const defaults = this.root.querySelector<HTMLSelectElement>("#default-execution");
    const status = this.root.querySelector<HTMLElement>("#chat-defaults-status");
    question?.addEventListener("change", () => {
      const catalog = readExecutionCatalog(this.state.session.extensions["imbra.app:execution_environments"]);
      const id = question.value || this.preferences.load().defaultExecutionProfile || catalog?.default_profile;
      const profile = catalog?.profiles.find(p => p.id === id && p.available);
      if (!profile || (profile.kind === "host" && this.teamExecution?.enabled())) {
        this.showExecutionEnvironment();
        this.announce(t(profile ? "actions.projects" : "actions.choose"), true);
        return;
      }
      const detach = !!this.chatWorkingFolder() && profile.kind !== "host";
      this.questionExecutionProfile = question.value || null;
      this.rememberPolicy({ executionProfile: this.questionExecutionProfile, ...(detach ? { workingFolder:null } : {}) });
      if (detach) this.announce(t("settings.folderRemoved"));
      if (this.policySaveFailed) this.announce(t("settings.sessionOnly"), true);
      this.showApprovalMode();
      this.showExecutionEnvironment();
    });
    defaults?.addEventListener("change", () => {
      try {
        this.preferences.save({ ...this.preferences.load(), defaultExecutionProfile: defaults.value });
        this.showExecutionEnvironment();
        this.showApprovalMode();
        this.showSecurity();
        if (status) status.textContent = t("actions.saved");
        else this.announce(t("actions.saved"));
      } catch {
        if (status) status.textContent = t("actions.saveFailed");
        else this.announce(t("actions.saveFailed"));
        this.showExecutionEnvironment();
      }
    });
    window.addEventListener("storage", () => this.showExecutionEnvironment());
    this.restoreExecutionEnvironment();
  },
  showExecutionEnvironment(): void {
    if (!["#question-execution", "#default-execution", "#execution-note", "#chat-working-folder"].some(id => this.root.querySelector(id))) return;
    const supported = this.durableChat?.enabled() !== true && !this.root.dataset?.["localText"];
    const catalog = readExecutionCatalog(this.state.session.extensions["imbra.app:execution_environments"]);
    const saved = this.preferences.load().defaultExecutionProfile;
    const effectiveDefault = saved || catalog?.default_profile || "native";
    const selected = this.questionExecutionProfile ?? effectiveDefault;
    const profile = catalog?.profiles.find(p => p.id === selected);
    const label = catalog?.profiles.find(p => p.id === effectiveDefault)?.label ?? effectiveDefault;
    for (const [id, value, caption] of [["#question-execution", this.questionExecutionProfile ?? "", t("actions.default", { name: label })],
      ["#default-execution", saved, t("actions.runtimeDefault", { name: catalog?.profiles.find(p => p.id === catalog.default_profile)?.label ?? t("actions.native") })]] as const) {
      const select = this.root.querySelector<HTMLSelectElement>(id);
      if (!select) continue;
      if (id === "#question-execution") select.setAttribute("aria-label", t("actions.environment"));
      const rows = [{ value: "", text: caption, disabled: false }, ...(catalog?.profiles.map(p => ({ value: p.id,
        text: `${p.label}${p.available ? "" : t("actions.setup")}`, disabled: !p.available })) ?? [])];
      if (value && !rows.some(r => r.value === value)) rows.push({ value, text: t("actions.unavailable", { name: value }), disabled: true });
      const signature = JSON.stringify(rows);
      if (select.dataset["options"] !== signature) {
        select.replaceChildren(...rows.map(row => { const option = document.createElement("option"); option.value = row.value; option.textContent = row.text; option.disabled = row.disabled; return option; }));
        select.dataset["options"] = signature;
      }
      select.value = value;
      select.disabled = !catalog || !supported;
      select.title = supported ? "" : t("actions.shared");
      if (id === "#question-execution") select.hidden = !supported;
    }
    const reason = this.root.querySelector<HTMLElement>("#default-execution-note");
    if (reason) {
      const text = !supported ? t("actions.shared") : !catalog ? t("actions.waiting")
        : saved && !catalog.profiles.some(p => p.id === saved && p.available) ? t("actions.choose")
        : t("settings.executionHint");
      if (reason.textContent !== text) reason.textContent = text;
    }
    const note = this.root.querySelector<HTMLElement>("#execution-note");
    if (note) note.hidden = !supported;
    if (note) note.textContent = !catalog ? t("actions.waiting") : !profile ? t("actions.choose") : !profile.available ? profile.reason :
      profile.kind === "host" ? (catalog.automatic_host_approval
        ? t("actions.autoHost")
        : t("actions.host")) :
      t("actions.sandbox", { name: profile.label.toLowerCase() });
    this.showWorkingFolder?.();
  },
});
