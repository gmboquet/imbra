/**
 * What this workspace has noticed about the person using it.
 *
 * The runtime has recorded behavioural signals since it was built — a refused approval, an interrupted
 * run, a question that came back reworded — and read them back exactly nowhere. So the app accumulated a
 * record of somebody's corrections that they could not see, argue with, or delete, and derived
 * preferences from it that no code consumed. Both halves of that are bad, and they are bad in opposite
 * directions: collecting without showing is the part that should never have shipped, and concluding
 * without acting is the part that made it look harmless.
 *
 * This surface fixes the first half. What is on screen is what is on disk, each conclusion points at the
 * evidence behind it, and any of it can be thrown away.
 *
 * Three more records sit under it, each from its own extension: what the router has to learn from and
 * whether one is fitted, what has been read off the person's own messages, and which answers they
 * judged. They are read the way the first one is. Every field may be missing and reads as nothing, but
 * a missing extension is never a zero: "this daemon says nothing about routing" and "no run has been
 * routed" are different facts, and only one of them is reassuring.
 */

/** One thing the runtime has concluded, and what it concluded it from. */
import { t } from "./i18n.js";
export interface Conclusion {
  /** Stable identity, which is what a withdrawal names. */
  key: string;
  /** What it constrains. */
  subject: string;
  stance: "avoid" | "require" | "prefer";
  /** The conclusion in the user's own terms, which for a refusal is what they refused. */
  statement: string;
  /** Which kind of signal produced it. */
  from: string;
  /** How many separate occasions produced it. */
  occurrences: number;
  lastAt: string;
}

export interface Learning {
  observed: {
    total: number;
    denials: number;
    interruptions: number;
    reasks: number;
    contested: Array<{ tool: string; denials: number }>;
  };
  conclusions: Conclusion[];
  withdrawn: number;
  /**
   * Whether the daemon published this at all.
   *
   * An older daemon says nothing, and "nothing has been noticed about you" is a very different claim
   * from "this deployment does not track it". The panel must be able to tell them apart, so the absence
   * is carried rather than flattened to zeroes.
   */
  present: boolean;
}

const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
/** A count the daemon may not publish at all, kept apart from one it publishes as zero. */
const counted = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** Read the extension, tolerating a daemon that publishes none of it or half of it. */
export function readLearning(raw: unknown): Learning {
  if (raw === null || typeof raw !== "object") {
    return { observed: { total: 0, denials: 0, interruptions: 0, reasks: 0, contested: [] }, conclusions: [], withdrawn: 0, present: false };
  }
  const root = raw as Record<string, unknown>;
  const observed = (root["observed"] ?? {}) as Record<string, unknown>;
  const contestedRaw = Array.isArray(observed["contested_tools"]) ? observed["contested_tools"] : [];
  const conclusionsRaw = Array.isArray(root["preferences"]) ? root["preferences"] : [];
  return {
    observed: {
      total: count(observed["total"]),
      denials: count(observed["approval_denials"]),
      interruptions: count(observed["interruptions"]),
      reasks: count(observed["reasks"]),
      contested: contestedRaw.flatMap((entry) => {
        const row = entry as Record<string, unknown>;
        const tool = text(row["tool"]);
        return tool === "" ? [] : [{ tool, denials: count(row["denials"]) }];
      }),
    },
    conclusions: conclusionsRaw.flatMap((entry) => {
      const row = entry as Record<string, unknown>;
      const key = text(row["key"]);
      // A conclusion with no key cannot be withdrawn, and one that cannot be withdrawn should not be
      // shown: it would be a statement about somebody with no way for them to answer it back.
      if (key === "") return [];
      const stance = text(row["stance"]);
      return [{
        key,
        subject: text(row["subject_name"]),
        stance: stance === "require" || stance === "prefer" ? stance : "avoid",
        statement: text(row["statement"]),
        from: text(row["source_kind"]),
        occurrences: Math.max(1, count(row["occurrences"])),
        lastAt: text(row["last_at"]),
      } as Conclusion];
    }),
    withdrawn: count(root["withdrawn"]),
    present: true,
  };
}

/**
 * The sentence at the top.
 *
 * "Nothing has been noticed about how you work" is the most reassuring thing this panel can say, and it
 * is worth saying plainly rather than leaving a reader to infer it from three zeroes.
 */
export function noticedLine(learning: Learning): string {
  if (!learning.present) return t("settings.thisDaemonDoesNotRecord");
  const { denials, interruptions, reasks } = learning.observed;
  if (denials + interruptions + reasks === 0) return t("settings.nothingHasBeenNoticedAbout");
  const parts: string[] = [];
  if (denials > 0) parts.push(`${denials} refused proposal${denials === 1 ? "" : "s"}`);
  if (interruptions > 0) parts.push(`${interruptions} interrupted run${interruptions === 1 ? "" : "s"}`);
  if (reasks > 0) parts.push(`${reasks} question${reasks === 1 ? "" : "s"} you asked again in different words`);
  return t("settings.noticed", { join: parts.join(", ") });
}

/**
 * How a conclusion reads to the person it is about.
 *
 * Second person, and always paired with what it came from. "Avoids shell" is an assertion about
 * somebody; "you refused: rm -rf build" is a thing that happened, which they can check against their own
 * memory and disagree with on the evidence rather than on the label.
 */
export function conclusionLine(conclusion: Conclusion): string {
  const stance =
    conclusion.stance === "avoid"
      ? t("settings.steerAwayFrom", { subject: conclusion.subject })
      : conclusion.stance === "require"
        ? t("settings.alwaysUse", { subject: conclusion.subject })
        : t("settings.prefer", { subject: conclusion.subject });
  const seen = conclusion.occurrences === 1 ? t("settings.once") : t("settings.times", { occurrences: conclusion.occurrences });
  return `${stance} — ${briefly(conclusion.statement)} (${seen})`;
}

/**
 * What was refused, on one line.
 *
 * A refused command is the evidence, and a model's commands run long: one refusal of a shell script
 * was twelve lines in this list (2026-09-30), and four refusals filled the screen. Its opening is
 * enough to recognise it by; the row keeps the whole of it for whoever points at it.
 */
export function briefly(statement: string, most = 110): string {
  const flat = statement.replace(/\s+/g, " ").trim();
  if (flat.length <= most) return flat;
  const cut = flat.slice(0, most);
  const space = cut.lastIndexOf(" ");
  return `${(space > most * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:|&-]+$/, "")}…`;
}

/** "1 conclusion", not "1 conclusion(s)". The parenthesised plural is a note to the reader that nobody
 *  finished writing the sentence. */
const thrownOut = (n: number): string => (n === 1 ? t("settings.conclusion", { n }) : t("settings.conclusions", { n }));

function paragraph(className: string, body: string): HTMLParagraphElement {
  const el = document.createElement("p");
  el.className = className;
  el.textContent = body;
  return el;
}

