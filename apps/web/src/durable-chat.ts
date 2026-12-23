import { decodeWorkspace, type ChatDetail, type ChatExecution, type ChatIdentityVersion, type ChatSourceDetail, type ChatStatement, type ChatSummary, type WorkspacePolicy } from "@imbra/client-contracts";
import type { WorkspaceGateway } from "./workspace-gateway.js";
import type { Candidate } from "./completion.js";
import { resolveAddress } from "./addressing.js";

export type ChatTransport = Pick<WorkspaceGateway, "baseURL" | "chats" | "chatIdentities" | "createChat" | "chat" | "updateChat" | "chatMessages" | "submitChat" | "chatExecution" | "stopChatReply" | "retryChatReply">
  & Partial<Pick<WorkspaceGateway, "libraryItems" | "prepareChatSources" | "chatSources">>;
export interface PendingChatSend {
  request: string; createRequest: string; chat: string | null; title: string; kind: "direct" | "group";
  members: string[]; text: string; draft: string; recipient: string | null; replyTo: string | null;
  source?: string;
}
type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;
const running = (job: ChatExecution | null | undefined) => !!job && ["queued", "active", "cancelling"].includes(job.state);
const failure = (error: unknown) => error instanceof Error ? error.message : "The workspace request could not finish.";

/** Presentation state for the pinned durable chat service. No local execution or inferred replies. */
export class DurableChat {
  gateway: ChatTransport | null = null;
  policy: WorkspacePolicy | null = null;
  chats: ChatSummary[] = []; identities: ChatIdentityVersion[] = []; selected: ChatDetail | null = null;
  messages: ChatStatement[] = []; executions = new Map<string, ChatExecution | null>();
  pending: PendingChatSend | null = null;
  source: ChatSourceDetail | null = null; preparingSource = false;
  query = ""; listNext: number | null = null; identityNext: string | null = null;
  older = false; newer: number | null = null; loading = false; busy = false; error = "";
  newKind: "direct" | "group" = "direct"; newMembers: string[] = []; replyTo: string | null = null;
  private generation = 0; private selection = 0; private key = ""; private timer: ReturnType<typeof setTimeout> | null = null;
  private requests = new AbortController(); private visible = true; private pollFailures = 0; private polling = false; private pollTicket = 0; private recoveryBlocked = false; private pollOffset = 0;
  constructor(private readonly changed: () => void, private readonly storage: Storage, private readonly uuid = () => crypto.randomUUID(), private readonly accepted: (draft: string) => void = () => {}) {}
  get enabled() { return this.gateway !== null; }
  get sourcesEnabled() { const caps = this.policy?.extensions["imbra.workspace:capabilities"];
    return Array.isArray(caps) && caps.includes("durable-chat-sources-v1") && !!this.gateway?.prepareChatSources && !!this.gateway.libraryItems; }
  get canSend() { return !!this.policy?.can_manage && !!this.policy.can_dispatch && !this.selected?.archived && !this.recoveryBlocked && !this.loading && !this.preparingSource; }
  get activeJob() { return [...this.executions.values()].find(job => job?.chat === this.selected?.id && running(job)) ?? null; }
  candidates(): Candidate[] {
    const allowed = this.selected?.members;
    return this.identities.filter(identity => !allowed || allowed.includes(identity.id)).map(identity => ({
      id: identity.id, displayName: identity.name, mention: identity.id, kind: identity.kind === "model" ? "model" : "agent",
      source: "workspace", detail: "", // The contract does not declare locality, price or model implementation.
    }));
  }
  private emit() { this.changed(); }
  private savePending(value: PendingChatSend | null) {
    if (value) this.storage.setItem(this.key, JSON.stringify(value)); else this.storage.removeItem(this.key);
    this.pending = value;
  }
  private readPending() {
    const raw = this.storage.getItem(this.key); if (!raw) return;
    const p: unknown = JSON.parse(raw);
    if (!p || typeof p !== "object") throw new Error("The saved send receipt could not be read. No message was sent.");
    const v = p as PendingChatSend;
    if (![v.request, v.createRequest, v.title, v.text].every(x => typeof x === "string" && x.length > 0)
      || !["direct", "group"].includes(v.kind) || !Array.isArray(v.members) || !v.members.every(x => typeof x === "string")
      || ![v.chat, v.recipient, v.replyTo].every(x => x === null || typeof x === "string")) throw new Error("The saved send receipt is invalid. No message was sent.");
    if (v.source !== undefined && (typeof v.source !== "string" || !v.source)) throw new Error("The saved source receipt is invalid. No message was sent.");
    this.pending = { ...v, draft: typeof v.draft === "string" ? v.draft : v.text };
  }
  connect(gateway: ChatTransport | null, policy: WorkspacePolicy | null) {
    this.generation++; this.selection++; this.pollTicket++; this.recoveryBlocked = false; this.pollOffset = 0; this.requests.abort(); this.requests = new AbortController(); this.clearTimer();
    const caps = policy?.extensions["imbra.workspace:capabilities"];
    this.gateway = gateway && Array.isArray(caps) && caps.includes("durable-chat-execution-v1") ? gateway : null;
    this.policy = policy; this.chats = []; this.identities = []; this.selected = null; this.messages = []; this.executions.clear();
    this.pending = null; this.source = null; this.preparingSource = false; this.replyTo = null; this.newMembers = []; this.newKind = "direct"; this.error = ""; this.busy = this.loading = this.polling = false;
    this.listNext = this.identityNext = this.newer = null; this.older = false;
    if (this.gateway && policy) {
      this.key = `imbra:durable-chat-send:${JSON.stringify([gateway!.baseURL.href, policy.account.account, policy.principal])}`;
      try { this.readPending(); const raw = this.storage.getItem(this.key + ":sources");
        if (raw) this.source = decodeWorkspace(JSON.parse(raw), "chat_source_detail");
      } catch (e) { this.error = failure(e); this.recoveryBlocked = true; }
      void this.loadList(0, true); void this.loadIdentities();
    }
    this.emit();
  }
  async selectSources(works: string[]) {
    if (!this.sourcesEnabled || !this.gateway?.prepareChatSources || this.busy || this.pending || this.preparingSource) return false;
    const client = this.gateway, generation = this.generation;
    this.preparingSource = true; this.error = ""; this.emit();
    try {
      const source = await client.prepareChatSources!(works, this.requests.signal);
      if (generation !== this.generation) return false;
      this.storage.setItem(this.key + ":sources", JSON.stringify(source)); this.source = source; return true;
    } catch (e) { if (generation === this.generation) this.error = failure(e); return false; }
    finally { if (generation === this.generation) { this.preparingSource = false; this.emit(); } }
  }
  removeSources() {
    if (this.pending || this.preparingSource || this.busy) return;
    try { this.storage.removeItem(this.key + ":sources"); this.source = null; }
    catch (e) { this.error = failure(e); }
    this.emit();
  }
  async loadList(before = 0, initial = false) {
    if (!this.gateway) return; const client = this.gateway, generation = this.generation, selection = this.selection;
    try { const page = await client.chats(before); if (generation !== this.generation) return;
      this.chats = before ? [...new Map([...this.chats, ...page.items].map(chat => [chat.id, chat])).values()] : page.items;
      this.listNext = page.next; this.emit();
      const first = this.pending?.chat ?? page.items[0]?.id;
      if (initial && first && selection === this.selection) void this.open(first);
    } catch (e) { if (generation === this.generation) { this.error = failure(e); this.emit(); } }
  }
  async loadIdentities(after = "") {
    if (!this.gateway) return; const client = this.gateway, generation = this.generation;
    try { const page = await client.chatIdentities(after); if (generation !== this.generation) return;
      this.identities = after ? [...new Map([...this.identities, ...page.items].map(x => [x.id, x])).values()] : page.items;
      this.identityNext = page.next;
      if (!this.newMembers.length) { const standard = this.identities.find(x => x.kind === "assistant") ?? this.identities[0]; if (standard) this.newMembers = [standard.id]; }
      this.emit();
    } catch (e) { if (generation === this.generation) { this.error = failure(e); this.emit(); } }
  }
  newChat() { if (this.busy) return; this.selection++; this.pollTicket++; this.polling = false; this.clearTimer(); this.requests.abort(); this.requests = new AbortController(); this.selected = null; this.messages = []; this.executions.clear(); this.replyTo = null; this.loading = false; this.error = ""; this.emit(); }
  async open(id: string, after?: number) {
    if (!this.gateway || this.busy) return;
    const client = this.gateway, generation = this.generation, selection = ++this.selection;
    this.pollTicket++; this.polling = false;
    this.requests.abort(); this.requests = new AbortController(); this.clearTimer();
    if (this.selected?.id !== id) { this.selected = null; this.messages = []; this.executions.clear(); this.replyTo = null; }
    this.loading = true; this.error = ""; this.emit();
    try {
      const chat = await client.chat(id);
      if (generation !== this.generation || selection !== this.selection) return;
      if (chat.id !== id) throw new Error("The workspace returned a different conversation.");
      const page = await client.chatMessages(id, after ?? Math.max(0, chat.messages - 50));
      if (generation !== this.generation || selection !== this.selection) return;
      this.verifyPage(id, page.chat, page.items); this.selected = chat; this.messages = page.items; this.newer = page.next;
      this.older = (page.items[0]?.sequence ?? 1) > 1; this.pollFailures = 0;
      this.loading = false; this.emit(); void this.poll();
    } catch (e) { if (generation === this.generation && selection === this.selection) this.error = failure(e); }
    finally { if (generation === this.generation && selection === this.selection) { this.loading = false; this.emit(); } }
  }
  olderPage() { if (this.selected) void this.open(this.selected.id, Math.max(0, (this.messages[0]?.sequence ?? 1) - 51)); }
  newerPage() { if (this.selected && this.newer !== null) void this.open(this.selected.id, this.newer); }
  private verifyPage(chat: string, returned: string, messages: ChatStatement[]) {
    if (chat !== returned || messages.some(m => m.chat !== chat)) throw new Error("The workspace returned messages for a different conversation.");
    for (let i = 1; i < messages.length; i++) if (messages[i]!.sequence !== messages[i - 1]!.sequence + 1) throw new Error("This message page has a gap. Reload the conversation.");
    for (const message of messages) if (message.kind === "reply") {
      const job = this.executions.get(message.reply_to);
      if (job?.state === "published" && (job.reply !== message.id || job.identity !== message.author
        || job.project !== message.provenance.project || job.task !== message.provenance.task)) throw new Error("The reply does not match the saved question's execution. Reload to check the saved record.");
    }
  }
  async send(text: string, hasAttachments = false): Promise<boolean> {
    if (!this.gateway || this.busy) return false;
    if (!this.canSend) { this.error = "This connection can read conversations but cannot send a reply request."; this.emit(); return false; }
    if (this.pending) { this.error = "Recover the earlier send before sending another message. Its original request identity is kept."; this.emit(); return false; }
    if (hasAttachments) { this.error = "This workspace chat cannot include attachments yet. Your files and draft are kept."; this.emit(); return false; }
    if (this.source && !this.sourcesEnabled) { this.error = "This connection cannot submit the saved Library sources. Your draft and selection are kept."; this.emit(); return false; }
    const addressed = resolveAddress(text, this.candidates());
    if (addressed.status === "unknown" && text.trim().startsWith("@")) { this.error = "Choose a participant in this conversation from the @ menu."; this.emit(); return false; }
    const recipient = addressed.status === "addressed" ? addressed.target.id : null;
    const body = (addressed.status === "addressed" ? addressed.body : text.trim()) || (this.source ? "Describe the attached sources." : "");
    if (!body) return false;
    const members = this.selected?.members ?? (recipient && this.newKind === "direct" ? [recipient] : this.newMembers);
    if (!members.length || (recipient && !members.includes(recipient))) { this.error = "Add this participant to the conversation before sending to them."; this.emit(); return false; }
    let pending: PendingChatSend;
    try {
      // Validate and normalize the exact pinned wire requests before creating any recovery state.
      const send = decodeWorkspace({ schema_version: "1.0.0", chat: this.selected?.id ?? "chat:pending", request: this.uuid(),
        text: body, recipient, reply_to: this.replyTo, extensions: {},
        ...(this.source ? { schema_version: "1.1.0", source: this.source.id } : {}) }, "chat_send");
      const create = decodeWorkspace({ schema_version: "1.0.0", request: this.uuid(), title: body.slice(0, 80),
        kind: this.selected?.kind ?? this.newKind, members: [...members], extensions: {} }, "chat_create");
      pending = { request: send.request, createRequest: create.request, chat: this.selected?.id ?? null,
        title: create.title, kind: create.kind, members: create.members, text: send.text, draft: text,
        recipient: send.recipient, replyTo: send.reply_to, ...(send.source ? { source: send.source } : {}) };
    } catch (e) { this.error = `This message could not be prepared. Nothing was sent. ${failure(e)}`; this.emit(); return false; }
    try { this.savePending(pending); }
    catch (e) { this.error = `The send receipt could not be saved on this device. Nothing was sent. ${failure(e)}`; this.emit(); return false; }
    return this.recover();
  }
  async recover(): Promise<boolean> {
    if (!this.gateway || !this.pending || this.busy || !this.canSend) return false;
    const client = this.gateway, generation = this.generation; let pending = this.pending;
    this.busy = true; this.error = ""; this.emit();
    try {
      let created: ChatDetail | null = null;
      if (!pending.chat) {
        created = await client.createChat(pending.createRequest, pending.title, pending.kind, pending.members);
        if (generation !== this.generation) return false;
        pending = { ...pending, chat: created.id }; this.savePending(pending);
      }
      const result = await client.submitChat(pending.chat!, pending.request, pending.text, pending.recipient, pending.replyTo, this.requests.signal, pending.source);
      if (generation !== this.generation) return false;
      if (result.message.chat !== pending.chat || result.message.text !== pending.text || result.message.recipient !== pending.recipient
        || result.message.reply_to !== pending.replyTo || result.execution.chat !== pending.chat || result.execution.message !== result.message.id)
        throw new Error("The saved send response does not match this question.");
      if (result.message.source?.id !== pending.source) throw new Error("The saved send response does not match the selected sources.");
      if (this.source?.id === pending.source) { this.storage.removeItem(this.key + ":sources"); this.source = null; }
      this.savePending(null); this.replyTo = null; this.accepted(pending.draft);
      // The response belongs to its captured chat, regardless of what is currently visible.
      if (created) this.selected = created;
      this.executions.set(result.message.id, result.execution);
      this.messages = this.messages.filter(m => m.chat === pending.chat && m.id !== result.message.id).concat(result.message);
      this.busy = false; void this.loadList(); await this.open(pending.chat!); return true;
    } catch (e) { if (generation === this.generation) { this.error = `${failure(e)} Sending is not confirmed. Recover this send to check it using the same request identity.`; this.emit(); } return false; }
    finally { if (generation === this.generation) { this.busy = false; this.emit(); } }
  }
  async update(title: string, members: string[]) {
    if (!this.gateway || !this.selected || this.busy || !this.policy?.can_manage) return;
    const client = this.gateway, selected = this.selected, generation = this.generation; this.busy = true; this.error = ""; this.emit();
    try {
      await client.updateChat(selected.id, selected.revision, title, members, selected.archived);
      if (generation !== this.generation) return;
      this.busy = false; await this.open(selected.id); void this.loadList();
    } catch (e) { if (generation === this.generation) this.error = `${failure(e)} Reload before trying this change again.`; }
    finally { if (generation === this.generation) { this.busy = false; this.emit(); } }
  }
  async control(message: string, action: "stop" | "retry") {
    if (!this.gateway || !this.selected || this.busy || !this.policy?.can_manage || (action === "retry" && !this.policy.can_dispatch)) return;
    const client = this.gateway, chat = this.selected.id, generation = this.generation;
    this.busy = true; this.error = ""; this.emit();
    try { const job = await (action === "stop" ? client.stopChatReply(chat, message, this.requests.signal) : client.retryChatReply(chat, message, this.requests.signal));
      if (generation !== this.generation || this.selected?.id !== chat) return;
      this.acceptExecution(job, chat, message); this.schedule();
    } catch (e) { if (generation === this.generation) this.error = failure(e); }
    finally { if (generation === this.generation) { this.busy = false; this.emit(); } }
  }
  private acceptExecution(job: ChatExecution, chat: string, message: string) {
    if (job.chat !== chat || job.message !== message) throw new Error("The workspace returned status for a different question.");
    this.executions.set(message, job); this.verifyPage(chat, chat, this.messages);
  }
  private clearTimer() { if (this.timer) clearTimeout(this.timer); this.timer = null; }
  setVisible(visible: boolean) { this.visible = visible; if (visible) void this.poll(); else this.clearTimer(); }
  private questionsToCheck() {
    return this.messages.filter(m => m.kind === "statement" && !this.messages.some(r => r.kind === "reply" && r.reply_to === m.id)
      && (!this.executions.has(m.id) || running(this.executions.get(m.id)) || this.executions.get(m.id)?.state === "published"));
  }
  private schedule() {
    this.clearTimer(); if (!this.visible || !this.selected || (!this.questionsToCheck().length && !this.pollFailures)) return;
    this.timer = setTimeout(() => void this.poll(), Math.min(30_000, 2000 * 2 ** this.pollFailures));
    (this.timer as unknown as { unref?: () => void }).unref?.();
  }
  async poll() {
    if (!this.gateway || !this.selected || !this.visible || this.busy || this.polling) return;
    const client = this.gateway, chat = this.selected.id, generation = this.generation, selection = this.selection;
    const pending = this.questionsToCheck();
    const candidates = pending.length ? Array.from({ length: Math.min(3, pending.length) }, (_, i) => pending[(this.pollOffset + i) % pending.length]!) : [];
    this.pollOffset = pending.length ? (this.pollOffset + candidates.length) % pending.length : 0;
    if (!candidates.length) return; this.polling = true; const ticket = ++this.pollTicket;
    try {
      for (const message of candidates) {
        let job: ChatExecution;
        try { job = await client.chatExecution(chat, message.id, this.requests.signal); }
        catch (e) { if ((e as { status?: number }).status === 404) { if (generation === this.generation && selection === this.selection) this.executions.set(message.id, null); continue; } throw e; }
        if (generation !== this.generation || selection !== this.selection || !this.visible) return;
        this.acceptExecution(job, chat, message.id);
        if (job.state === "published") {
          const page = await client.chatMessages(chat, message.sequence);
          if (generation !== this.generation || selection !== this.selection) return;
          this.verifyPage(chat, page.chat, page.items);
          const reply = page.items.find(m => m.id === job.reply && m.kind === "reply" && m.reply_to === message.id);
          if (!reply) throw new Error("The reply is recorded but is outside this page. Reload the latest messages to view it.");
          this.messages = [...new Map([...this.messages, ...page.items].map(m => [m.id, m])).values()].sort((a, b) => a.sequence - b.sequence).slice(-100);
          this.newer = page.next; this.older = this.messages[0]!.sequence > 1;
          const detail = await client.chat(chat);
          if (generation !== this.generation || selection !== this.selection) return;
          if (detail.id !== chat) throw new Error("The workspace returned a different conversation.");
          this.selected = detail; void this.loadList();
        }
      }
      if (this.pollFailures) this.error = ""; this.pollFailures = 0;
    } catch (e) { if (generation === this.generation && selection === this.selection) { this.pollFailures++; this.error = `${failure(e)} The saved question is kept; reload to check its reply.`; } }
    finally { if (generation === this.generation && ticket === this.pollTicket) { this.polling = false; this.emit(); this.schedule(); } }
  }
}
