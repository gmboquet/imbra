/**
 * Questions as this client reads them. The daemon owns them.
 *
 * Reading only: the standing a question carries — which assessment is current, how many earlier ones
 * are kept, and whether the current one was made against evidence the workspace has moved past —
 * arrives from `/v1/questions` and is never computed here. Only the daemon knows what the workspace
 * is on now, and a second implementation of that judgement would be a second answer that can disagree.
 */

import type { BranchSnapshot } from "./branch-store.js";

export interface Assessment {
  readonly assessmentID: string;
  readonly text: string;
  readonly supports: readonly string[];
  readonly challenges: readonly string[];
  readonly snapshot: BranchSnapshot;
  readonly recordedAt: string;
}

export interface QuestionStanding {
  readonly state: "open" | "answered" | "withdrawn";
  readonly current: Assessment | null;
  readonly superseded: number;
  readonly assessedOnOldEvidence: boolean;
  readonly because: string;
}

export interface Question {
  readonly questionID: string;
  readonly text: string;
  readonly problemID: string | null;
  readonly state: "open" | "answered" | "withdrawn";
  readonly assessments: readonly Assessment[];
  readonly askedAt: string;
  /** Absent when the payload carried none; this client does not invent one. */
  readonly standing: QuestionStanding | null;
}

const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const strOrNull = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(str).filter((text) => text !== "") : [];

const readState = (value: unknown): Question["state"] =>
  value === "answered" || value === "withdrawn" ? value : "open";

function readSnapshot(raw: unknown): BranchSnapshot {
  const row = object(raw);
  return { snapshotId: strOrNull(row["snapshotId"]), at: strOrNull(row["at"]) };
}

function readAssessment(raw: unknown): Assessment | null {
  const row = object(raw);
  const text = str(row["text"]);
  if (text === "") return null;
  return {
    assessmentID: str(row["assessmentId"]),
    text,
    supports: strings(row["supports"]),
    challenges: strings(row["challenges"]),
    snapshot: readSnapshot(row["snapshot"]),
    recordedAt: str(row["recordedAt"]),
  };
}

function readStanding(raw: unknown): QuestionStanding | null {
  const row = object(raw);
  if (Object.keys(row).length === 0) return null;
  const because = str(row["because"]);
  if (because === "") return null;
  return {
    state: readState(row["state"]),
    current: readAssessment(row["current"]),
    superseded: typeof row["superseded"] === "number" && row["superseded"] > 0 ? row["superseded"] : 0,
    assessedOnOldEvidence: row["assessedOnOldEvidence"] === true,
    because,
  };
}

export function readQuestion(raw: unknown): Question | null {
  const row = object(raw);
  const questionID = str(row["questionId"]);
  const text = str(row["text"]);
  if (questionID === "" || text === "") return null;
  return {
    questionID,
    text,
    problemID: strOrNull(row["problemId"]),
    state: readState(row["state"]),
    assessments: Array.isArray(row["assessments"])
      ? row["assessments"].flatMap((entry) => { const one = readAssessment(entry); return one === null ? [] : [one]; })
      : [],
    askedAt: str(row["askedAt"]),
    standing: readStanding(row["standing"]),
  };
}

export function readQuestions(raw: unknown): Question[] {
  const list = object(raw)["questions"];
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry) => { const one = readQuestion(entry); return one === null ? [] : [one]; });
}