/** The records under the first one, each already read; a block left out is not drawn at all. */
export interface LearningBlocks {
  routing?: Routing;
  communication?: Communication;
  styleCorpus?: StyleCorpus;
  /** Which model plays which part, and what could; absent when the daemon publishes none. */
  modelClasses?: ModelClasses;
  /** Pressing "Save" under the class bindings; left out where nothing can apply it. */
  saveModelClasses?: (classes: Record<ModelClassName, string>) => void;
  /** Pressing "Fit" for a class, or "Fit the router" from an older daemon. Left out where nothing can run it. */
  fitRouter?: (forClass?: string) => void;
  /** Whether the daemon refits by itself, and what it is waiting for; absent when it publishes none. */
  selfTraining?: SelfTraining;
  /**
   * Where routing is drawn when it has a section of its own, as it does in Settings. That section's
   * opening line carries the "Routing" heading, so the block is drawn there without repeating it.
   * Left out, routing is drawn in the panel after the class bindings, under its own heading.
   */
  routingHost?: HTMLElement;
  /** Pressing "Fit the reply-style specialist"; left out where nothing can run it. */
  fitStyle?: () => void;
  /**
   * Whether this machine can fit anything now, as the Training panel reads it (`startableFrom`): no
   * trainer nominated, or a fit already running, withholds the reply-style button too. Left out, the
   * corpus alone decides.
   */
  styleStartable?: { ok: boolean; because: string };
  /** Pressing a verdict on a reply listed under Routing; left out, the list is not drawn. */
  judgeReply?: JudgeReply;
  /** Set a reply aside as teaching nothing, such as a test; resolves to whether the daemon recorded it. */
  setAside?: SetReplyAside;
  /** Choosing whether routing trials run, under Routing; left out, the choice is not drawn. */
  setRoutingTrials?: SetRoutingTrials;
}

/** The binding selects drawn into each container last time, so a choice can be carried over a redraw. */
const drawnSelects = new WeakMap<HTMLElement, Map<ModelClassName, HTMLSelectElement>>();

/** Draw the panel. Rebuilt whole, like every other list here. */
export function renderLearning(container: HTMLElement, learning: Learning, blocks: LearningBlocks = {}): void {
  /*
   * What the person has chosen and not yet saved, read before the panel is rebuilt. The whole panel
   * is redrawn on every workbench refresh, a few seconds apart, and a select rebuilt from the daemon's
   * bindings forgot the choice made in it before Save could be pressed.
   */
  const pending = new Map<string, string>();
  for (const [name, select] of drawnSelects.get(container) ?? []) pending.set(name, select.value);
  container.replaceChildren();
  renderNoticed(container, learning);
  if (blocks.modelClasses !== undefined) {
    drawnSelects.set(container, renderModelClasses(container, blocks.modelClasses, blocks.saveModelClasses, pending));
  } else {
    drawnSelects.delete(container);
  }
  if (blocks.routing !== undefined) {
    if (blocks.routingHost !== undefined) {
      // Not while its trials menu is open: rebuilt on every workbench read, it closed under the pointer.
      if (!menuOpenIn(blocks.routingHost)) {
        blocks.routingHost.replaceChildren();
        renderRouting(blocks.routingHost, blocks.routing, blocks.fitRouter, blocks.selfTraining, false, blocks.judgeReply, blocks.setAside, blocks.setRoutingTrials);
      }
    } else renderRouting(container, blocks.routing, blocks.fitRouter, blocks.selfTraining, true, blocks.judgeReply, blocks.setAside, blocks.setRoutingTrials);
  }
  if (blocks.communication !== undefined) renderCommunication(container, blocks.communication);
  if (blocks.styleCorpus !== undefined) renderStyleCorpus(container, blocks.styleCorpus, blocks.fitStyle, blocks.styleStartable);
}

function renderNoticed(container: HTMLElement, learning: Learning): void {
  // No heading of its own: Settings draws this panel into a section whose opening line carries "What
  // this workspace has noticed", and shows this summary sentence there while the section is closed.
  const summary = paragraph("admin-noticed", noticedLine(learning));
  summary.dataset["noticed"] = "summary";
  container.append(summary);

  if (!learning.present) return;

  if (learning.observed.contested.length > 0) {
    // Where the runtime keeps proposing work the person keeps refusing. That is a policy disagreement
    // rather than a capability problem, and it will not improve by making the model better at the task.
    const contested = learning.observed.contested
      .map((c) => `${c.tool} (${c.denials})`)
      .join(", ");
    container.append(paragraph("muted", t("settings.mostOftenRefused", { contested })));
  }

  if (learning.conclusions.length === 0) {
    container.append(
      paragraph(
        "muted",
        learning.withdrawn > 0
          ? t("settings.nothingIsBeingCarriedForward", { thrownOut: thrownOut(learning.withdrawn) })
          : t("settings.nothingHasBeenConcludedFrom"),
      ),
    );
    return;
  }

  /*
   * Exactly what these do, said once at the top of the list.
   *
   * This line read "noted, and not yet acted on" while nothing consumed these at all, and it has to
   * keep pace with what is true: a conclusion now surfaces on the approval card when the same proposal
   * comes back, and it still gates nothing. Both halves matter. Somebody who thinks the agent is
   * quietly avoiding things it is not will misread every run; somebody who thinks these are inert will
   * be surprised by a line appearing under a command.
   */
  container.append(
    paragraph(
      "muted",
      t("settings.theseDoNotBlockAnything") +
        t("settings.decisionCardSaysSoAnd"),
    ),
  );

  const list = document.createElement("ul");
  list.className = "admin-list";
  list.setAttribute("aria-label", t("settings.whatThisWorkspaceHasConcluded"));

  for (const conclusion of learning.conclusions) {
    const row = document.createElement("li");
    const label = document.createElement("span");
    label.textContent = conclusionLine(conclusion);
    if (briefly(conclusion.statement) !== conclusion.statement) label.title = conclusion.statement;

    const withdraw = document.createElement("button");
    withdraw.type = "button";
    withdraw.dataset["withdraws"] = conclusion.key;
    // Named for what it withdraws. A column of buttons all announcing "Withdraw" is the defect the
    // Retire buttons had, and it is worse here: these rows differ only in their text.
    withdraw.setAttribute("aria-label", t("settings.withdraw2", { conclusionLine: conclusionLine(conclusion) }));
    withdraw.textContent = t("settings.withdraw");

    row.append(label, withdraw);
    list.append(row);
  }
  container.append(list);

  if (learning.withdrawn > 0) {
    container.append(
      paragraph("muted", t("settings.youHaveThrownOutBesides", { thrownOut: thrownOut(learning.withdrawn) })),
    );
  }
}

/**
 * Whether this exact proposal has been refused before.
 *
 * The panel in Settings says these conclusions are noted and not acted on, and that is the honest
 * description of a preference nothing consumes. This is the smallest thing that can be done with one
 * without overstepping: at the moment somebody is deciding, tell them what they decided last time.
 *
 * It does not gate anything. Silently declining a proposal because a person once refused something
 * similar would enforce a rule they never stated, in a place they cannot see, which is the failure the
 * preference machinery is written to avoid. Showing them their own history and leaving the decision
 * where it was is the version with no downside.
 *
 * Deliberately strict. A false "you refused this before" on an unrelated command teaches somebody to
 * ignore the line, and a warning nobody trusts is worse than no warning: so this matches near-identical
 * proposals and abstains on everything else.
 */
