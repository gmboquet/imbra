import type { Post } from "./space-model.js";

/**
 * What a reader can do with one message: copy it, fork from it, or roll back to it.
 *
 * The arithmetic lives here and the buttons live in the view, for the same reason the scene's camera
 * maths does: all three of these are decisions about a list of posts, and a decision about a list can
 * be checked without a browser. Rolling back in particular *deletes somebody's transcript*, and the
 * rule for which messages go is not something to discover by trying it.
 */

export class PostActionError extends Error {}

/**
 * The text to put on the clipboard for one message.
 *
 * The source, not the rendering. A message is displayed through `renderInline`, which turns markdown
 * into elements — so copying the DOM's `textContent` hands back prose with its structure dissolved:
 * a fenced command loses its fence, a list loses its bullets, and a table becomes a run-on line. What
 * the reader wants is the thing they could paste back somewhere and have it mean the same.
 *
 * A command is fenced on the way out. `post.summary` for a command post is the command itself, and
 * pasting that into a document unfenced is how a shell line ends up read as prose — which this
 * codebase has already been bitten by once, when markdown emphasis ate the asterisks out of a `find`
 * invocation and showed a different command from the one that would run.
 */
export function copyTextFor(post: Post): string {
  const text = post.summary ?? "";
  if (isCommandLike(post)) {
    // Already fenced upstream: don't double-wrap it.
    return /^```/.test(text.trim()) ? text : `\`\`\`\n${text}\n\`\`\``;
  }
  return text;
}

/** Whether a post's body is a command or other verbatim text rather than prose. */
export function isCommandLike(post: Post): boolean {
  return post.eventType === "tool_call" || post.eventType === "approval_requested";
}

/**
 * Everything the clipboard gets when a reader copies a message with its attribution.
 *
 * Offered as the richer of two formats because a pasted answer with no author and no time is a quote
 * whose provenance has been removed — and this product's whole argument is that a claim travels with
 * where it came from. The plain body stays available; this is what a reader gets when they want the
 * message rather than only its words.
 */
export function copyWithAttribution(post: Post): string {
  const when = post.occurredAt ? ` · ${post.occurredAt}` : "";
  return `${post.author}${when}\n\n${copyTextFor(post)}`;
}

/**
 * The posts a fork carries: everything up to and including the one forked from.
 *
 * Inclusive, because forking *from* a message means that message is the last thing said before the
 * conversation diverges — a fork that excluded it would open on the question and lose the answer that
 * prompted the new direction.
 *
 * Returns a copy. The original conversation is untouched by forking, which is the whole difference
 * between this and rolling back.
 */
export function forkFrom(posts: readonly Post[], postId: string): Post[] {
  const at = posts.findIndex((p) => p.postId === postId);
  if (at < 0) throw new PostActionError("that message is not in this conversation");
  return posts.slice(0, at + 1).map((p) => ({ ...p }));
}

/**
 * What rolling back to a message would do, worked out before anything is deleted.
 *
 * Returned as a description rather than performed, so the interface can say what is about to be lost
 * and the reader can decide. "Delete 4 messages" is a different decision from "delete 40", and an
 * action that destroys a transcript should never be taken on a click whose consequence was unstated.
 *
 * Rolling back to a message keeps it. The point is to return to the moment *after* it was said and
 * take the conversation somewhere else, so the message rolled back to is the last one standing.
 */
export interface Rollback {
  /** Posts that remain, in order. */
  keep: Post[];
  /** Posts that would be deleted. */
  remove: Post[];
  /** One sentence naming what is about to be lost, for the control that asks. */
  because: string;
}

export function rollbackTo(posts: readonly Post[], postId: string): Rollback {
  const at = posts.findIndex((p) => p.postId === postId);
  if (at < 0) throw new PostActionError("that message is not in this conversation");
  const keep = posts.slice(0, at + 1).map((p) => ({ ...p }));
  const remove = posts.slice(at + 1).map((p) => ({ ...p }));
  return { keep, remove, because: describeRollback(remove) };
}

/**
 * What will be lost, in words, counted by kind.
 *
 * "Delete 6 messages" understates a rollback that also discards two tool runs and an approval nobody
 * will be asked for again. Counted separately so the sentence says which of those is happening.
 */
function describeRollback(remove: readonly Post[]): string {
  if (remove.length === 0) return "Nothing follows this message, so there is nothing to roll back.";
  const answers = remove.filter((p) => p.eventType === "assistant_text").length;
  const commands = remove.filter(isCommandLike).length;
  const parts = [`${remove.length} ${remove.length === 1 ? "message" : "messages"}`];
  if (answers > 0) parts.push(`${answers} ${answers === 1 ? "answer" : "answers"}`);
  if (commands > 0) parts.push(`${commands} tool ${commands === 1 ? "call" : "calls"}`);
  return `Deletes ${parts.join(", including ")}. This cannot be undone.`;
}

/**
 * Whether rolling back to this message would do anything.
 *
 * The last message in a conversation has nothing after it, and offering a live control that deletes
 * nothing teaches a reader that the button does nothing — after which they stop believing it when it
 * would.
 */
export function canRollBack(posts: readonly Post[], postId: string): boolean {
  const at = posts.findIndex((p) => p.postId === postId);
  return at >= 0 && at < posts.length - 1;
}

/**
 * A one-line title for a forked conversation.
 *
 * From the last thing said before the fork, because that is what the reader was looking at when they
 * decided to branch. Truncated on a word boundary; the list is unreadable full of sentences cut
 * mid-syllable.
 */
export function forkTitle(posts: readonly Post[]): string {
  const last = [...posts].reverse().find((p) => (p.summary ?? "").trim() !== "");
  const text = (last?.summary ?? "").trim().replace(/\s+/g, " ");
  if (!text) return "Forked conversation";
  if (text.length <= 42) return `Fork: ${text}`;
  const cut = text.slice(0, 42);
  const space = cut.lastIndexOf(" ");
  return `Fork: ${space > 18 ? cut.slice(0, space) : cut}…`;
}

/**
 * Which actions a given message offers.
 *
 * Worked out from the post rather than shown uniformly, because an action that cannot do anything is
 * worse than an absent one: it is a promise the interface does not keep. A message with no text has
 * nothing to copy; the last message has nothing to roll back to.
 */
export interface AvailableActions {
  copy: boolean;
  fork: boolean;
  rollBack: boolean;
  /** Why an action is unavailable, so a disabled control can say. */
  because: { copy?: string; fork?: string; rollBack?: string };
}

export function actionsFor(posts: readonly Post[], post: Post): AvailableActions {
  const hasText = (post.summary ?? "").trim() !== "";
  const known = posts.some((p) => p.postId === post.postId);
  const rollBack = known && canRollBack(posts, post.postId);
  return {
    copy: hasText,
    fork: known,
    rollBack,
    because: {
      ...(hasText ? {} : { copy: "This message has no text to copy." }),
      ...(known ? {} : { fork: "This message is not part of the stored conversation." }),
      ...(rollBack
        ? {}
        : { rollBack: known ? "Nothing follows this message." : "This message is not part of the stored conversation." }),
    },
  };
}
