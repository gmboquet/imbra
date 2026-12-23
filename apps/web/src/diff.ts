export type DiffKind = "context" | "added" | "removed" | "fold";

export interface DiffLine {
  kind: DiffKind;
  text: string;
  oldLine: number | null;
  newLine: number | null;
  omitted?: number;
}

export interface DiffLimits {
  maxInputBytes: number;
  maxLines: number;
  maxOutputLines: number;
  contextLines: number;
  maxMilliseconds: number;
}

export interface DiffOptions extends Partial<DiffLimits> {
  signal?: AbortSignal;
}

export interface DiffResult {
  lines: DiffLine[];
  truncated: boolean;
  inputBytes: number;
}

const DEFAULT_LIMITS: DiffLimits = {
  maxInputBytes: 512 * 1024,
  maxLines: 20_000,
  maxOutputLines: 2_000,
  contextLines: 3,
  maxMilliseconds: 250,
};

export class DiffLimitError extends Error {}
export class DiffCancelledError extends Error {}

/** A bounded deterministic line delta.
 *
 * The changed middle is intentionally represented as removals followed by
 * additions. This avoids the legacy unbounded O(n*m) edit matrix while
 * retaining exact content and line identities for review.
 */
export function boundedLineDiff(
  before: string,
  after: string,
  options: DiffOptions = {},
): DiffResult {
  const { signal, ...limits } = options;
  const policy = { ...DEFAULT_LIMITS, ...limits };
  if (
    policy.maxInputBytes <= 0 ||
    policy.maxLines <= 0 ||
    policy.maxOutputLines <= 0 ||
    policy.contextLines < 0 ||
    policy.maxMilliseconds <= 0
  ) {
    throw new DiffLimitError(
      "diff limits and deadline must be positive and context must be non-negative",
    );
  }
  const started = performance.now();
  let checks = 0;
  const checkBudget = () => {
    checks += 1;
    if ((checks & 255) !== 0) return;
    if (signal?.aborted) throw new DiffCancelledError("diff was cancelled");
    if (performance.now() - started > policy.maxMilliseconds) {
      throw new DiffLimitError(`diff exceeded ${policy.maxMilliseconds} milliseconds`);
    }
  };
  if (signal?.aborted) throw new DiffCancelledError("diff was cancelled");
  const encoder = new TextEncoder();
  const inputBytes = encoder.encode(before).byteLength + encoder.encode(after).byteLength;
  if (inputBytes > policy.maxInputBytes) {
    throw new DiffLimitError(`diff input exceeds ${policy.maxInputBytes} bytes`);
  }
  const left = before.split("\n");
  const right = after.split("\n");
  if (left.length > policy.maxLines || right.length > policy.maxLines) {
    throw new DiffLimitError(`diff input exceeds ${policy.maxLines} lines`);
  }

  let prefix = 0;
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) {
    checkBudget();
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < left.length - prefix &&
    suffix < right.length - prefix &&
    left[left.length - 1 - suffix] === right[right.length - 1 - suffix]
  ) {
    checkBudget();
    suffix += 1;
  }

  const output: DiffLine[] = [];
  const leadingStart = Math.max(0, prefix - policy.contextLines);
  if (leadingStart > 0) {
    output.push({ kind: "fold", text: "", oldLine: null, newLine: null, omitted: leadingStart });
  }
  for (let index = leadingStart; index < prefix; index += 1) {
    checkBudget();
    output.push({
      kind: "context",
      text: left[index] ?? "",
      oldLine: index + 1,
      newLine: index + 1,
    });
  }
  for (let index = prefix; index < left.length - suffix; index += 1) {
    checkBudget();
    output.push({
      kind: "removed",
      text: left[index] ?? "",
      oldLine: index + 1,
      newLine: null,
    });
  }
  for (let index = prefix; index < right.length - suffix; index += 1) {
    checkBudget();
    output.push({
      kind: "added",
      text: right[index] ?? "",
      oldLine: null,
      newLine: index + 1,
    });
  }
  const trailing = Math.min(suffix, policy.contextLines);
  for (let offset = trailing; offset > 0; offset -= 1) {
    checkBudget();
    const leftIndex = left.length - offset;
    const rightIndex = right.length - offset;
    output.push({
      kind: "context",
      text: left[leftIndex] ?? "",
      oldLine: leftIndex + 1,
      newLine: rightIndex + 1,
    });
  }
  if (suffix > trailing) {
    output.push({
      kind: "fold",
      text: "",
      oldLine: null,
      newLine: null,
      omitted: suffix - trailing,
    });
  }

  const truncated = output.length > policy.maxOutputLines;
  const lines = truncated
    ? [
        ...output.slice(0, Math.max(0, policy.maxOutputLines - 1)),
        {
          kind: "fold" as const,
          text: "",
          oldLine: null,
          newLine: null,
          omitted: output.length - policy.maxOutputLines + 1,
        },
      ]
    : output;
  return { lines, truncated, inputBytes };
}