export function refusedBefore(
  action: string,
  conclusions: readonly Conclusion[],
  threshold = 0.85,
): Conclusion | undefined {
  const normalise = (text: string) =>
    text.toLowerCase().replace(/^refused:\s*/, "").replace(/\s+/g, " ").trim();
  const wanted = normalise(action);
  if (wanted === "") return undefined;
  const wordsOf = (text: string) => new Set(text.split(/[^a-z0-9._/-]+/).filter(Boolean));
  const asked = wordsOf(wanted);
  if (asked.size === 0) return undefined;

  let best: Conclusion | undefined;
  for (const conclusion of conclusions) {
    if (conclusion.stance !== "avoid") continue;
    const held = normalise(conclusion.statement);
    if (held === "") continue;
    let alike = held === wanted;
    if (!alike) {
      const seen = wordsOf(held);
      let shared = 0;
      for (const w of asked) if (seen.has(w)) shared++;
      const union = asked.size + seen.size - shared;
      alike = union > 0 && shared / union >= threshold;
    }
    // The most-observed match wins: "you refused this eleven times" is the more useful reminder.
    if (alike && (!best || conclusion.occurrences > best.occurrences)) best = conclusion;
  }
  return best;
}

/** The line shown beside a proposal somebody has refused before. */
export function refusalNote(conclusion: Conclusion): string {
  return conclusion.occurrences === 1
    ? t("settings.youRefusedThisOnceBefore")
    : t("settings.youRefusedThisTimesBefore", { occurrences: conclusion.occurrences });
}

/* =========================================================== what else the daemon has learned from you */

const record = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/**
 * A rate as a fraction of one.
 *
 * Recall, precision and AUC are fractions wherever they are computed, and the messages render them as
 * percentages; a daemon that publishes "83" rather than "0.83" would otherwise be shown as "8,300%".
 */
const fraction = (v: unknown): number => {
  const n = count(v);
  return n > 1 ? n / 100 : n;
};

const dated = (at: string): boolean => at !== "" && !Number.isNaN(Date.parse(at));

/** A section under the panel's own heading, named so a test or a stylesheet can find it. */
/* -------------------------------------------------------------------------------- who does what */

export type ModelClassName = "frontier" | "mid" | "small";
export const MODEL_CLASS_NAMES: readonly ModelClassName[] = ["frontier", "mid", "small"];

export interface ModelClassCandidate { provider: string; model: string; local: boolean; label: string }
export interface ModelClasses {
  present: boolean;
  classes: Record<ModelClassName, { provider: string | null; model: string | null }>;
  candidates: ModelClassCandidate[];
}

/** `provider:model`, the form the daemon's command takes and the config file holds. */
export function bindingKey(binding: { provider: string | null; model: string | null }): string {
  return binding.provider && binding.model ? `${binding.provider}:${binding.model}` : "";
}

export function readModelClasses(raw: unknown): ModelClasses {
  const root = record(raw);
  const classes = record(root?.["classes"]) ?? {};
  const one = (name: ModelClassName): { provider: string | null; model: string | null } => {
    const row = record(classes[name]);
    return { provider: typeof row?.["provider"] === "string" ? row["provider"] : null, model: typeof row?.["model"] === "string" ? row["model"] : null };
  };
  const candidates = (Array.isArray(root?.["candidates"]) ? root["candidates"] : []).flatMap((value) => {
    const row = record(value);
    return row && typeof row["provider"] === "string" && typeof row["model"] === "string"
      ? [{ provider: row["provider"], model: row["model"], local: row["local"] === true, label: typeof row["label"] === "string" ? row["label"] : `${row["model"]} (${row["provider"]})` }]
      : [];
  });
  return { present: root !== null, classes: { frontier: one("frontier"), mid: one("mid"), small: one("small") }, candidates };
}

/**
 * Three parts, three choices, one Save.
 *
 * Every class on this machine was bound to one local model, so a delegated run could never use a
 * second model, and the only way to change that was a text editor on the config file. The choices are
 * what the daemon says exists — each configured provider's model, each model the local runtime lists —
 * so a binding names something that can answer, and a binding the daemon holds that the list does not
 * offer is kept as its own choice rather than silently replaced.
 */
function renderModelClasses(
  container: HTMLElement,
  classes: ModelClasses,
  save?: (classes: Record<ModelClassName, string>) => void,
  pending: ReadonlyMap<string, string> = new Map(),
): Map<ModelClassName, HTMLSelectElement> {
  const block = section("model-classes", t("settings.whoDoesWhat"));
  block.append(paragraph("muted", t("settings.whoDoesWhatHelp")));
  if (!classes.present) {
    block.append(paragraph("muted", t("settings.whoDoesWhatUnpublished")));
    container.append(block);
    return new Map();
  }
  const selects = new Map<ModelClassName, HTMLSelectElement>();
  const labels: Record<ModelClassName, string> = { frontier: t("settings.classFrontier"), mid: t("settings.classMid"), small: t("settings.classSmall") };
  for (const name of MODEL_CLASS_NAMES) {
    const row = document.createElement("label");
    row.className = "workspace-setting";
    const caption = document.createElement("span");
    caption.textContent = labels[name];
    const select = document.createElement("select");
    select.dataset["modelClass"] = name;
    const current = bindingKey(classes.classes[name]);
    const offered = classes.candidates.map((candidate) => ({ key: `${candidate.provider}:${candidate.model}`, label: candidate.label }));
    if (current !== "" && !offered.some((option) => option.key === current)) offered.unshift({ key: current, label: t("settings.bindingNotOffered", { binding: current }) });
    for (const option of offered) {
      const element = document.createElement("option");
      element.value = option.key;
      element.textContent = option.label;
      if (option.key === current) element.selected = true;
      select.append(element);
    }
    if (current === "") {
      const none = document.createElement("option");
      none.value = "";
      none.textContent = t("settings.bindingUnset");
      none.selected = true;
      select.prepend(none);
    }
    // Said on the select as well as on the option: the value is what Save reads. A choice made
    // before the panel was last redrawn, and not yet saved, is kept over the daemon's binding.
    const kept = pending.get(name);
    select.value = kept !== undefined && Array.from(select.children).some((option) => (option as HTMLOptionElement).value === kept) ? kept : current;
    selects.set(name, select);
    row.append(caption, select);
    block.append(row);
  }
  const button = document.createElement("button");
  button.type = "button";
  button.dataset["savesModelClasses"] = "true";
  button.textContent = t("settings.saveModelClasses");
  if (save === undefined) button.disabled = true;
  button.addEventListener("click", () => {
    const chosen = {} as Record<ModelClassName, string>;
    for (const name of MODEL_CLASS_NAMES) chosen[name] = selects.get(name)?.value ?? "";
    if (MODEL_CLASS_NAMES.some((name) => chosen[name] === "")) return;
    save?.(chosen);
  });
  block.append(button);
  container.append(block);
  return selects;
}

function section(name: string, heading: string | null): HTMLElement {
  const el = document.createElement("section");
  el.className = "admin-learning-block";
  el.dataset["learning"] = name;
  if (heading !== null) {
    const title = document.createElement("h3");
    title.textContent = heading;
    el.append(title);
  }
  return el;
}

/* ------------------------------------------------------------------------------------------ routing */

export interface RouterFit {
  /** Which decision it makes, in the daemon's own name for it. */
  forClass: string;
  trainedOn: number;
  threshold: number;
  /** Fractions of one: the share of misses it catches, and how often a catch is right. */
  recall: number;
  precision: number;
  /** Null when the fit did not measure it, and then it is not shown as a zero. */
  auc: number | null;
  savedAt: string;
}

