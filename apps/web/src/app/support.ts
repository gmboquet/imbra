import type { Authority } from "@imbra/client-contracts";
import type { WorkbenchDocument } from "../workbench-models.js";
import { t } from "../i18n.js";
/*
 * What the application's features share that is not state: constants, small helpers and the
 * functions other modules import from the app.
 */

/** One screenful of stored claims, with more on request. */
export const CLAIM_PAGE = 25;

/**
 * How many plan exchanges to keep.
 *
 * Enough to read back a planning session, few enough that a year of them does not become the largest
 * thing in browser storage. The plan itself is the durable artefact; this is the record of how it got
 * that way.
 */
export const PLAN_POSTS = 200;

export const planPostsKey = (workspace: string): string => `imbra.app:plan-posts:${workspace}`;

export const readArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
export const numberOr = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

export const $ = <T extends Element>(root: ParentNode, selector: string): T => {
  const element = root.querySelector(selector);
  if (!element) throw new Error(`Missing required application element: ${selector}`);
  return element as T;
};

export const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string | number,
  className?: string,
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = String(text);
  if (className) node.className = className;
  return node;
};

export const formatBytes = (size: number | null | undefined): string => {
  if (size === null || size === undefined) return t("app.unknownSize");
  if (size < 1024) return `${size} B`;
  if (size < 1024 ** 2) return `${(size / 1024).toFixed(1)} KiB`;
  return `${(size / 1024 ** 2).toFixed(1)} MiB`;
};

/**
 * What the app holds before the gateway has ever answered.
 *
 * `state` used to be assigned only from a successful workbench read, so on an offline start it was
 * `undefined` and every surface that touched it threw. The transcript came up blank while two
 * conversations and their messages sat in local storage — the exact situation the archive exists for —
 * and each guard added to one field only moved the failure to the next one.
 *
 * Nothing here is a claim about the world: every list is empty and every id is blank, which is the
 * honest description of "we have not been told anything yet". The connection line is what says so.
 */
export const emptyWorkbench = (): WorkbenchDocument => ({
  schema_version: "1.0.0",
  session: {
    schema_version: "1.0.0",
    session_id: "",
    principal_id: "",
    created_at: "",
    expires_at: "",
    authority: emptyAuthority(),
    event_cursor: null,
    extensions: {},
  },
  problem: {
    schema_version: "1.0.0",
    problem_id: "",
    objective: "",
    output_schema: "",
    acceptance: {},
    evidence: [],
    inputs: [],
    authority: emptyAuthority(),
    budget: {
      wall_seconds: 0,
      cpu_seconds: 0,
      accelerator_seconds: 0,
      memory_bytes: 0,
      storage_bytes: 0,
      network_bytes: 0,
      tokens: 0,
      cost: 0,
      child_depth: 0,
    },
    parent_problem_id: null,
    extensions: {},
  },
  program: {
    schema_version: "1.0.0",
    program_id: "",
    problem_id: "",
    nodes: [],
    architecture_epoch: "",
    revision: 0,
    parent_program_sha256: null,
  },
  execution: { run_id: "", revision: 0, status: "idle", work: [] },
  event_page: { schema_version: "1.0.0", events: [], next_cursor: "", has_more: false },
  result: {
    schema_version: "1.0.0",
    problem_id: "",
    // Not a verdict about any work: nothing has been asked yet. `insufficient` is the closest the
    // contract has to "there is not enough here to say", which is exactly true before the first read.
    status: "insufficient",
    output: null,
    evidence: [],
    limitations: [],
    unresolved: [],
    run_id: null,
  },
  knowledge: { snapshot_id: "", claims: [], gaps: [] },
  approvals: [],
  artifacts: [],
});

/**
 * How often an idle app checks that its gateway is still there.
 *
 * Long enough to be nothing on a local machine, short enough that "Connected to this machine." is never
 * badly out of date. The gateway is on this machine; the read costs a loopback round trip.
 */
export const HEARTBEAT_MS = 10_000;
/**
 * How often, at most, a streaming reply is redrawn.
 *
 * Every streamed token arrived as its own event and each one redrew the whole transcript. A reply of
 * sixteen thousand characters came as four thousand events in under two minutes, each redraw taking
 * longer than the last as the reply grew, and the page stopped answering: no scroll, no click, and
 * three thousand requests queued behind the work until the browser refused to open more. Eight
 * redraws a second is faster than anybody reads.
 */
