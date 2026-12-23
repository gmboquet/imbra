import { addToProject, removeFromProject, type Conversation, type Project } from "./conversations.js";
import { newProject, upsert, type Stored } from "./conversation-store.js";
import type { Archive } from "./transcript-archive.js";
import type { Post } from "./space-model.js";

/**
 * What a reader can do to a conversation from the list, rather than from inside it.
 *
 * Renaming, filing, archiving, exporting and deleting are all list-level acts: they are about the
 * shelf, not about the contents. Kept apart from the view so each one can be checked without a
 * document — every function here takes state and returns state, and the menu that calls them is a
 * separate concern that can change without any of this changing.
 *
 * `removeFromProject` had no callers at all before this, so filing was one-way: a conversation could
 * be put in a project and never taken out of one. `projectDeletionEffect` had none either — the
 * careful sentence explaining that a project is only a label was written and shown to nobody.
 *
 * **Nothing here opens a native dialog, and nothing that calls it may either.** A Tauri webview
 * implements no `WKUIDelegate`, so `alert`, `confirm` and `prompt` are all silent no-ops in the
 * desktop shell: the call returns falsy and the gesture does nothing while appearing to have been
 * refused. The runtime learned this once already — see the two-press retire in `renderAdmin` — and
 * two more instances were still live in the conversation list when this was written: both
 * `window.prompt("Name this project")` calls, which made "New project" a button that did nothing.
 */

/** The longest a title may be. Long enough for a sentence, short enough that a row stays a row. */
export const TITLE_LIMIT = 120;

export class ConversationActionError extends Error {}

/**
 * Rename a conversation, or leave it alone.
 *
 * A blank name is not a rename, it is a cancel that arrived as an empty string, and applying it would
 * leave a row with nothing to click on. Trimmed and capped rather than refused, because a person who
 * pasted a paragraph in meant the first line of it.
 */
export function renamed(stored: Stored, id: string, title: string): Stored {
  const clean = title.trim().replace(/\s+/g, " ").slice(0, TITLE_LIMIT);
  if (!clean) return stored;
  const conversation = stored.conversations.find((c) => c.id === id);
  if (!conversation || conversation.title === clean) return stored;
  return upsert(stored, { ...conversation, title: clean });
}

/**
 * Put a conversation in a topic, or take it out of one.
 *
 * One gesture for both directions, because the control is a checkbox and a checkbox has one meaning:
 * this conversation is in that topic or it is not. Two separate menu items ("Add to…", "Remove
 * from…") would ask the reader to know which state they are in before they can read the menu.
 *
 * Topics are the projects the model already has, which are many-to-many on purpose: a conversation
 * belongs to a client and to a quarter and to a person, and being made to choose one of those is
 * what makes folders wrong for this.
 */
export function toggledTopic(stored: Stored, id: string, projectId: string): Stored {
  const conversation = stored.conversations.find((c) => c.id === id);
  if (!conversation) return stored;
  return upsert(
    stored,
    conversation.projectIds.includes(projectId)
      ? removeFromProject(conversation, projectId)
      : addToProject(conversation, projectId),
  );
}

/**
 * A new topic, with the conversation being read in it when one is open.
 *
 * "Group into a topic", pressed while reading a conversation, is about that conversation. It made an
 * empty topic and filtered the list to it, so the list said "Nothing in this topic yet" with the
 * conversation just being read gone from it, beside a notice to add conversations "from this list"
 * (2026-09-30). `filed` says whether one went in.
 */
export function groupedIntoNewTopic(stored: Stored, name: string, openId: string | null, now?: () => Date): { stored: Stored; project: Project; filed: boolean } {
  const project = newProject(name, now);
  const withTopic: Stored = { ...stored, projects: [...stored.projects, project] };
  const open = openId === null ? undefined : withTopic.conversations.find((c) => c.id === openId);
  return open
    ? { stored: toggledTopic(withTopic, open.id, project.id), project, filed: true }
    : { stored: withTopic, project, filed: false };
}

/** Archive a conversation, or bring it back. `at` of null is the unarchive. */
export function archived(stored: Stored, id: string, at: string | null): Stored {
  const conversation = stored.conversations.find((c) => c.id === id);
  if (!conversation) return stored;
  if (at === null) {
    const { archivedAt: _gone, ...rest } = conversation;
    return upsert(stored, rest);
  }
  return upsert(stored, { ...conversation, archivedAt: at });
}

/**
 * Remove a conversation from the list.
 *
 * The transcript goes with it, in `forgotten` below. Leaving the messages behind would keep the
 * bytes of a conversation somebody asked to be rid of, and would leave the archive growing under
 * keys nothing can ever name again.
 */
export function deleted(stored: Stored, id: string): Stored {
  return { ...stored, conversations: stored.conversations.filter((c) => c.id !== id) };
}

