import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, unlink } from "node:fs/promises";
import { join } from "node:path";
import { imbraContracts, workspaceScope, type PairedDevice } from "@imbra/gateway-core";

type Session = imbraContracts.ClientSession;
type Fields = imbraContracts.JsonObject;
type Receipt = {
  observation_id: string;
  state: "accepted" | "conflicted";
  revision: number;
  reason?: string;
};

export class ObservationError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const grant = "imbra.app:observation_scope";

/** Project the host's session onto the device without turning proposal access into command access. */
export function observationSession(session: Session, device: PairedDevice): Session {
  const host = session.authority;
  const paired = device.authority;
  const effects = host.allowed_effects.filter(effect =>
    (effect === "pure" || effect === "read") && paired.allowed_effects.includes(effect));
  const extensions: imbraContracts.Extensions = {};
  const required = session.extensions["imbra.app:protocol_required"];
  if (typeof required === "string") extensions["imbra.app:protocol_required"] = required;
  if (!device.revokedAt && device.observationScope && host.allowed_effects.includes("write") &&
      host.writable_scopes.includes(device.observationScope)) {
    extensions[grant] = device.observationScope;
  }
  return {
    schema_version: session.schema_version,
    session_id: session.session_id,
    created_at: session.created_at,
    expires_at: session.expires_at,
    event_cursor: session.event_cursor,
    principal_id: device.deviceId,
    authority: {
      principals: [device.deviceId],
      readable_scopes: host.readable_scopes.filter(scope =>
        paired.readable_scopes.includes("workspace") || paired.readable_scopes.includes(scope)),
      allowed_effects: effects,
      writable_scopes: [],
      approvals: paired.approvals,
    },
    extensions,
  };
}

function valid(value: unknown): asserts value {
  if (!value) throw new ObservationError(400, "Invalid observation proposal.");
}

function fields(value: unknown, allowed: string[]): asserts value is Fields {
  valid(value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).every(key => allowed.includes(key)));
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value);
}

function timestamp(value: unknown): boolean {
  if (typeof value !== "string" ||
      !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) ||
      !Number.isFinite(Date.parse(value))) return false;
  const day = value.slice(0, 10);
  return new Date(day).toISOString().slice(0, 10) === day;
}

function validateObservation(input: unknown, scope: string) {
  fields(input, ["observation_id", "captured_at", "quantity", "value", "unit", "notes", "latitude",
    "longitude", "consent", "attachment_ids", "sync_state", "expected_revision", "extensions"]);
  const { sync_state, expected_revision, ...record } = input;
  const id = record.observation_id;
  valid(identifier(id) && timestamp(record.captured_at) && record.consent === "project_only");
  valid(sync_state === "pending" || sync_state === "conflicted");
  valid(expected_revision == null ||
    (typeof expected_revision === "number" && Number.isSafeInteger(expected_revision) && expected_revision >= 0));
  for (const field of [record.quantity, record.unit]) {
    valid(typeof field === "string" && field.trim() && field.length <= 256);
  }
  valid(typeof record.value === "number" && Number.isFinite(record.value));
  valid(typeof record.notes === "string" && record.notes.length <= 8192);
  const { latitude, longitude, attachment_ids, extensions } = record;
  valid((latitude == null && longitude == null) ||
    (typeof latitude === "number" && Math.abs(latitude) <= 90 &&
      typeof longitude === "number" && Math.abs(longitude) <= 180));
  valid(Array.isArray(attachment_ids) && attachment_ids.length <= 64 && attachment_ids.every(identifier) &&
    new Set(attachment_ids).size === attachment_ids.length);
  valid(extensions && typeof extensions === "object" && !Array.isArray(extensions) &&
    Object.keys(extensions).every(key => /^[^:]+:.+$/.test(key)));
  const destination = extensions["imbra.field:project_scope"];
  valid(destination === undefined || destination === scope);
  valid(Buffer.byteLength(JSON.stringify(record)) <= 32 * 1024);
  return { id, record, expected: expected_revision ?? 0 };
}

