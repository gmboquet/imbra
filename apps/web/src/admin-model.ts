import { count } from "./presentation.js";
import { t } from "./i18n.js";
/**
 * The administrative surfaces: credentials, gateway and devices, stored data, training.
 *
 * Each is a view over something the platform owns plus a command. The client renders and captures
 * intent and decides nothing — the same boundary every other surface here obeys.
 *
 * The models live apart from the views so the rules that matter can be tested without a DOM. Most of
 * them are refusals, and a refusal that only exists inside a render function is one nobody can check.
 */

/** A provider's credential as it may be *shown*. There is deliberately no field for the secret. */
export interface CredentialStatus {
  provider: string;
  /** Which environment variable the runtime reads. Naming it is what makes a missing key fixable. */
  variable: string;
  configured: boolean;
  /** First few characters, only when configured. Enough to tell two keys apart, useless if copied. */
  maskedPrefix: string | null;
  /** True when the provider runs on the user's own hardware. */
  local: boolean;
}

export class AdminModelError extends Error {}

/**
 * How much of a key may be shown.
 *
 * Enough to distinguish two keys at a glance, short enough to be worthless to anyone reading over a
 * shoulder or a screen recording. Prefixes are also the part providers make public in their own
 * consoles, so this shows nothing the issuer treats as secret.
 */
export const MASK_PREFIX_LENGTH = 5;

/**
 * Build what the credentials view may display.
 *
 * Takes the raw value only to derive a prefix and never returns it, so a caller cannot accidentally
 * pass the whole key through to a template. A short key is masked entirely rather than mostly shown —
 * the display is a hint, and a hint that reveals most of a short secret is not one.
 */
export function credentialStatus(input: {
  provider: string;
  variable: string;
  value: string | undefined;
  local: boolean;
}): CredentialStatus {
  const value = (input.value ?? "").trim();
  const usable = value.length > 0;
  return {
    provider: input.provider,
    variable: input.variable,
    configured: usable,
    maskedPrefix:
      usable && value.length > MASK_PREFIX_LENGTH * 2 ? `${value.slice(0, MASK_PREFIX_LENGTH)}…` : usable ? "…" : null,
    local: input.local,
  };
}

/**
 * What to tell someone whose key is missing.
 *
 * By variable name, because that is the thing they can act on. "Not configured" sends a person hunting
 * through documentation; naming the variable ends the search.
 */
export function credentialAdvice(status: CredentialStatus): string {
  // A provider that needs no key at all. Naming a variable here produced "Read from (none)." beside a
  // row already reading "not set" — two contradictory claims about the same provider, in a panel whose
  // job is to tell someone at a glance what still needs doing.
  if (!status.variable || status.variable === "(none)") {
    return status.configured
      ? t("settings.runsOnThisMachineNo")
      : t("settings.noKeySourceIsConfigured");
  }
  if (status.configured) return t("settings.readFrom", { variable: status.variable });
  return t("settings.isNotSetExportIt", { variable: status.variable });
}

// ---------------------------------------------------------------------------------------- devices

export interface DeviceRow {
  deviceId: string;
  label: string;
  pairedAt: string;
  lastSeenAt: string | null;
  revoked: boolean;
  /** What this device may cause. Shown because "paired" alone says nothing about what it can do. */
  effects: readonly string[];
}

/**
 * Whether the client and the daemon can talk.
 *
 * Fails closed on an unsupported version and says which versions are involved. A client that quietly
 * proceeds against a protocol it does not understand produces confusing failures much later, in places
 * that look unrelated to the mismatch.
 */
export function protocolVerdict(
  clientSupports: readonly string[],
  daemonRequires: string,
): { ok: true } | { ok: false; message: string } {
  if (clientSupports.includes(daemonRequires)) return { ok: true };
  return {
    ok: false,
    message:
      `This client speaks ${clientSupports.join(", ") || "no protocol version"} and the daemon requires ` +
      `${daemonRequires}. Update whichever is older; proceeding would fail in ways that look unrelated.`,
  };
}

// ----------------------------------------------------------------------------------- stored data

/** A stored item as far as retiring it is concerned: what it is, and what it rests on. */
export interface StoredItemRow {
  id: string;
  /** What it cites, so the items resting on another can be found before that one is retired. */
  provenance: readonly string[];
}

/**
 * Whether deleting an item is safe to do without warning.
 *
 * An item other items derive from is not: removing it orphans their lineage, and lineage that points
 * at nothing is worse than a wrong fact, because a wrong fact can at least be argued with.
 */
export function deletionWarning(id: string, all: readonly StoredItemRow[]): string | null {
  const dependents = all.filter((i) => i.provenance.includes(id));
  if (dependents.length === 0) return null;
  return (
    t("settings.deriveFromThisOne", { count: count(dependents.length, t("settings.item")), join: dependents.map((d) => d.id).join(", ") }) +
    t("settings.deletingItLeavesTheirLineage")
  );
}

// -------------------------------------------------------------------------------------- training

