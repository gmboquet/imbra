/**
 * The plan a reply proposes, read off its text so it can be tracked rather than only read.
 *
 * Asked for a result it cannot produce outright, the daemon now answers with a research plan: gaps,
 * an approach per gap, a time estimate, a first step. A plan in prose is read once and scrolls away;
 * the plan editor beside the chat holds tasks with estimates, owners and a done state. This is the
 * bridge: the numbered steps of the reply, each with the hours its estimate implies, so one press
 * opens them as a plan. Nothing here is a model call. What is read is what the reply said, and a step
 * whose estimate cannot be read is kept with no estimate rather than a guessed one.
 */

export interface PlanStep {
  title: string;
  /** What the reply's own estimate comes to in hours, or null when it gave none that can be read. */
  hours: number | null;
}

export interface ReplyPlan {
  steps: PlanStep[];
}

/** How many steps a reply needs before it is a plan rather than a list with a number on it. */
export const MIN_STEPS = 2;
const MAX_STEPS = 30;
const MAX_TITLE = 120;

/**
 * A section whose items are steps. The daemon leaves a programme's shape and headings to the model, so
 * this is a vocabulary rather than a template: the words a heading uses when what follows is work to
 * do — a plan, gaps, an approach, next or first steps, actions, phases, a path forward — and not when
 * it describes the work (status, what is at hand, how attempts iterate). A reply with no such heading
 * but numbered items throughout, one of them sized, is read as a plan too.
 */
const PLAN_HEADING = /^\s*(?:#{1,6}\s*|\*\*)?\s*(?:\d+[.)]\s*)?(?:research plan|plan(?: per gap| of (?:work|action))?|gaps?(?: and how to fill them)?|discovery|approach(?:es)?|next steps?|first steps?|immediate (?:steps?|actions?)|steps?|actions?|tasks?|to[- ]?do|programme|program|phases?|stages?|milestones?|path (?:forward|ahead)|way forward|how to proceed|what (?:i|we) would do|what (?:it )?would take|roadmap|work ?plan|checklist)\b/i;
/** Any other heading closes a plan section. */
const ANY_HEADING = /^\s*(?:#{1,6}\s+\S|\*\*[^*]+\*\*\s*:?\s*$)/;
const NUMBERED = /^\s*(?:\d+|[a-z])[.)]\s+(.+)$/i;
const BULLET = /^\s*[-*•]\s+(.+)$/;

const SMALL_NUMBERS: Record<string, number> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  half: 0.5, "a couple of": 2, "a few": 3, several: 3,
};
const HOURS_PER: Record<string, number> = { minute: 1 / 60, hour: 1, day: 8, week: 40, month: 160 };
const ESTIMATE = new RegExp(
  "(?:~|about|around|roughly|approximately|circa)?\\s*(\\d+(?:[.,]\\d+)?|a couple of|a few|several|half|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty)" +
    "(?:\\s*(?:-|–|to)\\s*(\\d+(?:[.,]\\d+)?))?\\s*(minutes?|mins?|hours?|hrs?|days?|weeks?|months?)\\b",
  "i",
);

/** The hours a phrase like "two weeks", "~3 days" or "1.5 hours" comes to; the low end of a range. */
export function hoursIn(text: string): number | null {
  const found = ESTIMATE.exec(text);
  if (!found) return null;
  const word = found[1]!.toLowerCase();
  const amount = word in SMALL_NUMBERS ? SMALL_NUMBERS[word]! : Number(word.replace(",", "."));
  if (!Number.isFinite(amount)) return null;
  const unit = found[3]!.toLowerCase();
  const per = unit.startsWith("min") ? HOURS_PER["minute"]! : unit.startsWith("h") ? HOURS_PER["hour"]! : unit.startsWith("d") ? HOURS_PER["day"]! : unit.startsWith("w") ? HOURS_PER["week"]! : HOURS_PER["month"]!;
  return Math.round(amount * per * 100) / 100;
}

