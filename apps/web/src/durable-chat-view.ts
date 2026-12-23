import type { WorkspacePolicy } from "@imbra/client-contracts";
import { DurableChat, type ChatTransport } from "./durable-chat.js";
import { renderInline } from "./messenger-view.js";
import { openChatSourcePicker } from "./chat-source-picker.js";
import { dateIn, t } from "./i18n.js";
import { labelIcon } from "./run-control.js";
import { iconButton } from "./icons.js";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = ""): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag); node.textContent = text; node.className = cls; return node;
};
const button = (text: string, action: () => void, cls = "secondary") => {
  const node = el("button", text, cls); node.type = "button"; node.addEventListener("click", action); return node;
};

/** Mounted by WorkbenchApp on its existing list, header, composer and transcript surfaces. */
export function mountDurableChat(root: HTMLElement, changed: () => void, storage: Pick<Storage, "getItem" | "setItem" | "removeItem">, accepted: (draft: string) => void = () => {}, openSource: (work: string) => void = () => {}) {
  const model = new DurableChat(() => { changed(); }, storage, undefined, accepted);
  let headerKey = "", messagesKey = "", listKey = "", participantKey = "";
  let edit: { id: string; revision: number; title: string; members: string[] } | null = null;
  const closeHistory = () => {
    root.dataset["mobileHistory"] = "closed";
    root.querySelector("#conversation-toggle")?.setAttribute("aria-expanded", "false");
  };
  function renderList() {
    const list = root.querySelector<HTMLElement>("#conversation-list"); if (!list) return;
    const query = model.query.trim().toLocaleLowerCase();
    const key = JSON.stringify([query, model.chats, model.selected?.id, model.identities, model.busy]);
    if (key === listKey) { renderHeader(); return; } listKey = key; list.replaceChildren();
    const actions = el("div", "", "durable-chat-tools");
    actions.append(iconButton("refresh", t("chat.refreshChats"), () => void model.loadList())); list.append(actions);
    const chats = model.chats.filter(chat => `${chat.title} ${chat.members.map(id => model.identities.find(i => i.id === id)?.name ?? id).join(" ")}`.toLocaleLowerCase().includes(query));
    for (const chat of chats) {
      const row = button("", () => { closeHistory(); void model.open(chat.id); }, "conversation-row durable-chat-row");
      row.dataset["durableChatId"] = chat.id; row.setAttribute("aria-pressed", String(chat.id === model.selected?.id)); row.disabled = model.busy;
      row.append(el("span", chat.title, "conversation-title"), el("small", (chat.kind === "group" ? (chat.messages === 1 ? t("chat.groupSavedMessage", { messages: chat.messages }) : t("chat.groupSavedMessages", { messages: chat.messages })) : (chat.messages === 1 ? t("chat.directSavedMessage", { messages: chat.messages }) : t("chat.directSavedMessages", { messages: chat.messages }))), "muted")); list.append(row);
    }
    if (!chats.length) list.append(el("p", query ? t("chat.noLoadedChatsMatchThis") : t("chat.yourSavedConversationsWillAppear"), "muted"));
    if (model.listNext !== null) list.append(button(t("chat.moreChats"), () => void model.loadList(model.listNext!)));
    renderHeader();
  }
  function renderHeader() {
    const header = root.querySelector<HTMLElement>("#conversation-header"); if (!header) return;
    header.hidden = false; header.setAttribute("aria-label", t("chat.conversationParticipants"));
    const simple = root.dataset["experience"] !== "expert";
    const key = JSON.stringify([simple, model.selected?.id, model.selected?.revision, model.identities, model.newKind, model.newMembers, model.replyTo, model.policy?.can_manage]);
    if (headerKey === key) return; headerKey = key;
    const selected = model.selected;
    const nextParticipantKey = JSON.stringify([simple, selected?.id ?? null]);
    const previousDetails = header.querySelector<HTMLDetailsElement>("details");
    const participantsOpen = participantKey === nextParticipantKey && previousDetails ? previousDetails.open : !selected && !simple;
    participantKey = nextParticipantKey;
    header.replaceChildren();
    if (selected && (edit?.id !== selected.id || edit.revision !== selected.revision)) edit = { id: selected.id, revision: selected.revision, title: selected.title, members: [...selected.members] };
    if (!selected) edit = null;
    const members = selected ? edit!.members : model.newMembers;
    const people = members.map(id => model.identities.find(i => i.id === id)?.name ?? id).join(", ");
    header.append(el("p", selected ? (selected.kind === "group" ? t("chat.groupConversation", { people }) : t("chat.directConversation", { people })) : simple ? t("chat.askAQuestionToGet") : t("chat.newConversationChooseWhoJoins"), "muted"));
    if (model.replyTo) {
      const reply = el("div", "", "durable-chat-replying");
      reply.append(el("span", t("chat.replyingTo", { value: model.messages.find(m => m.id === model.replyTo)?.text.slice(0, 100) ?? t("chat.aSavedMessage") })),
        button(t("chat.cancelReply"), () => { model.replyTo = null; headerKey = ""; renderHeader(); })); header.append(reply);
    }
    const details = el("details"); details.open = participantsOpen;
    details.append(el("summary", selected ? t("chat.editTitleAndParticipants") : simple ? t("chat.addParticipantsOrStartA") : t("chat.participants")));
    const form = el("form", "", "durable-chat-members");
    const title = el("input"); title.value = edit?.title ?? ""; title.placeholder = t("chat.conversationTitle"); title.setAttribute("aria-label", t("chat.conversationTitle")); title.maxLength = 256;
    title.addEventListener("input", () => { if (edit) edit.title = title.value; });
    const kind = el("select"); kind.setAttribute("aria-label", t("chat.conversationType"));
    for (const value of ["direct", "group"] as const) { const option = el("option", value === "direct" ? t("chat.direct") : t("chat.group")); option.value = value; kind.append(option); }
    kind.value = selected?.kind ?? model.newKind; kind.disabled = !!selected;
    const choices = el("div", "", "durable-chat-member-choices");
    for (const identity of [...model.identities, ...members.filter(id => !model.identities.some(identity => identity.id === id)).map(id => ({ id, name: id }))]) {
      const label = el("label"), input = el("input"); input.type = "checkbox"; input.value = identity.id; input.checked = members.includes(identity.id);
      input.setAttribute("aria-label", t("chat.include2", { name: identity.name })); label.append(input, el("span", identity.name)); choices.append(label);
      input.addEventListener("change", () => {
        if (kind.value === "direct" && input.checked) for (const other of choices.querySelectorAll<HTMLInputElement>("input")) if (other !== input) other.checked = false;
        const chosen = [...choices.querySelectorAll<HTMLInputElement>("input")].filter(x => x.checked).map(x => x.value);
        if (edit) edit.members = chosen; else model.newMembers = chosen;
      });
    }
    kind.addEventListener("change", () => {
      if (selected) return; model.newKind = kind.value === "group" ? "group" : "direct";
      if (model.newKind === "direct") model.newMembers = model.newMembers.slice(0, 1);
      headerKey = ""; renderHeader();
    });
    if (selected) form.append(title); form.append(kind, choices);
    if (model.identityNext) form.append(button(t("chat.moreParticipants"), () => void model.loadIdentities(model.identityNext!)));
    if (selected) {
      const save = el("button", t("chat.saveChanges")); save.type = "submit"; save.disabled = !model.policy?.can_manage; form.append(save);
      form.addEventListener("submit", event => { event.preventDefault(); void model.update(title.value.trim() || selected.title, [...choices.querySelectorAll<HTMLInputElement>("input")].filter(x => x.checked).map(x => x.value)); });
    }
    details.append(form); header.append(details);
  }
  function renderMessages() {
    const stream = root.querySelector<HTMLElement>("#messenger-stream"); if (!stream) return;
    const key = JSON.stringify([model.selected?.id, model.selected?.title, model.messages, [...model.executions], model.pending, model.loading, model.busy, model.error, model.older, model.newer, model.canSend, model.source?.id, model.sourcesEnabled, model.preparingSource]);
    if (messagesKey === key) return; messagesKey = key;
    const following = stream.scrollHeight - stream.scrollTop - stream.clientHeight < 80;
    const scroll = stream.scrollTop;
    const openDetails = new Set([...stream.querySelectorAll<HTMLDetailsElement>("details")]
      .filter(details => details.open).map(details => details.dataset["chatDetail"]));
    stream.classList.add("durable-chat-stream"); stream.replaceChildren();
    const heading = root.querySelector<HTMLElement>("#panel-messenger")?.querySelector("h2");
    if (heading) heading.textContent = model.selected?.title ?? t("chat.newConversation");
    if (model.error) { const error = el("p", model.error, "durable-chat-error"); error.setAttribute("role", "alert"); stream.append(error); }
    if (model.pending) {
      const receipt = el("section", "", "durable-chat-recovery"); receipt.append(el("strong", model.busy ? t("chat.savingYourMessage") : t("chat.checkAnUnfinishedSend")), el("p", model.pending.text));
      const recover = button(t("chat.recoverThisSend"), () => void model.recover()); recover.disabled = model.busy || !model.canSend;
      receipt.append(recover, el("small", t("chat.recoveryUsesTheOriginalRequest"))); stream.append(receipt);
    }
    const nav = el("div", "", "durable-chat-tools");
    if (model.older) nav.append(button(t("chat.earlierMessages"), () => model.olderPage()));
    if (model.newer !== null) nav.append(button(t("chat.newerMessages"), () => model.newerPage()));
    if (model.selected) nav.append(button(t("chat.latestMessages"), () => void model.open(model.selected!.id)));
    stream.append(nav);
    if (model.loading) stream.append(el("p", t("chat.loadingSavedMessages"), "muted"));
    if (!model.messages.length && !model.loading) stream.append(el("p", model.selected ? t("chat.noMessagesHaveBeenSaved") : t("chat.askAQuestionOrDescribe"), "muted"));
    for (const message of model.messages) {
      const card = el("article", "", `durable-chat-message ${message.kind === "statement" ? "durable-chat-human" : "durable-chat-answer"}`); card.dataset["chatMessageId"] = message.id;
      const author = message.kind === "statement" ? (message.author === model.policy?.principal ? t("chat.you") : message.author) : message.participants.find(p => p.id === message.author)?.name ?? t("chat.reply");
      card.append(el("strong", author)); const time = el("time", dateIn(message.created_ms)); time.dateTime = new Date(message.created_ms).toISOString(); card.append(time);
      if (message.reply_to) { const original = model.messages.find(m => m.id === message.reply_to); card.append(el("p", t("chat.inReplyTo", { value: original?.text.slice(0, 120) ?? t("chat.aMessageOnAnEarlier") }), "muted durable-chat-binding")); }
      const body = el("div", "", "durable-chat-body"); renderInline(body, message.text); card.append(body);
      if (message.kind === "statement" && message.source) {
        const sources = el("details", "", "chat-message-sources");
        sources.dataset["chatDetail"] = `sources:${message.id}`; sources.open = openDetails.has(sources.dataset["chatDetail"]);
        sources.append(el("summary", (message.source.files.length === 1 ? t("chat.attachedSource", { length: message.source.files.length }) : t("chat.attachedSources", { length: message.source.files.length }))));
        for (const file of message.source.files) {
          const item = el("div"); item.append(button(file.path, () => openSource(file.work)));
          const excerpts = file.parts.filter(part => !part.complete).length;
          const images = file.parts.filter(part => part.kind === "image").length;
          item.append(el("p", t("chat.itemsIncludedImagesItemsOmitted", { length: file.parts.length, images, omitted_parts: file.omitted_parts, value: excerpts ? t("chat.excerpts", { excerpts }) : "" }), "muted"));
          if (file.issue_count) item.append(el("p", t("chat.extractionIssuesInspectTheOriginal", { issue_count: file.issue_count }), "muted"));
          sources.append(item);
        }
        card.append(sources);
      }
      const reply = button(t("chat.reply"), () => { model.replyTo = message.id; headerKey = ""; renderHeader(); root.querySelector<HTMLElement>("#messenger-input")?.focus(); }); reply.disabled = !model.canSend || model.busy; card.append(reply);
      if (message.kind === "reply") {
        const context = el("details"); context.dataset["chatDetail"] = `context:${message.id}`; context.open = openDetails.has(context.dataset["chatDetail"]); context.append(el("summary", t("chat.contextUsedForThisReply")),
          el("p", (message.provenance.included.length === 1 ? (message.provenance.omitted_before === 1 ? t("chat.savedMessageIncludedEarlierMessage", { length: message.provenance.included.length, omitted_before: message.provenance.omitted_before }) : t("chat.savedMessageIncludedEarlierMessages", { length: message.provenance.included.length, omitted_before: message.provenance.omitted_before })) : (message.provenance.omitted_before === 1 ? t("chat.savedMessagesIncludedEarlierMessage", { length: message.provenance.included.length, omitted_before: message.provenance.omitted_before }) : t("chat.savedMessagesIncludedEarlierMessages", { length: message.provenance.included.length, omitted_before: message.provenance.omitted_before })))),
          el("p", message.provenance.text_complete ? t("chat.theFullSavedReplyIs") : t("chat.theSavedReplyIsPartial"))); card.append(context);
      }
      const job = model.executions.get(message.id);
      if (job) {
        const statuses = { queued: t("chat.replyQueued"), active: t("chat.replyRequestedWaitingOrWorking"), cancelling: t("chat.stoppingReply"), published: t("chat.replySaved"), unavailable: t("chat.replyCouldNotStart"), failed: t("chat.replyFailed"), cancelled: t("chat.replyStopped") };
        const status = el("p", statuses[job.state], "durable-chat-status"); status.setAttribute("role", "status"); card.append(status);
        if (job.detail) { const details = el("details"); details.append(el("summary", t("chat.replyStatusDetails")), el("p", job.detail)); card.append(details); }
        if (["queued", "active", "cancelling"].includes(job.state)) { const stop = button(t("chat.stopReply"), () => void model.control(message.id, "stop")); stop.disabled = model.busy || job.state === "cancelling" || !model.policy?.can_manage; card.append(stop); }
        if (job.state === "unavailable") { const retry = button(t("chat.retryReply"), () => void model.control(message.id, "retry")); retry.disabled = model.busy || !model.canSend; card.append(retry); }
      }
      stream.append(card);
    }
    if (following) stream.scrollTop = stream.scrollHeight; else stream.scrollTop = scroll;
    const form = root.querySelector<HTMLElement>("#messenger-composer");
    let sourceTools = form?.querySelector<HTMLElement>("#durable-chat-source-tools");
    if (form && !sourceTools) { sourceTools = el("div", "", "durable-chat-source-tools"); sourceTools.id = "durable-chat-source-tools"; form.append(sourceTools); }
    if (sourceTools) {
      sourceTools.replaceChildren(); sourceTools.hidden = !model.sourcesEnabled && !model.source;
      if (model.sourcesEnabled) { const add = button(model.preparingSource ? t("chat.preparingSources") : t("chat.addFromLibrary"), () => openChatSourcePicker(root, model));
        add.id = "chat-add-sources"; add.disabled = model.busy || !!model.pending || model.preparingSource; sourceTools.append(add); }
      if (model.source) {
        sourceTools.append(el("span", model.source.files.map(file => file.path).join(", "), "chat-source-selection"));
        const remove = button(t("chat.removeSources"), () => model.removeSources()); remove.disabled = model.busy || !!model.pending || model.preparingSource; sourceTools.append(remove);
      }
    }
    const send = form?.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (send) { send.disabled = model.busy || !!model.pending || !model.canSend; send.textContent = model.busy ? t("chat.sending") : t("chat.send"); }
    const stop = root.querySelector<HTMLButtonElement>("#messenger-stop");
    // Relabelled, never re-texted: Stop is an icon, and writing a word into it replaced the drawing.
    if (stop) { stop.hidden = !model.activeJob; stop.disabled = model.busy || model.activeJob?.state === "cancelling"; labelIcon(stop, model.activeJob?.state === "cancelling" ? t("chat.stopping") : t("chat.stop")); }
    // The shared chat cannot be held between steps; that is the daemon's run, not this one.
    const pause = root.querySelector<HTMLButtonElement>("#messenger-pause"); if (pause) pause.hidden = true;
    const fresh = root.querySelector<HTMLButtonElement>("#conversation-new"); if (fresh) fresh.disabled = model.busy;
  }
  return {
    model, enabled: () => model.enabled,
    setConnection(gateway: ChatTransport | null, policy: WorkspacePolicy | null) { headerKey = messagesKey = listKey = participantKey = ""; edit = null;
      root.querySelector<HTMLDialogElement>("#chat-source-picker")?.close(); root.querySelector("#durable-chat-source-tools")?.remove();
      model.connect(gateway, policy); if (!model.enabled) root.querySelector("#messenger-stream")?.classList.remove("durable-chat-stream"); },
    renderList, renderMessages, candidates: () => model.candidates(),
    newChat() { closeHistory(); headerKey = participantKey = ""; model.newChat(); },
    search(query: string) { model.query = query; renderList(); },
    send: (text: string, attachments: boolean) => model.send(text, attachments),
    stop() { if (model.activeJob) void model.control(model.activeJob.message, "stop"); },
    setVisible: (visible: boolean) => model.setVisible(visible),
  };
}
