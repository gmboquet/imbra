/**
 * What the tool-selection policy has learned from this workspace, and whether it is allowed to act.
 *
 * The daemon fits a contextual bandit over which tool was called for which kind of task, taking its
 * reward from what the runtime observed rather than from a reward model. This panel exists because
 * the alternative — a policy that quietly influences routing with nothing on screen — is the exact
 * arrangement this application is built to refuse. If it is going to change which tool runs, it has
 * to say what it knows and on what evidence.
 *
 * Everything shown is held out: the policy is fitted on the earlier episodes and scored on the later
 * ones. The first version of the module underneath reported a perfect score by scoring the episodes
 * it had just been fitted on, and a panel is exactly where that mistake becomes invisible.
 */

import { t } from "./i18n.js";
export interface ToolPolicy {
  /** Absent on a workspace where no tool has been called yet. */
  present: boolean;
  episodes: number;
  trained: number;
  heldOut: number;
  matched: number;
  matchesNeeded: number;
  coverage: number;
  value: number | null;
  logged: number | null;
  weighted: {
    value: number | null;
    logged: number | null;
    agreement: number;
    episodes: number;
    verdict: string;
  } | null;
  mayRoute: boolean;
  verdict: string;
  /** The replay verdict explains the score and which episodes were excluded. */
  replayVerdict: string;
  caveat: string | null;
  /** Compare failed calls separately to show where a change in tool order could improve the outcome. */
  headroom: {
    failures: number;
    repeated: number;
    diverged: number;
    available: number;
    verdict: string;
  } | null;
}

const ABSENT: ToolPolicy = {
  present: false,
  episodes: 0,
  trained: 0,
  heldOut: 0,
  matched: 0,
  matchesNeeded: 0,
  coverage: 0,
  value: null,
  logged: null,
  weighted: null,
  headroom: null,
  mayRoute: false,
  verdict: "",
  replayVerdict: "",
  caveat: null,
};

