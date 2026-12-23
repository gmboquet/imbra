import { canonicalJsonValue, decodeScientific, parseCanonicalJson, type ArtifactRef, type ScientificCollection, type ScientificCriterion, type ScientificTypes } from "@imbra/client-contracts";
import { sha256 } from "./artifact-transfer.js";

export const ASSESSMENT_SCHEMA = "imbra.science.assessment-collection";
export const ASSESSMENT_PACKAGE_SCHEMA = "imbra.science.assessment-package";
const PROPOSAL_SCHEMA = "imbra.science.assessment-proposal", RECEIPT_SCHEMA = "imbra.science.source-receipt";
const MAX_BYTES = 1024 * 1024;
const same = (a: unknown, b: unknown) => JSON.stringify(canonicalJsonValue(a)) === JSON.stringify(canonicalJsonValue(b));
export const sameAssessmentRef = (a: ArtifactRef, b: ArtifactRef) => same(a, b);
function parse(bytes: Uint8Array): unknown {
  if (bytes.length > MAX_BYTES) throw new Error("Assessment file exceeds 1 MiB.");
  return parseCanonicalJson(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}
function decode<K extends keyof ScientificTypes>(bytes: Uint8Array, kind: K): ScientificTypes[K] { return decodeScientific(parse(bytes), kind); }
export async function verifyAssessmentBytes(ref: ArtifactRef, bytes: Uint8Array): Promise<void> {
  if (bytes.length > MAX_BYTES || bytes.length !== ref.size_bytes || await sha256(bytes) !== ref.content_sha256
    || ref.artifact_id !== `sha256:${ref.content_sha256}` || ref.revision !== 1 || ref.media_type !== "application/json") throw new Error("Assessment source failed its integrity check.");
}
export function criterionValue(body: unknown, criterion: ScientificCriterion): number | boolean {
  const pointer = criterion.source.json_pointer;
  if (!/^(\/.*)?$/.test(pointer) || /~(?![01])/.test(pointer)) throw new Error("Invalid receipt locator.");
  let value = body;
  for (const part of pointer.split("/").slice(1)) {
    const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
    if (Array.isArray(value) && /^(0|[1-9][0-9]*)$/.test(key)) value = value[Number(key)];
    else if (value !== null && typeof value === "object" && !Array.isArray(value) && Object.hasOwn(value, key)) value = (value as Record<string, unknown>)[key];
    else throw new Error("The criterion location is missing from its receipt.");
  }
  if (typeof value !== typeof criterion.value.value || value !== criterion.value.value) throw new Error("Criterion value differs from its source receipt.");
  if (criterion.comparison && (typeof criterion.comparison.threshold !== typeof value || (typeof value === "boolean" && criterion.comparison.operator !== "eq"))) throw new Error("Criterion comparison has incompatible types.");
  return value as number | boolean;
}
export interface VerifiedAssessments { collection: ScientificCollection; sources: ReadonlyMap<string, Uint8Array> }

async function verifyCollection(collection: ScientificCollection, load: (ref: ArtifactRef) => Promise<Uint8Array>): Promise<VerifiedAssessments> {
  const sourceRef = collection.source_collection;
  if (sourceRef.schema_id !== PROPOSAL_SCHEMA || sourceRef.schema_version !== "2.0.0") throw new Error("Unsupported producer assessment version.");
  const refs = [sourceRef, ...collection.assessments.map(item => {
    const ref = item.source_receipt.artifact_ref;
    if (!ref || ref.content_sha256 !== item.source_receipt.sha256 || ref.schema_id !== RECEIPT_SCHEMA || ref.schema_version !== "1.0.0") throw new Error("Assessment is missing its exact receipt reference.");
    return ref;
  })];
  const sources = new Map<string, Uint8Array>();
  // Deduplicate reads while checking that duplicate digests never change metadata.
  const unique = new Map<string, ArtifactRef>();
  for (const ref of refs) {
    const previous = unique.get(ref.content_sha256);
    if (previous && !same(previous, ref)) throw new Error("Conflicting receipt identity.");
    unique.set(ref.content_sha256, ref);
  }
  await Promise.all([...unique.values()].map(async ref => { const raw = await load(ref); await verifyAssessmentBytes(ref, raw); sources.set(ref.content_sha256, raw); }));
  const proposal = decode(sources.get(sourceRef.content_sha256)!, "proposal");
  if (proposal.assessments.some(a => a.source_receipt.artifact_ref !== null)) throw new Error("The producer assigned an unsupported platform reference.");
  const expected = proposal.assessments.map(a => ({ ...a, source_receipt: { ...a.source_receipt, artifact_ref: unique.get(a.source_receipt.sha256) ?? null } }));
  if (!same(expected, collection.assessments) || !same(proposal.lineage, collection.lineage)) throw new Error("Published assessments differ from the original producer record.");
  const records = new Map(collection.assessments.map(a => [a.id, a]));
  if (records.size !== collection.assessments.length) throw new Error("Duplicate assessment identities.");
  for (const item of records.values()) {
    const criteria = new Set(item.criteria.map(c => c.id)), ids = item.numerical_assessment.criterion_ids;
    if (criteria.size !== item.criteria.length || ids.length !== criteria.size || new Set(ids).size !== ids.length || ids.some(id => !criteria.has(id))) throw new Error("Criterion references are incomplete or duplicated.");
    if (item.predictive_assessment.verdict === "pending" && !item.predictive_assessment.scheduled) throw new Error("Pending predictive evaluation has no recorded schedule.");
    const body = parse(sources.get(item.source_receipt.sha256)!);
    for (const c of item.criteria) {
      if (c.source.receipt_sha256 !== item.source_receipt.sha256) throw new Error("Criterion points to a different receipt.");
      criterionValue(body, c);
    }
  }
  const parents = new Map<string, string>();
  for (const edge of collection.lineage) {
    if (records.get(edge.result)?.source_receipt.sha256 !== edge.result_receipt_sha256 || records.get(edge.predecessor)?.source_receipt.sha256 !== edge.predecessor_receipt_sha256 || parents.has(edge.result)) throw new Error("Lineage has a missing or conflicting receipt.");
    parents.set(edge.result, edge.predecessor);
  }
  for (const child of parents.keys()) {
    let current = child; const visited = new Set<string>();
    while (parents.has(current)) { if (visited.has(current)) throw new Error("Assessment lineage contains a cycle."); visited.add(current); current = parents.get(current)!; }
  }
  return { collection, sources };
}

export async function readAssessmentPackage(bytes: Uint8Array): Promise<VerifiedAssessments> {
  const pkg = decode(bytes, "package"), blocks = [pkg.collection, ...pkg.sources], sources = new Map<string, { ref: ArtifactRef; bytes: Uint8Array }>();
  for (const block of blocks) {
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(block.content_base64)) throw new Error("Invalid artifact encoding.");
    const raw = Uint8Array.from(atob(block.content_base64), c => c.charCodeAt(0));
    await verifyAssessmentBytes(block.artifact, raw);
    if (sources.has(block.artifact.content_sha256)) throw new Error("Duplicate artifact block.");
    sources.set(block.artifact.content_sha256, { ref: block.artifact, bytes: raw });
  }
  if (pkg.collection.artifact.schema_id !== ASSESSMENT_SCHEMA || pkg.collection.artifact.schema_version !== "1.0.0") throw new Error("Unsupported assessment collection.");
  const collection = decode(sources.get(pkg.collection.artifact.content_sha256)!.bytes, "collection");
  if (collection.binding !== null) throw new Error("Portable assessment packages must remain explicitly unbound.");
  const verified = await verifyCollection(collection, async ref => {
    const item = sources.get(ref.content_sha256);
    if (!item || !same(ref, item.ref)) throw new Error("The package is missing the exact source artifact.");
    return item.bytes;
  });
  if (verified.sources.size + 1 !== sources.size) throw new Error("The package contains unrelated artifacts.");
  return verified;
}

export async function readProjectAssessments(bytes: Uint8Array, project: string, task: string, load: (ref: ArtifactRef) => Promise<Uint8Array>): Promise<VerifiedAssessments> {
  const collection = decode(bytes, "collection");
  if (!collection.binding || collection.binding.project !== project || collection.binding.task !== task) throw new Error("Assessment import is not bound to this project result.");
  return verifyCollection(collection, load);
}
