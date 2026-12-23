import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Authority } from "../contracts/models.js";

export interface PairedDevice {
  deviceId: string;

  label: string;

  tokenHash: string;
  authority: Authority;
  /** Optional permission to deliver proposals for review in one project. */
  observationScope?: string;
  pairedAt: string;
  lastSeenAt?: string;
  revokedAt?: string;
}

export interface PairingOffer {
  code: string;
  expiresAt: string;
  observationScope?: string;

  used: boolean;
}

export const PAIRING_TTL_MS = 5 * 60 * 1000;

export function generateCode(now: Date): PairingOffer {
  const n = randomBytes(4).readUInt32BE(0) % 1_000_000;
  return {
    code: String(n).padStart(6, "0"),
    expiresAt: new Date(now.getTime() + PAIRING_TTL_MS).toISOString(),
    used: false,
  };
}

export class PairingError extends Error {}

function constantTimeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  if (x.length !== y.length) return false;
  return timingSafeEqual(x, y);
}

export const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

export function defaultDeviceAuthority(principal: string): Authority {
  return {
    principals: [principal],
    readable_scopes: ["workspace"],
    writable_scopes: [],
    allowed_effects: ["pure", "read"],
    approvals: ["*"],
  } as Authority;
}

export interface PairResult {
  device: PairedDevice;

  token: string;
}

export function completePairing(
  offer: PairingOffer,
  submittedCode: string,
  device: { deviceId: string; label: string; principal: string; authority?: Authority },
  now: Date,
): PairResult {
  if (offer.used) throw new PairingError("that pairing code has already been used; generate a new one");
  if (now.getTime() > Date.parse(offer.expiresAt)) {
    throw new PairingError("that pairing code has expired; generate a new one");
  }
  if (!constantTimeEqual(offer.code, submittedCode)) throw new PairingError("that pairing code is not correct");

  const token = randomBytes(32).toString("base64url");
  return {
    token,
    device: {
      deviceId: device.deviceId,
      label: device.label,
      tokenHash: hashToken(token),
      authority: device.authority ?? defaultDeviceAuthority(device.principal),
      ...(offer.observationScope ? { observationScope: offer.observationScope } : {}),
      pairedAt: now.toISOString(),
    },
  };
}

export function authenticate(devices: PairedDevice[], token: string): PairedDevice | undefined {
  const hash = hashToken(token);
  const device = devices.find((d) => constantTimeEqual(d.tokenHash, hash));
  if (!device || device.revokedAt) return undefined;
  return device;
}

export function permits(device: PairedDevice, effect: string): boolean {
  const allowed = device.authority?.allowed_effects;
  return Array.isArray(allowed) && allowed.includes(effect as never);
}

function portableID(segment: string): string | undefined {
  try {
    const id = decodeURIComponent(segment);
    return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(id) ? id : undefined;
  } catch { return undefined; }
}

export function permitsRequest(
  device: PairedDevice,
  method: string,
  path: string,
): { ok: true } | { ok: false; because: string } {
  const verb = method.toUpperCase();
  const denied = { ok: false as const, because: "This action is not available to this paired device." };
  if (device.revokedAt || !permits(device, "read")) return denied;
  if (verb === "GET" || verb === "HEAD") {
    const artifact = /^\/v1\/artifacts\/([^/]+)$/.exec(path);
    if (path === "/v1/workbench" || path === "/v1/events" || (artifact && portableID(artifact[1]!))) {
      return { ok: true };
    }
  }
  if (verb === "POST" && path === "/v1/data/observation-proposals" && device.observationScope) return { ok: true };
  const decision = /^\/v1\/approvals\/([^/]+)\/decisions$/.exec(path);
  if (verb === "POST" && decision) {
    const id = portableID(decision[1]!);
    const approvals = device.authority?.approvals;
    if (id && Array.isArray(approvals) && (approvals.includes("*") || approvals.includes(id))) return { ok: true };
  }
  return denied;
}

export interface DeviceStore {
  list(): Promise<PairedDevice[]>;
  put(device: PairedDevice): Promise<void>;
  revoke(deviceId: string, at: Date): Promise<void>;
}

export function createFileDeviceStore(root: string): DeviceStore {
  const path = join(root, "devices.json");
  const read = async (): Promise<PairedDevice[]> => {
    try {
      return JSON.parse(await readFile(path, "utf8")) as PairedDevice[];
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
  };
  const write = async (devices: PairedDevice[]): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(devices, null, 2), { mode: 0o600 });
    await rename(tmp, path);
  };
  // Two listeners can pair and revoke concurrently. Serialize each read-modify-write.
  let pending = Promise.resolve();
  const change = (edit: (devices: PairedDevice[]) => PairedDevice[]) => {
    const operation = pending.then(async () => write(edit(await read())));
    pending = operation.catch(() => undefined);
    return operation;
  };
  return {
    list: () => pending.then(read),
    put: device => change(all => {
      const i = all.findIndex(d => d.deviceId === device.deviceId);
      if (i >= 0) all[i] = device;
      else all.push(device);
      return all;
    }),
    revoke: (deviceId, at) => change(all => all.map(d =>
      d.deviceId === deviceId ? { ...d, revokedAt: at.toISOString() } : d)),

  };
}

export function mayBindNetwork(devices: PairedDevice[]): boolean {
  return devices.some((d) => !d.revokedAt);
}
