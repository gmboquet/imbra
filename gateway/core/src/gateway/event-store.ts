import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";

export class EventError extends Error {}

export interface Meeting {
  meetingId: string;
  title: string | null;
  audioPath: string | null;

  startedAt: string | null;
  endedAt: string | null;

  speakers: string[];

  turns: number;
  recordedAt: string;
}

export interface ChannelMessageEvent {
  messageId: string;
  channel: string;
  conversationId: string;
  senderId: string;
  text: string;

  at: string;

  admitted: boolean;
  because: string | null;
}

interface Document {
  schema_version: "1.0.0";
  meetings: Meeting[];
  messages: ChannelMessageEvent[];
}

function empty(): Document {
  return { schema_version: "1.0.0", meetings: [], messages: [] };
}

export const KEEP_EVENTS = 5_000;

export class EventStore {
  private readonly path: string;

  constructor(cwd: string) {
    this.path = join(cwd, ".imbra-gateway", "events.json");
  }

  private async read(): Promise<Document> {
    try {
      const held = JSON.parse(await readFile(this.path, "utf8")) as Document;
      return {
        schema_version: "1.0.0",
        meetings: Array.isArray(held.meetings) ? held.meetings : [],
        messages: Array.isArray(held.messages) ? held.messages : [],
      };
    } catch {
      return empty();
    }
  }

  private async write(held: Document): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.path, `${JSON.stringify(held, null, 2)}\n`, "utf8");
  }

  async meetings(): Promise<Meeting[]> {
    return (await this.read()).meetings;
  }

  async messages(): Promise<ChannelMessageEvent[]> {
    return (await this.read()).messages;
  }

  async putMeeting(input: {
    audioPath: string | null;
    title?: string | null;
    startedAt?: string | null;
    endedAt?: string | null;
    speakers?: readonly string[];
    turns?: number;
  }, now = new Date()): Promise<Meeting> {
    const held = await this.read();
    const meetingId = input.audioPath === null
      ? `capture-${now.getTime().toString(36)}`
      : createHash("sha256").update(input.audioPath).digest("hex").slice(0, 16);
    const existing = held.meetings.find((m) => m.meetingId === meetingId);
    const made: Meeting = {
      meetingId,
      title: input.title ?? existing?.title ?? null,
      audioPath: input.audioPath,
      startedAt: input.startedAt ?? existing?.startedAt ?? null,
      endedAt: input.endedAt ?? existing?.endedAt ?? null,
      speakers: [...(input.speakers ?? existing?.speakers ?? [])],
      turns: input.turns ?? existing?.turns ?? 0,

      recordedAt: existing?.recordedAt ?? now.toISOString(),
    };
    held.meetings = existing
      ? held.meetings.map((m) => (m.meetingId === meetingId ? made : m))
      : [...held.meetings, made].slice(-KEEP_EVENTS);
    await this.write(held);
    return made;
  }

  async putMessage(input: {
    messageId: string;
    channel: string;
    conversationId: string;
    senderId: string;
    text: string;
    at?: string;
    admitted: boolean;
    because?: string | null;
  }, now = new Date()): Promise<ChannelMessageEvent> {
    const held = await this.read();

    const messageId = `${input.channel}:${input.messageId}`;
    if (held.messages.some((m) => m.messageId === messageId)) {
      return held.messages.find((m) => m.messageId === messageId) as ChannelMessageEvent;
    }
    const made: ChannelMessageEvent = {
      messageId,
      channel: input.channel,
      conversationId: input.conversationId,
      senderId: input.senderId,

      text: input.text.slice(0, 4_000),
      at: input.at ?? now.toISOString(),
      admitted: input.admitted,
      because: input.because ?? null,
    };
    held.messages = [...held.messages, made].slice(-KEEP_EVENTS);
    await this.write(held);
    return made;
  }
}