export const STREAM_REDRAW_MS = 120;

/**
 * How many live events to hold in memory.
 *
 * The same size of window the daemon's own recent page keeps. This grows for as long as the window is
 * open, and a long session on a chatty run would otherwise keep every event of it alive for a view
 * that shows the last handful.
 */
export const LIVE_EVENTS = 400;

/** Discard reasoning fragments before reply text so long streams preserve the start of the answer. */
export function trimLive(live: Map<string, { event_type: string }>, keep = LIVE_EVENTS): void {
  if (live.size <= keep) return;
  for (const [id, event] of live) {
    if (live.size <= keep) return;
    if (event.event_type === "reasoning") live.delete(id);
  }
  while (live.size > keep) {
    const oldest = live.keys().next().value;
    if (oldest === undefined) break;
    live.delete(oldest);
  }
}

/**
 * How far from the bottom still counts as following the conversation.
 *
 * Roughly two lines. A fractional scroll position, a sub-pixel line height and the browser's own
 * rounding all leave a reader who is at the bottom a pixel or two off it, and an exact test would
 * decide they had scrolled away on the first line of an answer.
 */
export const FOLLOWING_WITHIN = 48;

export const nowRFC3339 = (): string => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
export const identifier = (prefix: string): string =>
  `${prefix}-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`}`;

export const emptyAuthority = (): Authority => ({
  principals: [],
  readable_scopes: [],
  writable_scopes: [],
  allowed_effects: ["pure"],
  approvals: [],
});

/**
 * How sure the runtime is, in words a reader can act on.
 *
 * `-1` is the wire's way of saying "never measured" — spelled differently from 0 so a client cannot
 * confuse "we never checked" with "we checked and it is worthless". Rendered raw it reached the screen
 * as "confidence -1", which reads as a broken number rather than as an absence.
 *
 * "asserted" also goes: it is the wire's word for a claim that supersedes nothing, and it tells a
 * reader nothing they can do anything with.
 *
 * `named` is for a line that already leads with the file ("read from porosity.csv"): there "read from
 * the file" would say the same thing again, less exactly, so it is left out, and so is the percentage
 * it stands in for.
 */
export const claimStanding = (
  state: string,
  confidence: number,
  basis?: string | null,
  describedBy?: string | null,
  modality?: string | null,
  named = false,
): string => {
  const standing = state === "revises" ? t("app.claim.revises") : t("app.claim.current");

  // How it was obtained, which is the part that actually distinguishes one claim from another. All 273
  // stored claims rendered the identical "current · 90% confidence" — the number is the same *because*
  // the basis is the same, so the label carried no information at all.
  //
  // "read from the file" and "a model's reading of a picture" is the whole distinction: the first can be
  // quoted back and checked against the file, the second is an impression with an error rate.
  /*
   * What was actually read, rather than a picture every time.
   *
   * "Described" meant one thing when pictures were the only described modality, and it now covers a
   * vision model on a photograph, the same model on sampled video frames, and a nominated transcriber
   * on a recording. A transcript of a WAV file rendered as "stub-transcriber.sh's reading of a
   * picture", which is a wrong word in the one line whose whole job is to say where a claim came from.
   *
   * The claim already carried `modality`; the label simply did not look at it.
   */
  // Chosen inside the message rather than joined to the reader's name here: a possessive assembled from
  // two halves has no right word order in most languages.
  const looked = modality === "audio" || modality === "video" || modality === "image" ? modality : "other";
  /*
   * `checked` is the top of the ladder and had no case at all.
   *
   * A claim somebody read and confirmed, or read and rewrote, is the strongest thing in this store —
   * it is the standard every other rung approximates — and it fell through to the bare percentage,
   * which is the display this function exists to avoid. So the best evidence here was shown exactly
   * as the weakest: "95% confidence", a number nobody counted.
   */
  const how =
    basis === "checked"
      ? t("app.claim.checked")
      : basis === "decoded"
        ? t("app.claim.decoded")
        : basis === "described"
          ? describedBy === null || describedBy === undefined
            ? t("app.claim.describedByModel", { modality: looked })
            // Show the model name without the publisher or revision.
            : t("app.claim.describedBy", { model: describedBy.split("@")[0]!.split("/").pop() || describedBy, modality: looked })
          : null;

  // The percentage is shown only where nothing better is available. Where the basis is known the number
  // is that basis read back out of a fixed table — 0.9 for anything decoded — so printing both says the
  // same thing twice and dresses an ordinal rank as a measurement. The ladder is ordinal on purpose:
  // "read from the file" outranks "a model's reading of a picture" without either being calibrated, and
  // a reader who sees "90%" on all 211 rows will reasonably believe somebody counted something.
  if (named && basis === "decoded") return standing;
  // Words read off a picture: the row names the recogniser beside this (`claimOrigin`), and the passage
  // carries the engine's own figure for the page. The percentage was the store's rung times that figure,
  // "57% confidence" beside a passage saying the engine put the page at 95%, which read as a contradiction.
  if (basis === "recognized") return standing;
  const sureness = how
    ? null
    : confidence >= 0 && confidence <= 1
      ? t("app.claim.confidence", { percent: Math.round(confidence * 100) })
      : t("app.claim.confidenceNotMeasured");

  return [standing, how, sureness].filter(Boolean).join(" · ");
};

/**
 * What an approval would let the agent do, in words rather than in the runtime's vocabulary.
 *
 * "Effects: pure, external" reads as a contradiction — `pure` and `external` sound like opposites, and
 * "pure, write" worse. They are the runtime's effect classes, not a description of anything a person is
 * being asked to permit.
 */
export const effectsInWords = (effects: readonly string[]): string => {
  const said = effects
    .map((effect) =>
      effect === "pure"
        ? null // Computing nothing observable is not a permission anybody needs to grant.
        : effect === "read"
          ? "read your files"
          : effect === "write"
            ? "change your files"
            : effect === "external"
              ? "run an external action (such as a program or network request)"
              : effect,
    )
    .filter((x): x is string => x !== null);
  return said.length === 0 ? "Nothing outside this run" : said.join(" and ");
};

/**
 * When an approval lapses, in the same clock the rest of the app uses.
 *
 * A raw UTC stamp with milliseconds sat beside local times everywhere else, so a request made at 5:33pm
 * displayed as expiring at "09:33:22.219Z" and every pending item looked eight hours stale.
 */
export const expiryInWords = (at: string): string => {
  const when = new Date(at);
  if (Number.isNaN(when.getTime())) return at;
  const minutes = Math.round((when.getTime() - Date.now()) / 60_000);
  if (minutes < 0) return "already lapsed";
  if (minutes < 60) return `lapses in ${minutes} minute${minutes === 1 ? "" : "s"}`;
  return `lapses at ${when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
};

