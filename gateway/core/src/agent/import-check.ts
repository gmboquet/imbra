import { parseToolCall } from "./formatter-corpus.js";
import type { Example } from "./training.js";

export function recheckFormatterExample(example: Example): boolean {

  const claimsShape = example.evidence.some((e) => e.state === "well-formed");
  if (!claimsShape) return false;
  const call = parseToolCall(example.output);
  if (!call) return false;

  return example.evidence.some((e) => e.path === `tool:${call.tool}`);
}
