import type { Problem, Program, ResourceBudget } from "@imbra/client-contracts";
import { spanOf } from "./extent.js";
import { layout as programLayout, type ProgramNode } from "./decomposition.js";
import type { ResearchRun } from "./research-run.js";
import type { EventEnvelope } from "@imbra/client-contracts";
import type { Modality } from "./modalities.js";
import type { DataInput, Milestone, Task } from "./project-store.js";
import { t } from "./i18n.js";

/**
 * A project, in the two halves it actually has.
 *
 * The platform owns the Problem, the Program, the budget and who may spend it. This client owns how a
 * person organises work across those: which conversations belong together, what they call a milestone,
 * and who they have decided is on this. Keeping the halves apart is not bureaucracy — it is the
 * difference between a panel that shows a budget and a panel that appears to set one. A client cannot
 * authorise itself, so anything here that would change a platform-owned number is composed as a
 * request and sent through the same route a person's own words take.
 *
 * Everything measured is measured. A budget line with no meter against it reads as *not measured*
 * rather than as zero, because a progress bar sitting at zero is a claim that nothing has been spent.
 */

export interface TeamMember {
  id: string;
  name: string;
  /** A person, an agent with a role, or a model that can be addressed directly. */
  kind: "person" | "agent" | "model";
  /** Where the work happens, which is what decides whether giving it work spends money. */
  where: "this machine" | "off this machine" | "unknown";
  /** What it costs to send work here, in the provider's own words. `null` when nothing said. */
  cost: string | null;
  available: boolean;
  /** Why not, when not. An unavailable member with no reason is a dead end on screen. */
  reason: string | null;
}

export interface BudgetLine {
  key: keyof ResourceBudget;
  label: string;
  units: string;
  /** What the Problem allows. `0` from the platform means unset, which is not the same as none. */
  limit: number | null;
  /**
   * What has been spent, when something measured it.
   *
   * `null` is the ordinary case for most lines and it must render as "not measured". A bar at zero
   * against a limit of twenty thousand tokens says the run used none, which is a measurement nobody
   * made.
   */
  used: number | null;
  measuredBy: string | null;
}

export interface ProjectView {
  problemID: string;
  objective: string;
  outputSchema: string;
  /** The acceptance criteria, which are the specification the run is judged against. */
  acceptance: Array<{ key: string; value: string }>;
  requiresEvidence: boolean;
  evidence: string[];
  team: TeamMember[];
  budget: BudgetLine[];
  /** Program nodes, laid out by `decomposition.ts`, so the plan is not re-derived here. */
  planRows: ReturnType<typeof programLayout>;
}

const BUDGET_LABELS: Array<{ key: keyof ResourceBudget; label: string; units: string }> = [
  { key: "tokens", label: "Tokens", units: "tokens" },
  { key: "cost", label: "Money", units: "in the account's currency" },
  { key: "wall_seconds", label: "Wall clock", units: "s" },
  { key: "cpu_seconds", label: "CPU", units: "s" },
  { key: "accelerator_seconds", label: "Accelerator", units: "s" },
  { key: "memory_bytes", label: "Memory", units: "bytes" },
  { key: "storage_bytes", label: "Storage", units: "bytes" },
  { key: "network_bytes", label: "Network", units: "bytes" },
  { key: "child_depth", label: "Delegation depth", units: "levels" },
];

/**
 * Pair each budget line with whatever measured it.
 *
 * Only three of the nine lines have a meter anywhere in this application today, and the honest thing is
 * to say which three. Wall clock comes from the run's own elapsed time; the tool share of it comes from
 * the call durations; nothing measures tokens, money, memory, storage or network from here, so those
 * lines say so rather than drawing an empty bar.
 */
