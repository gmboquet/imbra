import type { PreviewSource } from "../resource-preview-events.js";
import { dataKind } from "../data-kinds.js";
import { joinPassages, passagesFor } from "../conversation-files.js";
import { drawnByPreview } from "../data-view.js";
import { decodeKnowledgeGraph } from "@imbra/client-contracts";
import { ClientGateway as BaseGateway } from "../gateway.js";
import { t } from "../i18n.js";
import {
  agentsToItems,
  artifactsToItems,
  claimsToItems,
  conversationsToItems,
  devicesToItems,
  modelsToItems,
  peopleToItems,
  projectsToItems,
  resolveLinks,
  resourcesToItems,
  tasksToItems,
  withMentions,
  type ExplorerItem,
} from "../knowledge-explorer.js";
import { mountKnowledgeExplorer } from "../panel-explorer.js";
import { mountInfoView, runOfEvidence } from "../info-view.js";
import { install } from "./core.js";
import { CLAIM_PAGE, readArray } from "./support.js";

/*
 * The Info view and the explorer over everything given to the app.
 */

declare module "./core.js" {
  interface WorkbenchApp {
    explorerItems(): ExplorerItem[];
    withPassages(source: PreviewSource): PreviewSource;
    mountInfo(): void;
    openPath(path: string, label?: string): void;
    revealFile(path: string): boolean;
    mountExplorer(): void;
  }
}

