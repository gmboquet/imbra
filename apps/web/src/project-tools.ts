import type { ModelCatalog } from "./model-catalog.js";
import type { ProjectView, TeamMember } from "./project-model.js";
import type { RevisionActor } from "./project-history.js";
import { newMarker } from "./project-draft.js";
import {
  authoredBy,
  projectID,
  type Authored,
  type Draft,
  type Milestone,
  type Project,
  type SpendIntent,
  type Task,
} from "./project-store.js";

/**
 * What the chat can do to a project: a small, explicit tool contract, not natural-language parsing.
 *
 * The model calls a tool, or it doesn't — a plain answer to a question is not an error, it's the third
 * and probably most common outcome (`parseToolCall` returning `null`). When it does call one, "never
 * silently misinterpret" lives here, in code: every id a call names is checked against the *current*
 * project before anything is written, matching this codebase's rule for model output elsewhere —
 * prompts are not enforcement, validate in code, one correction round, then fail honestly.
 *
 * `parseToolCall` reads from the first `{` to the last `}`. Extra braces in prose can invalidate
 * the JSON, in which case the reply is treated as plain text.
 */

export const TOOL_NAMES = [
  "draft_field",
  "draft_tasks",
  "set_task_state",
  "add_task",
  "add_milestone",
  "add_input",
  "assign_task",
  "remove_task",
  "rename_project",
  "archive_project",
  "propose_plan",
] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export interface ToolCall {
  tool: string;
  arguments: Record<string, unknown>;
}

export interface ToolContext {
  now: string;
  principalID: string;
  /** Who answered, for the provenance stamp on anything the tool writes. `null` if unaddressed/unknown. */
  model: string | null;
  /** The chat message that produced this call, kept for `chat-command` actors and for the "what was sent" record. */
  requestedAs: string;
}

export interface ToolApplication {
  next: Project;
  summary: string;
  actor: RevisionActor;
  /** Set only by `propose_plan`: what it had to assume, for the caller to pin on Overview until dismissed. */
  gaps?: string[];
}

export type ToolOutcome =
  | { kind: "applied"; application: ToolApplication }
  | { kind: "invalid"; error: string };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string | null => (typeof value === "string" && value.trim() !== "" ? value.trim() : null);
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const strArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

/**
 * Extract `{"tool": "...", "arguments": {...}}` from a reply.
 *
 * First `{` to last `}`, exactly as `tool-call-reasoner`'s own grader reads its output — a preamble
 * ("The right tool here is...") is tolerated, a brace inside prose is not: that reply is `null`, not a
 * best-effort guess. A reply with no braces at all is an ordinary conversational answer, not a failure.
 */
export function parseToolCall(text: string): ToolCall | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!isObject(parsed) || typeof parsed["tool"] !== "string") return null;
  return { tool: parsed["tool"], arguments: isObject(parsed["arguments"]) ? parsed["arguments"] : {} };
}

/* ------------------------------------------------------------------------------------- lookups */

/** Exact id, then exact title (case-insensitive), then a unique substring — never a guess among several. */
function findTask(tasks: readonly Task[], ref: string): Task | "ambiguous" | null {
  const byID = tasks.find((task) => task.taskID === ref);
  if (byID) return byID;
  const lower = ref.toLowerCase();
  const exact = tasks.filter((task) => task.title.toLowerCase() === lower);
  if (exact.length === 1) return exact[0]!;
  if (exact.length > 1) return "ambiguous";
  const partial = tasks.filter((task) => task.title.toLowerCase().includes(lower));
  if (partial.length === 1) return partial[0]!;
  if (partial.length > 1) return "ambiguous";
  return null;
}

function findMilestone(milestones: readonly Milestone[], ref: string): Milestone | null {
  return (
    milestones.find((m) => m.milestoneID === ref) ??
    milestones.find((m) => m.name.toLowerCase() === ref.toLowerCase()) ??
    null
  );
}

function findMember(team: readonly TeamMember[], ref: string): TeamMember | null {
  return (
    team.find((m) => m.id === ref) ?? team.find((m) => m.name.toLowerCase() === ref.toLowerCase()) ?? null
  );
}

const taskList = (tasks: readonly Task[]): string =>
  tasks.length === 0 ? "(none yet)" : tasks.map((t) => `${t.taskID} — "${t.title}" (${t.state})`).join("\n");

