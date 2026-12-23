import type { InteractionEntry } from "./interaction-model.js";
import { largestOf } from "./extent.js";

/**
 * Shared workspace participants and threads.
 *
 * Named participants you post to, address individually, and watch hand work to each other — closer to
 * a team channel than to a chat window. That shape fits the pinned contracts better than a linear
 * conversation did, because the contracts already describe it: an agent registration is a roster, a
 * written description decides who picks up an unaddressed post, and `parent_problem_id` means a thread
 * under a post *is* a sub-problem rather than a second hierarchy to invent and keep in sync.
 *
 * This is presentation only. The client captures intent and renders immutable records; it does not
 * decide who should act, and it cannot mint a Problem — a post carries an utterance, and the platform
 * returns the typed draft.
 */

export interface Participant {
  /** From the agent registration. */
  agentId: string;
  displayName: string;
  /** The written description that decides who picks up an unaddressed post. */
  description: string;
  capabilities: readonly string[];
  /** How much work it will take at once, so a busy participant reads as busy rather than as silent. */
  maxConcurrency: number;
}

export type PostKind =
  | "utterance"
  | "draft_problem"
  | "progress"
  | "result"
  | "approval"
  | "handoff"
  | "system";

export interface Post {
  executionLabel?: string;
  codingActivity?: import("./coding-work.js").CodingActivity;
  teamReceipt?: import("./team-execution-receipt.js").TeamReceipt;
  postId: string;
  /** Token identities let rolling event windows merge without duplicating or dropping words. */
  streamId?: string;
  streamChunks?: Array<[id: string, sequence: number, text: string]>;
  /** Platform-supplied cause, used to reconcile the optimistic copy of a submitted message. */
  commandId?: string;
  /**
   * The run this post belongs to.
   *
   * Kept so the context packet recorded for a run can be attached to the message that caused it. Without
   * it only the newest message could be annotated — "the context at *this* point in the conversation"
   * degenerated into "the context right now", which is the one position a reader can already see.
   */
  subjectId?: string | null;
  /** What the model was given for this message, rendered, when the runtime recorded it. */
  manifest?: string;
  /**
   * The files the run read from, by name, for a reply: a name the reply mentions opens that file. Only
   * names the run's context recorded a path for, and only names that point at one file.
   */
  sourceFiles?: Record<string, string>;
  modelResponses?: import("./model-comparison.js").ModelResponses;
  modelAnswers?: Record<string, string[]>;
  /** What each of a comparison's runs said besides its answer: tools not sent, a call only described. */
  modelNotes?: Record<string, string[]>;
  /** What a run that ended said it could not do (`run.finished`'s `limitations`). */
  limitations?: string[];
  /** What the person said of each of a comparison's answers, by run; null until they say. */
  modelVerdicts?: Record<string, boolean | null>;
  modelResponseEvent?: { streamId: string; sequence: number };
  modelConnectionReceipt?: import("./model-connection-receipt.js").ModelConnectionReceipt;
  configurationReceipt?: import("./team-skills.js").ConfigurationReceipt;
  contextReceipt?: import("./context-view.js").ContextReceipt;
  tokenUsage?: import("./token-usage.js").TokenUsage;
  /**
   * The event type this came from, kept because `kind` cannot carry it.
   *
   * `kindOf` collapses anything unrecognised to "system", which puts a model's actual answer and a
   * `usage` counter in the same bucket. A surface deciding what belongs in a conversation needs to
   * tell those apart, and only the original type can.
   */
  eventType: string;
  /** Who said it. A human participant is as much a participant as an agent. */
  author: string;
  kind: PostKind;
  summary: string;
  /** Why the daemon asked again, for a `reply.corrected` post; absent means the first reply declined. */
  correctionKind?: "declined" | "not_an_answer" | "incomplete_plan" | "unfound_figures" | "echoed_note";
  /** The figures a `reply.corrected` post names, when figures were why. */
  correctionFigures?: string[];
  completeMessage?: boolean;
  evidenceBrief?: import("./research-evidence.js").ResearchEvidence;
  researchCheckpoint?: string;
  researchNextAction?: string;
  occurredAt: string;
  /** The problem this post belongs to; a reply's problem is a child of its parent's. */
  problemId: string | null;
  /** Set when this post opened or belongs to a thread. */
  parentProblemId: string | null;
  /** Who it was addressed to, when the author named someone. */
  addressedTo: string | null;
  /**
   * Files this message produced or brought with it.
   *
   * Carried so an image can be shown where it was said rather than only listed in a table of 64-
   * character hashes on another screen — a picture named `73475cb4…` tells a reader nothing about
   * whether it is the one they meant.
   */
  artifacts?: ReadonlyArray<{ id: string; mediaType: string | null; label: string | null }>;
  /** Paths of the files the person's message carried, shown under it. */
  files?: readonly string[];
  /** A taught reader waiting on the person's decision, for the buttons under its proposal. */
  formatProposal?: { id: string; extension: string };
  /** The approval a request asks for; the post's own id is its event's. */
  approvalId?: string;
  /** The run a request was made in, which its subject (the approval) does not say. */
  approvalRun?: string;
  /**
   * A streamed turn the model followed with a tool call: its working ("Let me read the table directly"),
   * not its answer. Drawn folded, above the answer (`coalesceStreamed`).
   */
  workingNote?: true;
  /** On a reply restored from a finished run, what the model wrote before its last tool call, drawn the same way. */
  working?: string;
  status: string | null;
}

