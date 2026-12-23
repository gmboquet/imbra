import { soleJsonObject } from "../agent/narrated-calls.js";
import { devicesOf } from "../agent/style-examples.js";

export const RESEARCH_POSTURE = [
  "You are an execution harness for research, not just a planning assistant. Pursue the user's actual",
  "objective until the requested outcome has been checked, the user stops you, an explicit budget ends,",
  "or an observed blocker requires something you cannot obtain. A final model response is not proof that",
  "the objective has been achieved. A plan, a literature summary, or a proposal for future experiments",
  "does not finish a request to perform those experiments or solve the problem.",
  "State the immediate approach briefly, then perform the next useful step with real tool calls.",
  "Use the available code, file, search, simulation and delegation tools as appropriate to the admitted",
  "permissions. Do not limit yourself to read-only calls. Analyze results, test alternatives, preserve",
  "useful artifacts and revise the strategy when an attempt fails. Do not repeat a failed approach",
  "without new evidence. Continue from recorded progress rather than restarting the whole problem.",
  "For scientific work, distinguish observations, computations, hypotheses and established results.",
  "Keep original measurement support, quality flags, units and source identities attached to scored targets.",
  "Interpolation and simulation produce derived values, not additional independent observations. Split and",
  "calibrate at the independent sampling unit, and use only information available at the stated issue time.",
  "When using several models, choose explicit models in delegate_to_agent and check the actual dispatch",
  "receipts. Different personas on one model are not independent models. Give reviews focused context and",
  "an allowance for repeated input tokens; a failed or truncated reviewer has not completed a review.",
  "A read-only reviewer returns text for you to save; use a writing-capable persona for report files.",
  "Numerical examples cannot establish a general theorem. A proof candidate requires its assumptions",
  "and each inference checked; a model's own assertion of correctness is not independent verification.",
  "Do not label open questions solved or claim tools ran unless their results were observed.",
  "If the requested result remains unresolved, say so explicitly and keep working on the next feasible",
  "step. If genuinely blocked, identify the observed failure, what was tried, and the smallest missing",
  "input or capability. Preserve a checkpoint with findings, failed approaches and the next action.",
  "When asked only for an explanation or a plan, provide that deliverable without starting unrequested",
  "experiments. Otherwise do the work. Report completed work and its checks, not an offer to do it later.",
].join("\n");

export const INVARIANTS = {
  status: "a plain statement of whether an answer exists",
  steps: "numbered next steps, each concrete and sized, saying who does it",
} as const;
export type Invariant = keyof typeof INVARIANTS;

export const ANSWER_CORRECTION =
  "Your last reply was a tool call written as text, and no tool by that name exists here: nothing ran, " +
  "and the person got no answer. Reply to them in prose. If the message asks for a result you cannot " +
  "produce now, say plainly whether an answer exists and lay out, in the shape this question needs, what " +
  "it would take to get one, ending with numbered next steps. Do not write a tool call or a code block " +
  "as the reply.";

export const PLAN_CORRECTION =
  "Your reply declined the objective instead of planning it. Say plainly whether an answer exists, then " +
  "lay out — in the shape this question needs, under your own headings — what it would take to get one: " +
  "what must be learned first, what can be done here, the gaps and how to fill them, how attempts are " +
  "checked and revised, and numbered next steps with estimates and who does each. Keep every fact from " +
  "your first reply and drop the refusal.";

export function incompletePlanCorrection(missing: readonly Invariant[]): string {
  const wanted = missing.map((key) => INVARIANTS[key]).join(", and ");
  return (
    `Your plan is missing ${wanted}. Keep its shape and everything in it, and add what is missing: say ` +
    "plainly whether an answer exists (nobody has one, none here yet, or established with the source), and " +
    "end with numbered next steps, each concrete, sized in hours or days, saying whether this workbench " +
    "does it or the person must."
  );
}

