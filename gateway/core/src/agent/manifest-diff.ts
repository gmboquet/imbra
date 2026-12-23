import { count } from "../plural.js";
import type { ContextManifest, ManifestEntry } from "./cheap-router.js";

export interface ManifestChange {

  entered: readonly ManifestEntry[];

  left: readonly ManifestEntry[];

  retreated: readonly { entry: ManifestEntry; wasTransformation: string; wasTokens: number }[];

  unchangedCount: number;

  tokensBefore: number;
  tokensAfter: number;
}

export function manifestDiff(
  previous: ContextManifest | null,
  current: ContextManifest,
): ManifestChange {
  const before = new Map((previous?.included ?? []).map((e) => [e.contentHash, e]));
  const after = new Map(current.included.map((e) => [e.contentHash, e]));

  const entered: ManifestEntry[] = [];
  const retreated: { entry: ManifestEntry; wasTransformation: string; wasTokens: number }[] = [];
  let unchangedCount = 0;

  for (const [hash, entry] of after) {
    const was = before.get(hash);
    if (!was) {
      entered.push(entry);
      continue;
    }

    if (was.transformation !== entry.transformation || was.tokens !== entry.tokens) {
      retreated.push({ entry, wasTransformation: was.transformation, wasTokens: was.tokens });
      continue;
    }
    unchangedCount++;
  }

  const left = [...before.entries()].filter(([hash]) => !after.has(hash)).map(([, entry]) => entry);

  return {
    entered,
    left,
    retreated,
    unchangedCount,
    tokensBefore: previous?.totalTokens ?? 0,
    tokensAfter: current.totalTokens,
  };
}

export function isUnchanged(change: ManifestChange): boolean {
  return change.entered.length === 0 && change.left.length === 0 && change.retreated.length === 0;
}

export function renderManifestChange(change: ManifestChange): string {
  if (isUnchanged(change)) {
    return `Context unchanged — the same ${count(change.unchangedCount, "item")}, ${change.tokensAfter} tokens.`;
  }

  const lines: string[] = [];
  const delta = change.tokensAfter - change.tokensBefore;
  const movement = delta === 0 ? "no change" : `${delta > 0 ? "+" : ""}${delta}`;
  lines.push(`Context: ${change.tokensBefore} → ${change.tokensAfter} tokens (${movement})`);

  if (change.left.length > 0) {
    lines.push("", "Left the context:");
    for (const e of change.left) lines.push(`  − ${e.kind}  ${e.label}  (${e.tokens} tokens)`);
  }
  if (change.entered.length > 0) {
    lines.push("", "Entered the context:");
    for (const e of change.entered) {
      lines.push(`  + ${e.kind}  ${e.label}  (${e.tokens} tokens, ${e.transformation})`);
    }
  }
  if (change.retreated.length > 0) {
    lines.push("", "Same source, handled differently:");
    for (const r of change.retreated) {
      lines.push(
        `  ~ ${r.entry.label}: ${r.wasTransformation} (${r.wasTokens}) → ${r.entry.transformation} (${r.entry.tokens})`,
      );
    }
  }
  if (change.unchangedCount > 0) {
    lines.push("", `${count(change.unchangedCount, "item")} carried over unchanged.`);
  }
  return lines.join("\n");
}

export function foldChanges(
  base: ContextManifest,
  changes: readonly ManifestChange[],
): ContextManifest {
  const entries = new Map(base.included.map((e) => [e.contentHash, e]));
  for (const change of changes) {
    for (const e of change.left) entries.delete(e.contentHash);
    for (const e of change.entered) entries.set(e.contentHash, e);
    for (const r of change.retreated) entries.set(r.entry.contentHash, r.entry);
  }
  const included = [...entries.values()];
  return {
    ...base,
    included,
    totalTokens: changes.at(-1)?.tokensAfter ?? base.totalTokens,
  };
}