export interface LastFit {
  at: string;
  /** "trained", "insufficient" or "useless"; anything else is the daemon's word, shown as given. */
  kind: string;
  reason: string;
}

/** One model class as a router sees it: what it holds, what it was judged on, and what its last fit said. */
export interface RoutingClass {
  name: string;
  /** "provider:model", or null when nothing is bound to the class. */
  boundTo: string | null;
  examples: number;
  delivered: number;
  /** Whether a router for it could change a choice: some class above it on the ladder is bound. */
  consultable: boolean;
  /** Enough judged runs of each outcome to fit on, and consultable. */
  fittable: boolean;
  lastFit: (LastFit & { boundTo: string | null }) | null;
}

export interface Routing {
  present: boolean;
  /** Per class, in the daemon's order; empty from a daemon that publishes only the pooled counts. */
  classes: RoutingClass[];
  runs: number;
  labelled: number;
  delivered: number;
  notDelivered: number;
  /** Labels the person gave outright in the app, against those read off what they did next. */
  saidByPerson: number;
  /** Labels given by verdicts posted to the daemon's API rather than pressed in the app; 0 from a daemon that does not say. */
  recordedThroughApi: number;
  /** Labels read off the person's next message, as the daemon counts them; null from a daemon that does not say. */
  readOffNextMessage: number | null;
  /** Labels a run gave itself by failing or coming back empty; null from a daemon that does not say. */
  fromRunEnding: number | null;
  /** Runs where the person picked the model themselves, so nothing was routed. */
  chosenByPerson: number;
  examples: { count: number; delivered: number; notDelivered: number; needTotal: number; needPerLabel: number };
  router: RouterFit | null;
  lastFit: LastFit | null;
  /** A fit in flight right now, so the block says so instead of showing the last outcome as current. */
  fitting: boolean;
  because: string;
  /** Answered replies nobody has judged: how many, and the newest few; empty from a daemon that does not say. */
  toJudge: { count: number; runs: ReplyToJudge[] };
  /**
   * How often a class the router passed over is tried anyway, as the daemon applies it: null where trials
   * are off, and absent from a daemon that does not say, which is then offered no choice about them.
   */
  trials?: { every: number; perDay: number } | null;
}

/** An answered reply nobody has judged, as the daemon lists it for the person to judge. */
export interface ReplyToJudge {
  runId: string;
  at: string;
  /** The start of the question, on one line. */
  asked: string;
  /** The start of the answer; null where the run's events no longer hold it. */
  reply: string | null;
  /** provider:model, as the routing record names it. */
  model: string;
  /** What the person's next message suggested, where it suggested anything; null where nothing has. */
  guessed: boolean | null;
  /** Sent to a class the router would have passed over, as a trial: its verdict is what the trial is for. */
  trial: boolean;
}

/** Read the routing extension, tolerating a daemon that publishes none of it or half of it. */
export function readRouting(raw: unknown): Routing {
  const root = record(raw);
  const examples = record(root?.["examples"]) ?? {};
  const router = record(root?.["router"]);
  const lastFit = record(root?.["last_fit"]);
  const toJudge = record(root?.["to_judge"]);
  const judgeRows = toJudge !== null && Array.isArray(toJudge["runs"]) ? (toJudge["runs"] as unknown[]) : [];
  const trialsHeld = root !== null && "trials" in root ? record(root["trials"]) : undefined;
  const trials = trialsHeld === undefined ? undefined
    : trialsHeld === null ? null : { every: count(trialsHeld["every"]), perDay: count(trialsHeld["per_day"]) };
  const classes =Object.entries(record(root?.["by_class"]) ?? {}).flatMap(([name, value]): RoutingClass[] => {
    const row = record(value);
    if (row === null) return [];
    const fit = record(row["last_fit"]);
    const boundTo = typeof row["bound_to"] === "string" && row["bound_to"] !== "" ? row["bound_to"] : null;
    return [{
      name, boundTo, examples: count(row["examples"]), delivered: count(row["delivered"]),
      consultable: row["consultable"] === true, fittable: row["fittable"] === true,
      lastFit: fit === null ? null : {
        at: text(fit["at"]), kind: text(fit["kind"]), reason: text(fit["reason"]),
        boundTo: typeof fit["bound_to"] === "string" && fit["bound_to"] !== "" ? fit["bound_to"] : null,
      },
    }];
  });
  return {
    present: root !== null,
    classes,
    fitting: root?.["fitting"] === true,
    runs: count(root?.["runs"]),
    labelled: count(root?.["labelled"]),
    delivered: count(root?.["delivered"]),
    notDelivered: count(root?.["not_delivered"]),
    saidByPerson: count(root?.["said_by_person"]),
    recordedThroughApi: count(root?.["recorded_through_api"]),
    readOffNextMessage: counted(root?.["read_off_next_message"]),
    fromRunEnding: counted(root?.["from_run_ending"]),
    chosenByPerson: count(root?.["chosen_by_person"]),
    examples: {
      count: count(examples["count"]),
      delivered: count(examples["delivered"]),
      notDelivered: count(examples["not_delivered"]),
      needTotal: count(examples["need_total"]),
      needPerLabel: count(examples["need_per_label"]),
    },
    router:
      router === null
        ? null
        : {
            forClass: text(router["for_class"]),
            trainedOn: count(router["trained_on"]),
            threshold: count(router["threshold"]),
            recall: fraction(router["escalation_recall"]),
            precision: fraction(router["escalation_precision"]),
            auc: router["auc"] === null || router["auc"] === undefined ? null : fraction(router["auc"]),
            savedAt: text(router["saved_at"]),
          },
    lastFit:
      lastFit === null ? null : { at: text(lastFit["at"]), kind: text(lastFit["kind"]), reason: text(lastFit["reason"]) },
    because: text(root?.["because"]),
    ...(trials !== undefined ? { trials } : {}),
    toJudge: {
      count: count(toJudge?.["count"]),
      // A row without a run id could not be judged, so it is not drawn with buttons that would fail.
      runs: judgeRows.flatMap((entry): ReplyToJudge[] => {
        const row = record(entry);
        const runId = text(row?.["run_id"]);
        if (row === null || !runId.startsWith("run-")) return [];
        return [{
          runId, at: text(row["at"]), asked: text(row["asked"]),
          reply: typeof row["reply"] === "string" && row["reply"] !== "" ? row["reply"] : null,
          model: text(row["model"]),
          guessed: typeof row["guessed"] === "boolean" ? row["guessed"] : null,
          trial: row["trial"] === true,
        }];
      }),
    },
  };
}

export interface SelfTraining {
  present: boolean;
  enabled: boolean;
  because: string;
  /** Each specialist's own standing, in the order a fit would take them; empty or absent from a daemon that does not say. */
  standings?: Array<{ specialist: string; because: string; ready: boolean }>;
  /** When the standings were weighed, which while the machine waits can be an hour before the line above. */
  weighedAt?: string;
}

/** The self-training extension: whether verdicts refit the routers by themselves, and what it waits on. */
export function readSelfTraining(raw: unknown): SelfTraining {
  const root = record(raw);
  const rows = root !== null && Array.isArray(root["waiting"]) ? (root["waiting"] as unknown[]) : [];
  return {
    present: root !== null, enabled: root?.["enabled"] === true, because: text(root?.["because"]),
    standings: rows.flatMap((entry) => {
      const row = record(entry);
      const specialist = text(row?.["specialist"]);
      return row === null || specialist === "" ? [] : [{ specialist, because: text(row["because"]), ready: row["ready"] === true }];
    }),
    weighedAt: text(root?.["weighed_at"]),
  };
}

