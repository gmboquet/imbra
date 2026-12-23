import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export class ValidityError extends Error {}

export interface Validity {

  claimId: string;

  validTo: string | null;

  validFrom: string | null;

  because: string;
  assertedBy: string;
  assertedAt: string;
}

interface Document {
  schema_version: "1.0.0";
  validity: Validity[];
}

function empty(): Document {
  return { schema_version: "1.0.0", validity: [] };
}

function instant(value: string | null | undefined, field: string): string | null {
  if (value === null || value === undefined || value.trim() === "") return null;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) throw new ValidityError(`${field} is not a date this can read: ${value}`);
  return new Date(parsed).toISOString();
}

export class ValidityStore {
  private readonly path: string;

  constructor(cwd: string) {
    this.path = join(cwd, ".imbra-gateway", "knowledge", "validity.json");
  }

  private async read(): Promise<Document> {
    try {
      const held = JSON.parse(await readFile(this.path, "utf8")) as Document;
      return { schema_version: "1.0.0", validity: Array.isArray(held.validity) ? held.validity : [] };
    } catch {
      return empty();
    }
  }

  private async write(held: Document): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.path, `${JSON.stringify(held, null, 2)}\n`, "utf8");
  }

  async all(): Promise<Validity[]> {
    return (await this.read()).validity;
  }

  async byClaim(): Promise<Map<string, Validity>> {
    return new Map((await this.read()).validity.map((v) => [v.claimId, v]));
  }

  async close(input: {
    claimId: string;
    validTo: string | null;
    validFrom?: string | null;
    because: string;
    assertedBy?: string;
  }, now = new Date()): Promise<Validity> {
    const claimId = input.claimId.trim();
    if (claimId === "") throw new ValidityError("Name the claim.");
    const because = input.because.trim();

    if (because === "") throw new ValidityError("Say why it stopped being true.");

    const validTo = instant(input.validTo, "valid_to");
    const validFrom = instant(input.validFrom, "valid_from");
    if (validFrom !== null && validTo !== null && validFrom > validTo) {
      throw new ValidityError("It cannot have stopped being true before it started.");
    }

    const held = await this.read();
    const made: Validity = {
      claimId,
      validTo,
      validFrom,
      because,
      assertedBy: input.assertedBy ?? "user",
      assertedAt: now.toISOString(),
    };
    const existing = held.validity.findIndex((v) => v.claimId === claimId);
    held.validity = existing === -1
      ? [...held.validity, made]
      : held.validity.map((v, i) => (i === existing ? made : v));
    await this.write(held);
    return made;
  }
}

export function overlayValidity(
  time: {
    from: string | null;
    to: string | null;
    basis: string;
    confidence?: number;
    because?: string;
  },
  asserted: Validity | undefined,
): { from: string | null; to: string | null; basis: string; confidence: number; because: string; closed: boolean } {
  const base = {
    from: time.from,
    to: time.to,
    basis: time.basis,
    confidence: time.confidence ?? 0,
    because: time.because ?? "",
    closed: false,
  };
  if (asserted === undefined) return base;
  return {
    from: asserted.validFrom ?? base.from,
    to: asserted.validTo ?? base.to,

    basis: "stated",

    confidence: 1,
    because: `${asserted.because} (said by ${asserted.assertedBy} on ${asserted.assertedAt.slice(0, 10)})`,
    closed: asserted.validTo !== null,
  };
}