export interface CorpusSummary {
  total: number;
  /** Examples with a runtime-observed label — the only ones that can train anything. */
  verified: number;
  /** Recorded but unchecked. Not weak positives; unlabelled data. */
  unlabelled: number;
}

export interface TrainingJobRow {
  jobId: string;
  recipeId: string;
  /**
   * The daemon's own vocabulary.
   *
   * This said `finished` where the runtime says `succeeded`, so the branch that rendered a completed
   * job never once fired against a real daemon: every finished run fell through to the default. A
   * client enum that paraphrases the server's is a client that silently stops understanding it.
   */
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  /** Where it runs. Remote work costs money, and that difference belongs on screen. */
  target: "local" | "remote";
  /** Estimated cost in the account's currency, when the job is billable. */
  estimatedCost: number | null;
  metric: number | null;
  metricName: string | null;
  /** Size of the held-out set. A rate without its denominator is not a result. */
  heldOut: number | null;
  incumbentMetric: number | null;
  /** What the gate decided, as it decided it. Null on a job that never reached the gate. */
  promoted: boolean | null;
  decisionReason: string | null;
  error: string | null;
}

/**
 * Whether starting a job needs the user to say yes first.
 *
 * Money is the line. Local training spends time the user already owns; rented hardware spends money
 * they have to be asked for, and a job that starts billing without an explicit confirmation is the
 * failure this exists to prevent.
 */
export function confirmationRequired(job: TrainingJobRow): string | null {
  if (job.target !== "remote") return null;
  if (job.estimatedCost === null) {
    // An unpriced billable job is worse than an expensive one: nobody can consent to an unknown amount.
    return t("settings.thisRunsOnRentedHardware2");
  }
  return t("settings.thisRunsOnRentedHardware", { estimatedCost: job.estimatedCost });
}

/**
 * What the gate decided about a job, in words.
 *
 * **Read, never re-derived.** This function used to run the promotion rule itself: compare the metric
 * to the incumbent's, decide. That is the client deciding, and two implementations of "is this better"
 * will disagree eventually — most confusingly right after one of them is corrected. The runtime owns
 * the gate, records what it decided and what it decided against, and this renders that.
 *
 * The comparison shown is the one the gate actually made, taken from the job. Read from what is
 * serving *now* instead, a promoted build is itself the incumbent, so every winning job would render
 * as having beaten its own score.
 */
export function promotionOutcome(job: TrainingJobRow): { state: "promoted" | "rejected" | "pending"; because: string } {
  if (job.status === "failed") {
    return { state: "pending", because: job.error ?? "the job failed without recording a reason" };
  }
  if (job.status === "queued" || job.status === "running") {
    return { state: "pending", because: `the job is ${job.status}` };
  }
  if (job.status === "cancelled") return { state: "pending", because: "the job was cancelled" };
  if (job.promoted === null) {
    // An older daemon that ran the job but recorded no decision. Saying so beats inventing one.
    return { state: "pending", because: "this daemon recorded no decision for the job" };
  }
  const reason = job.decisionReason ?? (job.promoted ? "it beat the incumbent" : "it did not beat the incumbent");
  return { state: job.promoted ? "promoted" : "rejected", because: reason };
}

/** How a result reads with its denominator attached, because a rate without one is not a result. */
export function metricLine(job: TrainingJobRow): string | null {
  if (job.metric === null) return null;
  const name = job.metricName ?? t("settings.metric");
  const denominator = job.heldOut === null ? "" : t("settings.onHeldOut2", { heldOut: job.heldOut });
  const against = job.incumbentMetric === null ? "" : t("settings.against", { incumbentMetric: job.incumbentMetric });
  return `${name}: ${job.metric}${denominator}${against}`;
}


/**
 * Whether this daemon can fit anything, and what to say when it cannot.
 *
 * Training needs an interpreter and a script nominated per machine, because the heavy computation lives
 * behind a subprocess rather than inside the runtime. A machine without them is not broken; it simply
 * has no trainer, and telling somebody that is more use than a button that fails when they press it.
 */
export function startableFrom(raw: unknown): { ok: boolean; because: string } {
  const trainer = (raw ?? {}) as { available?: unknown; running?: unknown; said?: unknown };
  if (trainer.running === true) {
    /*
     * What it is doing, not only that it is doing something.
     *
     * A fit on a real corpus takes about twenty minutes, and "a fit is running now" was the whole of
     * what anybody could see for all of them. The trainer narrates its own progress — the split it
     * made, when it moved from scoring the incumbent to fitting — and the last line it said is the
     * difference between waiting and wondering whether it has hung.
     */
    const said = typeof trainer.said === "string" && trainer.said.trim() !== "" ? trainer.said.trim() : null;
    return {
      ok: false,
      because: said
        ? `A fit is running now: ${said}. Its result will appear here when it finishes.`
        : "A fit is running now. Its result will appear here when it finishes.",
    };
  }
  if (trainer.available !== true) {
    return {
      ok: false,
      because:
        "No trainer is nominated on this machine, so nothing can be fitted here. " +
        "Set IMBRA_GATEWAY_TRAINER_PYTHON to your training interpreter and restart the gateway.",
    };
  }
  return { ok: true, because: "Nothing has been fitted here yet." };
}