export function budgetLines(budget: ResourceBudget | null, run: ResearchRun | null): BudgetLine[] {
  return BUDGET_LABELS.map(({ key, label, units }) => {
    const raw = budget?.[key];
    const limit = typeof raw === "number" && raw > 0 ? raw : null;
    let used: number | null = null;
    let measuredBy: string | null = null;
    if (key === "wall_seconds" && run?.elapsedSeconds !== null && run?.elapsedSeconds !== undefined) {
      used = run.elapsedSeconds;
      measuredBy = "the run's own clock";
    }
    if (key === "cpu_seconds" && run?.toolSeconds !== null && run?.toolSeconds !== undefined) {
      // Named for what it is. Tool seconds are not CPU seconds — a call waiting on a socket spends
      // neither — so this line says which number is standing in for which.
      used = run.toolSeconds;
      measuredBy = "seconds inside tools, which is not the same as CPU time";
    }
    return { key, label, units, limit, used, measuredBy };
  });
}

/**
 * What the run spent where nobody was watching.
 *
 * The gap between wall clock and tool seconds is the model and the verifier. It is usually the majority
 * of a run and no existing view shows it at all, which is how a run can spend three hundred seconds on
 * sockets that never opened and still look like it was working.
 */
export function unattributedSeconds(run: ResearchRun | null): number | null {
  if (!run || run.elapsedSeconds === null || run.toolSeconds === null) return null;
  return Math.max(0, run.elapsedSeconds - run.toolSeconds);
}

export interface AddressableLike {
  name: string;
  kind?: string;
  where?: string;
  detail?: string;
  available?: boolean;
  reason?: string | null;
}

/**
 * The team, from what this workspace can actually reach.
 *
 * People come from the session's principals, agents and models from what the daemon publishes about
 * the machine it runs on. A model that cannot be reached is listed with its reason rather than hidden,
 * for the same argument the modality list makes: a capability nobody can find does not exist, and a
 * shortage nobody can see cannot be fixed.
 */
export function readTeam(
  principals: readonly string[],
  addressable: readonly AddressableLike[],
): TeamMember[] {
  const people: TeamMember[] = principals.map((id) => ({
    id,
    name: id.replace(/^user:/, ""),
    kind: "person",
    where: "unknown",
    cost: null,
    available: true,
    reason: null,
  }));
  const rest: TeamMember[] = addressable.map((entry) => ({
    id: entry.name,
    name: entry.name,
    kind: entry.kind === "agent" ? "agent" : "model",
    where:
      entry.where === "local"
        ? "this machine"
        : entry.where === "remote"
          ? "off this machine"
          : "unknown",
    cost: entry.detail ?? null,
    available: entry.available !== false,
    reason: entry.reason ?? null,
  }));
  return [...people, ...rest];
}

/**
 * How the team splits between what costs money and what does not.
 *
 * The single most useful sentence about cost in a workspace like this one, and it needs no pricing
 * data: work sent off the machine bills and work kept on it does not.
 */
export function costSplit(team: readonly TeamMember[]): { local: number; remote: number; unknown: number } {
  return {
    local: team.filter((member) => member.kind !== "person" && member.where === "this machine").length,
    remote: team.filter((member) => member.kind !== "person" && member.where === "off this machine").length,
    unknown: team.filter((member) => member.kind !== "person" && member.where === "unknown").length,
  };
}

/**
 * Build the panel's model from what the client already holds.
 *
 * Nothing is fetched here and nothing is invented. Where a field is absent the view carries an empty
 * value the panel can say something honest about.
 */
export function projectView(input: {
  problem: Problem | null;
  program: Program | null;
  run: ResearchRun | null;
  principals: readonly string[];
  addressable: readonly AddressableLike[];
}): ProjectView {
  const acceptance = Object.entries(input.problem?.acceptance ?? {}).map(([key, raw]) => ({
    key,
    value: typeof raw === "object" && raw !== null ? JSON.stringify(raw) : String(raw),
  }));
  return {
    problemID: input.problem?.problem_id ?? "",
    objective: input.problem?.objective ?? "",
    outputSchema: input.problem?.output_schema ?? "",
    acceptance,
    requiresEvidence: input.problem?.acceptance?.["requires_evidence"] === true,
    evidence: input.problem?.evidence ?? [],
    team: readTeam(input.principals, input.addressable),
    budget: budgetLines(input.problem?.budget ?? null, input.run),
    planRows: programLayout((input.program?.nodes ?? []) as unknown as ProgramNode[]),
  };
}