async function directory(path: string, privateOnly: boolean) {
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const info = await lstat(path);
  if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid()) ||
      (info.mode & (privateOnly ? 0o077 : 0o022))) throw new Error("Unsafe proposal directory");
}

/** Publish a complete, immutable inbox item. A retry can only read the winning publication. */
async function receive(
  dir: string, scope: string, principal: string, deviceID: string | null,
  item: ReturnType<typeof validateObservation>,
): Promise<Receipt> {
  const { id, record, expected } = item;
  const key = createHash("sha256").update(JSON.stringify([scope, id])).digest("hex");
  const path = join(dir, key + ".json");
  const accepted: Receipt = { observation_id: id, state: "accepted", revision: 1 };
  if (expected === 0) {
    const temporary = join(dir, randomUUID() + ".tmp");
    const file = await open(temporary, "wx", 0o600);
    try {
      try {
        await file.writeFile(JSON.stringify({
          schema_version: imbraContracts.CLIENT_PROTOCOL_VERSION,
          scope, principal_id: principal, device_id: deviceID,
          received_at: new Date().toISOString(), revision: 1, state: "pending_review",
          observation: record,
        }) + "\n");
        await file.sync();
      } finally { await file.close(); }
      try {
        await link(temporary, path);
        return accepted;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    } finally { await unlink(temporary); }
  }

  const conflict: Receipt = {
    observation_id: id, state: "conflicted", revision: 1,
    reason: "The proposed record does not match the saved observation or revision.",
  };
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > 64 * 1024 || (info.mode & 0o077)) throw new Error("Unsafe record");
      const saved = imbraContracts.canonicalJsonObject(JSON.parse(await file.readFile("utf8")));
      if (saved.scope !== scope || saved.revision !== 1 || saved.state !== "pending_review" ||
          saved.schema_version !== imbraContracts.CLIENT_PROTOCOL_VERSION) throw new Error("Damaged record");
      return expected <= 1 && JSON.stringify(saved.observation) === JSON.stringify(record) ? accepted : conflict;
    } finally { await file.close(); }
  } catch (error) {
    if (expected > 0 && (error as NodeJS.ErrnoException).code === "ENOENT") return { ...conflict, revision: 0 };
    throw error;
  }
}

/** A receipt acknowledges durable delivery for review. It makes no scientific claim. */
export async function acceptObservations(
  cwd: string, input: unknown, session: Session, device?: PairedDevice,
): Promise<Receipt[]> {
  fields(input, ["schema_version", "client_request_id", "idempotency_key", "scope", "observations"]);
  const scope = workspaceScope(cwd);
  if (device?.revokedAt || input.scope !== scope || !(Date.parse(session.expires_at) > Date.now()) ||
      !session.authority.allowed_effects.includes("write") || !session.authority.writable_scopes.includes(scope) ||
      (device && (device.observationScope !== scope || !device.authority.allowed_effects.includes("read")))) {
    throw new ObservationError(403, "This session cannot propose observations to that project.");
  }
  const batch = input.observations;
  valid(input.schema_version === imbraContracts.CLIENT_PROTOCOL_VERSION && identifier(input.client_request_id) &&
    Array.isArray(batch) && batch.length >= 1 && batch.length <= 100);
  const items = batch.map(value => validateObservation(imbraContracts.canonicalJsonObject(value), scope));
  const ids = items.map(item => item.id).sort();
  valid(ids.length === new Set(ids).size && input.idempotency_key === "observation.propose:" + ids.join(":"));
  const root = join(cwd, ".imbra-gateway");
  const inbox = join(root, "observations");
  try {
    await directory(root, false);
    await directory(inbox, true);
    const receipts: Receipt[] = [];
    for (const item of items) {
      receipts.push(await receive(inbox, scope, session.principal_id, device?.deviceId ?? null, item));
    }
    const handle = await open(inbox, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try { await handle.sync(); } finally { await handle.close(); }
    return receipts;
  } catch {
    throw new ObservationError(503, "Proposal storage unavailable. Retry with the same observation IDs.");
  }
}