/** The four specialists the daemon fits by itself, by the names the Training panel's buttons use. */
const SPECIALIST_NAMES: Record<string, () => string> = {
  "reply-style": () => t("settings.specialistReplyStyle"),
  "tool-call-reasoner": () => t("settings.specialistToolCallReasoner"),
  "tool-call-formatter": () => t("settings.specialistToolCallFormatter"),
  "page-reader": () => t("settings.specialistPageReader"),
};

/**
 * What each specialist is short of, under the line saying what the loop is waiting for.
 *
 * The loop's own line is about the machine, and on a machine busy with other work all day it was the
 * only line: nothing said that the reply-style specialist needed more judged replies, which is the one
 * thing the person could do something about.
 */
function selfTrainingStandings(training: SelfTraining): HTMLElement | null {
  const standings = training.standings ?? [];
  if (standings.length === 0) return null;
  const block = document.createElement("div");
  block.className = "self-training-standings";
  if (training.weighedAt !== undefined && dated(training.weighedAt)) {
    block.append(paragraph("muted", t("settings.selfTrainingStandings", { when: training.weighedAt })));
  }
  const list = document.createElement("ul");
  for (const standing of standings) {
    const item = document.createElement("li");
    item.dataset["specialist"] = standing.specialist;
    if (standing.ready) item.dataset["ready"] = "true";
    const name = document.createElement("strong");
    name.textContent = SPECIALIST_NAMES[standing.specialist]?.() ?? standing.specialist;
    item.append(name, document.createTextNode(` — ${standing.because}`));
    list.append(item);
  }
  block.append(list);
  return block;
}

/** The first line under Routing: how much there is to learn from, and where the labels came from. */
export function routingCountsLine(routing: Routing): string {
  if (!routing.present) return t("settings.thisDaemonDoesNotPublishRouting");
  if (routing.runs === 0) return t("settings.noRunsRecordedForRouting");
  const counts = {
    runs: routing.runs,
    chosen: routing.chosenByPerson,
    labelled: routing.labelled,
    said: routing.saidByPerson,
    /*
     * A label is the person's own verdict, a verdict posted to the API, one read off what they did next,
     * or the run's own ending -- it failed or came back empty -- and the daemon counts each. Found on
     * 2026-09-29: this counted the last two together as read off the next message, so a run that failed
     * was said to have been judged by what the person wrote after it. A daemon that does not count them
     * apart leaves the remainder where it was, since nothing here can tell the two apart.
     */
    inferred: routing.readOffNextMessage ?? Math.max(0, routing.labelled - routing.saidByPerson - routing.recordedThroughApi),
    ended: routing.readOffNextMessage === null ? 0 : routing.fromRunEnding ?? 0,
  };
  return routing.recordedThroughApi > 0
    ? t("settings.routingCountsWithApi", { ...counts, api: routing.recordedThroughApi })
    : t("settings.routingCounts", counts);
}

/** What is fitted, in the terms a fit is judged by — or that nothing is, and the daemon's reason. */
export function routerLine(routing: Routing): string {
  const { router, because } = routing;
  if (router === null) {
    return because === "" ? t("settings.noRouterIsFitted") : t("settings.noRouterIsFittedBecause", { because });
  }
  // A fit that did not measure its AUC is not one with an AUC of zero, which is what "(AUC 0)" said.
  if (router.auc === null) {
    return t("settings.routerFittedNoAuc", {
      forClass: router.forClass,
      trainedOn: router.trainedOn,
      recall: router.recall,
      precision: router.precision,
    });
  }
  return t("settings.routerFitted", {
    forClass: router.forClass,
    trainedOn: router.trainedOn,
    recall: router.recall,
    precision: router.precision,
    auc: router.auc,
  });
}

/**
 * The daemon's reason as the sentence it follows here: a capital, and a full stop.
 *
 * The daemon writes its reasons to follow a dash ("router: not trained — the mid class…"), and Settings
 * put them after a full stop, so each class read "not enough examples. the mid class answered its only
 * judged run, so … could only ever say 'do not escalate'".
 */
function asSentence(reason: string): string {
  const said = reason.trim();
  if (said === "") return said;
  const opened = said.charAt(0).toLocaleUpperCase() + said.slice(1);
  return /[.!?。！？]["'”’)]?$/u.test(opened) ? opened : `${opened}.`;
}

/** The last attempt, whichever way it went: a fit that found too little is a result too. */
export function lastFitLine(fit: LastFit): string {
  const outcome =
    fit.kind === "trained"
      ? t("settings.fitOutcomeTrained")
      : fit.kind === "insufficient"
        ? t("settings.fitOutcomeInsufficient")
        : fit.kind === "useless"
          ? t("settings.fitOutcomeUseless")
          : fit.kind === "unconsultable"
            ? t("settings.fitOutcomeUnconsultable")
            : fit.kind;
  return dated(fit.at)
    ? t("settings.lastFit", { when: fit.at, outcome, reason: asSentence(fit.reason) })
    : t("settings.lastFitUndated", { outcome, reason: asSentence(fit.reason) });
}

/**
 * Why the fit button is withheld, or null when it may be pressed.
 *
 * The bar is the daemon's, published beside the counts; this only compares. Below it the button is
 * disabled with the shortfall next to it rather than enabled and answered with "insufficient" — a
 * button that can only fail is a question with one answer.
 */
export function routerFitShortfall(routing: Routing): string | null {
  const { count, delivered, notDelivered, needTotal, needPerLabel } = routing.examples;
  if (count >= needTotal && delivered >= needPerLabel && notDelivered >= needPerLabel) return null;
  return t("settings.routerFitNeedsMore", { count, needTotal, delivered, notDelivered, needPerLabel });
}

/**
 * One row per bound class: what it holds, what it has been judged on, what its last fit said, and a Fit
 * button when a fit could do anything.
 *
 * The panel showed one "last fit", which was whichever class the self-training loop fitted last: a class
 * with three examples, every time, because the classes are fitted largest first. The frontier class's
 * verdict -- the only fit with evidence behind it -- was never on screen.
 */
function routingClassRows(routing: Routing, fit?: (forClass?: string) => void): HTMLElement {
  const list = document.createElement("ul");
  list.className = "routing-classes";
  for (const cls of routing.classes) {
    if (cls.boundTo === null && cls.lastFit === null) continue;
    const item = document.createElement("li");
    item.dataset["routingClass"] = cls.name;
    const head = document.createElement("div");
    head.className = "routing-class-head";
    const name = document.createElement("strong");
    name.textContent = cls.name;
    head.append(name, document.createTextNode(` · ${cls.boundTo ?? t("settings.routingClassUnbound")} · ${t("settings.routingClassCounts", { examples: cls.examples, delivered: cls.delivered })}`));
    if (cls.consultable && fit !== undefined) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "secondary";
      button.textContent = t("settings.fitThisClass");
      button.setAttribute("aria-label", t("settings.fitTheRouterForClass", { name: cls.name }));
      button.dataset["fitsRouter"] = cls.name;
      const { needTotal, needPerLabel } = routing.examples;
      if (!cls.fittable || routing.fitting) {
        button.disabled = true;
        button.title = t("settings.routingClassNeeds", { needTotal, needPerLabel, examples: cls.examples, delivered: cls.delivered });
      }
      button.addEventListener("click", () => fit(cls.name));
      head.append(button);
    }
    item.append(head);
    const fitted = cls.lastFit;
    item.append(paragraph("muted", fitted === null ? t("settings.routingClassNotFitted")
      : lastFitLine(fitted) + (fitted.boundTo !== null && cls.boundTo !== null && fitted.boundTo !== cls.boundTo ? ` ${t("settings.routingFitFor", { model: fitted.boundTo })}` : "")));
    if (cls.boundTo !== null && !cls.consultable) item.append(paragraph("muted", t("settings.routingClassTop")));
    list.append(item);
  }
  return list;
}

