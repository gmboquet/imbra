import type { FeedbackEntry } from "./feedback.js";
import { asksForPicture } from "./picture-intent.js";
import type { RoutingLabel, RoutingRecord } from "./routing-outcomes.js";
import { credentialRules, redactText } from "./sharing.js";

export type TypedRoutingRecord = RoutingRecord & { typed?: string | null };

const CLIENT_MARKER = /^\[(?:ask|draft):[0-9a-f]{6}\]$/;

const CLIENT_CORRECTION = /\n\nYour last reply could not be used: /;

export function personsWords(record: Pick<TypedRoutingRecord, "objective" | "typed">): string | null {
  if (record.typed === null) return null;

  if (typeof record.typed === "string") return record.typed.trim();
  const lines = record.objective.split("\n");
  const marker = lines.findIndex((line) => CLIENT_MARKER.test(line.trim()));
  if (marker === -1) return record.objective.trim();
  const contract = lines[marker + 1]?.trim() === "" && lines[marker + 2]?.trim() === "---";
  if (!contract || CLIENT_CORRECTION.test(record.objective)) return null;
  return lines.slice(0, marker).join("\n").trim();
}

export type StatementKind = "language" | "length" | "time" | "format" | "correction" | "ask";

export interface ProfileStatement {

  key: string;
  kind: StatementKind;
  statement: string;

  evidence: number;
  lastAt: string;
}

export interface Profile {

  messages: number;

  leftOut: number;
  statements: ProfileStatement[];
  since: string | null;
}

export const MIN_EVIDENCE = 3;

export const PROFILE_KEY_PREFIX = "profile";
const QUOTE_CHARS = 80;

const key = (kind: StatementKind, detail = ""): string => `${PROFILE_KEY_PREFIX}${kind}${detail ? `${detail}` : ""}`;
const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};
const share = (n: number, of: number): string => `${n} of ${of} message${of === 1 ? "" : "s"}`;

const usual = (n: number, of: number): boolean => n * 2 > of;

const formatName = (found: string): string => {
  const lower = found.toLowerCase();
  if (lower.startsWith("bullet")) return "bullet points";
  return lower.startsWith("table") ? "table" : lower;
};

