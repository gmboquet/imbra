/** Fold over large datasets to avoid exceeding the argument limit of Math.min and Math.max. */

export interface Span {
  low: number;
  high: number;
}

/**
 * The lowest and highest of `values`, or `null` when there are none.
 *
 * Non-finite values are skipped: an `Infinity` in a reading set makes every other value a flat line
 * against it, which reads as a log that recorded nothing rather than as one bad sample.
 */
export function spanOf(values: Iterable<number>): Span | null {
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  let seen = false;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    if (value < low) low = value;
    if (value > high) high = value;
    seen = true;
  }
  return seen ? { low, high } : null;
}

/**
 * The largest absolute value in `values`, or `null` when there are none.
 *
 * The scale a seismic section is drawn against. `null` rather than 0, because a section of all zeros
 * and a section with no samples are different things and dividing by either is the same mistake.
 */
export function peakOf(values: Iterable<number>): number | null {
  let peak = 0;
  let seen = false;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    const size = Math.abs(value);
    if (size > peak) peak = size;
    seen = true;
  }
  return seen ? peak : null;
}

/** The largest of `values`, or `null` when there are none. For lengths and counts. */
export function largestOf(values: Iterable<number>): number | null {
  const span = spanOf(values);
  return span === null ? null : span.high;
}
