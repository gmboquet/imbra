/**
 * Where a tool came from, when a model wrote it.
 *
 * The release gate says a substantive analysis tool must be authored in an actual model call,
 * independently qualified, registered, and used in the run — and that "merely asking a model to
 * describe code does not satisfy" it. Everything in that sentence is a claim about provenance, and
 * provenance that nobody can open is indistinguishable from a claim.
 *
 * The client had nowhere for it to land. `capability_id` appears in `decomposition.ts` as a string
 * read for a label; there is no registry view, no authoring surface, and no way to get from a number
 * in a result to the software that produced it. So this is the record, and the rule it follows is
 * that **every field is either evidence or an admission that there is none**.
 *
 * The distinctions that must not collapse:
 *
 * | | means |
 * |---|---|
 * | `author: null` | nobody recorded who wrote it — not "a person wrote it" |
 * | `tests: []` | it was checked for tests and has none |
 * | `tests: null` | nobody looked |
 * | `independent: false` | the tests were written against the implementation, so agreement proves little |
 *
 * That last one carries most of the weight. A model writing its own tests and passing them is a
 * consistency check, not a qualification, and a record that showed a green tick either way would be
 * worse than no record — it would make an unqualified tool look qualified.
 */

import { t as tt } from "./i18n.js";
export class CapabilityRecordError extends Error {}

/** A model call that produced source. Kept whole because the receipt is the evidence. */
export interface AuthorCall {
  /** The model as the provider reported it, never as the caller asked for it. */
  model: string;
  /** The provider's own request identifier, so the call can be found in their records. */
  requestID: string | null;
  /** When the call was made; null when the record carries no time for it. */
  at: string | null;
  /** Reported token usage, when the provider returned it. */
  usage: { input: number; output: number } | null;
}

export interface QualificationTest {
  name: string;
  /**
   * `unrecorded` when the record lists a test without an outcome anyone can read. Such a test was
   * dropped, so a record whose only other entries passed read "Authored, reviewed, independently tested
   * and used" over a test nobody knows the result of.
   */
  outcome: "passed" | "failed" | "errored" | "skipped" | "unrecorded";
  /**
   * Whether the expected answer was fixed before and apart from the implementation.
   *
   * A test whose expectation was read off the code it tests proves the code is self-consistent. The
   * plan requires expected answers fixed independently, and this is the field that records whether
   * that actually happened for each one.
   */
  independent: boolean;
  because: string | null;
}

export interface CapabilityRecord {
  capabilityID: string;
  label: string;
  /** Why this was needed, in the words of whoever decided it was. */
  need: string;
  /** The model call that wrote it, or null when nothing recorded an author. */
  author: AuthorCall | null;
  /** Whether a human reviewed the source, and what changed. Null means nobody recorded a review. */
  /** `changed` is null when the review does not say — which is not "no changes". */
  review: { reviewer: string; changed: number | null; at: string } | null;
  /** Tests run against it. Null means nobody looked; empty means it was checked and has none. */
  tests: readonly QualificationTest[] | null;
  /**
   * Runs of this capability in the case, so the record connects to a result. Null when the record does
   * not say, which is not the same as a capability nobody ran: an omitted list read "It has not been
   * run in this case".
   */
  usedBy: readonly string[] | null;
  /** The source hash, so what is registered can be compared against what was reviewed. */
  sourceSHA256: string | null;
  registeredAt: string | null;
}

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

function readAuthor(raw: unknown): AuthorCall | null {
  if (!object(raw)) return null;
  // The model the provider *reported*. A record that echoed the requested name would say "base" for a
  // call that silently fell back to something else, which is the one thing this field exists to catch.
  if (typeof raw["model"] !== "string" || raw["model"] === "") return null;
  // A model and no time is an author whose call is not dated, not no author: requiring `at` turned a
  // recorded model into "No author is recorded".
  const usage = object(raw["usage"])
    && typeof raw["usage"]["input"] === "number"
    && typeof raw["usage"]["output"] === "number"
      ? { input: raw["usage"]["input"], output: raw["usage"]["output"] }
      : null;
  return {
    model: raw["model"],
    requestID: typeof raw["requestID"] === "string" ? raw["requestID"] : null,
    at: typeof raw["at"] === "string" && raw["at"] !== "" ? raw["at"] : null,
    usage,
  };
}

