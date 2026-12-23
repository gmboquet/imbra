import { count } from "../plural.js";
import type { ModelPricing } from "./pricing.js";
import { reliabilitySummary, type Reliability } from "./extraction-reliability.js";

export type Capability = "vision" | "tools" | "audio" | "long_context";

export interface Candidate {
  id: string;
  provider: string;

  local: boolean;
  capabilities: readonly Capability[];

  contextLimit: number;

  pricing?: ModelPricing;

  reliability: Reliability;

  bound?: boolean;

  observedLatency?: { medianMs: number; runs: number };

  toolRecord?: (tool: string) => { calls: number; successRate: number | null } | undefined;

  size?: number;

  rung?: number;

  judged?: Judged;
}

export interface Judged {
  runs: number;
  answered: number;

  readOffNext?: { runs: number; answered: number };
}

export const READ_OFF_NEXT_WEIGHT = 0.5;

export function weighed(judged: Judged | undefined): { runs: number; answered: number } {
  if (judged === undefined) return { runs: 0, answered: 0 };
  const off = judged.readOffNext;
  if (off === undefined || off.runs <= 0) return { runs: judged.runs, answered: judged.answered };
  const less = 1 - READ_OFF_NEXT_WEIGHT;
  return { runs: judged.runs - off.runs * less, answered: judged.answered - off.answered * less };
}

function halved(judged: Judged | undefined): string {
  const off = judged?.readOffNext?.runs ?? 0;
  if (judged === undefined || off <= 0) return "";
  const counted = weighed(judged);
  const tenths = (value: number): string => String(Math.round(value * 10) / 10);
  const which = off === judged.runs ? (off === 1 ? "" : "all ") : `${off} `;
  return ` (${which}read off the next message and counted as half: ${tenths(counted.answered)} of ${tenths(counted.runs)})`;
}

export interface Requirement {

  capabilities: readonly Capability[];

  packetTokens: number;

  expectedOutputTokens: number;

  minimumReliability: number;

  allowProvisional?: boolean;

  mustStayLocal?: boolean;

  prefer?: "cheapest" | "most-reliable" | "fastest";

  minimumTimings?: number;

  tools?: readonly string[];

  minimumToolSuccess?: number;

  comparedWith?: readonly Candidate[];

  leastCompute?: boolean;
}

export interface Rejection {
  id: string;
  because: string;
}

export interface Choice {
  chosen: Candidate;

  estimatedCost: { amount: number; currency: string };
  because: string;

  rejected: readonly Rejection[];
}

export class RouterError extends Error {}

export const MINIMUM_TIMINGS = 3;

function record(reliability: Candidate["reliability"]): string {
  return reliabilitySummary(reliability);
}

export function costOn(candidate: Candidate, requirement: Requirement): number | null {
  if (candidate.local) return 0;
  if (!candidate.pricing) return null;
  const input = (requirement.packetTokens / 1_000_000) * candidate.pricing.inputPerMillion;
  const output = (requirement.expectedOutputTokens / 1_000_000) * candidate.pricing.outputPerMillion;
  return Number((input + output).toFixed(6));
}

function disqualify(candidate: Candidate, requirement: Requirement, enforced: ReadonlySet<string>): string | null {
  const missing = requirement.capabilities.filter((c) => !candidate.capabilities.includes(c));
  if (missing.length > 0) return `cannot ${missing.join(" or ")}`;

  if (requirement.mustStayLocal === true && !candidate.local) {
    return "runs off this machine, and this work may not leave it";
  }

  if (requirement.packetTokens > candidate.contextLimit) {
    return `context holds ${candidate.contextLimit} tokens and the packet is ${requirement.packetTokens}`;
  }

  const earned = answersLikeThis(candidate.judged);
  if (candidate.reliability.provisional && requirement.allowProvisional !== true && !earned) {

    const record = candidate.reliability.checked === 0 ? "nothing checked on record" : `only ${count(candidate.reliability.checked, "check")} on record`;
    const replies = candidate.judged && candidate.judged.runs > 0
      ? ` and ${candidate.judged.answered} of ${count(candidate.judged.runs, "judged reply", "judged replies")} to messages like this answered${halved(candidate.judged)}`
      : "";
    return `${record}${replies}, and this request does not accept an unproven model`;
  }

  const judged = candidate.reliability.provisional && (requirement.allowProvisional === true || earned)
    ? candidate.reliability.estimate
    : candidate.reliability.low;
  if (judged < requirement.minimumReliability) {
    return (
      `reliability ${candidate.reliability.estimate} (as low as ${candidate.reliability.low} on ` +
      `${candidate.reliability.checked} checks) is under the ${requirement.minimumReliability} this needs`
    );
  }

  const floor = requirement.minimumToolSuccess ?? 0.5;
  for (const tool of requirement.tools ?? []) {
    if (!enforced.has(tool)) continue;
    const record = candidate.toolRecord?.(tool);
    if (!record || record.successRate === null) continue;
    if (record.successRate < floor) {
      const seen = `${record.calls} observed ${record.calls === 1 ? "call" : "calls"}`;
      return (
        `succeeded on ${tool} in ${Math.round(record.successRate * 100)}% of ${seen}, ` +
        `under the ${Math.round(floor * 100)}% this needs`
      );
    }
  }
  return null;
}