/* ----------------------------------------------------------------------------- prompt composition */

const TOOL_SCHEMA = `Available tools — reply with exactly one JSON object, {"tool": "<name>", "arguments": {...}}, and nothing else you want kept. A plain answer with no such object is fine too, when nothing needs to change.

- draft_field {field: "objective"|"outputSchema"|"nonGoals", text: string} — write prose into one spec field.
- draft_tasks {titles: string[]} — add several new planned tasks at once, titles only.
- set_task_state {task: string, state: "planned"|"running"|"done"|"abandoned"} — "task" is a task's id or title.
- add_task {title: string, dependsOn?: string[], milestone?: string}
- add_milestone {name: string, due?: string} — due is an ISO date, or omitted.
- add_input {name: string, format?: string, where?: string}
- assign_task {task: string, member: string} — "member" is a team id or name.
- remove_task {task: string}
- rename_project {name: string}
- archive_project {}
- propose_plan {tasks: [...], milestones: [...], team: [...], intent: {...}, gaps: string[]} — see the fuller instructions below when asked to propose a plan.`;

/**
 * Composes a request for an ordinary tool-shaped ask. Mirrors `draftRequest`'s trimmed-context style.
 *
 * `message` and `marker` come first, on their own — a leading `@name` in `message` (this app's existing
 * addressing convention) then stays at the very front of the objective, exactly where it would sit in
 * any other message. The schema and project context that follow are instructions *for the reply*, not
 * part of what the person said, so they trail behind a blank-line separator. This also makes the
 * person's own words trivially recoverable for display: they're always line one of what gets sent.
 */
export function composeToolRequest(project: Project, view: ProjectView, message: string, marker: string): string {
  const lines: string[] = [message, marker, "", "---", TOOL_SCHEMA, ""];
  const objective = project.spec.objective.text.trim();
  if (objective !== "") lines.push(`The project's objective: ${objective}`);
  lines.push("Current tasks:", taskList(project.tasks), "");
  if (project.milestones.length > 0) {
    lines.push(`Milestones: ${project.milestones.map((m) => `${m.milestoneID} — "${m.name}"`).join(", ")}`);
  }
  if (view.team.length > 0) {
    lines.push(`Team: ${view.team.map((m) => `${m.id} (${m.kind})`).join(", ")}`);
  }
  return lines.join("\n");
}

/** The person's own words back out of a composed request — always its first line. */
export const requestedMessage = (request: string): string => request.split("\n")[0] ?? "";

/**
 * The richer context a plan proposal needs: the problem, the team *and* the wider model catalog (not
 * just who is already on the team), compute/time so far, and an explicit instruction to name gaps
 * rather than quietly assume past them.
 */
