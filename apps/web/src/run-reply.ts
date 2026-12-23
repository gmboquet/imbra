import type { EventEnvelope } from "@imbra/client-contracts";
import { readResearchEvidence, type ResearchEvidence } from "./research-evidence.js";
import type { RunTurn } from "./run-turn.js";
import type { ContextReceipt } from "./context-view.js";

export interface RunEvidenceReview {
  status: "unreviewed";
  summary: string;
  checks: string[];
  scope: string;
}

/**
 * What a run said back, read from its own events.
 *
 * The research workbench was given the run's calls and nothing else, so a run that only replied showed
 * a scientific case template around nothing: "Recorded model · Not recorded" beside a reply the daemon
 * had attributed to a named model, and no reply at all. These are the facts that run published about
 * itself, and nothing here is inferred: a field the events do not state stays null.
 */
export interface RunReply {
  /** The run these events belong to, so a verdict on the reply can name it. */
  runId: string;
  /** The model the daemon ran, and the reason it gave, from `model_selected`. */
  model: string | null;
  because: string | null;
  /** The reply as completed, or as streamed when no completion was published. */
  text: string | null;
  /**
   * What the model wrote before its last tool call, parted from `text` where the daemon says the answer
   * begins (`worked_to`), as the chat folds it. The workbench printed "I'll pull the relevant pieces
   * together… Let me look." as the opening of the answer (2026-10-01).
   */
  working?: string;
  /** A picture the run returned. `href` is the artifact's address on the gateway. */
  picture: { href: string; label: string } | null;
  /** Why the run ended, when it did not simply answer: a refusal, a stop, a time limit. */
  ended: string | null;
  /** Run outcome from the gateway. A saved response can contain only pre-tool narration. */
  outcome?: string | null;
  /** Optional run-scoped records. Null means a published record could not be read. */
  evidenceBrief?: ResearchEvidence | null;
  evidenceReview?: RunEvidenceReview | null;
  /** What the person said of this reply, from `feedback.verdict`; null until they say. */
  verdict: { delivered: boolean; because: string } | null;
  /**
   * What the model was given, from `context_manifest`, as the chat shows it beside the question. For a
   * reply that called no tool it is the only record of where the answer came from.
   */
  context?: ContextReceipt;
}

/** The context a run's record from the daemon carries (`v1/research/runs/{id}`), when it carries one. */
export function recordedContext(document: unknown): ContextReceipt | undefined {
  const context = document && typeof document === "object" ? (document as { context?: unknown }).context : undefined;
  return context && typeof context === "object" && !Array.isArray(context) && Array.isArray((context as { included?: unknown }).included)
    ? { type: "snapshot", payload: context as Record<string, unknown> }
    : undefined;
}

const text = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);

export function runReply(
  events: readonly EventEnvelope[],
  runID: string,
  artifactHref: (artifactID: string) => string,
  recordedTurn?: RunTurn | null,
): RunReply | null {
  if (!runID) return null;
  const turn = recordedTurn?.runId === runID ? recordedTurn : null;
  const seen = new Set<string>();
  const own = events.filter(event => {
    if (event.subject_id !== runID || (event.event_id && seen.has(event.event_id))) return false;
    if (event.event_id) seen.add(event.event_id);
    return true;
  }).sort((a, b) => a.sequence - b.sequence);
  if (own.length === 0 && !turn) return null;
  const last = (type: string): EventEnvelope | undefined => {
    for (let index = own.length - 1; index >= 0; index -= 1) if (own[index]!.event_type === type) return own[index];
    return undefined;
  };

  const selected = last("model_selected");
  const completed = last("assistant.completed");
  // Chunks joined as streamed: trimming each one would glue words together across chunk boundaries.
  const streamed = own.filter((event) => event.event_type === "assistant_text")
    .map((event) => (typeof event.payload["text"] === "string" ? event.payload["text"] : "")).join("");
  const image = completed?.artifacts.find((artifact) => artifact.media_type.startsWith("image/"));
  const labels = completed?.payload["artifact_labels"];
  const label = image && labels && typeof labels === "object" && !Array.isArray(labels) ? text((labels as Record<string, unknown>)[image.artifact_id]) : null;

  // A gateway that cannot address artifacts gives no address, and a picture with no address is not offered.
  const href = image ? artifactHref(image.artifact_id) : "";
  const finished = last("run.finished");
  const refused = last("error");
  const stopped = last("run.stopped");
  const outcome = stopped ? "aborted" : text(finished?.payload["terminal"]) ?? (last("run.failed") ? "error" : turn?.outcome ?? null);
  const ended = outcome && outcome !== "done"
    ? text(finished?.payload["message"]) ?? text(refused?.payload["message"]) ?? text(stopped?.payload["summary"])
    : null;
  const evidence = last("evidence.brief");
  const manifest = last("context_manifest");
  const review = last("evidence.review");
  const payload = review?.payload;
  const reviewRecord: RunEvidenceReview | null = payload && payload["status"] === "unreviewed" &&
    typeof payload["summary"] === "string" && payload["summary"].length <= 16000 &&
    typeof payload["scope"] === "string" && payload["scope"].length <= 2500 &&
    Array.isArray(payload["checks"]) && payload["checks"].length <= 32 &&
    payload["checks"].every(value => typeof value === "string" && value.length <= 2500)
    ? { status: "unreviewed", summary: payload["summary"], scope: payload["scope"], checks: [...payload["checks"]] as string[] }
    : null;

  const judged = last("feedback.verdict");
  const whole = typeof completed?.payload["text"] === "string" ? completed.payload["text"] : "";
  const workedTo = completed?.payload["worked_to"];
  const parted = typeof workedTo === "number" && Number.isInteger(workedTo) && workedTo > 0 && workedTo < whole.length
    ? { working: whole.slice(0, workedTo).trim(), answer: whole.slice(workedTo).trim() }
    : null;
  const split = parted && parted.working !== "" && parted.answer !== "" ? parted : null;
  return {
    runId: runID,
    verdict: judged && typeof judged.payload["delivered"] === "boolean"
      ? { delivered: judged.payload["delivered"], because: text(judged.payload["because"]) ?? "" }
      : null,
    model: text(selected?.payload["model"]) ?? turn?.model ?? null,
    because: text(selected?.payload["because"]),
    text: split?.answer ?? text(completed?.payload["text"]) ?? text(turn?.reply) ?? text(streamed),
    ...(split ? { working: split.working } : {}),
    picture: href ? { href, label: label ?? image!.artifact_id } : null,
    ended,
    outcome,
    ...(evidence ? { evidenceBrief: readResearchEvidence(evidence.payload["brief"]) } : {}),
    ...(review ? { evidenceReview: reviewRecord } : {}),
    ...(manifest ? { context: { type: "snapshot" as const, payload: manifest.payload as Record<string, unknown> } } : {}),
  };
}
