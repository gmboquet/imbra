/** A chosen skill remains a versioned attachment to the draft until Send accepts it. */
import { t } from "./i18n.js";
export interface SkillChoice {
  id: string; revision: number; name: string; slug: string; description: string; enabled: boolean; selectionKey?: number;
}
export interface SkillCatalog {
  skills: readonly SkillChoice[]; state: "loading" | "ready" | "error"; error?: string;
}

export function activeSkill(text: string, caret: number): { start: number; query: string } | null {
  const before = text.slice(0, caret), start = before.lastIndexOf("/");
  if (start < 0 || (start > 0 && !/\s/.test(before[start - 1]!))) return null;
  const query = before.slice(start + 1);
  // A slash inside a URL, path or ordinary division never claims the composer.
  if (!/^(?:[\p{L}_-][\p{L}\p{N}_-]*)?$/u.test(query)) return null;
  const suffix = text.slice(caret).split(/\s/u, 1)[0] ?? "";
  if (suffix.includes("/") || suffix.includes("\\") || suffix.includes(".")) return null;
  return { start, query };
}
export function skillMatches(query: string, skills: readonly SkillChoice[]): SkillChoice[] {
  const q = query.normalize("NFC").toLocaleLowerCase();
  return skills.filter(s => s.enabled && [s.name, s.slug, s.description].some(v => v.normalize("NFC").toLocaleLowerCase().includes(q)))
    .sort((a, b) => Number(!a.slug.startsWith(q)) - Number(!b.slug.startsWith(q)) || a.name.localeCompare(b.name));
}
/**
 * A skill named in full at the start of a message, "/one-line what is the flow at K-7?", as the skill chosen.
 *
 * The list offers a skill only while its name is being typed; typed whole and sent with Enter, the name
 * went to the model as the words "/one-line", and the skill's instructions never came with it. Only an
 * enabled skill's exact name counts, so "/usr/bin" or a slash in the middle of a sentence stays text.
 */
export function leadingSkill(text: string, skills: readonly SkillChoice[]): { skill: SkillChoice; text: string } | null {
  const match = /^\s*\/([\p{L}_-][\p{L}\p{N}_-]*)(?=\s|$)/u.exec(text);
  if (!match) return null;
  const named = match[1]!.normalize("NFC").toLocaleLowerCase();
  const skill = skills.find((each) => each.enabled && each.slug.normalize("NFC").toLocaleLowerCase() === named);
  return skill ? { skill, text: text.slice(match[0].length).replace(/^\s+/u, "") } : null;
}
export function consumeSkillToken(text: string, caret: number): { text: string; caret: number } | null {
  const token = activeSkill(text, caret);
  return token ? { text: text.slice(0, token.start) + text.slice(caret), caret: token.start } : null;
}

