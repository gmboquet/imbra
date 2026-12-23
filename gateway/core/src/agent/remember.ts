import { createHash } from "node:crypto";
import type { AgentEvent } from "./events.js";

export interface RememberedFact {

  statement: string;

  fromEvent: string;
}

export class RememberError extends Error {}

const DURABLE = [
  /\b(?:always|by convention|we (?:use|prefer|avoid)|the rule is)\b/i,

  /\b(?:is|are|be|must|should)\s+never\b|\bnever\s+(?!(?:[a-z]+ed|ran|came|went|got|made|saw|found|took|did|was|were|had|knew|left|sent|told|said|gave|began|showed|wrote|brought)\b)[a-z]+/i,
  /\b(?:is located|lives in|is stored in|is configured in|is defined in)\b/i,
  /\b(?:takes|requires|defaults to|is set to)\s+\S+/i,
];

const MOMENTARY = [
  /\b(?:i (?:will|am going to|have|just)|let me|now i|next i)\b/i,
  /\b(?:you asked|as requested|per your|in this (?:run|task|request))\b/i,

  /\byou (?:need(?:ed)?|want(?:ed)?|requested|were asking|are asking|would like)\b/i,
  /\b(?:currently running|in progress|about to)\b/i,

  /\b(?:i (?:cannot|can't|won't|will not|do not|don't|am not|shall not)|i'm not|i am unable)\b/i,
  /\b(?:cannot state|cannot say|there is no|nothing in the (?:file|store|corpus))\b/i,

  /\(\s*~?\d+(?:[.,]\d+)?\s*(?:-|–|to)?\s*\d*\s*(?:min(?:ute)?s?|h(?:ou)?rs?|days?|weeks?)\b/i,
  /^(?:extract|read|run|compute|check|verify|convert|match|compare|cross-correlate|correlate|calibrate|extend|collect|obtain|acquire|re-?run|repeat|apply|derive|estimate|measure|inspect|review|validate|confirm|test|build|write|add|use|try|pull|load|download|fetch|open|digiti[sz]e|pick|tie)\b/i,

  /^(?:[-*•]\s*)?(?:gap|step|phase|stage)[\s-]*[a-z0-9]{0,3}\s*[:(]/i,
  /^(?:[-*•]\s*)?plan\b/i,
  /\([^)]*?(?:~\s*)?\b(?:half|a|an|one|two|three|few|several)\s+(?:min(?:ute)?s?|h(?:ou)?rs?|days?|weeks?)\b[^)]*\)/i,
  /^(?:[-*•]\s*)?(?:it|they)\b/i,
  /^(?:[-*•]\s*)?(?:this|that|these|those)\s+(?:is|are|was|were|requires?|means?|needs?|shows?|says?|gives?)\b/i,

  /^(?:[-*•]\s*)?(?:that|these|those)\b/i,
  /^(?:[-*•]\s*)?(?:requires|needs|takes|means)\b/i,
  /^(?:[-*•]\s*)?you\b/i,
  /\b[0-9a-f]{6,}…|\brecorded in (?:the )?store\b/i,

  /\bno (?:[\w-]+ ){0,3}?(?:records?|notes?|samples?|measurements?|readings?|data|values?|series|logs?|surveys?)\b|\b(?:not yet|never) (?:been )?(?:sampled|recorded|measured|read|logged|entered|updated|filled|added)\b/i,
  /^\(?\s*(?:data |knowledge )?gap\b/i,
];

export function worthRemembering(sentence: string): boolean {
  const text = sentence.trim();

  if (text.length < 20 || text.length > 300) return false;
  if (MOMENTARY.some((p) => p.test(text))) return false;
  if (ABOUT_THE_WORKBENCH.some((p) => p.test(text))) return false;
  return DURABLE.some((p) => p.test(text));
}

const ABOUT_THE_WORKBENCH = [
  /\b(?:[a-z]+_[a-z_]+|the [a-z_]+) tool\b/i,
  /\b(?:tool calls?|the chat (?:client|interface|panel|window)|(?:shown|displayed|rendered?|render) inline)\b/i,
  /\b(?:this (?:assistant|agent|model|session|workbench)|my (?:tools?|context|sandbox|environment))\b/i,

  /\b(?:your (?:mixle )?(?:environment|workspace|sandbox|setup)|the (?:current )?mixle (?:environment|system|workspace))\b/i,

  /\b(?:that|the|this|a|each|every|one) (?:runner|pool-steward|delegate|sub-?agent)s?\b|\bsub-?agents?\b|\bdelegat(?:ed|ion|ing)\b/i,
  /\b(?:the|its|this|that) (?:check|verifier|verification) (?:failed|passed|looked|found|ran|refused|accepted|observed|saw)\b|\b(?:piece|pieces) (?:failed|passed|misfired|came back|was verified|were verified)\b/i,
];

export function withoutInlineMarkup(sentence: string): string {
  return sentence
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:!?]|$)/g, "$1$2")
    .replace(/(^|[\s(])_([^_\s][^_]*)_(?=[\s).,;:!?]|$)/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .trim();
}

export function echoes(statement: string, asked: readonly string[]): boolean {
  const flat = (text: string): string => withoutInlineMarkup(text).toLowerCase().replace(/[“”"'‘’]/g, "").replace(/\s+/g, " ").trim();
  const said = flat(statement);
  return said.length > 0 && asked.some((text) => flat(text).includes(said));
}

export function factsFrom(events: readonly AgentEvent[], asked: readonly string[] = []): RememberedFact[] {
  const found: RememberedFact[] = [];
  const seen = new Set<string>();

  const theirs = [...asked, ...events.flatMap((event) => (event.type === "steered" ? [event.text] : []))];

  const utterances: Array<{ text: string; at: number }> = [];
  let current: { text: string; at: number } | null = null;
  for (const [index, event] of events.entries()) {
    if (event.type === "assistant_text") {
      if (current) current.text += event.text;
      else current = { text: event.text, at: index };
      continue;
    }
    if (current) {
      utterances.push(current);
      current = null;
    }
  }
  if (current) utterances.push(current);

  for (const utterance of utterances) {
    for (const sentence of utterance.text.split(/(?<=[.!?])\s+/)) {
      const text = withoutInlineMarkup(sentence);
      if (!worthRemembering(text) || echoes(text, theirs)) continue;
      const key = text.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ statement: text, fromEvent: `assistant_text:${utterance.at}` });
    }
  }
  return found;
}

export function rememberedItem(candidate: RememberedFact, runId: string, now: () => string = () => new Date().toISOString()) {
  const digest = createHash("sha256").update(candidate.statement.toLowerCase().trim()).digest("hex");
  return {
    id: `remembered:${digest.slice(0, 24)}`,
    kind: "document" as const,
    modality: "text" as const,
    schema_uri: "urn:imbra:remembered-fact:1",
    content_hash: digest,
    payload: { statement: candidate.statement, run_id: runId },
    text_surface: candidate.statement,

    provenance: [{ uri: `mixle-agent://run/${runId}#${candidate.fromEvent}`, captured_at: now() }],

    uncertainty: { basis: "claimed" },
    created_at: now(),
  };
}

export function renderRemembered(candidates: readonly RememberedFact[]): string {
  if (candidates.length === 0) return "Nothing durable was said, so nothing was remembered.";
  return `Remembered ${candidates.length} fact(s), unreviewed. Correct them in Knowledge.`;
}
