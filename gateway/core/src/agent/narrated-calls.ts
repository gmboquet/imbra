import type { ContentBlock, ToolUseBlock } from "../types.js";

interface NarratedShape {
  name?: unknown;
  arguments?: unknown;
  input?: unknown;
  parameters?: unknown;
}

function unfence(text: string): string {
  const t = text.trim();
  const m = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/.exec(t);
  return (m ? m[1]! : t).trim();
}

export function soleJsonObject(text: string): Record<string, unknown> | undefined {
  return soleObject(text) as Record<string, unknown> | undefined;
}

function soleObject(text: string): NarratedShape | undefined {

  try {
    const body = unfence(text);
    const candidates = body.split(/```(?:json)?/g).map((s) => s.trim()).filter(Boolean);
    const parsed: string[] = [];
    for (const c of candidates.length ? candidates : [body]) {
      if (!c.startsWith("{") || !c.endsWith("}")) return undefined;
      parsed.push(c);
    }
    const distinct = new Set(parsed.map((p) => JSON.stringify(JSON.parse(p))));
    if (distinct.size !== 1) return undefined;
    const value = JSON.parse(parsed[0]!) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as NarratedShape) : undefined;
  } catch {
    return undefined;
  }
}

export interface NarratedCall {
  name: string;
  input: Record<string, unknown>;
}

export function recoverNarratedCall(
  content: ContentBlock[],
  knownTools: ReadonlySet<string>,
): NarratedCall | undefined {
  if (content.some((b) => b.type === "tool_use")) return undefined;
  const text = content
    .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("");
  if (!text.trim()) return undefined;
  const obj = soleObject(text);
  if (!obj || typeof obj.name !== "string" || !knownTools.has(obj.name)) return undefined;
  const raw = obj.arguments ?? obj.input ?? obj.parameters ?? {};

  const args = Array.isArray(raw) && raw.length === 1 ? raw[0] : raw;
  if (!args || typeof args !== "object" || Array.isArray(args)) return undefined;
  return { name: obj.name, input: args as Record<string, unknown> };
}

export function narratedCallName(content: ContentBlock[], knownTools: ReadonlySet<string>): string | undefined {
  if (content.some((b) => b.type === "tool_use")) return undefined;
  const text = content
    .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("");
  if (!text.trim()) return undefined;
  const obj = soleObject(text);
  if (!obj || typeof obj.name !== "string" || !knownTools.has(obj.name)) return undefined;
  return obj.name;
}

export function asToolUse(call: NarratedCall, id: string): ToolUseBlock {
  return { type: "tool_use", id, name: call.name, input: call.input };
}

export function needsCallRescue(model: string | null, narrators: ReadonlySet<string>): boolean {
  return model !== null && narrators.has(model);
}
