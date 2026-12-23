import type { StoreLocation } from "../gateway.js";
import { readParameters, writeParameters } from "../request-parameters.js";
import { PREFERENCES_KEY } from "../preferences.js";
import { t } from "../i18n.js";
import {
  decodeApprovalMode,
  decodeModelChoice,
  encodeModelChoice,
  modelDetail,
  resolvePolicy,
} from "../chat-policy.js";
import { install } from "./core.js";
import { errorMessage } from "./support.js";

/*
 * Request defaults in Settings: time limits and evidence, the default model and approvals for a
 * new chat, and where the knowledge store lives.
 */

declare module "./core.js" {
  interface WorkbenchApp {
    bindParameters(): void;
    bindChatDefaults(): void;
    bindKnowledgeStore(): void;
  }
}

install({
  /**
   * The configured defaults every request runs under.
   *
   * Selects rather than number fields, and no free-typed confidence threshold anywhere. A person
   * starting work does not think in a decimal acceptance target, and being asked for one before the
   * request itself put the least interesting decision first.
   *
   * Saved as it is changed. A settings screen with its own save button invites someone to change a
   * value, leave, and wonder later why nothing behaved differently.
   */
  bindParameters(): void {
    const form = this.root.querySelector<HTMLFormElement>("#parameter-form");
    if (!form) return;
    const wall = this.root.querySelector<HTMLSelectElement>("#param-wall-seconds");
    const confidence = this.root.querySelector<HTMLSelectElement>("#param-confidence");
    const evidence = this.root.querySelector<HTMLInputElement>("#param-evidence");
    // Absent in an older page, which is not a reason to leave the rest of the form unwired.
    const spend = this.root.querySelector<HTMLSelectElement>("#param-cost-limit");
    const status = this.root.querySelector<HTMLElement>("#parameter-status");
    if (!wall || !confidence || !evidence) return;

    const show = (): void => {
      // "No limit" is the option whose value is empty; zero is what it stores.
      wall.value = this.parameters.wallSeconds > 0 ? String(this.parameters.wallSeconds) : "";
      confidence.value = String(this.parameters.confidenceTarget);
      evidence.checked = this.parameters.requiresEvidence;
      // "" is the no-limit option, which is what 0 means everywhere else here.
      if (spend) spend.value = this.parameters.costLimit > 0 ? String(this.parameters.costLimit) : "";
    };
    show();
    this.showParameters = show;

    /*
     * Only the setting that was changed, over what is stored now.
     *
     * The whole form was written, so a tab whose form still showed "No limit" set the time limit and
     * wrote the spend limit another tab had set back to nothing — while that tab went on showing, and
     * sending, $0.25.
     */
    const save = (event: Event): void => {
      const next = { ...readParameters(window.localStorage) };
      if (event.target === wall) next.wallSeconds = Number(wall.value);
      else if (event.target === confidence) next.confidenceTarget = Number(confidence.value);
      else if (event.target === evidence) next.requiresEvidence = evidence.checked;
      else if (spend && event.target === spend) next.costLimit = spend.value !== "" ? Number(spend.value) : 0;
      try {
        writeParameters(window.localStorage, next);
        this.parameters = next;
        if (status) status.textContent = t("app.saved2");
      } catch (error) {
        // Refused at the point of typing, and the previous values are put back rather than left
        // showing something that was not stored.
        if (status) status.textContent = errorMessage(error, t("app.thatSettingCouldNotBe"));
        show();
      }
    };
    for (const control of [wall, confidence, evidence, ...(spend ? [spend] : [])]) {
      control.addEventListener("change", save);
    }
  },

  /**
   * What a conversation uses when it has not chosen for itself.
   *
   * Read from the preference store on each use rather than cached, so changing the default in
   * Settings takes effect on the next conversation opened without a reload — a cached copy here is
   * how a setting comes to appear saved and have no effect.
   */
  /**
   * The two chat defaults in Settings.
   *
   * Reads back what is stored rather than assuming the markup's first option is the default — the
   * select would otherwise show "Cheapest" while the store said something else, which is the
   * settings-page version of a control that does nothing.
   *
   * Changing a default deliberately does **not** move conversations that have chosen for themselves.
   * `resolvePolicy` keeps "chose this value" and "inherited this value" apart precisely so that this
   * is possible; collapsing them would make a default change reach into threads somebody had set.
   */
  bindChatDefaults(): void {
    const model = this.root.querySelector<HTMLSelectElement>("#default-model");
    const approval = this.root.querySelector<HTMLSelectElement>("#default-approval");
    const note = this.root.querySelector<HTMLElement>("#chat-defaults-note");
    const status = this.root.querySelector<HTMLElement>("#chat-defaults-status");
    if (!model || !approval) return;

    const show = (): void => {
      const stored = this.chatPreferences.load();
      const choice = decodeModelChoice(stored.defaultModel);
      model.querySelector("[data-saved-model]")?.remove();
      if (choice.kind === "named" && ![...model.options].some(o => o.value === choice.model)) {
        const option = document.createElement("option");
        option.value = option.textContent = choice.model;
        option.dataset["savedModel"] = "true";
        model.append(option);
      }
      if (!this.root.dataset?.["localText"]) model.value = encodeModelChoice(choice);
      else this.renderLocalModels(model, stored.defaultModel);
      approval.value = decodeApprovalMode(stored.defaultApprovalMode) === "manual" ? "manual" : "auto";
      if (note) {
        note.textContent = this.root.dataset?.["localText"] ? t(this.root.dataset["operations"] ? "settings.workHelp" : "settings.localScope") : modelDetail(choice);
      }
    };

    const refresh = (): void => {
      show();
      // Only a conversation that has not chosen follows this, and the open one may have. Re-resolving
      // rather than assigning keeps that distinction — and on the new-chat screen, a pick made there is
      // that conversation's choice already: re-resolving from the defaults alone showed "Approve each
      // step" over a Bypass pick that the first message then stored and sent under.
      const policy = resolvePolicy(
        this.stored.conversations.find((c) => c.id === this.activeConversation) ?? this.unsavedPolicy ?? null,
        this.policyDefaults(),
      );
      this.chosenModel = encodeModelChoice(policy.model);
      this.approvalMode = policy.approval;
      this.knowledgeScope = policy.knowledge;
      this.showRoute();
    };

    const save = (event: Event): void => {
      // A stale tab changing approvals must never switch a local-only model back to a remote route.
      const next = { ...this.chatPreferences.load() };
      if (event.target === model) next.defaultModel = encodeModelChoice(decodeModelChoice(model.value));
      else if (event.target === approval) next.defaultApprovalMode = decodeApprovalMode(approval.value);
      else return;
      let message: string;
      try {
        this.chatPreferences.save(next);
        message = t("settings.chatDefaultsSaved");
      } catch {
        message = t("actions.saveFailed");
      }
      refresh();
      if (status) status.textContent = message;
      else this.announce(message);
    };

    this.refreshChatDefaults = refresh;
    model.addEventListener("change", save);
    approval.addEventListener("change", save);
    if (typeof window !== "undefined") window.addEventListener?.("storage", (event) => {
      if (event.key !== (this.root.dataset?.["localText"] ? "imbra.local.chat.preferences" : PREFERENCES_KEY) && event.key !== null) return;
      if (status) status.textContent = "";
      refresh();
    });
    show();
  },

  /**
   * Where the store is kept, and pointing it somewhere else.
   *
   * Not a preference. `defaultModel` above lives in this browser because it is about this browser;
   * a filesystem path is the daemon's, and a client that kept its own copy would be showing a path
   * nobody had checked against the process that opens it. So this reads the daemon on mount and
   * writes through it, and the daemon is what validates the directory.
   *
   * Three things are said plainly because leaving any of them out makes this look like it did more
   * than it did: the store is not moved, the running daemon is not switched, and the old store is
   * still where it was. Somebody who reads "Saved" and expects their diary to have followed is owed
   * the correction before they go looking for it.
   */
  bindKnowledgeStore(): void {
    const form = this.root.querySelector<HTMLFormElement>("#knowledge-store-form");
    const input = this.root.querySelector<HTMLInputElement>("#knowledge-store-root");
    const note = this.root.querySelector<HTMLElement>("#knowledge-store-note");
    if (!form || !input || !note) return;

    const say = (found: StoreLocation): void => {
      const lines = [t("app.store", { store: found.store }), found.because];
      // The gap between what is configured and what is open is the whole failure this reports.
      if (found.open !== undefined && found.open !== found.store) lines.push(t("settings.storeOpen", { folder: found.open }));
      for (const folder of found.also_found ?? found.also_above ?? []) lines.push(t("settings.storeOther", { folder }));
      note.textContent = lines.join(" · ");
    };

    const save = this.root.querySelector<HTMLButtonElement>("#knowledge-store-save");
    const retry = this.root.querySelector<HTMLButtonElement>("#knowledge-store-retry");
    let pending = false, edited = false, current: string | null = null;
    const sync = (): void => {
      if (save) save.disabled = pending || !input.value.trim() || input.value.trim() === current;
      if (retry) retry.disabled = pending;
      form.setAttribute("aria-busy", String(pending));
    };
    input.addEventListener("input", () => { edited = true; sync(); });
    const read = async (): Promise<void> => {
      if (pending) return;
      pending = true;
      sync();
      note.textContent = t("shell.readingWhereTheStoreIs");
      try {
        const found = await this.gateway.workspaceLocation();
        current = found.root;
        // A slow read or retry must not erase a folder already typed here.
        if (!edited) input.value = found.root;
        say(found);
        if (retry) retry.hidden = true;
      } catch {
        note.textContent = t("settings.storeUnavailable");
        if (retry) retry.hidden = false;
      } finally {
        pending = false;
        sync();
      }
    };
    retry?.addEventListener("click", () => { input.focus(); void read(); });
    void read();

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const wanted = input.value.trim();
      if (pending || wanted === current) return;
      if (wanted === "") {
        note.textContent = t("app.nameAFolderLeavingIt");
        return;
      }
      pending = true;
      sync();
      note.textContent = t("app.saving");
      void this.gateway
        .setWorkspaceRoot(wanted)
        .then((found) => {
          current = found.root;
          if (input.value.trim() === wanted) { input.value = found.root; edited = false; }
          if (retry) retry.hidden = true;
          say(found);
          this.announce(found.because);
        })
        .catch((error: unknown) => {
          note.textContent = errorMessage(error, t("app.theDaemonRefusedTheChange"));
        })
        .finally(() => { pending = false; sync(); });
    });
  },
});
