import type {
  ApprovalDecision,
  ApprovalRequest,
  ArtifactRef,
  ClientSession,
  EventPage,
  Problem,
  Program,
  Result,
} from "@imbra/client-contracts";

export interface WorkState {
  work_id: string;
  node_id: string;
  status: string;
  progress: number;
  worker: string;
}

export interface ExecutionState {
  run_id: string;
  revision: number;
  status: string;
  work: WorkState[];
}

export interface KnowledgeClaim {
  claim_id: string;
  statement: string;
  state: string;
  confidence: number;
  evidence_ids: string[];
  /**
   * How the claim was obtained: `decoded` from a file, `described` by a model that read, watched or
   * listened to one.
   *
   * Optional because older daemons do not send it. Shown because the confidence number alone cannot
   * tell the two apart, and they are different kinds of knowledge.
   */
  basis?: string | null;
  /** Which model described it, when one did. */
  described_by?: string | null;
  /**
   * What kind of thing it was read out of: `text`, `image`, `video`, `audio`, and the instrument kinds.
   *
   * The daemon has always sent this and the standing line ignored it, so a transcript of a WAV file
   * rendered as "a reading of a picture" -- a wrong word in the one line whose job is to say where a
   * claim came from. Optional, because an older daemon may not say.
   */
  modality?: string | null;
  /** Which text recogniser read it off a picture, when one did. */
  recognized_by?: string | null;
  /** The file this passage was read out of, when it came from one. */
  source?: string | null;
  /**
   * The page it was read off, and the moment it was read.
   *
   * A file is the same file until somebody changes it, and its path is enough to find it again. A
   * page is not: it is a reading of a URL at a time, and the same URL tomorrow may say something
   * else. So a web-sourced claim carries both, and a reader who doubts it can go and look at what it
   * says *now* — which is the only check available.
   *
   * Both absent for a claim from a file, and for a claim written by a daemon that predates browsing.
   */
  source_url?: string | null;
  retrieved_at?: string | null;
  /**
   * Where that file is on this machine, when the daemon can say.
   *
   * `source` inside a walked folder is a relative name beside a one-way digest of the folder, which
   * names a file nothing can open — so the editor that asks what a scanned page really says could not
   * show the page. Null for a folder indexed before its path was recorded.
   */
  source_path?: string | null;
  /**
   * What the extractor did *not* read, in its own words.
   *
   * "No pixels were read." "Labels only; the lines and shading were not read." "The audio was not
   * heard." Every extractor that leaves something behind says so, and a panel showing the useful half
   * of a claim without the half that qualifies it has published a stronger claim than was made.
   *
   * Optional because older daemons do not send it.
   */
  limits?: string | null;
  /** When it was written, so a reader can tell a fresh reading from a stale one. */
  recorded_at?: string | null;
  /**
   * What the daemon parsed out of the passage beside its text, when it did. A `table` here is drawn
   * as the table it is, rather than the text being parsed again. Optional: older daemons send none.
   */
  payload?: Record<string, unknown> | null;
  /**
   * `meaning` when a search found this by meaning alone, so the words typed may not be in it. Absent
   * for what the words found, outside a search, and from daemons that search by words only.
   */
  found_by?: string | null;
}

export interface KnowledgeGap {
  gap_id: string;
  statement: string;
  state: string;
}

export interface KnowledgeView {
  snapshot_id: string;
  claims: KnowledgeClaim[];
  gaps: KnowledgeGap[];
  /** Total live claims, including claims outside the page supplied by the runtime. */
  total_claims?: number;
}

export interface WorkbenchDocument {
  schema_version: "1.0.0";
  fixture_id?: string;
  session: ClientSession;
  problem: Problem;
  program: Program;
  execution: ExecutionState;
  event_page: EventPage;
  result: Result;
  knowledge: KnowledgeView;
  approvals: ApprovalRequest[];
  artifacts: ArtifactRef[];
}

export interface CommandReceipt {
  command_id: string;
  idempotency_key?: string;
  state: string;
  revision: number;
}

export interface ApprovalReceipt {
  decision_id: string;
  approval_id: string;
  state: ApprovalDecision["state"];
  revision: number;
}

export interface ArtifactChunkReceipt {
  upload_id: string;
  artifact_id: string;
  accepted_offset: number;
  next_offset: number;
  complete: boolean;
}

/**
 * Whether anything has actually run in this workspace.
 *
 * A daemon that has done nothing still publishes a whole document: a Problem whose objective is "(no
 * problem has been submitted to this daemon yet)", a Program holding one placeholder node, an idle
 * execution, and a Result whose status is `insufficient`. That is the daemon being complete rather
 * than sparse, and it is the right shape to send — every field a client reads is present.
 *
 * Rendered literally, though, it is a first-run experience that opens with a failure verdict:
 * "Result: insufficient", above a plan reading "answered directly, without breaking the question up"
 * and a node marked "Unchecked". Nothing has fallen short, because nothing has been asked.
 *
 * Recognised by the ids the daemon uses to say so, not by guessing from emptiness — an idle execution
 * on its own is also what a submitted problem looks like in the instant before it starts.
 */
export function nothingHasRun(document: {
  problem?: { problem_id?: string };
  execution?: { run_id?: string };
}): boolean {
  const problem = document.problem?.problem_id;
  const run = document.execution?.run_id;
  return (problem === "problem-none" || problem === undefined || problem === "") &&
    (run === "run-none" || run === undefined || run === "");
}
