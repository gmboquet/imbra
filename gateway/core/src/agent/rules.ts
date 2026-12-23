import { scopeOf, type Derivation } from "./derivation.js";

export class RuleError extends Error {}

export type Comparison = "exists" | "absent" | "equals" | "not_equals" | "at_most" | "at_least" | "matches" | "one_of";

export interface Rule {
  id: string;

  says: string;

  appliesWhen?: { field: string; is: unknown };
  field: string;
  comparison: Comparison;
  value?: unknown;

  because?: string;
}

export type Outcome = "held" | "broken" | "unevaluable" | "not_applicable";

export interface Check {
  ruleID: string;
  subject: string;
  outcome: Outcome;

  found: unknown;
  because: string;
}

const read = (record: Record<string, unknown>, path: string): unknown => {
  let at: unknown = record;
  for (const part of path.split(".")) {
    if (typeof at !== "object" || at === null) return undefined;
    at = (at as Record<string, unknown>)[part];
  }
  return at;
};

const show = (value: unknown): string =>
  value === undefined ? "nothing" : value === null ? "null" : JSON.stringify(value);

export function check(rule: Rule, subject: string, record: Record<string, unknown>): Check {
  if (rule.appliesWhen !== undefined) {
    const gate = read(record, rule.appliesWhen.field);
    if (gate === undefined) {
      return {
        ruleID: rule.id, subject, outcome: "unevaluable", found: undefined,
        because: `Whether this rule applies depends on ${rule.appliesWhen.field}, which this record does not have — ` +
          "so it is unknown whether the rule is in scope, not known to be out of it.",
      };
    }
    if (gate !== rule.appliesWhen.is) {
      return {
        ruleID: rule.id, subject, outcome: "not_applicable", found: gate,
        because: `Applies only where ${rule.appliesWhen.field} is ${show(rule.appliesWhen.is)}; here it is ${show(gate)}.`,
      };
    }
  }

  const found = read(record, rule.field);
  const missing = found === undefined || found === null;

  if (rule.comparison === "absent") {
    return missing
      ? { ruleID: rule.id, subject, outcome: "held", found, because: `${rule.field} is absent, as required.` }
      : { ruleID: rule.id, subject, outcome: "broken", found,
          because: `${rule.field} must be absent and holds ${show(found)}.` };
  }

  if (missing) {
    return {
      ruleID: rule.id, subject, outcome: "unevaluable", found,
      because: `${rule.field} is ${found === null ? "null" : "not present"}, so this rule could not be checked. ` +
        "Unchecked is not the same as satisfied.",
    };
  }

  const fail = (why: string): Check => ({
    ruleID: rule.id, subject, outcome: "broken", found,
    because: `${why}${rule.because === undefined ? "" : ` ${rule.because}`}`,
  });
  const pass = (why: string): Check => ({ ruleID: rule.id, subject, outcome: "held", found, because: why });

  switch (rule.comparison) {
    case "exists":
      return pass(`${rule.field} is present.`);
    case "equals":
      return found === rule.value
        ? pass(`${rule.field} is ${show(found)}, as required.`)
        : fail(`${rule.field} must be ${show(rule.value)} and is ${show(found)}.`);
    case "not_equals":
      return found !== rule.value
        ? pass(`${rule.field} is ${show(found)}, which is not the forbidden value.`)
        : fail(`${rule.field} must not be ${show(rule.value)}.`);
    case "at_most":
    case "at_least": {
      if (typeof found !== "number" || typeof rule.value !== "number") {

        return {
          ruleID: rule.id, subject, outcome: "unevaluable", found,
          because: `${rule.field} holds ${show(found)}, which is not a number, so a ${rule.comparison} ` +
            "comparison says nothing about it.",
        };
      }
      const ok = rule.comparison === "at_most" ? found <= rule.value : found >= rule.value;
      return ok
        ? pass(`${rule.field} is ${found}, within the limit of ${rule.value}.`)
        : fail(`${rule.field} is ${found}, which is ${rule.comparison === "at_most" ? "above the maximum" : "below the minimum"} of ${rule.value}.`);
    }
    case "matches": {
      if (typeof found !== "string" || typeof rule.value !== "string") {
        return {
          ruleID: rule.id, subject, outcome: "unevaluable", found,
          because: `${rule.field} holds ${show(found)}, which is not text, so a pattern says nothing about it.`,
        };
      }
      let pattern: RegExp;
      try {
        pattern = new RegExp(rule.value);
      } catch {
        throw new RuleError(`Rule ${rule.id} carries a pattern that is not a valid expression: ${rule.value}`);
      }
      return pattern.test(found)
        ? pass(`${rule.field} matches ${rule.value}.`)
        : fail(`${rule.field} is ${show(found)}, which does not match ${rule.value}.`);
    }
    case "one_of": {
      const allowed = Array.isArray(rule.value) ? rule.value : [];
      if (allowed.length === 0) throw new RuleError(`Rule ${rule.id} allows nothing, so nothing can satisfy it.`);
      return allowed.includes(found)
        ? pass(`${rule.field} is ${show(found)}, one of the allowed values.`)
        : fail(`${rule.field} is ${show(found)}, which is not one of ${allowed.map(show).join(", ")}.`);
    }
    default:
      throw new RuleError(`Rule ${rule.id} uses an unknown comparison.`);
  }
}

