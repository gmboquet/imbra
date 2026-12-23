import type { ArtifactRef, EventEnvelope } from "@imbra/client-contracts";

export interface ExecutionTimelineEntry {
  eventID: string;
  sequence: number;
  subjectID: string;
  revision: number;
  eventType: string;
  status: string | null;
  progress: number | null;
  diagnostic: string | null;
  artifacts: ArtifactRef[];
}

const safeText = (value: unknown, max = 2_000): string | null =>
  typeof value === "string" && value.trim()
    ? value
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "�")
        .trim()
        .slice(0, max)
    : null;

/** Extract only stable execution disclosure fields from a typed event. */
export function projectExecutionEvent(event: EventEnvelope): ExecutionTimelineEntry {
  const rawProgress = event.payload.progress;
  return {
    eventID: event.event_id,
    sequence: event.sequence,
    subjectID: event.subject_id,
    revision: event.subject_revision,
    eventType: event.event_type,
    status: safeText(event.payload.status, 100),
    progress:
      typeof rawProgress === "number" && Number.isFinite(rawProgress)
        ? Math.min(1, Math.max(0, rawProgress))
        : null,
    diagnostic:
      safeText(event.payload.diagnostic) ??
      safeText(event.payload.summary) ??
      safeText(event.payload.message),
    artifacts: structuredClone(event.artifacts).slice(0, 100),
  };
}

export function executionTimeline(events: readonly EventEnvelope[]): ExecutionTimelineEntry[] {
  const selected = events.slice(-1_000).map(projectExecutionEvent);
  selected.sort((left, right) => left.sequence - right.sequence);
  return selected;
}
