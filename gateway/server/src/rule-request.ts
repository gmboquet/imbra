import { readRule, type Rule } from "@imbra/gateway-core";

export class RuleRequestError extends Error {}

export interface RuleCheckRequest {
  rules: Rule[];
  records: Array<{ id: string; record: Record<string, unknown> }>;
  after: Array<{ id: string; record: Record<string, unknown> }>;
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function refuse(path: string, because: string): never {
  throw new RuleRequestError(`${path} ${because}; no rules were checked.`);
}

export function readRuleCheckRequest(raw: unknown): RuleCheckRequest {
  if (!object(raw)) refuse("request", "must be an object");
  const body = raw;
  if (!Array.isArray(raw["rules"]) || raw["rules"].length === 0) refuse("rules", "must be a nonempty array");
  const rules: Rule[] = [];
  const ids = new Set<string>();
  for (const [index, value] of raw["rules"].entries()) {
    const path = `rules[${index}]`;
    if (!object(value)) refuse(path, "must be an object");
    const rule = readRule(value);
    if (rule === null) refuse(path, "needs a nonempty id and field and a supported comparison");
    if (ids.has(rule.id)) refuse(`${path}.id`, "duplicates another rule ID");
    ids.add(rule.id);
    for (const name of ["says", "because"]) {
      if (value[name] !== undefined && typeof value[name] !== "string") refuse(`${path}.${name}`, "must be text");
    }
    if (value["appliesWhen"] !== undefined) {
      const applies = value["appliesWhen"];
      if (!object(applies) || typeof applies["field"] !== "string" || !applies["field"].trim() || !Object.hasOwn(applies, "is")) {
        refuse(`${path}.appliesWhen`, "needs a nonempty field and an is value");
      }
    }
    if (rule.comparison !== "exists" && rule.comparison !== "absent" && !Object.hasOwn(value, "value")) {
      refuse(`${path}.value`, "is required for this comparison");
    }
    rules.push(rule);
  }
  function records(key: "records" | "after"): RuleCheckRequest["records"] {
    const rows = body[key];
    if (key === "after" && rows === undefined) return [];
    if (!Array.isArray(rows) || (key === "records" && rows.length === 0)) refuse(key, "must be an array of records" + (key === "records" ? " with at least one entry" : ""));
    const seen = new Set<string>();
    return rows.map((row, index) => {
      const path = `${key}[${index}]`;
      if (!object(row) || typeof row["id"] !== "string" || !row["id"].trim() || !object(row["record"])) {
        refuse(path, "needs a nonempty id and a record object");
      }
      const id = row["id"].trim();
      if (seen.has(id)) refuse(`${path}.id`, "duplicates another record ID");
      seen.add(id);
      return { id, record: row["record"] };
    });
  }
  return { rules, records: records("records"), after: records("after") };
}
