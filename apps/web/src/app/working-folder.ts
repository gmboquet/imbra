import { t } from "../i18n.js";
import { install } from "./core.js";
import { CLAIM_PAGE } from "./support.js";
import { nameOf } from "../attachments.js";
import { readExecutionCatalog } from "../execution-environment.js";

declare module "./core.js" {
  interface WorkbenchApp {
    bindWorkingFolder(tools: HTMLElement): void;
    showWorkingFolder(): void;
    chooseChatFolder(path?: string): void;
    useWorkingFolder(path: string): void;
    openReferenceFolder(path: string): void;
  }
}

install({
  openReferenceFolder(path: string): void {
    this.openFacts();
    const search = this.root.querySelector<HTMLInputElement>("#claim-search");
    if (search) search.value = path;
    this.claimQuery = path;
    this.claimsShown = CLAIM_PAGE;
    this.renderKnowledge();
    void this.searchStore(path);
    this.announce(t("actions.indexed", { name: nameOf(path) }));
  },
  useWorkingFolder(path: string): void {
    const catalog = readExecutionCatalog(this.state.session.extensions["imbra.app:execution_environments"]);
    const host = catalog?.profiles.find(p => p.kind === "host" && p.available);
    if (!catalog?.working_directory || !host) throw new Error(t("actions.connect"));
    if (!path.startsWith("/") || path.includes("\0") || path.length > 4096) throw new Error(t("actions.valid"));
    if (this.teamExecution?.enabled()) throw new Error(t("actions.projects"));
    this.questionExecutionProfile = host.id;
    this.rememberPolicy({ workingFolder: path, executionProfile: host.id });
    this.showExecutionEnvironment();
    this.showApprovalMode();
    this.announce(t("actions.folderSaved"));
  },
  showWorkingFolder(): void {
    const row = this.root.querySelector<HTMLElement>("#chat-working-folder");
    if (!row) return;
    const path = this.chatWorkingFolder();
    row.hidden = !path || this.durableChat?.enabled() === true;
    const label = row.querySelector<HTMLElement>("[data-folder-label]");
    if (label) {
      label.textContent = path ? t("actions.folder", { path: path.split(/[\\/]/).filter(Boolean).at(-1) ?? path }) : "";
      label.title = path ?? "";
      label.setAttribute("aria-label", path ? t("actions.folder", { path: path }) : "");
    }
    const button = this.root.querySelector<HTMLButtonElement>("#chat-add-folder");
    if (button) button.hidden = this.durableChat?.enabled() === true;
  },
  bindWorkingFolder(tools: HTMLElement): void {
    const button = document.createElement("button");
    button.type = "button"; button.className = "secondary"; button.id = "chat-add-folder";
    button.textContent = t("actions.addFolder");
    button.addEventListener("click", () => this.chooseChatFolder());
    tools.append(button);
    const row = document.createElement("div"); row.id = "chat-working-folder"; row.className = "chat-working-folder";
    const label = document.createElement("span"); label.dataset["folderLabel"] = "";
    const remove = document.createElement("button"); remove.type = "button"; remove.className = "secondary";
    remove.textContent = t("actions.remove"); remove.setAttribute("aria-label", t("actions.removeFolder"));
    remove.addEventListener("click", () => {
      this.rememberPolicy({ workingFolder: null }); this.showWorkingFolder();
      this.announce(t("actions.removed"));
      button.focus();
    });
    row.append(label, remove);
    this.root.querySelector("#composer-attachments")?.before(row);
    this.showWorkingFolder();
  },
  chooseChatFolder(path?: string): void {
    if (this.durableChat?.enabled()) { this.announce(t("actions.local"), true); return; }
    const origin = this.activeConversation;
    const dialog = document.createElement("dialog"); dialog.className = "chat-folder-dialog";
    dialog.setAttribute("aria-labelledby", "chat-folder-heading");
    const heading = document.createElement("h2"); heading.id = "chat-folder-heading"; heading.textContent = t("actions.attach");
    const description = document.createElement("p"); description.textContent = path ?? t("actions.chooseFolder");
    const report = document.createElement("p"); report.setAttribute("role", "status");
    const invoke = (globalThis as { __TAURI__?: { core?: { invoke?: (cmd: string) => Promise<unknown> } } }).__TAURI__?.core?.invoke;
    const picker = document.createElement("input"); picker.type = "file"; picker.multiple = true; picker.hidden = true; picker.setAttribute("webkitdirectory", "");
    const close = (): void => { dialog.close(); dialog.remove(); this.root.querySelector<HTMLElement>("#chat-add-folder")?.focus(); };
    const choice = (title: string, detail: string, action: () => Promise<void>): HTMLButtonElement => {
      const button = document.createElement("button"); button.type = "button"; button.className = "folder-choice";
      const name = document.createElement("strong"); name.textContent = title;
      const note = document.createElement("span"); note.textContent = detail; button.append(name, note);
      button.addEventListener("click", () => {
        button.disabled = true;
        void action().catch((error: unknown) => { report.textContent = error instanceof Error ? error.message : t("actions.folderFailed"); })
          .finally(() => { button.disabled = false; });
      });
      return button;
    };
    const picked = async (): Promise<string | null> => {
      const value = path ?? await invoke?.("select_folder");
      if (origin !== this.activeConversation) throw new Error(t("actions.chatChanged"));
      return typeof value === "string" && value ? value : null;
    };
    const work = choice(t("actions.work"), t("actions.workDetail"), async () => {
      const folder = await picked(); if (!folder) return;
      this.useWorkingFolder(folder); close();
    });
    const catalog = readExecutionCatalog(this.state.session.extensions["imbra.app:execution_environments"]);
    work.disabled = !(invoke || path) || !catalog?.working_directory;
    if (work.disabled) work.title = t("actions.needPicker");
    const reference = choice(t("actions.reference"), t("actions.referenceDetail"), async () => {
      if (!invoke && !path) { picker.click(); return; }
      const folder = await picked(); if (!folder) return;
      const attached = this.attachments.find(item => item.path === folder);
      if (attached) attached.directory = true;
      else this.attachments.push({ path: folder, name: nameOf(folder), directory: true, state: "reading" });
      this.renderAttachments();
      this.queueDrop(Promise.resolve({ paths: [folder], names: [], carried: [], issues: [] }), "attach", new AbortController()); close();
    });
    picker.addEventListener("change", () => {
      if (origin !== this.activeConversation) { report.textContent = t("actions.changed"); return; }
      if (picker.files?.length) { this.queueBrowserDrop({ files: Array.from(picker.files) }, "attach"); close(); }
    });
    const cancel = document.createElement("button"); cancel.type = "button"; cancel.className = "secondary"; cancel.textContent = t("actions.cancel");
    cancel.addEventListener("click", close);
    dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
    dialog.append(heading, description, work, reference, report, cancel, picker);
    this.root.append(dialog); dialog.showModal();
    (work.disabled ? reference : work).focus();
  },
});
