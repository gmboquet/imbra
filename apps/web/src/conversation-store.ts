import type { Conversation, Project } from "./conversations.js";

/**
 * Where chat histories are kept.
 *
 * **On this machine, in this client, for now.** The daemon owns problems, events and knowledge; it has
 * no notion of a conversation, and giving it one means new routes and durable state that outlive a
 * process. Until that exists, the grouping lives here.
 *
 * That division is defensible rather than merely convenient: which conversations exist and what they
 * are called is an organising decision, the way folders in a mail client are, while the work itself is
 * the platform's. What is *not* defensible is leaving it unsaid — this does not sync, a second machine
 * sees none of it, and clearing site data loses it. Anything that matters is in the daemon's event log
 * and knowledge store, both of which survive independently.
 *
 * Every read tolerates absent, empty and malformed storage by returning the empty state. A person
 * should never be unable to start a conversation because an old record could not be parsed.
 */

export interface Stored {
  conversations: Conversation[];
  projects: Project[];
}

export const EMPTY: Stored = { conversations: [], projects: [] };

export class ConversationStoreError extends Error {}

const KEY = "imbra.conversations";

/**
 * The storage key for one daemon.
 *
 * Unscoped when nothing identifies the daemon, which is the shape this had before workspaces were
 * told apart.
 */
export function storedKey(workspace: string): string {
  return workspace === "" ? KEY : `${KEY}:${workspace}`;
}

/** Which workspace took over the conversations written before they were scoped. */
const CLAIMED = `${KEY}.claimed`;

/**
 * Hand the pre-scoping conversations to the first workspace that opens, once.
 *
 * Scoping the key on its own would have orphaned everything already written: the workspace somebody
 * was actually using would open to "No conversations yet" beside a live transcript of its own runs.
 * Falling back to the unscoped store instead would put the bleed straight back, since every workspace
 * would read the same one.
 *
 * So it is a move, not a fallback, and it happens once. There is no record of which daemon those
 * conversations came from — that is the defect being fixed — and the workspace opened first after the
 * upgrade is the honest guess. Every other workspace starts empty, which is what it should have been
 * all along.
 */
export function adopt(storage: Pick<Storage, "getItem" | "setItem">, workspace: string): void {
  if (workspace === "") return;
  const claimed = storage.getItem(CLAIMED);
  if (claimed !== null) return;
  const inherited = storage.getItem(KEY);
  // Claimed either way, so a workspace that opens first and finds nothing still closes the door: the
  // alternative hands the history to whichever workspace happens to open second.
  storage.setItem(CLAIMED, workspace);
  if (inherited === null) return;
  if (storage.getItem(storedKey(workspace)) === null) storage.setItem(storedKey(workspace), inherited);
}

/** A record is kept only if it is shaped like one. A half-parsed conversation is worse than none. */
function validConversation(value: unknown): value is Conversation {
  const c = value as Partial<Conversation>;
  return (
    typeof c?.id === "string" &&
    typeof c.title === "string" &&
    Array.isArray(c.participants) &&
    Array.isArray(c.projectIds) &&
    typeof c.updatedAt === "string" &&
    typeof c.unread === "number" &&
    typeof c.waiting === "number"
  );
}

function validProject(value: unknown): value is Project {
  const p = value as Partial<Project>;
  return typeof p?.id === "string" && typeof p.name === "string";
}

export function readStored(storage: Pick<Storage, "getItem">, key = KEY): Stored {
  try {
    const raw = storage.getItem(key);
    if (!raw) return { ...EMPTY };
    const parsed = JSON.parse(raw) as Partial<Stored>;
    // Filtered rather than rejected wholesale: one unreadable conversation should not take the other
    // forty with it, and the ones that survive are still exactly what was written.
    return {
      conversations: (parsed.conversations ?? []).filter(validConversation),
      projects: (parsed.projects ?? []).filter(validProject),
    };
  } catch {
    return { ...EMPTY };
  }
}

