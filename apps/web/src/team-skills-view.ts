import { suggestedIdentifier, type AgentSave, type SkillSave, type ManagedAgent, type LibrarySkill, type TeamSkillsDirectory } from "./team-skills.js";
import { t as tt } from "./i18n.js";
import { iconButton } from "./icons.js";
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = ""): HTMLElementTagNameMap[K] => { const n = document.createElement(tag); n.textContent = text; n.className = cls; return n; };
const button = (text: string, action: () => void) => { const b = el("button", text); b.type = "button"; b.addEventListener("click", action); return b; };
const field = (parent: HTMLElement, label: string, value: string, multiline = false, required = false, max = 32000) => {
  const row = el("label", "", "field"), caption = el("span", label), input = multiline ? el("textarea") : el("input");
  // Named outright as well as wrapped: a field whose only name is the label text around it read as
  // an unnamed textbox to assistive tools, so "Agent name" was three anonymous boxes in a row.
  input.setAttribute("aria-label", label);
  input.value = value; input.required = required; input.maxLength = max; input.spellcheck = true;
  if (multiline) (input as HTMLTextAreaElement).rows = 4;
  row.append(caption, input); parent.append(row); return input;
};
const checkbox = (parent: HTMLElement, label: string, checked: boolean) => { const row = el("label", "", "team-skill-check"), input = el("input"); input.type = "checkbox"; input.setAttribute("aria-label", label); input.checked = checked; row.append(input, el("span", label)); parent.append(row); return input; };

