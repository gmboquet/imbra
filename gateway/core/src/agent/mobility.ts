import {
  commit,
  prepare,
  quiesce,
  TransferError,
  type AgentIdentity,
  type Lease,
  type Transfer,
} from "./identity.js";

export interface TransferTransport {

  canHost(target: string, agent: AgentIdentity): Promise<boolean>;

  stage(target: string, agent: AgentIdentity): Promise<void>;

  assume(target: string, agentId: string): Promise<boolean>;

  readHome(agentId: string): Promise<string | undefined>;

  writeHome(agentId: string, home: string): Promise<void>;
}

export interface TransferOutcome {
  transfer: Transfer;

  home: string;

  note: string;
}

export async function executeTransfer(
  agent: AgentIdentity,
  to: string,
  transport: TransferTransport,
  opts: { leases?: Lease[]; now?: () => Date } = {},
): Promise<TransferOutcome> {
  const now = opts.now ?? (() => new Date());
  let t: Transfer = { agentId: agent.agentId, from: agent.home, to, phase: "prepare" };

  const stay = (note: string, phase: Transfer["phase"] = "aborted"): TransferOutcome => ({
    transfer: { ...t, phase },
    home: agent.home,
    note,
  });

  if (to === agent.home) return stay(`${agent.agentId} is already at ${to}`, "settled");

  let canHost = false;
  try {
    canHost = await transport.canHost(to, agent);
  } catch (e) {
    return stay(`${to} could not be asked whether it can host: ${(e as Error).message}`);
  }
  t = prepare(t, canHost);
  if (t.phase === "aborted") return stay(`${to} declined: it cannot host ${agent.agentId}`);

  try {
    t = quiesce(t, opts.leases ?? []);
  } catch (e) {
    return stay((e as TransferError).message);
  }

  try {
    await transport.stage(to, agent);
  } catch (e) {
    return stay(`staging to ${to} failed, so nothing moved: ${(e as Error).message}`);
  }

  try {
    await transport.writeHome(agent.agentId, to);
  } catch (e) {
    return stay(`the home-of-record could not be updated, so ${agent.agentId} stays put: ${(e as Error).message}`);
  }

  let acknowledged = false;
  try {
    acknowledged = await transport.assume(to, agent.agentId);
  } catch {

    acknowledged = (await transport.readHome(agent.agentId).catch(() => undefined)) === to;
  }

  if (!acknowledged) {

    await transport.writeHome(agent.agentId, agent.home).catch(() => undefined);
    return stay(`${to} did not acknowledge, so ${agent.agentId} stays at ${agent.home}`);
  }

  t = commit(t, true, now());
  return {
    transfer: t,
    home: to,
    note: `${agent.agentId} moved from ${agent.home} to ${to}`,
  };
}

export function canHostAgent(
  agent: AgentIdentity,
  host: { availableAdapters: string[]; capabilities: string[] },
): { ok: true } | { ok: false; missing: string[] } {
  const missing = agent.adapters.filter((a) => !host.availableAdapters.includes(a));
  return missing.length === 0 ? { ok: true } : { ok: false, missing };
}

export function createHttpTransport(opts: {

  resolve: (installation: string) => string;
  token: string;
  fetchImpl?: typeof fetch;
}): TransferTransport {
  const http = opts.fetchImpl ?? fetch;
  const call = async (base: string, path: string, body?: unknown): Promise<any> => {
    const res = await http(`${base}/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${opts.token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!res.ok) throw new Error(`${path} -> ${res.status} ${await res.text()}`);
    const text = await res.text();
    return text ? JSON.parse(text) : undefined;
  };
  return {
    async canHost(target, agent) {
      const r = await call(opts.resolve(target), "v1/agents/can-host", { agent });
      return r?.ok === true;
    },
    async stage(target, agent) {
      await call(opts.resolve(target), "v1/agents/stage", { agent });
    },
    async assume(target, agentId) {
      const r = await call(opts.resolve(target), "v1/agents/assume", { agent_id: agentId });
      return r?.assumed === true;
    },
    async readHome(agentId) {
      const r = await call(opts.resolve("self"), `v1/agents/${encodeURIComponent(agentId)}/home`);
      return typeof r?.home === "string" ? r.home : undefined;
    },
    async writeHome(agentId, home) {
      await call(opts.resolve("self"), `v1/agents/${encodeURIComponent(agentId)}/home`, { home });
    },
  };
}