/**
 * The sentence a budget change becomes.
 *
 * A client cannot authorise itself, and no pinned contract carries a "change the budget" command — so
 * the panel does not pretend to have one. It composes the request in words and hands it to the same
 * transport a person's own message uses, where it is subject to the same decision every other
 * consequential effect is. That is slower than a slider and it is the only honest version.
 */
export function budgetRequest(line: BudgetLine, wanted: number): string {
  const from = line.limit === null ? "unset" : `${line.limit} ${line.units}`;
  return `Please raise the ${line.label.toLowerCase()} budget from ${from} to ${wanted} ${line.units} for this problem.`;
}


/* ------------------------------------------------------------------------------- the data formats */

/**
 * Whether this machine can read an input, measured rather than assumed.
 *
 * Three states, and the third is the one that matters. `modalities.ts` already reads what the daemon
 * *measured* about the machine it runs on, including the rows that cannot run and why. Matching a
 * declared input against that list gives:
 *
 *   - **readable** — a row covers this format and the row is available;
 *   - **unreadable** — a row covers it and says what is missing;
 *   - **unmatched** — nothing in the published list covers it at all.
 *
 * "This machine cannot read it" and "nobody has said whether this machine can read it" are different
 * findings, and a project planned on the wrong one discovers it at the worst possible moment. Folding
 * the third into the second would be exactly that mistake.
 */
export type InputReadiness = "readable" | "partial" | "unverified" | "unreadable" | "unmatched";

export interface InputMatch {
  input: DataInput;
  readiness: InputReadiness;
  /** The modality row that covered it, when one did. */
  modality: string | null;
  /** What reads it, or what is missing. Empty when unmatched — nothing was said either way. */
  detail: string;
}

/** Formats are written as `.segy`, `SEGY`, `segy` and `GeoTIFF`; none of those should miss the others. */
const normalise = (value: string): string => value.trim().toLowerCase().replace(/^\./, "");

export function matchInput(input: DataInput, modalities: readonly Modality[]): InputMatch {
  const format = normalise(input.format);
  const modality = normalise(input.modality);
  const row =
    modalities.find((candidate) => (candidate.formats.some((f) => normalise(f) === format) || candidate.formatSupport?.some((f) => normalise(f.format) === format)) && format !== "") ??
    modalities.find((candidate) => normalise(candidate.modality) === modality && modality !== "");
  if (!row) {
    return {
      input,
      readiness: "unmatched",
      modality: null,
      detail: "",
    };
  }
  const support = (row.formatSupport ?? []).filter((item) => format !== "" && normalise(item.format) === format);
  if (support.length > 0) {
    const available = support.filter((item) => item.available === true);
    const decoded = support.every((item) => item.available && item.levels.includes("decoded"));
    const detail = support.map((item) => {
      const scope = item.variant ? `${item.format} (${item.variant})` : item.format;
      const level = item.available
        ? item.levels.map((value) => value.replaceAll("_", " ")).join(", ") || "support level not stated"
        : item.available === false ? "unavailable" : "availability unstated";
      return `${scope}: ${level}${item.limitation ? ` — ${item.limitation}` : ""}`;
    }).join("; ");
    return { input, modality: row.modality,
      readiness: decoded ? "readable" : available.length > 0 ? "partial" : support.every((item) => item.available === false) ? "unreadable" : "unverified",
      detail: `${row.by ? `Advertised by ${row.by}. ` : "Advertised capability. "}${detail}. Actual file decoding is not established by this match.`,
    };
  }
  if (row.available) return {
    input, readiness: "unverified", modality: row.modality,
    detail: `${row.by ? `${row.by} is available, but` : "A reader is available, but"} this gateway has not stated decoding support for this input's format or variant.`,
  };
  return {
    input, readiness: "unreadable", modality: row.modality,
    detail: row.missing ?? "this machine cannot read it, and did not say why",
  };
}

export const matchInputs = (
  inputs: readonly DataInput[],
  modalities: readonly Modality[],
): InputMatch[] => inputs.map((input) => matchInput(input, modalities));

