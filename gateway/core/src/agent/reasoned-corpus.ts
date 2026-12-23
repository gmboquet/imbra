import { MAX_EXAMPLE_INPUT, renderCall, toolsIn } from "./formatter-corpus.js";
import type { Example, Scope } from "./training.js";
import type { ToolCallExample } from "./tool-trace.js";
import { worthImitating } from "./tool-trace.js";

export const MAX_REASON = 240;

export const MIN_REASONED_EXAMPLES = 60;

export const REASONED_EVAL_TOKENS = 320;

export function briefly(reasoning: string, most = MAX_REASON): string {
  const flattened = reasoning.replace(/\s+/g, " ").trim();
  if (flattened.length <= most) return flattened;
  const cut = flattened.slice(0, most);

  const stop = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
  if (stop > most * 0.6) return cut.slice(0, stop + 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > most * 0.6 ? cut.slice(0, space) : cut).trimEnd()}...`;
}

export function reasonedPrompt(task: string, tools: readonly string[]): string {
  return [
    "Say in one or two sentences why a tool is the right one here, then emit exactly one tool call as JSON.",
    "",
    `Available tools: ${tools.join(", ")}`,
    "",
    'End with an object of the form {"tool": "<name>", "arguments": {...}}.',
    "",
    `Task: ${task}`,
  ].join("\n");
}

export interface ReasonedCorpusOptions {

  tools?: readonly string[];

  most?: number;
  persona?: string;

  scope?: Scope;
}

export function reasonedExamples(
  calls: readonly ToolCallExample[],
  options: ReasonedCorpusOptions = {},
): Example[] {

  const reasoned = worthImitating(calls).filter(
    (call) => typeof call.reasoning === "string" && call.reasoning.trim() !== "",
  );
  const tools = options.tools ?? toolsIn(reasoned);
  const seen = new Set<string>();
  const examples: Example[] = [];

  for (const call of reasoned) {
    const input = reasonedPrompt(call.task, tools);
    if (input.length > MAX_EXAMPLE_INPUT) continue;
    const reason = briefly(call.reasoning as string, options.most ?? MAX_REASON);
    if (reason === "") continue;

    if (/[{}]/.test(reason)) continue;
    const output = `${reason}\n${renderCall(call.tool, call.arguments)}`;

    const key = `${input}\u0000${output}`;
    if (seen.has(key)) continue;
    seen.add(key);
    examples.push({
      input,
      output,

      label: "verified",
      evidence: [
        { path: `tool:${call.tool}`, state: call.wellFormed ? "well-formed" : "malformed" },
        { path: `tool:${call.tool}`, state: call.succeeded ? "succeeded" : "failed" },

        {
          path: "reason",
          state: reason.length < (call.reasoning as string).trim().length ? "trimmed" : "whole",
        },
      ],
      modelClass: call.modelClass,
      persona: options.persona ?? "tool-call-reasoner",
      scope: options.scope ?? "private",
      ...(call.model ? { dispatch: { provider: "observed", model: call.model } } : {}),
    });
  }
  return examples;
}

export function whyNotReasoned(calls: readonly ToolCallExample[], needed: number): string | null {
  const withReason = worthImitating(calls).filter(
    (c) => typeof c.reasoning === "string" && c.reasoning.trim() !== "",
  ).length;
  if (withReason >= needed) return null;
  if (calls.length === 0) return "Nothing has been recorded yet, so there is nothing to learn from.";
  return (
    `${withReason} of ${calls.length.toLocaleString("en")} recorded calls carry the reasoning that ` +
    `chose them, against the ${needed} needed. Reasoning comes from harnesses whose models think out ` +
    `loud; importing more history is what raises this.`
  );
}
