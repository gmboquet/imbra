export interface SmartGisAnalysisInput {
  run_id: string;
  request_id: string;
  instruction: string;
  tool?: string;
  session_id?: string;
  project_id?: string;
}

export interface SmartGisAnalysisResult {
  session_id: string;
  answer: string;
  status: "success" | "error";
  progress: unknown[];
  map_layers?: unknown[];
  error?: string;
  [key: string]: unknown;
}

export interface SmartGisAnalysisReceipt {
  schema_version: "1.0.0";
  call_id: string;
  result: SmartGisAnalysisResult;
}

export interface SmartGisStatus {
  schema_version: "1.0.0";
  configured: boolean;
  credential_present: boolean;
  identity_present: boolean;
  identity_source: "environment" | "jwt_sub" | "missing";
  authenticated: null;
  authentication_state: "missing_credential" | "missing_identity" | "untested";
  credential_contract: "zero2x_login_session_bearer";
  capabilities: string[];
}

export interface SmartGisAcceptedConnection extends Omit<SmartGisStatus, "authenticated" | "authentication_state"> {
  authenticated: true;
  authentication_state: "accepted";
  checked_at: string;
}

export interface SmartGisVerificationRequestReceipt {
  schema_version: "1.0.0";
  accepted: true;
}

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Keep the browser from treating a transport-shaped object as admitted spatial evidence. */
export function readSmartGisAnalysisReceipt(value: unknown): SmartGisAnalysisReceipt {
  if (!object(value) || value["schema_version"] !== "1.0.0" || typeof value["call_id"] !== "string") {
    throw new Error("The gateway did not confirm the SmartGIS tool call.");
  }
  const result = value["result"];
  if (!object(result) || typeof result["session_id"] !== "string" || typeof result["answer"] !== "string" ||
      (result["status"] !== "success" && result["status"] !== "error") || !Array.isArray(result["progress"])) {
    throw new Error("The gateway returned an incomplete SmartGIS result.");
  }
  if (result["map_layers"] !== undefined && !Array.isArray(result["map_layers"])) {
    throw new Error("The gateway returned malformed SmartGIS map layers.");
  }
  if (result["error"] !== undefined && typeof result["error"] !== "string") {
    throw new Error("The gateway returned a malformed SmartGIS error.");
  }
  return value as unknown as SmartGisAnalysisReceipt;
}

/** Presence and remote acceptance are deliberately different states. */
export function readSmartGisStatus(value: unknown): SmartGisStatus {
  if (!object(value) || value["schema_version"] !== "1.0.0" || typeof value["configured"] !== "boolean" ||
      typeof value["credential_present"] !== "boolean" || typeof value["identity_present"] !== "boolean" ||
      !["environment", "jwt_sub", "missing"].includes(String(value["identity_source"])) ||
      value["authenticated"] !== null ||
      !["missing_credential", "missing_identity", "untested"].includes(String(value["authentication_state"])) ||
      value["credential_contract"] !== "zero2x_login_session_bearer" || !Array.isArray(value["capabilities"]) ||
      !value["capabilities"].every((entry) => typeof entry === "string")) {
    throw new Error("The gateway returned an incomplete SmartGIS connection state.");
  }
  return value as unknown as SmartGisStatus;
}

export function readSmartGisAcceptedConnection(value: unknown): SmartGisAcceptedConnection {
  if (!object(value) || value["authenticated"] !== true || value["authentication_state"] !== "accepted" ||
      typeof value["checked_at"] !== "string" || !value["checked_at"] || value["configured"] !== true) {
    throw new Error("The gateway did not confirm SmartGIS authentication.");
  }
  readSmartGisStatus({ ...value, authenticated: null, authentication_state: "untested" });
  return value as unknown as SmartGisAcceptedConnection;
}

export function readSmartGisVerificationRequestReceipt(value: unknown): SmartGisVerificationRequestReceipt {
  if (!object(value) || value["schema_version"] !== "1.0.0" || value["accepted"] !== true) {
    throw new Error("The gateway did not confirm the SmartGIS verification-code request.");
  }
  return value as unknown as SmartGisVerificationRequestReceipt;
}
