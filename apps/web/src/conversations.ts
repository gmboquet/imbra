import { count } from "./presentation.js";
import type { AddressTarget } from "./addressing.js";

/**
 * Chat histories, and the projects they belong to.
 *
 * A history is one continuing conversation with one or more participants. A project is a name people
 * give to a group of them. The relationship is **many-to-many on purpose**: a piece of work belongs to
 * a client and to a quarter and to a person, and being made to choose one of those is what makes
 * folders wrong for this. A history filed in one place is a history somebody cannot find from the other
 * two.
 *
 * Nothing here decides what an agent does. It decides what a reader is looking at, which of it is
 * theirs to answer, and how to find it again.
 */

export interface Conversation {
  id: string;
  title: string;
  /** Everyone in it: the reader, agents, and any model addressed directly. */
  participants: readonly AddressTarget[];
  /** Project ids. A conversation may sit in several, or in none. */
  projectIds: readonly string[];
  updatedAt: string;
  /** Messages the reader has not seen. */
  unread: number;
  /** Decisions waiting on the reader. Counted apart from unread: one is news, the other is a blocked run. */
  waiting: number;
  /**
   * The problems raised in this conversation, so the transcript can be scoped to it.
   *
   * Without this a conversation was a title and nothing else: clicking one in the list changed the
   * selection and left the transcript showing the same global event stream, so every conversation
   * looked identical and clicking appeared to do nothing at all.
   *
   * Client-side, like the rest of the grouping. The daemon owns problems and events and has no notion
   * of a conversation; which problems a person considers one conversation is an organising decision.
   */
  problemIds?: readonly string[];
  /** Submitted request identities, retained before sending so a reload can recover exact event links. */
  commandIds?: readonly string[];
  /** Files explicitly kept with this conversation for follow-up questions. */
  attachmentPaths?: readonly string[];
  /**
   * Local project files attached to this conversation — spec, tasks, budget, milestones (see
   * `project-store.ts`'s `Project`). A different "Project" than `projectIds` above: that one is a
   * label a reader hangs a conversation on (shown in the UI as "Topic"); this one is a structured
   * record the conversation carries, the way `attachmentPaths` carries a file.
   */
  attachedProjectIds?: readonly string[];
  /**
   * Who answers this conversation, encoded by `chat-policy.ts`: `cheapest`, `fastest`, or `model:<name>`.
   *
   * Absent means "follow the settings default", which is a different fact from having chosen the same
   * value the default happens to have — a conversation that chose `cheapest` explicitly must not move
   * when somebody changes the default, and one that never chose must.
   */
  model?: string;
  modelOperation?: "image_generation" | null;
  modelTargets?: readonly import("./model-catalog.js").ModelSelection[];
  /**
   * How much this conversation asks before it acts: `manual`, `auto` or `bypass`.
   *
   * Absent means the settings default, for the same reason. Nothing here decides an approval; it
   * decides whether the client asks the daemon, in advance, to stop asking about writing files for
   * the duration of one run. See `chat-policy.ts`.
   */
  approvalMode?: string;
  executionProfile?: string | null;
  workingFolder?: string | null;
  /**
   * What this conversation's messages may draw on besides themselves: `none`, or absent for everything
   * the workspace can reach. See `chat-policy.ts`.
   */
  knowledge?: string;
  archivedAt?: string;
}

export interface Project {
  id: string;
  name: string;
  /** Set by the reader. Absent is fine; a project is a name before it is anything else. */
  colour?: string;
}

export class ConversationError extends Error {}

/**
 * Conversations in the order a reader wants them.
 *
 * Anything waiting on a person comes first regardless of when it happened, because a blocked run is not
 * news — it is a thing that will sit there until it is answered, and burying it under newer chatter is
 * how a run waits overnight for a decision someone would have made in a second.
 *
 * Everything after that is by recency, which is what a list of conversations is for.
 */