export function chooseCheapest(
  candidates: readonly Candidate[],
  requirement: Requirement,
): { ok: true; choice: Choice } | { ok: false; because: string; rejected: readonly Rejection[] } {
  if (requirement.packetTokens < 0 || requirement.expectedOutputTokens < 0) {
    throw new RouterError("token counts must be non-negative");
  }

  const rejected: Rejection[] = [];
  const viable: Array<{ candidate: Candidate; cost: number }> = [];

  const floor = requirement.minimumToolSuccess ?? 0.5;
  const eligible = (requirement.comparedWith ?? candidates).filter((candidate) => disqualify(candidate, requirement, new Set()) === null);
  const rated = (candidate: Candidate, tool: string): number | null => candidate.toolRecord?.(tool)?.successRate ?? null;
  const enforced = new Set((requirement.tools ?? []).filter((tool) =>
    eligible.some((candidate) => (rated(candidate, tool) ?? -1) >= floor) || eligible.every((candidate) => rated(candidate, tool) !== null)));

  for (const candidate of candidates) {
    const why = disqualify(candidate, requirement, enforced);
    if (why) {
      rejected.push({ id: candidate.id, because: why });
      continue;
    }
    const cost = costOn(candidate, requirement);

    if (requirement.prefer === "fastest") {
      const timing = candidate.observedLatency;
      const needed = requirement.minimumTimings ?? MINIMUM_TIMINGS;
      if (!timing || timing.runs < needed) {
        rejected.push({
          id: candidate.id,
          because: timing
            ? `timed on only ${count(timing.runs, "run")}, and ${needed} are needed before a median means anything`
            : "has never been timed here, so it cannot be ranked on speed",
        });
        continue;
      }
    } else if (cost === null) {

      rejected.push({ id: candidate.id, because: "no price is declared, so it cannot be ranked on cost" });
      continue;
    }

    viable.push({ candidate, cost: cost ?? Number.POSITIVE_INFINITY });
  }

  if (viable.length === 0) {
    return {
      ok: false,
      because:
        rejected.length === 0
          ? "no models were offered to route between"
          : `none of ${count(rejected.length, "candidate")} qualified`,
      rejected,
    };
  }

  const byCost = (a: typeof viable[number], b: typeof viable[number]): number => {
    if (a.cost !== b.cost) return a.cost - b.cost;

    const bound = (c: Candidate): number => (c.bound === false ? 0 : 1);
    if (bound(a.candidate) !== bound(b.candidate)) return bound(b.candidate) - bound(a.candidate);

    if (requirement.leastCompute === true && a.cost === 0 && a.candidate.rung !== undefined && b.candidate.rung !== undefined &&
        a.candidate.rung !== b.candidate.rung) {
      return a.candidate.rung - b.candidate.rung;
    }

    if (a.candidate.reliability.low !== b.candidate.reliability.low) {
      return b.candidate.reliability.low - a.candidate.reliability.low;
    }

    if ((a.candidate.size ?? 0) !== (b.candidate.size ?? 0)) return (b.candidate.size ?? 0) - (a.candidate.size ?? 0);
    return Number(b.candidate.local) - Number(a.candidate.local);
  };
  const byReliability = (a: typeof viable[number], b: typeof viable[number]): number => {

    if (a.candidate.reliability.low !== b.candidate.reliability.low) {
      return b.candidate.reliability.low - a.candidate.reliability.low;
    }
    if (a.cost !== b.cost) return a.cost - b.cost;
    if ((a.candidate.size ?? 0) !== (b.candidate.size ?? 0)) return (b.candidate.size ?? 0) - (a.candidate.size ?? 0);
    return Number(b.candidate.local) - Number(a.candidate.local);
  };
  const bySpeed = (a: typeof viable[number], b: typeof viable[number]): number => {
    const left = a.candidate.observedLatency?.medianMs ?? Number.POSITIVE_INFINITY;
    const right = b.candidate.observedLatency?.medianMs ?? Number.POSITIVE_INFINITY;
    if (left !== right) return left - right;

    if (a.candidate.reliability.low !== b.candidate.reliability.low) {
      return b.candidate.reliability.low - a.candidate.reliability.low;
    }
    if (a.cost !== b.cost) return a.cost - b.cost;
    return Number(b.candidate.local) - Number(a.candidate.local);
  };
  viable.sort(
    requirement.prefer === "most-reliable" ? byReliability : requirement.prefer === "fastest" ? bySpeed : byCost,
  );

  const { candidate, cost } = viable[0]!;
  const currency = candidate.local ? "local" : (candidate.pricing?.currency ?? "unknown");
  const priced = Number.isFinite(cost);
  const timing = candidate.observedLatency;
  const chose =
    requirement.prefer === "fastest" && timing
      ? `fastest qualifying at about ${Math.round(timing.medianMs / 100) / 10}s, over ${count(timing.runs, "timed run")}`
      : candidate.local
        ? "runs here at no cost"
        : priced
          ? `cheapest qualifying at ${cost} ${currency}`
          : "qualifying, though nothing declares its price";
  return {
    ok: true,
    choice: {
      chosen: candidate,

      estimatedCost: { amount: priced ? cost : 0, currency: priced ? currency : "unknown" },

      because: `${chose}; ${record(candidate.reliability)}`,
      rejected,
    },
  };
}

