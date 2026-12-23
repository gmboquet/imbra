import type { mountTeamExecution } from "../team-execution-view.js";
import { mountConnections } from "../connections-view.js";
import type { ConnectionCatalog } from "../connections.js";
import { mountCopyControls } from "../copy-controls.js";
import { mountResourcePreview } from "../resource-preview.js";
import { mountWorkspaceLayout } from "../workspace-layout.js";
import { mountTeamSkills } from "../team-skills-view.js";
import type { TeamSkillsDirectory } from "../team-skills.js";
import { mountSkillCompletion } from "../skill-completion.js";
import { mountWorkspaceHubs } from "../workspace-hubs.js";
import type { EventEnvelope } from "@imbra/client-contracts";
import type { ClientGateway } from "../gateway.js";
import type { WorkbenchDocument } from "../workbench-models.js";
import type { Attachment } from "../attachments.js";
import { readParameters, type RequestParameters } from "../request-parameters.js";
import type { Candidate } from "../completion.js";
import { EMPTY, type CompletionState } from "../completion-view.js";
import type { Filter } from "../conversations.js";
import { EMPTY as NO_CONVERSATIONS, type Stored } from "../conversation-store.js";
import type { Archive } from "../transcript-archive.js";
import { mountComparisonPicker } from "../model-comparison-view.js";
import { mountModelCatalog } from "../model-catalog-view.js";
import type { ModelSourcesView } from "../model-sources-view.js";
import type { ModelCatalog, ModelSelection } from "../model-catalog.js";
import type { ResearchRun } from "../research-run.js";
import type { PendingSteer } from "../run-control.js";
import type { ResearchRecordLoader } from "../research-record-view.js";
import { t } from "../i18n.js";
import { PreferenceStore } from "../preferences.js";
import type { ApprovalMode, KnowledgeScope } from "../chat-policy.js";
import type { MountedWorkbench } from "../workbench-view.js";
import { mountProjectWorkspace } from "../project-workspace-view.js";
import { mountLibraryWorkspace } from "../library-workspace-view.js";
import { mountDurableChat } from "../durable-chat-view.js";
import { mountLibraryGraph } from "../library-graph-view.js";
import { followStream } from "../stream-follow.js";
import type { ExplorerHandle } from "../panel-explorer.js";
import type { InfoViewHandle } from "../info-view.js";
import type { TeamPeopleHandle } from "../team-people-view.js";
import {
  browserPreferences,
  readChatDetail,
  readExperienceMode,
  type ChatDetail,
  type ExperienceMode,
} from "../experience.js";
import { CLAIM_PAGE, emptyWorkbench, safeStorage } from "./support.js";

/*
 * The application's state: every field the features share, and how it is made.
 *
 * The methods live beside it in this folder, one file per feature, and are put on the class with
 * `install`. Each file declares the methods it adds, so `WorkbenchApp` is still one type.
 */
export class WorkbenchApp {
  readonly root: HTMLElement;
  readonly gateway: ClientGateway;
  state: WorkbenchDocument = emptyWorkbench();
  /** Whether `state` has been read from the gateway yet, rather than being the empty placeholder. */
  workbenchRead = false;
  /** Configured defaults, read once and rewritten as Settings changes them. */
  /** Everything `@` can reach, refreshed as the session's inventory changes. */
  addressable: Candidate[] = [];
  completion: CompletionState = EMPTY;
  teamSkills: TeamSkillsDirectory | null = null;
  teamSkillsIssue = "Loading skills…";
  teamSkillsView: ReturnType<typeof mountTeamSkills> | null = null;
  skillComposer: ReturnType<typeof mountSkillCompletion> | null = null;
  managedAgentSelection: { id: string; revision: number } | null = null;
  refreshComposerCompletions: (() => void) | null = null;
  /** Pending clear of a transient status message, so a new one cancels the old one's timer. */
  statusTimer: ReturnType<typeof setTimeout> | null = null;
  /** Whether the first workbench read has happened, so later re-reads stay silent. */
  hasLoaded = false;
  /** The stored item a Retire press has armed, so a shifted list cannot destroy the wrong one. */
  armedRetire: string | null = null;
  reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * The run the research workbench is showing, and what it was built from.
   *
   * Held rather than rebuilt on every render because the workbench is a dock somebody has arranged:
   * re-mounting it on each heartbeat would throw away their layout, their scroll and their selection
   * every second and a half. `mountedRunKey` is what decides that the run genuinely changed.
   */
  researchRun: ResearchRun | null = null;
  researchDocument: unknown = null;
  researchDocumentRunID: string | null = null;
  researchAskedRunID: string | null = null;
  researchSelection: { conversation: string; run: string } | null = null;
  researchLoadRevision = 0;
  researchLoadState: { run: string; status: "loading" | "loaded" | "failed" } | null = null;
  researchRecordLoader: ResearchRecordLoader | null = null;
  /*
   * The preference store, finally read.
   *
   * It has validated a `locale` since it was written and nothing consumed it. Constructed with a
   * storage that may refuse — a private window throws on `localStorage` rather than returning null —
   * so a browser that will not remember the choice still lets somebody make it.
   */
  readonly preferences = new PreferenceStore(safeStorage());
  // Local text choices cannot grant tool permissions when a full gateway takes over.
  readonly localPreferences = new PreferenceStore(safeStorage(), "imbra.local.chat.preferences");
  get chatPreferences() { return this.root?.dataset?.["localText"] ? this.localPreferences : this.preferences; }
  localFolders?: Map<string | null, import("../local-folder.js").LocalFolder>;
  refreshChatDefaults?: () => void;
  policySaveFailed = false;
  workbench: MountedWorkbench | null = null;
  mountedRunKey = "";
  /** Plan edits typed into the chat. Not events, so nothing else can rebuild them. */
  /** What was said to the plan and what it answered, each in the conversation it was said in. */
  planPosts: Array<{ at: string; said: string; answered: string; conversation?: string | null }> = [];

