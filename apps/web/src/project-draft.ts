import type { EventEnvelope } from "@imbra/client-contracts";
import type { Draft, Project, Submission } from "./project-store.js";

/**
 * Finding the answer to something this panel asked.
 *
 * The problem, measured rather than assumed: `CommandReceipt` carries `command_id`, `state` and
 * `revision` and no problem or run id. `EventEnvelope` declares `causation_id` and `correlation_id`,
 * the reference fixture fills them, and a running daemon sends `null` for both on every event. So
 * there is no supplied route from a command to the result it produced. `app.ts` works around this by
 * matching a pending message's text within a one-second window, and its own comment calls that a
 * heuristic.
 *
 * This does it exactly instead, by putting a token in the objective it submits and matching on that.
 * The cost is stated rather than hidden: the token is part of the objective, so it appears in the
 * transcript and the model answering sees it. The panel shows the whole request, token included,
 * before anything is sent.
 *
 * **When `causation_id` is populated this file gets smaller.** It is one line of daemon work and no
 * contract change; `correlate` is the only place that would have to change.
 */

/** Short enough not to distract a model, long enough that two requests never collide. */
const MARKER = /\[(?:draft|ask):([0-9a-f]{6})\]/;

export function newMarker(): string {
  const hex = Math.floor(Math.random() * 0xffffff)
    .toString(16)
    .padStart(6, "0");
  return `[ask:${hex}]`;
}

export const markerIn = (text: string): string | null => {
  const found = MARKER.exec(text);
  return found ? found[0] : null;
};

/**
 * What a drafting request says.
 *
 * The spec so far goes in as context because a model asked to write acceptance criteria for an unnamed
 * objective will write criteria for a different project. It is trimmed rather than sent whole: the
 * request is read by a person before it is sent, and a wall of JSON is a request nobody reads.
 */
export function draftRequest(
  field: string,
  wanted: string,
  project: Project,
  marker: string,
): string {
  const lines: string[] = [wanted.trim(), ""];
  const objective = project.spec.objective.text.trim();
  if (objective !== "") lines.push(`The project's objective: ${objective}`);
  if (field !== "objective" && project.spec.outputSchema.text.trim() !== "") {
    lines.push(`Its output schema: ${project.spec.outputSchema.text.trim()}`);
  }
  const criteria = project.spec.criteria.map((c) => c.text.text.trim()).filter((t) => t !== "");
  if (field !== "criteria" && criteria.length > 0) {
    lines.push(`Acceptance criteria so far: ${criteria.slice(0, 6).join("; ")}`);
  }
  const inputs = project.inputs.map((i) => `${i.name} (${i.format || i.modality})`).filter(Boolean);
  if (inputs.length > 0) lines.push(`Inputs: ${inputs.slice(0, 8).join(", ")}`);
  lines.push("");
  lines.push("Answer with the text only — no preamble, no explanation of what you are doing.");
  // Last, so it is the least likely thing a model treats as part of the question.
  lines.push(marker);
  return lines.join("\n");
}

export function newDraft(field: string, request: string, marker: string, at: string): Draft {
  return {
    draftID: `draft-${marker.slice(5, 11)}`,
    field,
    requestedAt: at,
    marker,
    problemID: null,
    runID: null,
    state: "asking",
    text: null,
    failure: null,
    model: null,
    request,
  };
}

/* ----------------------------------------------------------------------------------- correlation */

export interface Answer {
  marker: string;
  problemID: string | null;
  runID: string;
  /** Every model reply the run produced, joined. `null` while it is still running. */
  text: string | null;
  model: string | null;
  /** `null` while running; `"ok"` or a terminal word when finished. */
  finished: "ok" | string | null;
  /**
   * What the runtime said went wrong, in its own words.
   *
   * `run.finished` and the `error` event both carry a `message`, and it is routinely the actionable
   * half: *"Provider remote takes its API key from REMOTE_API_KEY, which is unset or empty."* A
   * card reporting only that the run "errored" throws away the one sentence somebody could act on —
   * the argument `modalities.ts` makes about an unavailable row, in a different place.
   */
  failure: string | null;
}

/**
 * Read the answers to marked requests out of a page of events.
 *
 * The chain, measured against a running daemon:
 *
 *   - `problem.submitted` carries `objective` — which holds the marker — and `problem_id`, and its
 *     `subject_id` is the run;
 *   - `assistant_text` carries the answer's `text`, under the same `subject_id`;
 *   - `model_selected` names the model that answered;
 *   - `run.finished` carries `status` and `terminal`.
 *
 * Nothing is invented: a run with no `assistant_text` yet has `text: null`, which is the difference
 * between an answer that is empty and one that has not arrived.
 */