function renderRouting(container: HTMLElement, routing: Routing, fit?: (forClass?: string) => void, selfTraining?: SelfTraining, headed = true,
  judge?: JudgeReply, setAside?: SetReplyAside, setTrials?: SetRoutingTrials): void {
  const outer = section("routing", headed ? t("settings.routing") : null);
  /*
   * What a person can do here, first; how the learning stands, folded under one line.
   *
   * The section opened on six paragraphs of fitting statistics -- counts, the router's shortfall,
   * self-training, four specialists, three class cards -- and the one thing that moves any of it, the
   * replies waiting for a verdict, sat below them all. The statistics are all still here, one click away.
   */
  if (judge !== undefined && routing.present && routing.toJudge.runs.length > 0) outer.append(repliesToJudge(routing, judge, setAside));
  if (setTrials !== undefined && routing.present && routing.trials !== undefined) outer.append(trialsChoice(routing.trials, setTrials));
  const block = document.createElement("details");
  block.className = "routing-details";
  const summary = document.createElement("summary");
  summary.textContent = t("settings.routingHowItLearns");
  block.append(summary);
  outer.append(block);
  const counts = paragraph("admin-noticed", routingCountsLine(routing));
  counts.dataset["routing"] = "counts";
  block.append(counts);

  if (routing.present) {
    block.append(paragraph("muted", routerLine(routing)));
    if (routing.router !== null && dated(routing.router.savedAt)) {
      block.append(paragraph("muted", t("settings.routerSaved", { when: routing.router.savedAt })));
    }
    /*
     * When a fitted router is asked, in the daemon's words. The line above says how good it is; with a
     * router fitted the daemon's sentence was never drawn, so what it said about when the router is
     * consulted -- wrong until 2026-09-29, "whenever the cheapest model is chosen" -- reached nobody.
     */
    if (routing.router !== null && routing.because.trim() !== "") {
      const consulted = paragraph("muted", routing.because);
      consulted.dataset["routing"] = "consulted";
      block.append(consulted);
    }
    if (selfTraining?.present) {
      block.append(paragraph("muted", !selfTraining.enabled ? t("settings.selfTrainingOff")
        : selfTraining.because.trim() === "" ? t("settings.selfTrainingOn")
          : `${t("settings.selfTrainingOn")} ${t("settings.selfTrainingNow", { because: selfTraining.because })}`));
      const standings = selfTraining.enabled ? selfTrainingStandings(selfTraining) : null;
      if (standings !== null) block.append(standings);
    }
    if (routing.classes.length > 0) {
      // Per class, with a Fit per class: the pooled counts and the one button below them described a
      // fit that does not exist, since a router is fitted on one class's own judged runs.
      block.append(routingClassRows(routing, fit));
      if (routing.fitting) block.append(paragraph("muted", t("settings.routingFitting")));
      container.append(outer);
      return;
    }
    if (routing.lastFit !== null) block.append(paragraph("muted", lastFitLine(routing.lastFit)));

    const shortfall = routerFitShortfall(routing);
    const { count, delivered, notDelivered, needTotal, needPerLabel } = routing.examples;
    block.append(
      paragraph("muted", shortfall ?? t("settings.routerExamples", { count, delivered, notDelivered, needTotal, needPerLabel })),
    );

    const button = document.createElement("button");
    button.type = "button";
    button.dataset["fitsRouter"] = "true";
    button.textContent = t("settings.fitTheRouter");
    button.setAttribute("aria-label", t("settings.fitTheRouter2"));
    if (shortfall !== null) {
      button.disabled = true;
      button.title = shortfall;
    }
    // A fit takes a minute while the runtime is busy answering; the button waits with it.
    if (routing.fitting) {
      button.disabled = true;
      block.append(paragraph("muted", t("settings.routingFitting")));
    }
    if (fit !== undefined) button.addEventListener("click", () => fit());
    block.append(button);
  }
  container.append(outer);
}

/** Pressing a verdict in the list below; resolves to whether the daemon recorded it. */
export type JudgeReply = (runId: string, delivered: boolean) => Promise<boolean>;

/** Choosing whether routing trials run: "on" is one message in ten; resolves to whether the daemon took it. */
export type SetRoutingTrials = (trials: "off" | "on") => Promise<boolean>;

/**
 * Whether Auto · lowest cost now and then sends a message to a class it passed over, as one menu.
 *
 * Found on 2026-09-29: only an environment variable could turn trials off, which nobody can set from the
 * app. The menu shows what the daemon applies, so it says what the next routed message will do, and a
 * change is sent at once, as the picture reader's is. What a trial is, the section's own sentence says.
 */
function trialsChoice(trials: { every: number; perDay: number } | null, setTrials: SetRoutingTrials): HTMLElement {
  const row = document.createElement("label");
  row.className = "workspace-setting";
  row.dataset["routing"] = "trials";
  const caption = document.createElement("span");
  caption.textContent = t("settings.routingTrials");
  const select = document.createElement("select");
  select.dataset["routingTrials"] = "true";
  /*
   * "On" names the rate the daemon applies, and the default one in ten where trials are off, which is
   * what choosing it gives. Found on 2026-09-29 against a daemon started with the variable at 1: the menu
   * said one message in ten while every message a class was passed over for went to it.
   */
  const every = trials !== null && trials.every > 0 ? trials.every : 10;
  for (const [value, label] of [["on", t("settings.routingTrialsOneIn", { every })], ["off", t("settings.routingTrialsOff")]] as const) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    option.selected = (trials === null ? "off" : "on") === value;
    select.append(option);
  }
  select.value = trials === null ? "off" : "on";
  select.addEventListener("change", () => {
    const wanted = select.value === "off" ? "off" : "on";
    select.disabled = true;
    // Let go of the menu, so the redraw that follows the daemon's answer is not held off for it.
    select.blur?.();
    void setTrials(wanted).finally(() => { select.disabled = false; });
  });
  row.append(caption, select);
  return row;
}

/** Whether a menu inside this host has focus, which a native menu does while it is open. */
function menuOpenIn(host: HTMLElement): boolean {
  const active = typeof document === "undefined" ? null : document.activeElement;
  if (active === null || active === undefined || String(active.tagName).toLowerCase() !== "select") return false;
  for (let at: Element | null = active; at !== null; at = at.parentElement) if (at === host) return true;
  return false;
}

/**
 * Setting a reply aside as teaching nothing. The queue offered answered or not what I asked for every
 * reply, several of them other sessions' test prompts, and neither was true of a test.
 */
