import type { Addressable, Source, TargetKind } from "./addressing.js";
import { t } from "./i18n.js";

/**
 * The list that appears when someone types `@`.
 *
 * Agents have skills and a history. Local models run on the daemon's machine; remote models run on
 * another server, which may be a private unbilled service. Group by where the work happens without
 * inferring pricing from a network connection.
 */

export interface Candidate extends Addressable {
  modelOperation?: "image_generation";
  /** One line under the name: what an agent is for, or where a model runs. */
  detail: string;
  /** Exact participant identifier when names contain spaces or collide. */
  mention?: string;
  /** Configured provider for a remote model; this does not imply a billing policy. */
  provider?: string;
  /** Version of a user-configured agent; absent for built-in personas and models. */
  agentRevision?: number;
}

export class CompletionError extends Error {}

/** Agents first, then local, then remote; alphabetical within each. */
const GROUP_ORDER: Record<Source, number> = { workspace: 0, agent: 1, local: 2, remote: 3 };

/**
 * Whether the caret sits in an `@` mention, and what has been typed so far.
 *
 * A mention only starts at the beginning or after whitespace, so an email address does not open the
 * box. It ends at whitespace, so the box closes once the name is finished rather than following the
 * caret across the rest of the sentence.
 */
export function activeMention(text: string, caret: number): { start: number; query: string } | null {
  const upto = text.slice(0, caret);
  const at = upto.lastIndexOf("@");
  if (at === -1) return null;
  if (at > 0 && !/\s/.test(upto.charAt(at - 1))) return null;
  const query = upto.slice(at + 1);
  // Whitespace ends a mention. Without this the box stays open for the rest of the message.
  if (/\s/.test(query)) return null;
  if (!/^[A-Za-z0-9_.:/-]*$/.test(query)) return null;
  return { start: at, query };
}

/**
 * Candidates for what has been typed, ranked.
 *
 * A prefix match beats a match in the middle, because someone typing `op` means something starting
 * with "op" far more often than something containing it. Beyond that the group order decides, so the
 * models on this machine appear before models on another server.
 */
/**
 * How many rows the box offers before it starts leaving things out.
 *
 * It was ten, and ten is fewer than this machine has. Six agents plus `@cheap` and `@fast` consumed
 * eight of them, so pressing `@` on a machine holding nine local models listed two of them — and the
 * two it cut first were `base3.6:27b` and `base3.8:27b-mlx`, the only ones on it that can see a
 * picture, call a tool or think. They were reachable by typing `@base3`, which is no help at all to
 * somebody who pressed `@` precisely because they did not know what was there.
 *
 * The box has scrolled since it was written -- `max-height: 17rem; overflow-y: auto` -- so the ten was
 * never what kept the list short. Fifty is past what any menu should ask somebody to scroll, and the
 * count below says so when it bites rather than letting the list read as complete.
 */
export const COMPLETION_LIMIT = 50;

/** How many candidates a query matches, which is not how many the box will show. */
export function matchingCount(query: string, candidates: readonly Candidate[]): number {
  const q = query.toLowerCase();
  return q === "" ? candidates.length : candidates.filter((c) => c.displayName.toLowerCase().includes(q)).length;
}

export function completionsFor(
  query: string,
  candidates: readonly Candidate[],
  limit = COMPLETION_LIMIT,
): Candidate[] {
  if (!Number.isSafeInteger(limit) || limit <= 0) {
    throw new CompletionError("completion limit must be a positive safe integer");
  }
  const q = query.toLowerCase();
  const scored: Array<{ candidate: Candidate; rank: number }> = [];
  for (const candidate of candidates) {
    const name = candidate.displayName.toLowerCase();
    if (!q) {
      scored.push({ candidate, rank: 1 });
      continue;
    }
    if (name.startsWith(q)) scored.push({ candidate, rank: 0 });
    else if (name.includes(q)) scored.push({ candidate, rank: 1 });
  }
  scored.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    const group = GROUP_ORDER[a.candidate.source] - GROUP_ORDER[b.candidate.source];
    if (group !== 0) return group;
    return a.candidate.displayName.localeCompare(b.candidate.displayName);
  });
  // Every group that matched keeps at least one row. Local models sort above remote ones and a
  // machine can easily hold a dozen, so a flat cut consumed the whole list and the remote group
  // silently vanished — the group whose whole purpose is to be seen before it is chosen.
  const ranked = scored.map((s) => s.candidate);
  const present = [...new Set(ranked.map((c) => c.source))];
  const head: Candidate[] = [];
  for (const source of present) {
    const first = ranked.find((c) => c.source === source);
    if (first) head.push(first);
  }
  const rest = ranked.filter((c) => !head.includes(c));
  return [...head, ...rest]
    .slice(0, Math.max(limit, head.length))
    .sort((a, b) => {
      const group = GROUP_ORDER[a.source] - GROUP_ORDER[b.source];
      return group !== 0 ? group : ranked.indexOf(a) - ranked.indexOf(b);
    });
}