function readTests(raw: unknown): QualificationTest[] | null {
  // Absent means nobody looked. An empty array means somebody looked and found none. These reach the
  // reader as different sentences, so they must survive parsing as different values.
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) return null;
  return raw.map((t): QualificationTest => {
    // Kept, all of them. Every entry is a test somebody listed, and one that cannot be read is a test
    // whose result nobody knows — counted against the gate, never quietly left out of it.
    if (!object(t)) return { name: "an entry that is not a test", outcome: "unrecorded", independent: false, because: null };
    const outcome = t["outcome"];
    return {
      name: typeof t["name"] === "string" && t["name"] !== "" ? t["name"] : "a test with no name",
      outcome: outcome === "passed" || outcome === "failed" || outcome === "errored" || outcome === "skipped" ? outcome : "unrecorded",
      // Defaults to false. An unstated independence is not an established one, and defaulting the
      // other way would let a record acquire credibility by omission.
      independent: t["independent"] === true,
      because: typeof t["because"] === "string" ? t["because"] : null,
    };
  });
}

export function readCapabilityRecords(raw: unknown): CapabilityRecord[] {
  if (!object(raw) || !Array.isArray(raw["capabilities"])) return [];
  return raw["capabilities"].flatMap((c): CapabilityRecord[] => {
    if (!object(c) || typeof c["label"] !== "string" || c["label"] === "") return [];
    if (typeof c["need"] !== "string" || c["need"] === "") return [];
    const sha = c["sourceSHA256"];
    return [{
      capabilityID: String(c["capabilityID"] ?? c["label"]),
      label: c["label"],
      need: c["need"],
      author: readAuthor(c["author"]),
      review: object(c["review"]) && typeof c["review"]["reviewer"] === "string"
        ? {
            reviewer: c["review"]["reviewer"],
            // Not 0: an omitted count read "Reviewed by morgan with no changes", which claims the review
            // found nothing to change when all that is known is that nobody recorded the count.
            changed: Number.isInteger(c["review"]["changed"]) ? (c["review"]["changed"] as number) : null,
            at: String(c["review"]["at"] ?? ""),
          }
        : null,
      tests: readTests(c["tests"]),
      usedBy: Array.isArray(c["usedBy"]) ? strings(c["usedBy"]) : null,
      sourceSHA256: typeof sha === "string" && /^[a-f0-9]{64}$/.test(sha) ? sha : null,
      registeredAt: typeof c["registeredAt"] === "string" ? c["registeredAt"] : null,
    }];
  });
}

/**
 * A local completeness checklist over recorded provenance, not the platform release gate.
 * Only the producer can qualify a capability or publish an admission/promotion receipt.
 *
 * Not a badge. A single "qualified" tick would collapse the five separate things the gate asks for
 * into one word, and the interesting state is almost always partial — authored but unreviewed,
 * reviewed but with tests that were not independent, qualified but never actually used in the case.
 * Each of those is a different piece of work and the record should name which one is outstanding.
 */
export interface GateStatus {
  readonly scope: "local-checklist";
  readonly qualifiesCapability: false;
  /** Every local checklist requirement present; never a qualification decision. */
  met: boolean;
  /** What is outstanding, one requirement per sentence, in the order the plan states them. */
  outstanding: readonly string[];
  /** What is established, so the record is not only a list of complaints. */
  established: readonly string[];
}