/**
 * Let go of a chip's picture.
 *
 * A thumbnail made from dropped bytes is an object URL, and an object URL holds the image in memory
 * until it is revoked or the page goes away. Nothing revoked these, so a morning of dropping
 * screenshots into a conversation kept every one of them alive behind chips that had long since been
 * sent. Safe to call on anything: a chip with no picture has nothing to release.
 */
export const forget = (attachment: { thumbnail?: string } | undefined): void => {
  if (attachment?.thumbnail?.startsWith("blob:")) URL.revokeObjectURL(attachment.thumbnail);
};

export const errorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error ? error.message : fallback;

/**
 * Where a dropped item actually lives on disk, or `null` when the window cannot tell.
 *
 * A plain browser deliberately withholds this: a page gets the bytes of a dropped file and never its
 * location, which is a privacy boundary and not a bug. A desktop shell can lift it, and different
 * shells lift it differently — some hang a `path` on the `File`, and dragging from a file manager
 * usually also puts a `file://` URI on the drag as text.
 *
 * Returning `null` rather than guessing is the point. A control that silently does nothing when a drop
 * carries no path is worse than one that says it cannot see where the folder came from.
 */
/**
 * Where a shell drop landed, in the coordinates the DOM uses.
 *
 * Tauri reports the pointer in physical device pixels. On a retina display those are twice the CSS
 * pixels `getBoundingClientRect` returns, so an untranslated hit-test lands at roughly double the
 * intended point — off the bottom-right of the window on every Mac with a retina screen, which would
 * silently send every drop to the wrong surface.
 *
 * `null` when the shell did not say where, so the caller falls back rather than hit-testing a guess.
 */
