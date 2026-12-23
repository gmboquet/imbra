import { canonicalJsonValue } from "./canonical.js";
import { ContractDecodeError } from "./decode.js";
import { validate } from "./schema-validation.js";
import { CLAIM_TIME_SCHEMA } from "./claim-time-schema.js";

/**
 * When a claim was true, as distinct from when it was written down.
 *
 * The store is bi-temporal and has been for some time, and the daemon has been sending these seven
 * fields on every claim the whole while. None of them were in any contract: not the schema, not
 * these bindings, not the Swift ones. The web client read them through a cast and every other
 * client could not see them at all — an iOS timeline built against the contract would draw every
 * claim at the moment it was recorded, which for an imported transcript is years wrong and looks
 * like a correct answer.
 *
 * Valid time is the claim's own: "the survey ran in March 2024". Recorded time is the store's:
 * "we learned this on Tuesday". Conflating them is the standard bi-temporal failure and it is
 * silent, because both are plausible dates.
 */

/** Where the date came from, weakest last. */
export type ClaimTimeBasis = "stated" | "named" | "filed" | "none";

export interface ClaimTime {
  /**
   * ISO instants bounding when the statement held. Either side may be open.
   *
   * `valid_to: null` means nothing bounds it on that side — not "still true today". A store cannot
   * tell those apart and should not pretend to.
   */
  valid_from: string | null;
  valid_to: string | null;
  /**
   * How the date was arrived at. `stated` is written in the text, `named` is from a filename,
   * `filed` is a filesystem timestamp, `none` is that nobody could tell.
   *
   * `none` is not a failure and must not render as one: it is the honest answer for a claim with
   * no date in it, and is different from a date that was looked for and disagreed with itself.
   */
  valid_basis: ClaimTimeBasis;
  /** The exact text the date was read out of, so a reader can check rather than trust. */
  valid_evidence: string | null;
  /**
   * True when several dates were found and they disagree.
   *
   * The interval then spans them, which is honest, and this flag is what stops that span being read
   * as a precise claim about a period.
   */
  valid_ambiguous: boolean;
  /** 0 to 1. Low means thin evidence, wide evidence, or sources that argued. Null means unscored. */
  valid_confidence: number | null;
  /** Said in words, including what disagreed — the part a basis label cannot carry. */
  valid_because: string | null;
}

/**
 * Read the bi-temporal fields off a claim, or say the claim has none.
 *
 * Returns `null` rather than a zero-valued `ClaimTime` when the fields are absent, because a claim
 * from an older daemon that never computed a valid time is not the same as one whose valid time was
 * computed and came back empty. The first has not been looked at; the second has.
 */
export function claimTimeOf(value: unknown): ClaimTime | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (!("valid_basis" in row)) return null;
  try {
    return strictly(row);
  } catch (error) {
    /*
     * A malformed date costs its own claim, never the list.
     *
     * `decodeClaimTime` is strict because a contract that accepts a backwards interval is not a
     * contract. But this is the reader a rendering path uses, and one corrupt row throwing there
     * takes out the whole pane -- which reads to somebody as "the store is empty", the single most
     * misleading thing this codebase can display.
     *
     * So the claim keeps its place with no usable date and carries the reason, rather than
     * vanishing or silently reading as undated. `none` with a `because` is distinguishable from a
     * genuine undated claim, whose `because` is null.
     */
    return {
      valid_from: null, valid_to: null, valid_basis: "none", valid_evidence: null,
      valid_ambiguous: false, valid_confidence: null,
      valid_because: `This claim's date could not be read: ${error instanceof Error ? error.message : "no reason given"}`,
    };
  }
}

function strictly(row: Record<string, unknown>): ClaimTime {
  return decodeClaimTime({
    valid_from: row["valid_from"] ?? null,
    valid_to: row["valid_to"] ?? null,
    valid_basis: row["valid_basis"],
    valid_evidence: row["valid_evidence"] ?? null,
    valid_ambiguous: row["valid_ambiguous"] ?? false,
    valid_confidence: row["valid_confidence"] ?? null,
    valid_because: row["valid_because"] ?? null,
  });
}

/** Decode structure only. Whether the date is *right* is a question for the evidence it names. */
export function decodeClaimTime(value: unknown): ClaimTime {
  const normalized = canonicalJsonValue(value, "claim time");
  const errors = validate(normalized, {
    schemaFile: "claim-time.schema.json",
    pointer: "#/$defs/claim_time",
    store: {
      load: (filename: string) => {
        if (filename !== "claim-time.schema.json") throw new ContractDecodeError("Unsupported claim time schema reference");
        return CLAIM_TIME_SCHEMA;
      },
    },
  });
  if (errors.length) throw new ContractDecodeError(errors.slice(0, 5).join("; "));
  const time = normalized as unknown as ClaimTime;
  /*
   * An interval that runs backwards is not a wide interval, it is a broken one.
   *
   * The schema cannot express this and a renderer given `from > to` draws a bar of negative width,
   * which in practice means it draws nothing and the claim silently leaves the timeline.
   */
  if (time.valid_from !== null && time.valid_to !== null && time.valid_from > time.valid_to) {
    throw new ContractDecodeError("valid_from is after valid_to");
  }
  return time;
}