export function writeStored(storage: Pick<Storage, "setItem">, stored: Stored, key = KEY): void {
  storage.setItem(key, JSON.stringify(stored));
}

/**
 * What is stored, or null when nothing readable is — so a caller can tell "another tab wrote an empty
 * list" from "there is no list to read", which `readStored` returns identically.
 */
export function readStoredIfAny(storage: Pick<Storage, "getItem">, key = KEY): Stored | null {
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  } catch {
    return null;
  }
  return readStored(storage, key);
}

/**
 * This tab's changes, laid over whatever another tab wrote since this one last read.
 *
 * The list was read once at start and written whole on every change, so two tabs of the same app each
 * wrote their own stale copy over the other's: a question sent in one tab and then another sent in the
 * second left storage without the first tab's conversation, and it was gone on reload.
 *
 * So a write is a three-way merge by id against what this tab last read or wrote. Anything this tab
 * changed, added or deleted since then is its own; everything else is taken from storage, including
 * what another tab added, changed or deleted. Where both changed the same conversation, this write wins,
 * which is what writing it means.
 */
export function mergeStored(base: Stored, ours: Stored, theirs: Stored): Stored {
  return {
    conversations: mergeById(base.conversations, ours.conversations, theirs.conversations),
    projects: mergeById(base.projects, ours.projects, theirs.projects),
  };
}

function mergeById<T extends { id: string }>(base: readonly T[], ours: readonly T[], theirs: readonly T[]): T[] {
  const byId = (items: readonly T[]): Map<string, T> => new Map(items.map((item) => [item.id, item]));
  const was = byId(base);
  const mine = byId(ours);
  const other = byId(theirs);
  const merged: T[] = [];
  const seen = new Set<string>();
  for (const { id } of [...ours, ...theirs, ...base]) {
    if (seen.has(id)) continue;
    seen.add(id);
    const changedHere = JSON.stringify(mine.get(id)) !== JSON.stringify(was.get(id));
    const kept = changedHere ? mine.get(id) : other.get(id);
    if (kept !== undefined) merged.push(kept);
  }
  return merged;
}

/**
 * A conversation for work that has just started.
 *
 * Ids are time-ordered so that two created in the same session sort stably even before either has been
 * updated, which a random id would not give.
 */
export function newConversation(input: {
  title: string;
  participants: Conversation["participants"];
  now?: () => Date;
}): Conversation {
  const at = (input.now ?? (() => new Date()))();
  return {
    id: `conversation-${at.getTime().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    title: input.title,
    participants: input.participants,
    projectIds: [],
    updatedAt: at.toISOString(),
    unread: 0,
    waiting: 0,
  };
}

export function newProject(name: string, now: () => Date = () => new Date()): Project {
  const trimmed = name.trim();
  if (!trimmed) throw new ConversationStoreError("a project needs a name");
  return { id: `project-${now().getTime().toString(36)}`, name: trimmed };
}

/**
 * Replace one conversation, leaving the rest untouched.
 *
 * Returns a new object rather than mutating, so a render reading the old value while this runs sees a
 * consistent list rather than one half-updated.
 */
export function upsert(stored: Stored, conversation: Conversation): Stored {
  const index = stored.conversations.findIndex((c) => c.id === conversation.id);
  const conversations = [...stored.conversations];
  if (index === -1) conversations.unshift(conversation);
  else conversations[index] = conversation;
  return { ...stored, conversations };
}

/**
 * Remove a project, and detach it from everything that carried it.
 *
 * Both halves, always. Deleting the project record alone would leave conversations pointing at an id
 * nothing resolves, which reads to a filter as "in a project that does not exist" — invisible under
 * every filter including the one for that project.
 */
export function deleteProject(stored: Stored, projectId: string): Stored {
  return {
    projects: stored.projects.filter((p) => p.id !== projectId),
    conversations: stored.conversations.map((c) =>
      c.projectIds.includes(projectId)
        ? { ...c, projectIds: c.projectIds.filter((id) => id !== projectId) }
        : c,
    ),
  };
}