export class SpaceModelError extends Error {}

/**
 * Words too common to mean anything about routing.
 *
 * Without this, "what is the weather in Lisbon" routes to a participant whose description happens to
 * contain "report what happened" — an overlap on a word that carries no subject. A router that matches
 * on connective tissue is worse than one that abstains, because a wrong participant looks like a
 * decision and an abstention asks the person to make one.
 */
const COMMON = new Set([
  "and", "are", "but", "can", "did", "does", "for", "from", "had", "has", "have", "how", "into", "its",
  "not", "que", "should", "than", "that", "the", "their", "them", "then", "there", "these", "this",
  "those", "very", "was", "were", "what", "when", "where", "which", "who", "why", "will", "with",
  "would", "you", "your", "one", "out", "any", "all", "also", "just", "like", "more", "some", "such",
]);

function meaningfulTerms(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9_./-]+/)
      .filter((t) => t.length > 2 && !COMMON.has(t)),
  );
}

/** Match unaddressed posts by shared terms in descriptions and capabilities. Return null without a match. */
export function routeByDescription(text: string, roster: readonly Participant[]): string | null {
  const terms = meaningfulTerms(text);
  if (terms.size === 0) return null;

  let best: { agentId: string; score: number } | null = null;
  for (const p of roster) {
    const words = meaningfulTerms(`${p.description} ${p.capabilities.join(" ")}`);
    let shared = 0;
    for (const t of terms) if (words.has(t)) shared++;
    if (shared === 0) continue;
    if (!best || shared > best.score) best = { agentId: p.agentId, score: shared };
  }
  return best?.agentId ?? null;
}

/** Parse a leading `@name` address, which is a routing hint rather than a different kind of action. */
export function parseAddress(text: string, roster: readonly Participant[]): { to: string | null; body: string } {
  const match = /^@([A-Za-z0-9_:-]+)\s+([\s\S]+)$/.exec(text.trim());
  if (!match) return { to: null, body: text.trim() };
  const named = match[1] ?? "";
  const found = roster.find((p) => p.agentId === named || p.displayName.toLowerCase() === named.toLowerCase());
  // An unknown name stays part of the message rather than being silently dropped: the author meant
  // something by it, and swallowing it would change what they said.
  return found ? { to: found.agentId, body: match[2] ?? "" } : { to: null, body: text.trim() };
}

/**
 * Project the event stream into posts.
 *
 * Built on `InteractionEntry`, which already sanitises platform events into a summary without exposing
 * a provider transcript — so the space inherits that boundary rather than reaching around it.
 */
