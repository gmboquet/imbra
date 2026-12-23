import { canChatWith, connectionChoice, modelBadges } from "../connections.js";
import { readTeamSkills, type AgentSave, type SkillSave } from "../team-skills.js";
import type { Participant } from "../space-model.js";
import { candidatesFrom, type Candidate } from "../completion.js";
import type { DelegationDepth } from "../messenger-view.js";
import { readModelClasses } from "../learning.js";
import { actionSelection, catalogRows, selectionKey } from "../model-catalog.js";
import { asideFor } from "../routing-line.js";
import { pictureModels, readModelRoster } from "../model-roster.js";
import { t } from "../i18n.js";
import { mountTeamPeople } from "../team-people-view.js";
import { install } from "./core.js";
import { readArray, nowRFC3339, identifier, errorMessage } from "./support.js";

/*
 * Who and what can be addressed with `@`: people, agents, skills and models, and the Team page's
 * people list.
 */

declare module "./core.js" {
  interface WorkbenchApp {
    refreshAddressable(): void;
    refreshTeamSkills(): void;
    setAddressable(candidates: Candidate[]): void;
    deleteTeamSkill(commandType: "team.agent.delete" | "library.skill.delete", payload: { agent_id: string; expected_revision: number } | { skill_id: string; expected_revision: number }): Promise<void>;
    saveTeamSkill(commandType: "team.agent.save" | "library.skill.save", payload: AgentSave | SkillSave): Promise<void>;
    mountTeamPeople(): void;
    roster(): Participant[];
    delegationDepth(): DelegationDepth | null;
  }
}