/** The other half of a delete: the messages, which live in their own store. */
export function forgotten(archive: Archive, id: string): Archive {
  if (!(id in archive)) return archive;
  const { [id]: _gone, ...rest } = archive;
  return rest;
}

/**
 * What deleting this conversation actually costs, in a sentence, before it is done.
 *
 * In the spirit of `projectDeletionEffect`, and for the same reason: people hesitate over exactly
 * this question, and hesitating either avoid tidying up or delete something believing it is a label
 * when it is not. A conversation is not a label. This one says so, and says how much goes.
 *
 * The count is what is *held*, not what happened. An older conversation whose messages predate the
 * archive has nothing to lose but the row, and saying "and its 0 messages" would be both wrong and
 * alarming.
 */
export function deletionEffect(conversation: Conversation, posts: readonly Post[]): string {
  const held = posts.length;
  const name = conversation.title.trim() || "this conversation";
  if (held === 0) {
    return `Delete “${name}”? Its messages are already gone; this removes the row. It cannot be undone.`;
  }
  return (
    `Delete “${name}” and the ${held} ${held === 1 ? "message" : "messages"} kept for it? ` +
    `It cannot be undone. To keep the messages, export first, or archive instead.`
  );
}

/** A filename that says which conversation this was, and survives a filesystem. */
export function exportName(conversation: Conversation, extension: string): string {
  const stem =
    conversation.title
      .trim()
      .toLowerCase()
      .replace(/[^\p{Letter}\p{Number}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "conversation";
  return `${stem}.${extension}`;
}

const named = (projects: readonly Project[], ids: readonly string[]): string[] =>
  ids.map((id) => projects.find((p) => p.id === id)?.name).filter((n): n is string => Boolean(n));

/**
 * The conversation as a document somebody can read without this application.
 *
 * Which is the whole point of an export, and the reason it carries the header: a file of bare
 * dialogue with no date, no participants and no topics is a file whose provenance is gone, and the
 * first question anyone asks of an exported transcript is when it happened and who was in it.
 *
 * Every post, including the ones the transcript styles differently. A `progress` line or a `handoff`
 * is part of what happened, and an export that silently kept only the utterances would be a
 * different conversation from the one on screen — so the kind is written where it is not plain
 * speech, rather than the post being dropped.
 */
export function asMarkdown(
  conversation: Conversation,
  posts: readonly Post[],
  projects: readonly Project[],
  at: Date = new Date(),
): string {
  const people = conversation.participants.map((p) => p.displayName).join(", ");
  const topics = named(projects, conversation.projectIds);
  const lines = [
    `# ${conversation.title}`,
    "",
    `Exported ${at.toISOString()} · last active ${conversation.updatedAt}`,
    people ? `Participants: ${people}` : "Participants: not recorded",
    topics.length > 0 ? `Topics: ${topics.join(" · ")}` : "Topics: none",
    `Messages held: ${posts.length}`,
    "",
  ];
  if (posts.length === 0) {
    lines.push(
      "_No messages are held for this conversation. It happened before the application kept its own",
      "copy, so there is nothing to export but this heading._",
      "",
    );
    return lines.join("\n");
  }
  for (const post of posts) {
    const kind = post.kind === "utterance" ? "" : ` · ${post.kind.replace(/_/g, " ")}`;
    lines.push(`## ${post.author}${kind}`, "", `*${post.occurredAt}*`, "", post.summary.trim(), "");
    for (const artifact of post.artifacts ?? []) {
      lines.push(`- attachment: ${artifact.label ?? artifact.id} (${artifact.mediaType ?? "unknown type"})`);
    }
    if ((post.artifacts?.length ?? 0) > 0) lines.push("");
  }
  return lines.join("\n");
}

/**
 * The same conversation for a program rather than a person.
 *
 * The posts go out whole rather than reduced to author-and-text: a caller writing a script against
 * this wants the problem ids and the timestamps, and an export that dropped them would have to be
 * done again by hand the first time anybody tried to use it for anything.
 */
export function asJson(
  conversation: Conversation,
  posts: readonly Post[],
  projects: readonly Project[],
  at: Date = new Date(),
): string {
  return `${JSON.stringify(
    {
      format: "imbra.conversation-export/1",
      exportedAt: at.toISOString(),
      conversation: {
        id: conversation.id,
        title: conversation.title,
        updatedAt: conversation.updatedAt,
        participants: conversation.participants,
        topics: named(projects, conversation.projectIds),
        archivedAt: conversation.archivedAt ?? null,
      },
      // Said outright, because zero is ambiguous otherwise: an empty conversation and one whose
      // messages predate the archive look identical in a file that only carries a list.
      messagesHeld: posts.length,
      messages: posts,
    },
    null,
    2,
  )}\n`;
}
