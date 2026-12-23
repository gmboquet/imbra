/**
 * The questions this investigation is pursuing, and what is believed about each.
 *
 * A case carries one question. An investigation has several, they outlive any single run, and what is
 * believed about each changes as evidence arrives. This panel answers, without making the reader open
 * anything: what are we trying to establish, what is believed now, what was believed before, and
 * whether that belief was formed against evidence the workspace has since moved past.
 *
 * Two distinctions it will not blur. A question nobody has assessed is **not** a question whose
 * answer is unknown — the first is an empty record, the second is a finding somebody had to make, and
 * showing one as the other invents work nobody did. And an assessment is **appended**: the earlier
 * ones stay readable, because "what did we think when we committed to that?" is the question somebody
 * always asks afterwards, and a record that overwrote itself cannot answer it.
 *
 * `standing` arrives from `/v1/questions` and is never derived here. Only the daemon knows which
 * snapshot the workspace is on now.
 */

import { element, emptyState, type PanelContext, type PanelDefinition, type PanelHandle } from "./panel-frame.js";
import { readQuestions, type Question } from "./question-records.js";
import { t } from "./i18n.js";

interface QuestionRoutes {
  list?(): Promise<{ questions: unknown[]; because: string }>;
  ask?(input: { text: string; problemId: string | null }): Promise<{ question: unknown }>;
  assess?(input: { questionId: string; assessment: string; supports: string[]; challenges: string[] }): Promise<{ question: unknown }>;
}

const stateWord = (question: Question): string =>
  question.state === "answered" ? t("questions.stateAnswered")
    : question.state === "withdrawn" ? t("questions.stateWithdrawn")
      : t("questions.stateOpen");