export function composePlanProposalRequest(
  project: Project,
  view: ProjectView,
  catalog: ModelCatalog | null,
  message: string,
  marker: string,
): string {
  const lines: string[] = [
    message,
    marker,
    "",
    "---",
    TOOL_SCHEMA,
    "",
    "You are being asked to propose a plan. Reply with exactly one propose_plan tool call.",
    "",
    "propose_plan arguments:",
    "  tasks: { ref: string (a short local label you invent, e.g. \"t1\"), title: string,",
    "           dependsOn: string[] (refs of other tasks in this same proposal, or existing task ids),",
    "           estimateHours: number|null, estimateTokens: number|null,",
    "           assignTo: string|null (an existing team id/name, or a catalog model's catalog_id),",
    "           milestoneRef: string|null (a ref from milestones below) }[]",
    "  milestones: { ref: string, name: string, due: string|null (ISO date) }[]",
    "  team: { existingMember: string|null (an existing team id/name), catalogModel: string|null",
    "          (a catalog_id from the model catalog below, for someone not yet on the team),",
    "          role: string }[]",
    "  intent: { tokens: number|null, wallSeconds: number|null, acceleratorSeconds: number|null }",
    "  gaps: string[] — what you had to assume, or could not determine, because the spec doesn't say.",
    "        Never omit this array just because it would be empty is unlikely — name real gaps.",
    "",
  ];
  const objective = project.spec.objective.text.trim();
  lines.push(objective === "" ? "No objective is written yet." : `Objective: ${objective}`);
  if (project.spec.criteria.length > 0) {
    lines.push(`Acceptance criteria: ${project.spec.criteria.map((c) => c.text.text).join("; ")}`);
  }
  lines.push("", "Current tasks:", taskList(project.tasks));
  lines.push(
    "",
    "Current team (people and models already on this project):",
    view.team.length === 0
      ? "(nobody yet)"
      : view.team
          .map((m) => `${m.id} — ${m.kind}, ${m.where}${m.cost ? `, ${m.cost}` : ""}${m.available ? "" : ` — UNAVAILABLE: ${m.reason ?? "unknown reason"}`}`)
          .join("\n"),
  );
  if (catalog && catalog.models.length > 0) {
    lines.push(
      "",
      "Wider model catalog (not yet on the team — candidates you may propose adding):",
      catalog.models
        .map(
          (m) =>
            `${m.catalog_id} — ${m.label}, ${m.local ? "local" : "remote"}, tools:${m.capabilities.tools ?? "unknown"}, ${m.readiness.state}`,
        )
        .join("\n"),
    );
  }
  lines.push(
    "",
    "Compute/time so far intended:",
    `tokens ${project.intent.tokens ?? "unset"}, wall seconds ${project.intent.wallSeconds ?? "unset"}, accelerator seconds ${project.intent.acceleratorSeconds ?? "unset"}`,
  );
  const allowed = view.budget.find((b) => b.key === "wall_seconds");
  if (allowed?.limit) lines.push(`The platform allows up to ${allowed.limit}s wall clock for the current Problem.`);
  return lines.join("\n");
}

/**
 * The one correction round: re-ask with the validation error attached, everything else unchanged —
 * except the marker. A retry is a new run, and correlation depends on every run's marker being unique;
 * reusing the original would let `correlate()`'s "the latest `problem.submitted` for a marker wins"
 * rule silently point the *original*, already-superseded draft at the retry's answer, or vice versa,
 * depending on event order. The marker always sits on line two of a composed request (see
 * `composeToolRequest`/`composePlanProposalRequest`), so swapping it in place keeps the rest byte-for-byte.
 */
export function composeCorrection(originalRequest: string, error: string, marker: string): string {
  const lines = originalRequest.split("\n");
  if (lines.length > 1) lines[1] = marker;
  return `${lines.join("\n")}\n\nYour last reply could not be used: ${error}\nReply again with a single corrected tool call.`;
}

/* --------------------------------------------------------------------------------------- apply */

function actorFor(tool: ToolName, ctx: ToolContext, field?: string): RevisionActor {
  if (tool === "draft_field" || tool === "draft_tasks" || tool === "propose_plan") {
    return { kind: "chat-draft", field: field ?? tool, model: ctx.model };
  }
  return { kind: "chat-command", text: ctx.requestedAs };
}

/**
 * Validate and apply one tool call against the *current* project. Returns `invalid` with a message a
 * correction round can use verbatim — never a partial or guessed apply.
 */
