import { decodeEventPage } from "@imbra/client-contracts";
import type { EventEnvelope, EventPage } from "@imbra/client-contracts";
import type { ClientGateway } from "./gateway.js";

export class EventReplayError extends Error {}

export interface ReplaySnapshot {
  cursor: string | null;
  events: readonly EventEnvelope[];
}

/** A stream that skipped sequences: what was expected, and what arrived instead. */
export interface SequenceGap {
  streamID: string;
  expected: number;
  received: number;
}

export interface ProjectionOptions {
  /** Historical reads retain records across mutable subject restarts; live projections validate by default. */
  validateSubjectRevisions?: boolean;
  /**
   * How many events to keep, oldest dropped first. Unbounded when omitted.
   *
   * A projection that follows a live stream for as long as a page is open cannot keep everything: the
   * app's own view of it holds the last few hundred. Once an event has been dropped its identity is
   * gone too, so a re-delivery of it is recognised by its sequence instead — at or behind where its
   * stream already is.
   */
  retain?: number;
  /**
   * Called when a stream skips sequences, which then continues from what arrived.
   *
   * Without it a gap is refused, which is right for a replay that must be complete. A live follower is
   * the other case: the daemon's window can roll past events while a connection is down, and refusing
   * the next page killed the stream for the rest of the session without a word, while the poll kept
   * the page up to date and hid that it had happened. Given this, the follower keeps following and
   * whoever supplied it can re-read what was missed.
   */
  onGap?: (gap: SequenceGap) => void;
}

/** Deterministic projection of immutable, ordered gateway events. */
export class EventProjection {
  private readonly eventsByID = new Map<string, EventEnvelope>();
  private readonly lastSequence = new Map<string, number>();
  private readonly subjectRevision = new Map<string, number>();
  private ordered: EventEnvelope[] = [];
  private readonly options: ProjectionOptions;
  cursor: string | null;

  constructor(cursor: string | null = null, options: ProjectionOptions = {}) {
    this.cursor = cursor;
    this.options = options;
  }

  /** Start sequence validation in the repaired namespace; callers keep their durable UI records. */
  forCursorReplay(): EventProjection { return new EventProjection(null, this.options); }

  apply(rawPage: unknown): readonly EventEnvelope[] {
    const page = decodeEventPage(rawPage);
    const admitted: EventEnvelope[] = [];
    /*
     * Staged as changes over what is held, not as copies of it.
     *
     * The page is still all-or-nothing — a malformed event leaves nothing behind — but copying the
     * three maps for every page made each event cost as much as every event before it: a live stream
     * applies one event per page, and at 30,000 events that was 2 ms apiece and rising.
     */
    const stagedEvents = new Map<string, EventEnvelope>();
    const stagedSequences = new Map<string, number>();
    const stagedRevisions = new Map<string, number>();
    const gaps: SequenceGap[] = [];
    const bounded = this.options.retain !== undefined;
    for (const event of page.events) {
      const duplicate = stagedEvents.get(event.event_id) ?? this.eventsByID.get(event.event_id);
      if (duplicate) {
        if (JSON.stringify(duplicate) !== JSON.stringify(event)) {
          throw new EventReplayError(`event identity collision: ${event.event_id}`);
        }
        continue;
      }
      const previousSequence = stagedSequences.get(event.stream_id) ?? this.lastSequence.get(event.stream_id);
      if (previousSequence !== undefined && event.sequence !== previousSequence + 1) {
        // An event this projection has already let go of, delivered again.
        if (bounded && event.sequence <= previousSequence) continue;
        if (this.options.onGap === undefined || event.sequence <= previousSequence) {
          throw new EventReplayError(
            `stream ${event.stream_id} expected sequence ${previousSequence + 1}, got ${event.sequence}`,
          );
        }
        gaps.push({ streamID: event.stream_id, expected: previousSequence + 1, received: event.sequence });
      }
      const previousRevision = stagedRevisions.get(event.subject_id) ?? this.subjectRevision.get(event.subject_id);
      if (this.options.validateSubjectRevisions !== false && previousRevision !== undefined && event.subject_revision < previousRevision) {
        throw new EventReplayError(
          `subject ${event.subject_id} regressed from revision ${previousRevision} to ${event.subject_revision}`,
        );
      }
      stagedEvents.set(event.event_id, event);
      stagedSequences.set(event.stream_id, event.sequence);
      if (this.options.validateSubjectRevisions !== false) stagedRevisions.set(event.subject_id, event.subject_revision);
      admitted.push(event);
    }
    if (page.next_cursor === this.cursor && (page.events.length > 0 || page.has_more)) {
      throw new EventReplayError("gateway returned a non-advancing event cursor");
    }
    stagedEvents.forEach((event, eventID) => this.eventsByID.set(eventID, event));
    stagedSequences.forEach((sequence, streamID) => this.lastSequence.set(streamID, sequence));
    stagedRevisions.forEach((revision, subjectID) => this.subjectRevision.set(subjectID, revision));
    this.ordered.push(...admitted);
    if (bounded && this.ordered.length > this.options.retain!) {
      const dropped = this.ordered.splice(0, this.ordered.length - Math.max(0, this.options.retain!));
      for (const event of dropped) this.eventsByID.delete(event.event_id);
    }
    this.cursor = page.next_cursor;
    for (const gap of gaps) this.options.onGap?.(gap);
    return admitted;
  }

  snapshot(): ReplaySnapshot {
    return { cursor: this.cursor, events: [...this.ordered] };
  }
}

export async function replayAvailableEvents(
  gateway: ClientGateway,
  projection: EventProjection,
  { maxPages = 100 }: { maxPages?: number } = {},
): Promise<ReplaySnapshot> {
  if (!Number.isSafeInteger(maxPages) || maxPages <= 0) {
    throw new EventReplayError("maxPages must be a positive safe integer");
  }
  for (let pageNumber = 0; pageNumber < maxPages; pageNumber += 1) {
    const page: EventPage = await gateway.replayEvents(projection.cursor);
    projection.apply(page);
    if (!page.has_more) return projection.snapshot();
  }
  throw new EventReplayError(`event replay exceeded ${maxPages} pages`);
}
