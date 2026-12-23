import type { EventEnvelope } from "@imbra/client-contracts";
import type { ModelCatalog } from "./model-catalog.js";
import type { ProjectView } from "./project-model.js";
import { advanceDraft, correlate, newDraft, newMarker } from "./project-draft.js";
import {
  appendRevision,
  readProjectHistory,
  writePendingGaps,
  writeProjectHistory,
} from "./project-history.js";
import { CHAT_FIELD, RETRY_FIELD, composeToolRequest, resolveReadyDrafts } from "./project-tools.js";
import {
  announceProjectSaved,
  conversationScope,
  openKey,
  projectKey,
  readProject,
  readStored,
  writeStored,
  type Project,
} from "./project-store.js";

/**
 * Bridges the real chat to a conversation's attached project, the way `project-chat-view.ts`'s retired
 * bespoke chat used to on its own: every message sent while a project is attached offers the model the
 * tool contract (`project-tools.ts`), and a reply that resolves to a valid call applies and is logged to
 * the project's revision history, same as any other edit.
 *
 * Pure with respect to the DOM — no mounting, no rendering. `app.ts` calls `attachToolRequest` from its
 * one send path (`submitProblem`) and `resolveOutstanding` from its one poll (`beat`/`refresh`), so this
 * runs whether or not any project panel happens to be open to show it; an open panel picks up the result
 * through the same `PROJECT_SAVED`/`storage` sync every other editor of a project record already uses.
 */

/** Which editor wrote a change, so a panel showing the same project knows to re-read it. */
const EDITOR = "conversation-project";

/** The project currently open for a conversation, if any — see `project-store.ts`'s `openKey`. */
export function activeProject(workspace: string, conversationId: string): Project | null {
  const scope = conversationScope(workspace, conversationId);
  const openId = readStored(openKey(scope));
  if (!openId) return null;
  try {
    return readProject(JSON.parse(readStored(projectKey(scope, openId)) ?? "null"));
  } catch {
    return null;
  }
}

/**
 * Wrap an outgoing message with the tool schema when this conversation has an active project.
 *
 * Returns the composed text to actually send, and records a `Draft` against the project so the reply
 * can be found again by marker once it arrives (see `resolveOutstanding`) — the same bookkeeping the
 * retired bespoke chat did at send time, just from here. Returns `null` when no project is attached, so
 * the caller sends the message exactly as typed.
 *
 * `view` is read lazily — every message in every conversation reaches this function, and assembling a
 * `ProjectView` (the team, the catalog, the budget) is real work that only the rare, already-attached
 * case needs.
 */
export function attachToolRequest(
  workspace: string,
  conversationId: string,
  message: string,
  view: () => ProjectView,
  now: string,
): string | null {
  const project = activeProject(workspace, conversationId);
  if (project === null) return null;
  const scope = conversationScope(workspace, conversationId);
  const marker = newMarker();
  const composed = composeToolRequest(project, view(), message, marker);
  const draft = newDraft(CHAT_FIELD, composed, marker, now);
  const next = { ...project, drafts: [...project.drafts, draft] };
  writeStored(projectKey(scope, next.projectID), JSON.stringify(next));
  announceProjectSaved(next.projectID, EDITOR);
  return composed;
}

/**
 * Check outstanding drafts against fresh events, applying any tool call that resolved — a validated
 * call applies and is logged to history, a plain answer is left as text, an invalid one gets its one
 * correction round, exactly as `project-tools.ts` always specified. No-ops when nothing is outstanding,
 * so calling this on every heartbeat tick costs nothing for a conversation with no project attached.
 */
export function resolveOutstanding(
  workspace: string,
  conversationId: string,
  view: ProjectView,
  catalog: ModelCatalog | null,
  events: readonly EventEnvelope[],
  ctx: { principalID: string; now: string; budgetedWallSeconds: number | null },
  submit: ((objective: string, wallSeconds: number) => Promise<{ ok: boolean; why: string }>) | undefined,
): void {
  const project = activeProject(workspace, conversationId);
  if (project === null) return;
  if (!project.drafts.some((d) => d.state === "asking" || d.state === "running")) return;

  const answers = correlate(events);
  const drafts = project.drafts.map((draft) => advanceDraft(draft, answers));
  if (JSON.stringify(drafts) === JSON.stringify(project.drafts)) return;

  const scope = conversationScope(workspace, conversationId);
  const resolved = resolveReadyDrafts(drafts, { ...project, drafts }, view, catalog, {
    now: ctx.now,
    principalID: ctx.principalID,
  });
  let working: Project = { ...project, drafts: resolved.drafts };
  let history = readProjectHistory(scope, project.projectID);
  for (const application of resolved.applied) {
    working = { ...application.next, drafts: resolved.drafts };
    history = appendRevision(history, working, application.actor, application.summary, ctx.now);
    if (application.gaps && application.gaps.length > 0) writePendingGaps(scope, working.projectID, application.gaps);
  }

  // The run's own budget where it has one; otherwise no limit, which the submission sends as none.
  const wallSeconds = ctx.budgetedWallSeconds && ctx.budgetedWallSeconds > 0 ? ctx.budgetedWallSeconds : 0;
  for (const correction of resolved.corrections) {
    if (!submit) continue;
    const retry = newDraft(RETRY_FIELD, correction.request, correction.marker, ctx.now);
    working = { ...working, drafts: [...working.drafts, retry] };
    void submit(correction.request, wallSeconds).catch(() => {
      /* The retry's own draft still advances to `failed` on the next poll if nothing answers. */
    });
  }

  writeStored(projectKey(scope, working.projectID), JSON.stringify(working));
  if (resolved.applied.length > 0) writeProjectHistory(scope, working.projectID, history);
  announceProjectSaved(working.projectID, EDITOR);
}
