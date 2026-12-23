import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";

export class BranchError extends Error {}

export interface BranchSnapshot {

  snapshotId: string | null;

  at: string | null;
}

export interface Branch {
  branchId: string;

  label: string;

  parentId: string | null;

  problemId: string | null;
  snapshot: BranchSnapshot;

  changes: string[];
  createdAt: string;
}

export interface BranchStanding {
  standing: "current" | "behind" | "unknown";

  now: BranchSnapshot;
  because: string;
}

interface Document { schema_version: "1.0.0"; branches: Branch[] }
const EMPTY: Document = { schema_version: "1.0.0", branches: [] };

const slug = (t: string): string =>
  t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "branch";

export function standingOf(pinned: BranchSnapshot, now: BranchSnapshot): BranchStanding {
  if (pinned.snapshotId === null || now.snapshotId === null) {
    return {
      standing: "unknown",
      now,
      because: pinned.snapshotId === null
        ? "This branch was taken when the workspace recorded no knowledge snapshot, so there is nothing to compare the present against."
        : "The workspace records no knowledge snapshot now, so whether this branch is behind cannot be told.",
    };
  }
  if (pinned.snapshotId === now.snapshotId) {
    return { standing: "current", now, because: "This branch was taken at the snapshot the workspace is still on." };
  }
  return {
    standing: "behind",
    now,
    because:
      `This branch was taken at ${pinned.snapshotId}${pinned.at === null ? "" : ` (evidence to ${pinned.at})`} ` +
      `and the workspace is now at ${now.snapshotId}${now.at === null ? "" : ` (evidence to ${now.at})`}. ` +
      "Conclusions drawn on it were not checked against what arrived since.",
  };
}

export class BranchStore {
  private readonly path: string;
  private document: Document = { ...EMPTY, branches: [] };
  private loaded = false;

  constructor(cwd: string) {
    this.path = join(cwd, ".imbra-gateway", "branches.json");
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    try {
      const raw = JSON.parse(await readFile(this.path, "utf8")) as Partial<Document>;
      this.document = {
        schema_version: "1.0.0",

        branches: Array.isArray(raw.branches)
          ? raw.branches.filter((b): b is Branch => typeof (b as Branch)?.branchId === "string" && (b as Branch).branchId !== "")
          : [],
      };
    } catch {
      this.document = { ...EMPTY, branches: [] };
    }
    this.loaded = true;
  }

  private async save(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.path, `${JSON.stringify(this.document, null, 2)}\n`, "utf8");
  }

  async branches(): Promise<Branch[]> {
    await this.load();
    return [...this.document.branches];
  }

  async putBranch(
    input: {
      branchId?: string;
      label: string;
      parentId?: string | null;
      problemId?: string | null;
      changes?: string[];
      snapshot: BranchSnapshot;
    },
    now = new Date(),
  ): Promise<Branch> {
    await this.load();
    const label = input.label.trim();
    if (label === "") {
      throw new BranchError(
        "an alternative needs to say what makes it a different explanation — an unnamed branch is not something anybody can weigh later",
      );
    }
    const id = input.branchId ?? `${slug(label)}-${createHash("sha256").update(label + now.toISOString()).digest("hex").slice(0, 6)}`;
    if (input.parentId === id) throw new BranchError("a branch cannot depart from itself");
    const existing = this.document.branches.find((b) => b.branchId === id);
    if (existing !== undefined && input.parentId !== undefined && input.parentId !== null) {

      const seen = new Set<string>([id]);
      let walk: string | null = input.parentId;
      while (walk !== null) {
        if (seen.has(walk)) throw new BranchError("that parent would put this branch in its own ancestry");
        seen.add(walk);
        walk = this.document.branches.find((b) => b.branchId === walk)?.parentId ?? null;
      }
    }
    const branch: Branch = {
      branchId: id,
      label,
      parentId: input.parentId ?? existing?.parentId ?? null,
      problemId: input.problemId ?? existing?.problemId ?? null,

      snapshot: existing?.snapshot ?? input.snapshot,
      changes: [...new Set(input.changes ?? existing?.changes ?? [])],
      createdAt: existing?.createdAt ?? now.toISOString(),
    };
    this.document.branches = [...this.document.branches.filter((b) => b.branchId !== id), branch];
    await this.save();
    return branch;
  }

  async drop(branchId: string): Promise<void> {
    await this.load();
    const going = this.document.branches.find((b) => b.branchId === branchId);
    const inherit = going?.parentId ?? null;
    this.document.branches = this.document.branches
      .filter((b) => b.branchId !== branchId)
      .map((b) => (b.parentId === branchId ? { ...b, parentId: inherit } : b));
    await this.save();
  }
}