export function orderConversations(conversations: readonly Conversation[]): Conversation[] {
  return [...conversations].sort((a, b) => {
    if ((a.waiting > 0) !== (b.waiting > 0)) return a.waiting > 0 ? -1 : 1;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export interface Filter {
  /** Show only conversations in this project. Absent means all of them. */
  projectId?: string;
  /** Match against title and participant names. */
  query?: string;
  includeArchived?: boolean;
}

/**
 * Which conversations a filter admits.
 *
 * Search covers participants as well as titles, because "the one where I asked the slide maker" is how
 * people actually look for a conversation, and its title may never have mentioned that.
 */
export function filterConversations(
  conversations: readonly Conversation[],
  filter: Filter = {},
): Conversation[] {
  const query = filter.query?.trim().toLowerCase();
  return conversations.filter((c) => {
    if (!filter.includeArchived && c.archivedAt !== undefined) return false;
    if (filter.projectId !== undefined && !c.projectIds.includes(filter.projectId)) return false;
    if (!query) return true;
    const haystack = [c.title, ...c.participants.map((p) => p.displayName)].join(" ").toLowerCase();
    return haystack.includes(query);
  });
}

/**
 * Add a conversation to a project, or do nothing if it is already there.
 *
 * Idempotent because the gesture is idempotent: dragging a conversation onto a project it is already in
 * should not produce a duplicate, and asking whether it is already there first is work the caller
 * should not have to remember to do.
 */
export function addToProject(conversation: Conversation, projectId: string): Conversation {
  if (conversation.projectIds.includes(projectId)) return conversation;
  return { ...conversation, projectIds: [...conversation.projectIds, projectId] };
}

/**
 * Remove a conversation from one project, leaving it in the others.
 *
 * Removing the last one is allowed. A conversation in no project is not lost — it is in the unfiltered
 * list, which is where a new conversation starts anyway.
 */
export function removeFromProject(conversation: Conversation, projectId: string): Conversation {
  return { ...conversation, projectIds: conversation.projectIds.filter((id) => id !== projectId) };
}

/**
 * What deleting a project would do to the conversations in it.
 *
 * Nothing, and that is worth stating where somebody is about to click. A project is a label, so removing
 * it removes a way of finding conversations and never the conversations themselves. People hesitate over
 * this exact question and, hesitating, either avoid tidying up or delete something believing it is only
 * a label when it is not.
 */
export function projectDeletionEffect(
  projectId: string,
  conversations: readonly Conversation[],
): string {
  const affected = conversations.filter((c) => c.projectIds.includes(projectId));
  if (affected.length === 0) return "No conversations are in this topic.";
  const orphaned = affected.filter((c) => c.projectIds.length === 1).length;
  // Worded for one as well as for many: this is read at the moment of deciding, and "1 conversation
  // stay exactly as they are" is the kind of sentence that makes somebody doubt the rest of it.
  const one = affected.length === 1;
  const tail =
    orphaned === 0
      ? one ? " It is in another topic as well." : " All of them are in other topics as well."
      : one
        ? " It is in no other topic, so it will only be findable in the full list."
        : ` ${orphaned} of them ${orphaned === 1 ? "is" : "are"} in no other topic and will only be findable in the full list.`;
  return `${count(affected.length, "conversation")} ${one ? "stays exactly as it is" : "stay exactly as they are"}; only this label goes.${tail}`;
}

/**
 * A title for a conversation nobody has named.
 *
 * From the first thing said, because that is what a reader remembers it by. Truncated on a word
 * boundary so the list does not fill with sentences cut mid-syllable, and falling back to the
 * participants when there is no text yet.
 */
export function derivedTitle(firstMessage: string, participants: readonly AddressTarget[]): string {
  const text = firstMessage.trim().replace(/\s+/g, " ");
  if (!text) {
    const names = participants.filter((p) => p.kind === "agent").map((p) => p.displayName);
    return names.length > 0 ? names.join(", ") : "New conversation";
  }
  if (text.length <= 48) return text;
  const cut = text.slice(0, 48);
  const lastSpace = cut.lastIndexOf(" ");
  return `${lastSpace > 20 ? cut.slice(0, lastSpace) : cut}…`;
}

/** Totals for the sidebar, so a reader can see where the attention is owed without opening anything. */
export function unreadSummary(conversations: readonly Conversation[], includeArchived = false): {
  unread: number;
  waiting: number;
  conversationsWaiting: number;
  conversationsUnread: number;
} {
  // The archived count too when the archived rows are on screen: a count beside the rows it counts
  // cannot leave out rows it is sitting next to.
  const live = includeArchived ? [...conversations] : conversations.filter((c) => c.archivedAt === undefined);
  return {
    unread: live.reduce((n, c) => n + c.unread, 0),
    waiting: live.reduce((n, c) => n + c.waiting, 0),
    // Both counts are kept: five decisions in one conversation is a different situation from one
    // decision in each of five, and a single total cannot tell them apart.
    conversationsWaiting: live.filter((c) => c.waiting > 0).length,
    conversationsUnread: live.filter((c) => c.unread > 0).length,
  };
}