  /**
   * Whether the last read of the gateway succeeded.
   *
   * Held as its own fact rather than inferred from `reconnectTimer`. That timer is null *while a retry
   * is in flight*, which is most of an outage — so the guard on the send path let a message through to
   * a dead gateway and destroyed the text the person had typed, which is the exact thing it was written
   * to prevent. "Is a retry pending" and "are we connected" are different questions.
   */
  connected = true;
  /** Why the last failure disconnected us, so the line can tell a busy gateway from an absent one. */
  disconnectedBecause: "timeout" | "unreachable" | null = null;

  /** Files dropped into the conversation, waiting for the message that asks about them. */
  attachments: Attachment[] = [];
  /**
   * A drop still waiting on the folder it came out of.
   *
   * Held rather than passed through the dialog's markup, because the answer arrives from a system
   * chooser that knows nothing about the drop, and a name written into an attribute could be edited
   * between the question and the grant.
   */
  pendingDrop: { names: readonly string[]; use: "attach" | "index" } | null = null;
  /** What had focus when the folder question opened, which is where focus goes when it closes. */
  folderAccessOpener: HTMLElement | null = null;

  /**
   * Whether a message is already on its way.
   *
   * The comment on the provisional echo below notes that an impatient person presses Send again — and
   * they do, and each press set another echo while only one send resolved to clear it. The daemon was
   * never troubled (its idempotency key sees to that: three clicks produced one `problem.submitted`),
   * but the transcript kept a stranded copy of the message sitting under the real one for good.
   */
  /**
   * A model picked from the line under the composer, until it is changed.
   *
   * Kept rather than written into the message, so choosing one does not edit words somebody wrote.
   * An `@name` in the message still wins: it is the more specific and more recent statement of intent.
   */
  /**
   * The base a specialist is fitted from.
   *
   * A constant for now, and honestly so: this daemon fits one specialist against one local base, and
   * pretending otherwise with a picker nobody can fill in would be a menu with one item. It is named
   * here rather than in the daemon because which weights a machine can hold is a fact about the
   * machine, and the daemon refuses a name it cannot load rather than substituting one.
   */
  readonly trainingBase = "mlx-community/Qwen2.5-1.5B-Instruct-4bit";

  /**
   * The last state each training job was seen in, so its finishing can be announced.
   *
   * Starting a fit announces itself and then the job runs for a minute or more and completes in
   * silence: the panel picks it up on the next poll, which is only news to somebody looking at it.
   * It is the one long-running operation in this app, and the one most likely to be started and left.
   */
  jobStates = new Map<string, string>();

  chosenModel: string | null = null;

  /**
   * How much the open conversation asks before it acts.
   *
   * Held beside `chosenModel` and restored from the conversation the same way, because the two are the
   * same kind of decision: a standing choice about the work in front of you rather than a property of
   * the application. Nothing here decides an approval — see `chat-policy.ts`.
   */
  approvalMode: ApprovalMode = "manual";
  questionExecutionProfile: string | null = null;

  /** What the open conversation's messages may draw on besides themselves, restored with it the same way. */
  knowledgeScope: KnowledgeScope = "all";

