import { GatewayError } from "./gateway.js";

export interface ServerSentEvent {
  event: string;
  data: string;
  id: string | null;
  retry: number | null;
}

export interface SSELimits {
  maxBufferedBytes: number;
  maxEventBytes: number;
}

const DEFAULT_LIMITS: SSELimits = {
  maxBufferedBytes: 256 * 1024,
  maxEventBytes: 128 * 1024,
};

export class SSEParseError extends Error {}
export class EventStreamError extends Error {}

export interface EventStreamConnection {
  chunks: AsyncIterable<string | Uint8Array>;
  close(): void;
}

export interface EventStreamOptions {
  open(cursor: string | null, signal: AbortSignal): Promise<EventStreamConnection>;
  projection: EventProjection;
  signal: AbortSignal;
  onEvents(events: readonly EventEnvelope[]): void | Promise<void>;
  maxReconnects?: number;
  wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}

/** Incremental, bounded parser for the SSE wire format. */
export class SSEParser {
  private buffer = "";
  private pendingCarriageReturn = false;
  private readonly limits: SSELimits;

  constructor(limits: Partial<SSELimits> = {}) {
    this.limits = { ...DEFAULT_LIMITS, ...limits };
    if (
      !Number.isSafeInteger(this.limits.maxBufferedBytes) ||
      !Number.isSafeInteger(this.limits.maxEventBytes) ||
      this.limits.maxBufferedBytes <= 0 ||
      this.limits.maxEventBytes <= 0 ||
      this.limits.maxEventBytes > this.limits.maxBufferedBytes
    ) {
      throw new SSEParseError("SSE limits must be positive integers within the buffer bound");
    }
  }

  feed(chunk: string): ServerSentEvent[] {
    let input = chunk;
    if (this.pendingCarriageReturn) {
      input = `\r${input}`;
      this.pendingCarriageReturn = false;
    }
    if (input.endsWith("\r")) {
      input = input.slice(0, -1);
      this.pendingCarriageReturn = true;
    }
    this.buffer += input.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
    if (new TextEncoder().encode(this.buffer).byteLength > this.limits.maxBufferedBytes) {
      throw new SSEParseError("SSE buffer limit exceeded");
    }
    const events: ServerSentEvent[] = [];
    let boundary;
    while ((boundary = this.buffer.indexOf("\n\n")) >= 0) {
      const frame = this.buffer.slice(0, boundary);
      this.buffer = this.buffer.slice(boundary + 2);
      const parsed = this.parseFrame(frame);
      if (parsed) events.push(parsed);
    }
    return events;
  }

  finish(): ServerSentEvent[] {
    if (this.pendingCarriageReturn) {
      this.buffer += "\n";
      this.pendingCarriageReturn = false;
    }
    if (!this.buffer) return [];
    const frame = this.buffer;
    this.buffer = "";
    const parsed = this.parseFrame(frame);
    return parsed ? [parsed] : [];
  }

  private parseFrame(frame: string): ServerSentEvent | null {
    if (new TextEncoder().encode(frame).byteLength > this.limits.maxEventBytes) {
      throw new SSEParseError("SSE event limit exceeded");
    }
    let event = "message";
    let id: string | null = null;
    let retry: number | null = null;
    const data: string[] = [];
    for (const line of frame.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      const separator = line.indexOf(":");
      const field = separator < 0 ? line : line.slice(0, separator);
      let value = separator < 0 ? "" : line.slice(separator + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "data") data.push(value);
      else if (field === "event") event = value || "message";
      else if (field === "id") {
        if (value.includes("\0")) throw new SSEParseError("SSE id contains a null byte");
        id = value;
      } else if (field === "retry") {
        if (!/^\d+$/.test(value)) throw new SSEParseError("SSE retry must be an integer");
        retry = Number(value);
        if (!Number.isSafeInteger(retry)) throw new SSEParseError("SSE retry is too large");
      }
    }
    if (data.length === 0) return null;
    return { event, data: data.join("\n"), id, retry };
  }
}

export function boundedReconnectDelay(
  attempt: number,
  { baseMilliseconds = 250, maxMilliseconds = 10_000 }: {
    baseMilliseconds?: number;
    maxMilliseconds?: number;
  } = {},
): number {
  if (!Number.isSafeInteger(attempt) || attempt < 0) {
    throw new RangeError("reconnect attempt must be a non-negative safe integer");
  }
  if (
    !Number.isSafeInteger(baseMilliseconds) ||
    !Number.isSafeInteger(maxMilliseconds) ||
    baseMilliseconds <= 0 ||
    maxMilliseconds < baseMilliseconds
  ) {
    throw new RangeError("reconnect delays must be positive integers with max at least base");
  }
  return Math.min(maxMilliseconds, baseMilliseconds * 2 ** Math.min(attempt, 20));
}

