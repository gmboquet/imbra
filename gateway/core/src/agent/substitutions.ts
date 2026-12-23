import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { DispatchRecord } from "../types.js";
import type { AgentEvent } from "./events.js";

export interface Substitution {
  provider: string;

  asked: string;

  served: string;

  firstSeen: string;
  lastSeen: string;
  seen: number;
}

function keyOf(s: { provider: string; asked: string; served: string }): string {
  return `${s.provider} ${s.asked} ${s.served}`;
}

export function substitutionsIn(events: readonly AgentEvent[], at: string): Substitution[] {
  const found = new Map<string, Substitution>();
  for (const ev of events) {
    for (const d of dispatchesIn(ev)) {
      if (!d.servedModel) continue;
      const key = keyOf({ provider: d.provider, asked: d.model, served: d.servedModel });
      const prior = found.get(key);
      if (prior) {
        prior.seen += 1;
        prior.lastSeen = at;
        continue;
      }
      found.set(key, {
        provider: d.provider,
        asked: d.model,
        served: d.servedModel,
        firstSeen: at,
        lastSeen: at,
        seen: 1,
      });
    }
  }
  return [...found.values()];
}

function dispatchesIn(ev: AgentEvent): DispatchRecord[] {
  if (ev.type === "delegation_end" && ev.dispatch) return [ev.dispatch];
  if (ev.type === "delegation_event") return dispatchesIn(ev.event);
  return [];
}

export function foldSubstitutions(observations: readonly Substitution[]): Substitution[] {
  const byKey = new Map<string, Substitution>();
  for (const o of observations) {
    const prior = byKey.get(keyOf(o));
    if (!prior) {
      byKey.set(keyOf(o), { ...o });
      continue;
    }
    prior.seen += o.seen;
    if (o.firstSeen < prior.firstSeen) prior.firstSeen = o.firstSeen;
    if (o.lastSeen > prior.lastSeen) prior.lastSeen = o.lastSeen;
  }

  return [...byKey.values()].sort((a, b) => (a.lastSeen < b.lastSeen ? 1 : a.lastSeen > b.lastSeen ? -1 : 0));
}

export async function readSubstitutions(path: string): Promise<Substitution[]> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    return [];
  }
  const rows: Substitution[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      rows.push(JSON.parse(line) as Substitution);
    } catch {

    }
  }
  return foldSubstitutions(rows);
}

export async function appendSubstitutions(path: string, rows: readonly Substitution[]): Promise<void> {
  if (rows.length === 0) return;
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, rows.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
}

export function renderSubstitutions(rows: readonly Substitution[]): string | null {
  if (rows.length === 0) return null;
  const lines = rows.map(
    (r) =>
      `${r.provider}: asked for ${r.asked}, answered by ${r.served} ` +
      `(${r.seen} ${r.seen === 1 ? "time" : "times"}, most recently ${r.lastSeen.slice(0, 10)})`,
  );
  return (
    `${rows.length} model ${rows.length === 1 ? "substitution has" : "substitutions have"} been observed. ` +
    `The name you ask for is not the model that answers, so a price, a benchmark or a saved result ` +
    `attributed to that name may belong to something else.\n` +
    lines.map((l) => `  ${l}`).join("\n")
  );
}