  /**
   * Choices made on the new-conversation screen, waiting for the conversation they belong to.
   *
   * There is nothing to store them on until the first message creates one, and they were simply
   * dropped: somebody picked "Bypass approvals" — the picker saying it would apply to the next question
   * — sent, and the conversation came back saying "Approve each step". Only what was actually picked
   * is held, because a conversation that never chose follows the default and must keep doing so.
   */
  unsavedPolicy: { model?: string; approvalMode?: string; knowledge?: string; executionProfile?: string | null; workingFolder?: string | null; modelOperation?: "image_generation" | null; modelTargets?: readonly ModelSelection[] } = {};

  /** The unified pane over claims, artifacts and conversations. Null until its host exists. */
  explorer: ExplorerHandle | null = null;
  /** The Info view: the store drawn, listed and browsed. See info-view.ts. */
  info: InfoViewHandle | null = null;

  /** The people list on the Team panel. Same records as the Library's index, shown where they are looked for. */
  teamPeople: TeamPeopleHandle | null = null;

  /**
   * The people the daemon has met.
   *
   * Held rather than fetched per render: `explorerItems` runs on every poll and a request per
   * render would be a request per second. Refreshed when the workbench is, which is often enough
   * for a list that changes when somebody presses a button.
   */
  tasks: readonly import("../gateway.js").StoredTask[] = [];
  /** The projects tasks sit in. `work()` has always returned these and the index dropped them. */
  projects: readonly { projectId: string; title: string; notes?: string | null }[] = [];
  /** Machines, budgets, licences and roles, including paired devices the daemon projects in. */
  resources: readonly import("../gateway.js").StoredResource[] = [];

  people: readonly { personId: string; displayName: string; aliases: string[]; handles: string[]; notes: string | null; voiceprintId: string | null }[] = [];

  /** Runs this client has already asked to stand a grant on, so it asks the daemon once and not per event. */
  readonly stood = new Set<string>();

  /**
   * Events heard on the live stream, newest last, keyed by id.
   *
   * Merged with the polled page rather than replacing it: the page is the authority, and this only
   * covers the second or two before the page catches up.
   */
  readonly live = new Map<string, EventEnvelope>();
  contextHistory = new Map<string, {
    runs: Set<string>; cursor: string | null; pages: number; status: "loading" | "complete" | "paused" | "failed";
  }>();
  /** Stops following the live stream. Held so a teardown can let the connection go. */
  stopFollowing: (() => void) | null = null;
  refreshing: Promise<void> | null = null;
  catalogsReadAt = 0;
  stopRequested: string | null = null;
  stopOnAcceptance = false;
  sending = false;
  /** The composer's own submit, callable without an event; set when the composer is bound. */
  submitComposer: (() => void) | null = null;
  /** A message sent while its files were still being read, to go as soon as the last of them is. */
  sendWhenRead = false;
  /**
   * Whether the daemon has accepted the message this page is sending.
   *
   * `sending` covers the whole run, because much of the page must wait for it; this splits off the
   * moment that "Sending…" is actually true. Before it, the message is on its way. After it, the model
   * is working — and the box adds to the run rather than waiting for it to end.
   */
  runAccepted = false;
  /** What this page has said to the run in progress and not yet seen arrive; see run-control.ts. */
  steers: readonly PendingSteer[] = [];
  /** A pause or resume this page asked for and the daemon has not published yet. */
  pauseRequested: "pause" | "resume" | null = null;
  /** The conversation the message in flight was sent from, which is where its run's controls belong. */
  sendingIn: string | null = null;