function num(source: Record<string, unknown>, key: string): number {
  const value = source[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** A number the daemon may legitimately send as null, meaning "too little evidence to say". */
function measured(source: Record<string, unknown>, key: string): number | null {
  const value = source[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function text(source: Record<string, unknown>, key: string): string {
  const value = source[key];
  return typeof value === "string" ? value : "";
}

export function readToolPolicy(raw: unknown): ToolPolicy {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return ABSENT;
  const source = raw as Record<string, unknown>;
  const weighted = source["weighted"];
  const headroom = source["headroom"];
  return {
    present: true,
    episodes: num(source, "episodes"),
    trained: num(source, "trained"),
    heldOut: num(source, "held_out"),
    matched: num(source, "matched"),
    matchesNeeded: num(source, "matches_needed"),
    coverage: num(source, "coverage"),
    value: measured(source, "value"),
    logged: measured(source, "logged"),
    weighted:
      weighted && typeof weighted === "object" && !Array.isArray(weighted)
        ? {
            value: measured(weighted as Record<string, unknown>, "value"),
            logged: measured(weighted as Record<string, unknown>, "logged"),
            agreement: num(weighted as Record<string, unknown>, "agreement"),
            episodes: num(weighted as Record<string, unknown>, "episodes"),
            verdict: text(weighted as Record<string, unknown>, "verdict"),
          }
        : null,
    mayRoute: source["may_route"] === true,
    // How much there was to win, and what the policy did where the winning is. Null from a daemon
    // that does not compute it, which reads as the panel this replaced.
    headroom:
      headroom && typeof headroom === "object" && !Array.isArray(headroom)
        ? {
            failures: num(headroom as Record<string, unknown>, "failures"),
            repeated: num(headroom as Record<string, unknown>, "repeated"),
            diverged: num(headroom as Record<string, unknown>, "diverged"),
            available: num(headroom as Record<string, unknown>, "available"),
            verdict: text(headroom as Record<string, unknown>, "verdict"),
          }
        : null,
    verdict: text(source, "verdict"),
    replayVerdict: text(source, "replay_verdict"),
    // Absent when it would only repeat the verdict, which is how the daemon sends it.
    caveat: typeof source["caveat"] === "string" ? source["caveat"] : null,
  };
}

/**
 * The one line at the top.
 *
 * Says what is actually happening before it says anything about how well the policy scored, because
 * that is the question a reader has: a good score being acted on and a good score sitting idle mean
 * entirely different things.
 *
 * A licensed policy now reorders the tools a session offers, so this can say what is happening rather
 * than what would be allowed — but it says exactly what the intervention is. "Offering the tools that
 * have worked here first" is true; "choosing tools" would not be, because the model still chooses and
 * every tool is still offered. An earlier draft said the latter, at a point when there was no call
 * site at all.
 */
export function standingLine(policy: ToolPolicy): string {
  if (!policy.present) {
    return t("settings.noToolHasBeenCalled");
  }
  const seen = (policy.episodes === 1 ? t("settings.toolCallToLearnFrom", { episodes: policy.episodes }) : t("settings.toolCallsToLearnFrom", { episodes: policy.episodes }));
  if (policy.mayRoute) {
    return (
      t("settings.offeringTheToolsThatHave", { seen }) +
      t("settings.nothingIsWithheldFromIt")
    );
  }
  /* Distinguish a measured tie from a lack of training evidence. */
  const measured = policy.value !== null && policy.logged !== null;
  return measured
    ? t("settings.toolsAreOfferedInTheir2", { seen }) +
      t("settings.alreadyHappeningSoThereIs")
    : t("settings.toolsAreOfferedInTheir", { seen });
}

/**
 * How the evidence was split, which is the one thing the daemon's verdict does not say.
 *
 * It said the match count too, until the panel was read on a live document and the count appeared
 * twice in consecutive sentences — "agreed with what was done on 8 of them, against the 20 needed",
 * then "agreed with the log on 8 episodes, against the 20 needed". One fact stated twice reads as two
 * facts agreeing. The count belongs to the verdict, which owns the gate; this line owns the split.
 */
export function evidenceLine(policy: ToolPolicy): string {
  return (
    t("settings.fittedOnScoredOnThe", { trained: policy.trained, heldOut: policy.heldOut }) +
    t("settings.episodeTwice")
  );
}

function paragraph(className: string, content: string): HTMLElement {
  const element = document.createElement("p");
  element.className = className;
  element.textContent = content;
  return element;
}

export function renderToolPolicy(container: HTMLElement, policy: ToolPolicy): void {
  container.replaceChildren();

  // No heading of its own: the section it is drawn into carries "Choosing which tool to use" in the
  // line that opens and closes it, and this sentence is the status that line shows while closed.
  const standing = paragraph("admin-noticed", standingLine(policy));
  standing.dataset["routing"] = policy.mayRoute ? "on" : "off";
  container.append(standing);

  if (!policy.present) return;

  container.append(paragraph("muted", evidenceLine(policy)));

  // The reason, in the daemon's own words. Not reworded here: it is the only place that knows which
  // of several gates the policy failed, and a paraphrase would eventually stop matching.
  if (policy.verdict) container.append(paragraph("muted", policy.verdict));
  /*
   * The caveat, unless it is the replay's verdict word for word. The daemon can publish the same
   * sentence under both names, and the panel then printed "On the 87% of episodes…" twice, which reads
   * as two findings agreeing. It is said once, where the replay verdict is drawn below.
   */
  if (policy.caveat && policy.caveat !== policy.replayVerdict) container.append(paragraph("muted", policy.caveat));

  /*
   * The second reading, shown with its own baseline beside it.
   *
   * A bare 1.000 here would be read as a perfect policy. It is the mean reward over the held-out
   * episodes weighted by how likely this policy was to do what was actually done — and the log
   * scored the same, so it is not an improvement, it is agreement. Both numbers or neither.
   */
  if (policy.weighted && policy.weighted.value !== null && policy.weighted.logged !== null) {
    const better = policy.weighted.value > policy.weighted.logged;
    container.append(
      paragraph(
        "muted",
        t("settings.weighingEveryOneOfThe", { episodes: policy.weighted.episodes }) +
          t("settings.againstWhatActuallyHappened", { toFixed: policy.weighted.value.toFixed(3) }) +
          `${policy.weighted.logged.toFixed(3)} — ${better ? t("settings.anImprovement") : t("settings.noImprovement")}.`,
      ),
    );
    container.append(paragraph("muted", policy.weighted.verdict));
  }

  /*
   * And the same for the unweighted pair above it, which had none.
   *
   * The weighted estimate has carried its caveat since somebody noticed a bare 1.000 travelling
   * without one. The plain replay had the same problem and nobody had noticed: a reader saw two
   * identical numbers and no word about the logging bias that makes them hard to compare, or about
   * the episodes set aside for having been made under this policy's own ordering.
   */
  if (policy.replayVerdict !== "") container.append(paragraph("muted", policy.replayVerdict));

  /*
   * How much there was to win, and what the policy did where the winning is.
   *
   * Without it "no improvement" reads as a broken learner, and on this workspace it is nothing of the
   * kind: the log already succeeds on 97% of its calls, so the whole prize is three points and the
   * held-out difference is inside the noise. The average was never the interesting number — what the
   * policy would have done on the calls that *failed* is, because that is the only place an
   * improvement can come from, and it turns out to repeat the same mistake on almost all of them.
   */
  if (policy.headroom) {
    const line = paragraph("muted", policy.headroom.verdict);
    line.dataset["headroom"] = policy.headroom.diverged > 0 ? "some" : "none";
    container.append(line);
  }
}