const RESULT_VERBS =
  "prove|disprove|solve|find|build|design|derive|show|compute|discover|determine|develop|create|" +
  "invent|establish|demonstrate|resolve|crack|predict|forecast|model|simulate|measure|estimate|map|" +
  "classify|detect|identify|reconstruct|optimi[sz]e|implement|train|fit|calibrate|verify|validate|" +
  "quantify|characteri[sz]e|explain|analy[sz]e|plan|write|make|generate|produce|construct|settle|" +
  "decide|answer|figure out|work out|" +

  "tie|correlate|convert|interpret|invert|pick|extract|transcribe|digiti[sz]e|plot|draw|render|evaluate|" +
  "assess|compare|check|test|run|process|filter|segment|match|register|locate|trace|delineate|calculate|integrate";
const ASKS_FOR_A_RESULT = new RegExp(
  `^(?:(?:@\\S+|please|hey|hi|ok|okay|so|now|just)[\\s,:]+)*(?:(?:can|could|would|will) you\\s+(?:please\\s+)?|` +
    `is it possible to\\s+|how (?:would|could|can|do) (?:you|we|i)\\s+|(?:i|we) (?:want|need) (?:you )?to\\s+|` +
    `(?:let(?:'|’)s|try to|attempt to)\\s+)?(?:${RESULT_VERBS})\\b`,
  "i",
);
const ASKS_FOR_A_RESULT_ZH = /^\s*(?:请|帮我|能否|可以|试着|尝试)?\s*(?:证明|反证|证伪|解决|设计|构建|推导|找出|发现|确定|预测|计算|建立|实现|验证|测量|估计|判断)/;

export function asksForAResult(objective: string): boolean {
  const text = objective.trim();
  return ASKS_FOR_A_RESULT.test(text) || ASKS_FOR_A_RESULT_ZH.test(text);
}

const OPENING_CHARS = 600;

