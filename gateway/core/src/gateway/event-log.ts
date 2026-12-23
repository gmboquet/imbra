import { randomUUID } from "node:crypto";
import { access, open, readFile, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname, join } from "node:path";
import { CLIENT_PROTOCOL_VERSION, decodeEvent, type ArtifactRef, type EventEnvelope,
  type EventPage, type Extensions, type JsonObject } from "../contracts/index.js";
import { DirectoryLockBusy, withDirectoryLock } from "./directory-lock.js";

export class EventLogError extends Error {
  constructor(message: string, readonly code = "invalid_request", readonly status = 400,
    readonly recoveryAction = "none", readonly diagnostics: Record<string, unknown> = {}) { super(message); }
}

export interface AppendInput {
  eventType: string; subjectId: string; subjectRevision: number; payload: JsonObject;
  artifacts?: ArtifactRef[]; causationId?: string | null; correlationId?: string | null; extensions?: Extensions;
}
export type EventHistoryHealth = {
  state: "ready" | "degraded" | "unchecked"; code: string | null; message: string;
  recovery_action: string; cursor_epoch: string | null;
}

export class EventLog {
  readonly streamId: string;
  private readonly path: string;
  private readonly recoveryPath: string;
  private events: EventEnvelope[] = [];
  private ids = new Set<string>();
  private bytes = 0;
  private identity = "";
  private changed = "";
  private epoch: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(root: string, streamId: string) {
    this.streamId = streamId;
    this.path = join(root, "events.jsonl");
    this.recoveryPath = join(root, "event-recovery.json");
  }

  cursorFor(sequence: number): string {
    return `${this.streamId}:${this.epoch === null ? "" : `${this.epoch}:`}${sequence}`;
  }

  private corrupt(message: string, details: Record<string, unknown> = {}): EventLogError {
    return new EventLogError("Event history needs repair before new work can be saved.",
      "event_history_corrupt", 503, "repair_history", { message, ...details });
  }

  private async refresh(): Promise<void> {
    let recovery: { state?: string; cursor_epoch?: string } | null = null;
    try { recovery = JSON.parse(await readFile(this.recoveryPath, "utf8")); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw this.corrupt("The recovery receipt is unreadable.");
    }
    if (recovery !== null && (recovery.state !== "complete" || typeof recovery.cursor_epoch !== "string" ||
      !/^[a-zA-Z0-9-]+$/.test(recovery.cursor_epoch))) throw this.corrupt("Event recovery is incomplete.");
    const epoch = recovery?.cursor_epoch ?? null;
    if (this.identity && epoch !== this.epoch) throw this.corrupt("Event recovery changed while this process was running; restart the gateway.");
    this.epoch = epoch;
    const info = await stat(this.path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" && this.bytes === 0) return null;
      throw error;
    });
    if (info === null) return;
    const identity = `${info.dev}:${info.ino}`;
    const changed = `${info.mtimeMs}:${info.ctimeMs}`;
    if (identity === this.identity && info.size === this.bytes && changed === this.changed) return;

