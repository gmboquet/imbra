import type { Channel, InboundMessage, OutboundMessage } from "./channel.js";

export class TelegramError extends Error {}

interface TelegramUpdate {
  update_id: number;
  message?: {
    message_id: number;
    date: number;
    text?: string;
    chat: { id: number };
    from?: { id: number; username?: string };
  };
}

export interface TelegramOptions {

  token: string;

  fetchFn?: typeof fetch;

  pollSeconds?: number;
  apiBase?: string;
}

export function inboundFrom(update: TelegramUpdate, now: () => string = () => new Date().toISOString()): InboundMessage | null {
  const message = update.message;
  if (!message?.text || !message.from) return null;
  return {
    address: {
      channel: "telegram",
      conversationId: String(message.chat.id),
      senderId: String(message.from.id),
    },
    text: message.text,

    messageId: String(message.message_id),
    receivedAt: message.date ? new Date(message.date * 1000).toISOString() : now(),
  };
}

export function createTelegramChannel(options: TelegramOptions): Channel & {
  poll(offset?: number): Promise<{ messages: InboundMessage[]; nextOffset: number }>;
} {
  const fetchFn = options.fetchFn ?? fetch;
  const base = `${options.apiBase ?? "https://api.telegram.org"}/bot${options.token}`;
  const pollSeconds = options.pollSeconds ?? 25;

  async function call(method: string, body: Record<string, unknown>): Promise<unknown> {
    const response = await fetchFn(`${base}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {

      throw new TelegramError(`telegram ${method} failed: ${response.status}`);
    }
    const json = (await response.json()) as { ok?: boolean; result?: unknown; description?: string };
    if (json.ok !== true) throw new TelegramError(`telegram ${method} refused: ${json.description ?? "no reason given"}`);
    return json.result;
  }

  return {
    id: "telegram",

    async send(message: OutboundMessage): Promise<void> {
      await call("sendMessage", {
        chat_id: message.address.conversationId,
        text: message.text,

        disable_web_page_preview: true,
      });
    },

    async poll(offset = 0): Promise<{ messages: InboundMessage[]; nextOffset: number }> {
      const updates = (await call("getUpdates", {
        ...(offset > 0 ? { offset } : {}),
        timeout: pollSeconds,
        allowed_updates: ["message"],
      })) as TelegramUpdate[];

      const messages: InboundMessage[] = [];
      let highest = offset;
      for (const update of updates) {
        highest = Math.max(highest, update.update_id);
        const inbound = inboundFrom(update);
        if (inbound) messages.push(inbound);
      }
      return { messages, nextOffset: updates.length > 0 ? highest + 1 : offset };
    },
  };
}