export interface MessageNeeds {
  kind: "plain" | "work";

  because: string;
}

export const SHORT_MESSAGE = 280;

const NAMES_A_PAGE = /\bhttps?:\/\/[^\s"'<>]+|\bwww\.[^\s"'<>]+/i;

const NAMES_A_FILE =
  /(?:^|[\s("'`])(?:(?:~|\.{1,2})\/[\w.@-]+|\/[\w.@-]+\/[\w.@-]+)(?:\/[\w.@-]*)*|\b[\w@-]+\.(?:csv|tsv|xlsx?|jsonl?|pdf|docx?|pptx?|txt|md|las|dlis|sgy|segy|xtf|nc|grib2?|tiff?|png|jpe?g|gif|shp|geojson|kml|gpkg|py|ipynb|zip|parquet|h5|hdf5?|mat|wav|mp3|m4a|mp4|mov)\b/i;

const ASKS_FOR_WORK = new RegExp(
  "\\b(?:" +
    [
      "attach(?:ed|ment|ments)?", "upload(?:ed|s)?", "files?", "folders?", "director(?:y|ies)", "spreadsheets?", "datasets?", "database",
      "(?:my|the|this|these|our|that)\\s+(?:library|workspace|documents?|notes|data|report|paper|recordings?|pictures?|images?|photos?|downloads|desktop)",

      "(?:my|the|this|these|our|that)\\s+(?:voice\\s+)?(?:note|memos?|transcripts?|minutes|meetings?|emails?|logs?|surveys?|measurements?|readings?|slides?)",
      "according\\s+to\\s+(?:my|the|this|these|our|that)",
      "search(?=\\s+(?:for|the|online|through|my|in)\\b)", "look\\s+up", "google", "browse", "web", "website", "online", "internet", "urls?",
      "latest", "news", "download", "fetch", "scrape",
      "execute", "script", "terminal", "shell", "command\\s+line", "plot(?=\\s+(?:the|a|an|it|this|these|those|my|them)\\b)", "charts?",
      "graphs?", "histograms?", "figures?(?!\\s+out)", "simulat(?:e|ion)",
      "research", "investigate", "prove", "disprove", "derive", "derivation", "analy[sz](?:e|is|ing)", "cite", "citations?", "literature",
      "(?:papers?|studies)(?=\\s+(?:on|about)\\b)",
    ].join("|") +
    ")\\b",
  "i",
);
const ASKS_FOR_WORK_ZH = /文件夹|文件|目录|附件|上传|表格|数据集|数据库|搜索|查找|上网|网上|网页|网站|最新|新闻|下载|运行|执行|脚本|绘制|作图|图表|研究|证明|推导|分析|文献|论文|引用|根据|笔记|录音|语音|纪要|会议记录|日志/;

export function messageNeeds(objective: string, attachments = 0): MessageNeeds {
  const text = objective.trim();
  if (attachments > 0) return { kind: "work", because: attachments === 1 ? "it brings a file" : `it brings ${attachments} files` };
  const page = NAMES_A_PAGE.exec(text);
  if (page) return { kind: "work", because: `it names a web page, “${page[0]}”` };
  const named = NAMES_A_FILE.exec(text);
  if (named) return { kind: "work", because: `it names a file, “${named[0].trim()}”` };
  const asked = ASKS_FOR_WORK.exec(text) ?? ASKS_FOR_WORK_ZH.exec(text);
  if (asked) return { kind: "work", because: `it mentions “${asked[0]}”` };
  if (text.length > SHORT_MESSAGE) return { kind: "work", because: `it runs to ${text.length} characters` };
  return { kind: "plain", because: "it is a short question with nothing to open, run or look up" };
}

export const LADDER_EVIDENCE = 3;

export function answersLikeThis(judged: Judged | undefined): boolean {
  const { runs, answered } = weighed(judged);
  return runs >= LADDER_EVIDENCE && answered * 3 >= runs * 2;
}

export interface LadderStep {
  up: boolean;
  because: string;
}

export function ladderPrior(forClass: string, needs: MessageNeeds, judged: Judged | undefined): LadderStep {
  const runs = judged?.runs ?? 0;
  const answered = judged?.answered ?? 0;

  const counted = weighed(judged);
  const record = (only = false): string =>
    `${forClass} answered ${only ? "only " : ""}${answered} of ${count(runs, "judged message")} like it here${halved(judged)}`;
  if (needs.kind === "plain") {
    if (counted.runs >= LADDER_EVIDENCE && counted.answered * 2 < counted.runs) {
      return { up: true, because: `${needs.because}, but ${record(true)}` };
    }
    return { up: false, because: runs > 0 ? `${needs.because}, and ${record()}` : needs.because };
  }
  if (answersLikeThis(judged)) return { up: false, because: `${needs.because}, and ${record()}` };
  return {
    up: true,
    because: runs === 0
      ? `${needs.because}, and ${forClass} has no judged reply to a message like it here`

      : counted.runs < LADDER_EVIDENCE && answered === runs
        ? `${needs.because}, and ${record()}, fewer than the ${LADDER_EVIDENCE} it takes to keep work`
        : `${needs.because}, and ${record(true)}`,
  };
}

export function withoutNeeds(because: string, needs: MessageNeeds, forClass?: string): string {
  if (needs.because === "") return because;

  if (because === needs.because && forClass !== undefined) return `${forClass} has no judged reply to a message like it here`;
  for (const joint of [", and ", ", but "]) {
    const lead = `${needs.because}${joint}`;
    if (because.startsWith(lead)) return because.slice(lead.length);
  }
  return because;
}

export const TRIAL_EVERY = 10;

export const TRIALS_PER_DAY = 3;

export interface TrialPolicy {

  every: number;

  perDay: number;
}

export function trialPolicyFrom(setting: string | undefined): TrialPolicy {
  const said = (setting ?? "").trim().toLowerCase();
  if (/^(?:off|no|none|false|0)$/.test(said)) return { every: 0, perDay: TRIALS_PER_DAY };
  const every = Number(said);
  return { every: said !== "" && Number.isInteger(every) && every > 0 ? every : TRIAL_EVERY, perDay: TRIALS_PER_DAY };
}

export interface TrialHistory {

  passedOver: number;

  tried: boolean;

  today: number;
}

const ASKS_FOR_LONG_WORK =
  /\b(?:research|investigat(?:e|ion)|prove|disprove|derive|derivation|analy[sz](?:e|is|ing)|simulat(?:e|ion)|literature|cite|citations?|(?:papers?|studies)(?=\s+(?:on|about)\b))\b/i;
const ASKS_FOR_LONG_WORK_ZH = /研究|证明|推导|分析|模拟|文献|论文|引用/;

export function waitsLong(objective: string, attachments = 0): string | undefined {
  const text = objective.trim();
  if (attachments > 0) return attachments === 1 ? "it brings a file to read" : `it brings ${attachments} files to read`;
  if (text.length > SHORT_MESSAGE) return `it runs to ${text.length} characters`;
  const asked = ASKS_FOR_LONG_WORK.exec(text) ?? ASKS_FOR_LONG_WORK_ZH.exec(text);
  return asked ? `it asks for “${asked[0]}”` : undefined;
}

export function failsBadly(judged: Judged | undefined): boolean {
  const { runs, answered } = weighed(judged);
  return runs >= LADDER_EVIDENCE && answered * 3 <= runs;
}

export interface TrialStep {
  due: boolean;
  because: string;
}

export function trialFor(
  forClass: string,
  needs: MessageNeeds,
  judged: Judged | undefined,
  history: TrialHistory,
  policy: TrialPolicy,
  ruledOut?: string,
): TrialStep {
  if (policy.every <= 0) return { due: false, because: "trials are off" };
  if (ruledOut !== undefined) return { due: false, because: ruledOut };
  if (needs.kind === "work" && failsBadly(judged)) {
    return { due: false, because: `${forClass} answered only ${judged!.answered} of ${count(judged!.runs, "judged message")} like it here${halved(judged)}` };
  }
  if (history.today >= policy.perDay) return { due: false, because: `${forClass} has had ${count(history.today, "trial")} today, the most it is given` };
  if (history.passedOver + 1 < policy.every) {
    return { due: false, because: `${forClass} was passed over for ${count(history.passedOver, "message")} like it since it was last tried` };
  }
  const rate = policy.every === 1 ? `each goes to it, up to ${policy.perDay} a day,` : `one in ${policy.every} goes to it anyway`;
  const since = history.tried ? "since it was last tried on one" : "and has not been tried on one";
  return {
    due: true,
    because: `a trial: ${forClass} was passed over for ${count(history.passedOver, "message")} like it ${since}, and ${rate} so its record here can change`,
  };
}

export interface ManifestEntry {

  source?: { kind: "managed_agent" | "library_skill"; id: string; revision: number };

  contentHash: string;
  kind: "evidence" | "knowledge" | "file" | "artifact" | "upstream_result" | "instruction";
  label: string;
  tokens: number;

  transformation: string;

  score?: number;

  path?: string;
}

export interface ContextManifest {

  receivingModel: string;
  included: readonly ManifestEntry[];

  excluded: readonly { label: string; because: string }[];
  totalTokens: number;
  budgetTokens: number;
  compiledAt: string;
}

export function renderManifest(manifest: ContextManifest): string {
  const lines: string[] = [
    `Packet for ${manifest.receivingModel} — ${manifest.totalTokens} of ${manifest.budgetTokens} tokens`,
    "",
  ];
  const bySize = [...manifest.included].sort((a, b) => b.tokens - a.tokens);
  for (const entry of bySize) {
    const share = manifest.totalTokens > 0 ? Math.round((100 * entry.tokens) / manifest.totalTokens) : 0;
    const score = entry.score !== undefined ? ` · score ${entry.score.toFixed(2)}` : "";
    lines.push(
      `  ${entry.tokens.toString().padStart(6)} (${share}%)  ${entry.kind}  ${entry.label}`,
      `          ${entry.transformation}${score} · ${entry.contentHash.slice(0, 12)}`,
    );
  }
  if (manifest.excluded.length > 0) {
    lines.push("", "Left out:");
    for (const e of manifest.excluded) lines.push(`  ${e.label} — ${e.because}`);
  }
  if (manifest.totalTokens > manifest.budgetTokens) {

    lines.push("", `Over budget by ${manifest.totalTokens - manifest.budgetTokens} tokens.`);
  }
  return lines.join("\n");
}
