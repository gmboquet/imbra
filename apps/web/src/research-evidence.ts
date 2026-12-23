/** Presentation contract for the optional, versioned runtime evidence.brief payload. */
export interface ResearchEvidence {
  version: 1;
  sources: Array<{ id: string; label: string; sha256: string; bytes: number; omitted: number }>;
  facts: Array<{ id: string; source: string; pointer: string; value: string | number | boolean | null; kind: "value" | "limit" | "check"; attention: boolean }>;
  calculations: Array<{ id: string; label: string; expression: string; result: number; inputs: Array<{ source: string; pointer: string; value: number }>; scope: string }>;
  gaps: string[];
  scope: string;
  highlights?: string[];
}
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max = 2500): v is string => typeof v === "string" && v.length <= max;
const number = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
export function readResearchEvidence(value: unknown): ResearchEvidence | null {
  if (!obj(value) || value.version !== 1 || !str(value.scope) || !Array.isArray(value.sources) || value.sources.length > 12 ||
      !Array.isArray(value.facts) || value.facts.length > 840 || !Array.isArray(value.calculations) || value.calculations.length > 24 ||
      !Array.isArray(value.gaps) || value.gaps.length > 32 || !value.gaps.every(g => str(g))) return null;
  if (!value.sources.every(s => obj(s) && str(s.id, 10) && /^S\d+$/.test(s.id) && str(s.label) && str(s.sha256, 64) && /^[a-f0-9]{64}$/.test(s.sha256) && number(s.bytes) && s.bytes >= 0 && number(s.omitted) && s.omitted >= 0)) return null;
  const sources = new Set(value.sources.map(s => s.id));
  if (sources.size !== value.sources.length) return null;
  if (!value.facts.every(f => obj(f) && str(f.id, 10) && /^E\d+$/.test(f.id) && sources.has(f.source) && str(f.pointer, 1200) &&
    (f.pointer === "" || f.pointer.startsWith("/")) && (f.value === null || str(f.value, 2000) || number(f.value) || typeof f.value === "boolean") &&
    ["value", "limit", "check"].includes(String(f.kind)) && typeof f.attention === "boolean")) return null;
  if (!value.calculations.every(c => obj(c) && str(c.id, 10) && /^C\d+$/.test(c.id) && str(c.label) && str(c.expression) && number(c.result) && str(c.scope) &&
    Array.isArray(c.inputs) && c.inputs.length === 2 && c.inputs.every(i => obj(i) && sources.has(i.source) && str(i.pointer, 1200) && number(i.value)))) return null;
  if (new Set(value.facts.map(f => f.id)).size !== value.facts.length || new Set(value.calculations.map(c => c.id)).size !== value.calculations.length) return null;
  const calculationIds = new Set(value.calculations.map(c => c.id));
  if (value.highlights !== undefined && (!Array.isArray(value.highlights) || value.highlights.length > 2 ||
    !value.highlights.every(id => calculationIds.has(id)))) return null;
  return structuredClone(value) as unknown as ResearchEvidence;
}

export function evidenceReviewDraft(brief: ResearchEvidence): string {
  const concerns = brief.facts.filter(f => f.attention).map(f => `[${f.id}] ${f.pointer} = ${JSON.stringify(f.value)}`).slice(0, 8);
  return `Review the unresolved questions in this evidence brief. Use the same source versions below and state if any are unavailable. Separate source reports, arithmetic, image interpretations and hypotheses. Prioritize the next checks that could change our conclusion; do not treat a completed run as validation.\n\n${concerns.join("\n")}\n\nSources:\n${brief.sources.map(s => `${s.label} · sha256:${s.sha256}`).join("\n")}`;
}
