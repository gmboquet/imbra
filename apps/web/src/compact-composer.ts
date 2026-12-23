import { t } from "./i18n.js";
/** Keep the message surface small; advanced controls retain their existing handlers and form. */
export function mountCompactComposer(root: HTMLElement): void {
  const form = root.querySelector<HTMLElement>("#messenger-composer");
  const toolbar = form?.querySelector<HTMLElement>(".composer-toolbar");
  const route = toolbar?.querySelector<HTMLElement>(".messenger-route");
  const utilities = toolbar?.querySelector<HTMLElement>("#composer-utilities");
  if (!form || !toolbar || !route || !utilities || form.dataset["compact"] === "true") return;
  form.dataset["compact"] = "true";
  const approval = root.querySelector<HTMLButtonElement>("#approval-pick");
  const approvalPanel = root.querySelector<HTMLElement>("#approval-options");
  approval?.classList.add("composer-menu-trigger");
  const menus: { button: HTMLButtonElement; panel: HTMLElement; close: () => void }[] = [];
  const closeApproval = (): void => {
    if (approvalPanel) approvalPanel.hidden = true;
    approval?.setAttribute("aria-expanded", "false");
  };
  const make = (name: string, id: string): [HTMLElement, HTMLElement, () => void] => {
    const menu = document.createElement("div"); menu.className = "composer-menu"; menu.id = id;
    const button = document.createElement("button"); button.type = "button";
    button.id = id.replace(/-menu$/, "-trigger"); button.className = "composer-menu-trigger"; button.textContent = name;
    const panel = document.createElement("div"); panel.className = "composer-menu-panel"; panel.id = `${id}-panel`; panel.hidden = true;
    button.setAttribute("aria-controls", panel.id); button.setAttribute("aria-expanded", "false");
    const close = (): void => { panel.hidden = true; button.setAttribute("aria-expanded", "false"); };
    const open = (): void => {
      for (const other of menus) other.close();
      closeApproval(); panel.hidden = false; button.setAttribute("aria-expanded", "true");
    };
    button.addEventListener("click", () => { if (panel.hidden) open(); else close(); });
    button.addEventListener("keydown", event => {
      if (event.key !== "ArrowDown") return;
      event.preventDefault(); open(); panel.querySelector<HTMLElement>("button:not(:disabled), select:not(:disabled), input:not(:disabled)")?.focus();
    });
    menu.append(button, panel); menus.push({ button, panel, close });
    return [menu, panel, close];
  };
  const [add, addPanel, closeAdd] = make(t("actions.add"), "composer-add-menu");
  const tools = utilities.querySelector<HTMLElement>("#workspace-tools");
  if (tools) addPanel.append(tools);
  utilities.append(add);
  addPanel.addEventListener("click", event => {
    if ((event.target as HTMLElement)?.closest("button")) closeAdd();
  });
  const [settings, panel] = make(t("actions.options"), "composer-options-menu");
  panel.setAttribute("aria-label", t("actions.chatOptions"));
  const field = (id: string, title: string): void => {
    const control = root.querySelector<HTMLElement>(id);
    if (!control) return;
    const row = document.createElement("div"); row.className = "composer-option-row";
    const label = document.createElement("span"); label.textContent = title;
    row.append(label, control); panel.append(row);
  };
  field("#route-pick", t("actions.model"));
  field("#question-execution", t("actions.run"));
  field("#knowledge-pick", t("actions.knowledge"));
  field("#team-execution-pick", t("actions.workers"));
  for (const selector of [".team-project-notice", "#chat-working-folder", "#execution-note"]) {
    const element = root.querySelector<HTMLElement>(selector); if (element) panel.append(element);
  }
  route.append(settings);
  approval?.addEventListener("click", () => { for (const menu of menus) menu.close(); });
  // A mouse/assistive activation need not focus the trigger. Catch Escape before the
  // composer's run shortcut even when focus stayed in the draft or elsewhere.
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || (event.target as HTMLElement | null)?.closest?.("dialog")) return;
    if (approvalPanel && !approvalPanel.hidden) {
      event.preventDefault(); event.stopPropagation(); closeApproval(); approval?.focus(); return;
    }
    // A nested model/knowledge picker owns its own Escape and focus restoration.
    if ([...form.querySelectorAll<HTMLElement>(".route-options")].some(list => !list.hidden)) return;
    const opened = menus.find(menu => !menu.panel.hidden);
    if (!opened) return;
    event.preventDefault(); event.stopPropagation(); opened.close(); opened.button.focus();
  }, true);
  document.addEventListener("click", event => {
    const target = event.target as HTMLElement | null;
    if (target?.closest?.(".composer-menu, .route-options, dialog")) return;
    for (const menu of menus) menu.close();
  });
}
