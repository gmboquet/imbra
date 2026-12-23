export class DerivationError extends Error {}

export interface Input {

  ref: string;

  digest: string | null;

  as?: string;
}

export interface Derivation {

  outputRef: string;

  outputDigest: string | null;

  operator: string;

  operatorVersion: string | null;
  inputs: Input[];

  parameters: Record<string, unknown>;

  environment: Record<string, string>;
  at: string | null;
}

export interface Reproducibility {
  yes: boolean;

  missing: string[];
  because: string;
}

export function reproducible(derivation: Derivation): Reproducibility {
  const missing: string[] = [];
  if (derivation.operator.trim() === "") missing.push("the operator is not named");
  if (derivation.operatorVersion === null) missing.push(`no version is recorded for ${derivation.operator || "the operator"}`);
  const unhashed = derivation.inputs.filter((i) => i.digest === null);
  for (const input of unhashed) missing.push(`${input.ref} was consumed without a digest`);
  if (derivation.outputDigest === null) missing.push("the output was not hashed, so a re-run cannot be compared with it");
  if (derivation.inputs.length === 0) {

    missing.push("no inputs are recorded, so either this consumed nothing or nothing was written down");
  }
  return {
    yes: missing.length === 0,
    missing,
    because: missing.length === 0
      ? `${derivation.operator} ${derivation.operatorVersion} over ${derivation.inputs.length} hashed input${derivation.inputs.length === 1 ? "" : "s"}; the output digest lets a re-run be checked against it.`
      : `Cannot be reproduced: ${missing.join("; ")}.`,
  };
}

export interface Scope {

  requested: string[];

  roots: string[];

  affected: string[];

  unrecorded: string[];

  untouched: string[];

  stale: string[];
  says: string;
}

export function scopeOf(derivations: readonly Derivation[], requested: readonly string[]): Scope {
  const byOutput = new Map(derivations.map((d) => [d.outputRef, d]));
  const consumers = new Map<string, string[]>();
  for (const derivation of derivations) {
    for (const input of derivation.inputs) {
      consumers.set(input.ref, [...(consumers.get(input.ref) ?? []), derivation.outputRef]);
    }
  }

  const affected = new Set<string>();
  const queue = [...requested];
  while (queue.length > 0) {
    const ref = queue.shift()!;
    if (affected.has(ref)) continue;
    affected.add(ref);
    for (const downstream of consumers.get(ref) ?? []) {
      if (!affected.has(downstream)) queue.push(downstream);
    }
  }

  const roots = [...requested].filter((ref) => !byOutput.has(ref));
  const mustFollow = [...affected].filter((ref) => !roots.includes(ref));

  const stale = mustFollow.filter((ref) => !reproducible(byOutput.get(ref)!).yes);

  const unrecorded = roots.filter((ref) => !consumers.has(ref));

  const untouched = derivations.map((d) => d.outputRef).filter((ref) => !affected.has(ref));
  const recomputable = mustFollow.filter((ref) => !stale.includes(ref));

  const source = roots.length === 0 ? ""
    : roots.length === requested.length
      ? `What changed ${roots.length === 1 ? "is a source and is re-read" : "are sources and are re-read"} rather than recomputed; `
      : `${roots.length} of what changed ${roots.length === 1 ? "is a source" : "are sources"}, re-read rather than recomputed; `;
  const silence = unrecorded.length === 0 ? "" :
    ` ${unrecorded.length === 1 ? "One of them appears nowhere in the record" : `${unrecorded.length} of them appear nowhere in the record`}, ` +
    "so nothing here can say whether anything depends on " + (unrecorded.length === 1 ? "it" : "them") + ".";

  return {
    requested: [...requested],
    roots: roots.sort(),
    unrecorded: unrecorded.sort(),
    affected: mustFollow.sort(),
    untouched: untouched.sort(),
    stale: stale.sort(),
    says:
      `Changing ${requested.length} thing${requested.length === 1 ? "" : "s"} reaches ${mustFollow.length} result${mustFollow.length === 1 ? "" : "s"}. ` + source +
      `${recomputable.length} can be recomputed; ${untouched.length} ${untouched.length === 1 ? "is" : "are"} outside the boundary and stay${untouched.length === 1 ? "s" : ""} as ${untouched.length === 1 ? "it is" : "they are"}` +
      `${stale.length === 0 ? "." : `; ${stale.length} depend${stale.length === 1 ? "s" : ""} on the change and cannot be recomputed, so ${stale.length === 1 ? "it will disagree" : "they will disagree"} with it until somebody decides what to do about ${stale.length === 1 ? "it" : "them"}.`}` + silence,
  };
}

export function boundaryHolds(scope: Scope): { yes: boolean; because: string } {
  if (scope.stale.length === 0) {
    if (scope.unrecorded.length > 0) {

      return {
        yes: false,
        because:
          `${scope.unrecorded.join(", ")} ${scope.unrecorded.length === 1 ? "appears" : "appear"} nowhere in this workspace's ` +
          "derivation record, so whether anything depends on " + (scope.unrecorded.length === 1 ? "it" : "them") +
          " is unknown rather than known to be nothing.",
      };
    }
    return {
      yes: true,
      because: scope.affected.length === 0
        ? "Nothing here depends on what changed, so there is nothing to recalculate."
        : `${scope.affected.length} result${scope.affected.length === 1 ? "" : "s"} depend on this and can all be recomputed, so the boundary holds.`,
    };
  }
  return {
    yes: false,
    because:
      `${scope.stale.length} result${scope.stale.length === 1 ? "" : "s"} depend on this and cannot be recomputed ` +
      `(${scope.stale.slice(0, 3).join(", ")}${scope.stale.length > 3 ? ", and others" : ""}). ` +
      "Recalculating anyway leaves them stating numbers the new ones contradict.",
  };
}

const str = (raw: unknown): string | null =>
  typeof raw === "string" && raw.trim() !== "" ? raw.trim() : null;

export function readDerivation(raw: unknown): Derivation | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const outputRef = str(r["outputRef"]);
  if (outputRef === null) return null;
  const inputs = Array.isArray(r["inputs"]) ? r["inputs"] : [];
  return {
    outputRef,
    outputDigest: str(r["outputDigest"]),
    operator: str(r["operator"]) ?? "",
    operatorVersion: str(r["operatorVersion"]),
    inputs: inputs.flatMap((value) => {
      if (typeof value !== "object" || value === null) return [];
      const i = value as Record<string, unknown>;
      const ref = str(i["ref"]);
      if (ref === null) return [];
      return [{ ref, digest: str(i["digest"]), ...(str(i["as"]) ? { as: str(i["as"])! } : {}) }];
    }),
    parameters: typeof r["parameters"] === "object" && r["parameters"] !== null ? r["parameters"] as Record<string, unknown> : {},
    environment: typeof r["environment"] === "object" && r["environment"] !== null
      ? Object.fromEntries(Object.entries(r["environment"] as Record<string, unknown>)
          .filter(([, v]) => typeof v === "string")) as Record<string, string>
      : {},
    at: str(r["at"]),
  };
}
