import type {
  ApprovalDecision,
  ArtifactUpload,
  CommandEnvelope,
  EventPage,
} from "@imbra/client-contracts";
import type {
  ApprovalReceipt,
  ArtifactChunkReceipt,
  CommandReceipt,
  KnowledgeClaim,
  WorkbenchDocument,
} from "./workbench-models.js";

/**
 * Transport boundary consumed by the web application.
 *
 * Implementations return wire-shaped JSON. Semantic validation and admission
 * remain server responsibilities; this boundary never exposes Python objects
 * or a privileged local bridge.
 */
/** What the daemon says about where it keeps the store. */
export interface StoreLocation {
  /** The store this daemon actually has open. May differ from `store` when the setting changed since. */
  open?: string;
  /** The store the setting resolves to now. */
  store: string;
  /** The directory holding it, which is the part somebody edits. */
  root: string;
  source?: "environment" | "setting" | "home";
  default_root?: string;
  /** Other stores found near where the daemon was started. Reported, never read. */
  also_found?: string[];
  /** The earlier name for `also_found`, still sent by the daemon for older clients. */
  also_above?: string[];
  restart_needed?: boolean;
  because: string;
}

/** A resource as the daemon stores or projects it. */
export interface StoredResource {
  resourceId: string;
  label: string;
  kind: string;
  capacity: number | null;
  unit: string | null;
  state: string;
  deviceId: string | null;
  notes: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export class ClientGateway {
  /**
   * Which daemon this client is bound to, for anything that must not be shared between them.
   *
   * The conversation archive lives in the browser, keyed by the page's origin — so pointing one page
   * at a second workspace showed the *first* workspace's transcript: a fresh daemon with two events
   * in its log rendered a full conversation from somewhere else. Workspaces are this app's privacy
   * boundary and the transcript store ignored it.
   *
   * Empty on a gateway that has no notion of one, which reads as the unscoped store it always had.
   */
  readonly workspace: string = "";
  /**
   * The address this client talks to, for saying so when it cannot be reached.
   *
   * A daemon on another port and a daemon that is not running look identical from here, and the
   * address is the one fact the app holds that the reader does not.
   */
  readonly where: string = "";
  /**
   * What was wrong with the last session document the daemon sent, when something was.
   *
   * On the base so every gateway has the field and the connection line can read it without knowing
   * which one it is talking to. Null on a gateway that does not validate, which is honest: it has not
   * found a problem because it did not look.
   */
  sessionComplaint: string | null = null;

  async codeProjects(): Promise<unknown> { throw new GatewayError("Local Git projects require an updated runtime.", { status: 501, code: "unsupported_code_projects" }); }
  async createCodeProject(_title: string): Promise<unknown> { throw new GatewayError("Local Git projects require an updated runtime.", { status: 501, code: "unsupported_code_projects" }); }
  async codeProject(_id: string): Promise<unknown> { throw new GatewayError("Local Git projects require an updated runtime.", { status: 501, code: "unsupported_code_projects" }); }
  async inspectGitHubProject(_repository: string): Promise<unknown> { throw new GatewayError("GitHub import requires an updated runtime.", { status: 501, code: "unsupported_github_projects" }); }
  async importGitHubProject(_repository: string, _expectedCommit: string): Promise<unknown> { throw new GatewayError("GitHub import requires an updated runtime.", { status: 501, code: "unsupported_github_projects" }); }
  async codeProjectGitHub(_id: string): Promise<unknown> { throw new GatewayError("GitHub status requires an updated runtime.", { status: 501, code: "unsupported_github_projects" }); }

  async githubPublications(_id: string): Promise<unknown> { throw new GatewayError("GitHub publication requires an updated runtime.", { status: 501, code: "unsupported_github_publication" }); }
  async prepareGitHubPublication(_id: string, _input: { branch: string; title: string; body: string }): Promise<unknown> { throw new GatewayError("GitHub publication requires an updated runtime.", { status: 501, code: "unsupported_github_publication" }); }
  async publishGitHubPublication(_id: string, _reviewId: string): Promise<unknown> { throw new GatewayError("GitHub publication requires an updated runtime.", { status: 501, code: "unsupported_github_publication" }); }

  async getWorkbench(): Promise<WorkbenchDocument> {
    throw new Error("getWorkbench is not implemented");
  }

  async submitProblem(_command: CommandEnvelope): Promise<CommandReceipt> {
    throw new Error("submitProblem is not implemented");
  }

  async submitCommand(command: CommandEnvelope): Promise<CommandReceipt> {
    if (command.command_type === "problem.submit") return this.submitProblem(command);
    throw new Error(`command type ${command.command_type} is not implemented`);
  }

  async decideApproval(_decision: ApprovalDecision): Promise<ApprovalReceipt> {
    throw new Error("decideApproval is not implemented");
  }

  async replayEvents(_cursor: string | null, _pageSize?: number): Promise<EventPage> {
    throw new Error("replayEvents is not implemented");
  }

  /**
   * Read a folder on the daemon's machine into the knowledge store.
   *
   * The path is the daemon's, not the browser's. A web page cannot see a real filesystem path, which is
   * why this takes a string the user supplies (or that a desktop shell's file drop provides) rather than
   * a `File` — uploading the bytes instead would mean the daemon indexed a copy and could never notice
   * the original changing.
   */
  /** Where a picture on this machine can be fetched from; empty when this gateway serves none. */
  previewUrl(_path: string): string {
    return "";
  }

  /** Where a recording on this machine can be played from; empty when this gateway serves none. */
  mediaUrl(_path: string): string {
    return "";
  }

  async indexFolder(_path: string, _visionModel?: string, _options?: IndexOptions): Promise<IndexFolderReport> {
    throw new Error("indexFolder is not implemented");
  }

  /** What the daemon is reading now, so a wait that ran out can be followed to its end. */
  async listIndexJobs(): Promise<IndexJob[]> {
    return [];
  }

  /** One job with its whole report, or null when the daemon no longer holds it. */
  async getIndexJob(_jobId: string): Promise<IndexJob | null> {
    return null;
  }

  /** The folders the daemon keeps in step, or null when this service cannot say. */
  async listAddedFolders(): Promise<AddedFolder[] | null> {
    return null;
  }

  /** Stop keeping a folder in step and forget it. What was read from it stays in the store. */
  async removeAddedFolder(_path: string): Promise<RemovedFolder> {
    throw new Error("removeAddedFolder is not implemented");
  }

  /** Stop a folder being read, or drop it from the queue. What was already read is kept. */
  async stopIndexJob(_jobId: string): Promise<void> {
    throw new Error("stopIndexJob is not implemented");
  }

  /**
   * Read bytes already uploaded, for a client that has a file and no path.
   *
   * `indexFolder` names a path on the machine, which is the whole story in the desktop shell and no
   * story at all in a browser: a browser hands a page the contents of a dropped file and deliberately
   * withholds where it came from. The bytes go up by `uploadArtifactChunk` and this reads them, so the
   * one thing a browser genuinely cannot supply is the one thing that is no longer needed.
   *
   * The filename travels because every decoder dispatches on the extension, and the report carries back
   * the path the bytes were staged at — attachments reach a run as paths, so without it the file would
   * be stored and still unmentionable.
   */
  async stageArtifactGroup(_files: readonly import("./artifact-groups.js").GroupUpload[]): Promise<import("./artifact-groups.js").ArtifactGroup> {
    throw new Error("Grouped uploads require an updated local service.");
  }

  async indexArtifact(
    _artifactId: string,
    _filename: string,
    _visionModel?: string,
  ): Promise<IndexedArtifact> {
    throw new Error("indexArtifact is not implemented");
  }

  /**
   * Search everything the store holds, rather than the window the workbench carries.
   *
   * The document sends the newest few hundred claims because sending fourteen thousand made a 30 MB
   * response. Filtering those in the browser searches three per cent of the store, and somebody who
   * searches and finds nothing concludes the workspace never read the thing they are looking for.
   */
  async searchClaims(_query: string, _limit?: number): Promise<{ claims: KnowledgeClaim[]; searched: number }> {
    throw new Error("searchClaims is not implemented");
  }

  /**
   * Retrieval by meaning. Not implemented here, and that is reported rather than faked.
   *
   * The reference gateway serves fixtures with no embedding model behind them. Returning an empty
   * result would say the store holds nothing like the question, which is a different and false
   * claim; the caller is expected to fall back to the word search.
   */
  async similarClaims(
    _query: string,
    _options?: { limit?: number; modality?: string; from?: string; to?: string },
  ): Promise<SimilarClaims> {
    throw new Error("similarClaims is not implemented");
  }

  /** What the store is about. Not implemented here, for the same reason as `similarClaims`. */
  async knowledgeTopics(_options?: { k?: number; members?: number }): Promise<KnowledgeTopics> {
    throw new Error("knowledgeTopics is not implemented");
  }

  /**
   * Where the knowledge store is, and why that directory.
   *
   * Read from the daemon rather than held here. The client cannot know which store the daemon
   * opened, and a path guessed in the browser and shown as fact is the same silent divergence this
   * reporting exists to end.
   */
  async workspaceLocation(): Promise<StoreLocation> {
    throw new Error("workspaceLocation is not implemented");
  }

  /** Point the store at another folder. Writes the setting; never moves data, never live. */
  async setWorkspaceRoot(_root: string): Promise<StoreLocation> {
    throw new Error("setWorkspaceRoot is not implemented");
  }

  /**
   * The machines, budgets, licences and roles work needs.
   *
   * Read rather than assumed: paired devices are projected into this list by the daemon, so a copy
   * kept here would go stale the moment one is renamed or revoked.
   */
  async saveResource(_input: import("./resource-inventory.js").ResourceSave): Promise<StoredResource> { throw new Error("This gateway cannot edit resource inventory."); }
  async removeResource(_id: string, _expectedUpdatedAt?: string): Promise<void> { throw new Error("This gateway cannot remove resources."); }

  async relationshipItems(_query: string): Promise<import("./item-relationships.js").RelationshipPage> { throw new Error("This gateway cannot list relationship targets."); }
  async addRelationship(_from: string, _input: import("./item-relationships.js").RelationshipSave): Promise<import("./item-relationships.js").RelationshipReceipt> { throw new Error("This gateway cannot add relationships."); }
  async retractRelationship(_id: string): Promise<import("./item-relationships.js").RelationshipReceipt> { throw new Error("This gateway cannot withdraw relationships."); }

  async resources(): Promise<{ resources: StoredResource[] }> {
    throw new Error("resources is not implemented");
  }

  /** The people this workspace has met. Not implemented against fixtures. */
  async people(): Promise<{ people: StoredPerson[] }> {
    throw new Error("people is not implemented");
  }

  /** Add or update a person. Not implemented against fixtures. */
  async addPerson(_input: { personId?: string; expectedRevision?: string; displayName: string; aliases?: string[]; handles?: string[]; notes?: string }): Promise<StoredPerson> {
    throw new Error("addPerson is not implemented");
  }

  /** Collapse one person into another. A redirect, not a delete: old links keep resolving. */
  async mergePeople(_fromId: string, _intoId: string): Promise<StoredPerson> {
    throw new Error("mergePeople is not implemented");
  }

  /** Forget a person entirely, voiceprint included. */
  async forgetPerson(_personId: string, _expectedRevision?: string): Promise<unknown> {
    throw new Error("forgetPerson is not implemented");
  }

  /** The samples a person's voiceprint was built from, so it can be checked by ear. */
  async voiceSamples(_personId: string): Promise<VoiceSamples> {
    throw new Error("voiceSamples is not implemented");
  }

  /** Where a few seconds of a recording can be fetched from. Null where there is no such route. */
  clipUrl(_audioPath: string, _startMs: number, _endMs: number): string | null {
    return null;
  }

  /** Say whether an enrolled voice really is that person. A rejection drops the voiceprint. */
  async verifyVoice(_personId: string, _isThem: boolean): Promise<{ verified: boolean; because: string }> {
    throw new Error("verifyVoice is not implemented");
  }

  /** The voices told apart in a recording read from a folder, or null where none were. */
  async heardVoices(_path: string): Promise<HeardVoices | null> {
    return null;
  }

  /** Say whose a voice in a recording is: that person's voice is taught from it and named wherever it is heard. */
  async nameVoice(_personId: string, _path: string, _label: string): Promise<{ renaming: number }> {
    throw new Error("nameVoice is not implemented");
  }

  /** Tasks and projects. Not implemented against fixtures. */
  async work(): Promise<{ tasks: StoredTask[]; projects: { projectId: string; title: string }[] }> {
    throw new Error("work is not implemented");
  }

  async knowledgeGraph(_options?: { limit?: number; cursor?: string | null }): Promise<unknown> {
    throw new Error("knowledgeGraph is not implemented");
  }

  /**
   * Named facts of the store's graph, with their lines, as one graph page.
   *
   * What the graph's find box draws when the store search finds facts the pages drawn so far do not
   * hold. A gateway or daemon without the route throws, and the view pages on to reach them instead.
   */
  async knowledgeGraphNodes(_ids: readonly string[]): Promise<unknown> {
    throw new Error("knowledgeGraphNodes is not implemented");
  }

  /**
   * One run's turn — what was asked, what was answered, when and by which model — for a chat this
   * window keeps no copy of. Not implemented here; "Open the chat" then says the chat is not saved.
   */
  async runTurn(_runId: string): Promise<import("./run-turn.js").RunTurn> {
    throw new Error("runTurn is not implemented");
  }

  async beliefCurve(_query: string, _from: string, _to: string): Promise<BeliefCurve> {
    throw new Error("beliefCurve is not implemented");
  }

  /** A well log's curves, read by the platform. This client does not parse LAS. */
  async wellLogTracks(_path: string): Promise<unknown> {
    throw new Error("wellLogTracks is not implemented");
  }

  /** A workbook the Library holds, as cells. */
  async spreadsheet(_path: string): Promise<import("./spreadsheet-data.js").SpreadsheetDocument> {
    throw new Error("Spreadsheets can only be opened through a daemon on this machine.");
  }

  async saveSpreadsheet(_input: { path: string; expectedSha256: string; edits: readonly import("./spreadsheet-data.js").SpreadsheetEdit[] }): Promise<import("./spreadsheet-data.js").SpreadsheetSaved> {
    throw new Error("Spreadsheets can only be saved through a daemon on this machine.");
  }

  async summariseClaims(_ids: readonly string[]): Promise<ClaimSummary> {
    throw new Error("summariseClaims is not implemented");
  }

  /**
   * Where an artifact's bytes live, as a URL a page can put in an `<img>`.
   *
   * A URL rather than a fetch, so the browser streams the image itself instead of this client buffering
   * it into memory and handing over a blob it would then have to revoke.
   */
  async modelCatalog(): Promise<import("./model-catalog.js").ModelCatalog> { throw new Error("The unified model directory is not available on this gateway."); }
  async connections(): Promise<import("./connections.js").ConnectionCatalog> { throw new Error("Connection settings are not available on this gateway."); }
  async saveConnection(_id: string, _value: import("./connections.js").ConnectionSave): Promise<import("./connections.js").PublicConnection> { throw new Error("Connection settings are not available on this gateway."); }
  async removeConnection(_id: string, _revision: number): Promise<void> { throw new Error("Connection settings are not available on this gateway."); }
  async operateConnection(_id: string, _operation: import("./connections.js").ConnectionOperation, _input: import("./connections.js").ConnectionQuery): Promise<import("./connections.js").ConnectionResult> { throw new Error("Connection operations are not available on this gateway."); }
  async probeConnection(_value: import("./connections.js").ConnectionProbe): Promise<import("./connections.js").ProbeResult> { throw new Error("Connection operations are not available on this gateway."); }
  /** Settings › Web search, as the daemon publishes it (see websearch.ts). A gateway without the route throws. */
  async webSearch(): Promise<unknown> { throw new Error("Web search settings are not available on this gateway."); }
  async saveWebSearch(_body: unknown): Promise<unknown> { throw new Error("Web search settings are not available on this gateway."); }
  /** A new search engine: a connection of the daemon's `search` category, which this client's connection types do not name. */
  async saveSearchEngine(_id: string, _body: unknown): Promise<unknown> { throw new Error("Web search settings are not available on this gateway."); }

  async resourcePreview(_target: import("./resource-preview-data.js").ResourcePreviewTarget, _band?: number): Promise<import("./resource-preview-data.js").ResourcePreview> {
    throw new Error("This gateway does not provide resource previews.");
  }

  artifactUrl(_artifactId: string): string {
    throw new Error("artifactUrl is not implemented");
  }

  /**
   * The decoded data behind one run, for the research workbench.
   *
   * Separate from `getWorkbench` on purpose. The workbench document is read every few seconds by the
   * heartbeat; this is seismic traces, elevation grids and a similarity field, and putting it in that
   * document would put a megabyte on a poll — which is the mistake the knowledge view already made
   * once, when sending every claim produced a 30 MB response that never finished.
   *
   * Returns wire JSON. `research-run.ts` parses it defensively, so a daemon that sends less than the
   * full shape produces panels that say what is missing rather than a client that throws.
   */
  async getResearchRun(_runId: string): Promise<unknown> {
    throw new Error("getResearchRun is not implemented");
  }

  async getArtifact(_artifactId: string): Promise<unknown> {
    throw new Error("getArtifact is not implemented");
  }

  async uploadArtifactChunk(
    _upload: ArtifactUpload,
    _content: Uint8Array,
  ): Promise<ArtifactChunkReceipt> {
    throw new Error("uploadArtifactChunk is not implemented");
  }
}

/** What one indexing pass did. Every count is reported, including the ones that mean "nothing". */
export interface IndexFolderReport {
  root: string;
  indexed: number;
  passages: number;
  unchanged: number;
  awaitingVision: string[];
  awaitingHearing?: string[];
  inspected_sources?: Array<{ path: string; format: string; content_sha256: string; size_bytes: number; ready_for: "analysis" }>;
  failed: Array<{ path: string; because: string }>;
  skipped: Array<{ path: string; because: string }>;
  summary: string;
}

/** An indexing pass over uploaded bytes, and where they were staged so they can be attached. */
export interface IndexedArtifact extends IndexFolderReport {
  path: string;
}

/**
 * How a folder is to be read.
 *
 * `fast` for a file somebody is waiting on, such as one dropped into a conversation: it goes ahead of
 * anything read in the background and never waits for the machine to be quiet. Left out, the daemon
 * reads politely. `onQueued` hears the job as soon as the daemon takes it, before it is read.
 */
export interface IndexOptions {
  pace?: "fast" | "idle";
  onQueued?: (job: IndexJob) => void;
  /** Read again what the store already holds a reading of, with the model named for the read. */
  reread?: boolean;
}

/** One entry of the daemon's indexing queue, as `GET v1/knowledge/jobs` lists it. */
export interface IndexJob {
  jobId: string;
  path: string;
  /**
   * `paused` is a read standing aside for one somebody is waiting on; it carries on by itself.
   * `stopping` is a read told to stop, finishing the file it is on.
   */
  state: "queued" | "reading" | "waiting" | "paused" | "stopping" | "done" | "failed" | "stopped";
  startedAt: string;
  endedAt: string | null;
  /**
   * The finished report, when it finished. A listing carries only its summary, counts and first few
   * failed files; `getIndexJob` has the whole of it.
   */
  report: unknown | null;
  /** Why it failed, in the daemon's plain words; `errorDetail` is the error as it was raised. */
  error: string | null;
  errorDetail?: string | null;
  /** `person` when somebody asked for it; `background` for the daemon's own upkeep. */
  origin?: "person" | "background";
  visionModel?: string | null;
  language?: string | null;
  /** When the read last began or carried on. */
  readingSince?: string | null;
  /**
   * `read` for a folder read or refreshed; `rehear` for recordings heard again with a better model;
   * `reread` for files somebody asked to have read again, usually with another model.
   */
  purpose?: "read" | "rehear" | "reread";
  /** `idle` waits for the machine to be free between files; `fast` does not. */
  pace?: string;
  /** Files read so far, and how many the walk found (null until counted). */
  done?: number;
  total?: number | null;
  /** The walk stopped before the end of the folder: `total` is this pass, and more waits for the next. */
  more?: boolean;
  /** The file being read now, and what is being done to it. */
  doing?: string | null;
  step?: string | null;
  /** `step` as a code and the values it names, which `stepText` says in the interface's language. */
  stepCode?: string | null;
  stepValues?: Record<string, string | number> | null;
  /** How long it has spent deliberately waiting, so slow can be told from stuck. */
  waitedMs?: number;
}

/** A folder the daemon keeps in step, as the Library lists it. */
export interface AddedFolder {
  path: string;
  addedAt: string;
  /** `missing` when nothing is at the path now: moved, deleted, or on a disk that is not connected. */
  kind: "folder" | "file" | "missing";
  /** When a read of it last ran to the end, or null if none has. */
  lastReadAt: string | null;
  /** Changed since that read, so the next check reads it again. */
  due: boolean;
  /** The read of it that is queued or under way, if any. */
  job: { jobId: string; state: IndexJob["state"] } | null;
  /**
   * Files the last read could not read and why, and when they are tried again: null once the daemon
   * has stopped trying them on its own and they need somebody to look.
   */
  unread?: { files: Array<{ path: string; because: string }>; more: number; attempts: number; nextAt: string | null };
  /** Files that are not the format they claim, or are damaged, and why: not retried, read again if they change. */
  unreadable?: { files: Array<{ path: string; because: string }>; more: number };
  /** Stopped by somebody: not read in the background until Read now or adding it again. */
  held?: true;
}

/** What removing a folder did, in the daemon's words. */
export interface RemovedFolder {
  forgot: string[];
  passagesKept: number;
  because: string;
}

/**
 * What retrieval by meaning returns, including why an answer may be partial.
 *
 * `model: null` means this machine has no embedding model, which is not the same as the store
 * holding nothing — and `pending > 0` means the index is still filling, so this answer is over part
 * of the store. Both are carried so a view can say so rather than showing a short list as if it
 * were the whole truth.
 */
export interface SimilarClaims {
  claims: KnowledgeClaim[];
  matches: { id: string; score: number }[];
  model: string | null;
  indexed: number;
  pending: number;
  searched: number;
  because: string;
}

/**
 * The store's subjects, grouped from the vectors the similarity search built.
 *
 * `spread` is the number that stops a label being believed too easily: a low one is a coherent
 * subject, a high one is whatever matched nothing else, wearing the name of its most central member.
 */
export interface KnowledgeTopics {
  topics: { id: string; exemplarId: string; size: number; spread: number; memberIds: string[] }[];
  exemplars: Record<string, KnowledgeClaim[]>;
  clustered: number;
  available: number;
  because: string;
}

/**
 * A model's summary of a selection, with what it actually covered.
 *
 * `used` and `missing` are separate so a summary of eight claims is never read as a summary of the
 * forty that were asked for, and `model` names what produced it — a summary whose author is unstated
 * is a claim with no provenance, in a product whose argument is that claims carry theirs.
 */
export interface ClaimSummary {
  summary: string | null;
  model: string | null;
  used: string[];
  missing: string[];
  because: string;
}

/**
 * A person, as the daemon keeps them.
 *
 * Thin on purpose: nothing about what they said or did is here. That lives on the claims and turns
 * already in the store, and a person page is assembled by following links to them — so there is one
 * copy of each fact and the page cannot drift from the meeting it came from.
 */
export interface StoredPerson {
  revision?: string;
  personId: string;
  displayName: string;
  aliases: string[];
  handles: string[];
  voiceprintId: string | null;
  notes: string | null;
  createdAt: string;
}

/** A task, as the daemon keeps it. `confidence` has no default — see the work store. */
export interface StoredTask {
  taskId: string;
  projectId: string | null;
  title: string;
  assignee: string | null;
  dependencies: string[];
  milestone: string | null;
  startsAfter: string | null;
  estimate: { optimistic: number | null; likely: number; pessimistic: number | null } | null;
  needs: { kind: string; label: string; state: "absent" | "in_progress" | "ready" }[];
  confidence: "measured" | "estimated" | "guessed";
  state: string;
  notes: string | null;
  createdAt: string;
}

/**
 * How well a period is covered by what the store knows about a question.
 *
 * `estimate` is a stated model, not a calibrated probability, and `low`/`high` are the point: the
 * band is how little is pinned down. A trough is a stretch nobody measured.
 */
export interface BeliefCurve {
  points: { at: string; estimate: number; low: number; high: number; from: number }[];
  claims: number;
  undated: number;
  because: string;
}

/**
 * What a person's enrolled voice was built from.
 *
 * `verified` is separate from `enrolledFrom`: a print built from eight recordings is thick, and
 * still unverified if nobody has listened to it. Thickness is confidence in the vector;
 * verification is confidence in the name attached to it, and only the second settles anything.
 */
/** A recording's voices, each under the transcript's label, with whose it is where one was recognised. */
export interface HeardVoices {
  path: string;
  voices: {
    label: string;
    turns: number;
    speakingMs: number;
    /** Where it speaks longest, to listen to. */
    sample: { startMs: number; endMs: number };
    /** Whose it is: `by` a person who named it in this recording, or recognised by its `voice`. */
    person: { personId: string; displayName: string; by?: "person" | "voice" } | null;
  }[];
}

export interface VoiceSamples {
  voiceprintId?: string;
  model?: string;
  enrolledFrom?: number;
  verified?: boolean;
  samples: { index: number; audioPath: string; startMs: number; endMs: number }[];
  because: string;
}

export class GatewayError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;

  constructor(
    message: string,
    {
      status = 0,
      code = "gateway_error",
      details = null,
    }: { status?: number; code?: string; details?: unknown } = {},
  ) {
    super(message);
    this.name = "GatewayError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