  /** What the desktop shell offers, so a window that cannot accept drops can say so. */
  shellDrop: {
    bridge: boolean;
    listen: boolean;
    listening: string[];
    refused?: string[];
    lastDrop: string | null;
  } = { bridge: false, listen: false, listening: [], lastDrop: null };
  reconnectDelay = 0;
  /**
   * What each conversation has already shown, kept because the daemon's event window rolls.
   *
   * Without it, every conversation older than the last hundred events rendered as unreadable — seven of
   * eight rows in the list leading nowhere.
   */
  archive: Archive = {};
  /** A message shown before the daemon has confirmed it, so sending is never silent. */
  pending: { conversationId: string; text: string; at: string; commandId?: string } | null = null;
  /** Set by "New" until something is said, so the pane shows a new conversation rather than the old one. */
  startingNew = false;
  /**
   * How many stored claims are on screen.
   *
   * Rendering all of them made the Knowledge page 42,000 pixels tall — 49 screens of scrolling with no
   * search — and Settings 59,000. A store is meant to grow; a page that grows with it linearly stops
   * being usable at exactly the point the store starts being worth having.
   */
  claimsShown = CLAIM_PAGE;
  /** The query a store search is in flight for, so a stale answer cannot land on a newer one. */
  searching = "";
  /** What the daemon found across the whole store, when it has answered. */
  storeHits: { query: string; claims: WorkbenchDocument["knowledge"]["claims"]; searched: number } | null = null;
  claimQuery = "";
  /**
   * Facts the graph's find box brought back from the store, by id, so its card can show one whole.
   * Bounded where it is filled; the window and the list's own search are looked in first.
   */
  foundClaims = new Map<string, WorkbenchDocument["knowledge"]["claims"][number]>();
  /**
   * Whether the transcript includes what the agents said to each other.
   *
   * Off by default and remembered, because it is a reading preference rather than a property of any
   * one conversation: somebody who wants to watch the delegation wants to watch all of it.
   */
  showAgentTraffic =
    typeof window !== "undefined" && window.localStorage?.getItem("imbra.show_agent_traffic") === "true";
  /**
   * Chat histories, kept in this client rather than the daemon.
   *
   * The daemon owns problems and events and has no notion of a conversation. Which conversations
   * exist and what they are called is an organising decision — nothing here is a source of truth
   * about work, and everything that matters survives in the event log regardless.
   */
  stored: Stored = NO_CONVERSATIONS;
  /**
   * The list as this tab last read or wrote it, which is what a write merges against.
   *
   * Without it a write can only replace storage, and another tab's conversations went with it.
   */
  storedBase: Stored = NO_CONVERSATIONS;
  conversationFilter: Filter = {};
  activeConversation: string | null = null;
  /** Which sidebar rows are expanded to show what they're carrying — see `conversation-view.ts`. */
  expandedConversations = new Set<string>();
  experienceMode: ExperienceMode = readExperienceMode(browserPreferences());
  /** How much of each run the transcript shows; see `ChatDetail`. */
  chatDetail: ChatDetail = readChatDetail(browserPreferences());
  importQueue: Promise<void> = Promise.resolve();
  activeImport: AbortController | null = null;
  pendingImports = 0;
  /** Puts the stored request defaults back on the Settings form; set once the form is bound. */
  showParameters: (() => void) | null = null;
  parameters: RequestParameters = readParameters(
    typeof window === "undefined" ? { getItem: () => null } : window.localStorage,
  );

  teamExecution: ReturnType<typeof mountTeamExecution> | null = null;
  projectWorkspace: ReturnType<typeof mountProjectWorkspace> | null = null;
  libraryWorkspace: ReturnType<typeof mountLibraryWorkspace> | null = null;
  libraryGraph: ReturnType<typeof mountLibraryGraph> | null = null;
  durableChat: ReturnType<typeof mountDurableChat> | null = null;
  /** Keeps the chat at the bottom, or in place, across its ten-second redraws. */
  streamFollower: { stream: HTMLElement; follower: ReturnType<typeof followStream> } | null = null;
  workspaceReturnToLibrary = false;
  workspaceLayout: ReturnType<typeof mountWorkspaceLayout> | null = null;
  workspaceHubs: ReturnType<typeof mountWorkspaceHubs> | null = null;
  resourcePreview: ReturnType<typeof mountResourcePreview> | null = null;
  copyControls: ReturnType<typeof mountCopyControls> | null = null;
  connectionView: ReturnType<typeof mountConnections> | null = null;
  connectionCatalog: ConnectionCatalog | undefined;
  modelCatalog: ModelCatalog | null = null;
  modelCatalogObservation = "";
  mentionedImageModel: string | null = null;
  comparisonPicker: ReturnType<typeof mountComparisonPicker> | null = null;
  modelDirectory: ReturnType<typeof mountModelCatalog> | null = null;
  /** Additions and removals in Resources › Models, where the daemon has the routes for them. */
  modelSources: ModelSourcesView | null = null;

  /**
   * Show or hide the workbench, and remember which.
   *
   * Hidden rather than removed: the dock keeps its arrangement and every panel's scroll position, so
   * bringing it back is instant and nothing is rebuilt.
   */
  /** A panel type that is a planning artifact — a project, or a file a conversation is carrying. */
  static readonly PLANNING_PANELS = new Set(["project", "file-preview"]);

