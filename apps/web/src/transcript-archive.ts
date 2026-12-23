import { mergeCodingActivity } from "./coding-work.js";
import { mergeTokenUsage } from "./token-usage.js";
import { preferComparisonPost } from "./model-comparison.js";
import type { Post } from "./space-model.js";

/**
 * A conversation's own copy of what was said in it.
 *
 * The daemon keeps a rolling window of events — the last hundred or so — and everything older falls out
 * of it. A conversation is a client-side idea, so once its events age out there is nowhere left to read
 * them from, and seven of eight conversations rendered as "these messages are older than the daemon is
 * still holding". A history list where most rows lead nowhere is not a history list.
 *
 * So the client keeps what it has already seen. This is not a second source of truth about *work* —
 * the event log remains that, and nothing here is ever sent anywhere or used to decide anything. It is
 * the transcript a person already read, kept so they can read it again.
 *
 * Bounded per conversation, because browser storage is small and a runaway archive would eventually
 * refuse to save anything at all — including the conversation list itself.
 */

/** How many messages a conversation keeps. Generous for reading, far short of a storage limit. */
export const ARCHIVE_LIMIT = 300;

export type Archive = Record<string, Post[]>;

const KEY = "imbra.transcripts";

/**
 * The storage key for one daemon.
 *
 * Unscoped when nothing identifies the daemon, which is the shape this had before workspaces were
 * told apart.
 */
export function archiveKey(workspace: string): string {
  return workspace === "" ? KEY : `${KEY}:${workspace}`;
}

/** Which workspace took over the transcripts written before they were scoped. */
const CLAIMED = `${KEY}.claimed`;

/**
 * Hand the pre-scoping transcripts to the first workspace that opens, once.
 *
 * The same move the conversation list makes, and for the same reason: scoping alone would orphan
 * every transcript already written, and a fallback would put the cross-workspace bleed back.
 */
export function adoptArchive(storage: Pick<Storage, "getItem" | "setItem">, workspace: string): void {
  if (workspace === "") return;
  if (storage.getItem(CLAIMED) !== null) return;
  const inherited = storage.getItem(KEY);
  storage.setItem(CLAIMED, workspace);
  if (inherited === null) return;
  if (storage.getItem(archiveKey(workspace)) === null) storage.setItem(archiveKey(workspace), inherited);
}

/**
 * Fold newly-seen posts into a conversation's archive.
 *
 * Keyed by `postId`, so re-reading the same events is idempotent and a message cannot appear twice.
 * A post already present is *replaced* rather than skipped: a streamed reply grows as its chunks
 * arrive, and the later, longer version is the one worth keeping.
 */
