export class StandardError extends Error {}

export interface Parameter {
  name: string;

  says: string;

  value: number | null;
  unit?: string;
}

export interface Version {

  version: string;

  from: string | null;

  changed: string | null;
  parameters: Parameter[];

  supersededBy?: string;
}

export interface Formula {
  id: string;

  computes: string;

  issuedBy: string | null;
  versions: Version[];
}

export interface Computed {
  value: number;
  formulaID: string;
  version: string;

  parameters: Record<string, number>;
  unit?: string;
}

export function versionAt(formula: Formula, at: string): Version | null {
  const dated = formula.versions.filter((v) => v.from !== null && v.from <= at);
  if (dated.length === 0) return null;
  return dated.sort((a, b) => (a.from ?? "").localeCompare(b.from ?? "")).at(-1)!;
}

export function currentVersion(formula: Formula): Version | null {
  const live = formula.versions.filter((v) => v.supersededBy === undefined);
  if (live.length === 0) return null;
  if (live.length > 1) {
    throw new StandardError(
      `${formula.id} has ${live.length} versions none of which is superseded, so there is no current one. ` +
      "Two live versions of one formula means results under each are silently incomparable.",
    );
  }
  return live[0]!;
}

export type Comparability = "same_version" | "different_version" | "different_formula" | "different_parameters";

export interface Comparison {
  comparable: boolean;
  reason: Comparability;

  changes: string[];
  says: string;
}

export function comparable(a: Computed, b: Computed, formulas: readonly Formula[]): Comparison {
  if (a.formulaID !== b.formulaID) {
    return {
      comparable: false, reason: "different_formula", changes: [],
      says: `One was computed with ${a.formulaID} and the other with ${b.formulaID}. ` +
        "These are different quantities that happen to share a name.",
    };
  }
  const formula = formulas.find((f) => f.id === a.formulaID);
  if (a.version !== b.version) {
    const between = formula === undefined
      ? []
      : formula.versions
          .filter((v) => {
            const ordered = [a.version, b.version].sort();
            return v.version > ordered[0]! && v.version <= ordered[1]!;
          })
          .flatMap((v) => (v.changed === null ? [] : [`${v.version}: ${v.changed}`]));
    return {
      comparable: false, reason: "different_version", changes: between,
      says: `One is under ${a.version} and the other under ${b.version}. ` +
        (between.length > 0
          ? `What changed: ${between.join("; ")}. `
          : "Nothing records what changed between them, so the size of the difference is unknown. ") +
        "Both are correct under their own version; together they are neither.",
    };
  }

  const differing = [...new Set([...Object.keys(a.parameters), ...Object.keys(b.parameters)])]
    .filter((key) => a.parameters[key] !== b.parameters[key]);
  if (differing.length > 0) {
    const named = differing.map((key) => {
      const parameter = formula?.versions.find((v) => v.version === a.version)?.parameters.find((p) => p.name === key);
      return `${key}${parameter === undefined ? "" : ` (${parameter.says})`} is ${a.parameters[key] ?? "unset"} against ${b.parameters[key] ?? "unset"}`;
    });
    return {
      comparable: false, reason: "different_parameters", changes: named,
      says: `Both are under ${a.version}, and they used different parameters: ${named.join("; ")}. ` +
        "Citing the same standard is not the same as making the same choices within it.",
    };
  }

  return {
    comparable: true, reason: "same_version", changes: [],
    says: `Both under ${a.formulaID} ${a.version} with the same parameters, so they can be compared directly.`,
  };
}

export interface Applied {
  value: number;
  version: string;

  supplied: string[];

  fromStandard: string[];
  says: string;
}

export function apply(
  formula: Formula,
  version: string,
  supplied: Record<string, number>,
  arithmetic: (parameters: Record<string, number>) => number,
): Applied {
  const found = formula.versions.find((v) => v.version === version);
  if (found === undefined) {
    throw new StandardError(
      `${formula.id} has no version ${version}. Computing under a version that does not exist would ` +
      "produce a number citing an authority that never said it.",
    );
  }
  const parameters: Record<string, number> = {};
  const fromStandard: string[] = [];
  const usedSupplied: string[] = [];
  const missing: string[] = [];

  for (const parameter of found.parameters) {
    const given = supplied[parameter.name];
    if (typeof given === "number" && Number.isFinite(given)) {
      parameters[parameter.name] = given;
      usedSupplied.push(parameter.name);
    } else if (parameter.value !== null) {
      parameters[parameter.name] = parameter.value;
      fromStandard.push(parameter.name);
    } else {
      missing.push(parameter.name);
    }
  }
  if (missing.length > 0) {
    throw new StandardError(
      `${formula.id} ${version} leaves ${missing.join(", ")} to be chosen and ${missing.length === 1 ? "it was" : "they were"} not supplied. ` +
      "Choosing a default here would make a judgement on the caller's behalf and attribute it to the standard.",
    );
  }

  const unknown = Object.keys(supplied).filter((k) => !found.parameters.some((p) => p.name === k));

  return {
    value: arithmetic(parameters),
    version,
    supplied: usedSupplied,
    fromStandard,
    says:
      `Computed under ${formula.id} ${version}` +
      `${formula.issuedBy === null ? " (a house formula, not an issued standard)" : ` (${formula.issuedBy})`}. ` +
      `${fromStandard.length} parameter${fromStandard.length === 1 ? "" : "s"} came from the standard` +
      `${usedSupplied.length > 0 ? `, ${usedSupplied.length} ${usedSupplied.length === 1 ? "was" : "were"} chosen here (${usedSupplied.join(", ")})` : ""}.` +
      (unknown.length > 0
        ? ` ${unknown.join(", ")} ${unknown.length === 1 ? "was" : "were"} supplied and ignored: this version does not define ${unknown.length === 1 ? "it" : "them"}.`
        : ""),
  };
}
