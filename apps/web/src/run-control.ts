import { t } from "./i18n.js";

/**
 * The controls of a run in progress: hold it, stop it, and add to it while it works.
 *
 * The composer said "Sending…" for as long as a run lasted — minutes, sometimes — long after the
 * message had been sent and while the model was plainly doing something else. What the person could
 * actually do in that time was stop it, with a button labelled like a banner, and nothing else: the box
 * was live but pressing Enter did nothing, so a correction ("the file is in /data") had to wait for the
 * run to finish answering the wrong question.
 *
 * The daemon publishes what the run can do and what it is doing (`imbra.app:run_control`), and this
 * reads it. The state shown is the run's, not the page's: "Paused" appears when the run has actually
 * parked, not when the button was pressed, because a pause lands at the next step boundary and the
 * model may still be writing the step it is in.
 */

export type PauseState = "running" | "pausing" | "paused";

export interface LiveRun {
  runId: string;
  kind: "text" | "comparison" | "picture";
  pause: PauseState;
  canPause: boolean;
  canSteer: boolean;
  /** Messages the daemon holds for the model's next request. */
  waiting: number;
}

const PAUSE_STATES = new Set<PauseState>(["running", "pausing", "paused"]);
const KINDS = new Set<LiveRun["kind"]>(["text", "comparison", "picture"]);

/** The published run controls, or null when nothing runs or the daemon is too old to say. */
export function readRunControl(raw: unknown): LiveRun | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const it = raw as Record<string, unknown>;
  const runId = it["run_id"];
  if (typeof runId !== "string" || runId === "") return null;
  const pause = PAUSE_STATES.has(it["pause"] as PauseState) ? (it["pause"] as PauseState) : "running";
  const kind = KINDS.has(it["kind"] as LiveRun["kind"]) ? (it["kind"] as LiveRun["kind"]) : "text";
  return {
    runId,
    kind,
    pause,
    canPause: it["can_pause"] === true,
    canSteer: it["can_steer"] === true,
    waiting: typeof it["waiting"] === "number" && Number.isInteger(it["waiting"]) && it["waiting"] > 0 ? it["waiting"] : 0,
  };
}

/** What the composer shows while a run is going. */
export interface RunControlView {
  /** Pause or resume, or neither for a run that has no steps to hold between. */
  pause: { action: "pause" | "resume"; label: string; busy: boolean } | null;
  stop: boolean;
  /** Said only when it is not obvious from the buttons: a pause asked for, or in effect. */
  state: string | null;
  /** How Send behaves: submitting a new message, adding to this run, or unavailable until it ends. */
  send: "message" | "steer" | "blocked";
  /** Why Send is unavailable, when it is. */
  blockedBecause: string | null;
  placeholder: string | null;
}

/**
 * The controls for the open conversation.
 *
 * `submitting` is the moment between pressing Send and the daemon accepting the message — the only
 * moment "Sending…" is true. `requested` is a pause or resume this page has asked for and the daemon
 * has not yet reflected, so the button does not flip back while the request is on its way.
 */
export function runControlView(live: LiveRun | null, options: { mine: boolean; submitting: boolean; requested: "pause" | "resume" | null }): RunControlView {
  const idle: RunControlView = { pause: null, stop: false, state: null, send: "message", blockedBecause: null, placeholder: null };
  if (options.submitting) return { ...idle, stop: true };
  if (!live || !options.mine) return idle;
  const effective: PauseState = options.requested === "pause" && live.pause === "running" ? "pausing"
    : options.requested === "resume" && live.pause !== "running" ? "running" : live.pause;
  const held = effective !== "running";
  const pause = live.canPause
    ? { action: held ? "resume" as const : "pause" as const, label: held ? t("app.resumeThisRun") : t("app.pauseThisRun"), busy: options.requested !== null }
    : null;
  const state = effective === "paused" ? t("app.runPaused") : effective === "pausing" ? t("app.runPausing") : null;
  if (live.canSteer) {
    // "Paused" only once it is: while the pause is on its way the model is still working, and what is
    // added now may well reach it before it stops.
    return { pause, stop: true, state, send: "steer", blockedBecause: null, placeholder: effective === "paused" ? t("app.addToThisRunWhilePaused") : t("app.addToThisRun") };
  }
  const blockedBecause = live.kind === "comparison" ? t("app.aComparisonCannotBeAddedTo")
    : live.kind === "picture" ? t("app.aPictureCannotBeAddedTo") : t("app.thisRunIsFinishing");
  return { pause, stop: true, state, send: "blocked", blockedBecause, placeholder: null };
}

/**
 * Something the person said to a run in progress, until the run shows it arrived.
 *
 * Kept by the page because the daemon's answer to "add this" is only that it is queued; the moment it
 * reaches the model is a `steered` event later on. Shown in the conversation meanwhile, marked as
 * waiting, and handed back to the box if the run ends without it arriving.
 */
export interface PendingSteer {
  id: string;
  text: string;
  conversationId: string;
  runId: string;
  at: string;
  delivered: boolean;
}

/**
 * Mark the pending messages these events show arriving.
 *
 * Returns the same array when nothing changed. Sticky: once seen delivered, a message stays delivered
 * even after its event has scrolled out of the window the page keeps, which is what makes it safe to
 * decide at the end of a long run what to hand back.
 */
export function noteDeliveries(pending: readonly PendingSteer[], events: readonly { event_type: string; payload: Record<string, unknown> }[]): readonly PendingSteer[] {
  if (pending.length === 0) return pending;
  const arrived = new Set<string>();
  for (const event of events) {
    if (event.event_type === "steered" && typeof event.payload["id"] === "string") arrived.add(event.payload["id"]);
  }
  if (!pending.some((steer) => !steer.delivered && arrived.has(steer.id))) return pending;
  return pending.map((steer) => (!steer.delivered && arrived.has(steer.id) ? { ...steer, delivered: true } : steer));
}

/** An id the daemon accepts, unique enough to de-duplicate a retry and nothing else. */
export function steerId(random: () => number = Math.random): string {
  return `steer-${Date.now().toString(36)}-${Math.floor(random() * 36 ** 8).toString(36)}`;
}

/** How long a pause held, in the words of a transcript line. */
export function heldFor(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return t("app.heldSeconds", { seconds });
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t("app.heldMinutes", { minutes });
  return t("app.heldHours", { hours: Math.round(minutes / 6) / 10 });
}

export const PAUSE_ICON = "M6.5 5h4v14h-4ZM13.5 5h4v14h-4Z";
export const RESUME_ICON = "M7.5 4.5v15L19.5 12Z";
export const STOP_ICON = "M6 6h12v12H6Z";

/**
 * Relabel a button that is an icon, without touching the icon.
 *
 * Setting `textContent` on it — which is what the text Stop button was given — replaces the drawing
 * with the word, so an icon button is only ever relabelled through what a screen reader and a tooltip
 * read.
 */
export function labelIcon(button: HTMLElement, label: string): void {
  button.setAttribute("aria-label", label);
  button.setAttribute("title", label);
}

/** Draw a path into an icon button, replacing whatever it drew before. */
export function drawIcon(button: HTMLElement, path: string): void {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const drawn = document.createElementNS("http://www.w3.org/2000/svg", "path");
  drawn.setAttribute("d", path);
  svg.append(drawn);
  button.replaceChildren(svg);
  button.dataset["icon"] = path;
}
