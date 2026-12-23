import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";

export class LinkError extends Error {}

export type LinkConfidence = "confirmed" | "suggested" | "ambiguous" | "inferred";

export const LINK_KINDS = [
  "said",
  "wrote",
  "assigned",
  "attended",
  "mentions",
  "depends_on",
  "uses",
  "derived_from",
  "evidence_for",
  "about",
  "same_as",
] as const;

export type LinkKind = (typeof LINK_KINDS)[number];

export function isLinkKind(value: string): value is LinkKind {
  return (LINK_KINDS as readonly string[]).includes(value);
}

export interface Link {
  linkId: string;
  fromId: string;
  toId: string;
  kind: LinkKind;
  confidence: LinkConfidence;

  assertedBy: string;

  because: string | null;
  assertedAt: string;

  retractedAt?: string;
  retractedBecause?: string;
}

interface Stored {
  version: 1;
  links: Link[];
}

function empty(): Stored {
  return { version: 1, links: [] };
}

function idFor(fromId: string, toId: string, kind: string): string {
  return `link:${createHash("sha256").update(`${fromId} ${toId} ${kind}`).digest("hex").slice(0, 24)}`;
}

export class LinkStore {
  private readonly path: string;

  constructor(cwd: string) {
    this.path = join(cwd, ".imbra-gateway", "knowledge", "links.json");
  }

  private async read(): Promise<Stored> {
    try {
      const raw = await readFile(this.path, "utf8");
      const held = JSON.parse(raw) as Stored;
      return held.version === 1 && Array.isArray(held.links) ? held : empty();
    } catch {

      return empty();
    }
  }

  private async write(held: Stored): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.path, `${JSON.stringify(held, null, 2)}\n`, "utf8");
  }

  async all(): Promise<Link[]> {
    return (await this.read()).links;
  }

  async live(): Promise<Link[]> {
    return (await this.read()).links.filter((l) => l.retractedAt === undefined);
  }

  async touching(itemId: string): Promise<{ out: Link[]; in: Link[] }> {
    const live = await this.live();
    return { out: live.filter((l) => l.fromId === itemId), in: live.filter((l) => l.toId === itemId) };
  }

  async assert(input: {
    fromId: string;
    toId: string;
    kind: string;
    confidence?: LinkConfidence;
    assertedBy?: string;
    because?: string | null;
  }): Promise<Link> {
    const fromId = input.fromId.trim();
    const toId = input.toId.trim();
    const kind = input.kind.trim();
    if (fromId === "" || toId === "") throw new LinkError("A link needs both ends.");
    if (kind === "") throw new LinkError("A link needs to say what kind of link it is.");
    if (!isLinkKind(kind)) {
      throw new LinkError(`A link is one of ${LINK_KINDS.join(", ")}; ${kind} is not.`);
    }

    if (fromId === toId) throw new LinkError("An item cannot be linked to itself.");

    const held = await this.read();
    const linkId = idFor(fromId, toId, kind);
    const wanted = input.confidence ?? "suggested";
    const at = new Date().toISOString();
    const existing = held.links.find((l) => l.linkId === linkId);

    if (existing) {

      const rank = { inferred: 0, ambiguous: 1, suggested: 2, confirmed: 3 } as const;
      const raised = rank[wanted] > rank[existing.confidence] ? wanted : existing.confidence;
      const updated: Link = {
        ...existing,
        confidence: raised,
        assertedBy: raised === wanted ? (input.assertedBy ?? "user") : existing.assertedBy,
        because: input.because ?? existing.because,
        assertedAt: at,
      };

      delete updated.retractedAt;
      delete updated.retractedBecause;
      held.links = held.links.map((l) => (l.linkId === linkId ? updated : l));
      await this.write(held);
      return updated;
    }

    const made: Link = {
      linkId,
      fromId,
      toId,
      kind,
      confidence: wanted,
      assertedBy: input.assertedBy ?? "user",
      because: input.because ?? null,
      assertedAt: at,
    };
    held.links = [...held.links, made];
    await this.write(held);
    return made;
  }

  async retract(linkId: string, because: string | null): Promise<Link> {
    const held = await this.read();
    const existing = held.links.find((l) => l.linkId === linkId);
    if (!existing) throw new LinkError("There is no such link.");
    const updated: Link = {
      ...existing,
      retractedAt: new Date().toISOString(),
      ...(because === null ? {} : { retractedBecause: because }),
    };
    held.links = held.links.map((l) => (l.linkId === linkId ? updated : l));
    await this.write(held);
    return updated;
  }

  async repoint(fromId: string, intoId: string): Promise<{ moved: number; dropped: number }> {
    const held = await this.read();
    let moved = 0;
    let dropped = 0;
    const at = new Date().toISOString();
    held.links = held.links.map((l) => {
      if (l.fromId !== fromId && l.toId !== fromId) return l;
      const next: Link = {
        ...l,
        fromId: l.fromId === fromId ? intoId : l.fromId,
        toId: l.toId === fromId ? intoId : l.toId,
      };
      if (next.fromId === next.toId) {
        dropped += 1;
        return {
          ...l,
          retractedAt: at,
          retractedBecause: `Both ends became the same item when ${fromId} was merged into ${intoId}.`,
        };
      }
      moved += 1;
      return next;
    });
    await this.write(held);
    return { moved, dropped };
  }
}