export function merge(archive: Archive, conversationId: string, posts: readonly Post[]): Archive {
  if (posts.length === 0) return archive;
  const byId = new Map((archive[conversationId] ?? []).map((p) => [p.postId, p]));
  for (const incomingPost of posts) {
    let post = incomingPost;
    // Overlapping event identities prove these are windows of the same reply. Text similarity
    // alone cannot distinguish a repeated sentence from another answer or another model.
    if (post.streamChunks?.length) {
      const ids = new Set(post.streamChunks.map(chunk => chunk[0]));
      const overlaps = [...byId.values()].filter(held => held.eventType === "assistant_text" &&
        held.subjectId === post.subjectId && held.author === post.author && held.streamId === post.streamId &&
        held.streamChunks?.some(chunk => ids.has(chunk[0])));
      if (overlaps.length) {
        const chunks = new Map<string, [string, number, string]>();
        for (const held of overlaps) for (const chunk of held.streamChunks ?? []) chunks.set(chunk[0], chunk);
        for (const chunk of post.streamChunks) chunks.set(chunk[0], chunk);
        const ordered = [...chunks.values()].sort((a, b) => a[1] - b[1]);
        const earliest = [...overlaps, post].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt))[0]!;
        for (const held of overlaps) byId.delete(held.postId);
        const artifacts = [...new Map([...overlaps, post].flatMap(p => p.artifacts ?? []).map(a => [a.id, a])).values()];
        post = { ...post, postId: earliest.postId, occurredAt: earliest.occurredAt,
          streamChunks: ordered, summary: ordered.map(chunk => chunk[2]).join("").trim(),
          ...(artifacts.length ? { artifacts } : {}) };
      }
    }
    const held = byId.get(post.postId);
    // The context packet arrives on its own event, after the message it belongs to. So the copy first
    // archived has no manifest, and re-archiving the message later replaced the annotated version with
    // the bare one — every stored post came back with nothing to open. Since the whole promise is that
    // a reader can see what the model was given *at that point in the conversation*, and the events it
    // was derived from roll out of the daemon's window within the hour, losing it here loses it for good.
    // The fuller version wins. A streamed reply is re-read as the window moves, and a later read can
    // begin part-way through the sentence — taking the newest unconditionally would replace a whole
    // answer with a fragment of itself.
    const keep = post.modelResponses ? preferComparisonPost(held, post) : held && held.summary.length > post.summary.length ? held : post;
    const modelConnectionReceipt = held?.modelConnectionReceipt?.connection ? held.modelConnectionReceipt : post.modelConnectionReceipt ?? held?.modelConnectionReceipt;
    const configurationReceipt = post.configurationReceipt ?? held?.configurationReceipt;
    // A full recorded snapshot must survive both bare history refreshes and later delta-only pages.
    const earlier = held?.contextReceipt?.recordedEvent;
    const incoming = post.contextReceipt?.recordedEvent;
    const olderContext = earlier && incoming && earlier.streamId === incoming.streamId && earlier.sequence > incoming.sequence;
    const contextReceipt = (held?.contextReceipt?.type === "snapshot" && post.contextReceipt?.type !== "snapshot") || olderContext
      ? held?.contextReceipt : post.contextReceipt ?? held?.contextReceipt;
    const manifest = olderContext ? held?.manifest ?? post.manifest : post.manifest ?? held?.manifest;
    const tokenUsage = mergeTokenUsage(held?.tokenUsage, post.tokenUsage);
    const teamReceipt = held?.teamReceipt ?? post.teamReceipt;
    const codingActivity = mergeCodingActivity(held?.codingActivity, post.codingActivity);
    byId.set(post.postId, manifest || configurationReceipt || contextReceipt || modelConnectionReceipt || tokenUsage || teamReceipt || codingActivity ? {
      ...keep, ...(codingActivity ? { codingActivity } : {}), ...(teamReceipt ? { teamReceipt } : {}), ...(tokenUsage ? { tokenUsage } : {}), ...(manifest ? { manifest } : {}), ...(configurationReceipt ? { configurationReceipt } : {}),
      ...(contextReceipt ? { contextReceipt } : {}), ...(modelConnectionReceipt ? { modelConnectionReceipt } : {}),
    } : keep);
  }

  const ordered = dropChoppedDuplicates(reconcileCompleted(
    [...byId.values()].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt)),
  ));
  // Trimmed from the front: a conversation is read from its end, so the oldest messages are the ones
  // that can be lost with the least harm.
  const kept = ordered.slice(Math.max(0, ordered.length - ARCHIVE_LIMIT));
  /*
   * The same archive when nothing changed, not an equal copy of it.
   *
   * A new object every time told the caller something had arrived, so every render wrote the whole
   * archive back — four writes from an idle tab — and a second tab of the app, holding an older copy,
   * wrote its copy over replies the first tab had just stored: close the first, and a conversation's
   * row stayed with its messages gone.
   */
  const before = archive[conversationId];
  if (before !== undefined && before.length === kept.length &&
    before.every((post, i) => post === kept[i] || JSON.stringify(post) === JSON.stringify(kept[i]))) {
    return archive;
  }
  return { ...archive, [conversationId]: kept };
}

/**
 * A run's completed text beside the replies it was joined from.
 *
 * The daemon's `assistant.completed` joins every chunk of a run into one string, and a client that
 * missed the streaming shows that instead (see `coalesceStreamed`). An archive can then hold both: the
 * replies from an earlier read, and the joined text from a later one. Where the replies make up the
 * joined text it is dropped, since they keep the boundaries between turns; where the joined text holds
 * every one of them but more besides, it is the fuller record and they are dropped. Otherwise both stay
 * — nothing here is thrown away on a guess.
 */
function reconcileCompleted(posts: readonly Post[]): Post[] {
  const bare = (text: string): string => text.replace(/\s+/g, "");
  const drop = new Set<Post>();
  for (const joined of posts) {
    if (!joined.postId.endsWith("@completed")) continue;
    const run = joined.subjectId ?? null;
    if (run === null) continue;
    const replies = posts.filter((p) => p !== joined && p.author === joined.author && p.subjectId === run && !p.postId.endsWith("@completed"));
    if (replies.length === 0) continue;
    // The whole run, including what it wrote before its last tool call, kept apart on the reply (`working`).
    const whole = bare((joined.working ?? "") + joined.summary);
    if (bare(replies.map((p) => p.summary).join("")) === whole) drop.add(joined);
    else {
      // A completed receipt is the authoritative whole run. Older rolling windows can contain
      // gaps, so requiring *every* fragment to be an exact substring kept hundreds of duplicates.
      for (const p of replies) if (p.eventType === "assistant_text") drop.add(p);
    }
  }
  return drop.size === 0 ? [...posts] : posts.filter((p) => !drop.has(p));
}