export function applyToolCall(
  call: ToolCall,
  project: Project,
  view: ProjectView,
  catalog: ModelCatalog | null,
  ctx: ToolContext,
): ToolOutcome {
  if (!(TOOL_NAMES as readonly string[]).includes(call.tool)) {
    return { kind: "invalid", error: `"${call.tool}" is not a tool this project offers.` };
  }
  const tool = call.tool as ToolName;
  const args = call.arguments;

  switch (tool) {
    case "draft_field": {
      const field = args["field"];
      if (field !== "objective" && field !== "outputSchema" && field !== "nonGoals") {
        return { kind: "invalid", error: 'draft_field needs "field" to be objective, outputSchema or nonGoals.' };
      }
      const text = str(args["text"]);
      if (text === null) return { kind: "invalid", error: "draft_field needs non-empty text." };
      const authored: Authored = authoredBy(text, { kind: "model", name: ctx.model ?? "a model" }, ctx.now);
      const next: Project = { ...project, spec: { ...project.spec, [field]: authored } };
      return {
        kind: "applied",
        application: { next, summary: `Chat drafted ${field}.`, actor: actorFor(tool, ctx, field) },
      };
    }

    case "draft_tasks": {
      const titles = strArray(args["titles"]).filter((title) => title.trim() !== "");
      if (titles.length === 0) return { kind: "invalid", error: "draft_tasks needs a non-empty titles array." };
      const created: Task[] = titles.map((title) => newTask(title));
      const next: Project = { ...project, tasks: [...project.tasks, ...created] };
      return {
        kind: "applied",
        application: {
          next,
          summary: `Chat added ${created.length} task${created.length === 1 ? "" : "s"} from a draft.`,
          actor: actorFor(tool, ctx, "tasks"),
        },
      };
    }

    case "set_task_state": {
      const ref = str(args["task"]);
      const state = args["state"];
      if (ref === null || (state !== "planned" && state !== "running" && state !== "done" && state !== "abandoned")) {
        return { kind: "invalid", error: 'set_task_state needs "task" and a valid "state".' };
      }
      const found = findTask(project.tasks, ref);
      if (found === null) return { kind: "invalid", error: `No task matches "${ref}". Known tasks:\n${taskList(project.tasks)}` };
      if (found === "ambiguous") return { kind: "invalid", error: `"${ref}" matches more than one task — use its id instead.` };
      const next: Project = {
        ...project,
        tasks: project.tasks.map((t) => (t.taskID === found.taskID ? { ...t, state } : t)),
      };
      return {
        kind: "applied",
        application: { next, summary: `Marked "${found.title}" ${state}.`, actor: actorFor(tool, ctx) },
      };
    }

    case "add_task": {
      const title = str(args["title"]);
      if (title === null) return { kind: "invalid", error: "add_task needs a non-empty title." };
      const dependsOnRefs = strArray(args["dependsOn"]);
      const dependsOn: string[] = [];
      for (const ref of dependsOnRefs) {
        const found = findTask(project.tasks, ref);
        if (found === null || found === "ambiguous") {
          return { kind: "invalid", error: `dependsOn: no single task matches "${ref}".` };
        }
        dependsOn.push(found.taskID);
      }
      let milestoneID: string | null = null;
      const milestoneRef = str(args["milestone"]);
      if (milestoneRef !== null) {
        const found = findMilestone(project.milestones, milestoneRef);
        if (found === null) return { kind: "invalid", error: `No milestone matches "${milestoneRef}".` };
        milestoneID = found.milestoneID;
      }
      const task = { ...newTask(title), dependsOn, milestoneID };
      return {
        kind: "applied",
        application: {
          next: { ...project, tasks: [...project.tasks, task] },
          summary: `Added task "${title}".`,
          actor: actorFor(tool, ctx),
        },
      };
    }

    case "add_milestone": {
      const name = str(args["name"]);
      if (name === null) return { kind: "invalid", error: "add_milestone needs a non-empty name." };
      const due = str(args["due"]);
      if (due !== null && Number.isNaN(Date.parse(due))) {
        return { kind: "invalid", error: `"${due}" is not a date add_milestone can read. Use an ISO date, e.g. 2026-10-01.` };
      }
      const milestone: Milestone = { milestoneID: projectID("milestone"), name, dueISO: due, state: "open", note: null };
      return {
        kind: "applied",
        application: {
          next: { ...project, milestones: [...project.milestones, milestone] },
          summary: `Added milestone "${name}".`,
          actor: actorFor(tool, ctx),
        },
      };
    }

    case "add_input": {
      const name = str(args["name"]);
      if (name === null) return { kind: "invalid", error: "add_input needs a non-empty name." };
      const input = {
        inputID: projectID("input"),
        name,
        modality: "",
        format: str(args["format"]) ?? "",
        where: str(args["where"]) ?? "",
        approximateBytes: null,
        note: null,
      };
      return {
        kind: "applied",
        application: {
          next: { ...project, inputs: [...project.inputs, input] },
          summary: `Added input "${name}".`,
          actor: actorFor(tool, ctx),
        },
      };
    }

    case "assign_task": {
      const taskRef = str(args["task"]);
      const memberRef = str(args["member"]);
      if (taskRef === null || memberRef === null) return { kind: "invalid", error: "assign_task needs both task and member." };
      const found = findTask(project.tasks, taskRef);
      if (found === null) return { kind: "invalid", error: `No task matches "${taskRef}".` };
      if (found === "ambiguous") return { kind: "invalid", error: `"${taskRef}" matches more than one task — use its id instead.` };
      const member = findMember(view.team, memberRef);
      if (member === null) {
        return {
          kind: "invalid",
          error: `"${memberRef}" is not on this project's team. Team: ${view.team.map((m) => m.id).join(", ") || "(nobody yet)"}`,
        };
      }
      const next: Project = {
        ...project,
        tasks: project.tasks.map((t) =>
          t.taskID === found.taskID
            ? { ...t, assignedTo: [{ memberID: member.id, nameAtAssignment: member.name, at: ctx.now }] }
            : t,
        ),
      };
      return {
        kind: "applied",
        application: { next, summary: `Assigned "${found.title}" to ${member.name}.`, actor: actorFor(tool, ctx) },
      };
    }

    case "remove_task": {
      const ref = str(args["task"]);
      if (ref === null) return { kind: "invalid", error: "remove_task needs a task." };
      const found = findTask(project.tasks, ref);
      if (found === null) return { kind: "invalid", error: `No task matches "${ref}".` };
      if (found === "ambiguous") return { kind: "invalid", error: `"${ref}" matches more than one task — use its id instead.` };
      const next: Project = {
        ...project,
        tasks: project.tasks
          .filter((t) => t.taskID !== found.taskID)
          .map((t) => ({ ...t, dependsOn: t.dependsOn.filter((d) => d !== found.taskID) })),
      };
      return { kind: "applied", application: { next, summary: `Removed task "${found.title}".`, actor: actorFor(tool, ctx) } };
    }

    case "rename_project": {
      const name = str(args["name"]);
      if (name === null) return { kind: "invalid", error: "rename_project needs a non-empty name." };
      return {
        kind: "applied",
        application: { next: { ...project, name }, summary: `Renamed to "${name}".`, actor: actorFor(tool, ctx) },
      };
    }

    case "archive_project": {
      return {
        kind: "applied",
        application: {
          next: { ...project, archivedAt: ctx.now },
          summary: `Archived "${project.name}".`,
          actor: actorFor(tool, ctx),
        },
      };
    }

    case "propose_plan":
      return applyPlanProposal(args, project, view, catalog, ctx);
  }
}

