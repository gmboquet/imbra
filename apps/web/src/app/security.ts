import { t } from "../i18n.js";
import { element } from "../panel-frame.js";
import { approvalLabel, decodeModelChoice, encodeModelChoice } from "../chat-policy.js";
import { localModels, suggestApproval } from "../local-session.js";
import { LocalFolder } from "../local-folder.js";
import { readExecutionCatalog } from "../execution-environment.js";
import { upsert } from "../conversation-store.js";
import { approvalHint, environmentHint, optionHint, type Intent, type Option, type Setting } from "../security-intent.js";
import { install, type WorkbenchApp } from "./core.js";

declare module "./core.js" {
  interface WorkbenchApp {
    bindSecurity(): void;
    showSecurity(): void;
    localChoice(): {id: string; label: string} | undefined;
    renderLocalModels(select: HTMLSelectElement, value: string): void;
    folderContext(folder: LocalFolder, question: string): Promise<string | null>;
    reviewSecurity(intent: Intent, input?: HTMLTextAreaElement): void;
  }
}

function button(id: string, text: string, primary = false) {
  const b = element("button", primary ? "primary" : "secondary", text);
  b.id = id;
  b.type = "button";
  return b;
}
function option(value: string, label: string) {
  const node = element("option", "", label);
  node.value = value;
  return node;
}
function modal(app: WorkbenchApp, title: string) {
  const dialog = element("dialog", "security-review");
  dialog.id = "security-dialog";
  const heading = element("h2", "", title);
  heading.id = "security-heading";
  dialog.setAttribute("aria-labelledby", heading.id);
  dialog.append(heading);
  app.root.append(dialog);
  return dialog;
}

function selected(app: WorkbenchApp) {
  return app.stored.conversations.find(c => c.id === app.activeConversation) ?? app.unsavedPolicy;
}
function resetModel(app: WorkbenchApp) {
  const chat = app.stored.conversations.find(c => c.id === app.activeConversation);
  if (chat) {
    const updated = {...chat};
    delete updated.model;
    delete updated.modelTargets;
    delete updated.modelOperation;
    app.stored = upsert(app.stored, updated);
    app.policySaveFailed = app.persistConversations() === false;
  } else {
    delete app.unsavedPolicy.model;
    delete app.unsavedPolicy.modelTargets;
    delete app.unsavedPolicy.modelOperation;
  }
  app.chosenModel = encodeModelChoice(app.policyDefaults().model);
}

function rows(app: WorkbenchApp, setting: Setting, defaults: boolean): Option[] {
  const local = !!app.root.dataset["localText"];
  switch (setting) {
    case "approval": return ["manual", "auto"].map(value => ({ value,
      label: approvalLabel(value === "manual" ? "manual" : "auto") }));
    case "environment": {
      const catalog = readExecutionCatalog(app.state?.session?.extensions?.["imbra.app:execution_environments"]);
      return (catalog?.profiles ?? []).filter(p => p.available && (!local || p.id === "native"))
        .map(p => ({value: p.id, label: p.label}));
    }
    case "model": {
      if (local) return localModels(app.root).map(m => ({value:m.id, label:m.label, local:true}));
      const values = new Map<string,Option>();
      values.set("local-only", {value:"local-only", label:t("shell.onlyModelsOnThisMachine"), local:true});
      values.set("cheap", {value:"cheap", label:t("shell.cheapestThatWorks")});
      values.set("fast", {value:"fast", label:t("shell.fastestThatWorks")});
      for (const model of app.routeCandidates()) {
        if (model.where === "chosen-for-you" || model.canAnswer === false ||
            (defaults && encodeModelChoice(decodeModelChoice(model.name)) !== model.name)) continue;
        values.set(model.name, {value:model.name, label:model.label || model.name, local:model.where === "local"});
      }
      return [...values.values()];
    }
    case "folder": {
      const name = local ? app.localFolders?.get(app.activeConversation)?.name : app.chatWorkingFolder();
      return [{value:"pick", label:t("settings.folderPick")},
        ...(app.openTasks ? [{value:"tasks",label:t("settings.workTitle")}] : []), ...(name ? [{value:"remove",label:t("settings.folderUnlink")}] : [])];
    }
  }
}