export function postsFrom(
  entries: readonly InteractionEntry[],
  problemOf: (entry: InteractionEntry) => { problemId: string | null; parentProblemId: string | null },
): Post[] {
  return coalesceStreamed(entries).map((entry) => {
    const { problemId, parentProblemId } = problemOf(entry);
    return {
      postId: entry.eventID,
      ...(entry.streamChunks ? { streamId: entry.streamId, streamChunks: entry.streamChunks } : {}),
      subjectId: entry.subjectId ?? null,
      author: authorOf(entry.kind),
      kind: kindOf(entry.kind),
      eventType: entry.kind,
      summary: entry.summary,
      ...(entry.executionLabel ? { executionLabel: entry.executionLabel } : {}),
      ...(entry.correctionKind ? { correctionKind: entry.correctionKind } : {}),
      ...(entry.correctionFigures?.length ? { correctionFigures: entry.correctionFigures } : {}),
      ...(entry.evidenceBrief ? { evidenceBrief: entry.evidenceBrief } : {}),
      ...(entry.researchCheckpoint ? { researchCheckpoint: entry.researchCheckpoint } : {}),
      ...(entry.researchNextAction ? { researchNextAction: entry.researchNextAction } : {}),
      ...(entry.completeMessage ? { completeMessage: true } : {}),
      occurredAt: entry.occurredAt,
      problemId,
      parentProblemId,
      addressedTo: null,
      status: entry.status,
      ...(entry.files && entry.files.length > 0 ? { files: entry.files } : {}),
      ...(entry.formatProposal ? { formatProposal: entry.formatProposal } : {}),
      ...(entry.approvalId ? { approvalId: entry.approvalId } : {}),
      ...(entry.approvalRun ? { approvalRun: entry.approvalRun } : {}),
      ...(entry.workingNote ? { workingNote: true as const } : {}),
      ...(entry.working ? { working: entry.working } : {}),
      ...(entry.limitations && entry.limitations.length > 0 ? { limitations: entry.limitations } : {}),
      ...(entry.artifacts.length > 0
        ? {
            artifacts: entry.artifacts.map((a) => ({
              id: (a as { artifact_id?: string }).artifact_id ?? "",
              mediaType: (a as { media_type?: string | null }).media_type ?? null,
              label: entry.artifactLabels?.[a.artifact_id] ?? (a as { label?: string | null }).label ?? null,
            })),
          }
        : {}),
    };
  });
}

/**
 * Join a streamed answer back into the sentence it was.
 *
 * A model's reply arrives as one `assistant_text` event per token-ish chunk: "The", " capital", " of",
 * " Nebraska", " is", " **", "Lincoln", "**." — eight events for one sentence. Mapped one-to-one those
 * become eight chat bubbles spelling out an answer, which reads as a malfunction rather than a reply.
 *
 * Joined while the run is the same and no turn has ended between the chunks: a person speaking or the
 * runtime starting another step ends a reply, and what the model says after that is a new message.
 * Anything else between two chunks — a usage counter, a tool call — happens during the reply.
 *
 * The first chunk supplies the identity and the timestamp: the message began when the model started
 * speaking, and keying on the run and the first chunk's event keeps a message's identity stable as
 * later chunks land and as the window moves on.
 */
