import { execFileSync } from "node:child_process";

const held = new Set<number>();
let hooked = false;

export function killHeldGroups(): void {
  for (const group of held) killTree(group);
  held.clear();
}

export function descendantsOf(pid: number): number[] {
  let table: string;
  try {
    table = execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8", timeout: 5_000 });
  } catch {
    return [];
  }
  const children = new Map<number, number[]>();
  for (const line of table.split("\n")) {
    const [child, parent] = line.trim().split(/\s+/).map(Number);
    if (!child || !parent) continue;
    const siblings = children.get(parent);
    if (siblings) siblings.push(child); else children.set(parent, [child]);
  }
  const found: number[] = [];
  const next = [...(children.get(pid) ?? [])];
  while (next.length > 0) {
    const child = next.pop()!;
    found.push(child);
    next.push(...(children.get(child) ?? []));
  }
  return found;
}

export function killTree(pid: number): void {
  const below = descendantsOf(pid);
  for (const target of [pid, ...below]) {

    try { process.kill(-target, "SIGKILL"); } catch {   }
    try { process.kill(target, "SIGKILL"); } catch {   }
  }
}

export function holdGroup(pid: number | undefined): () => void {
  if (pid === undefined) return () => {};
  held.add(pid);
  if (!hooked) {
    hooked = true;
    process.once("exit", killHeldGroups);
  }
  return () => {
    held.delete(pid);
  };
}

export function heldGroups(): number {
  return held.size;
}