export function mountSkillCompletion(input: HTMLTextAreaElement, box: HTMLElement, chips: HTMLElement, options: {
  catalog: () => SkillCatalog; changed: () => void; library: () => void; retry: () => void;
}) {
  let generation = 0;
  let selected: SkillChoice[] = [], matches: SkillChoice[] = [], active = 0, requested = false;
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "") => { const n = document.createElement(tag); n.textContent = text; return n; };
  const button = (label: string, fn: () => void) => { const b = el("button", label); b.type = "button"; b.addEventListener("click", fn); return b; };
  const close = () => { requested = false; box.hidden = true; box.replaceChildren(); input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant"); };
  const renderChips = () => {
    chips.replaceChildren(); chips.hidden = !selected.length;
    for (const skill of selected) {
      const row = el("li"), label = el("span", skill.name);
      label.title = t("chat.revision", { revision: skill.revision });
      // A cross, named in full for whoever cannot see it: the name spelled out again beside the chip was a
      // green button as wide as the chip itself, the loudest thing in the composer (2026-10-01).
      const remove = button("×", () => { selected = selected.filter(s => s.id !== skill.id); renderChips(); input.focus(); options.changed(); });
      remove.setAttribute("aria-label", t("chat.remove", { name: skill.name })); remove.title = t("chat.remove", { name: skill.name });
      remove.className = "secondary skill-remove"; row.append(label, remove); chips.append(row);
    }
  };
  const render = () => {
    box.hidden = false; box.replaceChildren(); input.setAttribute("aria-controls", box.id); input.setAttribute("aria-expanded", "true");
    const catalog = options.catalog(), list = el("ul"); list.className = "completion-list"; list.setAttribute("role", "listbox"); list.setAttribute("aria-label", t("chat.chooseASkill"));
    matches.slice(0, 50).forEach((skill, index) => {
      const row = el("li"); row.className = "completion-row"; row.id = `skill-option-${index}`;
      row.setAttribute("role", "option"); row.setAttribute("aria-selected", String(index === active)); row.dataset["skillIndex"] = String(index);
      const name = el("span", skill.name), detail = el("span", `/${skill.slug} · ${skill.description}`);
      name.className = "completion-name"; detail.className = "completion-detail"; row.append(name, detail); list.append(row);
    });
    box.append(list);
    if (matches.length) input.setAttribute("aria-activedescendant", `skill-option-${active}`); else input.removeAttribute("aria-activedescendant");
    const note = el("p"); note.className = "completion-more"; note.setAttribute("role", "status");
    note.textContent = catalog.state === "loading" ? t("chat.loadingSkills") : catalog.state === "error" ? (catalog.error || t("chat.skillsCouldNotBeLoaded")) : matches.length ? t("chat.enterSelectsASkillYour") : t("chat.noMatchingSkillsCreateOne");
    box.append(note, button(t("chat.manageSkillsInLibrary"), () => { close(); options.library(); }));
    if (catalog.state === "error") box.append(button(t("chat.retryLoadingSkills"), options.retry));
    if (matches.length > 50) box.append(el("p", t("chat.moreKeepTypingToNarrow", { value: matches.length - 50 })));
  };
  const update = (preserve = false) => {
    const token = activeSkill(input.value, input.selectionStart ?? input.value.length);
    if (!token) { if (requested) close(); return false; }
    const previous = preserve ? matches[active]?.id : undefined;
    requested = true; matches = skillMatches(token.query, options.catalog().skills);
    active = Math.max(0, Math.min(49, matches.findIndex(s => s.id === previous))); render(); return true;
  };
  const choose = (index: number) => {
    const skill = matches[index], latest = options.catalog().skills.find(s => s.id === skill?.id);
    if (!skill || !latest?.enabled || latest.revision !== skill.revision) { update(); return; }
    const next = consumeSkillToken(input.value, input.selectionStart ?? input.value.length); if (!next) return close();
    if (selected.length >= 8 && !selected.some(s => s.id === skill.id)) { const note = el("p", t("chat.chooseUpToEightSkills")); note.setAttribute("role", "alert"); box.append(note); return; }
    selected = [...selected.filter(s => s.id !== skill.id), { ...skill, selectionKey: ++generation }]; renderChips();
    input.value = next.text; input.setSelectionRange(next.caret, next.caret); close(); options.changed(); input.focus();
  };
  box.addEventListener("mousedown", e => {
    const row = (e.target as HTMLElement).closest<HTMLElement>("[data-skill-index]");
    if (row) { e.preventDefault(); choose(Number(row.dataset["skillIndex"])); }
    // Buttons must remain usable when the textarea blurs before their click.
    else if ((e.target as HTMLElement).closest("button")) e.preventDefault();
  });
  return {
    update, close, refresh: () => { if (requested) update(true); },
    selection: () => selected.map(s => ({ ...s })),
    add: (skill: SkillChoice) => { const current = options.catalog().skills.find(s => s.id === skill.id); if (!current?.enabled || current.revision !== skill.revision) return false; if (selected.length >= 8 && !selected.some(s => s.id === skill.id)) return false; selected = [...selected.filter(s => s.id !== skill.id), { ...skill, selectionKey: ++generation }]; renderChips(); options.changed(); return true; },
    accepted: (sent: readonly SkillChoice[]) => { selected = selected.filter(s => !sent.some(x => x.selectionKey === s.selectionKey && x.id === s.id && x.revision === s.revision)); renderChips(); },
    validate: () => {
      const catalog = options.catalog();
      if (!selected.length) return "";
      if (catalog.state !== "ready") return "Skills are not available yet. Retry loading them or remove the selection; your draft is kept.";
      for (const skill of selected) {
        const current = catalog.skills.find(s => s.id === skill.id);
        if (!current?.enabled || current.revision !== skill.revision) return `${skill.name} changed or is no longer enabled. Remove it and choose its current version; your draft is kept.`;
      }
      return "";
    },
    keydown: (event: KeyboardEvent): boolean => {
      if (!requested || event.isComposing) return false;
      if (event.key === "Escape") { event.preventDefault(); close(); return true; }
      if (["ArrowDown", "ArrowUp"].includes(event.key)) {
        event.preventDefault(); const n = Math.min(matches.length, 50); if (n) active = (active + (event.key === "ArrowDown" ? 1 : -1) + n) % n;
        render(); box.querySelector(`#skill-option-${active}`)?.scrollIntoView?.({ block: "nearest" }); return true;
      }
      if (event.key === "Enter" && !event.shiftKey || event.key === "Tab" && !event.shiftKey) {
        event.preventDefault(); if (matches.length) choose(active); return true;
      }
      return false;
    },
  };
}
