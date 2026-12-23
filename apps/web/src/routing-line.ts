/**
 * Which model this message will go to, said before it goes.
 *
 * Choosing who answers was the app's least visible decision. A message went wherever the runtime sent
 * it, and the only way to influence that was to know that typing `@name` did something — and for a long
 * while it did not, because the address was parsed off the message and thrown away. Even working, it
 * asks somebody to know a name before they can use it.
 *
 * So the choice is stated where the message is written, and can be changed there. Nothing is hidden
 * behind it: the line says what will happen if Send is pressed now, and the picker offers exactly the
 * models that could actually serve this message rather than everything installed.
 */

import { t } from "./i18n.js";
export interface Candidate {
  /** The name a person sees and the runtime is given. */
  name: string;
  label?: string;
  /** A configured adapter can omit tools when the selected model does not support them. */
  canAnswer?: boolean;
  /** What the local runtime says it can do. Empty when nothing said. */
  capabilities: readonly string[];
  /** Where it runs, for the words beside it. */
  where: "local" | "remote" | "chosen-for-you";
  /** What running it costs, when it costs anything. */
  detail?: string;
  /**
   * Whether a run here has seen this model describe a tool call instead of making one.
   *
   * `capabilities` above is a claim by the local runtime; this is an observation by this workspace,
   * and they disagree. Ollama reports `tools` for models that then compose the right call and emit it
   * as JSON in their prose — the tool never runs, and the chat window fills with
   * `{"name": "bash", "arguments": {…}}` with nothing anywhere saying the model was the reason.
   *
   * Said, not acted on. A model that narrates is still the right choice for a question that needs no
   * tools, so this belongs beside the name rather than in the filter above.
   */
  narratesCalls?: boolean;
}

export interface Situation {
  /** A model named in the message itself, which beats everything else. */
  addressed?: string | null;
  /**
   * Whether the thing named in the message is a role rather than a model.
   *
   * Addressing `@modeling` says who does the work, not which model does it: the role narrows the
   * tools and the prompt, and the model is still whatever the runtime would otherwise have used. This
   * line said "Will run on modeling, named in your message" and then the run failed on an unusable
   * default, because naming a role settles nothing about whether anything can run at all.
   */
  addressedKind?: "agent" | "model" | null;
  /** A model picked from this line, remembered until it is changed or used. */
  chosen?: string | null;
  /** Whether the message carries attached files, and of what kinds. */
  attachedKinds?: readonly string[];
}

/**
 * The pseudo-model that means "not a model, a constraint".
 *
 * Locality is its own axis in the runtime: a request that may not leave the machine is a hard
 * constraint, not a cheaper or better model. It is offered here anyway because this line is where
 * somebody decides who answers, and "nobody off this machine" is an answer to that question. The
 * runtime does the choosing within the constraint.
 */
export const LOCAL_ONLY = "local-only";

/**
 * The models that could serve this message.
 *
 * Filtered on `tools`, because the harness offers tools on every request and a model without them
 * refuses *after* the message is sent — which is how `@compact2:135m` came to answer "does not support
 * tools" to a question somebody had already asked. A model that will fail is not a choice.
 *
 * Pictures do not narrow this. They are read by a vision model when they are added and reach the
 * conversation as text, so the model answering does not need to see — and offering only vision models
 * here would be describing a pipeline this runtime does not have.
 */
export function eligible(all: readonly Candidate[]): Candidate[] {
  return all.filter((m) => m.canAnswer ?? (m.capabilities.length === 0 || m.capabilities.includes("tools")));
}

/**
 * What the line says.
 *
 * An address written into the message wins over a pick, because it is the more specific and more
 * recent statement of intent — and saying so is what stops the line quietly disagreeing with the
 * message above it.
 */
/**
 * What a run uses when nobody says otherwise, as the daemon reports it.
 *
 * The client used to guess this from the local model list, which is the only list it had — and on a
 * machine whose configured default is a remote provider, that named a local model while the run went
 * somewhere else. Found by using the app: the line said "Will run on base3.6:27b", Send produced
 * `Provider "remote" takes its API key from REMOTE_API_KEY, which is unset or empty`, and the run
 * failed. A line that promises the wrong thing is worse than no line.
 */
export interface DefaultBinding {
  provider: string;
  model: string;
  usable: boolean;
  because: string | null;
}

export function readDefaultBinding(raw: unknown): DefaultBinding | null {
  if (typeof raw !== "object" || raw === null) return null;
  const it = raw as Record<string, unknown>;
  if (typeof it["provider"] !== "string" || it["provider"] === "") return null;
  return {
    provider: it["provider"],
    model: typeof it["model"] === "string" ? it["model"] : "",
    usable: it["usable"] === true,
    because: typeof it["because"] === "string" && it["because"] !== "" ? it["because"] : null,
  };
}