export interface Report {
  checks: Check[];
  counts: Record<Outcome, number>;

  clean: boolean;
  says: string;
}

export function checkAll(
  rules: readonly Rule[],
  records: readonly { id: string; record: Record<string, unknown> }[],
): Report {
  const checks = rules.flatMap((rule) => records.map((r) => check(rule, r.id, r.record)));
  const counts: Record<Outcome, number> = { held: 0, broken: 0, unevaluable: 0, not_applicable: 0 };
  for (const c of checks) counts[c.outcome] += 1;
  const clean = counts.broken === 0 && counts.unevaluable === 0 && counts.held > 0;
  return {
    checks, counts, clean,
    says:
      counts.held === 0 && counts.broken === 0
        ? `Nothing was checked: ${counts.unevaluable} check${counts.unevaluable === 1 ? "" : "s"} could not be evaluated ` +
          `and ${counts.not_applicable} did not apply. This is not a clean result.`
        : `${counts.broken} broken, ${counts.held} held` +
          `${counts.unevaluable > 0 ? `, ${counts.unevaluable} could not be checked at all — which is not the same as passing` : ""}` +
          `${counts.not_applicable > 0 ? `, ${counts.not_applicable} out of scope` : ""}.`,
  };
}

export interface Impact {

  changing: string[];

  recompute: string[];

  stranded: string[];

  wouldBreak: Check[];

  alreadyBroken: Check[];

  wouldFix: Check[];
  safe: boolean;
  says: string;
}

export function impactOf(
  derivations: readonly Derivation[],
  rules: readonly Rule[],
  before: readonly { id: string; record: Record<string, unknown> }[],
  after: readonly { id: string; record: Record<string, unknown> }[],
): Impact {
  const changing = after
    .filter((a) => {
      const was = before.find((b) => b.id === a.id);
      return was === undefined || JSON.stringify(was.record) !== JSON.stringify(a.record);
    })
    .map((a) => a.id);

  const scope = scopeOf(derivations, changing);
  const beforeChecks = checkAll(rules, before).checks;
  const afterChecks = checkAll(rules, after).checks;
  const key = (c: Check): string => `${c.ruleID}|${c.subject}`;
  const was = new Map(beforeChecks.map((c) => [key(c), c]));

  const wouldBreak: Check[] = [];
  const alreadyBroken: Check[] = [];
  const wouldFix: Check[] = [];
  for (const now of afterChecks) {
    const then = was.get(key(now));
    if (now.outcome === "broken") {
      if (then?.outcome === "broken") alreadyBroken.push(now);
      else wouldBreak.push(now);
    } else if (then?.outcome === "broken" && now.outcome === "held") {
      wouldFix.push(now);
    }
  }

  const safe = wouldBreak.length === 0 && scope.stale.length === 0;
  return {
    changing,
    recompute: scope.affected,
    stranded: scope.stale,
    wouldBreak, alreadyBroken, wouldFix,
    safe,
    says:
      `Changing ${changing.length} thing${changing.length === 1 ? "" : "s"} would require recomputing ` +
      `${scope.affected.length} result${scope.affected.length === 1 ? "" : "s"}` +
      `${scope.stale.length > 0 ? `, ${scope.stale.length} of which cannot be recomputed` : ""}. ` +
      (wouldBreak.length === 0
        ? "No rule that holds today would break."
        : `${wouldBreak.length} rule${wouldBreak.length === 1 ? "" : "s"} that hold${wouldBreak.length === 1 ? "s" : ""} today would break: ` +
          wouldBreak.slice(0, 3).map((c) => `${c.subject} (${c.ruleID})`).join(", ") +
          (wouldBreak.length > 3 ? ", and others" : "") + ".") +
      (wouldFix.length > 0 ? ` ${wouldFix.length} would be fixed.` : "") +
      (alreadyBroken.length > 0
        ? ` ${alreadyBroken.length} ${alreadyBroken.length === 1 ? "is" : "are"} broken already and would stay broken — not caused by this change.`
        : ""),
  };
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

const COMPARISONS: Comparison[] = ["exists", "absent", "equals", "not_equals", "at_most", "at_least", "matches", "one_of"];

export function readRule(raw: unknown): Rule | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const id = str(r["id"]);
  const field = str(r["field"]);
  const comparison = str(r["comparison"]);
  if (id === null || field === null || comparison === null) return null;

  if (!(COMPARISONS as string[]).includes(comparison)) return null;
  const applies = typeof r["appliesWhen"] === "object" && r["appliesWhen"] !== null
    ? r["appliesWhen"] as Record<string, unknown> : null;
  const appliesField = applies === null ? null : str(applies["field"]);
  return {
    id,
    says: str(r["says"]) ?? id,
    field,
    comparison: comparison as Comparison,
    ...(r["value"] !== undefined ? { value: r["value"] } : {}),
    ...(appliesField !== null ? { appliesWhen: { field: appliesField, is: applies!["is"] } } : {}),
    ...(str(r["because"]) !== null ? { because: str(r["because"])! } : {}),
  };
}