export function mountQuestions(body: HTMLElement, context: PanelContext): PanelHandle {
  const routes = (context.params["questions"] ?? {}) as QuestionRoutes;
  const problemID = typeof context.params["problemID"] === "string" ? context.params["problemID"] : null;
  let questions: Question[] = [];
  let state: "no-route" | "loading" | "ready" | "failed" = routes.list === undefined ? "no-route" : "loading";
  let why = "";
  /** Which question's history is open. One at a time: the panel is a list, not a stack of transcripts. */
  let openHistory: string | null = null;
  let assessing: string | null = null;
  let askDraft = "";
  const assessmentDrafts = new Map<string, string>();
  let asking = false;
  const saving = new Set<string>();

  const load = (): void => {
    if (routes.list === undefined) return;
    void routes.list()
      .then((reply) => { questions = readQuestions(reply); state = "ready"; why = ""; draw(); })
      .catch((error: unknown) => { why = error instanceof Error ? error.message : String(error); state = "failed"; draw(); });
  };

  const draw = (): void => {
    body.replaceChildren();
    const root = element("div", "question-panel");

    if (state === "no-route") { root.append(emptyState(t("questions.noRoute"))); body.append(root); return; }

    /* ------------------------------------------------------------------------ asking one */

    if (routes.ask !== undefined) {
      const ask = element("div", "question-ask");
      const input = element("input", "wb-input") as HTMLInputElement;
      input.type = "text";
      input.setAttribute("aria-label", t("questions.askPlaceholder"));
      input.placeholder = t("questions.askPlaceholder");
      input.value = askDraft;
      input.addEventListener("input", () => { askDraft = input.value; });
      const button = element("button", "wb-button", t("questions.ask")) as HTMLButtonElement;
      button.type = "button";
      button.disabled = asking;
      button.addEventListener("click", () => {
        const text = input.value.trim();
        if (asking || text === "" || routes.ask === undefined) { input.focus(); return; }
        askDraft = input.value;
        const submitted = askDraft;
        asking = true;
        button.disabled = true;
        void routes.ask({ text, problemId: problemID })
          .then(() => { asking = false; if (askDraft === submitted) askDraft = ""; why = ""; load(); })
          .catch((error: unknown) => { asking = false; why = error instanceof Error ? error.message : String(error); draw(); });
      });
      ask.append(input, button);
      root.append(ask);
    }

    if (state === "loading") { root.append(emptyState(t("questions.loading"))); body.append(root); return; }
    if (state === "failed") { root.append(emptyState(t("questions.failed", { why }))); body.append(root); return; }
    if (why) {
      const error = emptyState(why);
      error.setAttribute("role", "alert");
      root.append(error);
    }
    if (questions.length === 0) { root.append(emptyState(t("questions.nothingYet"))); body.append(root); return; }

    /* ------------------------------------------------------------------------ the list */

    const list = element("ul", "question-list");
    for (const question of questions) {
      const row = element("li", `question-row is-${question.state}`);
      row.dataset["questionId"] = question.questionID;

      const head = element("div", "question-head");
      head.append(element("span", "question-text", question.text));
      head.append(element("span", `question-state is-${question.state}`, stateWord(question)));
      row.append(head);

      const standing = question.standing;
      const current = standing?.current ?? null;
      if (current === null) {
        // The distinction this panel exists to keep: an empty record is not a finding of ignorance.
        row.append(element("p", "wb-dim question-unassessed", t("questions.unassessed")));
      } else {
        row.append(element("p", "question-current", current.text));
        if (current.supports.length > 0) {
          row.append(element("p", "wb-dim question-refs", t("questions.supports", { refs: current.supports.join(" · ") })));
        }
        if (current.challenges.length > 0) {
          row.append(element("p", "question-refs is-challenge", t("questions.challenges", { refs: current.challenges.join(" · ") })));
        }
        if (standing?.assessedOnOldEvidence === true) {
          const flag = element("p", "question-stale", t("questions.onOldEvidence"));
          flag.title = standing.because;
          row.append(flag);
        }
        if ((standing?.superseded ?? 0) > 0) {
          const toggle = element("button", "wb-link question-history", t("questions.supersededCount", { count: standing?.superseded ?? 0 })) as HTMLButtonElement;
          toggle.type = "button";
          toggle.setAttribute("aria-expanded", openHistory === question.questionID ? "true" : "false");
          toggle.addEventListener("click", () => {
            openHistory = openHistory === question.questionID ? null : question.questionID;
            draw();
          });
          row.append(toggle);
          if (openHistory === question.questionID) {
            const history = element("ol", "question-past");
            // Oldest first, newest excluded: the newest is above, and repeating it here would read
            // as a fourth assessment nobody made.
            for (const past of question.assessments.slice(0, -1)) {
              const item = element("li", "question-past-item", past.text);
              item.title = past.snapshot.snapshotId === null
                ? past.recordedAt
                : `${past.recordedAt} · ${past.snapshot.snapshotId}`;
              history.append(item);
            }
            row.append(history);
          }
        }
      }

      if (routes.assess !== undefined && question.state !== "withdrawn") {
        if (assessing === question.questionID) {
          const field = element("input", "wb-input") as HTMLInputElement;
          field.type = "text";
          field.setAttribute("aria-label", t("questions.assessPlaceholder"));
          field.placeholder = t("questions.assessPlaceholder");
          field.value = assessmentDrafts.get(question.questionID) ?? "";
          field.addEventListener("input", () => { assessmentDrafts.set(question.questionID, field.value); });
          const save = element("button", "wb-button", t("questions.assess")) as HTMLButtonElement;
          save.type = "button";
          save.disabled = saving.has(question.questionID);
          save.addEventListener("click", () => {
            const text = field.value.trim();
            if (saving.has(question.questionID) || text === "" || routes.assess === undefined) { field.focus(); return; }
            const submitted = field.value;
            assessmentDrafts.set(question.questionID, submitted);
            saving.add(question.questionID);
            save.disabled = true;
            void routes.assess({ questionId: question.questionID, assessment: text, supports: [], challenges: [] })
              .then(() => {
                saving.delete(question.questionID);
                if (assessmentDrafts.get(question.questionID) === submitted) {
                  assessmentDrafts.delete(question.questionID);
                  if (assessing === question.questionID) assessing = null;
                }
                why = "";
                load();
              })
              .catch((error: unknown) => { saving.delete(question.questionID); why = error instanceof Error ? error.message : String(error); draw(); });
          });
          row.append(field, save);
        } else {
          const open = element("button", "wb-link question-assess", t("questions.assess")) as HTMLButtonElement;
          open.type = "button";
          open.addEventListener("click", () => { assessing = question.questionID; draw(); });
          row.append(open);
        }
      }

      list.append(row);
    }
    root.append(list);
    body.append(root);
  };

  draw();
  load();

  return {
    subtitle: () => why || t("questions.count", {
      count: questions.length,
      open: questions.filter((question) => question.state === "open").length,
    }),
  };
}

export const questionsPanel: PanelDefinition = {
  type: "questions",
  get name() {
    return t("questions.name");
  },
  minWidth: 300,
  minHeight: 220,
  /*
   * None. A question is not a view of the workspace selection — it is what the selection is being
   * looked at *for* — so this panel neither reacts to one nor dims when it cannot express it.
   */
  expresses: [],
  mount: mountQuestions,
};
