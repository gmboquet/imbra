import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { withCatalogFile, writeCatalogFile } from "./catalog-file.js";

export class ResourceError extends Error {}
export class StaleResourceError extends ResourceError {}
export class ResourceEditTokenError extends ResourceError {}

function checkResourceEdit(existing: Resource | undefined, expectedUpdatedAt: string | undefined): void {
  if (expectedUpdatedAt === undefined) return;
  if (typeof expectedUpdatedAt !== "string" || expectedUpdatedAt.trim() === "") {
    throw new ResourceEditTokenError("expected_updated_at must be a non-empty string.");
  }
  if (!existing || existing.updatedAt !== expectedUpdatedAt) {
    throw new StaleResourceError("This resource changed or was removed. Refresh inventory and review the current record before trying again.");
  }
}

export type ResourceKind =
  | "computer"
  | "server"
  | "data_source"
  | "budget"
  | "licence"
  | "facility"
  | "role";

export type ResourceState = "available" | "committed" | "requested" | "unavailable";

export const RESOURCE_KINDS: readonly ResourceKind[] = [
  "computer", "server", "data_source", "budget", "licence", "facility", "role",
];
export const RESOURCE_STATES: readonly ResourceState[] = [
  "available", "committed", "requested", "unavailable",
];

export interface Resource {
  resourceId: string;
  label: string;
  kind: ResourceKind;

  capacity: number | null;
  unit: string | null;
  state: ResourceState;

  deviceId: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

interface Document {
  schema_version: "1.0.0";
  resources: Resource[];
}

function empty(): Document {
  return { schema_version: "1.0.0", resources: [] };
}

function slug(label: string): string {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  return base === "" ? `resource-${Date.now().toString(36)}` : base;
}

export class ResourceStore {
  private readonly path: string;

  constructor(cwd: string) {
    this.path = join(cwd, ".imbra-gateway", "resources.json");
  }

  private async read(): Promise<Document> {
    try {
      const held = JSON.parse(await readFile(this.path, "utf8")) as Document;
      if (!Array.isArray(held.resources)) return empty();
      return { schema_version: "1.0.0", resources: held.resources };
    } catch {
      return empty();
    }
  }

  private async write(held: Document): Promise<void> {
    await writeCatalogFile(this.path, held);
  }

  async list(): Promise<Resource[]> {
    return withCatalogFile(this.path, async () => (await this.read()).resources);
  }

  async ofKind(kind: ResourceKind): Promise<Resource[]> {
    return (await this.list()).filter((r) => r.kind === kind);
  }

  async put(input: {
    resourceId?: string;
    label: string;
    kind: ResourceKind;
    capacity?: number | null;
    unit?: string | null;
    state?: ResourceState;
    deviceId?: string | null;
    notes?: string | null;

    expectedUpdatedAt?: string;
  }, now = new Date()): Promise<Resource> {
    const label = input.label.trim();
    if (label === "") throw new ResourceError("A resource needs a name.");
    if (!RESOURCE_KINDS.includes(input.kind)) {
      throw new ResourceError(`A resource is one of ${RESOURCE_KINDS.join(", ")}; ${String(input.kind)} is not.`);
    }
    const state = input.state ?? "available";
    if (!RESOURCE_STATES.includes(state)) {
      throw new ResourceError(`A resource is ${RESOURCE_STATES.join(", ")}; ${String(state)} is not.`);
    }
    if (input.capacity !== undefined && input.capacity !== null) {
      if (!Number.isFinite(input.capacity) || input.capacity < 0) {
        throw new ResourceError("Capacity is a number that is not negative, or nothing at all.");
      }

      if ((input.unit ?? "").trim() === "") {
        throw new ResourceError("A capacity needs a unit — 8 what?");
      }
    }

    return withCatalogFile(this.path, async () => {
      const held = await this.read();
      const resourceId = (input.resourceId ?? "").trim() || slug(label);
      const existing = held.resources.find((r) => r.resourceId === resourceId);
      checkResourceEdit(existing, input.expectedUpdatedAt);

      const previous = Date.parse(existing?.updatedAt ?? "");
      const at = new Date(Math.max(now.getTime(), Number.isFinite(previous) ? previous + 1 : -Infinity)).toISOString();
      const made: Resource = {
        resourceId,
        label,
        kind: input.kind,
        capacity: input.capacity ?? null,
        unit: (input.unit ?? "").trim() === "" ? null : (input.unit ?? "").trim(),
        state,
        deviceId: (input.deviceId ?? "") === "" ? null : (input.deviceId ?? null),
        notes: (input.notes ?? "") === "" ? null : (input.notes ?? null),
        createdAt: existing?.createdAt ?? at,
        updatedAt: at,
      };
      held.resources = existing
        ? held.resources.map((r) => (r.resourceId === resourceId ? made : r))
        : [...held.resources, made];
      await this.write(held);
      return made;
    });
  }

  async drop(resourceId: string, expectedUpdatedAt?: string): Promise<void> {
    return withCatalogFile(this.path, async () => {
      const held = await this.read();
      checkResourceEdit(held.resources.find(r => r.resourceId === resourceId), expectedUpdatedAt);
      held.resources = held.resources.filter((r) => r.resourceId !== resourceId);
      await this.write(held);
    });
  }
}

export function devicesAsResources(
  devices: ReadonlyArray<{ deviceId?: unknown; device_id?: unknown; label?: unknown; name?: unknown; revokedAt?: unknown; revoked_at?: unknown }>,
): Resource[] {
  const at = new Date(0).toISOString();
  return devices.flatMap((device) => {
    const id = typeof device.deviceId === "string" ? device.deviceId : typeof device.device_id === "string" ? device.device_id : null;
    if (id === null) return [];
    const revoked = typeof device.revokedAt === "string" || typeof device.revoked_at === "string";
    const label = typeof device.label === "string" ? device.label : typeof device.name === "string" ? device.name : id;
    return [
      {
        resourceId: `device:${id}`,
        label,
        kind: "computer" as const,
        capacity: null,
        unit: null,

        state: (revoked ? "unavailable" : "available") as ResourceState,
        deviceId: id,
        notes: revoked ? "This device's pairing was revoked." : "A paired device, projected rather than entered.",
        createdAt: at,
        updatedAt: at,
      },
    ];
  });
}
