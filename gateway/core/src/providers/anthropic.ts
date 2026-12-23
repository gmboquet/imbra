import Anthropic from "@anthropic-ai/sdk";
import type { ProviderConfig } from "../config.js";
import type {
  CompletionRequest,
  CompletionResult,
  ContentBlock,
  Message,
  Provider,
  StopReason,
  StreamEvent,
  Usage,
} from "../types.js";

interface AnthropicMessage {
  role: "user" | "assistant";
  content: unknown[];
}

export function toAnthropicMessages(messages: Message[]): AnthropicMessage[] {
  const out: AnthropicMessage[] = [];
  for (const msg of messages) {

    const role: "user" | "assistant" = msg.role === "assistant" ? "assistant" : "user";
    const content = msg.content.map((b) => {
      if (b.type === "text") return { type: "text", text: b.text };
      if (b.type === "tool_use") return { type: "tool_use", id: b.id, name: b.name, input: b.input };
      return { type: "tool_result", tool_use_id: b.toolUseId, content: b.content, is_error: b.isError };
    });
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...content);
    else out.push({ role, content });
  }
  return out;
}

export function mapStop(reason: string | null | undefined): StopReason {
  if (reason === "tool_use") return "tool_use";
  if (reason === "max_tokens") return "max_tokens";
  return "end";
}

export function createAnthropicProvider(cfg: ProviderConfig): Provider {
  const client = new Anthropic({ maxRetries: 0, apiKey: cfg.apiKey, ...(cfg.baseURL ? { baseURL: cfg.baseURL } : {}),
    ...(cfg.strictRedirects ? { fetch: ((url: unknown, init: unknown) => fetch(String(url), { ...(init as RequestInit), redirect: "error" })) as unknown as NonNullable<ConstructorParameters<typeof Anthropic>[0]>["fetch"] } : {}) });
  return {
    id: cfg.id,
    defaultModel: cfg.defaultModel,
    async *stream(req: CompletionRequest): AsyncGenerator<StreamEvent, CompletionResult, void> {
      if (req.requiredTool && !req.tools?.some(t => t.name === req.requiredTool)) throw new Error("Required tool is not offered.");
      if (req.reasoningEffort && req.reasoningEffort !== "none") throw new Error("Explicit thinking policy is not implemented for this Anthropic adapter; use a supported provider.");
      const tools = req.tools?.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters as Anthropic.Tool.InputSchema,
      }));

      const stream = client.messages.stream(
        {
          model: req.model,
          max_tokens: req.maxTokens ?? 4096,
          ...(req.system ? { system: req.system } : {}),
          messages: toAnthropicMessages(req.messages) as Anthropic.MessageParam[],
          ...(tools && tools.length ? { tools } : {}),
          ...(req.requiredTool ? { tool_choice: { type: "tool" as const, name: req.requiredTool } } : {}),
          ...(req.temperature != null ? { temperature: req.temperature } : {}),
        },
        { signal: req.signal },
      );

      const blocks = new Map<number, ContentBlock>();
      const partialJson = new Map<number, string>();
      let stopReason: StopReason = "end";
      const usage: Usage = {};

      for await (const ev of stream as AsyncIterable<any>) {
        if (ev.type === "message_start") {
          usage.inputTokens = ev.message?.usage?.input_tokens;
        } else if (ev.type === "content_block_start") {
          const cb = ev.content_block;
          if (cb.type === "text") blocks.set(ev.index, { type: "text", text: cb.text ?? "" });
          else if (cb.type === "tool_use") {
            blocks.set(ev.index, { type: "tool_use", id: cb.id, name: cb.name, input: {} });
            partialJson.set(ev.index, "");
          }
        } else if (ev.type === "content_block_delta") {
          const d = ev.delta;
          if (d.type === "text_delta") {
            const b = blocks.get(ev.index);
            if (b?.type === "text") b.text += d.text;
            yield { type: "text", text: d.text };
          } else if (d.type === "input_json_delta") {
            partialJson.set(ev.index, (partialJson.get(ev.index) ?? "") + (d.partial_json ?? ""));
          }
        } else if (ev.type === "content_block_stop") {
          const b = blocks.get(ev.index);
          if (b?.type === "tool_use") {
            const raw = partialJson.get(ev.index) ?? "";
            try {
              b.input = raw ? JSON.parse(raw) : {};
            } catch {
              b.input = {};
            }
            yield { type: "tool_use", block: b };
          }
        } else if (ev.type === "message_delta") {
          if (ev.delta?.stop_reason) stopReason = mapStop(ev.delta.stop_reason);
          if (ev.usage?.output_tokens != null) usage.outputTokens = ev.usage.output_tokens;
        }
      }

      yield { type: "usage", usage };
      const ordered = [...blocks.keys()]
        .sort((a, b) => a - b)
        .map((k) => blocks.get(k)!)
        .filter((b) => !(b.type === "text" && b.text === ""));
      return { content: ordered, stopReason, usage };
    },
  };
}
