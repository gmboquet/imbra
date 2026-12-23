import type { Bundle, Example, TrainingRecipe } from "./training.js";
import { count } from "../plural.js";

export interface Redaction {
  rule: string;

  hits: number;
}

export interface RedactionRule {
  name: string;
  pattern: RegExp;
  replacement: string;
}

export function defaultRules(home = process.env["HOME"] ?? ""): RedactionRule[] {
  const rules: RedactionRule[] = [

    { name: "api-key", pattern: /\b(sk|pk|ghp|gho|ghu|ghs|xox[baprs])-[A-Za-z0-9_-]{16,}\b/g, replacement: "[redacted key]" },
    { name: "bearer-token", pattern: /\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi, replacement: "Bearer [redacted]" },
    { name: "private-key-block", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, replacement: "[redacted private key]" },

    {
      name: "signed-url-credential",
      pattern: /([?&](?:OSSAccessKeyId|AWSAccessKeyId|GoogleAccessId|Signature|X-Amz-Credential|X-Amz-Signature|X-Amz-Security-Token|X-Goog-Credential|X-Goog-Signature|sig)=)[^&\s)"'<>]+/g,
      replacement: "$1[redacted]",
    },

    { name: "aliyun-access-key", pattern: /\bLTAI[0-9A-Za-z]{12,30}\b/g, replacement: "[redacted key]" },
    { name: "aws-access-key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replacement: "[redacted key]" },
    { name: "google-api-key", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g, replacement: "[redacted key]" },

    { name: "email", pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, replacement: "[redacted email]" },
  ];
  if (home) {

    rules.unshift({ name: "home-directory", pattern: new RegExp(escapeForRegExp(home), "g"), replacement: "~" });
  }
  return rules;
}

function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function credentialRules(): RedactionRule[] {
  return defaultRules("").filter((rule) => rule.name !== "email" && rule.name !== "home-directory");
}

export function redactText(text: string, rules: readonly RedactionRule[]): { text: string; redactions: Redaction[] } {
  const redactions: Redaction[] = [];
  let out = text;
  for (const rule of rules) {
    let hits = 0;
    out = out.replace(rule.pattern, (...match: unknown[]) => {
      hits++;

      const groups = match.slice(1, -2) as Array<string | undefined>;
      return rule.replacement.replace(/\$(\d)/g, (_, n: string) => groups[Number(n) - 1] ?? "");
    });
    if (hits > 0) redactions.push({ rule: rule.name, hits });
  }
  return { text: out, redactions };
}

export function redactDeep(value: unknown, rules: readonly RedactionRule[]): { value: unknown; hits: number } {
  let hits = 0;
  const walk = (node: unknown): unknown => {
    if (typeof node === "string") {
      const done = redactText(node, rules);
      hits += done.redactions.reduce((n, r) => n + r.hits, 0);
      return done.text;
    }
    if (Array.isArray(node)) return node.map(walk);
    if (node !== null && typeof node === "object") {
      return Object.fromEntries(Object.entries(node as Record<string, unknown>).map(([k, v]) => [k, walk(v)]));
    }
    return node;
  };
  const out = walk(value);
  return { value: out, hits };
}

export interface RedactedExample {
  example: Example;
  redactions: Redaction[];

  unjudged: string[];
}

export function redactExample(example: Example, rules: readonly RedactionRule[]): RedactedExample {

  const inputSide = redactText(example.input, rules);
  const outputSide = redactText(example.output, rules);
  const input = inputSide.text;
  const output = outputSide.text;
  const byRule = new Map<string, number>();
  for (const r of [...inputSide.redactions, ...outputSide.redactions]) {
    byRule.set(r.rule, (byRule.get(r.rule) ?? 0) + r.hits);
  }

  const redactions: Redaction[] = rules.flatMap((rule) =>
    byRule.has(rule.name) ? [{ rule: rule.name, hits: byRule.get(rule.name)! }] : [],
  );

  const unjudged = new Set<string>();
  for (const text of [input, output]) {

    for (const match of text.matchAll(/(?<![\w~])\/(?:Users|home|var|opt|srv)\/[A-Za-z0-9._-]+/g)) {
      unjudged.add(match[0]);
    }

    for (const match of text.matchAll(/\b[A-Za-z0-9_-]{32,}\b/g)) unjudged.add(match[0].slice(0, 12) + "…");
  }

  return {
    example: { ...example, input, output },
    redactions,
    unjudged: [...unjudged],
  };
}

export interface ShareReport {

  shareable: Example[];

  held: Array<{ input: string; unjudged: string[] }>;
  redactions: Redaction[];
}

export function makeShareable(
  examples: readonly Example[],
  options: { rules?: readonly RedactionRule[]; force?: boolean } = {},
): ShareReport {
  const rules = options.rules ?? defaultRules();
  const shareable: Example[] = [];
  const held: Array<{ input: string; unjudged: string[] }> = [];
  const tally = new Map<string, number>();

  for (const example of examples) {
    const redacted = redactExample(example, rules);
    for (const r of redacted.redactions) tally.set(r.rule, (tally.get(r.rule) ?? 0) + r.hits);
    if (redacted.unjudged.length > 0 && options.force !== true) {
      held.push({ input: example.input.slice(0, 120), unjudged: redacted.unjudged });
      continue;
    }
    shareable.push({ ...redacted.example, scope: "shareable" });
  }

  return {
    shareable,
    held,
    redactions: [...tally.entries()].map(([rule, hits]) => ({ rule, hits })).sort((a, b) => b.hits - a.hits),
  };
}

export class ExportRefused extends Error {}

export function exportBundle(
  recipe: TrainingRecipe,
  examples: readonly Example[],
  provenance: { workspace: string; exportedAt?: string },
): Bundle {
  const priv = examples.filter((e) => e.scope !== "shareable");
  if (priv.length > 0) {
    throw new ExportRefused(
      `${count(priv.length, "example")} still marked private. Scope is set deliberately, before export, ` +
        "not inferred at the point of sending.",
    );
  }
  const unverified = examples.filter((e) => e.label !== "verified");
  if (unverified.length > 0) {

    throw new ExportRefused(`${count(unverified.length, "example")} carry no observed outcome to re-check`);
  }

  const unevidenced = examples.filter((e) => e.evidence.length === 0);
  if (unevidenced.length > 0) {
    throw new ExportRefused(
      `${count(unevidenced.length, "example")} labelled verified with no evidence attached. The ` +
        "recipient's whole defence is re-running the check, and there is nothing here to re-run.",
    );
  }
  return {
    recipe,
    examples: [...examples],
    provenance: { workspace: provenance.workspace, exportedAt: provenance.exportedAt ?? new Date().toISOString() },
  };
}

export function describeBundle(bundle: Bundle): string {
  const tools = new Set(bundle.examples.map((e) => e.persona));
  return [
    `${count(bundle.examples.length, "example")} from ${bundle.provenance.workspace}, exported ${bundle.provenance.exportedAt}.`,
    `Recipe ${bundle.recipe.id} on ${bundle.recipe.base.model} (${bundle.recipe.method}).`,
    `Roles: ${[...tools].sort().join(", ") || "none named"}.`,
    "Every example carries its evidence; nothing here is a weight.",
  ].join("\n");
}
