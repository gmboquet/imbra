import type { EventEnvelope } from "@imbra/client-contracts";
import type { Conversation } from "./conversations.js";
import type { Stored } from "./conversation-store.js";
import type { Post } from "./space-model.js";

/** Only platform-supplied request causation may attach a new run to a conversation. */
function indexSubjects(events: readonly EventEnvelope[]): Map<string, Set<string>> {
  const indexed = new Map<string, Set<string>>();
  for (const event of events) {
    if (!event.causation_id) continue;
    const subjects = indexed.get(event.causation_id) ?? new Set<string>();
    if (typeof event.subject_id === "string" && /^(run|problem)-.+/.test(event.subject_id)) {
      subjects.add(event.subject_id);
    }
    const problem = event.event_type === "problem.submitted" ? event.payload["problem_id"] : null;
    if (typeof problem === "string" && problem.startsWith("problem-")) subjects.add(problem);
    indexed.set(event.causation_id, subjects);
  }
  return indexed;
}

export function subjectsForCommand(events: readonly EventEnvelope[], commandId: string): Set<string> {
  return indexSubjects(events).get(commandId) ?? new Set<string>();
}

/** Recover bindings for every conversation, including one whose answer arrives while another is open. */
export function bindConversationEvents(stored: Stored, events: readonly EventEnvelope[]): Stored {
  const indexed = indexSubjects(events);
  const owners = new Map<string, number>();
  for (const conversation of stored.conversations) {
    for (const command of new Set(conversation.commandIds ?? [])) {
      owners.set(command, (owners.get(command) ?? 0) + 1);
    }
  }
  let changed = false;
  const conversations = stored.conversations.map(conversation => {
    const known = new Set(conversation.problemIds ?? []);
    const before = known.size;
    for (const command of conversation.commandIds ?? []) {
      // A corrupt or ambiguous local binding must not copy a run into two chats.
      if (owners.get(command) !== 1) continue;
      for (const subject of indexed.get(command) ?? []) known.add(subject);
    }
    if (known.size === before) return conversation;
    changed = true;
    return { ...conversation, problemIds: [...known] };
  });
  return changed ? { ...stored, conversations } : stored;
}

/** Unscoped events stay out of saved chats. The globally selected run is never a fallback. */
export function postsForConversation(conversation: Conversation, posts: readonly Post[]): Post[] {
  const subjects = new Set(conversation.problemIds ?? []);
  return posts.filter(post => post.problemId !== null && subjects.has(post.problemId));
}

/** References to durable runs from this chat only. Text is reconstructed by the runtime. */
export function conversationContextPayload(conversation: Conversation | undefined): {
  conversation_run_ids?: string[]; conversation_omitted_runs?: number;
} {
  const ids = [...new Set((conversation?.problemIds ?? []).filter(id => /^run-[a-zA-Z0-9-]{1,160}$/.test(id)))];
  if (!ids.length) return {};
  return { conversation_run_ids: ids.slice(-64), ...(ids.length > 64 ? { conversation_omitted_runs: ids.length - 64 } : {}) };
}