install({
  /**
   * Everything `@` can reach, rebuilt whenever the workbench is read.
   *
   * Local models come from what the daemon publishes about the machine it runs on, not from what this
   * client can see — the daemon is where the models actually are, and a client guessing from its own
   * environment would offer things that do not exist there.
   *
   * Providers with no key are filtered out by `candidatesFrom`, so the list only ever offers something
   * that can actually be reached.
   */
  refreshAddressable(): void {
    // Which model plays which part is a fact about the daemon's machine whichever chat is in use.
    const roster = readModelRoster(this.state?.session?.extensions?.["imbra.app:model_roster"]);
    if (this.state) this.workspaceHubs?.setRoster(roster);
    const observation = JSON.stringify([this.state?.session?.extensions?.["imbra.app:local_models"], this.state?.session?.extensions?.["imbra.app:model_roster"]]);
    if (this.state && observation !== this.modelCatalogObservation) { this.modelCatalogObservation = observation; void this.modelDirectory?.refresh(); }

    if (this.durableChat?.enabled()) {
      this.setAddressable(this.durableChat.candidates());
      this.workspaceHubs?.setInventory(this.durableChat.model.identities.map(identity => ({
        id: identity.id, displayName: identity.name, mention: identity.id, kind: identity.kind === "model" ? "model" : "agent",
        source: "workspace", detail: "Workspace participant",
      })), true);
      return;
    }
    if (!this.state) return;
    const ext = this.state.session.extensions;
    const localModels = readArray(ext["imbra.app:local_models"]).flatMap((raw) => {
      const m = raw as Record<string, unknown>;
      if (typeof m["name"] !== "string") return [];
      // Only what can be given a message. An embedding model turns text into vectors and has no
      // notion of a reply, so offering it is offering a name that will be quietly ignored:
      // addressing `@nomic-embed-text` dropped the address and answered from a different model, so
      // the reader got an answer from somebody they had not asked, with nothing on screen saying so.
      if (m["can_answer"] === false) return [];
      return [
        { name: m["name"], ...(typeof m["size_bytes"] === "number" ? { sizeBytes: m["size_bytes"] } : {}) },
      ];
    });
    const remoteModels = readArray(ext["imbra.app:credentials"]).flatMap((raw) => {
      const c = raw as Record<string, unknown>;
      if (typeof c["provider"] !== "string" || c["local"] === true) return [];
      const name = typeof c["default_model"] === "string" ? c["default_model"] : c["provider"];
      return [{ name, provider: c["provider"], configured: c["configured"] === true }];
    });
    this.setAddressable([...candidatesFrom({
      agents: this.roster().map((p) => ({ id: p.agentId, name: p.displayName, description: p.description })),
      localModels,
      remoteModels,
      pictureModels: pictureModels(roster),
    }), ...(this.teamSkills?.agents.filter(a => a.enabled).map(a => ({ id: a.agent_id, displayName: a.display_name, mention: a.agent_id, kind: "agent" as const, source: "agent" as const, detail: a.description, agentRevision: a.revision })) ?? []),
    ...(this.connectionCatalog?.connections.filter(canChatWith).map(row => ({ id: connectionChoice(row), displayName: row.label, kind: "model" as const, source: row.local ? "local" as const : "remote" as const, detail: modelBadges(row).join(" · "), mention: connectionChoice(row) })) ?? [])]);
    /*
     * The configured remote providers themselves, so `@remote` reaches the provider's model and
     * `@remote:chat-k3` reaches any other model its key serves. From what the daemon publishes with
     * its class bindings, which names providers; the model directory names only their models.
     */
    const providers = readModelClasses(this.state?.session?.extensions?.["imbra.app:model_classes"]).candidates
      .filter((candidate) => !candidate.local)
      .map((candidate) => ({ id: candidate.provider, displayName: candidate.provider, kind: "model" as const, source: "remote" as const,
        detail: t("chat.providerAddress", { model: candidate.model, provider: candidate.provider }), mention: candidate.provider, provider: candidate.provider }));
    if (providers.length) this.setAddressable([...this.addressable.filter((item) => !providers.some((p) => p.id === item.id)), ...providers]);
    if (this.modelCatalog) {
      /*
       * One entry a model, as Models lists them, said in a few words. Each record was an entry of its
       * own -- base2.5-coder:1.5b twice, once as its saved connection -- under the directory's sentence
       * about how its readiness was known ("Listed by the local runtime in the last workbench
       * observation. Capabilities are runtime reports, not an inference test.") (2026-09-30).
       */
      // In the model picker's words -- "on this machine, free, can see" -- and whether it is answering.
      const said = (model: (typeof this.modelCatalog.models)[number]): string => [
        asideFor({ name: model.model ?? model.label, capabilities: model.capabilities.input_modalities.includes("image") ? ["vision"] : [],
          where: model.local === false ? "remote" : "local" }),
        model.readiness.state === "unavailable" ? t("connections.unavailable") : "",
      ].filter(Boolean).join(" · ");
      // One way to name each thing a model does, the one a person can type: its own name before a saved
      // connection's id, which would go into the message as "@connection/…/1".
      const named = catalogRows(this.modelCatalog.models).flatMap(({ model, members }) => {
        const byOperation = new Map<string, (typeof model.available_actions)[number]>();
        for (const action of [model, ...members].flatMap((each) => each.available_actions)) {
          if (action.operation === "embedding") continue;
          const held = byOperation.get(action.operation);
          if (!held || (!("model" in actionSelection(held)) && "model" in actionSelection(action))) byOperation.set(action.operation, action);
        }
        return [...byOperation.values()].map((action) => ({ model, action }));
      });
      const candidates = new Map(named.map(({ model, action }) => {
        const id = selectionKey(actionSelection(action));
        return [id, { id, displayName: model.label, mention: id, kind: "model" as const, source: model.local === true ? "local" as const : "remote" as const, detail: action.operation === "image_generation" ? "Generates images" : said(model), ...(action.operation === "image_generation" ? { modelOperation: "image_generation" as const } : {}) }] as const;
      }));
      this.setAddressable([...this.addressable.filter(item => item.kind !== "model" || ["cheap", "fast"].includes(item.id) || providers.some((p) => p.id === item.id)), ...candidates.values()]);
    }
    this.workspaceHubs?.setInventory(this.addressable, false);
  },

  refreshTeamSkills(): void {
    try {
      this.teamSkills = readTeamSkills(this.state?.session?.extensions?.["imbra.app:team_skills"]);
      const failure = this.state?.session?.extensions?.["imbra.app:team_skills_error"];
      const message = failure && typeof failure === "object" && !Array.isArray(failure) && typeof failure["message"] === "string" ? failure["message"] : "";
      this.teamSkillsIssue = this.teamSkills ? "" : message || "Saved skills are unavailable. Connect to a compatible runtime and refresh.";
    } catch (error) { this.teamSkills = null; this.teamSkillsIssue = errorMessage(error, "Agent and skill configuration could not be read."); }
    this.teamSkillsView?.setDirectory(this.teamSkills, this.teamSkillsIssue);
    this.skillComposer?.refresh();
  },

  setAddressable(candidates: Candidate[]): void {
    // Workbench heartbeats must not reset the option someone has highlighted.
    if (JSON.stringify(candidates) === JSON.stringify(this.addressable)) return;
    this.addressable = candidates;
    this.refreshComposerCompletions?.();
  },

  /** Remove an agent or a skill at the revision the person was looking at; the daemon refuses a stale one. */
  async deleteTeamSkill(commandType: "team.agent.delete" | "library.skill.delete",
    payload: { agent_id: string; expected_revision: number } | { skill_id: string; expected_revision: number }): Promise<void> {
    const scope = this.state.session.authority.writable_scopes[0];
    if (!scope || !this.connected) throw new Error("Connect to a writable workspace before deleting.");
    const commandID = identifier("command"), key = `${commandType}:${commandID}`;
    const receipt = await this.gateway.submitCommand({ schema_version: "1.0.0", command_id: commandID, client_request_id: identifier("web"), idempotency_key: key,
      command_type: commandType, target_id: "agent_id" in payload ? payload.agent_id : payload.skill_id, scope, payload: { ...payload },
      authority: this.state.session.authority, issued_at: nowRFC3339(), deadline: new Date(Date.now() + 60_000).toISOString(),
      expected_revision: this.state.program.revision, extensions: { "imbra.app:surface": "web" } });
    if (receipt.state !== "applied" || receipt.command_id !== commandID || receipt.revision !== payload.expected_revision) throw new Error("The deletion was not confirmed by the workspace.");
    this.state = await this.gateway.getWorkbench(); this.render();
  },

  async saveTeamSkill(commandType: "team.agent.save" | "library.skill.save", payload: AgentSave | SkillSave): Promise<void> {
    const scope = this.state.session.authority.writable_scopes[0];
    if (!scope || !this.connected) throw new Error("Connect to a writable workspace before saving.");
    const commandID = identifier("command"), key = `${commandType}:${commandID}`;
    const receipt = await this.gateway.submitCommand({ schema_version: "1.0.0", command_id: commandID, client_request_id: identifier("web"), idempotency_key: key,
      command_type: commandType, target_id: "agent_id" in payload ? payload.agent_id : payload.skill_id, scope, payload: { ...payload },
      authority: this.state.session.authority, issued_at: nowRFC3339(), deadline: new Date(Date.now() + 60_000).toISOString(),
      expected_revision: this.state.program.revision, extensions: { "imbra.app:surface": "web" } });
    if (receipt.state !== "accepted" || receipt.command_id !== commandID || receipt.idempotency_key !== key || receipt.revision !== payload.expected_revision + 1) throw new Error("The save was not confirmed for this revision. Refresh to check it before retrying.");
    this.state = await this.gateway.getWorkbench(); this.render();
    const saved = "agent_id" in payload ? this.teamSkills?.agents.find(a => a.agent_id === payload.agent_id) : this.teamSkills?.skills.find(s => s.skill_id === payload.skill_id);
    if (!saved || saved.revision < receipt.revision) throw new Error("The save was accepted, but its saved version could not be reloaded. Refresh to check it.");
  },

  mountTeamPeople(): void {
    const host = this.root.querySelector<HTMLElement>("#team-people");
    if (!host || this.teamPeople) return;
    this.teamPeople = mountTeamPeople(host, {
      list: async () => (await this.gateway.people()).people,
      add: (input) => this.gateway.addPerson(input),
      merge: (fromId, intoId) => this.gateway.mergePeople(fromId, intoId),
      forget: (personId, expectedRevision) => this.gateway.forgetPerson(personId, expectedRevision),
      voiceSamples: (personId) => this.gateway.voiceSamples(personId),
      clipUrl: (audioPath, startMs, endMs) => this.gateway.clipUrl(audioPath, startMs, endMs),
      verifyVoice: (personId, isThem) => this.gateway.verifyVoice(personId, isThem),
      // Counted from the same index the Library shows, so the two never disagree about how much is
      // known about somebody.
      mentions: (personId) => {
        const target = `person:${personId}`;
        return this.explorerItems().filter((item) => item.links.some((l) => l.targetId === target)).length;
      },
      announce: (message, isError) => {
        this.announce(message, isError === true);
        // The Library's index holds people too; a change here has to reach it.
        // And the graph, which draws them too.
        void this.gateway.people().then(({ people }) => { this.people = people; this.explorer?.refresh(); this.info?.refresh(); }).catch(() => {});
      },
    });
  },

  roster(): Participant[] {
    const declared = this.state.session.extensions["imbra.app:participants"];
    if (!Array.isArray(declared)) return [];
    return declared.flatMap((raw) => {
      const p = raw as Record<string, unknown>;
      if (typeof p["agent_id"] !== "string") return [];
      return [{
        agentId: p["agent_id"],
        displayName: typeof p["display_name"] === "string" ? p["display_name"] : p["agent_id"],
        description: typeof p["description"] === "string" ? p["description"] : "",
        capabilities: Array.isArray(p["capabilities"]) ? (p["capabilities"] as string[]) : [],
        maxConcurrency: typeof p["max_concurrency"] === "number" ? p["max_concurrency"] : 1,
      }];
    });
  },

  /**
   * Participants, from the agent registrations the workbench carries.
   *
   * Absent when a deployment does not publish them, in which case the roster renders empty rather than
   * inventing names — a made-up participant list would make routing unreviewable, which is the one
   * thing description routing has going for it.
   */
  /**
   * How far work may be handed on, as the daemon reports it.
   *
   * Null when it says nothing, which an older daemon does and which is not the same as a limit of
   * zero — "never hands work on" is a real setting and must not be invented from silence.
   */
  delegationDepth(): DelegationDepth | null {
    const raw = this.state.session.extensions["imbra.app:delegation"];
    if (typeof raw !== "object" || raw === null) return null;
    const it = raw as Record<string, unknown>;
    if (typeof it["max_depth"] !== "number" || typeof it["summary"] !== "string") return null;
    return {
      maxDepth: it["max_depth"],
      summary: it["summary"],
      setBy: typeof it["set_by"] === "string" ? it["set_by"] : "this daemon's configuration",
    };
  },
});