  /**
   * What each administrative command is, in words somebody would use.
   *
   * The runtime's own vocabulary was being read out to the person who pressed the button: retiring a
   * claim announced "knowledge.delete accepted." — a command name, a wire verb and a status, none of
   * which describe what just happened to their workspace. The mapping is deliberately explicit rather
   * than a prettifier over the identifier, because a command with no entry here should read oddly and
   * be given one, not be dressed up automatically into something that sounds fine and says nothing.
   */
  static readonly SAID: Record<string, { done: string; failed: string }> = {
    "knowledge.delete": {
      done: "Retired. It no longer informs answers; the record that it existed is kept.",
      failed: "That could not be retired.",
    },
    "knowledge.promote": { done: "Promoted.", failed: "That could not be promoted." },
    "device.revoke": { done: "Revoked. That device can no longer reach this machine.", failed: "That device could not be revoked." },
    "training.start": {
      done: "Fitting started. It runs on this machine and will appear here when it finishes.",
      failed: "Training could not be started.",
    },
    "optical.measure": {
      // Both outcomes are successes. A check that found nothing worth changing ran exactly as asked,
      // and calling that a failure would teach somebody to distrust the honest answer.
      done: "Checked. What it found is above; nothing changes unless the check showed an improvement on pages it did not learn from.",
      failed: "The recogniser could not be checked here.",
    },
    "run.stop": {
      // What it did is kept. Somebody stopping a run needs to know whether they have just undone the
      // last four minutes, and they have not.
      done: "Stopped. What it had already done is kept; it was not asked to undo anything.",
      failed: "That could not be stopped — it may have finished on its own.",
    },
    "knowledge.correct": {
      done: "Corrected. Your version is what answers use now; the old one is kept, marked superseded.",
      failed: "That correction could not be saved.",
    },
    "history.import": {
      done: "Imported. The tool calls and their outcomes are in the corpus; the reasoning was counted and not stored.",
      failed: "Those transcripts could not be read.",
    },
    "corpus.export": {
      done: "Written. The file is on this machine and has not been sent anywhere; it holds only checked work, with the evidence attached.",
      failed: "Nothing could be shared from this workspace yet.",
    },
    "corpus.import": {
      done: "Checked and imported. Only examples whose evidence re-verified here were kept, and nothing was promoted.",
      failed: "That bundle could not be imported.",
    },
    "channel.revoke": {
      done: "Closed. That conversation can no longer reach this machine; what it already asked for is kept.",
      failed: "That conversation could not be closed.",
    },
    "corpus.rebuild": {
      done: "Rebuilt from the event log. Anything the corpus was missing has been added; nothing was invented.",
      failed: "The corpus could not be rebuilt from the event log.",
    },
    "training.rollback": {
      done: "Rolled back. The previous model is serving again; the run that produced this one is kept.",
      failed: "That could not be rolled back.",
    },
    "feedback.withdraw": {
      done: "Withdrawn. That is no longer carried forward; the record of what happened is kept.",
      failed: "That could not be withdrawn.",
    },
    "routing.fit": {
      // Both outcomes are results. A fit that found too few examples to learn from ran exactly as
      // asked, and the Routing block says which it was; only a fit that could not run is a failure.
      done: t("settings.routingFitStarted"),
      failed: t("settings.routingFitFailed"),
    },
    "config.model_classes.set": {
      done: t("settings.modelClassesSaved"),
      failed: t("settings.modelClassesFailed"),
    },
    "config.readers.set": {
      done: t("readers.saved"),
      failed: t("readers.failed"),
    },
    "config.routing_trials.set": {
      done: t("app.saved2"),
      failed: t("settings.modelClassesFailed"),
    },
  };

  /** The page's own title before anything was counted into it. */
  baseTitle: string | null = null;
  streamRedraw: number | null = null;

  /** Draw the line, from what the composer currently says and what was picked. */
  inFlightAddress: { conversationId: string; id: string; kind: "agent" | "model" } | null = null;

  /** How many operations currently hold the page busy; controls come back only when the last one ends. */
  busyDepth = 0;


  constructor(root: HTMLElement, gateway: ClientGateway) {
    this.root = root;
    this.gateway = gateway;
  }
}

/**
 * Put a feature's methods on the application, as its class body would have: on the prototype and
 * not enumerable, so an instance, `Object.create(WorkbenchApp.prototype)` in a test, and a method
 * swapped out by a caller all behave as they did when every method was written in one class.
 */
export function install(methods: Partial<WorkbenchApp> & ThisType<WorkbenchApp>): void {
  for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(methods))) {
    Object.defineProperty(WorkbenchApp.prototype, name, { ...descriptor, enumerable: false });
  }
}
