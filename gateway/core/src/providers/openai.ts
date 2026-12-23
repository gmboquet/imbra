import OpenAI from "openai";
import type { ProviderConfig } from "../config.js";
import type {
  CompletionRequest,
  CompletionResult,
  ContentBlock,
  Message,
  Provider,
  StopReason,
  StreamEvent,
  ToolUseBlock,
  Usage,
} from "../types.js";

export function toOpenAIMessages(system: string | undefined, messages: Message[]): any[] {
  const out: any[] = [];
  if (system) out.push({ role: "system", content: system });
  for (const msg of messages) {
    if (msg.role === "tool") {
      for (const b of msg.content) {
        if (b.type === "tool_result") {
          out.push({ role: "tool", tool_call_id: b.toolUseId, content: b.content });
        }
      }
      continue;
    }
    if (msg.role === "assistant") {
      const text = msg.content
        .filter((b) => b.type === "text")
        .map((b) => (b as { text: string }).text)
        .join("");
      const toolCalls = msg.content
        .filter((b): b is ToolUseBlock => b.type === "tool_use")
        .map((b) => ({
          id: b.id,
          type: "function",
          function: { name: b.name, arguments: JSON.stringify(b.input ?? {}) },
        }));
      out.push({
        role: "assistant",
        content: text || (msg.reasoning !== undefined ? "" : null),
        ...(msg.reasoning !== undefined ? { reasoning_content: msg.reasoning } : {}),
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      });
      continue;
    }

    const text = msg.content
      .filter((b) => b.type === "text")
      .map((b) => (b as { text: string }).text)
      .join("");
    out.push({ role: msg.role, content: text });
  }
  return out;
}

export function mapStop(reason: string | null | undefined): StopReason {
  if (reason === "tool_calls" || reason === "function_call") return "tool_use";
  if (reason === "length") return "max_tokens";
  return "end";
}

interface PartialToolCall {
  id: string;
  name: string;
  args: string;
}

const NON_INFORMATIVE_FINGERPRINTS = new Set(["fp_ollama"]);

export function reasoningParameters(baseURL: string | undefined, effort: CompletionRequest["reasoningEffort"], model = ""): Record<string, unknown> {
  if (effort == null) return {};
  if (!["none", "enabled", "low", "high", "max"].includes(effort)) throw new Error("Unsupported explicit reasoning policy.");
  const host = new URL(baseURL ?? "https://api.openai.com/v1").hostname;
  if (host === "api.deepseek.com") return { thinking: { type: effort === "none" ? "disabled" : "enabled" }, ...(!["none", "enabled"].includes(effort) ? { reasoning_effort: effort } : {}) };
  if (["api.moonshot.cn", "api.moonshot.ai"].includes(host)) {
    if (/^kimi-k(?:2\.7-code|3)/.test(model)) {
      if (effort === "none") throw new Error(`${model} requires thinking; choose enabled instead of none.`);
      if (effort === "enabled") return {};
      if (model.startsWith("kimi-k3")) return { reasoning_effort: effort };
      throw new Error(`${model} does not support adjustable reasoning effort; choose enabled.`);
    }
    if (model === "kimi-k2.6") {
      if (!["none", "enabled"].includes(effort)) throw new Error(`${model} supports enabled or none, not adjustable reasoning effort.`);
      return { thinking: effort === "none" ? { type: "disabled" } : { type: "enabled", keep: "all" } };
    }
  }
  if (effort === "enabled") throw new Error("This provider requires a supported explicit effort level, not enabled.");
  return { reasoning_effort: effort };
}

export function toolChoiceParameters(baseURL: string | undefined, req: CompletionRequest): Record<string, unknown> {
  if (!req.requiredTool) return {};
  const host = new URL(baseURL ?? "https://api.openai.com/v1").hostname;
  if (req.reasoningEffort !== "none" && host === "api.deepseek.com") return {};
  if (req.reasoningEffort !== "none" && ["api.moonshot.cn", "api.moonshot.ai"].includes(host) && /^kimi-k[23]/.test(req.model)) {
    if (req.tools?.length !== 1) throw new Error("Thinking-mode finalization requires one offered tool.");

    return {};
  }
  return { tool_choice: { type: "function", function: { name: req.requiredTool } } };
}