export function correlate(events: readonly EventEnvelope[]): Map<string, Answer> {
  const byRun = new Map<string, Answer>();
  const runsByMarker = new Map<string, string>();

  for (const event of events) {
    const payload = event.payload as Record<string, unknown>;
    if (event.event_type !== "problem.submitted") continue;
    const objective = payload["objective"];
    if (typeof objective !== "string") continue;
    const marker = markerIn(objective);
    if (marker === null) continue;
    const problem = payload["problem_id"];
    byRun.set(event.subject_id, {
      marker,
      problemID: typeof problem === "string" ? problem : null,
      runID: event.subject_id,
      text: null,
      model: null,
      finished: null,
      failure: null,
    });
    runsByMarker.set(marker, event.subject_id);
  }

  for (const event of events) {
    const held = byRun.get(event.subject_id);
    if (!held) continue;
    const payload = event.payload as Record<string, unknown>;
    if (event.event_type === "assistant_text" && typeof payload["text"] === "string") {
      // Joined rather than replaced: a run answers in pieces, and keeping only the last one loses
      // everything the model said before its final sentence.
      held.text = held.text === null ? payload["text"] : `${held.text}${payload["text"]}`;
      continue;
    }
    if (event.event_type === "model_selected" && typeof payload["model"] === "string") {
      held.model = payload["model"];
      continue;
    }
    if (event.event_type === "error") {
      const message = payload["message"];
      if (typeof message === "string" && message.trim() !== "") held.failure = message.trim();
      continue;
    }
    if (event.event_type === "run.finished") {
      const status = payload["status"];
      const terminal = payload["terminal"];
      const message = payload["message"];
      // The later word wins: `run.finished` is the runtime's final account of what happened.
      if (typeof message === "string" && message.trim() !== "") held.failure = message.trim();
      held.finished =
        status === "succeeded" || status === "ok" || terminal === "done"
          ? "ok"
          : typeof terminal === "string"
            ? terminal
            : typeof status === "string"
              ? status
              : "finished without saying how";
    }
  }

  const out = new Map<string, Answer>();
  for (const [marker, runID] of runsByMarker) {
    const held = byRun.get(runID);
    if (held) out.set(marker, held);
  }
  return out;
}

/**
 * Move a draft along, given what the events now say.
 *
 * Returns a new draft rather than mutating, and only ever moves a draft that is still waiting. A
 * draft somebody has accepted or discarded is finished, and a later event must not resurrect it —
 * which would silently replace text a person had already decided about.
 */
export function advanceDraft(draft: Draft, answers: ReadonlyMap<string, Answer>): Draft {
  if (draft.state === "accepted" || draft.state === "discarded") return draft;
  const answer = answers.get(draft.marker);
  if (!answer) return draft;
  const base: Draft = {
    ...draft,
    problemID: answer.problemID ?? draft.problemID,
    runID: answer.runID,
    model: answer.model ?? draft.model,
  };
  if (answer.finished !== null && answer.finished !== "ok") {
    // The runtime's own sentence where there is one; its terminal word only as a fallback.
    return {
      ...base,
      state: "failed",
      failure: answer.failure ?? `The run ended in ${answer.finished}, and said no more than that.`,
    };
  }
  if (answer.text !== null && answer.finished === "ok") {
    return { ...base, state: "ready", text: stripMarker(answer.text, draft.marker) };
  }
  // Text without a finish is a run still speaking; a finish without text is a run that said nothing.
  if (answer.finished === "ok" && answer.text === null) {
    return { ...base, state: "failed", failure: "The run finished without saying anything." };
  }
  return { ...base, state: "running" };
}

/** Advance a submission the same way, so a person can see which run their spec became. */
export function advanceSubmission(
  submission: Submission,
  answers: ReadonlyMap<string, Answer>,
): Submission {
  if (submission.problemID !== null && submission.runID !== null) return submission;
  const answer = answers.get(submission.marker);
  if (!answer) return submission;
  return { ...submission, problemID: answer.problemID ?? submission.problemID, runID: answer.runID };
}

/**
 * Take the token back out of an answer.
 *
 * A model that repeats the marker would otherwise put `[ask:7f3a1c]` into the spec field, where it
 * means nothing to anybody and would be submitted again with the next request.
 */
export function stripMarker(text: string, marker: string): string {
  return text.split(marker).join("").trim();
}

/**
 * How long a draft has been waiting, in words.
 *
 * A drafting request is a run and takes as long as a run takes. A spinner with no elapsed time beside
 * it is indistinguishable from a request that was dropped, and somebody watching one for four minutes
 * has no way to tell which they are looking at.
 */
export function waitedFor(draft: Draft, nowISO: string): string {
  const from = Date.parse(draft.requestedAt);
  const now = Date.parse(nowISO);
  if (!Number.isFinite(from) || !Number.isFinite(now)) return "";
  const seconds = Math.max(0, Math.round((now - from) / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}
