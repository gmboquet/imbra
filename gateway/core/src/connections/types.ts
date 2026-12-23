export type ConnectionCategory = "model" | "knowledge" | "vector" | "compute" | "tool" | "search" | "hub";
export type ConnectionOperation = "test" | "list" | "query";
export type ConnectionCredentials = Record<string, string>;
export interface ModelCapabilities {
  input_modalities: Array<"text" | "image" | "audio" | "video">;
  output_modalities: Array<"text" | "image" | "audio">;
  tools: boolean;
  embeddings: boolean;
  context_window: number | null;
}
export interface ConnectionRecord {
  connection_id: string;
  label: string;
  category: ConnectionCategory;
  protocol: string;
  endpoint: string;
  local: boolean;
  enabled: boolean;
  auth_type: "none" | "api_key" | "access_key";

  allow_insecure_http?: boolean;
  model: string | null;
  capabilities: ModelCapabilities | null;
  options: Record<string, unknown>;
  revision: number;
  created_at: string;
  updated_at: string;
}
export interface ConnectionCheck {
  connection_revision: number;
  operation: ConnectionOperation;
  status: "ok" | "failed";
  checked_at: string;
  summary: string;
}
export interface PublicConnection extends ConnectionRecord {
  origin: "managed" | "environment_or_file";
  read_only: boolean;
  credential_status: "not_required" | "missing" | "configured";
  credential_fields: string[];
  last_check: ConnectionCheck | null;
}
export interface ConnectionItem {
  id: string;
  label: string;
  text?: string;
  score?: number;
  metadata?: Record<string, unknown>;
}
export interface ConnectionOperationResult {
  summary: string;
  items?: ConnectionItem[];
  truncated?: boolean;
  next_cursor?: string | null;
  coverage?: { scope: "live_file_store"; files_scanned: number; total_files: number; start_index: number; next_index: number; bytes_read: number; complete: boolean };
}
export class ConnectionError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
export interface ProtocolDefinition {
  protocol: string;
  category: ConnectionCategory;
  label: string;
  operations: ConnectionOperation[];
  credential_fields: string[];
  optional_credential_fields?: string[];
  option_fields: string[];
}