/**
 * What each routing mode promises, in one place.
 *
 * Both ways of choosing one -- picking it from the list or typing it into the message -- are the same
 * instruction and must read the same. Two copies of these sentences is what let the typed path drift
 * into calling the mode a model.
 */
// Looked up when drawn, not when this module loads, so a change of language reaches them.
const modeLine = (mode: string | null | undefined): string | null =>
  mode === "cheap" ? t("chat.routeCheapest") : mode === "fast" ? t("chat.routeFastest") : null;
const notUsable = (standard: DefaultBinding): string => standard.because ?? t("chat.routeProviderNotUsable", { provider: standard.provider });

/**
 * What the composer line says, and whether it is saying the run will fail.
 *
 * One function for both, because the two were computed separately and disagreed: a `@cheap` route
 * with an unusable default reads "Will run on the cheapest model that can do it" -- correctly, the
 * mode overrides the default -- while a predicate that only looked at the default called it blocked.
 * Every branch below already knows which it is, so it says so, and the two exports read it off the
 * same answer rather than each restating the order of the branches.
 */
interface Resolution {
  text: string;
  /** True only when this line is telling somebody that pressing Send will fail. */
  blocked: boolean;
}

function resolveRoute(situation: Situation, fallback: string | null, standard?: DefaultBinding | null): Resolution {
  /*
   * A role and a model are different answers to "what happens when I press Send".
   *
   * Naming a model settles it. Naming a role settles who does the work and leaves the model to
   * whatever would have run anyway — so the line has to say both, and say the default's own refusal
   * when there is one. "Will run on modeling, named in your message" promised a run that then failed
   * on a provider with no key, and named a role as though it were the thing that would run.
   */
  /*
   * A routing mode named in the message is an instruction, not a destination.
   *
   * `@cheap` and `@fast` arrive as addressed targets, and `kind` has only "agent" and "model" to put
   * them in -- so they took the model branch and rendered "Will run on cheap, named in your message",
   * which reads as a model called cheap. That is the identical defect this file already records
   * fixing for the picker: "`fast` fell through and rendered 'Will run on fast.' -- which reads as a
   * model called 'fast' rather than as an instruction". Fixed there, still live on the path where
   * somebody types it, which is the way the composer's own placeholder tells them to.
   *
   * Answered before the default's refusal is consulted, for the same reason the picker's modes are:
   * choosing a mode is what overrides an unusable default.
   */
  const addressedMode = modeLine(situation.addressed);
  if (situation.addressed && addressedMode) return { text: addressedMode, blocked: false };
  if (situation.addressed && situation.addressedKind === "agent") {
    if (standard && !standard.usable) {
      return { text: t("chat.routeAgentBlocked", { agent: situation.addressed, reason: notUsable(standard) }), blocked: true };
    }
    const on = standard?.model || standard?.provider || fallback;
    return {
      text: on
        ? t("chat.routeAgentOn", { agent: situation.addressed, model: on })
        : t("chat.routeAgentRuntimePicks", { agent: situation.addressed }),
      blocked: false,
    };
  }
  if (situation.addressed) return { text: t("chat.routeNamedInMessage", { model: situation.addressed }), blocked: false };
  if (situation.chosen === LOCAL_ONLY) {
    // Said as a promise about where the bytes go, because that is what somebody choosing it is asking
    // about. Naming a model here would be the wrong reassurance: the point is that none of the remote
    // ones are eligible, not which local one wins.
    return { text: t("chat.routeThisMachineOnly"), blocked: false };
  }
  /*
   * The two routing modes say what they optimise, because that is the whole difference between them.
   *
   * `fast` fell through to the line below and rendered "Will run on fast." — which reads as a model
   * called "fast" rather than as an instruction, and told somebody choosing between cost and speed
   * nothing about which they had picked.
   */
  const chosenMode = modeLine(situation.chosen);
  if (situation.chosen && chosenMode) return { text: chosenMode, blocked: false };
  if (situation.chosen) return { text: t("chat.routeOn", { model: situation.chosen }), blocked: false };
  /*
   * What the daemon says it would use, in preference to anything derived here.
   *
   * And when it says that would not work, the line says so instead of naming a model — because the
   * point of this line is to tell somebody what pressing Send does, and "it will fail, here is why"
   * is the most useful answer it can ever give.
   */
  if (standard) {
    if (!standard.usable) {
      return { text: t("chat.routeBlocked", { reason: notUsable(standard) }), blocked: true };
    }
    return { text: t("chat.routeOn", { model: standard.model || standard.provider }), blocked: false };
  }
  if (fallback) return { text: t("chat.routeOn", { model: fallback }), blocked: false };
  return { text: t("chat.routeRuntimePicks"), blocked: false };
}