/* --------------------------------------------------------------------------- resolving chat drafts */

/** One field's worth of chat drafting: which tag marks its (at most one) retry. */
export const CHAT_FIELD = "chat";
export const RETRY_FIELD = "chat-retry";

export interface DraftApplication {
  /** Which draft this came from — so the chat can gate its inline Undo to only the still-current one. */
  draftID: string;
  /** The project immediately after *this* application — its own history entry, even when several
   *  drafts resolve in the same poll: two requests landing together are still two separate, separately
   *  undoable changes, not one merged one. */
  next: Project;
  summary: string;
  actor: RevisionActor;
  gaps?: string[];
}

/** A `ready` draft whose reply didn't validate, and needs exactly one corrected re-ask. */
export interface NeededCorrection {
  /** The draft this supersedes — marked `discarded` in the returned `drafts`. */
  supersedes: string;
  field: string;
  request: string;
  /** Fresh — never the superseded draft's own marker. See `composeCorrection`. */
  marker: string;
}

export interface ResolvedDrafts {
  /** Same length and order as the input; `ready` entries may have moved on to `accepted`/`failed`/`discarded`. */
  drafts: Draft[];
  /** The project after every successfully-applied tool call in this batch, applied in order. */
  project: Project;
  applied: DraftApplication[];
  corrections: NeededCorrection[];
}

/**
 * What to do with every `ready` draft, in one pass: apply a valid tool call, leave a plain-text reply
 * alone (nothing to do — re-checking it costs nothing and is idempotent), or hand back exactly one
 * correction to ask for. Pure: submitting that correction is the caller's job, because that needs
 * network access this function does not have.
 *
 * Threads `project` through in order rather than resolving each draft against the same stale snapshot,
 * so two requests that both landed between polls do not clobber one another.
 */