const defaultWait = (milliseconds: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, milliseconds);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    }, { once: true });
  });

const applyFrames = async (
  frames: readonly ServerSentEvent[],
  projection: EventProjection,
  onEvents: EventStreamOptions["onEvents"],
): Promise<number> => {
  let applied = 0;
  for (const frame of frames) {
    if (!frame.id) throw new EventStreamError("typed SSE events require a resumable id");
    let raw: unknown;
    try {
      raw = parseCanonicalJson(frame.data, "SSE event data");
    } catch {
      throw new EventStreamError("SSE event data must be JSON");
    }
    const event = decodeEvent(raw);
    const admitted = projection.apply({
      schema_version: "1.0.0",
      events: [event],
      next_cursor: frame.id,
      has_more: false,
    });
    if (admitted.length) await onEvents(admitted);
    applied += 1;
  }
  return applied;
};

/** Follow a typed live stream with bounded cursor reconnection and explicit abort. */
export async function followEventStream({
  open,
  projection,
  signal,
  onEvents,
  maxReconnects = 10,
  wait = defaultWait,
}: EventStreamOptions): Promise<ReplaySnapshot> {
  if (!Number.isSafeInteger(maxReconnects) || maxReconnects < 0) {
    throw new EventStreamError("maxReconnects must be a non-negative safe integer");
  }
  const decoder = new TextDecoder();
  /*
   * Consecutive failures, not reconnections.
   *
   * This counted every reconnection and never reset, so a page left open across `maxReconnects`
   * daemon restarts died with "closed before completion" — each connection having opened cleanly and
   * delivered its events. That is the ordinary life of a workbench somebody leaves open, and the
   * delay grows with the same counter, so reconnections also slowed toward the ten-second ceiling
   * while the server was healthy throughout.
   *
   * Reset on a connection that actually delivered something, not merely on one that opened: a server
   * that accepts a socket and closes it immediately is exactly the runaway this budget exists to
   * stop, and resetting on `open` alone would let it loop forever.
   */
  let attempt = 0;
  for (;;) {
    if (signal.aborted) return projection.snapshot();
    let connection: EventStreamConnection;
    try {
      connection = await open(projection.cursor, signal);
    } catch (error) {
      if (signal.aborted) return projection.snapshot();
      if (error instanceof GatewayError && error.status === 409 && error.code === "event_cursor_reset_required" && projection.cursor !== null) {
        // Sequence numbers may change after an audited repair. Keep the consumer's event-id map
        // and conversations, but replay into new sequence-validation bookkeeping from null.
        projection = projection.forCursorReplay();
        continue;
      }
      if (attempt >= maxReconnects) {
        throw new EventStreamError(`event stream could not reconnect: ${String(error)}`);
      }
      await wait(boundedReconnectDelay(attempt), signal);
      attempt += 1;
      continue;
    }
    const parser = new SSEParser();
    let delivered = 0;
    try {
      for await (const chunk of connection.chunks) {
        if (signal.aborted) return projection.snapshot();
        const text = typeof chunk === "string"
          ? chunk
          : decoder.decode(chunk, { stream: true });
        delivered += await applyFrames(parser.feed(text), projection, onEvents);
      }
      delivered += await applyFrames(parser.finish(), projection, onEvents);
    } catch (error) {
      if (
        error instanceof ContractDecodeError ||
        error instanceof SSEParseError ||
        error instanceof EventReplayError ||
        error instanceof EventStreamError
      ) {
        throw error;
      }
      if (signal.aborted) return projection.snapshot();
      if (attempt >= maxReconnects) {
        throw new EventStreamError(`event stream failed after reconnect: ${String(error)}`);
      }
    } finally {
      connection.close();
    }
    if (signal.aborted) return projection.snapshot();
    // A connection that delivered events did its job; the budget is for a server that cannot.
    if (delivered > 0) attempt = 0;
    else if (attempt >= maxReconnects) {
      throw new EventStreamError("event stream closed before completion");
    }
    await wait(boundedReconnectDelay(attempt), signal);
    if (delivered === 0) attempt += 1;
  }
}
import {
  ContractDecodeError,
  decodeEvent,
  parseCanonicalJson,
  type EventEnvelope,
} from "@imbra/client-contracts";
import {
  EventProjection,
  EventReplayError,
  type ReplaySnapshot,
} from "./event-replay.js";
