import type { AgentEvent } from "./events.js";
import type { ModelClass } from "./tiers.js";
import { typedByAPerson } from "./harness-history.js";

export interface ToolCallExample {

  task: string;
  tool: string;
  arguments: Record<string, unknown>;

  wellFormed: boolean;

  succeeded: boolean;

  approved: boolean | null;

  reasoning?: string;
  modelClass: ModelClass;
  model: string;
  recordedAt: string;

  underPolicy?: boolean;
}

export interface ToolCallReliability {
  modelClass: ModelClass;
  calls: number;
  wellFormed: number;
  succeeded: number;

  rejected: number;
  wellFormedRate: number | null;
  successRate: number | null;
}

export function flattenDelegationEvents(events: readonly AgentEvent[]): AgentEvent[] {
  const out: AgentEvent[] = [];
  for (const event of events) {
    if (event.type === "delegation_event") {
      out.push(...flattenDelegationEvents([event.event]));
      continue;
    }
    out.push(event);
  }
  return out;
}

export function toolCallsFromEvents(
  events: readonly AgentEvent[],
  rootTask: string,
  rootDispatch: { modelClass: ModelClass; model: string },
  now: () => string = () => new Date().toISOString(),
): ToolCallExample[] {
  const examples: ToolCallExample[] = [];

  const pending = new Map<string, ToolCallExample>();

  const recovered = new Set<string>();
  const approvals = new Map<string, boolean>();

  let underPolicy = false;

  let reasoning = "";

  let task = rootTask;
  let modelClass = rootDispatch.modelClass;
  let model = rootDispatch.model;
  const stack: Array<{ task: string; modelClass: ModelClass; model: string }> = [];

  for (const event of flattenDelegationEvents(events)) {
    switch (event.type) {
      case "delegation_start":
        stack.push({ task, modelClass, model });
        task = event.task ?? task;
        modelClass = event.modelClass;
        model = event.model;
        break;
      case "delegation_end": {
        const previous = stack.pop();
        if (previous) ({ task, modelClass, model } = previous);
        break;
      }
      case "narrated_call_recovered":
        recovered.add(event.name);
        break;
      case "reasoning":

        reasoning += event.text;
        break;
      case "assistant_text":

        if (reasoning !== "" && event.text.trim() !== "") reasoning = reasoning.trimEnd();
        break;
      case "tool_preference_applied":

        underPolicy = true;
        break;
      case "approval_decided":

        approvals.set(event.tool, event.granted);
        break;
      case "tool_call":
        pending.set(event.id, {
          task,
          tool: event.name,
          arguments: event.input,
          wellFormed: !recovered.delete(event.name),
          succeeded: false,
          approved: approvals.has(event.name) ? (approvals.get(event.name) as boolean) : null,
          modelClass,
          model,
          recordedAt: now(),

          ...(reasoning.trim() !== "" ? { reasoning: reasoning.trim() } : {}),

          ...(underPolicy ? { underPolicy: true } : {}),
        });
        break;
      case "tool_result": {
        const call = pending.get(event.id);
        if (!call) break;
        pending.delete(event.id);

        if (approvals.has(event.name)) call.approved = approvals.get(event.name) as boolean;
        examples.push({ ...call, succeeded: event.isError !== true });

        reasoning = "";
        break;
      }
      default:
        break;
    }
  }
  return examples;
}

export function toolCallReliability(examples: readonly ToolCallExample[]): ToolCallReliability[] {
  const classes = [...new Set(examples.map((e) => e.modelClass))];
  return classes.map((modelClass) => {
    const mine = examples.filter((e) => e.modelClass === modelClass);
    const wellFormed = mine.filter((e) => e.wellFormed).length;
    const succeeded = mine.filter((e) => e.succeeded).length;
    return {
      modelClass,
      calls: mine.length,
      wellFormed,
      succeeded,

      rejected: mine.filter((e) => e.approved === false).length,
      wellFormedRate: mine.length === 0 ? null : wellFormed / mine.length,
      successRate: mine.length === 0 ? null : succeeded / mine.length,
    };
  });
}

export function worthImitating(examples: readonly ToolCallExample[]): ToolCallExample[] {

  return examples.filter(
    (e) => e.wellFormed && e.succeeded && e.approved !== false && typedByAPerson(e.task),
  );
}