function current(app: WorkbenchApp, setting: Setting, defaults: boolean) {
  const stored = app.chatPreferences.load();
  const catalog = readExecutionCatalog(app.state?.session?.extensions?.["imbra.app:execution_environments"]);
  if (setting === "environment") return (!defaults && app.questionExecutionProfile) || stored.defaultExecutionProfile || catalog?.default_profile || "";
  if (setting === "model") {
    const choice = defaults ? stored.defaultModel : app.chosenModel;
    if (app.root.dataset["localText"] && decodeModelChoice(choice).kind !== "named") return localModels(app.root)[0]?.id ?? "";
    return encodeModelChoice(decodeModelChoice(choice));
  }
  if (setting === "approval") return defaults ? (stored.defaultApprovalMode === "manual" ? "manual" : "auto")
    : app.root.dataset["localText"] ? (app.approvalMode === "manual" ? "manual" : "auto") : app.currentApprovalMode();
  return app.localFolders?.get(app.activeConversation)?.name ?? app.chatWorkingFolder() ?? "";
}

function requested(app: WorkbenchApp, setting: Setting, text: string, list: Option[]) {
  if (!text) return "";
  if (setting === "folder") return /remove|forget|disconnect|clear|移除|取消/i.test(text) ? "remove" : "pick";
  if (setting === "approval") return approvalHint(text);
  if (setting === "environment") {
    const profiles = readExecutionCatalog(app.state?.session?.extensions?.["imbra.app:execution_environments"])?.profiles ?? [];
    return environmentHint(text, profiles.filter(p => list.some(o => o.value === p.id)));
  }
  return optionHint(text, list);
}

function folderPicker(app: WorkbenchApp, done: () => void) {
  const id = app.activeConversation;
  const picker = element("input");
  picker.type = "file";
  picker.setAttribute("webkitdirectory", "");
  picker.multiple = true;
  picker.addEventListener("change", () => {
    if (id !== app.activeConversation || !picker.files?.length) return;
    try {
      const folder = LocalFolder.from(picker.files);
      (app.localFolders ??= new Map()).set(id, folder);
      app.showSecurity();
      done();
      app.announce(t("settings.folderRead") + " · " + folder.name + " (" + folder.count + ")");
    } catch (e) {
      app.announce(e instanceof Error ? e.message : t("settings.folderFailed"), true);
    }
  });
  picker.click();
}