export function createOpenAIProvider(cfg: ProviderConfig): Provider {
  const client = new OpenAI({
    maxRetries: 0,
    ...(cfg.strictRedirects ? { fetch: ((url: unknown, init: unknown) => {
      const request = init as RequestInit;
      const headers = new Headers(request.headers);
      if (cfg.omitAuthorization) headers.delete("authorization");
      return fetch(String(url), { ...request, headers, redirect: "error" });
    }) as unknown as NonNullable<ConstructorParameters<typeof OpenAI>[0]>["fetch"] } : {}),
    apiKey: cfg.apiKey ?? "unset",
    ...(cfg.baseURL ? { baseURL: cfg.baseURL } : {}),
  });
  return {
    id: cfg.id,
    defaultModel: cfg.defaultModel,
    async *stream(req: CompletionRequest): AsyncGenerator<StreamEvent, CompletionResult, void> {
      if (req.requiredTool && !req.tools?.some(t => t.name === req.requiredTool)) throw new Error("Required tool is not offered.");
      const tools = req.tools?.map((t) => ({
        type: "function" as const,
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));

      const stream = await client.chat.completions.create(
        {
          model: req.model,
          messages: toOpenAIMessages(req.system, req.messages),
          ...(tools && tools.length ? { tools } : {}),
          ...toolChoiceParameters(cfg.baseURL, req),
          ...(req.temperature != null ? { temperature: req.temperature } : {}),
          ...(req.seed != null ? { seed: req.seed } : {}),
          ...(req.maxTokens != null ? { max_tokens: req.maxTokens } : {}),
          ...reasoningParameters(cfg.baseURL, req.reasoningEffort, req.model),
          stream: true,
          stream_options: { include_usage: true },
        },
        { signal: req.signal },
      );

      let text = "";
      const toolCalls = new Map<number, PartialToolCall>();
      let stopReason: StopReason = "end";
      const usage: Usage = {};
      let modelVersion: string | undefined;

      let servedModel: string | undefined;

      let reasoning = "";

      for await (const chunk of stream) {
        const choice = chunk.choices?.[0];
        if (chunk.usage) {
          usage.inputTokens = chunk.usage.prompt_tokens;
          usage.outputTokens = chunk.usage.completion_tokens;
        }
        if (chunk.system_fingerprint && !NON_INFORMATIVE_FINGERPRINTS.has(chunk.system_fingerprint)) {
          modelVersion = chunk.system_fingerprint;
        }
        if (chunk.model && chunk.model !== req.model) servedModel = chunk.model;
        if (!choice) continue;
        const delta = choice.delta;
        if (delta?.content) {

          const piece = text.trim() === "" ? delta.content.replace(/^(\s*)<\/think>\s*/, "$1") : delta.content;
          if (piece !== "") {
            text += piece;
            yield { type: "text", text: piece };
          }
        }

        const thought = (delta as { reasoning?: unknown; reasoning_content?: unknown } | undefined);
        const thinking =
          typeof thought?.reasoning === "string"
            ? thought.reasoning
            : typeof thought?.reasoning_content === "string"
              ? thought.reasoning_content
              : "";
        if (thinking !== "") {
          reasoning += thinking;
          yield { type: "reasoning", text: thinking };
        }
        for (const tc of delta?.tool_calls ?? []) {
          const idx = tc.index ?? 0;
          const cur = toolCalls.get(idx) ?? { id: "", name: "", args: "" };
          if (tc.id) cur.id = tc.id;
          if (tc.function?.name) cur.name = tc.function.name;
          if (tc.function?.arguments) cur.args += tc.function.arguments;
          toolCalls.set(idx, cur);
        }
        if (choice.finish_reason) stopReason = mapStop(choice.finish_reason);
      }

      const content: ContentBlock[] = [];
      if (text) content.push({ type: "text", text });
      for (const idx of [...toolCalls.keys()].sort((a, b) => a - b)) {
        const tc = toolCalls.get(idx)!;
        let input: Record<string, unknown> = {};
        try {
          input = tc.args ? JSON.parse(tc.args) : {};
        } catch {
          input = {};
        }
        const block: ToolUseBlock = {
          type: "tool_use",
          id: tc.id || `call_${idx}`,
          name: tc.name,
          input,
        };
        content.push(block);
        yield { type: "tool_use", block };
      }

      yield { type: "usage", usage };
      return {
        content,
        stopReason,
        usage,
        ...(modelVersion ? { modelVersion } : {}),
        ...(servedModel ? { servedModel } : {}),

        ...(reasoning !== "" ? { reasoning } : {}),
      };
    },
  };
}