/** A format-level capability summary, never a record of completed file reads. */
export function inputSummary(matches: readonly InputMatch[]): string {
  if (matches.length === 0) return t("project.noInputsDeclared");
  const total = (readiness: InputReadiness): number => matches.filter((m) => m.readiness === readiness).length;
  const readable = total("readable");
  const parts = [t("project.ofHaveAdvertisedDecodingSupport", { readable, length: matches.length })];
  if (total("partial") > 0) parts.push(`${total("partial")} have partial or variant-dependent support`);
  if (total("unverified") > 0) parts.push(`${total("unverified")} have no stated format-level decoding support`);
  if (total("unreadable") > 0) parts.push(`${total("unreadable")} cannot be read with the advertised readers`);
  if (total("unmatched") > 0) parts.push(`${total("unmatched")} match nothing this machine has described`);
  return t("project.thisIsACapabilityCheck", { join: parts.join(" · ") });
}

/* ---------------------------------------------------------------------------------- the work plan */

/**
 * Tasks in the shape `decomposition.ts` lays out.
 *
 * Adapted rather than reimplemented. That module already gets right the two facts a flat list loses —
 * what waits on what, and how deep a piece sits — and it is already tested against cycles and against
 * dependencies pointing outside the set. A second implementation here would be a second thing to keep
 * correct.
 */
export const tasksAsNodes = (tasks: readonly Task[]): ProgramNode[] =>
  tasks.map((task) => ({
    node_id: task.taskID,
    operation: task.title,
    capability: null,
    dependencies: task.dependsOn,
    // A task never opens a problem of its own; delegation is the program's notion, not the plan's.
    child_problem: null,
  }));

export interface PlanRollup {
  total: number;
  byState: Record<Task["state"], number>;
  /** How many carry an estimate at all. Counted, because a total over half a plan is a smaller lie. */
  estimated: number;
  /** And how many state each figure, because the two totals have two different denominators. */
  estimatedHours: number;
  estimatedTokens: number;
  hours: number;
  tokens: number;
}

export function rollUp(tasks: readonly Task[]): PlanRollup {
  const byState: Record<Task["state"], number> = { planned: 0, running: 0, done: 0, abandoned: 0 };
  /*
   * Counted separately, because they are two different sums.
   *
   * One task estimating hours and another estimating tokens made `estimated` 2 of 2, and the note
   * read "from 2 of 2 tasks. The other 0 carry no estimate and are not counted as zero" — while each
   * total had taken the other's unstated figure as zero. A promise not to substitute, printed over a
   * substitution.
   */
  let estimated = 0;
  let estimatedHours = 0;
  let estimatedTokens = 0;
  let hours = 0;
  let tokens = 0;
  for (const task of tasks) {
    byState[task.state] += 1;
    if (task.estimate.hours !== null || task.estimate.tokens !== null) estimated += 1;
    if (task.estimate.hours !== null) { estimatedHours += 1; hours += task.estimate.hours; }
    if (task.estimate.tokens !== null) { estimatedTokens += 1; tokens += task.estimate.tokens; }
  }
  return { total: tasks.length, byState, estimated, estimatedHours, estimatedTokens, hours, tokens };
}

/* ----------------------------------------------------------------------------------- the timeline */

export interface TimelineRow {
  milestone: Milestone;
  tasks: Task[];
  rollup: PlanRollup;
  /** Days past due for an open milestone. `null` when it is not late or has no date. */
  overdueDays: number | null;
  /**
   * Set when the milestone says met and its tasks disagree.
   *
   * Shown rather than resolved: the panel is not entitled to overrule either the person who marked it
   * met or the tasks that are still planned, and hiding the disagreement is how a plan drifts from
   * what is happening.
   */
  disagreement: string | null;
}

export interface Timeline {
  dated: TimelineRow[];
  /** Milestones nobody has dated. Shown above the axis — hiding them is how a commitment goes missing. */
  undated: TimelineRow[];
  /** The axis, always containing today even when every date is in the past. */
  fromMs: number;
  toMs: number;
}

const DAY = 86_400_000;

