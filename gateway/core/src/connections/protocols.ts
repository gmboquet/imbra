import type { ProtocolDefinition } from "./types.js";
import { COMPUTE_PROTOCOLS } from "./compute-adapters.js";
import { SEARCH_PROTOCOLS } from "./search-engines.js";
import { HUB_PROTOCOLS } from "./hub-token.js";

export const CONNECTION_PROTOCOLS: ProtocolDefinition[] = [
  { protocol: "openai", category: "model", label: "OpenAI compatible (OpenAI, Ollama, vLLM, LM Studio, custom)", operations: ["test", "list"], credential_fields: ["api_key"], option_fields: [] },
  { protocol: "anthropic", category: "model", label: "Anthropic Messages", operations: ["test", "list"], credential_fields: ["api_key"], option_fields: [] },
  { protocol: "local-knowledge", category: "knowledge", label: "Local Mixle knowledge file store", operations: ["test", "list", "query"], credential_fields: [], option_fields: ["path"] },
  { protocol: "mixle-knowledge", category: "knowledge", label: "Remote Mixle knowledge API", operations: ["test", "query"], credential_fields: ["api_key"], option_fields: [] },
  { protocol: "qdrant", category: "vector", label: "Qdrant REST", operations: ["test", "list", "query"], credential_fields: ["api_key"], option_fields: ["collection", "vector_name"] },
  { protocol: "chroma", category: "vector", label: "Chroma v2 REST", operations: ["test", "list", "query"], credential_fields: ["api_key"], option_fields: ["tenant", "database", "collection"] },
  ...COMPUTE_PROTOCOLS,

  { protocol: "mcp-stdio", category: "tool", label: "MCP server (a command on this machine)", operations: ["test", "list"], credential_fields: ["env"], option_fields: ["args", "cwd"] },

  ...SEARCH_PROTOCOLS,

  ...HUB_PROTOCOLS,
];
