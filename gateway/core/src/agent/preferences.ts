import type { FeedbackSignal } from "./feedback.js";

export interface Preference {

  subject: { kind: "tool" | "persona" | "workspace"; name: string };

  stance: "avoid" | "require" | "prefer";

  statement: string;

  source: { kind: FeedbackSignal["kind"]; at: string };

  confidence: "observed" | "inferred";
}

export function structuralPreferences(signals: FeedbackSignal[]): Preference[] {
  const out: Preference[] = [];
  for (const s of signals) {
    if (s.kind !== "approval_denied") continue;
    out.push({
      subject: { kind: "tool", name: s.tool },
      stance: "avoid",
      statement: `refused: ${s.summary}`,
      source: { kind: s.kind, at: s.at },
      confidence: "observed",
    });
  }
  return out;
}

export type FeedbackInterpreter = (signal: FeedbackSignal) => Promise<Preference | undefined>;

export interface InterpreterScore {

  n: number;
  agreed: number;

  invented: number;

  missed: number;
  agreement: number | null;
}

export async function scoreInterpreter(
  interpret: FeedbackInterpreter,
  signals: FeedbackSignal[],
): Promise<InterpreterScore> {
  const known = signals.filter((s): s is Extract<FeedbackSignal, { kind: "approval_denied" }> =>
    s.kind === "approval_denied",
  );
  let agreed = 0;
  let invented = 0;
  let missed = 0;

  for (const s of known) {
    const p = await interpret(s).catch(() => undefined);
    if (!p) {
      missed++;
      continue;
    }
    const right =
      p.subject.kind === "tool" && p.subject.name === s.tool && p.stance === "avoid";
    if (right) agreed++;
    else invented++;
  }

  return {
    n: known.length,
    agreed,
    invented,
    missed,

    agreement: known.length === 0 ? null : agreed / known.length,
  };
}

export const MIN_INTERPRETER_SAMPLE = 10;
export const MIN_INTERPRETER_AGREEMENT = 0.9;

export function acceptInterpreter(score: InterpreterScore): { accept: boolean; reason: string } {
  if (score.n < MIN_INTERPRETER_SAMPLE) {
    return { accept: false, reason: `measured on ${score.n} signals, below the minimum of ${MIN_INTERPRETER_SAMPLE}` };
  }
  if (score.invented > 0) {
    return {
      accept: false,
      reason: `read ${score.invented} preference(s) the signal did not support, where the correct reading was known`,
    };
  }
  if (score.agreement == null || score.agreement < MIN_INTERPRETER_AGREEMENT) {
    return { accept: false, reason: `agrees ${((score.agreement ?? 0) * 100).toFixed(0)}% of the time` };
  }
  return { accept: true, reason: `${((score.agreement ?? 0) * 100).toFixed(0)}% agreement on ${score.n} signals` };
}

export function actionable(preferences: Preference[]): Preference[] {
  return preferences.filter((p) => p.confidence === "observed" && p.stance !== "prefer");
}

export function preferenceKey(preference: Preference): string {
  const { subject, stance, statement } = preference;
  return [subject.kind, subject.name, stance, statement].join("\u001f");
}

export interface StandingPreference extends Preference {

  key: string;

  occurrences: number;

  lastAt: string;
}

export function standing(
  preferences: readonly Preference[],
  withdrawn: readonly string[],
): StandingPreference[] {
  const refused = new Set(withdrawn);
  const merged = new Map<string, StandingPreference>();
  for (const preference of preferences) {
    const key = preferenceKey(preference);
    if (refused.has(key)) continue;
    const held = merged.get(key);
    if (held) {
      held.occurrences++;

      if (preference.source.at > held.lastAt) held.lastAt = preference.source.at;
      continue;
    }
    merged.set(key, { ...preference, key, occurrences: 1, lastAt: preference.source.at });
  }

  return [...merged.values()].sort(
    (a, b) => b.occurrences - a.occurrences || (a.lastAt < b.lastAt ? 1 : -1),
  );
}
