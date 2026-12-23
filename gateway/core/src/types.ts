export type Role = "system" | "user" | "assistant" | "tool";

export interface TextBlock {
  type: "text";
  text: string;
}

export interface ToolUseBlock {
  type: "tool_use";

  id: string;
  name: string;
  input: Record<string, unknown>;
}

export interface ToolResultBlock {
  type: "tool_result";
  toolUseId: string;
  content: string;
  isError?: boolean;
}

export type ContentBlock = TextBlock | ToolUseBlock | ToolResultBlock;

export interface Message {
  role: Role;
  content: ContentBlock[];

  reasoning?: string;
}

export type JSONSchema = Record<string, unknown>;

export interface ToolSpec {
  name: string;
  description: string;
  parameters: JSONSchema;
}

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
}

export interface RequestContextReceipt {
  basis: "utf8_bytes_div_3_plus_framing";
  windowTokens?: number;
  inputLimit: number;
  estimatedBefore: number;
  estimatedAfter: number;
  droppedMessages: number;

  shortenedToolCalls?: number;

  visibleToolResults?: string[];
}

export interface TokenAccountingReceipt {
  schema: "imbra.token-accounting/1";
  ledgerId: string;
  revision: number;
  requestId: string;
  phase: "reserved" | "settled";
  provider: string;
  model: string;
  servedModel?: string;
  modelVersion?: string;
  dispatched: boolean;
  responseObserved: boolean;
  promptEstimate: number;
  outputReservation: number;
  reported: Usage;
  completeness: "pending" | "complete" | "partial" | "missing";
  chargedTokens: number;
  reportedTokens: number;
  conservativeTokens: number;
  debitedTokens: number;
  reservedTokens: number;
  remainingTokens: number;
  limit: number;
  overshootTokens: number;
  missingUsageCalls: number;
  context: RequestContextReceipt;

  finishing?: boolean;
  allocation?: { id: string; label: string; limit: number; debitedTokens: number; reservedTokens: number; remainingTokens: number };
}

export type StopReason = "end" | "tool_use" | "max_tokens" | "error";

export interface CompletionRequest {
  model: string;
  system?: string;
  messages: Message[];
  tools?: ToolSpec[];

  requiredTool?: string;
  maxTokens?: number;
  reasoningEffort?: "none" | "enabled" | "low" | "high" | "max";

  contextWindow?: number;
  workingContextTokens?: number;
  temperature?: number;

  seed?: number;
  signal?: AbortSignal;
}

export interface CompletionResult {
  content: ContentBlock[];
  stopReason: StopReason;

  admittedTools?: readonly string[];
  usage?: Usage;

  reasoning?: string;

  modelVersion?: string;

  servedModel?: string;
}

export interface DispatchRecord {
  provider: string;
  model: string;
  temperature?: number;
  seed?: number;

  modelVersion?: string;

  servedModel?: string;
}

export type StreamEvent =
  | { type: "text"; text: string }

  | { type: "reasoning"; text: string }
  | { type: "tool_use"; block: ToolUseBlock }
  | { type: "usage"; usage: Usage }
  | { type: "usage_accounting"; accounting: TokenAccountingReceipt }
  | { type: "error"; message: string };

export interface Provider {

  managesRequestContext?: boolean;
  readonly id: string;
  readonly defaultModel: string;
  stream(req: CompletionRequest): AsyncGenerator<StreamEvent, CompletionResult, void>;
}

export function textBlock(text: string): TextBlock {
  return { type: "text", text };
}

export function userText(text: string): Message {
  return { role: "user", content: [textBlock(text)] };
}

export function messageText(message: Message): string {
  return message.content
    .filter((b): b is TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
}
