import {
  admit,
  approvalPrompt,
  framed,
  parseDecision,
  type Channel,
  type ChannelBinding,
  type InboundMessage,
} from "../agent/channel.js";

export interface PollingChannel extends Channel {
  poll(offset?: number): Promise<{ messages: InboundMessage[]; nextOffset: number }>;
}

export interface BridgeOptions {
  channel: PollingChannel;

  bindings: () => Promise<readonly ChannelBinding[]>;

  handle: (message: InboundMessage, binding: ChannelBinding) => Promise<string>;

  botNames?: readonly string[];

  decide?: (approvalId: string, granted: boolean) => Promise<boolean>;

  onApprovalNeeded?: (notify: (approval: { approvalId: string; summary: string; conversationId: string }) => void) => void;
  report?: (event: BridgeEvent) => void;

  wait?: (ms: number) => Promise<void>;
}

export type BridgeEvent =
  | { type: "channel_message"; conversationId: string; admitted: true }

  | { type: "channel_refused"; conversationId: string; because: string; silent: boolean }
  | { type: "channel_error"; because: string };

export const BACKOFF_MS = [1_000, 2_000, 5_000, 15_000, 30_000];

export interface ChannelBridge {

  cycle(): Promise<number>;
  start(): void;
  stop(): void;
}

export function createChannelBridge(options: BridgeOptions): ChannelBridge {
  const wait = options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let offset: number | undefined;
  let running = false;
  let live = false;

  let consecutiveFailures = 0;

  const handled = new Set<string>();

  options.onApprovalNeeded?.((approval) => {
    void options.channel
      .send({
        address: { channel: options.channel.id, conversationId: approval.conversationId, senderId: "" },
        text: approvalPrompt(approval.summary, approval.approvalId).text,
        approval: { approvalId: approval.approvalId, summary: approval.summary },
      })
      .catch((error: unknown) => {
        options.report?.({
          type: "channel_error",
          because: `approval request undelivered: ${error instanceof Error ? error.message : String(error)}`,
        });
      });
  });

  const cycle = async (): Promise<number> => {
    if (running) return 0;
    running = true;
    let answered = 0;
    try {
      const { messages, nextOffset } = await options.channel.poll(offset);
      offset = nextOffset;
      const bindings = await options.bindings();
      for (const message of messages) {
        if (handled.has(message.messageId)) continue;
        handled.add(message.messageId);

        const preVerdict = admit(message, bindings, options.botNames ?? []);
        if (preVerdict.admit) {
          const decision = parseDecision(preVerdict.text);
          if (decision && options.decide) {
            const wasOpen = await options.decide(decision.approvalId, decision.granted).catch(() => false);
            await options.channel
              .send({
                address: message.address,
                text: wasOpen
                  ? `${decision.granted ? "Approved" : "Denied"} ${decision.approvalId}.`
                  : `Nothing is waiting on ${decision.approvalId}. It may have already timed out.`,
              })
              .catch(() => undefined);
            answered += 1;
            continue;
          }
        }
        const verdict = preVerdict;
        if (!verdict.admit) {
          options.report?.({
            type: "channel_refused",
            conversationId: message.address.conversationId,
            because: verdict.because,
            silent: verdict.silent,
          });

          continue;
        }
        options.report?.({ type: "channel_message", conversationId: message.address.conversationId, admitted: true });
        let reply: string;
        try {
          reply = await options.handle(message, verdict.binding);
        } catch (error) {

          reply = "That could not be run.";
          options.report?.({
            type: "channel_error",
            because: error instanceof Error ? error.message : String(error),
          });
        }
        await options.channel
          .send({ address: message.address, text: framed(message, reply) })
          .catch((error: unknown) => {
            options.report?.({
              type: "channel_error",
              because: `reply undelivered: ${error instanceof Error ? error.message : String(error)}`,
            });
          });
        answered += 1;
      }
    } catch (error) {

      options.report?.({
        type: "channel_error",
        because: error instanceof Error ? error.message : String(error),
      });
      consecutiveFailures += 1;
      running = false;
      return answered;
    } finally {
      running = false;
    }
    consecutiveFailures = 0;
    return answered;
  };

  return {
    cycle,
    start(): void {
      if (live) return;
      live = true;

      const loop = async (): Promise<void> => {
        while (live) {
          await cycle();

          if (consecutiveFailures > 0) {
            const ms = BACKOFF_MS[Math.min(consecutiveFailures - 1, BACKOFF_MS.length - 1)] ?? 30_000;
            await wait(ms);
          }
        }
      };
      void loop();
    },
    stop(): void {
      live = false;
    },
  };
}