export function resolveReadyDrafts(
  drafts: readonly Draft[],
  project: Project,
  view: ProjectView,
  catalog: ModelCatalog | null,
  ctx: { now: string; principalID: string },
): ResolvedDrafts {
  let current = project;
  const applied: DraftApplication[] = [];
  const corrections: NeededCorrection[] = [];

  const nextDrafts = drafts.map((draft): Draft => {
    if (draft.state !== "ready" || draft.text === null) return draft;
    const call = parseToolCall(draft.text);
    if (call === null) return draft; // a plain answer — nothing to apply, nothing to retry

    const outcome = applyToolCall(call, current, view, catalog, {
      now: ctx.now,
      principalID: ctx.principalID,
      model: draft.model,
      requestedAs: draft.request,
    });

    if (outcome.kind === "applied") {
      current = outcome.application.next;
      applied.push(
        outcome.application.gaps === undefined
          ? {
              draftID: draft.draftID,
              next: outcome.application.next,
              summary: outcome.application.summary,
              actor: outcome.application.actor,
            }
          : {
              draftID: draft.draftID,
              next: outcome.application.next,
              summary: outcome.application.summary,
              actor: outcome.application.actor,
              gaps: outcome.application.gaps,
            },
      );
      return { ...draft, state: "accepted" };
    }

    if (draft.field === RETRY_FIELD) {
      // Already the one correction round — give up honestly rather than trying indefinitely.
      return { ...draft, state: "failed", failure: `Couldn't turn this into a change: ${outcome.error}` };
    }
    const marker = newMarker();
    corrections.push({
      supersedes: draft.draftID,
      field: RETRY_FIELD,
      request: composeCorrection(draft.request, outcome.error, marker),
      marker,
    });
    return { ...draft, state: "discarded" };
  });

  return { drafts: nextDrafts, project: current, applied, corrections };
}

function newTask(title: string): Task {
  return {
    taskID: projectID("task"),
    title,
    dependsOn: [],
    assignedTo: [],
    estimate: { hours: null, tokens: null },
    milestoneID: null,
    state: "planned",
    carriedOutBy: [],
    note: null,
  };
}

