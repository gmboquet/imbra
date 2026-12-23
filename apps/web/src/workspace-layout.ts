import { browserPreferences } from "./experience.js";
import { format, inEnglish, t, type MessageKey } from "./i18n.js";
import { holdsShortcutKey, isMacPlatform } from "./shortcut-keys.js";
import { iconButton, nameButton, setIcon } from "./icons.js";
import { createSash } from "./sash.js";
import { adoptViewHeader, mountViewFrame, pageSections, type OutlineWords, type ViewFrame } from "./view-frame.js";

export interface WorkspaceLayout {
  interfaceSize: number; chatSize: number; density: "compact" | "comfortable";
  sendShortcut: "enter" | "modifier";
  theme: "system" | "light" | "dark"; navLabels: boolean; history: boolean;
  historyWidth: number; researchWidth: number; researchSplit: boolean; wideMessages: boolean;
}
export const DEFAULT_LAYOUT: WorkspaceLayout = {
  sendShortcut: "enter",
  interfaceSize: 14, chatSize: 14, density: "compact", theme: "system", navLabels: true,
  history: true, historyWidth: 220, researchWidth: 480, researchSplit: false, wideMessages: false,
};
export const LAYOUT_KEY = "imbra.app:workspace-layout:v1";
const clamp = (value: unknown, low: number, high: number, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.round(Math.max(low, Math.min(high, value))) : fallback;
export function decodeLayout(raw: unknown): WorkspaceLayout {
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const bool = (key: keyof WorkspaceLayout) => typeof value[key] === "boolean" ? value[key] as boolean : DEFAULT_LAYOUT[key] as boolean;
  return {
    interfaceSize: clamp(value["interfaceSize"], 12, 18, 14), chatSize: clamp(value["chatSize"], 12, 22, 14),
    density: value["density"] === "comfortable" ? "comfortable" : "compact",
    sendShortcut: value["sendShortcut"] === "modifier" ? "modifier" : "enter",
    theme: value["theme"] === "light" || value["theme"] === "dark" ? value["theme"] : "system",
    navLabels: bool("navLabels"), history: bool("history"), researchSplit: bool("researchSplit"), wideMessages: bool("wideMessages"),
    historyWidth: clamp(value["historyWidth"], 160, 420, 220), researchWidth: clamp(value["researchWidth"], 320, 1600, 480),
  };
}
export function readLayout(storage: Pick<Storage, "getItem"> | null): WorkspaceLayout {
  try { return decodeLayout(JSON.parse(storage?.getItem(LAYOUT_KEY) ?? "null")); } catch { return { ...DEFAULT_LAYOUT }; }
}
/**
 * A palette entry. `keywords` are extra words it answers to without showing them — the English
 * wording, so a command is found by what somebody types in either language rather than only by the
 * words on screen, which in Chinese found "No matching commands" for the rail's own 设置.
 */
export interface WorkspaceCommand { id: string; label: string; detail: string; keywords?: string; run(): void; }
export function matchingCommands(commands: readonly WorkspaceCommand[], query: string): WorkspaceCommand[] {
  const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const holds = (text: string): boolean => words.every(word => text.toLocaleLowerCase().includes(word));
  /*
   * What the words name on screen first, then what they describe, then what answers to them only as a
   * keyword: "watched" listed "Open Library", a keyword match, above "Library: Watched folders", and
   * Enter opened the Library at Files (2026-10-01). In the list's own order within each.
   */
  const rank = (command: WorkspaceCommand): number => holds(command.label) ? 0 : holds(`${command.label} ${command.detail}`) ? 1 : 2;
  return commands
    .filter(command => holds(`${command.label} ${command.detail} ${command.keywords ?? ""}`))
    .map((command, at) => ({ command, at, rank: rank(command) }))
    .sort((a, b) => a.rank - b.rank || a.at - b.at)
    .map(({ command }) => command);
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => {
  const element = document.createElement(tag); element.textContent = text; element.className = cls; return element;
};
const button = (label: string, action: () => void, cls = "secondary") => {
  const node = el("button", label, cls); node.type = "button"; node.addEventListener("click", action); return node;
};
/** The catalogue names each rail view goes by, so the palette answers to the English for them in any language. */
const VIEW_NAMES: Record<string, readonly MessageKey[]> = {
  messenger: ["nav.chat"], projects: ["nav.projects"], research: ["nav.research"], team: ["nav.team"],
  resources: ["nav.resources"], activity: ["nav.activity"], knowledge: ["nav.library"], info: ["nav.info", "nav.knowledge"], admin: ["nav.settings"],
};
/**
 * The words people use for what a view holds, which its name does not say: "graph" found nothing, though
 * the graph is Info's first tab (2026-09-30). English, like the other keywords, so they work in any language.
 */
const VIEW_WORDS: Record<string, string> = {
  info: "graph facts files claims knowledge store find search",
  knowledge: "files folders reading processing watched stores vector skills add upload",
  resources: "models tools servers mcp compute machines devices download",
  admin: "preferences options credentials keys language routing readers web search",
  team: "people agents specialists",
  research: "runs analysis evidence workbench",
};
/** The views drawn as a page with an outline of its sections beside it, and each one's own actions. */
const OUTLINED_VIEWS: ReadonlyArray<{ view: string; actions?: string; filter?: boolean }> = [
  { view: "knowledge" }, { view: "team", actions: "#team-actions" }, { view: "resources", actions: "#resource-actions" }, { view: "admin", filter: true },
];

/** Arrangement and presentation only. Reuses mounted panels so drafts and scientific state survive. */
export function mountWorkspaceLayout(root: HTMLElement, navigate: (view: string) => void, rearranged: () => void) {
  const storage = browserPreferences();
  let settings = readLayout(storage), focus = false, view = "messenger", commandIndex = 0, restoreCommandFocus = true;
  let maximizedView: string | null = null, maximizeOrigin: string | null = null;
  let previousFocus: HTMLElement | null = null;
  const desktop = typeof window.matchMedia === "function" ? window.matchMedia("(min-width: 1001px)") : null;
  const mobile = typeof window.matchMedia === "function" ? window.matchMedia("(max-width: 760px)") : null;
  const appearance = root.querySelector<HTMLElement>("#workspace-appearance");
  const composer = root.querySelector<HTMLTextAreaElement>("#messenger-input");
  const submit = composer?.form?.querySelector<HTMLButtonElement>('button[type="submit"]');
  const shortcutHint = el("span", "", "muted");
  shortcutHint.id = "layout-sendShortcut-hint";
  const mac = isMacPlatform();
  const modifiedEnter = mac ? "Command+Enter" : "Ctrl+Enter";
  const shortcut = (key: string, shift = false) => mac ? `⌘${shift ? "⇧" : ""}${key}` : `Ctrl+${shift ? "Shift+" : ""}${key}`;
  // Which of the save sentences is showing, so a change of language says the same thing in the new one.
  let noticeKey: MessageKey = "layout.saved";
  const notice = el("p", "", "layout-save-state"); notice.setAttribute("role", "status");
  const controls = new Map<keyof WorkspaceLayout, HTMLInputElement | HTMLSelectElement>();
  const footer = root.querySelector<HTMLElement>(".workspace-statusbar") ?? el("footer", "", "workspace-statusbar");
  const connection = root.querySelector("#connection-state"); if (connection) footer.prepend(connection);
  root.append(footer);
  const paletteButton = button("", () => openCommands(), "workspace-command-button");
  const paletteLabel = el("span");
  const compactLabel = el("span", "", "palette-compact");
  paletteButton.id = "workspace-command-button"; paletteButton.setAttribute("aria-keyshortcuts", mac ? "Meta+Shift+P" : "Control+Shift+P");
  paletteButton.setAttribute("aria-haspopup", "dialog"); paletteButton.setAttribute("aria-controls", "workspace-commands");
  paletteButton.append(paletteLabel, compactLabel, el("kbd", mac ? "⌘ ⇧ P" : "Ctrl ⇧ P")); footer.append(paletteButton);

  /*
   * The chat's title bar carries its layout as icons, the way an editor's does: chat history, research
   * beside the chat, maximize, and appearance. They were words -- "Chats", "Split research" -- which
   * took the width of the title and said less than the icons' tooltips do.
   */
  const toolbar = el("div", "", "workspace-chat-tools view-actions");
  const historyButton = iconButton("panelLeft", "", () => toggleHistory()); historyButton.id = "workspace-history-toggle";
  historyButton.setAttribute("aria-controls", "conversation-panel");
  const splitButton = iconButton("splitRight", "", () => {
    if (desktop && !desktop.matches) navigate("research");
    else change({ researchSplit: !settings.researchSplit });
  });
  splitButton.id = "workspace-research-toggle";
  const focusButton = iconButton("maximize", "", () => maximizePane("messenger")); focusButton.id = "workspace-focus-toggle";
  const layoutButton = iconButton("settings", "", () => openAppearance());
  toolbar.append(historyButton, splitButton, focusButton, layoutButton);
  const messengerHeader = root.querySelector<HTMLElement>(".messenger-header");
  messengerHeader?.classList.add("view-header");
  messengerHeader?.append(toolbar);
  // Research keeps its own body (the workbench fills it); only its title bar is the shared one.
  const researchPanel = root.querySelector<HTMLElement>("#panel-research");
  const researchHeader = researchPanel ? adoptViewHeader(researchPanel, "workspace-pane-header") : null;
  const researchTools = researchHeader?.actions ?? el("div");
  researchTools.classList.add("workspace-pane-tools");
  const researchMaximize = iconButton("maximize", "", () => maximizePane("research"));
  researchMaximize.id = "workspace-research-maximize";
  const researchCollapse = iconButton("close", "", () => {
    focus = false; maximizedView = maximizeOrigin = null;
    change({ researchSplit: false }); navigate("messenger"); splitButton.focus();
  });
  researchCollapse.id = "workspace-research-collapse";
  researchTools.append(researchMaximize, researchCollapse);
  /*
   * The long pages get the frame with an outline: their sections listed beside them, the one being
   * read marked. Info has tabs of its own, so it gets the title bar and the scrolling body only.
   */
  const outlineWords = (): OutlineWords => ({
    outline: t("layout.outline"), resize: t("layout.resizeOutline"), show: t("layout.showOutline"), hide: t("layout.hideOutline"),
  });
  // Settings can be searched, the way an editor's settings are; the other pages are short enough to read.
  const filterWords = () => ({ label: t("layout.searchSettings"), none: (query: string) => format("layout.noSettingMatches", { query }) });
  const frames: ViewFrame[] = [];
  for (const { view, actions, filter } of OUTLINED_VIEWS) {
    const panel = root.querySelector<HTMLElement>(`[data-view="${view}"]`);
    const outline = { storageKey: `imbra.app:outline:${view}`, words: outlineWords() };
    const frame = panel ? mountViewFrame(panel, { outline, ...(actions ? { actions } : {}), ...(filter ? { filter: filterWords() } : {}) }) : null;
    if (frame) frames.push(frame);
  }
  const settingsFilter = frames.find(frame => frame.filter)?.filter;
  settingsFilter?.element.setAttribute("aria-keyshortcuts", mac ? "Meta+F" : "Control+F");
  const infoPanel = root.querySelector<HTMLElement>('[data-view="info"]');
  const infoFrame = infoPanel ? mountViewFrame(infoPanel) : null;
  if (infoFrame) frames.push(infoFrame);

  function restoreWorkspace() {
    const origin = maximizeOrigin; focus = false; maximizedView = maximizeOrigin = null;
    if (origin && origin !== view) navigate(origin); else apply();
    if (view === "messenger") focusButton.focus();
    else researchMaximize.focus();
  }
  function maximizePane(next: string) {
    if (focus && maximizedView === next) { restoreWorkspace(); return; }
    maximizeOrigin = view; maximizedView = next; focus = true;
    if (view !== next) navigate(next); else apply();
    (next === "research" ? researchMaximize : focusButton).focus();
  }
  function updateMaximize(control: HTMLButtonElement, pane: "chat" | "research", active: boolean) {
    nameButton(control, active ? t("layout.restore") : t(pane === "chat" ? "layout.maximizeChat" : "layout.maximizeResearch"));
    control.setAttribute("aria-pressed", String(active));
    setIcon(control, active ? "restore" : "maximize");
  }

  function apply() {
    root.dataset["workspaceLayout"] = "flexible"; root.dataset["density"] = settings.density;
    root.dataset["navLabels"] = String(settings.navLabels); root.dataset["historyVisible"] = String(settings.history && !focus);
    root.dataset["workspaceFocus"] = String(focus); root.dataset["wideMessages"] = String(settings.wideMessages);
    root.dataset["activeView"] = view;
    const modified = settings.sendShortcut === "modifier";
    const hint = modified ? t("layout.modifiedEnterHint", { shortcut: modifiedEnter }) : t("shell.enterSendsShiftEnterAdds");
    if (shortcutHint.textContent !== hint) shortcutHint.textContent = hint;
    if (composer && !composer.readOnly) {
      composer.title = hint;
      composer.enterKeyHint = modified ? "enter" : "send";
      if (submit) {
        submit.setAttribute("aria-keyshortcuts", modified ? (mac ? "Meta+Enter" : "Control+Enter") : "Enter");
        if (!submit.disabled) submit.title = hint;
      }
    }
    document.documentElement.style.fontSize = `${settings.interfaceSize}px`;
    document.documentElement.dataset["workspaceTheme"] = settings.theme;
    root.style.setProperty("--workspace-ui-size", `${settings.interfaceSize}px`);
    root.style.setProperty("--chat-font-size", `${settings.chatSize}px`);
    root.style.setProperty("--history-width", `${settings.historyWidth}px`);
    root.style.setProperty("--research-width", `${settings.researchWidth}px`);
    const split = settings.researchSplit && !focus && view === "messenger" && (desktop?.matches ?? true);
    root.dataset["researchSplit"] = String(split);
    const research = root.querySelector<HTMLElement>("#panel-research");
    if (research) { research.hidden = view !== "research" && !split; research.setAttribute("role", split ? "region" : "tabpanel"); }
    historyButton.setAttribute("aria-expanded", String(mobile?.matches ? root.dataset["mobileHistory"] === "open" : settings.history && !focus));
    splitButton.setAttribute("aria-pressed", String(split));
    nameButton(splitButton, t(desktop && !desktop.matches ? "layout.openResearch" : split ? "layout.unsplitResearch" : "layout.splitResearch"));
    splitButton.disabled = focus;
    historyButton.disabled = focus;
    updateMaximize(focusButton, "chat", focus && view === "messenger");
    updateMaximize(researchMaximize, "research", focus && view === "research");
    researchCollapse.hidden = !split && !focus;
    for (const [key, control] of controls) {
      if (control instanceof HTMLInputElement && control.type === "checkbox") control.checked = settings[key] === true;
      else control.value = String(settings[key]);
    }
    historySash.element.hidden = view !== "messenger" || !settings.history || focus || !!mobile?.matches;
    researchSash.element.hidden = !split;
    historySash.sync(); researchSash.sync();
  }
  const unsavedAppearance = new Set<string>();
  function reportAppearanceSave(key: "layout" | "experience" | "detail", saved: boolean) {
    if (saved) unsavedAppearance.delete(key); else unsavedAppearance.add(key);
    noticeKey = unsavedAppearance.size ? "layout.notSaved" : "layout.savedNow";
    notice.dataset["unsaved"] = String(unsavedAppearance.size > 0);
    notice.textContent = t(noticeKey);
  }
  function save() {
    try {
      if (!storage) throw new Error("Storage unavailable");
      storage.setItem(LAYOUT_KEY, JSON.stringify(settings));
      reportAppearanceSave("layout", true);
    } catch { reportAppearanceSave("layout", false); }
  }
  function change(next: Partial<WorkspaceLayout>) { settings = decodeLayout({ ...settings, ...next }); apply(); save(); rearranged(); }
  function toggleHistory() {
    if (mobile?.matches) {
      root.querySelector<HTMLButtonElement>("#conversation-toggle")?.click(); apply();
      if (root.dataset["mobileHistory"] !== "open") historyButton.focus();
      return;
    }
    const active = document.activeElement;
    if (settings.history && active && root.querySelector("#conversation-panel")?.contains(active)) historyButton.focus();
    change({ history: !settings.history });
  }
  function openAppearance() { navigate("admin"); appearance?.scrollIntoView({ block: "start" }); controls.get("interfaceSize")?.focus(); }
  /*
   * Every word in this frame, set from the catalogue in one place and set again when the language
   * changes. The labels used to be written in once at mount, which in Chinese left the command palette,
   * the frame and these settings in English after the rail beside them had been translated.
   */
  const words: Array<() => void> = [];
  const say = (write: () => void) => { words.push(write); };
  function select<K extends keyof WorkspaceLayout>(key: K, label: MessageKey, options: [string, () => string][]) {
    const field = el("label", "", "layout-setting"); const text = el("span"); const control = el("select"); control.id = `layout-${key}`;
    say(() => { text.textContent = t(label); });
    for (const [value, title] of options) {
      const option = el("option"); option.value = value; control.append(option);
      say(() => { option.textContent = title(); });
    }
    control.addEventListener("change", () => change({ [key]: typeof DEFAULT_LAYOUT[key] === "number" ? Number(control.value) : control.value }));
    field.append(text, control); controls.set(key, control); appearance?.append(field);
  }
  function check(key: keyof WorkspaceLayout, label: MessageKey) {
    const field = el("label", "", "layout-check"); const control = el("input"); control.type = "checkbox";
    // Named explicitly: wrapped in the label alone, every one of these was announced as "on" — its
    // value — rather than as the setting it switches.
    control.id = `layout-${key}`; field.htmlFor = control.id;
    control.addEventListener("change", () => change({ [key]: control.checked })); controls.set(key, control);
    const text = el("span"); text.id = `${control.id}-label`; control.setAttribute("aria-labelledby", text.id);
    say(() => { text.textContent = t(label); });
    field.append(control, text); appearance?.append(field);
  }
  select("interfaceSize", "layout.interfaceSize", [12, 13, 14, 15, 16, 18].map(size => [String(size), () => `${size} px${size === 14 ? ` · ${t("layout.default")}` : ""}`]));
  select("chatSize", "layout.chatSize", [12, 13, 14, 15, 16, 18, 20, 22].map(size => [String(size), () => `${size} px`]));
  select("density", "layout.spacing", [["compact", () => t("layout.compact")], ["comfortable", () => t("layout.comfortable")]]);
  select("theme", "layout.theme", [["system", () => t("layout.followSystem")], ["light", () => t("layout.light")], ["dark", () => t("layout.dark")]]);
  select("sendShortcut", "layout.sendWith", [["enter", () => "Enter"], ["modifier", () => modifiedEnter]]);
  controls.get("sendShortcut")?.setAttribute("aria-describedby", shortcutHint.id);
  appearance?.append(shortcutHint);
  check("navLabels", "layout.navLabels"); check("history", "layout.showHistory");
  check("researchSplit", "layout.keepSplit"); check("wideMessages", "layout.wideMessages");
  const reset = button("", () => {
    focus = false;
    maximizedView = maximizeOrigin = null;
    // Detail preferences have their own persistence and transcript update handlers.
    for (const [id, value] of [["experience-mode", "simple"], ["chat-detail", "standard"]] as const) {
      const picker = appearance?.querySelector<HTMLSelectElement>(`#${id}`);
      if (!picker || picker.value === value) continue;
      picker.value = value;
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    }
    change({ ...DEFAULT_LAYOUT });
  });
  appearance?.append(reset, notice);

  /*
   * The chat history and the research beside the chat are sized by sashes like every other pane. Their
   * widths live in the layout record rather than under keys of their own, so Reset puts them back with
   * the rest of the layout.
   */
  const sized = (key: "historyWidth" | "researchWidth", property: string) => ({
    read: () => settings[key],
    apply: (size: number) => { settings = { ...settings, [key]: size }; root.style.setProperty(property, `${size}px`); },
    commit: () => { save(); rearranged(); },
  });
  const conversationPanel = root.querySelector<HTMLElement>("#conversation-panel") ?? el("div");
  const historySash = createSash({
    pane: conversationPanel, edge: "right", min: 160, max: 420, initial: DEFAULT_LAYOUT.historyWidth,
    label: t("layout.resizeHistory"), ...sized("historyWidth", "--history-width"),
    collapse: () => change({ history: false }),
  });
  historySash.element.id = "workspace-history-divider";
  const mainContent = root.querySelector<HTMLElement>("#main-content");
  const researchSash = createSash({
    pane: researchPanel ?? el("div"), edge: "left", min: 320, initial: DEFAULT_LAYOUT.researchWidth,
    // The conversation keeps room for its composer however far research is dragged.
    max: () => (mainContent && mainContent.clientWidth > 0 ? Math.max(320, mainContent.clientWidth - 360) : Number.POSITIVE_INFINITY),
    label: t("layout.resizeResearch"), ...sized("researchWidth", "--research-width"),
  });
  researchSash.element.id = "workspace-research-divider";
  say(() => { historySash.relabel(t("layout.resizeHistory")); researchSash.relabel(t("layout.resizeResearch")); });

  const dialog = el("dialog", "", "workspace-command-dialog"); dialog.id = "workspace-commands";
  const search = el("input"); search.type = "search";
  search.setAttribute("role", "combobox"); search.setAttribute("aria-autocomplete", "list");
  search.setAttribute("aria-controls", "workspace-command-results"); search.setAttribute("aria-expanded", "true");
  const results = el("div"); results.id = "workspace-command-results"; results.setAttribute("role", "listbox");
  const close = button("", () => dialog.close());
  dialog.append(search, results, close); root.append(dialog);
  /*
   * Built when the palette is drawn, not once at mount. The rail's names were read into these labels
   * before the language was applied, so the palette stayed English for as long as the page was open.
   */
  const entry = (id: string, label: MessageKey, detail: MessageKey, run: () => void, values: Record<string, string> = {}): WorkspaceCommand => ({
    id, label: format(label, values), detail: format(detail, values),
    keywords: `${inEnglish(label, values)} ${inEnglish(detail, values)}`,
    run,
  });
  const commands = (): WorkspaceCommand[] => [
    // A greyed-out view is not offered here either; opening it is refused wherever it is asked for.
    ...[...root.querySelectorAll<HTMLElement>("[data-view-target]")].filter(tab => tab.getAttribute("aria-disabled") !== "true").map(tab => {
      const name = tab.querySelector(".nav-label")?.textContent || tab.textContent || "";
      // No second line saying "Navigate workspace" under every one of them; the words still find it.
      return { id: `view-${tab.dataset["viewTarget"]}`, label: format("palette.open", { view: name }), detail: "",
        keywords: `${(VIEW_NAMES[tab.dataset["viewTarget"] ?? ""] ?? []).map(key => inEnglish("palette.open", { view: inEnglish(key) })).join(" ")} ${inEnglish("palette.navigate")} ${VIEW_WORDS[tab.dataset["viewTarget"] ?? ""] ?? ""}`,
        run: () => navigate(tab.dataset["viewTarget"]!) };
    }),
    ...[...root.querySelectorAll<HTMLButtonElement>("[data-research-action]")].filter(button => !button.hidden).map(button => ({
      id: "research-" + button.dataset["researchAction"],
      label: button.querySelector("strong")?.textContent ?? "", detail: t("shell.research"),
      keywords: "RSI " + button.dataset["researchAction"],
      run() { navigate("research"); button.click(); },
    })),
    // "dark" found nothing, though this is where the theme is chosen.
    { ...entry("appearance", "layout.appearance", "palette.appearanceDetail", openAppearance), keywords: `${inEnglish("layout.appearance")} ${inEnglish("palette.appearanceDetail")} dark light colour color` },
    entry("history", "palette.history", "palette.historyDetail", () => { navigate("messenger"); toggleHistory(); }, { shortcut: shortcut("B") }),
    entry("split", "palette.split", "palette.splitDetail", () => { navigate("messenger"); change({ researchSplit: !settings.researchSplit }); }),
    entry("focus", "palette.focus", "palette.focusDetail", () => maximizePane(view)),
    entry("new-chat", "palette.newChat", "palette.newChatDetail", () => { navigate("messenger"); root.querySelector<HTMLButtonElement>("#conversation-new")?.click(); }),
    entry("add-files", "palette.addFiles", "palette.addFilesDetail", () => { navigate("messenger"); root.querySelector<HTMLButtonElement>("#chat-attach-files")?.click(); }),
    // Only while there is a run to stop: offered otherwise, it would do nothing when chosen.
    ...(root.querySelector<HTMLButtonElement>("#messenger-stop")?.hidden === false
      ? [entry("stop-run", "palette.stopRun", "palette.stopRunDetail", () => root.querySelector<HTMLButtonElement>("#messenger-stop")?.click())] : []),
    // Beside Add a tool server, which had no counterpart for the model a person came to add. The
    // directory's Add, the one way in: every source, the endpoint form among them.
    entry("add-model", "palette.addModel", "palette.addModelDetail", () => {
      navigate("resources");
      const host = root.querySelector<HTMLElement>("#model-directory");
      for (let at = host?.parentElement ?? null; at; at = at.parentElement) if (at instanceof HTMLDetailsElement) at.open = true;
      host?.querySelector<HTMLButtonElement>(".catalog-heading button")?.click();
    }),
    entry("add-tool", "palette.addToolServer", "palette.addToolServerDetail", () => {
      navigate("resources"); root.querySelector<HTMLButtonElement>("#connection-tool .catalog-heading button")?.click();
    }),
    /*
     * The replies nobody has judged, while there are any.
     *
     * The list is under Settings › Advanced runtime settings › Routing, which nobody would guess, and
     * its verdicts are what the routers learn from. Offered only while Routing draws the list.
     */
    ...(root.querySelector('[data-routing="to-judge"]')
      ? [entry("judge-replies", "palette.judgeReplies", "palette.judgeRepliesDetail", () => {
          navigate("admin");
          const list = root.querySelector<HTMLElement>('[data-routing="to-judge"]');
          for (let at = list?.parentElement ?? null; at; at = at.parentElement) if (at instanceof HTMLDetailsElement) at.open = true;
          list?.scrollIntoView({ block: "start" });
          list?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
        })]
      : []),
    /*
     * Every section a page's outline lists, as somewhere to go: "Settings: Language", "Resources: Tool
     * servers". Settings alone runs to a dozen sections, and the only way to one was the rail, then the
     * outline, then scrolling.
     */
    ...OUTLINED_VIEWS.flatMap(({ view: target }) => {
      const tab = root.querySelector<HTMLElement>(`[data-view-target="${target}"]`);
      const panel = root.querySelector<HTMLElement>(`section[role="tabpanel"][data-view="${target}"]`);
      if (!tab || !panel || tab.getAttribute("aria-disabled") === "true") return [];
      const viewName = tab.querySelector(".nav-label")?.textContent || tab.textContent || "";
      return pageSections(panel).map(({ title, element }, index): WorkspaceCommand => ({
        id: `section-${target}-${index}`, label: format("palette.goToSection", { view: viewName.trim(), section: title }), detail: "",
        keywords: (VIEW_NAMES[target] ?? []).map((key) => inEnglish(key)).join(" "),
        run: () => {
          navigate(target);
          if (element instanceof HTMLDetailsElement) element.open = true;
          element.scrollIntoView({ block: "start" });
          element.querySelector<HTMLElement>("summary, button, input, select, textarea")?.focus({ preventScroll: true });
        },
      }));
    }),
  ].filter(command => {
    if (composer?.readOnly && ["new-chat", "add-files"].includes(command.id)) return false;
    return !root.dataset["localText"] || !["add-files", "add-model", "add-tool"].includes(command.id);
  });
  let matches: WorkspaceCommand[] = [];
  function runCommand(index: number) { const command = matches[index]; if (!command) return; restoreCommandFocus = false; dialog.close(); command.run(); }
  /*
   * The words themselves, looked for in the graph: a name or a subject typed here found "No matching
   * commands", with the knowledge store one view away (2026-09-30). Last, after every command they match.
   */
  const findInGraph = (query: string): WorkspaceCommand | null => {
    const tab = root.querySelector<HTMLElement>('[data-view-target="info"]');
    if (query.length < 2 || !tab || tab.getAttribute("aria-disabled") === "true") return null;
    return {
      id: "find-in-graph", label: format("palette.findInGraph", { query }), detail: t("palette.findInGraphDetail"),
      run: () => {
        navigate("info");
        root.querySelector<HTMLButtonElement>('[data-info-tab="graph"]')?.click();
        const box = root.querySelector<HTMLInputElement>("input.info-graph-search");
        if (!box) return;
        box.value = query;
        box.dispatchEvent(new Event("input", { bubbles: true }));
        box.focus();
      },
    };
  };
  function renderCommands() {
    const found = findInGraph(search.value.trim());
    matches = [...matchingCommands(commands(), search.value), ...(found ? [found] : [])]; commandIndex = Math.min(commandIndex, Math.max(0, matches.length - 1)); results.replaceChildren();
    matches.forEach((command, index) => {
      const row = button("", () => runCommand(index), "workspace-command-result"); row.id = `workspace-command-${index}`; row.tabIndex = -1;
      row.setAttribute("role", "option"); row.setAttribute("aria-selected", String(index === commandIndex));
      // One line each: the name, and what it does after it where there is something to say.
      row.append(el("span", command.label, "workspace-command-label"));
      if (command.detail) row.append(el("small", command.detail));
      results.append(row);
    });
    if (matches.length) { search.setAttribute("aria-activedescendant", `workspace-command-${commandIndex}`); results.children[commandIndex]?.scrollIntoView({ block: "nearest" }); }
    else { search.removeAttribute("aria-activedescendant"); results.append(el("p", t("palette.none"))); }
  }
  function openCommands() {
    if (dialog.open || root.querySelector("dialog[open]")) return;
    previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    restoreCommandFocus = true; search.value = ""; commandIndex = 0; dialog.showModal(); renderCommands(); search.focus();
  }
  search.addEventListener("input", () => { commandIndex = 0; renderCommands(); });
  search.addEventListener("keydown", event => {
    if (event.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault(); commandIndex = matches.length ? (commandIndex + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length : 0; renderCommands();
    } else if (event.key === "Enter") { event.preventDefault(); runCommand(commandIndex); }
  });
  dialog.addEventListener("click", event => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener("close", () => { if (restoreCommandFocus && previousFocus?.isConnected) previousFocus.focus(); });
  document.addEventListener("keydown", event => {
    if (!root.isConnected || event.defaultPrevented || event.isComposing || !holdsShortcutKey(event, mac)) return;
    if (event.shiftKey && event.key.toLowerCase() === "p") { event.preventDefault(); openCommands(); }
    else if (!event.shiftKey && event.key === "," && !root.querySelector("dialog[open]")) { event.preventDefault(); openAppearance(); }
    else if (!event.shiftKey && event.key.toLowerCase() === "f" && view === "admin" && settingsFilter && !root.querySelector("dialog[open]")) {
      event.preventDefault(); settingsFilter.element.focus(); settingsFilter.element.select();
    }
    else if (!event.shiftKey && event.key.toLowerCase() === "b" && view === "messenger" && !root.querySelector("dialog[open]")) { event.preventDefault(); toggleHistory(); }
  });
  desktop?.addEventListener("change", () => apply()); mobile?.addEventListener("change", () => apply());
  // Conversation selection and Escape also close the existing mobile drawer.
  const historyState = new MutationObserver(() => apply());
  historyState.observe(root, { attributes: true, attributeFilter: ["data-mobile-history"] });
  say(() => {
    notice.textContent = t(noticeKey);
    paletteLabel.textContent = t("layout.searchCommands");
    compactLabel.textContent = t("shell.keyboardCommands");
    paletteButton.title = format("layout.commandsHint", { shortcut: shortcut("P", true) });
    toolbar.setAttribute("aria-label", t("layout.chatLayout"));
    nameButton(historyButton, format("layout.historyTitle", { shortcut: shortcut("B") }));
    for (const [control, key] of [[layoutButton, "layout.appearance"], [researchCollapse, "layout.collapseResearch"]] as const) nameButton(control, t(key));
    reset.textContent = t("layout.reset");
    dialog.setAttribute("aria-label", t("palette.dialog"));
    search.placeholder = t("palette.placeholder");
    search.setAttribute("aria-label", t("palette.search"));
    results.setAttribute("aria-label", t("palette.results"));
    close.textContent = t("palette.close");
  });
  /*
   * The activity bar shows icons alone unless labels are asked for, so each view's name is its
   * tooltip, read from the label beside the icon in whichever language that label is in.
   */
  say(() => {
    for (const tab of root.querySelectorAll<HTMLElement>("[data-view-target]")) {
      const name = tab.querySelector(".nav-label")?.textContent?.trim();
      if (name) tab.title = name;
    }
    for (const frame of frames) { frame.relabel(outlineWords()); frame.filter?.relabel(filterWords()); }
  });
  /** Refresh the frame and palette in the language now chosen. */
  function relabel() {
    for (const write of words) write();
    apply();
    if (dialog.open) renderCommands();
  }
  relabel();
  return { setView(next: string) {
    if (focus && next !== maximizedView) { focus = false; maximizedView = maximizeOrigin = null; }
    // A palette action, shortcut or connection link may target a section hidden by a past search.
    if (next === "admin") settingsFilter?.clear();
    view = next; apply();
  }, get splitResearch() { return settings.researchSplit; },
  get sendShortcut() { return settings.sendShortcut; }, openCommands, relabel, reportAppearanceSave };
}