/** A step's title: the item without its markup, cut before its estimate clause and at a sentence end. */
function titleOf(item: string): string {
  // Emphasis is the reply's typesetting, not the step's name: a task read "*(Optional)* Digitise the
  // chart", asterisks and all (2026-09-30). Single `_` only at a word's edge, so snake_case stays.
  let text = item.replace(/\*\*|__|`/g, "").replace(/\*([^*\n]+)\*/g, "$1").replace(/(^|[^\w])_(\S(?:[^\n]*?\S)?)_(?![\w])/g, "$1$2")
    .replace(/\s+/g, " ").trim();
  // The estimate is a property of the step, not part of its name. Either spelling: "; estimate: two
  // days" or, as the six-stage programme writes it, "(~1 hour. This workbench: yes.)".
  text = text.replace(/\s*\((?:[^()]*\b(?:minutes?|mins?|hours?|hrs?|days?|weeks?|months?)\b[^()]*)\)\s*\.?\s*$/i, "").trim();
  text = text.replace(/[;,.(]?\s*(?:time )?(?:estimate[ds]?|est\.)\s*:?\s*[^;.)]*[;.)]?\s*$/i, "").trim();
  const cut = text.search(/[.;](?:\s|$)/);
  if (cut > 20) text = text.slice(0, cut);
  text = text.replace(/[\s:;,.-]+$/, "");
  return text.length > MAX_TITLE ? `${text.slice(0, MAX_TITLE - 1).trimEnd()}…` : text;
}

/**
 * The plan, or null when the reply does not propose one.
 *
 * Steps are the numbered and bulleted items under a plan heading. A reply with no such heading but
 * with numbered items throughout is read as a plan too when at least one item is sized, because that
 * is how a model most often writes one; a bulleted list with no heading is not, because that is how it
 * writes everything else, and neither is an unsized numbered list, which is how it enumerates.
 */
export function planFromReply(text: string): ReplyPlan | null {
  const lines = text.split("\n");
  const steps: PlanStep[] = [];
  const seen = new Set<string>();
  const take = (item: string): void => {
    const title = titleOf(item);
    if (title === "" || seen.has(title.toLowerCase()) || steps.length >= MAX_STEPS) return;
    seen.add(title.toLowerCase());
    steps.push({ title, hours: hoursIn(item) });
  };

  let inPlan = false;
  let sawPlanHeading = false;
  for (const line of lines) {
    // A "#" heading is a heading whatever number it carries: the six-stage programme writes
    // "## 2. Discovery", which the numbered-item guard read as an item and so opened no section.
    const numberedItem = !/^\s*#/.test(line) && NUMBERED.test(line.replace(/^\s*\*\*/, ""));
    if (PLAN_HEADING.test(line) && !numberedItem && (ANY_HEADING.test(line) || /^\s*(?:#|\*\*)/.test(line) || /:\s*$/.test(line))) {
      inPlan = true;
      sawPlanHeading = true;
      continue;
    }
    if (ANY_HEADING.test(line)) {
      inPlan = false;
      continue;
    }
    if (!inPlan) continue;
    const item = NUMBERED.exec(line)?.[1] ?? BULLET.exec(line)?.[1];
    if (item) take(item);
  }
  if (!sawPlanHeading) {
    for (const line of lines) {
      const item = NUMBERED.exec(line)?.[1];
      if (item) take(item);
    }
    /*
     * With no plan heading, a numbered list is a plan only when some step is sized.
     *
     * Every heading-less list in the event log that this offered to track was something else: the
     * failure modes of a Vp/Vs indicator, the data a hydrology check lacked, three coordinate systems,
     * the assessment units of a basin, the limitations of a run. None carried an estimate, and
     * "Track this plan" under them opened a project whose tasks were "Unconsolidated shallow sands".
     * The daemon asks for sized next steps, so a plan written without a heading still carries one.
     */
    if (!steps.some((step) => step.hours !== null)) return null;
  }
  return steps.length >= MIN_STEPS ? { steps } : null;
}
