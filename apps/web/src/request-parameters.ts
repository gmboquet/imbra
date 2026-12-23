/**
 * The parameters a request runs under, from configuration or from what was said.
 *
 * They used to come from a form: a screen with a number field for a confidence target and another for
 * a wall-clock budget, which had to be filled in before anything could be asked at all. That is a
 * machine's shape, not a person's. Nobody starting a piece of work thinks in a decimal confidence
 * threshold, and being made to supply one before typing the actual request puts the least interesting
 * decision first.
 *
 * So there are two ways in and no third. **Configuration** holds what is almost always true, set once.
 * **The sentence** overrides it where a particular request differs — "check the build, within 5 minutes"
 * — and only for phrases a person would write anyway.
 *
 * What is recognised is deliberately narrow. A parser that guesses will silently apply a budget nobody
 * asked for, and a wrong budget is worse than no budget because it looks deliberate. Everything picked
 * up is reported back before the message is sent, so the reader can see it and disagree.
 */

export interface RequestParameters {
  /** Wall-clock seconds. */
  wallSeconds: number;
  /** How sure the result must be, on the ordinal scale the runtime uses. */
  confidenceTarget: number;
  /** Whether the result must cite evidence. */
  requiresEvidence: boolean;
  /**
   * The most a single request may spend, or 0 for no limit.
   *
   * The runtime has been able to stop a run on money since it was written and no caller ever set the
   * budget, so a spend cap was a capability nobody could ask for. Zero rather than absent, matching
   * the time limit, so "unbounded" is a value the form can hold rather than a missing field.
   */
  costLimit: number;
}

/**
 * What a request runs under when nobody has said otherwise.
 *
 * No time limit. The five minutes this used to say was a default nobody had asked for, and it cut
 * research runs off after the useful part — a 27B local model that reads, searches and then writes a
 * programme routinely needs longer. The case a limit guarded against, a run that never ends, is now
 * ended by Stop and by the daemon abandoning a tool that never returns; a person who wants a cap has
 * the setting, and a message can name one. 0.9 matches the runtime's own default. Evidence is off,
 * because requiring it of every passing question would make the common case the expensive one.
 */
export const DEFAULT_PARAMETERS: RequestParameters = {
  // Zero is "no limit", the value the picker's "No limit" holds; the request then carries no limit.
  wallSeconds: 0,
  confidenceTarget: 0.9,
  requiresEvidence: false,
  // No cap by default: most work here runs on this machine and costs nothing, and a default cap would
  // stop a remote run somebody deliberately chose.
  costLimit: 0,
};

export class ParameterError extends Error {}

/*
 * Units a person writes for a time limit.
 *
 * Not `m`, which in a geoscience question is metres far more often than minutes — "within 500 m of the
 * reservoir top" set a time limit of eight hours, and "in 0.5 m steps" one of thirty seconds. And a lone
 * `s` or `h` only written against the number ("45s", "2h"): "30 s of each P arrival" is a measurement.
 */
const UNITS: Record<string, number> = {
  sec: 1, secs: 1, second: 1, seconds: 1,
  min: 60, mins: 60, minute: 60, minutes: 60,
  hr: 3600, hrs: 3600, hour: 3600, hours: 3600,
};
const ATTACHED_UNITS: Record<string, number> = { s: 1, h: 3600 };

const AMOUNT = String.raw`(\d+(?:\.\d+)?)`;
const UNIT = String.raw`(?:\s*(${Object.keys(UNITS).join("|")})|(${Object.keys(ATTACHED_UNITS).join("|")}))\b`;
/** Where a stated limit ends: the clause stops, or a word that only closes a request follows. */
const CLAUSE_END = String.raw`(?=\s*(?:[.!?;,)\]]|$|please\b|thanks?\b|thank you\b|tops\b|or less\b|total\b))`;

