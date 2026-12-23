import type { JsonObject } from "@imbra/client-contracts";
import type { InteractionController } from "./interaction-controller.js";

export type FeedbackRating = "helpful" | "unhelpful" | "incorrect" | "unsafe";

export function submitFeedback(
  controller: InteractionController,
  {
    subjectID,
    scope,
    rating,
    note = null,
    evidenceIDs = [],
    expectedRevision = null,
  }: {
    subjectID: string;
    scope: string;
    rating: FeedbackRating;
    note?: string | null;
    evidenceIDs?: string[];
    expectedRevision?: number | null;
  },
) {
  const payload: JsonObject = {
    rating,
    note: note?.slice(0, 4_000) ?? null,
    evidence_ids: evidenceIDs.slice(0, 100),
  };
  return controller.submit(
    "feedback.submit",
    subjectID,
    payload,
    { scope, expectedRevision },
  );
}