export function distillationPairs(
  examples: readonly ToolCallExample[],
  teacher: ModelClass,
  student: ModelClass,
): { task: string; tool: string; arguments: Record<string, unknown> }[] {
  const teacherCalls = examples.filter((e) => e.modelClass === teacher);
  const failedTasks = new Set(
    teacherCalls.filter((e) => !e.wellFormed || !e.succeeded || e.approved === false).map((e) => e.task),
  );

  const studentTasks = new Set(examples.filter((e) => e.modelClass === student).map((e) => e.task));

  const seen = new Set<string>();
  const pairs: { task: string; tool: string; arguments: Record<string, unknown> }[] = [];
  for (const example of worthImitating(teacherCalls)) {
    if (failedTasks.has(example.task) || !studentTasks.has(example.task)) continue;
    const key = `${example.task}\u0000${example.tool}\u0000${JSON.stringify(example.arguments)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push({ task: example.task, tool: example.tool, arguments: example.arguments });
  }
  return pairs;
}

export function renderToolCallReliability(rows: readonly ToolCallReliability[]): string {
  if (rows.length === 0) return "No tool calls have been recorded.";
  return rows
    .map((r) => {
      const wf = r.wellFormedRate === null ? "—" : `${(r.wellFormedRate * 100).toFixed(0)}%`;
      const ok = r.successRate === null ? "—" : `${(r.successRate * 100).toFixed(0)}%`;
      const refused = r.rejected > 0 ? `, ${r.rejected} refused` : "";
      return `${r.modelClass}: ${r.calls} call(s), ${wf} well-formed, ${ok} succeeded${refused}`;
    })
    .join("; ");
}

export async function readToolCalls(path: string): Promise<ToolCallExample[]> {
  const { readFile } = await import("node:fs/promises");
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return [];
  }
  const out: ToolCallExample[] = [];
  for (const line of raw.split("\n")) {
    const text = line.trim();
    if (!text) continue;
    try {
      const parsed = JSON.parse(text) as ToolCallExample;

      if (typeof parsed.task === "string" && typeof parsed.tool === "string" && parsed.arguments) {
        out.push(parsed);
      }
    } catch {

    }
  }
  return out;
}

export interface ToolCompetence {
  modelClass: ModelClass;

  model: string;
  tool: string;
  calls: number;
  wellFormed: number;
  succeeded: number;

  judged: number;

  successRate: number | null;
  wellFormedRate: number | null;
}

export const MIN_TOOL_OBSERVATIONS = 5;

export function toolCompetence(examples: readonly ToolCallExample[]): ToolCompetence[] {
  const groups = new Map<string, ToolCallExample[]>();
  for (const example of examples) {
    const key = [example.modelClass, example.model, example.tool].join("\u001f");
    const held = groups.get(key);
    if (held) held.push(example);
    else groups.set(key, [example]);
  }
  const out: ToolCompetence[] = [];
  for (const [key, mine] of groups) {
    const [modelClass, model, tool] = key.split("\u001f") as [ModelClass, string, string];
    const wellFormed = mine.filter((e) => e.wellFormed).length;

    const judged = mine.filter((e) => e.approved !== false);
    const succeeded = judged.filter((e) => e.succeeded).length;
    const enough = judged.length >= MIN_TOOL_OBSERVATIONS;
    out.push({
      modelClass,
      model,
      tool,
      calls: mine.length,
      wellFormed,
      succeeded,
      judged: judged.length,
      successRate: enough ? succeeded / judged.length : null,
      wellFormedRate: mine.length >= MIN_TOOL_OBSERVATIONS ? wellFormed / mine.length : null,
    });
  }
  return out.sort((a, b) => a.model.localeCompare(b.model) || a.tool.localeCompare(b.tool));
}

export function competenceOf(
  rows: readonly ToolCompetence[],
  model: string,
): (tool: string) => { calls: number; successRate: number | null; wellFormedRate: number | null } | undefined {

  const byTool = new Map<string, { calls: number; wellFormed: number; succeeded: number; judged: number }>();
  for (const row of rows) {
    if (row.model !== model) continue;
    const held = byTool.get(row.tool) ?? { calls: 0, wellFormed: 0, succeeded: 0, judged: 0 };
    held.calls += row.calls; held.wellFormed += row.wellFormed; held.succeeded += row.succeeded; held.judged += row.judged ?? row.calls;
    byTool.set(row.tool, held);
  }
  return (tool) => {
    const row = byTool.get(tool);
    if (!row) return undefined;
    return {
      calls: row.calls,
      successRate: row.judged >= MIN_TOOL_OBSERVATIONS ? row.succeeded / row.judged : null,
      wellFormedRate: row.calls >= MIN_TOOL_OBSERVATIONS ? row.wellFormed / row.calls : null,
    };
  };
}

export function whyNoPairs(
  examples: readonly ToolCallExample[],
  teacher: ModelClass,
  student: ModelClass,
): string | undefined {
  if (distillationPairs(examples, teacher, student).length > 0) return undefined;
  const teacherTasks = new Set(examples.filter((e) => e.modelClass === teacher).map((e) => e.task));
  const studentTasks = new Set(examples.filter((e) => e.modelClass === student).map((e) => e.task));
  if (teacherTasks.size === 0) return `nothing has run on the ${teacher} rung`;
  if (studentTasks.size === 0) return `nothing has run on the ${student} rung`;
  const shared = [...teacherTasks].filter((t) => studentTasks.has(t));
  if (shared.length === 0) {
    return (
      `the two rungs share no task: ${teacher} saw ${teacherTasks.size} and ${student} saw ` +
      `${studentTasks.size}, with no overlap. In this runtime the lead works on the objective and its ` +
      "delegates work on the pieces it split that objective into, so the rungs do not meet on the same " +
      "text unless the same piece is deliberately run on both. More traffic will not change this."
    );
  }
  return `the ${teacher} rung got every shared task wrong somewhere, so it has nothing to teach about them`;
}
