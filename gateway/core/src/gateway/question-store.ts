import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";

import type { BranchSnapshot } from "./branch-store.js";

export class QuestionError extends Error {}

export type QuestionState = "open" | "answered" | "withdrawn";

export interface Assessment {
  assessmentId: string;

  text: string;

  supports: string[];
  challenges: string[];

  snapshot: BranchSnapshot;
  recordedAt: string;
}

export interface Question {
  questionId: string;

  text: string;

  problemId: string | null;
  state: QuestionState;

  assessments: Assessment[];
  askedAt: string;
}

interface Document { schema_version: "1.0.0"; questions: Question[] }
const EMPTY: Document = { schema_version: "1.0.0", questions: [] };
const STATES = new Set<QuestionState>(["open", "answered", "withdrawn"]);
const slug = (t: string): string =>
  t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "question";

export interface QuestionStanding {
  state: QuestionState;

  current: Assessment | null;

  superseded: number;

  assessedOnOldEvidence: boolean;
  because: string;
}

export function questionStandingOf(question: Question, now: BranchSnapshot): QuestionStanding {
  const current = question.assessments.at(-1) ?? null;
  const superseded = Math.max(0, question.assessments.length - 1);
  if (current === null) {
    return {
      state: question.state,
      current: null,
      superseded: 0,
      assessedOnOldEvidence: false,
      because: "Nobody has recorded an assessment of this question. That is not the same as the answer being unknown.",
    };
  }
  const pinned = current.snapshot.snapshotId;
  const behind = pinned !== null && now.snapshotId !== null && pinned !== now.snapshotId;
  return {
    state: question.state,
    current,
    superseded,
    assessedOnOldEvidence: behind,
    because: behind
      ? `The newest assessment was made against ${pinned} and the workspace is now at ${now.snapshotId}. ` +
        "It was not checked against what arrived since."
      : pinned === null || now.snapshotId === null
        ? "Whether this assessment was made against the evidence the workspace holds now cannot be told."
        : "The newest assessment was made against the snapshot the workspace is still on.",
  };
}

export class QuestionStore {
  private readonly path: string;
  private document: Document = { ...EMPTY, questions: [] };
  private loaded = false;

  constructor(cwd: string) {
    this.path = join(cwd, ".imbra-gateway", "questions.json");
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    try {
      const raw = JSON.parse(await readFile(this.path, "utf8")) as Partial<Document>;
      this.document = {
        schema_version: "1.0.0",
        questions: Array.isArray(raw.questions)
          ? raw.questions
              .filter((q): q is Question => typeof (q as Question)?.questionId === "string" && (q as Question).questionId !== "")
              .map((q) => ({ ...q, assessments: Array.isArray(q.assessments) ? q.assessments : [] }))
          : [],
      };
    } catch {
      this.document = { ...EMPTY, questions: [] };
    }
    this.loaded = true;
  }

  private async save(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.path, `${JSON.stringify(this.document, null, 2)}\n`, "utf8");
  }

  async questions(): Promise<Question[]> {
    await this.load();
    return [...this.document.questions];
  }

  async putQuestion(
    input: { questionId?: string; text: string; problemId?: string | null; state?: unknown },
    now = new Date(),
  ): Promise<Question> {
    await this.load();
    const text = input.text.trim();
    if (text === "") throw new QuestionError("a question needs to say what it is trying to establish");
    const id = input.questionId ?? `${slug(text)}-${createHash("sha256").update(text + now.toISOString()).digest("hex").slice(0, 6)}`;
    const existing = this.document.questions.find((q) => q.questionId === id);
    const state = STATES.has(input.state as QuestionState) ? (input.state as QuestionState) : existing?.state ?? "open";
    if (state === "answered" && (existing?.assessments.length ?? 0) === 0) {

      throw new QuestionError("a question cannot be marked answered before an assessment has been recorded against it");
    }
    const question: Question = {
      questionId: id,
      text,
      problemId: input.problemId ?? existing?.problemId ?? null,
      state,
      assessments: existing?.assessments ?? [],
      askedAt: existing?.askedAt ?? now.toISOString(),
    };
    this.document.questions = [...this.document.questions.filter((q) => q.questionId !== id), question];
    await this.save();
    return question;
  }

  async assess(
    input: { questionId: string; text: string; supports?: string[]; challenges?: string[]; snapshot: BranchSnapshot },
    now = new Date(),
  ): Promise<Question> {
    await this.load();
    const question = this.document.questions.find((q) => q.questionId === input.questionId);
    if (question === undefined) throw new QuestionError("no question by that id is recorded here");
    const text = input.text.trim();
    if (text === "") throw new QuestionError("an assessment needs to say what is believed");
    const assessment: Assessment = {
      assessmentId: `assessment-${createHash("sha256").update(input.questionId + text + now.toISOString()).digest("hex").slice(0, 8)}`,
      text,
      supports: [...new Set(input.supports ?? [])],
      challenges: [...new Set(input.challenges ?? [])],
      snapshot: input.snapshot,
      recordedAt: now.toISOString(),
    };

    const updated: Question = { ...question, assessments: [...question.assessments, assessment] };
    this.document.questions = this.document.questions.map((q) => (q.questionId === updated.questionId ? updated : q));
    await this.save();
    return updated;
  }

  async withdraw(questionId: string): Promise<void> {
    await this.load();
    this.document.questions = this.document.questions.map((q) =>
      q.questionId === questionId ? { ...q, state: "withdrawn" as const } : q);
    await this.save();
  }
}