export function gateStatus(record: CapabilityRecord): GateStatus {
  const outstanding: string[] = [];
  const established: string[] = [];

  if (record.author === null) {
    outstanding.push("No author is recorded. The gate asks for a tool written in an actual model call, and nothing here says one happened.");
  } else {
    established.push(
      `Written by ${record.author.model}` +
      `${record.author.requestID ? ` in call ${record.author.requestID}` : ", though no request identifier was kept"}` +
      `${record.author.at === null ? "" : ` on ${record.author.at}`}.`,
    );
    if (record.author.at === null) {
      outstanding.push("The author call carries no time, so it cannot be placed before or after the review.");
    }
    if (record.author.requestID === null) {
      outstanding.push("The author call has no request identifier, so it cannot be found in the provider's records.");
    }
  }

  if (record.review === null) {
    outstanding.push("Nobody is recorded as having reviewed the source.");
  } else {
    established.push(
      `Reviewed by ${record.review.reviewer}` +
      `${record.review.changed === null ? ", with no record of what changed"
        : record.review.changed > 0 ? `, who changed ${record.review.changed} lines` : " with no changes"}.`,
    );
  }

  if (record.tests === null) {
    outstanding.push("No test results are recorded. That is not the same as a tool with no tests; nobody looked.");
  } else if (record.tests.length === 0) {
    outstanding.push("It was checked for tests and has none.");
  } else {
    const failed = record.tests.filter((t) => t.outcome === "failed" || t.outcome === "errored");
    const unrecorded = record.tests.filter((t) => t.outcome === "unrecorded");
    const independent = record.tests.filter((t) => t.independent);
    if (failed.length > 0) {
      outstanding.push(`${failed.length} of ${record.tests.length} tests did not pass: ${failed.map((t) => t.name).join(", ")}.`);
    }
    if (unrecorded.length > 0) {
      outstanding.push(
        `${unrecorded.length} of ${record.tests.length} tests have no recorded outcome: ${unrecorded.map((t) => t.name).join(", ")}.`,
      );
    }
    if (independent.length === 0) {
      /*
       * The distinction the whole gate turns on. A model writing its own tests and passing them shows
       * the code is self-consistent; the plan requires expected answers fixed independently of the
       * generated implementation, and without that the green ticks mean very little.
       */
      outstanding.push(
        `None of the ${record.tests.length} tests had its expected answer fixed independently of the ` +
        `implementation, so passing them shows self-consistency rather than correctness.`,
      );
    } else {
      established.push(
        `${independent.length} of ${record.tests.length} tests had expectations fixed independently of the code.`,
      );
    }
  }

  if (record.usedBy === null) {
    outstanding.push("Nothing records whether it has been run in this case.");
  } else if (record.usedBy.length === 0) {
    outstanding.push("It has not been run in this case, so no result depends on it.");
  } else {
    established.push(`Used by ${record.usedBy.length} ${record.usedBy.length === 1 ? "run" : "runs"} in this case.`);
  }

  if (record.sourceSHA256 === null) {
    outstanding.push("No source digest was kept, so what is registered cannot be compared with what was reviewed.");
  }

  return { scope: "local-checklist", qualifiesCapability: false, met: outstanding.length === 0, outstanding, established };
}

/** A one-line summary for a list, honest about the partial states. */
export function summarise(record: CapabilityRecord): string {
  const status = gateStatus(record);
  if (status.met) return tt("app.authoredReviewedIndependentlyTestedAnd");
  if (record.author === null) return tt("app.noRecordedAuthor");
  const tests = record.tests;
  if (tests === null) return tt("app.writtenByNotQualifiedHere", { model: record.author.model });
  const independent = tests.filter((t) => t.independent).length;
  const passed = tests.filter((t) => t.outcome === "passed").length;
  return (
    tt("app.writtenByTestsPassed", { model: record.author.model, passed, length: tests.length }) +
    tt("app.independentlySet", { independent, value: record.usedBy === null ? tt("app.useNotRecorded") : record.usedBy.length === 0 ? tt("app.unused") : "" })
  );
}