/** Replace the mention under the caret with a chosen candidate, leaving the rest of the message alone. */
export function applyCompletion(
  text: string,
  mention: { start: number; query: string },
  chosen: Candidate,
  insertion?: string,
): { text: string; caret: number } {
  const after = text.slice(mention.start + 1 + mention.query.length);
  const inserted = insertion ?? `@${chosen.displayName}`;
  // A trailing space, because the next thing typed is the request. Not added twice if one is there.
  const spacer = /^\s/u.test(after) ? "" : " ";
  const head = `${text.slice(0, mention.start)}${inserted}${spacer}`;
  return { text: `${head}${after}`, caret: head.length + (spacer === "" ? 1 : 0) };
}

/**
 * Candidates from what the machine and the configuration actually offer.
 *
 * Models with no key are **left out entirely** rather than shown greyed. An unusable entry in a
 * completion list is a thing to try, then a thing to wonder about, then a thing to go and read
 * documentation over — and the credentials panel already says which providers have keys and which do
 * not, in a place built to explain it.
 */
/**
 * The router itself, offered as something you can address.
 *
 * `@cheap` is not a model; it asks the runtime to pick the cheapest one that can do the job, measured
 * against what this workspace has actually observed. Listed first among models because it is the
 * choice somebody should reach for by default, and because the alternative — reading a dozen model
 * names and guessing which is adequate — is the work it exists to remove.
 */
export const CHEAP: Candidate = {
  id: "cheap",
  displayName: "cheap",
  kind: "model",
  source: "local",
  detail: "the cheapest model that can do the job, chosen by measured reliability",
};

/**
 * The other axis, offered the same way.
 *
 * `@fast` asks the same router the same question about the same qualified set, ordered by how long
 * each binding has actually taken *on this machine* rather than by what it costs. Measured, never
 * declared: a published tokens-per-second figure is about somebody else's hardware, and the number
 * that matters is what this machine waits.
 *
 * A binding nothing has timed cannot be ranked on speed and is passed over with that reason, exactly
 * as an unpriced one is passed over on cost. On a fresh workspace that means `@fast` has nothing to
 * choose between and says so, which is the honest answer rather than a guess from model size.
 */
export const FAST: Candidate = {
  id: "fast",
  displayName: "fast",
  kind: "model",
  source: "local",
  detail: "the quickest model that can do the job, timed on this machine",
};

export function candidatesFrom(input: {
  agents: readonly { id: string; name: string; description: string }[];
  localModels: readonly { name: string; sizeBytes?: number }[];
  remoteModels: readonly { name: string; provider: string; configured: boolean }[];
  /**
   * Models that answer with a picture, from the roster the daemon publishes.
   *
   * Offered with the local models because addressing one is the whole of how a picture is asked for —
   * `@FLUX.2-klein-4B a watercolour of…` — and nothing else on this machine can reach them: the local
   * runtime's list has never heard of a diffusion model. The line under the name says what comes back,
   * so nobody addresses one expecting words.
   */
  pictureModels?: readonly string[];
}): Candidate[] {
  const kind: TargetKind = "model";
  return [
    CHEAP,
    FAST,
    ...input.agents.map((a) => ({
      id: a.id,
      displayName: a.name,
      kind: "agent" as TargetKind,
      source: "agent" as Source,
      detail: a.description || "an agent you built",
    })),
    ...input.localModels.map((m) => ({
      id: m.name,
      displayName: m.name,
      kind,
      source: "local" as Source,
      detail: m.sizeBytes ? `on this machine · ${(m.sizeBytes / 1e9).toFixed(1)} GB` : "on this machine",
    })),
    ...(input.pictureModels ?? [])
      .filter((name) => !input.localModels.some((m) => m.name === name))
      .map((name) => ({
        id: name,
        displayName: name,
        kind,
        source: "local" as Source,
        detail: "makes a picture on this machine",
      })),
    ...input.remoteModels
      .filter((m) => m.configured)
      .map((m) => ({
        id: m.name,
        displayName: m.name,
        kind,
        source: "remote" as Source,
        detail: `${m.provider} · on another server`,
        provider: m.provider,
      })),
  ];
}

/**
 * How a candidate should be inserted, given everything else on offer.
 *
 * A bare name where it is unique, and a prefixed one where it is not. The prefix appears only in the
 * case that needs it, so the common path stays `@name` and the rare collision costs one word rather
 * than a dialog.
 */
export function insertionFor(candidate: Candidate, all: readonly Candidate[]): string {
  if (candidate.mention) return `@${candidate.mention}`;
  const shared = all.filter(
    (c) => c.displayName.toLowerCase() === candidate.displayName.toLowerCase(),
  );
  if (shared.length <= 1) return `@${candidate.displayName}`;
  const prefix = candidate.source === "agent" ? "agent" : candidate.source === "local" ? "local" : "api";
  return `@${prefix}:${candidate.displayName}`;
}

/** The heading a group sits under. */
export function groupLabel(source: Source): string {
  switch (source) {
    case "workspace":
      return t("chat.participants");
    case "agent":
      return t("chat.agents");
    case "local":
      return t("chat.localModels");
    case "remote":
      return t("chat.remoteModels");
  }
}