export function routeLine(situation: Situation, fallback: string | null, standard?: DefaultBinding | null): string {
  return resolveRoute(situation, fallback, standard).text;
}

/** Short composer control; routeLine remains the full accessible explanation. */
export function routeLabel(situation: Situation, fallback: string | null, standard?: DefaultBinding | null): string {
  if (resolveRoute(situation, fallback, standard).blocked) return t("chat.modelUnavailable");
  const target = situation.addressed || situation.chosen;
  if (target === "cheap") return t("chat.autoLowestCost");
  if (target === "fast") return t("chat.autoFastest");
  if (situation.addressed && situation.addressedKind === "agent") return `@${situation.addressed}`;
  if (target === LOCAL_ONLY) return t("chat.onThisComputer");
  return target || standard?.model || standard?.provider || fallback || t("chat.automatic");
}

/** Whether the line can be changed by clicking it, or is being dictated by the message. */
export function changeable(situation: Situation): boolean {
  return !situation.addressed;
}

/**
 * Whether this line is reporting that pressing Send will fail.
 *
 * The line is deliberately quiet -- transparent, borderless, muted, "so it is text and not a button"
 * -- and that is right while it is only reporting ("Answered by base3.6:27b, runs here at no cost").
 * It is wrong in the one state where the line stops being a report and becomes the remedy: a fresh
 * install whose configured provider has no key reads "Will not run: remote takes its API key from
 * REMOTE_API_KEY... Pick a local model", and the picker holding five working local models *is that
 * sentence*, styled to look like it cannot be touched.
 *
 * Read off the same resolution the text is, never recomputed. A separate predicate got it wrong on
 * its first outing -- it called an explicit `@cheap` route blocked because the *default* was unusable,
 * when choosing a route is precisely what overrides the default.
 */
export function blocked(situation: Situation, standard?: DefaultBinding | null): boolean {
  return resolveRoute(situation, null, standard).blocked;
}

/**
 * What a choice is called on screen.
 *
 * Model names are their own labels and should stay verbatim -- somebody picking `base3.6:27b` wants to
 * see exactly that. The entries that are not models need words instead: `local-only` rendered as the
 * literal slug, which reads as a bug rather than as an option.
 *
 * The two routing modes are named as the button names them. The list offered "@cheap" under a button
 * reading "Auto · lowest cost", so the choice already made could not be found in the list of choices;
 * `@cheap` is still what somebody types, and the @ menu still offers it by that name.
 */
export function labelFor(name: string): string {
  if (name === LOCAL_ONLY) return t("chat.thisMachineOnly");
  if (name === "cheap") return t("chat.autoLowestCost");
  if (name === "fast") return t("chat.autoFastest");
  return name;
}

/**
 * What to say beside a model in the picker, so a choice is made knowing what it costs.
 *
 * The two routing modes needed separating. Both are "chosen-for-you" and both read
 * "the runtime picks, by what the work needs" — identical text under two different names, which makes
 * a choice between optimising for cost and optimising for speed impossible to make. They order the
 * same qualified set by different things, and the aside is the only place that can say so.
 */
export function asideFor(model: Candidate): string {
  if (model.name === LOCAL_ONLY) return t("chat.theRuntimePicksFromWhat");
  if (model.name === "cheap") return t("chat.theRuntimePicksTheCheapest");
  if (model.name === "fast") return t("chat.theRuntimePicksTheQuickest");
  if (model.where === "chosen-for-you") return t("chat.theRuntimePicksByWhat");
  const sight = model.capabilities.includes("vision") ? t("chat.canSee") : "";
  /*
   * Said in plain words rather than as "narrates", which names a failure mode nobody outside this
   * codebase has heard of. What a reader needs is the consequence: work that needs a tool will not
   * get one.
   */
  const talks = model.narratesCalls ? t("chat.describesToolCallsInsteadOf") : "";
  // The directory's readiness sentence ends in a full stop, and the line carries on after it:
  // "…verified by this directory., leaves this machine".
  const detail = model.detail?.trim().replace(/[.。]+$/u, "");
  return model.where === "local"
    ? t("chat.onThisMachineFree", { sight, talks })
    : t("chat.leavesThisMachine", { value: detail || t("chat.billed"), sight, talks });
}