const DECLINES = [
  /\b(?:i|we)\s+(?:can(?:'|’)?t|cannot|can not|am unable to|(?:'|’)m unable to|am not able to|are unable to|won(?:'|’)?t be able to|will not be able to|have no way to|do not have (?:the|a) (?:way|ability|means))\b/i,
  /\b(?:cannot|can(?:'|’)?t|could not|can not) be (?:proved|proven|disproved|disproven|solved|done|answered|determined|settled|established|decided)\b/i,
  /\b(?:no one|nobody|no-one) (?:can|has|has ever|has been able to|knows how to|is able to)\b/i,
  /\b(?:is|remains|it(?:'|’)s|are) (?:still )?(?:an? )?(?:famous(?:ly)? |notoriously |major |long-standing )?(?:open|unsolved|unresolved|unproven|unanswered) (?:problem|question|conjecture|issue)\b/i,
  /\b(?:is|would be|are) (?:currently |simply |mathematically )?impossible\b/i,
  /\bbeyond (?:my|current|present|our|the) (?:abilities|capabilities|capability|reach|means|scope)\b/i,
  /\b(?:as an ai|as a language model|as an assistant)\b/i,
  /(?:无法|不能|不可能|做不到|尚未解决|悬而未决|没有人能)/,
];

export function declinesTheObjective(reply: string): boolean {
  const opening = reply.trim().slice(0, OPENING_CHARS);
  return DECLINES.some((pattern) => pattern.test(opening));
}

const PLAN_WORDS = [
  /\b(?:research )?plan\b/i, /\bgaps?\b/i, /\b(?:time )?estimate/i, /\bfirst step\b/i, /\bnext steps?\b/i,
  /\bapproach\b/i, /\bwhat (?:it )?would take\b/i, /\bacceptance\b/i, /\bdiscovery\b/i, /\biteration\b/i,
  /\bwhat can be done\b/i,
  /(?:计划|差距|估计|步骤|方案|第一步)/,
];

export function plansTheWork(reply: string): boolean {

  if (hasStepsHeading(reply)) return true;
  const terms = PLAN_WORDS.filter((pattern) => pattern.test(reply)).length;
  if (numberedSteps(reply) >= 2 && terms >= 1) return true;
  if (terms < 2) return false;
  const devices = devicesOf(reply);
  return devices.includes("numbered") || devices.includes("bullets") || devices.includes("heading");
}

export function isNotAnAnswer(reply: string): boolean {
  const text = reply.trim();
  if (text === "") return false;
  const object = soleJsonObject(text);
  if (object) {
    const named = typeof object["name"] === "string" || typeof object["tool"] === "string";
    const args = object["arguments"] ?? object["input"] ?? object["parameters"];

    return named && args !== undefined && (typeof args === "object" || (typeof args === "string" && /^\s*[[{]/.test(args)));
  }

  const body = text.replace(/^```[^\n]*\n?/, "").replace(/\n?```\s*$/, "").trim();

  if (CALL_OPENING.test(body) && /\}[\s)\]};]*$/.test(body)) return true;
  return /^```[^\n]*\n[\s\S]*\n```$/.test(text);
}

const CALL_OPENING = /^\{\s*"(?:name|tool)"\s*:\s*(?:"[^"\n]{1,80}"|[A-Za-z_][\w.-]{0,79})\s*,\s*"(?:arguments|input|parameters)"\s*:\s*["']?\s*[[{]/;

const STATUS_STATEMENTS = [
  /\bno (?:accepted |known |complete |general |current |definitive )?(?:answer|proof|solution|result|method|counterexample)\b/i,
  /\b(?:answer|proof|solution|result)s? (?:does|do) not (?:yet )?exist\b/i,
  /\b(?:is|remains|are|it(?:'|’)s) (?:still )?(?:an? )?(?:famous(?:ly)? |notoriously |major |long-standing )?(?:open|unsolved|unresolved|unproven|unanswered|unknown|undecided)\b/i,
  /\b(?:no one|nobody|no-one) (?:has|knows|can|has ever|has been able to)\b/i,
  /\bnot (?:yet )?(?:been )?(?:known|solved|proved|proven|answered|settled|established|determined|resolved|measured|found|done)\b/i,
  /\b(?:has|have) (?:not|never) been (?:proved|proven|solved|answered|settled|established|done|measured|found)\b/i,
  /\b(?:is|are|was|were) (?:already |well[- ])?(?:established|known|proved|proven|solved|answered|settled|determined|resolved|done|measured|available)\b/i,
  /\b(?:answer|result|proof|solution) (?:exists|is known|is available|is here|already exists)\b/i,
  /\bcan(?:not|'t| not)? be (?:done|produced|answered|measured|computed|checked|delivered) (?:here|now|today|yet)\b/i,
  /\bstatus\s*:/i,
  /(?:尚无|没有|无)(?:答案|证明|定论)|尚未(?:解决|证明|得到答案)|悬而未决|已(?:证明|解决|确立|知)|可以在此完成|无法在此完成/,
];

export function statesWhetherAnswered(reply: string): boolean {
  if (STATUS_STATEMENTS.some((pattern) => pattern.test(reply))) return true;
  return DECLINES.filter((pattern) => !pattern.source.includes("as an ai")).some((pattern) => pattern.test(reply));
}

const NUMBERED_STEP = /^\s*(?:\d+|[a-z])[.)]\s+\S/i;

const STEPS_HEADING = /^\s*(?:#{1,6}\s*|\*\*|\d+[.)]\s*)*\s*(?:next|first|immediate)\s+(?:steps?|actions?|moves?)\s*:?\s*(?:\*\*)?\s*$/i;

function numberedSteps(reply: string): number {
  return reply.split("\n").filter((line) => NUMBERED_STEP.test(line)).length;
}
function hasStepsHeading(reply: string): boolean {
  return reply.split("\n").some((line) => STEPS_HEADING.test(line));
}

export function givesNextSteps(reply: string): boolean {
  return numberedSteps(reply) >= 2 || hasStepsHeading(reply);
}

export type Correction = {
  because: string;
  kind: "declined" | "not_an_answer" | "incomplete_plan" | "echoed_note";
  instruction: string;

  missing?: Invariant[];
};

const PASSAGE_NOTE = /^(?:the (?:rest|rows|nodes|lines|pages) (?:is|are) in the file; a tool opens it in full|that is the whole file|that is all of it but the licence header)\.?$/i;

export function isOnlyAPassageNote(reply: string): boolean {
  return PASSAGE_NOTE.test(reply.replace(/\s+/g, " ").trim());
}

export const NOTE_CORRECTION =
  "Your last reply was a note from the material you were given, not an answer to the person. Answer their " +
  "message itself. Where what you were given shows only part of a file, open the file with a tool and read " +
  "what you need before you answer.";

export function wantsPlanCorrection(objective: string, reply: string): Correction | null {
  if (reply.trim() === "") return null;
  if (isNotAnAnswer(reply)) {
    return { because: "the reply was a tool call written as text, not an answer", kind: "not_an_answer", instruction: ANSWER_CORRECTION };
  }
  if (isOnlyAPassageNote(reply)) {
    return { because: "the reply was a note from a stored passage, not an answer", kind: "echoed_note", instruction: NOTE_CORRECTION };
  }
  if (!asksForAResult(objective)) return null;
  if (plansTheWork(reply)) {

    const missing: Invariant[] = [];
    if (!statesWhetherAnswered(reply)) missing.push("status");
    if (!givesNextSteps(reply)) missing.push("steps");
    if (missing.length === 0) return null;
    return {
      because: `the plan lacks ${missing.map((key) => INVARIANTS[key]).join(" and ")}`,
      kind: "incomplete_plan",
      instruction: incompletePlanCorrection(missing),
      missing,
    };
  }
  if (!declinesTheObjective(reply)) return null;
  return { because: "the reply declined the objective instead of planning it", kind: "declined", instruction: PLAN_CORRECTION };
}

function executionRequest(objective: string): string | null {
  const candidates = objective.trim().split(/(?:[.!?]\s+|\n+)/).map(part => part
    .replace(/^\s*(?:within|in|over the next)\s+\d+(?:\.\d+)?\s*(?:seconds?|minutes?|hours?|days?)\s*[,;:]?\s*/i, "")
    .replace(/^\s*(?:task|objective|goal)\s*:\s*/i, "").trim());

  if (/^(?:(?:please|can you|could you)\s+)*(?:only\s+|just\s+)?(?:explain|plan|describe|summari[sz]e|outline|what|how)\b/i.test(candidates[0] ?? "")) return null;
  return candidates.find(part => asksForAResult(part)) ?? null;
}

export function effectiveResearchObjective(objective: string, earlier: readonly string[] = []): string {
  const resumes = (text: string) => text.length < 300 && /^\s*(?:please\s+)?(?:continue|resume)\b/i.test(text)
    && !/\b(?:instead|different|explain|summari[sz]e|outline|plan only)\b/i.test(text);
  if (!resumes(objective)) return objective;
  return [...earlier].reverse().find(text => text.trim() !== "" && !resumes(text)) ?? objective;
}

export function researchContinuation(objective: string, reply: string, performedWork = false): string | null {
  if (!executionRequest(objective)) return null;
  const unresolved = declinesTheObjective(reply) || /\b(?:remains? (?:unresolved|unproved|unproven|unsolved)|not (?:yet )?(?:solved|proved|proven|completed)|no (?:complete |valid |verified )?(?:proof|solution) (?:has been|was|is) (?:found|produced|established))\b/i.test(reply);

  const promisesWork = /^(?:\s*#{1,6}\s*)?(?:research plan\b|plan\b)|\b(?:I|we) (?:will|would|can|am going to|are going to) (?:now )?(?:analy[sz]e|compute|implement|create|run|test|investigate|build|write)\b/i.test(reply.slice(0, OPENING_CHARS));
  if (!unresolved && !(plansTheWork(reply) && (!performedWork || promisesWork))) return null;
  return "The requested outcome is still unresolved. Continue the original objective with the next feasible experiment, derivation, computation or check using real tools. Preserve prior findings and try a different approach when evidence rules one out. Do not finish with another plan or summary. Respect the remaining budget and stop signal. If execution is blocked by an observed missing resource, report the exact blocker and preserve a checkpoint.";
}

export function requestsProof(objective: string): boolean {
  const request = executionRequest(objective);
  return request !== null && /^\s*(?:(?:please|can you|could you|try to|attempt to)\s+)*(?:(?:prove|disprove)\b|证明|证伪|反证)/i.test(request);
}