install({
  /**
   * Everything a model can read here, flattened into one list.
   *
   * Rebuilt on each render rather than cached: the workbench document is replaced wholesale by every
   * poll, so a cached index would be a copy of a document that no longer exists — and the pane would
   * show a store that had moved on without it.
   */
  explorerItems(): ExplorerItem[] {
    const claims = (this.state?.knowledge?.claims ?? []) as unknown as Record<string, unknown>[];
    const artifacts = (this.state?.artifacts ?? []) as unknown as Record<string, unknown>[];
    /*
     * The agents, models and machines the session already publishes.
     *
     * Read from the extensions rather than fetched: the daemon has been publishing all three on
     * every workbench read the whole time, and only two screens rendered any of it. Projecting them
     * as items means one search and one set of views covers them, and an agent turns up beside the
     * claims it produced instead of on a page of its own.
     */
    const ext = this.state?.session?.extensions ?? {};
    const list = (key: string): Record<string, unknown>[] =>
      readArray((ext as Record<string, unknown>)[key]) as Record<string, unknown>[];

    const built: ExplorerItem[] = [
      ...resourcesToItems(this.resources),
      ...projectsToItems(this.projects, this.tasks),
      ...claimsToItems(claims),
      ...artifactsToItems(artifacts),
      /*
       * Archived ones too, marked as archived.
       *
       * Left out, the Library said "No conversations yet. Start one in Chat." about a workspace whose
       * conversations were all archived, and searching an archived title here found nothing.
       */
      ...conversationsToItems(this.stored.conversations),
      ...agentsToItems(list("imbra.app:participants")),
      ...modelsToItems(list("imbra.app:local_models"), list("imbra.app:credentials")),
      ...devicesToItems(list("imbra.app:devices")),
      ...tasksToItems(this.tasks),
      ...peopleToItems(this.people.map((p) => ({
        id: p.personId,
        name: p.displayName,
        aliases: p.aliases,
        handles: p.handles,
        notes: p.notes,
        voiceprintId: p.voiceprintId,
      }))),
    ];
    /*
     * Resolved as a last pass, once every kind is in the list.
     *
     * It has to be last: a link can only be checked against the ids the index actually ended up
     * with, and each builder above knows only its own kind. Before this, a task assigned to
     * `researcher-42` never matched the person item `person:researcher-42`, so the
     * person view said "nothing refers to them yet" about somebody with three tasks against them --
     * and it said it for only one of two people, because the other's stored assignee happened to
     * carry the prefix already.
     */
    // With the people their text names (`withMentions`), before the edges are resolved.
    return resolveLinks(withMentions(built));
  },

  /**
   * What the workspace read from a file whose bytes this client cannot fetch.
   *
   * A chat's file chip opened a preview that read "There is no copy of this the workbench can reach"
   * for every file that was not a picture — the daemon serves the bytes of pictures only, by design,
   * and nothing else was offered. A file the chat carries was read into the store before it could be
   * sent, so its passages are here already: they are shown, framed as what was read rather than as the
   * file. With none loaded, the preview says that in words instead of sounding like a fault.
   *
   * Not for a picture or a recording, which have bytes; not for a format the daemon draws from the file
   * itself; and not for anything that already brought its own text.
   */
  withPassages(source: PreviewSource): PreviewSource {
    if (source.href !== null || source.text || !source.path || source.artifactId || drawnByPreview(source)) return source;
    const claims = this.state?.knowledge?.claims ?? [];
    const read = passagesFor(claims, source.path);
    const older = (this.state?.knowledge?.total_claims ?? claims.length) > claims.length;
    if (read.length === 0) return { ...source, absent: t("chat.fileNotReadYet") };
    return {
      ...source,
      // The passages are text whatever the file was; a CSV's passages drawn as a table would be a
      // table nobody wrote.
      kind: "text",
      text: joinPassages(read),
      textNote: t("chat.passagesRead", { count: read.length }) + (older ? ` ${t("chat.passagesMayBeOlder")}` : ""),
    };
  },

  /**
   * The Info view over what the Library's pieces already show.
   *
   * The graph is new; the fact list and the file explorer are the ones the Library had, placed in
   * Info's panes by the markup. A gateway without the graph route gets no graph source, so the view
   * says the daemon does not serve one instead of offering a retry that can never work.
   */
  mountInfo(): void {
    const host = this.root.querySelector<HTMLElement>("#info-view");
    const pane = (name: string): HTMLElement | null => this.root.querySelector<HTMLElement>(`[data-info-pane="${name}"]`);
    const graph = pane("graph"), facts = pane("facts"), files = pane("files");
    if (!host || !graph || !facts || !files || this.info) return;
    const served = this.gateway.knowledgeGraph !== BaseGateway.prototype.knowledgeGraph;
    let storage: Storage | undefined;
    try { storage = window.localStorage; } catch { storage = undefined; }
    this.info = mountInfoView(host, { graph, facts, files }, {
      ...(served ? { graphPage: async (cursor: string | null) => decodeKnowledgeGraph(await this.gateway.knowledgeGraph({ limit: 500, ...(cursor ? { cursor } : {}) })) } : {}),
      openLibrary: () => this.showView("knowledge"),
      // Who the graph draws: a change to it is a reason to draw again (`InfoViewOptions.peopleKey`).
      peopleKey: () => this.people.map((p) => `${p.personId}:${p.displayName}:${[...(p.aliases ?? []), ...(p.handles ?? [])].join(",")}`).join("|"),
      // Null until the workbench has been read: the placeholder holds no claims, and zero is a count.
      totalFacts: () => this.workbenchRead && this.state?.knowledge ? this.state.knowledge.total_claims ?? this.state.knowledge.claims.length : null,
      factDetail: (id) => {
        const claim = this.heldClaim(id);
        return claim ? { statement: claim.statement, source: claim.source ?? null, sourcePath: claim.source_path ?? null, runId: runOfEvidence(claim.evidence_ids) } : null;
      },
      showFile: (path) => this.revealFile(path),
      openRun: (runId) => this.openRun(runId),
      chatTitle: (runId) => this.conversationThatSent(runId)?.title ?? null,
      showInFacts: (query) => {
        this.info?.show("facts");
        const search = this.root.querySelector<HTMLInputElement>("#claim-search");
        if (!search) return;
        search.value = query;
        search.dispatchEvent(new Event("input", { bubbles: true }));
        search.focus();
      },
      announce: (message, isError) => this.announce(message, isError),
      similarTo: async (text) => (await this.gateway.similarClaims(text, { limit: 12 })).matches,
      askAbout: (opening) => {
        const input = this.root.querySelector<HTMLTextAreaElement>("#messenger-input");
        if (!input) return;
        this.showView("messenger");
        // A draft is the person's; it is kept, and the opening waits until it is sent or cleared.
        if (input.value.trim()) { this.announce(t("info.askAboutDraftKept")); input.focus(); return; }
        input.value = opening;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.focus();
        input.setSelectionRange?.(opening.length, opening.length);
      },
      ...(storage ? { storage } : {}),
    });
    // A remembered view is restored before this mounts, so the view switch that would say "seen"
    // has already happened; ask the page instead.
    this.info.visible(this.root.querySelector<HTMLElement>("#panel-info")?.hidden === false);
    // Where the fact list's rows send somebody: the file, or the chat.
    facts.addEventListener("click", (event) => {
      const target = event.target as HTMLElement;
      const file = target.closest<HTMLElement>("[data-open-path]");
      if (file) {
        if (!this.revealFile(file.dataset["openPath"] ?? "")) this.announce(t("info.fileNotListed"), true);
        return;
      }
      const run = target.closest<HTMLElement>("[data-open-run]");
      if (run && !this.openRun(run.dataset["openRun"] ?? "")) this.announce(t("info.noChat"), true);
    });
  },

  /** Open a file where the chat opens one: the preview, over whatever is showing. */
  openPath(path: string, label?: string): void {
    if (!path) return;
    const kind = dataKind(null, null, path);
    // Bytes only where the daemon serves them: pictures, and recordings through the media route the
    // Library already plays them from. Everything else is shown from what was read (`withPassages`).
    const href = /\.(png|jpe?g|gif|webp|bmp|avif)$/i.test(path) ? this.gateway.previewUrl(path) || null
      : kind === "audio" || kind === "video" ? this.gateway.mediaUrl(path) || null : null;
    this.resourcePreview?.open({ path, label: label ?? path.split("/").pop() ?? path, kind, href, mediaType: null, sizeBytes: null });
  },

  /**
   * A file shown in Info's Files view, where every kind of file is drawn from what was read out of it.
   *
   * Not the preview popover: the daemon serves the bytes of pictures only, by design, so a text or
   * JSON file opened there read "There is no copy of this the workbench can reach". The file view
   * shows what was read from it, which is what somebody following a fact to its source wants.
   */
  revealFile(path: string): boolean {
    if (!path || !this.explorer) return false;
    this.showView("info");
    this.info?.show("files");
    return this.explorer.reveal(path);
  },

  mountExplorer(): void {
    const host = this.root.querySelector<HTMLElement>("#knowledge-explorer");
    if (!host || this.explorer) return;
    this.explorer = mountKnowledgeExplorer(host, {
      items: () => this.explorerItems(),
      relationships: { relationshipItems: query => this.gateway.relationshipItems(query), addRelationship: (from, input) => this.gateway.addRelationship(from, input), retractRelationship: id => this.gateway.retractRelationship(id) },
      artifactHref: (ref) => {
        // The reference gateway has no artifact route and throws rather than returning a URL. Null
        // means "no bytes to fetch", which the pane renders as no picture — a broken thumbnail would
        // read as a corrupt file rather than as a demo with no daemon behind it.
        try {
          return this.gateway.artifactUrl(ref);
        } catch {
          return null;
        }
      },
      // Through the importer that already exists. A second path here would be a second place to get
      // the dropped-bytes problem wrong.
      onDrop: (files) => this.queueBrowserDrop({ files: [...files] }, "index"),
      onOpenConversation: (id) => {
        this.openConversation(id);
        this.showView("messenger");
      },
      onCorrectClaim: (item) => {
        this.info?.show("facts");
        const search = this.root.querySelector<HTMLInputElement>("#claim-search");
        if (!search) return;
        const query = item.body ?? item.label;
        search.value = query;
        this.claimQuery = query;
        this.claimsShown = CLAIM_PAGE;
        this.renderKnowledge();
        void this.searchStore(query).then(() => {
          if (this.claimQuery !== query) return;
          const correct = this.root.querySelector<HTMLButtonElement>(`#claim-list [data-correct-claim="${CSS.escape(item.id)}"]`);
          if (correct) correct.click();
          else this.announce("That claim is no longer current or could not be loaded. Search for its replacement before correcting it.", true);
        });
      },
      // Reaches the whole store, not the page the pane is holding. Absent on a gateway without the
      // route, which the pane treats as "say nothing about meaning" rather than as a failure.
      beliefOver: (q, from, to) => this.gateway.beliefCurve(q, from, to),
      pictureHref: (path) => this.gateway.previewUrl(path),
      mediaHref: (path) => this.gateway.mediaUrl(path),
      spreadsheet: { load: (path) => this.gateway.spreadsheet(path), save: (input) => this.gateway.saveSpreadsheet(input) },
      wellLogTracks: (path) => this.gateway.wellLogTracks(path) as Promise<never>,
      resourcePreview: (path, band) => this.gateway.resourcePreview(path, band),
      ...("resolveCitation" in this.gateway && typeof (this.gateway as { resolveCitation?: unknown }).resolveCitation === "function"
        ? { resolveCitation: (citation: unknown) =>
            (this.gateway as unknown as { resolveCitation(c: unknown): Promise<never> }).resolveCitation(citation) }
        : {}),
      graphOf: (opts) =>
        this.gateway.knowledgeGraph(opts) as Promise<never>,
      summarise: (ids) => this.gateway.summariseClaims(ids),
      topicsOf: (opts) =>
        this.gateway.knowledgeTopics(opts) as unknown as Promise<{
          topics: readonly { id: string; exemplarId: string; size: number; spread: number }[];
          exemplars: Record<string, readonly Record<string, unknown>[]>;
          clustered: number; available: number; because: string;
        }>,
      searchByMeaning: (text, opts) =>
        this.gateway.similarClaims(text, opts) as unknown as Promise<{
          claims: readonly Record<string, unknown>[];
          matches: readonly { id: string; score: number }[];
          model: string | null; indexed: number; pending: number; searched: number; because: string;
        }>,
      voice: {
        samples: (personId) => this.gateway.voiceSamples(personId),
        // Null where the gateway has no clip route; the panel then shows no player rather than a
        // broken one, which would read as a corrupt recording.
        clipUrl: (audioPath, startMs, endMs) => this.gateway.clipUrl(audioPath, startMs, endMs),
        verify: (personId, isThem) => this.gateway.verifyVoice(personId, isThem),
        heard: (path) => this.gateway.heardVoices(path),
        name: (personId, path, label) => this.gateway.nameVoice(personId, path, label),
        // A person's read again, which hears a recording again when its voices were never told apart.
        hearAgain: async (path) => { await this.gateway.indexFolder(path, undefined, { reread: true, pace: "fast" }); },
        // Somebody new, for a voice that is theirs; People, the index and the graph all hold them after.
        addPerson: async (name) => {
          const person = await this.gateway.addPerson({ displayName: name });
          this.people = (await this.gateway.people()).people;
          this.teamPeople?.refresh();
          return person.personId;
        },
      },
      announce: (message, isError) => this.announce(message, isError === true),
      claimsHeld: () => this.state?.knowledge?.total_claims ?? null,
    });
  },
});