function coalesceStreamed(entries: readonly InteractionEntry[]): InteractionEntry[] {
  // Keyed by the run, not by adjacency.
  //
  // Joining only *neighbouring* chunks meant any other event landing mid-reply cut the answer in two:
  // a `usage` counter or a tool call between chunks left the first fragment standing alone as its own
  // message, so "12 times 12 is 144." arrived as a message reading "12" followed by a message reading
  // "12 times 12 is 144." — the same answer twice, once mangled.
  //
  // The run is what a reply *is*. Two chunks of one run are one message however far apart they sit, and
  // a chunk from a different run is a different message however close.
  const joined: InteractionEntry[] = [];
  const byRun = new Map<string, number>();
  /*
   * A run's completed text, used only where the window's own chunks do not already hold it.
   *
   * `assistant.completed` carries every chunk of the run joined into one string, to repair a client
   * that missed the streaming. Shown whenever it was in the window, it replaced the run's replies with
   * one glued message; where the chunks are all here it says nothing they do not, and the replies keep
   * the boundaries the turns gave them.
   */
  const spoken = new Map<string, string>();
  const completed = new Map<string, InteractionEntry>();
  for (const entry of entries) {
    if (!entry.subjectId) continue;
    if (entry.kind === "assistant_text") spoken.set(entry.subjectId, (spoken.get(entry.subjectId) ?? "") + entry.summary);
    if (entry.kind === "assistant.completed") completed.set(entry.subjectId, entry);
  }
  const bare = (text: string): string => text.replace(/\s+/g, "");
  const repairing = new Set(
    [...completed].filter(([run, done]) => bare(spoken.get(run) ?? "") !== bare(done.summary)).map(([run]) => run),
  );
  for (const entry of entries) {
    const run = entry.subjectId;
    if (entry.kind === "assistant_text" && run && repairing.has(run)) continue;
    if (entry.kind === "assistant.completed") {
      if (run && repairing.has(run) && completed.get(run) === entry) {
        /*
         * Without its own copy of the text, unless the daemon had to cut the text short.
         *
         * The window holds a hundred events and a reply streams as hundreds of chunks, so most replies
         * are shown from this event — and every one of them carried a "Complete response.txt" card
         * holding the words printed right above it. The file is the rest of the reply only when the
         * text here ends in the daemon's note that it was cut.
         */
        const cut = entry.summary.trimEnd().endsWith(REPLY_CUT_NOTE);
        // What the model wrote before its last tool call leads the answer no longer; it is kept, folded.
        const split = splitWorking(entry.summary, entry.workedTo);
        joined.push({
          ...entry,
          kind: "assistant_text",
          eventID: `assistant:${run}@completed`,
          ...(split ? { summary: split.answer, working: split.working } : {}),
          artifacts: cut ? entry.artifacts : entry.artifacts.filter((ref) => ref.schema_id !== REPLY_TEXT_SCHEMA),
        });
      }
      continue;
    }
    // A person speaking ends whatever reply was in progress. Everything else — a usage counter, a tool
    // call, a step — happens *during* a reply and must not cut it in half. Without this, a run that
    // answered, took another question and answered again would have both answers glued into one.
    if (spokenByAPerson(entry.kind)) {
      byRun.clear();
      joined.push(entry);
      continue;
    }
    // A new turn ends the reply in progress without being a message itself: the next thing the model
    // says is its own message, not the tail of the last one.
    if (beginsANewTurn(entry.kind)) {
      byRun.clear();
      continue;
    }
    const textRun = entry.kind === "assistant_text" ? run : undefined;
    const at = textRun ? byRun.get(textRun) : undefined;
    const previous = at === undefined ? undefined : joined[at];
    if (at !== undefined && previous !== undefined) {
      joined[at] = {
        ...previous,
        summary: previous.summary + entry.summary,
        streamChunks: [...(previous.streamChunks ?? []), [entry.eventID, entry.sequence, entry.summary]],
        // The run's newest artifacts belong to the message as a whole.
        artifacts: [...previous.artifacts, ...entry.artifacts],
        status: entry.status ?? previous.status,
      };
      continue;
    }
    if (textRun) {
      byRun.set(textRun, joined.length);
      joined.push({ ...entry, eventID: replyId(textRun, entry), streamChunks: [[entry.eventID, entry.sequence, entry.summary]] });
      continue;
    }
    joined.push(entry);
  }
  /*
   * A turn the model followed with a tool call is its working, not its answer: "Let me read the table
   * directly" stood as a reply of its own above a seismic answer (2026-09-30). Told by the run's own tool
   * calls: one after the turn's last chunk makes the turn working. The turn still streaming is not yet.
   */
  const lastCall = new Map<string, number>();
  for (const entry of entries) {
    if (entry.kind === "tool_call" && entry.subjectId) lastCall.set(entry.subjectId, Math.max(lastCall.get(entry.subjectId) ?? -1, entry.sequence));
  }
  for (let index = 0; index < joined.length; index += 1) {
    const reply = joined[index]!;
    if (reply.kind !== "assistant_text" || !reply.subjectId || reply.eventID.endsWith("@completed")) continue;
    const called = lastCall.get(reply.subjectId);
    const spokeUntil = largestOf([reply.sequence, ...(reply.streamChunks ?? []).map(([, sequence]) => sequence)]) ?? reply.sequence;
    if (called !== undefined && called > spokeUntil) joined[index] = { ...reply, workingNote: true };
  }
  /*
   * The files a run's commands wrote ride on its completed event, whose text the window already
   * holds. Dropped with that event, a figure the question asked for reached nobody: on a well tie
   * the synthetic was drawn, kept, attached — and the reply on screen still only named its path.
   * Carried onto the reply that is shown, all but the event's own copy of the text.
   */
  for (const [run, done] of completed) {
    if (repairing.has(run)) continue;
    const carried = done.artifacts.filter((ref) => ref.schema_id !== REPLY_TEXT_SCHEMA);
    if (carried.length === 0) continue;
    let at = -1;
    for (let index = joined.length - 1; index >= 0; index -= 1) {
      const candidate = joined[index]!;
      if (candidate.kind === "assistant_text" && candidate.subjectId === run) { at = index; break; }
    }
    if (at === -1) continue;
    const reply = joined[at]!;
    const held = new Set(reply.artifacts.map((ref) => ref.artifact_id));
    joined[at] = {
      ...reply,
      artifacts: [...reply.artifacts, ...carried.filter((ref) => !held.has(ref.artifact_id))],
      ...(done.artifactLabels || reply.artifactLabels ? { artifactLabels: { ...reply.artifactLabels, ...done.artifactLabels } } : {}),
    };
  }
  // Trimmed once, on the finished sentence. Doing it per chunk is what removed the spaces between the
  // words, since a streamed chunk carries its separating space at the front.
  return joined.map((e) =>
    e.kind === "assistant_text" ? { ...e, summary: e.summary.trim() } : e,
  );
}

