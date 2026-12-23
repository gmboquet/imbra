// Explicit synthetic service for controller and browser checks. No provider or runtime calls.
import { decodeWorkspace } from "@imbra/client-contracts";
export function syntheticChatTransport(fixtures, storage = null) {
  const { chat, execution, replies } = fixtures;
  let state = storage?.getItem("synthetic-durable-chat-fixture");
  state = state ? JSON.parse(state) : { chats: [], messages: {}, jobs: {}, sends: {}, creates: {} };
  const persist = () => storage?.setItem("synthetic-durable-chat-fixture", JSON.stringify(state));
  const checked = (value, kind) => decodeWorkspace(structuredClone(value), kind);
  const page = values => ({ schema_version: "1.0.0", extensions: {}, ...values });
  let loseNext = false, counter = 0;
  const calls = [];
  const identities = structuredClone(chat.chat_identity_page.items);
  const find = id => { const found = state.chats.find(c => c.id === id); if (!found) throw Object.assign(new Error("No such synthetic chat"), { status: 404 }); return found; };
  const transport = {
    baseURL: new URL("http://localhost:9999/synthetic/"),
    async chats(before = 0) {
      return checked(page({ items: [...state.chats].filter(c => !before || c.activity < before).sort((a, b) => b.activity - a.activity).slice(0, 50).map(({ schema_version, extensions, ...c }) => c), next: null }), "chat_page");
    },
    async chatIdentities() { return checked(page({ items: identities, next: null }), "chat_identity_page"); },
    async createChat(request, title, kind, members) {
      calls.push({ method: "create", request, title, kind, members });
      if (state.creates[request]) return checked(find(state.creates[request]), "chat_detail");
      const record = page({ id: `chat:synthetic-${request}`, revision: 1, title, kind, members, archived: false, messages: 0, activity: ++counter });
      state.chats.push(record); state.messages[record.id] = []; state.creates[request] = record.id; persist(); return checked(record, "chat_detail");
    },
    async chat(id) { return checked(find(id), "chat_detail"); },
    async updateChat(id, revision, title, members, archived) {
      calls.push({ method: "update", id, revision, title, members }); const record = find(id);
      if (revision !== record.revision) throw new Error("Synthetic revision conflict");
      if (!members.length || (record.kind === "direct" && members.length !== 1)) throw new Error("Choose a valid membership");
      Object.assign(record, { title, members, archived, revision: revision + 1 }); persist();
      return checked(page({ id, revision: record.revision }), "chat_changed");
    },
    async chatMessages(id, after = 0) {
      calls.push({ method: "messages", id, after }); const all = state.messages[id] ?? [];
      const items = all.filter(m => m.sequence > after).slice(0, 50), end = items.at(-1)?.sequence ?? after;
      return checked(page({ chat: id, items, next: all.some(m => m.sequence > end) ? end : null }), "chat_message_page");
    },
    async submitChat(id, request, text, recipient = null, reply_to = null, signal, source) {
      calls.push({ method: "submit", id, request, text, recipient, reply_to, ...(source ? { source } : {}) });
      if (source && source !== fixtures.sources?.chat_source_detail.id) throw new Error("Unknown synthetic source preparation");
      const key = `${id}/${request}`; let result = state.sends[key];
      if (!result) {
        const record = find(id), identity = recipient ?? record.members[0];
        const message = { ...execution.chat_submission_result.message, id: `message:${request}`, chat: id, text, recipient, reply_to,
          author: "alice", sequence: ++record.messages, participants: identities.filter(i => record.members.includes(i.id)).map(({ revision, ...i }) => i), membership_revision: record.revision, created_ms: Date.now() };
        if (source) { message.schema_version = "1.2.0"; message.source = fixtures.sources.chat_human_statement.source; }
        const job = { ...execution.chat_submission_result.execution, id: `chat-reply:${request}`, chat: id, message: message.id, identity, state: "queued", reply: null };
        state.messages[id].push(message); state.jobs[message.id] = job; record.activity = ++counter;
        result = page({ message, execution: job }); state.sends[key] = result; persist();
      }
      if (loseNext) { loseNext = false; throw new Error("Synthetic connection lost after acceptance"); }
      return checked({ ...result, execution: state.jobs[result.message.id] }, "chat_submission_result");
    },
    async chatExecution(id, message) {
      calls.push({ method: "execution", id, message });
      if (!state.jobs[message]) throw Object.assign(new Error("Storage-only synthetic message"), { status: 404 });
      return checked(state.jobs[message], "chat_execution");
    },
    async stopChatReply(id, message) {
      calls.push({ method: "stop", id, message }); state.jobs[message].state = "cancelled"; persist(); return checked(state.jobs[message], "chat_execution");
    },
    async retryChatReply(id, message) {
      calls.push({ method: "retry", id, message });
      if (state.jobs[message].state === "unavailable") state.jobs[message].state = "queued";
      persist(); return checked(state.jobs[message], "chat_execution");
    },
  };
  if (fixtures.sources) {
    transport.prepareChatSources = async works => {
      calls.push({ method: "prepareSources", works });
      if (JSON.stringify(works) !== JSON.stringify(fixtures.sources.chat_source_prepare.works)) throw new Error("Unknown synthetic source selection");
      return checked(fixtures.sources.chat_source_detail, "chat_source_detail");
    };
    transport.chatSources = async id => {
      if (id !== fixtures.sources.chat_source_detail.id) throw new Error("Unknown synthetic sources");
      return checked(fixtures.sources.chat_source_detail, "chat_source_detail");
    };
    transport.libraryItems = async () => page({ items: fixtures.sources.chat_source_detail.files.map(file => ({
      ...file, parts: file.parts.length, work: file.work })), next: null });
  }
  return {
    transport, calls, state, identities,
    loseNextAck() { loseNext = true; },
    publish() {
      const base = Object.values(replies).flatMap(v => Array.isArray(v?.items) ? v.items : v?.message ? [v.message] : []).find(m => m.kind === "reply");
      if (!base) throw new Error("The pinned fixture has no reply");
      for (const job of Object.values(state.jobs).filter(job => ["queued", "active"].includes(job.state))) {
        const record = find(job.chat), original = state.messages[job.chat].find(m => m.id === job.message);
        const identity = original.participants.find(i => i.id === job.identity);
        const reply = { ...base, id: `reply:${original.id}`, chat: job.chat, sequence: ++record.messages, author: identity.id, author_kind: identity.kind,
          reply_to: original.id, participants: original.participants, membership_revision: original.membership_revision,
          text: `Synthetic response to: ${original.text}`, created_ms: Date.now(),
          provenance: { ...base.provenance, project: job.project, task: job.task, identity, included: [original.id] } };
        state.messages[job.chat].push(reply); job.state = "published"; job.reply = reply.id;
      }
      persist();
    },
  };
}