/*
 * Ways a person writes a limit on the run itself, and only those.
 *
 * A question about the Earth is full of durations and distances with a preposition in front of them —
 * "pick the S arrivals within 30 s of each P arrival", "where will the plume be in 30 minutes?" — and
 * any "within N unit" used to be read as a budget and sent as the run's wall clock, with nothing but a
 * line in the hint to say so. So a duration counts when it is named as a limit ("time limit of 10
 * minutes"), when it is what the run may spend ("spend 10 min on this"), when it is when to stop or
 * answer by ("stop after 20 minutes"), or when a limiting word puts it at the end of a clause ("check
 * the build, within 5 minutes"; "take 10 minutes"). Followed by "of", "apart", "steps", "to reach the
 * town" or anything else that makes it part of the question, it is the question's.
 */
const DURATIONS = [
  new RegExp(String.raw`\b(?:time\s*limit|time\s*budget|timeout|wall[-\s]?clock(?:\s+limit)?)\s*(?:of|is|to|=|:)?\s*${AMOUNT}${UNIT}`, "i"),
  new RegExp(String.raw`\b(?:spend|run\s+for)\s+(?:at most\s+|no more than\s+|up to\s+|under\s+|less than\s+)?${AMOUNT}${UNIT}(?!\s+(?:of|from|after|before|apart|between|per|each)\b)`, "i"),
  new RegExp(String.raw`\b(?:stop\s+after|(?:finish|answer|respond|reply|be\s+done|wrap\s+up)\s+(?:with)?in)\s+${AMOUNT}${UNIT}${CLAUSE_END}`, "i"),
  new RegExp(String.raw`\b(?:within|take|in\s+under|under|at\s+most|no\s+more\s+than|max(?:imum)?(?:\s+of)?)\s+${AMOUNT}${UNIT}${CLAUSE_END}`, "i"),
];

/** Asking for evidence, in the words people use for it. */
const EVIDENCE =
  /\b(?:with|show|cite|include|needs?|require[sd]?)\s+(?:me\s+|us\s+)?(?:the\s+)?(?:evidence|sources?|citations?|receipts?)\b/i;

/** Two days is the outer edge of a wall-clock budget; past that it is a typo or a misread unit. */
export const MAX_WALL_SECONDS = 172_800;

export interface ParsedRequest {
  parameters: RequestParameters;
  /**
   * What was read out of the sentence, in the reader's words.
   *
   * Shown before sending. A parser that acts silently is one nobody can correct, and the failure it
   * produces — a budget applied that was never intended — looks deliberate to everyone downstream.
   */
  understood: string[];
}

/**
 * Read a request, applying anything it says over the configured defaults.
 *
 * The message text is never modified. A phrase like "within 5 minutes" is part of what the person
 * asked for and reads perfectly well in the task; stripping it would leave the runtime a sentence
 * nobody wrote, and the request record would no longer match what was typed.
 */
export function parseRequest(text: string, defaults: RequestParameters = DEFAULT_PARAMETERS): ParsedRequest {
  const parameters: RequestParameters = { ...defaults };
  const understood: string[] = [];

  const duration = DURATIONS.map((pattern) => pattern.exec(text)).find((match) => match !== null) ?? null;
  if (duration) {
    const amount = Number(duration[1]);
    const unit = duration[2] !== undefined ? UNITS[duration[2].toLowerCase()] : ATTACHED_UNITS[duration[3]!.toLowerCase()];
    const seconds = Math.round(amount * (unit ?? 0));
    // A budget of zero is not a budget, and one measured in days is a misread unit far more often
    // than an intention. Either way the configured default is the safer reading than a wild number.
    if (seconds >= 1 && seconds <= MAX_WALL_SECONDS) {
      parameters.wallSeconds = seconds;
      understood.push(`up to ${describeDuration(seconds)}`);
    }
  }

  if (EVIDENCE.test(text)) {
    parameters.requiresEvidence = true;
    understood.push("evidence required");
  }

  return { parameters, understood };
}