export function buildTimeline(
  milestones: readonly Milestone[],
  tasks: readonly Task[],
  nowISO: string,
): Timeline {
  const now = Date.parse(nowISO);
  const today = Number.isFinite(now) ? now : Date.now();
  const rowOf = (milestone: Milestone): TimelineRow => {
    const mine = tasks.filter((task) => task.milestoneID === milestone.milestoneID);
    const rollup = rollUp(mine);
    const due = milestone.dueISO === null ? NaN : Date.parse(milestone.dueISO);
    const late = milestone.state === "open" && Number.isFinite(due) && due < today;
    const unfinished = rollup.total - rollup.byState.done - rollup.byState.abandoned;
    return {
      milestone,
      tasks: mine,
      rollup,
      overdueDays: late ? Math.floor((today - due) / DAY) : null,
      disagreement:
        milestone.state === "met" && unfinished > 0
          ? `marked met · ${unfinished} of ${rollup.total} tasks still open`
          : null,
    };
  };

  const rows = milestones.map(rowOf);
  const dated = rows
    .filter((row) => row.milestone.dueISO !== null && Number.isFinite(Date.parse(row.milestone.dueISO)))
    .sort((a, b) => Date.parse(a.milestone.dueISO!) - Date.parse(b.milestone.dueISO!));
  const undated = rows.filter((row) => !dated.includes(row));

  const stamps = dated.map((row) => Date.parse(row.milestone.dueISO!));
  const span = spanOf(stamps);
  const earliest = Math.min(today, span?.low ?? today);
  const latest = Math.max(today, span?.high ?? today);
  // A span of zero is a division by zero in the renderer and an axis nobody can read. A fortnight
  // either side of a single date is the smallest window that still shows where today sits.
  const pad = Math.max(DAY * 3, (latest - earliest) * 0.08);
  return { dated, undated, fromMs: earliest - pad, toMs: latest + pad };
}

/* ------------------------------------------------------------------------------- what was spent */

/** Loaded legacy reports or versioned runtime accounting; neither establishes a bill. */
export interface RunSpend {
  accounting?: import("./token-usage.js").TokenUsage;
  runID: string;
  inputTokens: number | null;
  outputTokens: number | null;
  /** The daemon's own figure, summed over the models a run selected. `null` when it reported none. */
  cost: number | null;
  models: string[];
}

import { tokenCount, tokenUsageByRun } from "./token-usage.js";

export function spendByRun(events: readonly EventEnvelope[]): Map<string, RunSpend> {
  const out = new Map<string, RunSpend>();
  const held = (runID: string): RunSpend => {
    const existing = out.get(runID);
    if (existing) return existing;
    const fresh: RunSpend = { runID, inputTokens: null, outputTokens: null, cost: null, models: [] };
    out.set(runID, fresh);
    return fresh;
  };
  const accounting = tokenUsageByRun(events);
  for (const [runID, usage] of accounting) held(runID).accounting = usage;
  const seen = new Set<string>();
  for (const event of events) {
    const id = JSON.stringify([event.stream_id, event.event_id]);
    if (seen.has(id)) continue;
    seen.add(id);
    const payload = event.payload as Record<string, unknown>;
    if (event.event_type === "usage") {
      const usage = payload["usage"];
      if (typeof usage !== "object" || usage === null) continue;
      const bag = usage as Record<string, unknown>;
      const row = held(event.subject_id);
      // New receipts own this run; legacy usage events may mirror the same calls.
      if (row.accounting) continue;
      if (tokenCount(bag["inputTokens"])) row.inputTokens = (row.inputTokens ?? 0) + bag["inputTokens"];
      if (tokenCount(bag["outputTokens"])) row.outputTokens = (row.outputTokens ?? 0) + bag["outputTokens"];
      continue;
    }
    if (event.event_type === "model_selected") {
      const row = held(event.subject_id);
      const model = payload["model"];
      if (typeof model === "string" && !row.models.includes(model)) row.models.push(model);
      const cost = payload["estimated_cost"];
      // Selection-time estimates are not measured provider charges.
      if (typeof cost === "number" && Number.isFinite(cost) && cost >= 0) row.cost = (row.cost ?? 0) + cost;
    }
  }
  return out;
}