export function mountTeamSkills(root: HTMLElement, options: {
  saveAgent: (value: AgentSave) => Promise<void>; saveSkill: (value: SkillSave) => Promise<void>;
  /** Remove one for good, at the revision shown; absent, no Delete is offered. */
  deleteAgent?: (agent: ManagedAgent) => Promise<void>; deleteSkill?: (skill: LibrarySkill) => Promise<void>;
  message: (agent: ManagedAgent) => void; useSkill: (skill: LibrarySkill) => void; refresh: () => void;
  /** The folder an agent's allowed folders are relative to, where the daemon says; see the agent editor. */
  workspaceRoot?: () => Promise<string | null>;
}) {
  let directory: TeamSkillsDirectory | null = null, availability = "Loading agents and skills…", listKey = "";
  const agentHost = root.querySelector<HTMLElement>("#team-agent-directory"), skillHost = root.querySelector<HTMLElement>("#library-skills");
  const mount = (host: HTMLElement | null, kind: "agent" | "skill") => {
    if (!host) return null;
    const title = kind === "agent" ? tt("team.yourAgents") : tt("team.skills"), heading = el("div", "", "library-heading"), copy = el("div");
    copy.append(el("h3", title), el("p", kind === "agent" ? tt("team.giveAnAgentResponsibilitiesAnd") : tt("team.saveReusableInstructionsTypeIn"), "muted"));
    const editor = el("div", "", "team-skill-editor"), list = el("div", "", "team-skill-list"), status = el("p", availability, "muted"); status.setAttribute("role", "status");
    const add = button(kind === "agent" ? tt("team.addAgent") : tt("team.createSkill"), () => edit(null)); add.disabled = true;
    const reload = iconButton("refresh", tt("team.refresh"), () => options.refresh());
    const headerActions = el("div", "", "workspace-hub-actions"); headerActions.append(add, reload); heading.append(copy, headerActions); host.append(heading, status, editor, list); let open = false, saving = false;
    const edit = (existing: ManagedAgent | LibrarySkill | null) => {
      if (!directory) return;
      if (open) { editor.scrollIntoView({block:"nearest"}); editor.querySelector<HTMLInputElement>("input")?.focus({preventScroll:true}); return; }
      open = true; editor.replaceChildren();
      const form = el("form"); form.setAttribute("aria-label", `${existing ? tt("team.edit2") : tt("team.create")} ${kind}`);
      const a = kind === "agent" ? existing as ManagedAgent | null : null, s = kind === "skill" ? existing as LibrarySkill | null : null;
      const name = field(form, kind === "agent" ? tt("team.agentName") : tt("team.skillNameForCommands"), a?.display_name ?? s?.name ?? "", false, true, kind === "agent" ? 120 : 64);
      if (kind === "skill") { (name as HTMLInputElement).pattern = "[a-z][a-z0-9-]{0,63}"; name.spellcheck = false; name.placeholder = tt("team.reviewResearch"); }
      const description = field(form, tt("team.shortDescription"), existing?.description ?? "", false, false, 2000);
      const instructions = field(form, kind === "agent" ? tt("team.responsibilitiesAndInstructions") : tt("team.instructions"), existing?.instructions ?? "", true, true);
      const enabled = checkbox(form, kind === "agent" ? tt("team.enabledForNewMessages") : tt("team.availableInChat"), existing?.enabled ?? true);
      let read: HTMLInputElement | undefined, ls: HTMLInputElement | undefined, roots: HTMLInputElement | HTMLTextAreaElement | undefined;
      let workspace: string | null = null;
      if (kind === "agent") {
        const access = el("fieldset"), legend = el("legend", tt("team.fileAccess")); access.append(legend);
        read = checkbox(access, tt("team.readFiles"), a?.permissions.allowed_tools.includes("read") ?? false);
        ls = checkbox(access, tt("team.listFolders"), a?.permissions.allowed_tools.includes("ls") ?? false);
        read.disabled = !directory.capabilities.allowed_tools.includes("read"); ls.disabled = !directory.capabilities.allowed_tools.includes("ls");
        roots = field(access, tt("team.allowedFoldersRelativeToThis"), a?.permissions.read_roots.join("\n") ?? "", true, false, 4096);
        roots.spellcheck = false; roots.placeholder = tt("team.researchDatasets");
        /*
         * Which workspace, said: "relative to this workspace" named no folder, so nobody could tell what
         * to type for a folder they had added to the Library (2026-09-30). One inside it may be pasted whole.
         */
        const rootsField = roots;
        void options.workspaceRoot?.().then((found) => {
          if (!found) return;
          workspace = found.replace(/[\\/]+$/, "");
          const caption = rootsField.parentElement?.querySelector("span");
          if (caption) caption.textContent = tt("team.allowedFoldersInside", { root: workspace });
          rootsField.setAttribute("aria-label", tt("team.allowedFoldersInside", { root: workspace }));
        }).catch(() => undefined);
        (roots as HTMLTextAreaElement).rows = 2;
        const updateAccess = () => { if (roots?.parentElement) roots.parentElement.hidden = !read?.checked && !ls?.checked; };
        read.addEventListener("change", updateAccess); ls.addEventListener("change", updateAccess); updateAccess();
        access.append(el("p", tt("team.chooseWhatThisAgentCan"), "muted"));
        const limits = el("details"); limits.append(el("summary", tt("team.fileAccessLimits")), el("p", tt("team.fileAccessReturnsBoundedText"), "muted")); access.append(limits); form.append(access);
      }
      const identity = el("details"); identity.append(el("summary", tt("team.stableIdentifier")));
      const id = field(identity, kind === "agent" ? tt("team.agentId") : tt("team.skillId"), a?.agent_id ?? s?.skill_id ?? "", false, true, 64) as HTMLInputElement;
      id.pattern = "[a-z][a-z0-9_-]{0,63}"; id.spellcheck = false; id.readOnly = !!existing; form.append(identity);
      let expectedRevision = existing?.revision ?? 0;
      let explicitId = !!existing; id.addEventListener("input", () => { explicitId = true; });
      name.addEventListener("input", () => { if (!explicitId) id.value = suggestedIdentifier(name.value) || `${kind}-${crypto.randomUUID().slice(0, 8)}`; });
      const feedback = el("p", existing ? tt("team.editingRevisionChangesApplyTo", { revision: existing.revision }) : "", "muted"); feedback.setAttribute("role", "status");
      const actions = el("div", "", "workspace-hub-actions"), save = el("button", existing ? tt("team.saveChanges") : kind === "agent" ? tt("team.createAgent") : tt("team.createSkill")); save.type = "submit";
      const cancel = button(tt("team.cancel"), () => { if (!saving) { editor.replaceChildren(); open = false; add.focus(); } }); cancel.className = "secondary";
      actions.append(save, cancel); form.append(feedback, actions); editor.append(form); form.scrollIntoView({block:"nearest"}); name.focus({preventScroll:true});
      form.addEventListener("submit", async event => {
        event.preventDefault(); if (saving) return;
        const fail = (message: string) => { feedback.textContent = message; feedback.setAttribute("role", "alert"); };
        if (!name.value.trim() || !instructions.value.trim()) { fail(tt("team.enterANameAndInstructions")); return; }
        if (!/^[a-z][a-z0-9_-]{0,63}$/.test(id.value)) { identity.open = true; fail(tt("team.chooseAnIdentifierStartingWith")); id.focus(); return; }
        if (kind === "skill" && !/^[a-z][a-z0-9-]{0,63}$/.test(name.value.trim())) { fail(tt("team.useALowercaseSkillName")); name.focus(); return; }
        // A folder inside the workspace given whole is the same folder given from the workspace.
        const inside = (scope: string): string => workspace && (scope === workspace || scope.startsWith(`${workspace}/`)) ? scope.slice(workspace.length + 1) || "." : scope;
        const scopes = [...new Set((roots?.value ?? "").split(/\r?\n/).map(s => inside(s.trim().replace(/\/+$/, ""))).filter(Boolean))];
        const allowed: ("read" | "ls")[] = []; if (read?.checked && !read.disabled) allowed.push("read"); if (ls?.checked && !ls.disabled) allowed.push("ls");
        if (allowed.length && !scopes.length) { fail(tt("team.chooseAtLeastOneWorkspace")); roots?.focus(); return; }
        if (allowed.length && scopes.some(scope => scope !== "." && (scope.startsWith("/") || scope.includes("\\") || scope.split("/").some(segment => !segment || segment.startsWith("."))))) { fail(tt("team.useWorkspaceRelativeFoldersWithout")); roots?.focus(); return; }
        saving = true; const controls = [...form.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLTextAreaElement>("input, button, textarea")]; const wasDisabled = controls.map(c => c.disabled); controls.forEach(c => { c.disabled = true; });
        feedback.textContent = tt("team.saving"); feedback.setAttribute("role", "status");
        try {
          const common = { description: description.value.trim(), instructions: instructions.value.trim(), enabled: enabled.checked, expected_revision: expectedRevision };
          if (kind === "agent") await options.saveAgent({ ...common, agent_id: id.value, display_name: name.value.trim(), permissions: { allowed_tools: allowed, read_roots: allowed.length ? scopes : [] } });
          else await options.saveSkill({ ...common, skill_id: id.value, name: name.value.trim() });
          editor.replaceChildren(); open = false; status.textContent = enabled.checked ? (kind === "agent" ? tt("team.agentSavedItsAccessApplies") : tt("team.skillSavedChooseItWith")) : (kind === "agent" ? tt("team.agentDisabledForNewMessages") : tt("team.skillDisabledForNewMessages")); add.focus();
        } catch (error) {
          fail(tt("team.yourDraftIsKeptRefresh", { value: error instanceof Error ? error.message : tt("team.theSaveCouldNotBe") }));
          if (!actions.querySelector("[data-compare-saved]")) {
            const compare = button(tt("team.compareSavedVersion"), () => {
              const latest = kind === "agent" ? directory?.agents.find(x => x.agent_id === id.value) : directory?.skills.find(x => x.skill_id === id.value);
              if (!latest) { feedback.textContent = tt("team.noSavedVersionIsLoaded"); return; }
              const details = el("details"); details.open = true; details.append(el("summary", tt("team.savedRevision", { revision: latest.revision })));
              details.append(el("pre", JSON.stringify(latest, null, 2)));
              details.append(button(tt("team.applyThisDraftToRevision", { revision: latest.revision }), () => { if (saving) return; expectedRevision = latest.revision; feedback.textContent = tt("team.yourDraftIsReadyTo", { expectedRevision }); details.remove(); }));
              editor.append(details);
            }); compare.dataset["compareSaved"] = "true"; actions.append(compare);
          }
          // Refresh updates only the list. The failed edit remains reviewable above it.
        } finally { saving = false; controls.forEach((c, i) => { c.disabled = wasDisabled[i] ?? false; }); }
      });
    };
    return { render() {
      status.textContent = availability; add.disabled = !directory;
      list.replaceChildren(); if (!directory) return;
      const items = kind === "agent" ? directory.agents : directory.skills;
      if (!items.length) list.append(el("p", kind === "agent" ? tt("team.noCustomAgentsYetAdd") : tt("team.noSkillsYetCreateInstructions"), "muted"));
      for (const item of items) {
        const a = kind === "agent" ? item as ManagedAgent : null, s = kind === "skill" ? item as LibrarySkill : null;
        const row = el("article", "", "workspace-person-row"), text = el("div"), name = a?.display_name ?? s!.name;
        text.append(el("strong", name), el("span", item.enabled ? tt("team.enabled") : tt("team.disabled"), "team-skill-badge"), el("p", item.description, "muted"));
        if (a) text.append(el("p", a.permissions.allowed_tools.length ? tt("team.in", { join: a.permissions.allowed_tools.map(t => t === "read" ? "Read files" : "List folders").join(" · "), join2: a.permissions.read_roots.join(", ") }) : tt("team.messageAndInstructionsOnlyNo"), "muted"));
        const actions = el("div", "", "workspace-hub-actions"), editButton = button(tt("team.edit2"), () => edit(item)); editButton.setAttribute("aria-label", tt("team.edit", { name })); actions.append(editButton);
        if (item.enabled) { const use = button(a ? tt("team.message2") : tt("team.useInChat2"), () => { if (a) options.message(a); else options.useSkill(s!); }); use.setAttribute("aria-label", a ? tt("team.message", { name }) : tt("team.useInChat", { name })); actions.append(use); }
        // Delete, asked first. Saving was the only verb here, so a thing added by mistake could be
        // disabled and renamed but never made to go.
        const remove = a ? options.deleteAgent : options.deleteSkill;
        if (remove) {
          const del = button(tt("team.delete"), () => {
            const confirmation = el("div", "", "person-forget-confirm");
            confirmation.append(
              el("p", tt("team.deleteConfirm", { name })),
              el("p", a ? tt("team.deleteAgentKeeps") : tt("team.deleteSkillKeeps"), "muted"),
              button(a ? tt("team.deleteAgent") : tt("team.deleteSkill"), () => {
                void (a ? options.deleteAgent!(a) : options.deleteSkill!(s!))
                  .then(() => { status.textContent = tt("team.deleted", { name }); options.refresh(); })
                  .catch((error: unknown) => { status.textContent = error instanceof Error ? error.message : tt("team.deleteFailed", { name }); });
              }),
              button(tt("team.cancel"), () => options.refresh()),
            );
            actions.replaceChildren(confirmation);
          });
          del.setAttribute("aria-label", tt("team.deleteNamed", { name }));
          actions.append(del);
        }
        row.append(text, actions); list.append(row);
      }
    } };
  };
  const agents = mount(agentHost, "agent"), skills = mount(skillHost, "skill"); // i18n-exempt: kind identifiers, not text
  return { setDirectory(next: TeamSkillsDirectory | null, message = "") {
    directory = next; availability = message || (next ? "" : "Agent and skill settings are unavailable. Connect to a compatible runtime and refresh.");
    const key = JSON.stringify([next, availability]); if (key === listKey) return; listKey = key; agents?.render(); skills?.render();
  }, openSkills() { skillHost?.scrollIntoView({ block: "start" }); skillHost?.querySelector<HTMLButtonElement>("button")?.focus(); } };
}