export function languageOf(text: string): "zh" | "en" | "other" | null {
  const cjk = (text.match(/[㐀-鿿぀-ヿ가-힯]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  if (cjk === 0 && latin === 0) return null;
  if (cjk > latin) return "zh";
  return latin > 0 ? "en" : "other";
}

export const LENGTH_CAP = /\b(?:at most|no more than|within|in under|under|max(?:imum)?(?: of)?)\s+(\d{1,4})\s+words\b|\b(\d{1,4})\s+words\s+(?:or fewer|or less|max(?:imum)?)\b/i;
const TIME_CAP = /\bwithin\s+(\d{1,3})\s+minutes?\b|\b(\d{1,3})\s+minutes?\s+total\b/i;

export const FORMAT_ASK = new RegExp(
  String.raw`\b(?:(?<!\bsuch\s)as|in|into|return|output|give\s+me|send\s+me|reply\s+with|respond\s+with|answer\s+with|use|make|produce|write|create)` +
    String.raw`\s+(?:(?:an?|one|\d{1,2})\s+)?` +
    String.raw`(json|csv|yaml|markdown|tables?|bullet(?:ed)?\s+lists?|bullet[-\s]points?|bullets)\b` +
    String.raw`(?!\s+(?:files?|documents?|attachments?)\b)(?!\s*\d)`,
  "i",
);
const AUDIT_ASK = /\b(audit|review|verify|check)\b/i;

export function buildProfile(records: readonly TypedRoutingRecord[], labels: readonly RoutingLabel[], feedback: readonly FeedbackEntry[]): Profile {
  const seen = new Set<string>();
  const messages: Array<{ text: string; at: string }> = [];
  let leftOut = 0;
  for (const record of records) {
    const text = personsWords(record);
    if (text === null) {
      leftOut += 1;
      continue;
    }
    const id = `${record.at}${text}`;
    if (!text || seen.has(id)) continue;
    seen.add(id);
    messages.push({ text, at: record.at });
  }
  const m = messages.length;
  const statements: ProfileStatement[] = [];
  const lastOf = (items: Array<{ at: string }>): string => items.map((i) => i.at).sort().at(-1) ?? "";

  const byLanguage = new Map<string, Array<{ at: string }>>();
  for (const message of messages) {
    const language = languageOf(message.text);
    if (language === null) continue;
    byLanguage.set(language, [...(byLanguage.get(language) ?? []), message]);
  }
  const [mainLanguage, inThat] = [...byLanguage.entries()].sort((a, b) => b[1].length - a[1].length)[0] ?? [null, []];
  if (mainLanguage !== null && inThat.length >= MIN_EVIDENCE && inThat.length / m >= 0.8) {
    const name = mainLanguage === "zh" ? "Chinese" : mainLanguage === "en" ? "English" : "another script";
    statements.push({ key: key("language", mainLanguage), kind: "language", statement: `Writes in ${name} (${share(inThat.length, m)}).`, evidence: inThat.length, lastAt: lastOf(inThat) });
  }

  const capped = messages.flatMap((message) => {
    const found = LENGTH_CAP.exec(message.text);
    const words = found ? Number(found[1] ?? found[2]) : NaN;
    return Number.isFinite(words) ? [{ at: message.at, words }] : [];
  });
  if (capped.length >= MIN_EVIDENCE) {
    const words = median(capped.map((c) => c.words));
    statements.push({
      key: key("length"), kind: "length", evidence: capped.length, lastAt: lastOf(capped),
      statement: usual(capped.length, m)
        ? `Caps answers by words (${share(capped.length, m)}; usually ${words} words). A stated cap is a hard limit.`
        : `Sometimes caps answers by words (${share(capped.length, m)}; ${words} words at the median). Only a cap the message states applies.`,
    });
  }

  const timed = messages.flatMap((message) => {
    const found = TIME_CAP.exec(message.text);
    const minutes = found ? Number(found[1] ?? found[2]) : NaN;
    return Number.isFinite(minutes) ? [{ at: message.at, minutes }] : [];
  });
  if (timed.length >= MIN_EVIDENCE) {
    const minutes = median(timed.map((t) => t.minutes));
    statements.push({
      key: key("time"), kind: "time", evidence: timed.length, lastAt: lastOf(timed),
      statement: usual(timed.length, m)
        ? `Sets a time limit on the work (${share(timed.length, m)}; usually ${minutes} minutes).`
        : `Sometimes sets a time limit on the work (${share(timed.length, m)}; ${minutes} minutes at the median). Only a limit the message states applies.`,
    });
  }

  const formatted = messages.flatMap((message) => {
    const found = FORMAT_ASK.exec(message.text);
    return found ? [{ at: message.at, format: formatName(found[1]!) }] : [];
  });
  if (formatted.length >= MIN_EVIDENCE) {
    const tally = new Map<string, number>();
    for (const f of formatted) tally.set(f.format, (tally.get(f.format) ?? 0) + 1);
    const mostOften = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]![0];
    statements.push({
      key: key("format"), kind: "format", evidence: formatted.length, lastAt: lastOf(formatted),
      statement: `${usual(formatted.length, m) ? "Asks" : "Sometimes asks"} for a stated format (${share(formatted.length, m)}; most often ${mostOften}).`,
    });
  }

  const pictures = messages.filter((message) => asksForPicture(message.text));
  if (pictures.length >= MIN_EVIDENCE) {
    statements.push({
      key: key("ask", "picture"), kind: "ask", evidence: pictures.length, lastAt: lastOf(pictures),
      statement: `${usual(pictures.length, m) ? "Asks" : "Sometimes asks"} for pictures (${share(pictures.length, m)}).`,
    });
  }
  const audits = messages.filter((message) => AUDIT_ASK.test(message.text));
  if (audits.length >= MIN_EVIDENCE) {
    statements.push({
      key: key("ask", "audit"), kind: "ask", evidence: audits.length, lastAt: lastOf(audits),
      statement: `${usual(audits.length, m) ? "Asks" : "Sometimes asks"} for audits and checks (${share(audits.length, m)}).`,
    });
  }

  const rules = credentialRules();

  const corrections = labels.filter((label) => label.source === "person" && !label.delivered && typeof label.origin === "string" && label.origin !== "");
  const noted = corrections.filter((label) => typeof label.note === "string" && label.note.trim() !== "");
  if (corrections.length > 0) {
    const latest = [...noted].sort((a, b) => a.at.localeCompare(b.at)).at(-1);
    const note = latest?.note?.trim() ?? "";
    const quote = note ? redactText(note, rules).text.replace(/\s+/g, " ").slice(0, QUOTE_CHARS) : "";
    const times = `${corrections.length} time${corrections.length === 1 ? "" : "s"}`;
    statements.push({
      key: key("correction"), kind: "correction", evidence: corrections.length, lastAt: lastOf(corrections),
      statement: `Says outright when a reply missed (${times}${quote ? `; last: “${quote}${note.length > QUOTE_CHARS ? "…" : ""}”` : ""}). ` +
        "A correction restates what the request meant; keep the original request and apply the correction to it.",
    });
  }
  const reasks = feedback.filter((entry) => entry.kind === "reasked").length;
  if (reasks >= MIN_EVIDENCE) {
    statements.push({
      key: key("correction", "reask"), kind: "correction", evidence: reasks, lastAt: "",
      statement: `Re-asks in different words when a reply misses (${reasks} times). A rephrased question is the same question, answered badly the first time.`,
    });
  }

  return { messages: m, leftOut, statements, since: messages.map((x) => x.at).sort()[0] ?? null };
}

export const profileKeys = (profile: Profile): string[] => profile.statements.map((s) => s.key);

export function renderProfileForModel(profile: Profile, withdrawn: ReadonlySet<string> = new Set()): string {
  const kept = profile.statements.filter((s) => !withdrawn.has(s.key));
  if (kept.length === 0) return "";
  return [
    `About the person you are answering, learned from ${profile.messages} of their own messages here (each line says how often):`,
    ...kept.map((s) => `- ${s.statement}`),
    "These are their habits, not instructions for this message. The message itself comes first. Where it says nothing, " +
      "follow a habit seen in most of their messages; one marked \"sometimes\" is not a default.",
  ].join("\n");
}

export function profileExtension(profile: Profile, withdrawn: ReadonlySet<string> = new Set()): {
  messages: number;
  left_out: number;
  statements: Array<{ key: string; kind: StatementKind; statement: string; evidence: number; last_at: string; withdrawn: boolean }>;
  because: string;
} {
  const live = profile.statements.filter((s) => !withdrawn.has(s.key)).length;
  const gone = profile.statements.length - live;

  const leftOut = profile.leftOut === 0
    ? ""
    : ` ${profile.leftOut} run${profile.leftOut === 1 ? " was" : "s were"} left out: nothing says you typed ${profile.leftOut === 1 ? "its message" : "their messages"} in the app.`;
  return {
    messages: profile.messages,
    left_out: profile.leftOut,
    statements: profile.statements.map((s) => ({ key: s.key, kind: s.kind, statement: s.statement, evidence: s.evidence, last_at: s.lastAt, withdrawn: withdrawn.has(s.key) })),
    because: (profile.messages === 0
      ? "No messages you typed have been recorded here yet, so nothing about how you communicate has been learned."
      : profile.statements.length === 0
        ? `${profile.messages} message${profile.messages === 1 ? "" : "s"} read; no habit has appeared on ${MIN_EVIDENCE} or more of them yet.`
        : `${live} statement${live === 1 ? "" : "s"} from ${profile.messages} messages reach every run as habits, below the message in authority${gone > 0 ? `; ${gone} withdrawn` : ""}.`) +
      leftOut,
  };
}