export const dropPoint = (
  payload: { position?: unknown } | undefined,
  devicePixelRatio: number,
): { x: number; y: number } | null => {
  const position = payload?.position as { x?: unknown; y?: unknown } | undefined;
  if (typeof position?.x !== "number" || typeof position?.y !== "number") return null;
  const ratio = devicePixelRatio > 0 ? devicePixelRatio : 1;
  return { x: position.x / ratio, y: position.y / ratio };
};

/** Whether a point is within a rectangle, inclusive of its edges. */
export const within = (
  point: { x: number; y: number } | null,
  box: { left: number; right: number; top: number; bottom: number },
): boolean =>
  point !== null &&
  point.x >= box.left &&
  point.x <= box.right &&
  point.y >= box.top &&
  point.y <= box.bottom;

/**
 * Commands that exist to be run again.
 *
 * The daemon returns the cached receipt for an idempotency key it has already seen, which is the right
 * behaviour for a revoke or a delete and the wrong one for these: every one is offered with a button
 * that says to press it again, and every one de-duplicates or overwrites whatever it produces.
 *
 *  - `optical.measure` renders pages and reads them back; it writes a table only if a held-out check
 *    accepts one, and running it after indexing more documents is the whole point.
 *  - `corpus.rebuild` reconstructs the corpus from the event log and adds only what is missing.
 *  - `history.import` adds only calls the corpus does not already hold, and says so on its own button.
 *  - `corpus.export` and `corpus.import` write and read a bundle at a named path; re-running after the
 *    file has changed is the ordinary case.
 *
 * Everything not listed keeps the content-derived key, because a duplicate is not recoverable.
 */
/**
 * The picks that are instructions to the router rather than models to run.
 *
 * Kept beside the picker that offers them, so adding a third mode is one edit rather than two that
 * have to be remembered together. Missing that second edit is what left `@fast` sending itself as a
 * model name to a daemon that had always been ready to route on it.
 */
export const ROUTING_MODES = new Set(["cheap", "fast"]);

export const REPEATABLE_COMMANDS = new Set([
  /*
   * A stop is meant for the run in front of you, every time it is pressed.
   *
   * Keyed on its payload, it carried the same key for every run started from the chat — `run.stop:{}` —
   * and the daemon, which returns the saved receipt for a key it has seen, answered every stop after the
   * first one of its lifetime with that first receipt. The button said "Stopped" and the run went on.
   * Stopping twice is harmless: a run that has ended is not stopped again.
   */
  "run.stop",
  // Fitting a map again after more ground is indexed is the whole point of the button, and it
  // overwrites whatever it produced last time.
  "ground.fit",
  "optical.measure",
  "corpus.rebuild",
  "corpus.export",
  "corpus.import",
  "history.import",
  // Fitting the router again after more verdicts is the whole point of the button.
  "routing.fit",
  // Which model plays which part, from Settings rather than from a text editor on the config file.
  "config.model_classes.set",
  // Which model reads pictures; chosen, changed and changed back, each press is its own command.
  "config.readers.set",
  // Routing trials, off and on again: each choice is its own command, as the readers' are.
  "config.routing_trials.set",
  /*
   * A verdict is the person's latest word on a reply, and the daemon keeps the last one given.
   *
   * Keyed on its payload, "Answered", then "Not what I asked", then "Answered" again sent the first
   * key a second time; the daemon returned the first press's receipt, the button said recorded, and
   * the run stayed labelled "not what I asked". A verdict recorded twice is the same label.
   */
  "feedback.verdict",
]);

/** Commands that take minutes rather than seconds, and need a deadline that admits it. */
export const SLOW_COMMANDS = new Set(["optical.measure", "history.import", "corpus.rebuild", "ground.fit"]);

/**
 * Storage that answers even when the browser refuses it.
 *
 * A private window throws on `localStorage` rather than returning null, and a setting somebody cannot
 * change is worse than one the browser will not remember. Every failure costs the memory, never the
 * choice.
 */
export function safeStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> {
  return {
    getItem: (key) => {
      try {
        return localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    setItem: (key, value) => {
      try {
        localStorage.setItem(key, value);
      } catch {
        /* Remembered for this session only. */
      }
    },
    removeItem: (key) => {
      try {
        localStorage.removeItem(key);
      } catch {
        /* Nothing to forget. */
      }
    },
  };
}
