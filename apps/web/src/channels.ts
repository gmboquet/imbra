/**
 * Conversations bridged to a messaging service.
 *
 * The one surface in this app about something that talks to somebody else's server. A bridge needs a
 * token and a binding, both deliberate — so it is a thing the person chose, and R9 allows it. What it
 * did not have was any way to see it was on, or to turn it off: `revokedAt` was in the binding shape
 * with nothing setting it, so withdrawing consent meant editing a file.
 *
 * Rendered beside devices because it is the same question. A paired device and a bridged conversation
 * are both "something that is not sitting at this machine can reach it", and a reader deciding whether
 * they are comfortable wants them in one place.
 */

import { t } from "./i18n.js";
export interface Channel {
  channel: string;
  conversationId: string;
  principal: string;
  /** What this conversation may make the machine do. The only question worth asking about it. */
  effects: string[];
  senders: number;
  requiresMention: boolean;
  revokedAt: string | null;
}

export function readChannels(raw: unknown): Channel[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    const row = entry as Record<string, unknown>;
    if (typeof row["channel"] !== "string" || typeof row["conversation_id"] !== "string") return [];
    return [{
      channel: row["channel"],
      conversationId: row["conversation_id"],
      principal: typeof row["principal"] === "string" ? row["principal"] : "unknown",
      effects: Array.isArray(row["effects"]) ? (row["effects"] as unknown[]).filter((e): e is string => typeof e === "string") : [],
      senders: typeof row["senders"] === "number" ? row["senders"] : 0,
      requiresMention: row["requires_mention"] === true,
      revokedAt: typeof row["revoked_at"] === "string" ? row["revoked_at"] : null,
    }];
  });
}

/**
 * What the section says before anybody opens it.
 *
 * The count of *open* ones, because a closed bridge is history and an open one is a fact about this
 * machine right now.
 */
export function channelSummary(channels: readonly Channel[]): string {
  const open = channels.filter((c) => c.revokedAt === null).length;
  if (channels.length === 0) {
    return t("settings.noConversationIsBridgedTo");
  }
  return open === 0
    ? (channels.length === 1 ? (channels.length === 1 ? t("settings.noConversationIsBridgedNow", { length: channels.length }) : t("settings.noConversationIsBridgedNow2", { length: channels.length })) : (channels.length === 1 ? t("settings.noConversationIsBridgedNow3", { length: channels.length }) : t("settings.noConversationIsBridgedNow4", { length: channels.length })))
    : (open === 1 ? t("settings.conversationCanReachThisMachine", { open }) : t("settings.conversationsCanReachThisMachine", { open }));
}

export function renderChannels(container: HTMLElement, channels: readonly Channel[]): void {
  container.replaceChildren();
  const heading = document.createElement("h3");
  heading.textContent = t("settings.conversationsThatCanReachThis");
  container.append(heading);

  const summary = document.createElement("p");
  summary.className = "muted";
  summary.textContent = channelSummary(channels);
  container.append(summary);
  if (channels.length === 0) return;

  const list = document.createElement("ul");
  list.className = "admin-devices";
  list.setAttribute("aria-label", t("settings.bridgedConversations"));
  for (const channel of channels) {
    const row = document.createElement("li");
    row.dataset.channel = `${channel.channel}:${channel.conversationId}`;

    const name = document.createElement("strong");
    name.textContent = `${channel.channel} · ${channel.conversationId}`;
    const detail = document.createElement("span");
    detail.className = "muted";
    // What it may do, said plainly. A conversation that can only read is a different proposition from
    // one that can write, and the difference is the whole of what somebody is consenting to.
    const may = channel.effects.length > 0 ? channel.effects.join(", ") : t("settings.nothingDeclared");
    const who = channel.senders === 0 ? t("settings.anyoneInIt") : (channel.senders === 1 ? t("settings.namedSender", { senders: channel.senders }) : t("settings.namedSenders", { senders: channel.senders }));
    detail.textContent = channel.revokedAt === null
      ? (channel.requiresMention ? t("settings.actingAsMayAndMust", { principal: channel.principal, may, who }) : t("settings.actingAsMay", { principal: channel.principal, may, who }))
      : t("settings.closedItActedAsAnd", { revokedAt: channel.revokedAt, principal: channel.principal, may });
    row.append(name, detail);

    if (channel.revokedAt === null) {
      const revoke = document.createElement("button");
      revoke.type = "button";
      revoke.className = "secondary";
      revoke.dataset.revokeChannel = `${channel.channel}:${channel.conversationId}`;
      revoke.textContent = t("settings.close");
      revoke.setAttribute("aria-label", t("settings.closeOn", { conversationId: channel.conversationId, channel: channel.channel }));
      row.append(revoke);
    }
    list.append(row);
  }
  container.append(list);
}
