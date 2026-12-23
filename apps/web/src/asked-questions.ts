import type { Post } from "./space-model.js";
import type { RunTurn } from "./run-turn.js";

/** Post types that are a run's answer. */
const REPLIES = new Set(["assistant_text", "assistant.completed"]);

/**
 * A reply whose question has left the window, put back under the question the daemon kept for its run.
 *
 * With no conversation open the chat shows a recent window over the event log, and a reasoning model's
 * run streams thousands of events: its own question scrolls out before its answer ends, and a run asked
 * from another client or device was never in this one's archive. Found on 2026-09-29: a stand-up answer
 * on screen with nothing above it. The daemon keeps every turn (`v1/runs/{id}/turn`); `turns` holds
 * those already asked for, null for one the daemon could not give, and `missing` names the rest.
 */
export function withAskedQuestions(
  posts: readonly Post[],
  turns: ReadonlyMap<string, RunTurn | null>,
): { posts: Post[]; missing: string[] } {
  const asked = new Set(posts.filter((post) => post.eventType === "problem.submitted").map((post) => post.subjectId));
  const unasked = new Set(posts.filter((post) => post.subjectId && REPLIES.has(post.eventType) && !asked.has(post.subjectId))
    .map((post) => post.subjectId!));
  const missing = [...unasked].filter((run) => !turns.has(run));
  const placed = new Set<string>();
  const out: Post[] = [];
  for (const post of posts) {
    const run = post.subjectId;
    const turn = run ? turns.get(run) : undefined;
    // Before the run's first post, whatever it is, and in the run's thread: filed apart, it was drawn
    // after the answer it asked for.
    if (run && unasked.has(run) && !placed.has(run) && turn?.objective) {
      placed.add(run);
      out.push({
        postId: `asked:${run}`, author: "you", kind: "utterance", eventType: "problem.submitted",
        summary: turn.objective, occurredAt: turn.at ?? post.occurredAt,
        problemId: post.problemId, parentProblemId: post.parentProblemId, addressedTo: null, status: null, subjectId: run,
      });
    }
    out.push(post);
  }
  return { posts: out, missing };
}