/** A finished reply's text parted where its answer begins (`worked_to`), when both parts say something. */
function splitWorking(text: string, at: number | undefined): { working: string; answer: string } | null {
  if (at === undefined || at <= 0 || at >= text.length) return null;
  const working = text.slice(0, at).trim();
  const answer = text.slice(at);
  return working !== "" && answer.trim() !== "" ? { working, answer } : null;
}

/** The completed event's own copy of the reply's text, which is not a file to show under it. */
const REPLY_TEXT_SCHEMA = "mixle-agent://result/text/1";
/** What the daemon appends to a completed reply it cut at 200,000 characters; the file then holds the rest. */
const REPLY_CUT_NOTE = "[Open the complete response file for the remaining text.]";

/** Whether an event is a person saying something, which is what ends a reply. */
function spokenByAPerson(eventType: string): boolean {
  // A line added to a run while it works ends the reply it interrupted: what the model says after it
  // answers something the earlier words had not heard.
  return eventType === "problem.submitted" || eventType === "steered" || eventType.startsWith("client.");
}

/**
 * Whether an event means the model has started a fresh turn.
 *
 * Everything between two chunks of a streaming reply -- a usage counter, a tool call, a result --
 * happens *during* that reply and must not cut it in half. A `step` is different: it is the runtime
 * beginning another turn, so whatever the model says next is a new message rather than more of the
 * last one.
 *
 * Without this, a run that answered, acted, and answered again glued both answers together. Watched
 * on "Reply with exactly: two", where the model answered "two", a rescued call ran, the model
 * answered "two" again, and the transcript rendered "twotwo" -- a reply nobody wrote, in a shape that
 * reads as a stutter rather than as two turns.
 */
function beginsANewTurn(eventType: string): boolean {
  return eventType === "step";
}

/**
 * The stable id of one reply from one run: the run, and the event its first chunk arrived on.
 *
 * Replies were numbered within the event window — `assistant:<run>`, then `#2` — and the window rolls.
 * Once a run's first reply had left it, its second reply was numbered first and took the first one's
 * id, and the archive kept whichever was longer: on the daemon's real history, four of eleven runs that
 * answered twice lost a whole reply with the page open, and a reload mid-run lost one in 254 of 268
 * trials. An event id does not depend on what else is in the window. A later read that begins part-way
 * through a reply gets a later id, and the archive removes that tail beside the whole reply it came from.
 */
function replyId(run: string, first: InteractionEntry): string {
  return `assistant:${run}@${first.eventID}`;
}

function kindOf(eventType: string): PostKind {
  if (eventType === "steered") return "utterance";
  if (eventType.startsWith("approval")) return "approval";
  if (eventType.startsWith("result")) return "result";
  if (eventType.includes("handoff") || eventType.includes("lease")) return "handoff";
  if (eventType.startsWith("execution") || eventType.startsWith("program")) return "progress";
  if (eventType.startsWith("problem")) return "draft_problem";
  return "system";
}