export type SetReplyAside = (runId: string) => Promise<boolean>;

/**
 * Verdicts this page has sent, by run: pressed and waiting, or recorded. Kept until the daemon's list
 * stops naming the run.
 *
 * The panel is rebuilt from the daemon's list whenever the app redraws, which it does the moment a
 * command is accepted and before the button that sent it hears back, and the list itself is refreshed on
 * the daemon's own schedule. Drawn from the list alone, a reply judged a moment ago came back unpressed
 * with its buttons live. What is kept here is only what this page sent and what the daemon said of it.
 */
const judgedHere = new Map<string, { delivered: boolean | null; recorded: boolean }>();

/**
 * The newest answered replies nobody has judged, each with the verdicts its reply row offers.
 *
 * The counts above say verdicts are what a router is short of, and the only place to give one was under
 * the reply itself, long scrolled past by the time anybody reads that here. With the question, the start
 * of the answer and the model beside two buttons, the shortfall can be filled where it is stated. A reply
 * the next message was read as judging says so: that guess is the label the corpus trusts least.
 */
function repliesToJudge(routing: Routing, judge: JudgeReply, setAside?: SetReplyAside): HTMLElement {
  const listed = new Set(routing.toJudge.runs.map((reply) => reply.runId));
  for (const runId of [...judgedHere.keys()]) if (!listed.has(runId)) judgedHere.delete(runId);
  const recorded = [...judgedHere.values()].filter((held) => held.recorded).length;
  const block = document.createElement("div");
  block.className = "routing-judge";
  block.dataset["routing"] = "to-judge";
  const heading = document.createElement("h4");
  heading.textContent = t("settings.repliesToJudgeHeading");
  const lead = paragraph("muted", t("settings.repliesToJudge", { count: Math.max(0, routing.toJudge.count - recorded) }) +
    (routing.toJudge.count > routing.toJudge.runs.length ? ` ${t("settings.repliesToJudgeShown", { shown: routing.toJudge.runs.length })}` : ""));
  const list = document.createElement("ul");
  list.className = "routing-judge-list";
  for (const reply of routing.toJudge.runs) list.append(replyToJudgeRow(reply, judge, setAside));
  block.append(heading, lead, list);
  return block;
}

function replyToJudgeRow(reply: ReplyToJudge, judge: JudgeReply, setAside?: SetReplyAside): HTMLLIElement {
  const item = document.createElement("li");
  item.dataset["judgeRun"] = reply.runId;
  const asked = paragraph("routing-judge-asked", reply.asked);
  asked.title = reply.asked;
  item.append(asked);
  if (reply.reply !== null) item.append(paragraph("muted routing-judge-reply", unmarked(reply.reply)));
  const model = reply.model.includes(":") ? reply.model.slice(reply.model.indexOf(":") + 1) : reply.model;
  const meta = [dated(reply.at) ? t("settings.replyToJudgeMeta", { model, when: reply.at }) : model];
  /*
   * A trial said in one word beside the model, and nothing more. Found on 2026-09-29: the list did not mark
   * the runs the router sent to a class it would have passed over, whose verdicts are what trials are for.
   */
  if (reply.trial) {
    item.dataset["trial"] = "true";
    meta.push(t("settings.replyTrial"));
  }
  if (reply.guessed !== null) meta.push(t(reply.guessed ? "settings.replyGuessedAnswered" : "settings.replyGuessedNotAnswered"));
  const actions = document.createElement("div");
  actions.className = "routing-judge-actions";
  actions.setAttribute("role", "group");
  actions.setAttribute("aria-label", t("journey.verdictAsk"));
  const state = document.createElement("span");
  state.className = "muted routing-judge-meta";
  state.dataset["idle"] = meta.join(" · ");
  // `null` is setting it aside: a third answer, for a reply nothing should be learned from.
  const make = (delivered: boolean | null): HTMLButtonElement => {
    const control = document.createElement("button");
    control.type = "button";
    control.className = "secondary button-small";
    control.dataset["verdict"] = delivered === null ? "aside" : String(delivered);
    control.textContent = delivered === null ? t("settings.leaveOut") : t(delivered ? "journey.verdictAnswered" : "journey.verdictNotAnswered");
    if (delivered === null) control.title = t("settings.leaveOutTitle");
    control.addEventListener("click", () => {
      // Pressed again it is recorded again, so a change of mind is one more press; a press that fails
      // leaves whatever was recorded before it.
      const before = judgedHere.get(reply.runId);
      const settle = (recorded: boolean): void => {
        if (recorded) judgedHere.set(reply.runId, { delivered, recorded: true });
        else if (before === undefined) judgedHere.delete(reply.runId);
        else judgedHere.set(reply.runId, before);
        paintVerdicts(reply.runId, item);
      };
      judgedHere.set(reply.runId, { delivered, recorded: false });
      paintVerdicts(reply.runId, item);
      void (delivered === null ? setAside!(reply.runId) : judge(reply.runId, delivered)).then(settle, () => settle(false));
    });
    return control;
  };
  actions.append(state, make(true), make(false), ...(setAside !== undefined ? [make(null)] : []));
  item.append(actions);
  paintVerdict(item);
  return item;
}

/**
 * An excerpt's words without the markdown around them.
 *
 * The daemon cuts the start of the reply as it was written, and on one line `**0.18**`, a backquoted
 * file name and a `##` heading read as noise between the words a reply is judged by.
 */
