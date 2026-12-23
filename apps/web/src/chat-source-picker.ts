import type { DurableChat } from "./durable-chat.js";
import { t } from "./i18n.js";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = ""): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag); node.textContent = text; return node;
};

/** Select already indexed native files; the gateway freezes their exact context. */
export function openChatSourcePicker(root: HTMLElement, model: DurableChat) {
  const client = model.gateway;
  if (!client?.libraryItems || !model.sourcesEnabled || root.querySelector("#chat-source-picker")) return;
  const dialog = el("dialog"); dialog.id = "chat-source-picker"; dialog.className = "chat-source-picker";
  const title = el("h3", t("chat.addFromLibrary")); title.id = "chat-source-picker-title";
  dialog.setAttribute("aria-labelledby", title.id);
  const intro = el("p", t("chat.chooseFilesForThisQuestion"));
  const search = el("input"); search.type = "search"; search.placeholder = t("chat.searchFilesAndExtractedContent"); search.setAttribute("aria-label", t("chat.searchLibrarySources"));
  const searchButton = el("button", t("chat.search")); searchButton.type = "button";
  const list = el("div"); list.className = "chat-source-choices";
  const status = el("p"); status.setAttribute("role", "status");
  const more = el("button", t("chat.moreFiles")); more.type = "button"; more.hidden = true;
  const use = el("button", t("chat.useSelectedFiles")); use.type = "button";
  const cancel = el("button", t("chat.cancel")); cancel.type = "button";
  const actions = el("div"); actions.className = "durable-chat-tools"; actions.append(cancel, use);
  const selected = new Set(model.source?.files.map(file => file.work) ?? []);
  let next: number | null = null, request = 0, submitting = false;
  const controller = new AbortController();
  const live = () => dialog.isConnected && model.gateway === client;
  const refresh = () => { status.textContent = t("chat.of16FilesSelected", { size: selected.size }); use.disabled = !selected.size || submitting; };
  async function load(after = 0) {
    const ticket = ++request; more.disabled = true; status.textContent = t("chat.loadingLibraryFiles");
    if (!after) list.replaceChildren();
    try {
      const page = await client!.libraryItems!(search.value.trim(), after, controller.signal);
      if (!live() || ticket !== request) return;
      for (const file of page.items) {
        const label = el("label"); const check = el("input"); check.type = "checkbox"; check.checked = selected.has(file.work);
        check.setAttribute("aria-label", t("chat.include", { path: file.path }));
        const copy = el("span"); copy.append(el("strong", file.path), el("small", t("chat.extractedItems", { status: file.status, parts: file.parts })));
        label.append(check, copy); list.append(label);
        check.addEventListener("change", () => {
          if (check.checked && selected.size >= 16) { check.checked = false; status.textContent = t("chat.chooseUpTo16Files"); return; }
          if (check.checked) selected.add(file.work); else selected.delete(file.work); refresh();
        });
      }
      if (!after && !page.items.length) list.append(el("p", t("chat.noMatchingIndexedFilesDrop")));
      next = page.next; more.hidden = next === null; refresh();
    } catch (error) { if (live() && ticket === request) status.textContent = error instanceof Error ? error.message : t("chat.libraryFilesCouldNotBe"); }
    finally { if (live() && ticket === request) more.disabled = false; }
  }
  searchButton.addEventListener("click", () => void load());
  search.addEventListener("keydown", event => { if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); void load(); } });
  more.addEventListener("click", () => { if (next !== null) void load(next); });
  cancel.addEventListener("click", () => dialog.close());
  use.addEventListener("click", async () => {
    if (submitting || !live()) return; submitting = true; refresh();
    const saved = await model.selectSources([...selected]);
    if (!live()) return;
    submitting = false;
    if (saved) dialog.close(); else { refresh(); status.textContent = model.error || t("chat.theSourceSelectionCouldNot"); }
  });
  dialog.addEventListener("close", () => { controller.abort(); dialog.remove(); root.querySelector<HTMLElement>("#chat-add-sources")?.focus(); });
  dialog.append(title, intro, search, searchButton, list, more, status, actions);
  root.append(dialog); dialog.showModal(); search.focus(); refresh(); void load();
}