function applyPlanProposal(
  args: Record<string, unknown>,
  project: Project,
  view: ProjectView,
  catalog: ModelCatalog | null,
  ctx: ToolContext,
): ToolOutcome {
  const rawTasks = Array.isArray(args["tasks"]) ? args["tasks"] : [];
  const rawMilestones = Array.isArray(args["milestones"]) ? args["milestones"] : [];
  const rawTeam = Array.isArray(args["team"]) ? args["team"] : [];
  const gaps = strArray(args["gaps"]);

  /* milestones first, so tasks can reference their refs */
  const milestoneByRef = new Map<string, Milestone>();
  const milestones: Milestone[] = [];
  for (const raw of rawMilestones) {
    if (!isObject(raw)) return { kind: "invalid", error: "Every proposed milestone must be an object." };
    const ref = str(raw["ref"]);
    const name = str(raw["name"]);
    if (ref === null || name === null) return { kind: "invalid", error: "Every proposed milestone needs ref and name." };
    const due = str(raw["due"]);
    if (due !== null && Number.isNaN(Date.parse(due))) {
      return { kind: "invalid", error: `Milestone "${name}": "${due}" is not a readable ISO date.` };
    }
    const milestone: Milestone = { milestoneID: projectID("milestone"), name, dueISO: due, state: "open", note: null };
    milestoneByRef.set(ref, milestone);
    milestones.push(milestone);
  }

  /* tasks: resolve refs (siblings) and existing task ids/titles both */
  const taskByRef = new Map<string, Task>();
  const provisional: { ref: string; task: Task; dependsOnRefs: string[]; milestoneRef: string | null; assignTo: string | null }[] = [];
  for (const raw of rawTasks) {
    if (!isObject(raw)) return { kind: "invalid", error: "Every proposed task must be an object." };
    const ref = str(raw["ref"]);
    const title = str(raw["title"]);
    if (ref === null || title === null) return { kind: "invalid", error: "Every proposed task needs ref and title." };
    if (taskByRef.has(ref)) return { kind: "invalid", error: `Duplicate task ref "${ref}".` };
    const estimate = {
      hours: num(raw["estimateHours"]),
      tokens: num(raw["estimateTokens"]),
    };
    const task: Task = { ...newTask(title), estimate };
    taskByRef.set(ref, task);
    provisional.push({
      ref,
      task,
      dependsOnRefs: strArray(raw["dependsOn"]),
      milestoneRef: str(raw["milestoneRef"]),
      assignTo: str(raw["assignTo"]),
    });
  }

  const tasks: Task[] = [];
  for (const { task, dependsOnRefs, milestoneRef, assignTo } of provisional) {
    const dependsOn: string[] = [];
    for (const depRef of dependsOnRefs) {
      const sibling = taskByRef.get(depRef);
      if (sibling) {
        dependsOn.push(sibling.taskID);
        continue;
      }
      const existing = findTask(project.tasks, depRef);
      if (existing === null || existing === "ambiguous") {
        return { kind: "invalid", error: `Task "${task.title}" depends on "${depRef}", which matches nothing in this proposal or the project.` };
      }
      dependsOn.push(existing.taskID);
    }
    let milestoneID: string | null = null;
    if (milestoneRef !== null) {
      const milestone = milestoneByRef.get(milestoneRef);
      if (!milestone) return { kind: "invalid", error: `Task "${task.title}" names milestone ref "${milestoneRef}", which isn't in this proposal.` };
      milestoneID = milestone.milestoneID;
    }
    let assignedTo = task.assignedTo;
    if (assignTo !== null) {
      const member = findMember(view.team, assignTo);
      if (member) {
        assignedTo = [{ memberID: member.id, nameAtAssignment: member.name, at: ctx.now }];
      } else if (!catalog?.models.some((m) => m.catalog_id === assignTo)) {
        return {
          kind: "invalid",
          error: `Task "${task.title}" is assigned to "${assignTo}", which is neither an existing team member nor a model catalog id.`,
        };
      }
      // A catalog id with no existing team member is a *candidate*, recorded through `team` below, not
      // assigned directly — a task cannot be assigned to somebody not yet on the project.
    }
    tasks.push({ ...task, dependsOn, milestoneID, assignedTo });
  }

  /* team candidates: validated, recorded as gaps-adjacent notes rather than silently added as members —
     adding a person/model to the team is itself a decision, so a proposal *names* who it thinks should
     join and leaves adding them to a person, the same way a draft never overwrites what somebody typed. */
  const teamNotes: string[] = [];
  for (const raw of rawTeam) {
    if (!isObject(raw)) return { kind: "invalid", error: "Every proposed team entry must be an object." };
    const existingRef = str(raw["existingMember"]);
    const catalogRef = str(raw["catalogModel"]);
    const role = str(raw["role"]) ?? "contributor";
    if (existingRef !== null) {
      const member = findMember(view.team, existingRef);
      if (!member) return { kind: "invalid", error: `Proposed team member "${existingRef}" is not on this project's team.` };
      teamNotes.push(`${member.name} as ${role}`);
    } else if (catalogRef !== null) {
      const model = catalog?.models.find((m) => m.catalog_id === catalogRef);
      if (!model) return { kind: "invalid", error: `Proposed team member "${catalogRef}" is not in the model catalog.` };
      teamNotes.push(`${model.label} (not yet added) as ${role}`);
    } else {
      return { kind: "invalid", error: "Every proposed team entry needs existingMember or catalogModel." };
    }
  }

  const rawIntent = isObject(args["intent"]) ? args["intent"] : {};
  const intent: SpendIntent = {
    tokens: num(rawIntent["tokens"]) ?? project.intent.tokens,
    wallSeconds: num(rawIntent["wallSeconds"]) ?? project.intent.wallSeconds,
    acceleratorSeconds: num(rawIntent["acceleratorSeconds"]) ?? project.intent.acceleratorSeconds,
    external: project.intent.external,
  };

  const allGaps = teamNotes.length > 0 ? [...gaps, `Proposed team, not yet added: ${teamNotes.join("; ")}`] : gaps;

  const next: Project = { ...project, tasks: [...project.tasks, ...tasks], milestones: [...project.milestones, ...milestones], intent };
  const summary = `Chat proposed a plan: ${tasks.length} task${tasks.length === 1 ? "" : "s"}, ${milestones.length} milestone${milestones.length === 1 ? "" : "s"}${allGaps.length > 0 ? `, ${allGaps.length} gap${allGaps.length === 1 ? "" : "s"} flagged` : ""}.`;
  return {
    kind: "applied",
    application: {
      next,
      summary,
      actor: { kind: "chat-draft", field: "propose_plan", model: ctx.model },
      gaps: allGaps,
    },
  };
}