function unmarked(excerpt: string): string {
  return excerpt
    /*
     * A table's rule rows go and its cells read as a list: an answer led with its table was previewed as
     * "| Resource | Mean estimate | ... |---|---|" (2026-10-01).
     */
    .replace(/\|?(?:\s*:?-{3,}:?\s*\|)+(?:\s*:?-{3,}:?\s*)?/g, " ")
    .replace(/\s*\|\s*/g, " · ")
    .replace(/(?:\s*·\s*){2,}/g, " · ")
    .replace(/^\s*·\s*|\s*·\s*$/g, "")
    // Not `__`: tool names carry it (echo-tools__echo), and models bold with asterisks.
    .replace(/(\*\*|`+)/g, "")
    .replace(/(^|\s)#{1,6}\s+/g, "$1")
    .replace(/\s+-\s+(?=[^\s\d])/g, " · ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/** Every row drawn for a run, the one pressed included, since a redraw may have replaced it meanwhile. */
function paintVerdicts(runId: string, pressed: HTMLElement): void {
  paintVerdict(pressed);
  if (typeof document.querySelectorAll !== "function") return;
  for (const row of document.querySelectorAll<HTMLElement>(`[data-judge-run="${runId}"]`)) if (row !== pressed) paintVerdict(row);
}

/** A row's state line and buttons, from what this page has sent for its run. */
function paintVerdict(row: HTMLElement): void {
  const held = judgedHere.get(row.dataset["judgeRun"] ?? "");
  const state = row.querySelector<HTMLElement>(".routing-judge-meta");
  if (state !== null) {
    state.textContent = held === undefined ? state.dataset["idle"] ?? ""
      : !held.recorded ? t("journey.verdictRecording")
        : `${held.delivered === null ? t("settings.leftOut") : t(held.delivered ? "journey.verdictAnswered" : "journey.verdictNotAnswered")} · ${t("journey.verdictRecorded")}`;
  }
  const pressedAs = held?.delivered === null ? "aside" : String(held?.delivered);
  for (const button of row.querySelectorAll<HTMLButtonElement>("button")) {
    button.disabled = held !== undefined && !held.recorded;
    button.setAttribute("aria-pressed", String(held?.recorded === true && pressedAs === button.dataset["verdict"]));
  }
}

/* ------------------------------------------------------------------------------- how you communicate */

export interface Statement {
  /** Stable identity, which is what a withdrawal names. */
  key: string;
  /** language, length, time, format, correction or ask — the daemon's classes, carried for styling. */
  kind: string;
  /** In the daemon's words, shown as given. */
  statement: string;
  /** How many messages it was read from. */
  evidence: number;
  lastAt: string;
  withdrawn: boolean;
}

export interface Communication {
  present: boolean;
  /** How many of the person's messages were read. */
  messages: number;
  statements: Statement[];
  because: string;
}

export function readCommunication(raw: unknown): Communication {
  const root = record(raw);
  const rows = root !== null && Array.isArray(root["statements"]) ? (root["statements"] as unknown[]) : [];
  return {
    present: root !== null,
    messages: count(root?.["messages"]),
    statements: rows.flatMap((entry) => {
      const row = record(entry);
      const key = text(row?.["key"]);
      // The rule the conclusions follow: a statement about somebody that they cannot withdraw is not
      // shown, because it would leave them no way to answer it back.
      if (row === null || key === "") return [];
      return [
        {
          key,
          kind: text(row["kind"]),
          statement: text(row["statement"]),
          evidence: Math.max(0, count(row["evidence"])),
          lastAt: text(row["last_at"]),
          withdrawn: row["withdrawn"] === true,
        } as Statement,
      ];
    }),
    because: text(root?.["because"]),
  };
}

function renderCommunication(container: HTMLElement, communication: Communication): void {
  const block = section("communication", t("settings.howYouCommunicate"));
  if (!communication.present) {
    block.append(paragraph("muted", t("settings.thisDaemonDoesNotPublishCommunication")));
    container.append(block);
    return;
  }

  // The daemon's own sentence about why it says what it says, or nothing, shown as given.
  if (communication.because !== "") block.append(paragraph("admin-noticed", communication.because));
  if (communication.messages > 0) {
    block.append(paragraph("muted", t("settings.readFromYourMessages", { messages: communication.messages })));
  }
  if (communication.statements.length === 0) {
    if (communication.because === "") block.append(paragraph("muted", t("settings.nothingHasBeenReadFromYourMessages")));
    container.append(block);
    return;
  }

  const list = document.createElement("ul");
  list.className = "admin-list";
  list.setAttribute("aria-label", t("settings.howYouCommunicate"));
  for (const statement of communication.statements) {
    const row = document.createElement("li");
    row.dataset["statement"] = statement.key;
    row.dataset["kind"] = statement.kind;
    if (statement.withdrawn) {
      // Struck through rather than dropped: seeing it struck is how the person knows the withdrawal
      // took, and a row that vanished could as easily have been re-derived.
      row.dataset["withdrawn"] = "true";
      const struck = document.createElement("s");
      struck.textContent = statement.statement;
      const note = document.createElement("span");
      note.textContent = ` — ${t("settings.withdrawn")}`;
      row.append(struck, note);
    } else {
      const label = document.createElement("span");
      label.textContent = `${statement.statement} (${t("settings.seenInMessages", { evidence: statement.evidence })})`;
      const withdraw = document.createElement("button");
      withdraw.type = "button";
      // The attribute the conclusions' buttons carry, so the one listener in the app withdraws both.
      withdraw.dataset["withdraws"] = statement.key;
      withdraw.setAttribute("aria-label", t("settings.withdraw2", { conclusionLine: statement.statement }));
      withdraw.textContent = t("settings.withdraw");
      row.append(label, withdraw);
    }
    list.append(row);
  }
  block.append(list);
  container.append(block);
}

/* ---------------------------------------------------------------------------------- answers you judged */

export interface StyleCorpus {
  present: boolean;
  approved: number;
  rejected: number;
  /** Of the labelled ones, how many the person judged themselves, in the app. */
  byPerson: number;
  /** Of the labelled ones, how many were judged by verdicts posted to the API rather than pressed in the app. */
  byApi: number;
  unlabelled: number;
  needApproved: number;
  needRejected: number;
  fittable: boolean;
  because: string;
}

export function readStyleCorpus(raw: unknown): StyleCorpus {
  const root = record(raw);
  return {
    present: root !== null,
    approved: count(root?.["approved"]),
    rejected: count(root?.["rejected"]),
    byPerson: count(root?.["by_person"]),
    byApi: count(root?.["by_api"]),
    unlabelled: count(root?.["unlabelled"]),
    needApproved: count(root?.["need_approved"]),
    needRejected: count(root?.["need_rejected"]),
    fittable: root?.["fittable"] === true,
    because: text(root?.["because"]),
  };
}

function renderStyleCorpus(container: HTMLElement, corpus: StyleCorpus, fit?: () => void, startable?: { ok: boolean; because: string }): void {
  const block = section("style-corpus", t("settings.answersYouJudged"));
  if (!corpus.present) {
    block.append(paragraph("muted", t("settings.thisDaemonDoesNotPublishJudgedAnswers")));
    container.append(block);
    return;
  }
  const { approved, rejected, byPerson, byApi, unlabelled, needApproved, needRejected } = corpus;
  const counts = paragraph("admin-noticed", byApi > 0
    ? t("settings.answersJudgedCountsWithApi", { approved, rejected, byPerson, byApi, unlabelled })
    : t("settings.answersJudgedCounts", { approved, rejected, byPerson, unlabelled }));
  counts.dataset["styleCorpus"] = "counts";
  block.append(counts);
  block.append(
    paragraph("muted", corpus.fittable ? t("settings.styleCorpusFittable") : t("settings.styleCorpusNeeds", { needApproved, needRejected })),
  );
  if (corpus.because !== "") block.append(paragraph("muted", corpus.because));

  /*
   * Offered under the bar as well as over it, disabled rather than absent: the count above says how far
   * off a fit is, and a button that appears only once it would succeed teaches nothing about how to get
   * there. Pressing it sends the same command as the Training panel's button for this specialist.
   */
  const button = document.createElement("button");
  button.type = "button";
  button.dataset["fit"] = "style";
  button.textContent = t("settings.fitTheReplyStyle");
  button.setAttribute("aria-label", t("settings.fitTheReplyStyle2"));
  /*
   * And withheld where the machine cannot fit, with the reason beside it.
   *
   * Found on 2026-09-29: over the bar the button was live on a daemon with no trainer nominated, and
   * pressing it started a job that failed at once ("no trainer configured") under a corpus sentence
   * saying a fit could run. The Training panel had already stopped offering that; this is its reason.
   */
  const machine = corpus.fittable && startable !== undefined && !startable.ok ? startable.because : null;
  button.disabled = !corpus.fittable || machine !== null;
  if (!corpus.fittable) button.title = t("settings.styleCorpusNeeds", { needApproved, needRejected });
  else if (machine !== null) button.title = machine;
  if (fit !== undefined) button.addEventListener("click", () => fit());
  if (machine !== null) block.append(paragraph("muted", machine));
  block.append(button);
  container.append(block);
}
