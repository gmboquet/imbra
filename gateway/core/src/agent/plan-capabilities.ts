import type { Capability } from "./cheap-router.js";
import type { DelegationRequest } from "./delegate.js";
import { listPersonas } from "./personas.js";
import { asksForPicture } from "./picture-intent.js";

export type PieceCapability = Capability | "image_generation";

const CAPABILITIES: readonly PieceCapability[] = ["vision", "tools", "audio", "long_context", "image_generation"];

export function isCapability(value: unknown): value is PieceCapability {
  return typeof value === "string" && (CAPABILITIES as readonly string[]).includes(value);
}

const SEEN = /\.(png|jpe?g|gif|bmp|webp|tiff?|heic|pdf)$/i;

const HEARD = /\.(wav|mp3|m4a|aac|flac|ogg|opus|mp4|mov|mkv|webm)$/i;

const LOOKS = /\b(look at|read|describe|caption|inspect|examine|interpret|what(?:'s| is) in)\b[^.!?]{0,40}\b(image|picture|photo|figure|screenshot|scan|diagram|chart|plot)\b/i;

const LISTENS = /\b(transcribe|listen to|diarise|diarize|caption)\b[^.!?]{0,40}\b(recording|audio|call|meeting|interview|tape|track)\b/i;

export function neededCapabilities(request: DelegationRequest): PieceCapability[] {
  const needed = new Set<PieceCapability>();
  for (const declared of (request as { capabilities?: readonly unknown[] }).capabilities ?? []) {
    if (isCapability(declared)) needed.add(declared);
  }
  const task = request.task ?? "";
  if (asksForPicture(task)) needed.add("image_generation");
  if (LOOKS.test(task) || (request.contextFiles ?? []).some((path) => SEEN.test(path))) needed.add("vision");
  if (LISTENS.test(task) || (request.contextFiles ?? []).some((path) => HEARD.test(path))) needed.add("audio");
  if ((request.produces ?? []).length > 0 || request.check !== undefined) needed.add("tools");
  return [...needed];
}

export interface Available {
  capabilities: ReadonlySet<PieceCapability>;

  tools: ReadonlySet<string>;

  delegate?: (persona: string, model?: string) => DelegateSurface | undefined;
}

export interface DelegateSurface {

  tools: ReadonlySet<string>;

  model?: string;

  accepts: ReadonlySet<string>;

  carries: ReadonlySet<string>;
}

export const REACHED_THROUGH: Readonly<Partial<Record<PieceCapability, { tool: string; input?: string }>>> = {
  vision: { tool: "describe_image", input: "image" },
  audio: { tool: "transcribe_audio", input: "audio" },
  image_generation: { tool: "generate_image" },
};

export function availableFrom(input: {
  roles: readonly { role: string; model: string; available?: boolean; connected?: boolean }[];

  speech?: boolean;

  vision?: boolean;
  tools: readonly string[];
}): Available {
  const serves = (role: string): boolean =>
    input.roles.some((entry) => entry.role === role && entry.model.trim() !== "" && entry.available !== false && entry.connected !== false);
  const capabilities = new Set<PieceCapability>(["tools", "long_context"]);
  if (input.vision ?? serves("vision")) capabilities.add("vision");
  if (input.speech === true) capabilities.add("audio");
  if (serves("image_generation")) capabilities.add("image_generation");
  return { capabilities, tools: new Set(input.tools) };
}

export interface PlanGap {

  id: string;
  kind: "capability" | "tool";
  missing: string;

  because: string;

  fill: string;

  delegate?: { persona: string; lacks: string };
}

const FILLS: Record<PieceCapability, string> = {
  image_generation:
    "install a picture model in the model roster (a roster entry with role image_generation and weights on disk)",
  vision:
    "run a local model that can see (ollama pull a vision model, and declare it for the vision role in the model roster)",
  audio:
    "nominate a transcriber (IMBRA_GATEWAY_SPEECH), or hand this piece a transcript instead of a recording",
  tools:
    "configure a model that emits real tool calls rather than describing them — `preflight` says which bindings do",
  long_context:
    "give the piece less to read, or configure a model with a larger context window",
};

function delegateLacks(capability: PieceCapability, surface: DelegateSurface, persona: string): string | undefined {
  if (capability === "tools") {
    return surface.tools.size > 0 ? undefined : `its model is bound without tool calls, so the ${persona} delegate would describe the work rather than do it`;
  }
  const route = REACHED_THROUGH[capability];
  if (!route) return undefined;
  if (surface.tools.has(route.tool)) return undefined;
  if (route.input !== undefined && surface.accepts.has(route.input) && surface.carries.has(route.input)) return undefined;
  const model = surface.model ?? "its model";
  if (route.input !== undefined && surface.accepts.has(route.input)) {
    return `${model} takes ${route.input === "image" ? "pictures" : "sound"}, but a delegate is handed its task as ${[...surface.carries].join(" and ")} and the ${persona} persona does not hold ${route.tool}`;
  }
  if (capability === "image_generation") {
    return `${route.tool} is lent only to the session a person started, never to a delegate`;
  }
  return `the ${persona} persona does not hold ${route.tool}, and ${model} is handed ${[...surface.carries].join(" and ")} only`;
}

function delegateFill(capability: PieceCapability, holders: readonly string[]): string {
  const route = REACHED_THROUGH[capability];
  if (capability === "tools") return "bind this persona's class to a model that emits tool calls, or give the piece to a persona on one";
  if (capability === "image_generation") return `make the picture in this session with ${route?.tool ?? "the picture tool"} rather than delegating it`;
  const who = holders.length === 0 ? "" : ` (${holders.join(", ")})`;
  return capability === "vision"
    ? `give the piece to a persona that holds ${route?.tool}${who}, or put a description of the picture in its task`
    : `give the piece to a persona that holds ${route?.tool}${who}, or put a transcript in its task`;
}

export function planGaps(requests: readonly DelegationRequest[], available: Available): PlanGap[] {
  const gaps: PlanGap[] = [];

  const holders = (tool: string): string[] =>
    listPersonas().filter((persona) => persona.tier !== "lead" && (persona.tools ?? [tool]).includes(tool)).map((persona) => persona.name);
  for (const request of requests) {
    const id = request.id ?? request.task.slice(0, 40);
    const surface = available.delegate?.(request.persona, request.model);
    if (request.produces?.length && surface && surface.tools.size > 0 && !["write", "edit", "bash", "python"].some(name => surface.tools.has(name))) {
      gaps.push({ id, kind: "tool", missing: "write", because: request.task.slice(0, 120),
        fill: "use a persona with file-writing tools (such as data or modeling), or request a text review and save it in the parent",
        delegate: { persona: request.persona, lacks: "this persona cannot create the files declared in produces" } });
    }
    for (const capability of neededCapabilities(request)) {
      if (!available.capabilities.has(capability)) {
        gaps.push({ id, kind: "capability", missing: capability, because: request.task.slice(0, 120), fill: FILLS[capability] });
        continue;
      }
      const lacks = surface ? delegateLacks(capability, surface, request.persona) : undefined;
      if (lacks === undefined) continue;
      gaps.push({
        id, kind: "capability", missing: capability, because: request.task.slice(0, 120),
        fill: delegateFill(capability, holders(REACHED_THROUGH[capability]?.tool ?? "")),
        delegate: { persona: request.persona, lacks },
      });
    }
    for (const tool of (request as { tools?: readonly string[] }).tools ?? []) {
      if ((surface?.tools ?? available.tools).has(tool)) continue;
      if (surface && available.tools.has(tool)) {

        const others = holders(tool).filter((name) => name !== request.persona);
        gaps.push({
          id, kind: "tool", missing: tool, because: request.task.slice(0, 120),
          fill: others.length > 0 ? `give the piece to a persona that holds it (${others.join(", ")}), or plan it without the tool` : "plan the piece without it",
          delegate: { persona: request.persona, lacks: `the ${request.persona} persona is not given "${tool}"` },
        });
        continue;
      }
      gaps.push({
        id, kind: "tool", missing: tool, because: request.task.slice(0, 120),
        fill: `register the tool "${tool}" (a skill, an MCP server, or a built-in), or plan the piece without it`,
      });
    }
  }
  return gaps;
}

export function gapsInWords(gaps: readonly PlanGap[]): string {
  if (gaps.length === 0) return "";
  const lines = gaps.map((gap) =>
    gap.delegate
      ? gap.kind === "capability"
        ? `  "${gap.id}" needs to ${said(gap.missing as PieceCapability)}, which this machine can do and the ${gap.delegate.persona} delegate cannot: ${gap.delegate.lacks}. To fill it: ${gap.fill}.`
        : `  "${gap.id}" names the tool "${gap.missing}", which is registered here and not handed on: ${gap.delegate.lacks}. To fill it: ${gap.fill}.`
      : gap.kind === "capability"
        ? `  "${gap.id}" needs to ${said(gap.missing as PieceCapability)}, which nothing here can do. To fill it: ${gap.fill}.`
        : `  "${gap.id}" names the tool "${gap.missing}", which is not registered here. To fill it: ${gap.fill}.`,
  );
  return (
    `${gaps.length === 1 ? "One piece of this plan" : `${gaps.length} pieces of this plan`} cannot run on this machine:\n` +
    `${lines.join("\n")}\n` +
    "Fill the gap, or re-plan those pieces without the missing ability — the rest of the plan stands."
  );
}

function said(capability: PieceCapability): string {
  switch (capability) {
    case "image_generation": return "make a picture";
    case "vision": return "look at a picture";
    case "audio": return "listen to a recording";
    case "tools": return "call tools rather than describe them";
    case "long_context": return "read more at once than any model here accepts";
  }
}