    const incremental = identity === this.identity && info.size > this.bytes;
    const offset = incremental ? this.bytes : 0;
    const handle = await open(this.path, "r");
    let raw: Buffer;
    try {
      raw = Buffer.alloc(info.size - offset);
      let read = 0;
      while (read < raw.length) {
        const chunk = await handle.read(raw, read, raw.length - read, offset + read);
        if (chunk.bytesRead === 0) throw this.corrupt("Event history changed during a read.");
        read += chunk.bytesRead;
      }
    } finally { await handle.close(); }
    if (raw.length && raw[raw.length - 1] !== 10) throw this.corrupt("The last event is incomplete; no automatic truncation was performed.");
    let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(raw); }
    catch { throw this.corrupt("Invalid UTF-8 in event history."); }
    const rows = text.split("\n"); rows.pop();
    const added: EventEnvelope[] = [];
    const ids = incremental ? new Set(this.ids) : new Set<string>();
    const base = incremental ? this.events.length : 0;
    for (const line of rows) {
      const number = base + added.length;
      let event: EventEnvelope;
      try { event = decodeEvent(JSON.parse(line)); }
      catch { throw this.corrupt("An event is malformed.", { line: number + 1 }); }
      if (event.stream_id !== this.streamId) throw this.corrupt("A foreign stream occurs in event history.", { line: number + 1 });
      if (event.sequence !== number) throw this.corrupt("Event sequences are not contiguous.", { line: number + 1, expected_sequence: number, observed_sequence: event.sequence });
      if (ids.has(event.event_id)) throw this.corrupt("An event identity is duplicated.", { line: number + 1 });
      ids.add(event.event_id); added.push(event);
    }
    this.events = incremental ? this.events.concat(added) : added;
    this.ids = ids; this.bytes = info.size; this.identity = identity; this.changed = changed;
  }

  private run<T>(action: () => Promise<T>): Promise<T> {
    const result = this.queue.then(() => withDirectoryLock(`${this.path}.lock`, async () => {
      try { await this.refresh(); return await action(); }
      catch (error) {
        if (error instanceof EventLogError) throw error;
        throw new EventLogError("Event history is unavailable. Keep your draft and retry after storage is available.",
          "event_history_unavailable", 503, "retry", { cause: (error as NodeJS.ErrnoException).code ?? "io_error" });
      }
    })).catch((error: unknown) => {
      if (error instanceof DirectoryLockBusy) throw new EventLogError(error.message, "event_history_busy", 503, "retry");
      if (error instanceof EventLogError) throw error;
      throw new EventLogError("Event history is unavailable. Keep your draft and retry after storage is available.",
        "event_history_unavailable", 503, "retry", { cause: (error as NodeJS.ErrnoException).code ?? "io_error" });
    });
    this.queue = result.catch(() => undefined);
    return result;
  }

  async check(): Promise<EventHistoryHealth> {
    return this.run(async () => {
      await access(dirname(this.path), constants.W_OK);
      if (this.identity) await access(this.path, constants.W_OK);
      return { state: "ready", code: null, message: "Event history passed integrity and write-access checks.", recovery_action: "none", cursor_epoch: this.epoch };
    });
  }

  async append(input: AppendInput): Promise<EventEnvelope> {

    const draft: EventEnvelope = {
      schema_version: CLIENT_PROTOCOL_VERSION, event_id: randomUUID(), stream_id: this.streamId,
      sequence: 0, event_type: input.eventType, subject_id: input.subjectId,
      subject_revision: input.subjectRevision, occurred_at: new Date().toISOString(), payload: input.payload,
      artifacts: input.artifacts ?? [], causation_id: input.causationId ?? null,
      correlation_id: input.correlationId ?? null, extensions: input.extensions ?? {},
    };
    decodeEvent(draft);
    return this.run(async () => {
      const event = { ...draft, sequence: this.events.length };
      const row = Buffer.from(`${JSON.stringify(event)}\n`);
      const handle = await open(this.path, "a", 0o600);
      try { await handle.writeFile(row); await handle.sync(); }
      finally { await handle.close(); }
      const info = await stat(this.path);
      this.events.push(event); this.ids.add(event.event_id); this.bytes += row.length;
      this.identity = `${info.dev}:${info.ino}`; this.changed = `${info.mtimeMs}:${info.ctimeMs}`;
      return structuredClone(event);
    });
  }

  private parseCursor(cursor: string): number {
    const prefix = `${this.streamId}:${this.epoch === null ? "" : `${this.epoch}:`}`;
    if (!cursor.startsWith(prefix)) {
      if (this.epoch !== null && cursor.startsWith(`${this.streamId}:`)) {
        throw new EventLogError("History was repaired. Reload events from the beginning while retaining conversations and deduplicating event IDs.",
          "event_cursor_reset_required", 409, "replay_events", { cursor_epoch: this.epoch, restart_cursor: null });
      }
      throw new EventLogError("The event cursor belongs to a different history.");
    }
    const raw = cursor.slice(prefix.length);
    if (!/^(?:-1|0|[1-9][0-9]*)$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new EventLogError("The event cursor is not a valid position.");
    const sequence = Number(raw);
    if (sequence >= this.events.length) throw new EventLogError("The event cursor is ahead of this history.");
    return sequence;
  }

  private size(pageSize: number): void {
    if (!Number.isInteger(pageSize) || pageSize < 1) throw new EventLogError("pageSize must be a positive integer.");
  }

  private slice(cursor: string | null, pageSize: number): EventPage {
    const start = cursor === null ? 0 : this.parseCursor(cursor) + 1;
    const events = this.events.slice(start, start + pageSize);
    return structuredClone({ schema_version: CLIENT_PROTOCOL_VERSION, events,
      next_cursor: events.length ? this.cursorFor(events[events.length - 1]!.sequence) : cursor ?? this.cursorFor(-1),
      has_more: events.length === pageSize });
  }

  async page(cursor: string | null, pageSize = 50): Promise<EventPage> {
    this.size(pageSize); return this.run(async () => this.slice(cursor, pageSize));
  }

  async eventsForLastSubject(prefix: string, limit = 100_000, anchorEventType?: string): Promise<EventEnvelope[]> {
    return this.run(async () => {
      const subject = this.events.findLast((event) => event.subject_id.startsWith(prefix) &&
        (anchorEventType === undefined || event.event_type === anchorEventType))?.subject_id;
      return structuredClone(subject === undefined ? [] : this.events.filter(event => event.subject_id === subject).slice(-limit));
    });
  }

  async eventsForSubjects(subjects: readonly string[], limit = 100_000): Promise<EventEnvelope[]> {
    const selected = new Set(subjects);
    return this.run(async () => structuredClone(this.events.filter(event => selected.has(event.subject_id)).slice(-limit)));
  }

  async submissionForKey(key: string): Promise<EventEnvelope | undefined> {
    return this.run(async () => structuredClone(this.events.findLast(event =>
      event.event_type === "problem.submitted" && event.payload["idempotency_key"] === key)));
  }

  async tipCursor(): Promise<string> { return this.run(async () => this.cursorFor(this.events.length - 1)); }

  async recentPage(pageSize = 50): Promise<EventPage> {
    this.size(pageSize);
    return this.run(async () => {
      const start = Math.max(0, this.events.length - pageSize);
      return { ...this.slice(start === 0 ? null : this.cursorFor(start - 1), pageSize), has_more: false };
    });
  }
}
