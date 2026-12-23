const finite = (value: number, label: string): number => {
  if (!Number.isFinite(value)) throw new TypeError(`${label} must be finite`);
  return value;
};

export function formatBytes(size: number | null | undefined): string {
  if (size === null || size === undefined) return "Unknown size";
  finite(size, "size");
  if (size < 0) throw new RangeError("size must be non-negative");
  if (size < 1024) return `${size} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = size / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

export function formatDuration(seconds: number): string {
  finite(seconds, "seconds");
  if (seconds < 0) throw new RangeError("seconds must be non-negative");
  if (seconds < 1) return `${Math.round(seconds * 1000)} ms`;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)} s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.round(seconds % 60);
  return `${minutes}m ${remainder}s`;
}

export function formatCost(value: number, currency = "USD"): string {
  finite(value, "cost");
  if (value < 0) throw new RangeError("cost must be non-negative");
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    currencyDisplay: "code",
    maximumFractionDigits: value < 1 ? 4 : 2,
  }).format(value);
}

export function formatInteger(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("integer must be a non-negative safe integer");
  }
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(value);
}

export function truncateMiddle(value: string, maxCharacters: number): string {
  if (!Number.isSafeInteger(maxCharacters) || maxCharacters < 5) {
    throw new RangeError("maxCharacters must be a safe integer of at least 5");
  }
  if (value.length <= maxCharacters) return value;
  const retained = maxCharacters - 1;
  const left = Math.ceil(retained / 2);
  const right = Math.floor(retained / 2);
  return `${value.slice(0, left)}…${value.slice(value.length - right)}`;
}


/**
 * "1 message" / "2 messages", rather than "1 message(s)".
 *
 * A parenthesised plural is the writer telling the reader to do the grammar themselves, and this app
 * managed two of them in six words: "1 file(s) read into 1 passage(s)." It lived privately in the
 * messenger view while four other surfaces went on writing "(s)" by hand, which is how a rule that is
 * already agreed comes to be applied in one place.
 */
export function count(n: number, singular: string, plural = `${singular}s`): string {
  return `${n} ${n === 1 ? singular : plural}`;
}
