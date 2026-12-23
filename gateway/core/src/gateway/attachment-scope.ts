import { isAbsolute, relative, resolve, sep } from "node:path";
import { rootId } from "../agent/index-directory.js";
import { resolveSource, type KnownRoot } from "../agent/knowledge-roots.js";
import type { Passage } from "../agent/recall.js";

export function attachmentScope(
  passages: readonly Passage[],
  attached: readonly string[],
  options: {
    cwd: string;
    droppedDir: string;
    roots: readonly KnownRoot[];
    artifacts: readonly { artifact_id: string; content_sha256: string }[];
  },
): { ids: Set<string>; unmatched: string[] } {
  const ids = new Set<string>(), unmatched: string[] = [];
  const registered = new Set(options.roots.map(root => resolve(root.path)));
  for (const input of attached) {
    const artifact = options.artifacts.find(ref => ref.artifact_id === input);
    const path = resolve(options.cwd, input);
    let contentHash = artifact?.content_sha256;

    const staged = relative(resolve(options.droppedDir), path).split(sep);
    if (!artifact && registered.has(path) && staged.length === 2 && /^[a-f0-9]{64}$/.test(staged[0]!)) {
      contentHash = staged[0];
    }
    let found = false;
    for (const passage of passages) {
      let matches = contentHash !== undefined && passage.sourceContentHash === contentHash;
      if (!artifact && contentHash === undefined) {
        const source = resolveSource(options.roots, { root: passage.root, path: passage.source });
        const location = source ?? (!passage.root && passage.source ? resolve(options.cwd, passage.source) : undefined);
        matches = passage.root === rootId(path) || (location !== undefined && isAbsolute(location) &&
          (resolve(location) === path || resolve(location).startsWith(path + sep)));
      }
      if (matches) { ids.add(passage.id); found = true; }
    }
    if (!found) unmatched.push(input);
  }
  return { ids, unmatched };
}