install({
  localChoice() {
    const choices = localModels(this.root);
    const choice = decodeModelChoice(this.chosenModel);
    return choice.kind === "named" ? choices.find(m => m.id === choice.model) : choices[0];
  },
  renderLocalModels(select, value) {
    const choices = localModels(this.root);
    select.replaceChildren(...choices.map(m => option(m.id, m.label)));
    const model = decodeModelChoice(value);
    select.disabled = !choices.length;
    if (!choices.length) select.append(option("", this.root.dataset["localText"] ?? ""));
    else if (model.kind === "named") {
      if (!choices.some(m => m.id === value)) select.append(option(value, t("actions.unavailable", { name: value })));
      select.value = value;
    }
  },
  bindSecurity() {
    const local = !!this.root.dataset["localText"];
    const open = (setting: Setting) => this.reviewSecurity({setting,request:"",explicit:true,defaults:false});
    this.root.querySelector("#security-review")?.addEventListener("click", () => open("approval"));
    this.root.querySelector("#security-folder")?.addEventListener("click", () => open("folder"));
    if (local) {
      if (localModels(this.root).length) this.root.querySelector(".local-model-link")?.addEventListener("click", () => open("model"));
      const toolbar = this.root.querySelector(".composer-toolbar");
      if (toolbar && this.root.dataset["localFolder"]) {
        const access = button("local-access", t("settings.manualNow"));
        access.setAttribute("aria-haspopup", "dialog");
        access.addEventListener("click", () => open("approval"));
        toolbar.querySelector(".composer-actions")?.before(access);
        const chip = button("local-folder", "");
        chip.addEventListener("click", () => open("folder"));
        toolbar.before(chip);
      }
    }
    this.showSecurity();
  },
  showSecurity() {
    const note = this.root?.querySelector<HTMLElement>("#approval-details");
    if (!note) return;
    const local = !!this.root.dataset["localText"];
    const shared = this.durableChat?.enabled() === true;
    const mode = this.approvalMode === "manual" ? "manual" : "auto";
    const folder = this.localFolders?.get(this.activeConversation);
    const change = (selector: string, text: string) => {
      const item = this.root.querySelector<HTMLElement>(selector);
      if (item && item.textContent !== text) item.textContent = text;
    };
    if (local) {
      change(".local-model-link strong", this.localChoice()?.label ?? this.root.dataset["localText"]!);
      change("#local-access", t(mode === "manual" ? "settings.manualNow" : "settings.autoNow"));
      const chip = this.root.querySelector<HTMLButtonElement>("#local-folder");
      if (chip) {
        if (chip.hidden !== !folder) chip.hidden = !folder;
        if (folder) change("#local-folder", t("settings.folderRead") + " · " + folder.name + " (" + folder.count + ")");
      }
    }
    const approval = this.root.querySelector<HTMLSelectElement>("#default-approval");
    const review = this.root.querySelector<HTMLButtonElement>("#security-review");
    const pick = this.root.querySelector<HTMLButtonElement>("#security-folder");
    const fixed = local && !this.root.dataset["localFolder"];
    const model = this.root.querySelector<HTMLSelectElement>("#default-model");
    const disable = (field: HTMLButtonElement | HTMLSelectElement | null, off: boolean) => {
      if (field && field.disabled !== off) field.disabled = off;
    };
    if (model && !local) {
      const values = rows(this,"model",true);
      const saved = encodeModelChoice(this.policyDefaults().model);
      if (!values.some(row => row.value === saved)) values.push({value:saved,label:t("actions.unavailable",{name:saved})});
      const signature = JSON.stringify(values);
      if (model.dataset["models"] !== signature) {
        model.replaceChildren(...values.map(row => option(row.value,row.label)));
        model.dataset["models"] = signature;
        model.value = saved;
      }
    }
    disable(approval,shared || fixed);
    disable(pick,shared || fixed);
    disable(review,shared || fixed);
    disable(model,shared || (local && !localModels(this.root).length));
    const catalog = readExecutionCatalog(this.state?.session?.extensions?.["imbra.app:execution_environments"]);
    const host = catalog?.profiles.find(p => p.id === (this.preferences.load().defaultExecutionProfile || catalog.default_profile))?.kind === "host";
    const policy = selected(this);
    const description = shared ? t("settings.approvalShared") : fixed ? t("settings.approvalNoTools")
      : (local ? t(approval?.value === "auto" ? "settings.folderAuto" : "settings.folderAsk")
        : host ? t(catalog?.automatic_host_approval ? "settings.approvalHost" : "actions.host") : t("settings.approvalIsolated")) +
        " " + t(policy?.approvalMode ? "settings.approvalOverride" : "settings.approvalInherited");
    change("#approval-details", description);
  },

  async folderContext(folder, question) {
    const names = folder.names(question);
    if (!names.length) throw new Error(t("settings.localFolderRead"));
    if (this.approvalMode === "auto") return folder.context(question);
    const dialog = modal(this, t("settings.folderShare"));
    const list = element("ul");
    for (const name of names) list.append(element("li", "", name));
    const cancel = button("security-cancel", t("actions.cancel"));
    const skip = button("folder-skip", t("settings.folderSkip"));
    const send = button("security-apply", t("settings.folderSend"), true);
    const actions = element("div", "security-actions");
    actions.append(cancel,skip,send);
    dialog.append(list, element("p", "muted", t("settings.folderPreview")), actions);
    const action = await new Promise<string>(resolve => {
      const close = (value: string) => {
        dialog.close();
        dialog.remove();
        resolve(value);
      };
      cancel.onclick = () => close("cancel");
      skip.onclick = () => close("skip");
      send.onclick = () => close("send");
      dialog.oncancel = event => { event.preventDefault(); close("cancel"); };
      dialog.showModal();
      cancel.focus();
    });
    if (action === "skip") return "";
    if (action !== "send" || this.localFolders?.get(this.activeConversation) !== folder) return null;
    return folder.context(question);
  },

  reviewSecurity(intent, input) {
    if (this.root.querySelector("#security-dialog")) return;
    if (this.durableChat?.enabled()) { this.announce(t("settings.approvalShared")); return; }
    const origin = this.activeConversation;
    const local = !!this.root.dataset["localText"];
    const draft = input?.value;
    const dialog = modal(this, t("settings.reviewSetting"));
    const status = element("p", "security-status");
    status.setAttribute("role", "status");
    const field = (name: string, id: string, ...options: HTMLOptionElement[]) => {
      const label = element("label");
      const select = element("select");
      select.id = id;
      select.append(...options);
      label.append(element("span", "", name), select);
      dialog.append(label);
      return select;
    };
    const feature = field(t("settings.chooseSetting"), "security-setting",
      option("approval", t(local ? "settings.approvalLocal" : "settings.approvalMode")),
      option("model", t("settings.modelChoice")), option("environment", t("settings.environment")),
      option("folder", t(local ? "settings.folderRead" : "actions.addFolder")));
    feature.value = intent.setting;
    const scope = field(t("settings.chooseScope"), "security-scope",
      option("chat", t("settings.chatScope")),option("default", t("settings.defaultScope")));
    scope.value = intent.defaults ? "default" : "chat";
    const choices = field(t("settings.newChoice"), "security-choice");
    const before = element("p", "muted");
    const details = element("p", "security-detail");
    const cancel = button("security-cancel", t("actions.cancel"));
    const apply = button("security-apply", t("settings.reviewChange"), true);
    const actions = element("div", "security-actions");
    actions.append(cancel, apply);
    dialog.append(before,details,status,actions);
    let controller: AbortController | undefined;
    let pending = false;
    let snapshot = "";
    let options: Option[] = [];
    const setting = () => feature.value as Setting;
    const defaults = () => scope.value === "default";
    const state = () => JSON.stringify([this.activeConversation, this.approvalRunHere(), this.durableChat?.enabled(),
      this.questionExecutionProfile, current(this, "folder", false), current(this, setting(), false),
      current(this, setting(), true), selected(this)?.approvalMode, selected(this)?.model, rows(this, setting(),defaults()),
      this.state?.session?.extensions?.["imbra.app:execution_environments"]]);
    const describe = () => {
      const key = setting();
      const v = choices.value;
      const value = v === "inherit" ? current(this,key,true) : v;
      const catalog = readExecutionCatalog(this.state?.session?.extensions?.["imbra.app:execution_environments"]);
      const profile = catalog?.profiles.find(p => p.id === value);
      const choice = options.find(o => o.value === value);
      const localLocked = local && !this.root.dataset["localFolder"] && (key === "folder" || key === "approval");
      apply.disabled = pending || !v || localLocked || (key === "environment" && (local || !profile?.available));
      apply.textContent = key === "folder" ? choice?.label ?? t("settings.folderPick") : t("settings.reviewChange");
      const next = defaults() ? t("settings.approvalFuture") : t("settings.approvalNext");
      if (key === "approval") {
        const live = !local && !defaults() && this.approvalRunHere();
        const detail = local ? t(value === "auto" ? "settings.folderAuto" : "settings.folderAsk")
          : defaults() ? (value === "auto" ? t("settings.approvalHost") + " " : "") + t("settings.approvalFuture")
          : this.executionApprovalDescription(value === "manual" ? "manual" : "auto");
        details.textContent = localLocked ? t("settings.approvalNoTools") :
          detail + (live ? " " + t("settings.approvalLive") : defaults() && !local ? "" : " " + next);
      } else if (key === "model") {
        details.textContent = !options.length ? t("settings.modelMissing") :
          t(choice?.local || local ? "settings.modelLocal" : "settings.modelRemote") + " " +
          (defaults() ? next : t("settings.approvalNextModel"));
      } else if (key === "folder") {
        details.textContent = v === "tasks" ? t("settings.workScope") : local ? t("settings.folderPreview") :
          v === "remove" ? t("settings.folderChange") : t("actions.workDetail");
      } else {
        details.textContent = local ? t(this.root.dataset["operations"] ? "settings.workHelp" : "settings.localFixed") : !profile ? t("actions.choose") :
          (profile.kind === "host" ? t(catalog?.automatic_host_approval ? "settings.approvalHost" : "actions.host")
          : !defaults() && this.chatWorkingFolder() ? t("settings.folderChange") : t("actions.sandbox",{name:profile.label})) + " " + next;
      }
    };
    const abort = () => { controller?.abort(); controller = undefined; status.textContent = ""; };
    const populate = (fromRequest: boolean) => {
      abort();
      const key = setting();
      if (key === "folder") scope.value = "chat";
      scope.disabled = key === "folder" || (key === "environment" && local);
      scope.parentElement!.hidden = scope.disabled;
      options = rows(this, key, defaults());
      const label = (value: string) => options.find(o => o.value === value)?.label ?? value;
      const now = current(this,key,defaults());
      const showDefault = key !== "folder" && !defaults() && !(local && key === "environment");
      const inherited = key === "model" ? !selected(this)?.model : key === "approval" ?
        !selected(this)?.approvalMode : !this.questionExecutionProfile;
      const base = showDefault && inherited ? "inherit" : now;
      choices.replaceChildren(...options.map(o => option(o.value,o.label)));
      if (showDefault) choices.prepend(option("inherit",t("settings.followDefault",{mode:label(current(this,key,true))})));
      const text = fromRequest ? intent.request : "";
      const hint = requested(this,key,text,options);
      const reset = /^(?:(?:reset|use|follow|restore)(?: the| my)? )?default$/i.test(text);
      choices.value = reset && showDefault ? "inherit" : hint || (key === "folder" ? "pick" : base);
      if (key === "folder" && !choices.value) status.textContent = t("settings.folderNone");
      choices.disabled = key === "environment" && local;
      before.textContent = now ? t("settings.approvalCurrent",{mode:label(now)}) : "";
      before.hidden = !now;
      snapshot = state();
      describe();
      if (key === "model" && local && /local[- ]only|only local|local models? only/i.test(text)) {
        status.textContent = t("settings.modelLocal");
        return;
      }
      if (text && !hint && !reset && key !== "folder" && !choices.disabled) {
        choices.value = "";
        status.textContent = t("settings.approvalPick");
        describe();
      }
      if (key !== "approval" || !text || reset || intent.explicit && hint) return;
      if (this.root.dataset["localSuggestions"] !== "true") {
        if (!hint) status.textContent = t("settings.approvalPick");
        return;
      }
      const task = controller = new AbortController();
      const timer = window.setTimeout(() => task.abort(), 5000);
      status.textContent = t("settings.approvalSuggesting");
      apply.disabled = true;
      void suggestApproval(text, task.signal).then(result => {
        if (!dialog.open || controller !== task) return;
        if (result && result === hint) {
          choices.value = result;
          status.textContent = t("settings.approvalSuggested");
        } else {
          choices.value = "";
          status.textContent = t("settings.approvalPick");
        }
      }).catch(() => {
        if (controller === task) {
          choices.value = "";
          status.textContent = t("settings.approvalUnavailable");
        }
      }).finally(() => {
        window.clearTimeout(timer);
        if (controller === task) { controller = undefined; describe(); }
      });
    };
    const finish = (success: boolean) => {
      abort();
      dialog.close();
      dialog.remove();
      if (success && input && input.value === draft && origin === this.activeConversation) {
        input.value = "";
        input.dispatchEvent(new Event("input",{bubbles:true}));
        this.saveConversationSelection();
      }
      input?.focus();
    };
    feature.onchange = () => populate(false);
    scope.onchange = () => {
      const old = choices.value;
      const waiting = !!controller;
      populate(waiting && setting() === intent.setting);
      if (!waiting && old !== "inherit" && options.some(item => item.value === old)) {
        choices.value = old;
        describe();
      }
    };
    choices.onchange = () => { abort(); describe(); };
    cancel.onclick = () => finish(false);
    dialog.oncancel = event => { event.preventDefault(); if (!pending) finish(false); };
    apply.onclick = async () => {
      if (pending || controller || apply.disabled) return;
      if (origin !== this.activeConversation || snapshot !== state()) {
        status.textContent = t("settings.approvalStale"); apply.disabled = true; return;
      }
      const key = setting(), raw = choices.value, inherit = raw === "inherit";
      const value = inherit ? current(this,key,true) : raw;
      const choice = options.find(o => o.value === value);
      if (!choice && !inherit) return;
      if (key === "folder" && value === "tasks" && this.openTasks) {
        finish(true);
        this.openTasks();
        return;
      }
      if (key === "folder" && value === "pick") {
        finish(true);
        if (local) folderPicker(this, () => this.showSecurity());
        else this.chooseChatFolder();
        return;
      }
      pending = true;
      for (const control of [feature,scope,choices,cancel,apply]) control.disabled = true;
      try {
        if (defaults()) {
          const next = this.chatPreferences.load();
          if (key === "model") next.defaultModel = value;
          else if (key === "approval") next.defaultApprovalMode = value;
          else if (key === "environment") next.defaultExecutionProfile = value;
          this.chatPreferences.save(next);
          this.refreshChatDefaults?.();
        } else if (key === "approval") {
          status.textContent = t("settings.approvalWaiting");
          if (!await this.changeApprovalMode(value === "manual" ? "manual" : "auto", inherit)) {
            status.textContent = t("settings.approvalRejected");
            return;
          }
        } else if (key === "model") {
          if (inherit) resetModel(this);
          else {
            this.chosenModel = value;
            this.rememberPolicy({model:value,modelOperation:null,modelTargets:[]});
          }
        } else if (key === "environment") {
          const catalog = readExecutionCatalog(this.state.session.extensions["imbra.app:execution_environments"]);
          const profile = catalog?.profiles.find(p => p.id === value && p.available);
          if (!profile || (profile.kind === "host" && this.teamExecution?.enabled())) {
            status.textContent = t(profile ? "actions.projects" : "actions.choose"); return;
          }
          this.questionExecutionProfile = inherit ? null : value;
          this.rememberPolicy({executionProfile:this.questionExecutionProfile,
            ...(profile.kind !== "host" ? {workingFolder:null} : {})});
        } else if (key === "folder") {
          if (local) { this.localFolders?.delete(origin); this.policySaveFailed = false; }
          else this.rememberPolicy({workingFolder:null});
        }
        this.showRoute();
        finish(true);
        const saved = key === "folder" ? t("settings.folderRemoved") :
          t("settings.reviewSaved",{scope:t(defaults() ? "settings.defaultScope" : "settings.chatScope"),mode:choice?.label ?? value});
        this.announce(!defaults() && origin !== null && this.policySaveFailed ? t("settings.sessionOnly") : saved,
          !defaults() && origin !== null && !!this.policySaveFailed);
      } catch {
        status.textContent = t("actions.saveFailed");
      } finally {
        pending = false;
        for (const control of [feature,scope,choices,cancel,apply]) control.disabled = false;
        if (dialog.open) describe();
      }
    };
    populate(true);
    dialog.showModal();
    choices.focus();
  },
});