/** What a conversation has, in the order it happened. */
/**
 * Remove a message that is only the tail of another.
 *
 * Repairs archives written before streamed replies were keyed by their run. Those kept every partial
 * read of one answer under a different id, so a single reply appeared several times, each copy missing
 * more words off the front — "…before you say that?", "…say that?".
 *
 * Only exact suffixes, and only against a strictly longer message — and only where the two could be
 * one reply at all. Being a tail is not enough on its own, and treating it as enough deleted real
 * messages from saved history for good: "Chile." was removed because a later answer in the same
 * conversation read "Antofagasta, Chile.", which left the first question looking unanswered; and a
 * person's "thanks" was removed because they later said "no thanks". A fragment of one reply is:
 *
 *   - **something streamed.** A person's message arrives whole and is never read in pieces;
 *   - **from the same run,** when both say which run they belong to;
 *   - **no earlier than the whole.** A read that begins part-way through a reply begins later than the
 *     reply did, so a short message *before* a longer one is never a piece of it;
 *   - **not across something the person said.** A person speaking ends the reply in progress (see
 *     `coalesceStreamed`), so whatever the model says after it is a new reply, however it ends.
 */
function dropChoppedDuplicates(posts: readonly Post[]): Post[] {
  // An exact repeat first: the same author saying the same words at the same instant is one message
  // that was read twice under two ids, not two messages. "Chile." appeared twice, back to back, with
  // identical timestamps to the millisecond.
  const seen = new Set<string>();
  const once = posts.filter((p) => {
    const key = `${p.subjectId ?? p.problemId ?? ""}\u0000${p.author}\u0000${p.occurredAt}\u0000${p.summary}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const spoken = once.filter((p) => p.author === "you").map((p) => p.occurredAt);
  return once.filter(
    (post, i) =>
      !once.some(
        (other, j) =>
          j !== i &&
          post.author !== "you" &&
          other.author === post.author &&
          other.summary.length > post.summary.length &&
          !differentRuns(post, other) &&
          // A tail, from an archive written before streamed replies were keyed by their run; or a head,
          // from the first chunk of a reply being archived under its own event id before the rest of
          // the reply arrived to be keyed by the run. Both leave a fragment of one answer standing
          // beside the whole of it, and both are repaired here rather than left in place forever.
          ((other.summary.endsWith(post.summary) &&
            other.occurredAt <= post.occurredAt &&
            !spoken.some((at) => other.occurredAt < at && at <= post.occurredAt)) ||
            (other.occurredAt === post.occurredAt && other.summary.startsWith(post.summary))),
      ),
  );
}

/**
 * Whether two posts say they belong to different runs. Unknown is not different: archives written
 * before posts carried their run are exactly the ones this repair exists for.
 */
function differentRuns(a: Post, b: Post): boolean {
  const runOf = (post: Post): string | null => post.subjectId ?? post.problemId ?? null;
  const left = runOf(a);
  const right = runOf(b);
  return left !== null && right !== null && left !== right;
}

export function transcript(archive: Archive, conversationId: string | null): Post[] {
  if (!conversationId) return [];
  return archive[conversationId] ?? [];
}

export function readArchive(storage: Pick<Storage, "getItem">, key = KEY): Archive {
  try {
    const raw = storage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Archive = {};
    for (const [id, posts] of Object.entries(parsed as Record<string, unknown>)) {
      // One unreadable conversation must not cost the others theirs.
      if (Array.isArray(posts)) out[id] = posts.filter((p): p is Post => isPost(p));
    }
    return out;
  } catch {
    return {};
  }
}

export function writeArchive(storage: Pick<Storage, "setItem">, archive: Archive, key = KEY): void {
  storage.setItem(key, JSON.stringify(archive));
}

function isPost(value: unknown): boolean {
  const p = value as Partial<Post> | null;
  return (
    !!p &&
    typeof p === "object" &&
    typeof p.postId === "string" &&
    typeof p.summary === "string" &&
    typeof p.occurredAt === "string" &&
    typeof p.author === "string"
  );
}

/**
 * The last thing the person asked in this conversation.
 *
 * Sent with the next message so the runtime can tell a rephrasing from a next step. The daemon holds no
 * conversation across submissions — it serves one problem at a time — so it cannot see that a question
 * has come back in different words, and that is the signal it most wants: somebody who rewords rather
 * than complains is correcting the answer in the only way most people ever do.
 *
 * Scoped to one conversation on purpose. The previous message in a *different* conversation is not a
 * re-ask of anything, and reading it as one would manufacture a correction out of ordinary use.
 */
export function lastAsked(archive: Archive, conversationId: string | null): string | undefined {
  const posts = transcript(archive, conversationId);
  for (let i = posts.length - 1; i >= 0; i--) {
    const post = posts[i];
    // "you" is how a person's own message is authored throughout the transcript; everything else was
    // said by a model or by the runtime, and neither can re-ask a question.
    if (post && post.author === "you" && post.summary.trim() !== "") return post.summary;
  }
  return undefined;
}
