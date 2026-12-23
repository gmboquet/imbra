export type ServiceState = "healthy" | "degraded" | "unavailable" | "unknown";

export interface ServiceStatus {
  state: ServiceState;
  checkedAt: string;
  detail: string | null;
}

export function decodeServiceStatus(value: unknown): ServiceStatus {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("service status must be an object");
  }
  const source = value as Record<string, unknown>;
  const states = new Set<ServiceState>(["healthy", "degraded", "unavailable", "unknown"]);
  if (typeof source.state !== "string" || !states.has(source.state as ServiceState)) {
    throw new TypeError("service status state is invalid");
  }
  if (typeof source.checked_at !== "string" || !Number.isFinite(Date.parse(source.checked_at))) {
    throw new TypeError("service status checked_at is invalid");
  }
  return {
    state: source.state as ServiceState,
    checkedAt: source.checked_at,
    detail: typeof source.detail === "string" ? source.detail : null,
  };
}
