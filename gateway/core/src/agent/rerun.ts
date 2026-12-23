import { createHash } from "node:crypto";
import { reproducible, type Derivation } from "./derivation.js";

export class RerunError extends Error {}

export interface Operator {
  name: string;

  version: string;

  deterministic: boolean | ((derivation: Derivation) => boolean);

  run(inputs: readonly Derivation["inputs"][number][], parameters: Record<string, unknown>): Promise<Buffer>;
}

export type Verdict =
  | "reproduced"
  | "differs"
  | "input_changed"
  | "not_registered"
  | "version_moved"
  | "not_deterministic"
  | "not_reproducible";

export interface Rerun {
  outputRef: string;
  verdict: Verdict;

  digest: string | null;
  because: string;
}

export type DigestNow = (ref: string) => Promise<string | null>;

export async function rerun(
  derivation: Derivation,
  operators: ReadonlyMap<string, Operator>,
  digestNow?: DigestNow,
): Promise<Rerun> {
  const answer = (verdict: Verdict, because: string, digest: string | null = null): Rerun =>
    ({ outputRef: derivation.outputRef, verdict, digest, because });

  const sound = reproducible(derivation);
  if (!sound.yes) {
    return answer("not_reproducible",
      `${derivation.outputRef} cannot be reproduced before anything is run: ${sound.missing.join("; ")}.`);
  }

  const operator = operators.get(derivation.operator);
  if (operator === undefined) {
    return answer("not_registered",
      `Nothing here knows how to run ${derivation.operator}. The derivation records what it did and ` +
      "this workspace cannot do it again, which is a gap in the registry rather than in the record.");
  }
  const repeats = typeof operator.deterministic === "function"
    ? operator.deterministic(derivation)
    : operator.deterministic;
  if (!repeats) {

    return answer("not_deterministic",
      `${operator.name} does not produce the same bytes from the same inputs, so running it again ` +
      "would tell you nothing about whether this result is sound.");
  }
  if (operator.version !== derivation.operatorVersion) {
    return answer("version_moved",
      `This was produced by ${derivation.operator} ${derivation.operatorVersion} and the registry holds ` +
      `${operator.version}. A difference now would be explained by the code having changed, which is ` +
      "not the question a reproduction asks.");
  }

  if (digestNow !== undefined) {

    for (const input of derivation.inputs) {
      const now = await digestNow(input.ref);
      if (now === null) {
        return answer("input_changed",
          `${input.ref} is no longer readable, so this cannot be reproduced — only the record of what ` +
          "it once was survives.");
      }
      if (now !== input.digest) {
        return answer("input_changed",
          `${input.ref} has changed since this was made (${input.digest} then, ${now} now). Running the ` +
          "operator would produce a *new* result, not a reproduction of this one.");
      }
    }
  }

  let produced: Buffer;
  try {
    produced = await operator.run(derivation.inputs, derivation.parameters);
  } catch (error) {
    throw new RerunError(
      `${derivation.operator} failed while reproducing ${derivation.outputRef}: ` +
      `${error instanceof Error ? error.message : "unknown"}`,
    );
  }
  const digest = `sha256:${createHash("sha256").update(produced).digest("hex")}`;
  return digest === derivation.outputDigest
    ? answer("reproduced",
        `${derivation.operator} ${operator.version} over the same inputs produced the same ${produced.length} bytes.`,
        digest)
    : answer("differs",
        `The same operator over the same inputs produced different bytes (${derivation.outputDigest} then, ` +
        `${digest} now). Inputs and version are unchanged, so this is the one case that is a defect ` +
        "rather than an explanation.",
        digest);
}

export interface Recalculation {
  ran: Rerun[];

  counts: Record<Verdict, number>;
  says: string;
}

export async function recalculate(
  derivations: readonly Derivation[],
  operators: ReadonlyMap<string, Operator>,
  digestNow?: DigestNow,
): Promise<Recalculation> {
  const produced = new Set(derivations.map((d) => d.outputRef));
  const done = new Set<string>();
  const order: Derivation[] = [];
  let remaining = [...derivations];
  while (remaining.length > 0) {
    const ready = remaining.filter((d) =>
      d.inputs.every((input) => !produced.has(input.ref) || done.has(input.ref)));
    if (ready.length === 0) {

      order.push(...remaining);
      break;
    }
    for (const d of ready) { order.push(d); done.add(d.outputRef); }
    remaining = remaining.filter((d) => !done.has(d.outputRef));
  }

  const ran: Rerun[] = [];
  for (const derivation of order) ran.push(await rerun(derivation, operators, digestNow));

  const counts = {
    reproduced: 0, differs: 0, input_changed: 0, not_registered: 0,
    version_moved: 0, not_deterministic: 0, not_reproducible: 0,
  } as Record<Verdict, number>;
  for (const result of ran) counts[result.verdict] += 1;

  return {
    ran, counts,
    says:
      `${ran.length} derivation${ran.length === 1 ? "" : "s"} re-run in dependency order. ` +
      `${counts.reproduced} reproduced exactly` +
      (counts.differs > 0
        ? `; ${counts.differs} produced different bytes from unchanged inputs, which is a defect and not an explanation`
        : "") +
      (counts.input_changed > 0 ? `; ${counts.input_changed} had inputs that moved, so a re-run there is a new result` : "") +
      (counts.not_registered > 0 ? `; ${counts.not_registered} name an operator nothing here can run` : "") +
      (counts.not_deterministic > 0 ? `; ${counts.not_deterministic} are not deterministic and were not attempted` : "") +
      (counts.version_moved > 0 ? `; ${counts.version_moved} were made by a version this registry no longer holds` : "") +
      (counts.not_reproducible > 0 ? `; ${counts.not_reproducible} were never reproducible` : "") +
      ".",
  };
}