function authorOf(eventType: string): string {
  // A submitted problem is something a person asked for, whoever recorded it. Attributing it to the
  // platform made every message in the transcript read as though the system had said it, including
  // the ones the reader had just typed.
  if (eventType === "problem.submitted") return "you";
  // Said by the same person, to the same run, a little later.
  if (eventType === "steered") return "you";
  // The agent's own reply, which is the other half of the conversation and not an announcement from
  // the machinery. Calling it "platform" put the answer to a question in the same voice as a lease
  // renewal, and "platform" is not a word anybody reading a chat would recognise as their counterpart.
  if (eventType === "assistant_text") return "assistant";
  return eventType.startsWith("client.") ? "you" : "platform";
}

/**
 * Group posts into threads.
 *
 * A thread is a child problem, so this reads the hierarchy the platform already models rather than
 * imposing one. Posts whose parent is absent stay at the top level instead of being hidden under a
 * thread that is not in this page — a page boundary must not make work disappear.
 */
export interface Thread {
  problemId: string | null;
  posts: Post[];
  replies: Thread[];
}

export function threadsFrom(posts: readonly Post[]): Thread[] {
  const byProblem = new Map<string | null, Post[]>();
  for (const p of posts) {
    const key = p.problemId;
    byProblem.set(key, [...(byProblem.get(key) ?? []), p]);
  }
  const known = new Set(posts.map((p) => p.problemId));
  const roots: Thread[] = [];
  const threads = new Map<string | null, Thread>();

  for (const [problemId, group] of byProblem) {
    threads.set(problemId, { problemId, posts: group, replies: [] });
  }
  for (const [problemId, thread] of threads) {
    const parent = group0(byProblem.get(problemId))?.parentProblemId ?? null;
    const attachable = parent !== null && known.has(parent) && threads.has(parent);
    if (attachable) threads.get(parent)!.replies.push(thread);
    else roots.push(thread);
  }
  return roots;
}

const group0 = (posts?: Post[]): Post | undefined => posts?.[0];

/**
 * Whether a post needs a person.
 *
 * Approvals do, and nothing else does. This is the whole reason a phone is worth carrying: the human's
 * job in the space is deciding, and a surface that highlighted everything would highlight nothing.
 */
export function needsYou(post: Post): boolean {
  return post.kind === "approval" && post.status !== "decided";
}

/**
 * Messages agents exchanged with each other rather than with the person reading.
 *
 * A group chat where the agents can talk to each other fills up with traffic that is real, worth
 * keeping, and almost never what the reader opened the window for: a delegation handed over, a
 * sub-agent reporting back, one model addressing another by name. Shown by default it buries the two
 * or three lines that were actually addressed to the human.
 *
 * Hidden is not the same as discarded. The count is always stated and the messages are one click away —
 * a reader who cannot see that anything was withheld is reading a conversation that has been edited
 * without being told.
 *
 * A person's own messages are never in this category, whoever they were aimed at.
 */
const AGENT_TO_AGENT = new Set([
  "delegation_start",
  "delegation_end",
  "delegation_verified",
  "delegation_grounded",
]);

/**
 * A delegated piece that failed or never ran, in the one line the daemon wrote for it.
 *
 * Not traffic between agents, though it comes from the delegation: it tells the reader that part of
 * what was asked for did not happen, and why, which changes what the answer can be trusted for. A
 * skipped piece was never shown at all, and a failed one was filed with the handovers, out of sight.
 */
export function isPieceOutcome(post: Post): boolean {
  return (post.eventType === "delegation_end" && post.status === "failed")
    || (post.eventType === "delegation_skipped" && post.status === "skipped")
    || (post.eventType === "delegation_grounded" && post.status === "unfounded");
}

export function isBetweenAgents(post: Post): boolean {
  if (post.author === "you") return false;
  if (isPieceOutcome(post)) return false;
  if (AGENT_TO_AGENT.has(post.eventType)) return true;
  // An agent addressing another agent by name. An unaddressed message is being said to the room, which
  // includes the reader.
  return post.addressedTo !== null && post.addressedTo !== "you";
}
