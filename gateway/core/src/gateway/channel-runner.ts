import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { defaultChannelAuthority, type ChannelBinding, type InboundMessage } from "../agent/channel.js";
import { createTelegramChannel } from "../agent/telegram.js";
import { createChannelBridge, type BridgeEvent, type ChannelBridge, type PollingChannel } from "./channel-bridge.js";

export class ChannelRunnerError extends Error {}

export const TOKEN_VARIABLES: Record<string, string> = {
  telegram: "IMBRA_GATEWAY_TELEGRAM_TOKEN",
};

export const CHANNEL_CATALOGUE: ReadonlyArray<{ channel: string; state: "ready" | "planned" | "unsupported"; because: string }> = [
  { channel: "telegram", state: "ready", because: "Long polling, no public URL needed." },
  { channel: "slack", state: "planned", because: "Socket Mode needs no public URL, which suits a daemon on your own machine. Not built yet." },
  { channel: "discord", state: "planned", because: "A gateway websocket. Not built yet." },
  { channel: "teams", state: "planned", because: "Needs a public endpoint and tenant consent, so it is materially harder than the others. Not built yet." },
  {
    channel: "imessage",
    state: "unsupported",
    because: "Apple provides no API for a third-party agent to read or send iMessage. This is not a gap that will be filled.",
  },
  {
    channel: "signal",
    state: "unsupported",
    because: "Signal has no supported bot or third-party client interface. This is not a gap that will be filled.",
  },
];

export interface ChannelRunnerOptions {
  cwd: string;

  answer: (message: InboundMessage, binding: ChannelBinding) => Promise<string>;
  env?: Record<string, string | undefined>;
  report?: (event: BridgeEvent) => void;

  makeChannel?: (kind: string, token: string) => PollingChannel;
}

export interface ChannelRunnerStatus {

  started: string[];

  idle: Array<{ channel: string; because: string }>;
  stop(): void;
}

export async function bindingsIn(cwd: string): Promise<ChannelBinding[]> {
  let raw: string;
  try {
    raw = await readFile(join(cwd, ".imbra-gateway", "channel-bindings.json"), "utf8");
  } catch {
    return [];
  }
  if (raw.trim() === "") return [];
  let rows: unknown;
  try {
    rows = JSON.parse(raw);
  } catch {

    return [];
  }
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((entry) => {
    const row = entry as Partial<ChannelBinding>;
    if (typeof row.channel !== "string" || typeof row.conversationId !== "string") return [];
    return [
      {
        channel: row.channel,
        conversationId: row.conversationId,
        senderIds: Array.isArray(row.senderIds) ? row.senderIds.filter((s): s is string => typeof s === "string") : [],
        principal: typeof row.principal === "string" ? row.principal : "channel-guest",

        authority: defaultChannelAuthority(typeof row.principal === "string" ? row.principal : "channel-guest"),
        requiresMention: row.requiresMention !== false,
        ...(typeof row.revokedAt === "string" ? { revokedAt: row.revokedAt } : {}),
      },
    ];
  });
}

function defaultChannel(kind: string, token: string): PollingChannel {
  if (kind === "telegram") return createTelegramChannel({ token });
  throw new ChannelRunnerError(`No adapter for ${kind}.`);
}

export async function startChannels(options: ChannelRunnerOptions): Promise<ChannelRunnerStatus> {
  const env = options.env ?? process.env;
  const make = options.makeChannel ?? defaultChannel;
  const all = await bindingsIn(options.cwd);
  const live = all.filter((b) => b.revokedAt === undefined);

  const started: string[] = [];
  const idle: Array<{ channel: string; because: string }> = [];
  const running: ChannelBridge[] = [];

  const kinds = new Set([...all.map((b) => b.channel), ...Object.keys(TOKEN_VARIABLES)]);
  for (const kind of [...kinds].sort()) {
    const mine = live.filter((b) => b.channel === kind);
    const variable = TOKEN_VARIABLES[kind];
    const token = variable === undefined ? "" : (env[variable] ?? "").trim();

    if (mine.length === 0) {

      if (all.some((b) => b.channel === kind)) {
        idle.push({ channel: kind, because: `Every ${kind} conversation here has been revoked.` });
      }
      continue;
    }
    if (variable === undefined) {
      idle.push({ channel: kind, because: `${mine.length} ${kind} conversation(s) are registered and there is no adapter for ${kind}.` });
      continue;
    }
    if (token === "") {
      idle.push({
        channel: kind,
        because: `${mine.length} ${kind} conversation(s) are registered but ${variable} is not set, so nothing is polling and no message will arrive.`,
      });
      continue;
    }

    let bridge: ChannelBridge;
    try {
      bridge = createChannelBridge({
        channel: make(kind, token),

        bindings: async () => (await bindingsIn(options.cwd)).filter((b) => b.channel === kind && b.revokedAt === undefined),
        handle: options.answer,
        ...(options.report ? { report: options.report } : {}),
      });
    } catch (error) {
      idle.push({ channel: kind, because: error instanceof Error ? error.message : `${kind} could not be started.` });
      continue;
    }
    bridge.start();
    running.push(bridge);
    started.push(kind);
  }

  return {
    started,
    idle,
    stop: () => {
      for (const bridge of running) bridge.stop();
    },
  };
}

export function describeChannels(status: ChannelRunnerStatus): string[] {
  return [
    ...status.started.map((c) => `${c} is connected; messages from registered conversations will be answered.`),
    ...status.idle.map((row) => `note: ${row.because}`),
  ];
}
