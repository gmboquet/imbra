import type { Example, Scope } from "./training.js";
import type { ToolCallExample } from "./tool-trace.js";
import { distillationPairs, worthImitating } from "./tool-trace.js";
import type { ModelClass } from "./tiers.js";

export function renderCall(tool: string, args: Record<string, unknown>): string {

  const ordered: Record<string, unknown> = {};
  for (const key of Object.keys(args).sort()) ordered[key] = args[key];
  return JSON.stringify({ tool, arguments: ordered });
}

export function formatterPrompt(task: string, tools: readonly string[]): string {
  return [
    "Emit exactly one tool call as JSON, and nothing else.",
    "",
    `Available tools: ${tools.join(", ")}`,
    "",
    'Answer with an object of the form {"tool": "<name>", "arguments": {...}}.',
    "",
    `Task: ${task}`,
  ].join("\n");
}

export function toolsIn(calls: readonly ToolCallExample[]): string[] {
  return [...new Set(calls.map((c) => c.tool))].sort();
}

export interface FormatterCorpusOptions {

  scope?: Scope;
  persona?: string;

  tools?: readonly string[];

  distil?: { teacher: ModelClass; student: ModelClass };
}

export function formatterExamples(
  calls: readonly ToolCallExample[],
  options: FormatterCorpusOptions = {},
): Example[] {

  const usable = options.distil
    ? distilled(calls, options.distil.teacher, options.distil.student)
    : worthImitating(calls);
  const tools = options.tools ?? toolsIn(calls);
  const seen = new Set<string>();
  const examples: Example[] = [];
  for (const call of usable) {
    const input = formatterPrompt(call.task, tools);
    const output = renderCall(call.tool, call.arguments);

    if (output.length > MAX_EXAMPLE_OUTPUT || input.length > MAX_EXAMPLE_INPUT) continue;
    if (input.length + output.length > MAX_EXAMPLE_SEQUENCE) continue;
    const key = `${input}${output}`;
    if (seen.has(key)) continue;
    seen.add(key);
    examples.push({
      input,
      output,

      label: "verified",
      evidence: [
        { path: `tool:${call.tool}`, state: call.wellFormed ? "well-formed" : "malformed" },
        { path: `tool:${call.tool}`, state: call.succeeded ? "succeeded" : "failed" },
      ],
      modelClass: call.modelClass,
      persona: options.persona ?? "tool-call-formatter",
      scope: options.scope ?? "private",
      ...(call.model ? { dispatch: { provider: "observed", model: call.model } } : {}),
    });
  }
  return examples;
}

export const MIN_FORMATTER_TASKS = 12;

export const MAX_EXAMPLE_OUTPUT = 2_000;

export const MAX_EXAMPLE_INPUT = 8_000;

export const MAX_EXAMPLE_SEQUENCE = 7_000;

export function enoughToFit(
  examples: readonly Example[],

  offered = 0,
): { ok: boolean; because: string } {
  const tasks = new Set(examples.map((e) => e.input));
  if (examples.length === 0) {

    return {
      ok: false,
      because:
        offered > 0
          ? `none of the ${offered} recorded calls qualified: the filter kept nothing`
          : "no calls worth imitating have been recorded yet",
    };
  }
  if (tasks.size < MIN_FORMATTER_TASKS) {
    return {
      ok: false,
      because:
        `${tasks.size} distinct tasks against a minimum of ${MIN_FORMATTER_TASKS}. ` +
        "Fitting this would produce a number that reads like a measurement and is not one.",
    };
  }
  return { ok: true, because: `${examples.length} examples across ${tasks.size} distinct tasks` };
}

function distilled(
  calls: readonly ToolCallExample[],
  teacher: ModelClass,
  student: ModelClass,
): ToolCallExample[] {
  const byKey = new Map(calls.map((c) => [`${c.task}${c.tool}`, c]));
  return distillationPairs(calls, teacher, student).flatMap((pair) => {
    const source = byKey.get(`${pair.task}${pair.tool}`);
    if (!source) return [];
    return [{
      ...source,
      arguments: pair.arguments,
      modelClass: student,

      model: source.model,
    }];
  });
}

export function parseToolCall(text: string): { tool: string; arguments: Record<string, unknown> } | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object") return null;
  const row = parsed as Record<string, unknown>;
  const tool = row["tool"];
  const args = row["arguments"];
  if (typeof tool !== "string" || tool === "") return null;
  if (args === null || typeof args !== "object" || Array.isArray(args)) return null;
  return { tool, arguments: args as Record<string, unknown> };
}