/**
 * What to say when a training job changes state, if anything.
 *
 * Starting a fit announces itself, and then the job runs for a minute or more and finishes in silence:
 * the panel picks it up on the next poll, which is only news to somebody who happens to be looking at
 * it. It is the one long-running operation in this app and the one most likely to be started and left.
 *
 * Only a transition, and only into a terminal state. Announcing on first sight would shout every
 * finished job in the history at somebody who has just opened the app.
 *
 * The verdict travels with the news, because "it finished" without "and the gate refused it" is the
 * wrong half.
 */
export function jobAnnouncement(
  before: string | undefined,
  job: { status: string; promoted?: boolean | null; decisionReason?: string | null; error?: string | null },
): { message: string; error: boolean } | null {
  if (before === undefined || before === job.status) return null;
  if (job.status === "succeeded") {
    const reason = job.decisionReason ? ` ${job.decisionReason}` : "";
    if (job.promoted === true) return { message: `Fitting finished and was promoted.${reason}`, error: false };
    if (job.promoted === false) return { message: `Fitting finished and was not promoted.${reason}`, error: false };
    return { message: "Fitting finished.", error: false };
  }
  if (job.status === "failed") {
    return { message: `Fitting failed. ${job.error ?? "no reason was recorded"}`, error: true };
  }
  // Queued and running are not news worth interrupting a reader for; the panel shows them.
  return null;
}

/**
 * Where the bundle went, and what is in it.
 *
 * "Written. The file is on this machine and has not been sent anywhere" is true and leaves somebody
 * hunting: they have just made a file and been told its rough neighbourhood. The path is right there
 * on the event the export writes, and the field that imports a bundle -- which sits directly below
 * the button -- takes exactly that path.
 *
 * The counts come too, because the sentence claims the bundle holds only checked work and the number
 * held back is the part of that claim a reader cannot otherwise see. Two of eighteen being left out
 * is the difference between a curated bundle and a suspiciously small one.
 *
 * `null` when no export event is present, which falls back to the general sentence rather than
 * inventing a path.
 */
export function exportConfirmation(
  events: ReadonlyArray<{ event_type?: string; subject_id?: string; payload?: Record<string, unknown> }>,
): string | null {
  const written = [...events].reverse().find((e) => e.event_type === "corpus.exported");
  if (!written?.subject_id) return null;
  const shared = Number(written.payload?.["shared"] ?? 0);
  const unjudged = Number(written.payload?.["held_unjudged"] ?? 0);
  const unevidenced = Number(written.payload?.["held_unevidenced"] ?? 0);
  const held: string[] = [];
  if (unjudged > 0) held.push(`${unjudged} held back as text the redactor could not judge`);
  if (unevidenced > 0) held.push(`${unevidenced} left out with no evidence to re-check`);
  const aside = held.length > 0 ? ` ${held.join(", ")}.` : "";
  return (
    `Written to ${written.subject_id} — ${shared} example${shared === 1 ? "" : "s"}, each with its ` +
    `evidence.${aside} Nothing was sent anywhere.`
  );
}

/**
 * The claim, without the runtime's remark about the claim.
 *
 * A recognised passage carries its caveat twice: in `limits`, and welded onto the end of the text so
 * a reader retrieving the passage cannot miss it. The correction editor holds the claim's whole text
 * -- rightly, since a correction typed against a truncated view deletes what was below the fold -- so
 * the caveat was landing inside the box labelled "What it should say".
 *
 * What that produced is in this store: a claim marked checked, corrected by a person, whose text ends
 * "so the glyphs may be wrong; the engine puts this page at 93%". And it is worse downstream, because
 * a corrected scan becomes the ground truth this machine measures its recogniser against.
 *
 * Only ever the exact caveat, at the end. Anything else is the person's text and stays theirs.
 */
export function claimToCorrect(statement: string, limits: string | null | undefined): string {
  const trimmed = statement.trimEnd();
  if (limits) {
    const suffix = `(${limits})`;
    if (trimmed.endsWith(suffix)) return trimmed.slice(0, -suffix.length).trimEnd();
  }
  /*
   * And for the claims already corrected with it welded on.
   *
   * A claim that has been through this editor once carries the caveat in its text and nothing in its
   * limits field, so there is no longer anything to match it against. Correcting it a second time
   * would keep it forever. Matched on the opening of the sentence the runtime writes, which is a
   * fixed template, and only as a trailing parenthetical.
   */
  if (!trimmed.endsWith(")")) return statement;
  const opened = trimmed.lastIndexOf(`(${CAVEAT_OPENING}`);
  return opened === -1 ? statement : trimmed.slice(0, opened).trimEnd();
}

/** How the recogniser's caveat begins. The daemon writes this sentence; both ends know its opening. */
const CAVEAT_OPENING = "Recognised from the picture";
