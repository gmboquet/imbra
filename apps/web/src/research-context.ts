import type { Conversation } from "./conversations.js";
import type { WorkbenchDocument } from "./workbench-models.js";

/** The current run shown by Chat before a local conversation is selected or a new draft is opened. */
export function unthreadedRunID(state: WorkbenchDocument, chats: readonly Conversation[], selected: string | null, startingNew: boolean): string {
  const run = state?.execution?.run_id;
  if (selected !== null || startingNew || !run || run === "run-none") return "";
  const problem = state.problem?.problem_id;
  return chats.some(chat => chat.problemIds?.some(id => id === run || id === problem)) ? "" : run;
}

/** An open conversation only contributes its own recorded run or problem IDs. */
export function researchRunIDs(conversation: Conversation | undefined, currentRun: string, currentProblem: string): string[] {
  const owned = conversation?.problemIds ?? [];
  const runs = [...new Set(owned.filter(id => /^run-.+/.test(id)))];
  if (currentRun && currentRun !== "run-none" && owned.includes(currentProblem) && !runs.includes(currentRun)) runs.push(currentRun);
  return runs;
}

export function selectedResearchRun(runs: readonly string[], selected: string | undefined): string {
  return selected && runs.includes(selected) ? selected : runs.at(-1) ?? "";
}