/** A duration as someone would say it back, so the confirmation reads like the request. */
export function describeDuration(seconds: number): string {
  if (seconds <= 0) return "no limit";
  if (seconds % 3600 === 0 && seconds >= 3600) {
    const hours = seconds / 3600;
    return `${hours} hour${hours === 1 ? "" : "s"}`;
  }
  if (seconds % 60 === 0 && seconds >= 60) {
    const minutes = seconds / 60;
    return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  }
  return `${seconds} second${seconds === 1 ? "" : "s"}`;
}

/**
 * Configuration as it is stored, refusing anything that would produce a request the platform rejects.
 *
 * Validated on the way in rather than on the way out. A bad value saved now surfaces as a failed
 * submission much later, somewhere that looks unrelated to the settings screen where it was typed.
 */
export function validateParameters(input: Partial<RequestParameters>): RequestParameters {
  const wallSeconds = input.wallSeconds ?? DEFAULT_PARAMETERS.wallSeconds;
  // Zero is no limit. It used to be refused here, so the picker's "No limit" could never be stored:
  // choosing it failed the save, and the setting stayed at five minutes while showing something else.
  if (!Number.isInteger(wallSeconds) || wallSeconds < 0 || wallSeconds > MAX_WALL_SECONDS) {
    throw new ParameterError(
      `A time limit must be 0 for no limit, or a whole number of seconds between 1 and ${MAX_WALL_SECONDS}.`,
    );
  }
  const confidenceTarget = input.confidenceTarget ?? DEFAULT_PARAMETERS.confidenceTarget;
  if (!(confidenceTarget >= 0 && confidenceTarget <= 1)) {
    throw new ParameterError("A confidence target must be between 0 and 1.");
  }
  const costLimit = input.costLimit ?? DEFAULT_PARAMETERS.costLimit;
  if (!(Number.isFinite(costLimit) && costLimit >= 0)) {
    throw new ParameterError("A spend limit must be a number of dollars, or 0 for no limit.");
  }
  return { wallSeconds, confidenceTarget, requiresEvidence: input.requiresEvidence === true, costLimit };
}

/**
 * Read stored configuration, falling back to the defaults rather than failing.
 *
 * Storage can be empty, cleared, or hold something written by an older version. None of those should
 * stop someone from asking a question, so an unreadable setting is replaced by the default instead of
 * blocking the surface it configures.
 */
/** Where the request defaults are stored. */
export const PARAMETERS_KEY = "imbra.parameters";
/**
 * The stored shape's version. Version 1 could not tell the five-minute default from a chosen five
 * minutes, because saving any setting wrote the whole object; and it could not hold "no limit" at all.
 */
export const PARAMETERS_VERSION = 2;
const VERSION_ONE_DEFAULT_WALL_SECONDS = 300;

export function readParameters(storage: Pick<Storage, "getItem">, key = PARAMETERS_KEY): RequestParameters {
  try {
    const raw = storage.getItem(key);
    if (!raw) return { ...DEFAULT_PARAMETERS };
    const stored = JSON.parse(raw) as Partial<RequestParameters> & { version?: number };
    const { version, ...rest } = stored;
    // A five minutes written by version 1 is the old default as often as it is a choice, and the only
    // person who could tell us said they never chose it. Any other value was chosen and is kept.
    if (version !== PARAMETERS_VERSION && rest.wallSeconds === VERSION_ONE_DEFAULT_WALL_SECONDS) delete rest.wallSeconds;
    return validateParameters(rest);
  } catch {
    return { ...DEFAULT_PARAMETERS };
  }
}

export function writeParameters(
  storage: Pick<Storage, "setItem">,
  parameters: RequestParameters,
  key = PARAMETERS_KEY,
): void {
  // Validated before it is stored, so the failure lands on the person who typed it.
  storage.setItem(key, JSON.stringify({ ...validateParameters(parameters), version: PARAMETERS_VERSION }));
}
