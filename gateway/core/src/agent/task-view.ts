import type { ProgramNode } from "../contracts/models.js";

export interface WorkLike {
  work_id: string;
  node_id: string;
  status: string;
  progress: number;
  worker: string;
}

export interface BranchRecord {
  branchID: string;
  label: string;
  status: string;

  selects?: { kind: string; [field: string]: unknown };

  evidenceIDs?: string[];
  note?: string;
  branches?: BranchRecord[];
}

export interface JobRecord {
  jobID: string;
  label: string;
  state: string;
  startedAt?: number | null;
  finishedAt?: number | null;
  artifactIDs?: string[] | null;
  failure?: string | null;
}

function statusOf(node: ProgramNode, work: WorkLike[]): { status: string; note: string } {
  const mine = work.filter((item) => item.node_id === node.node_id);
  if (mine.length === 0) {
    return { status: "pending", note: "No work item exists for this node, so the run has not reached it." };
  }
  const failed = mine.find((item) => item.status === "failed");
  if (failed !== undefined) {
    return { status: "failed", note: `${failed.worker} reported this failed.` };
  }
  const running = mine.find((item) => item.status === "running");
  if (running !== undefined) {
    return {
      status: "running",
      note: `${running.worker} is on it${running.progress > 0 ? `, ${Math.round(running.progress * 100)}% through` : ""}.`,
    };
  }
  const done = mine.every((item) => item.status === "succeeded" || item.status === "completed");
  return done
    ? { status: "done", note: `${mine.length} work item${mine.length === 1 ? "" : "s"} finished.` }
    : { status: "pending", note: `${mine.length} work item${mine.length === 1 ? "" : "s"}, none running yet.` };
}

export interface Branches {
  branches: BranchRecord[];

  cycles: string[];
  says: string;
}

export function branchesOf(nodes: readonly ProgramNode[], work: readonly WorkLike[] = []): Branches {
  const byId = new Map(nodes.map((node) => [node.node_id, node]));
  const children = new Map<string, ProgramNode[]>();
  const roots: ProgramNode[] = [];
  const cycles: string[] = [];

  const dangling: string[] = [];
  for (const node of nodes) {
    const parent = node.dependencies.find((id) => byId.has(id));
    for (const id of node.dependencies) if (!byId.has(id)) dangling.push(`${node.node_id} depends on ${id}, which is not in this program`);
    if (parent === undefined) roots.push(node);
    else children.set(parent, [...(children.get(parent) ?? []), node]);
  }

  const seen = new Set<string>();
  const build = (node: ProgramNode, trail: Set<string>): BranchRecord => {
    const { status, note } = statusOf(node, [...work]);
    const others = node.dependencies.filter((id) => byId.has(id)).slice(1);
    const parts = [
      note,
      others.length > 0
        ? `Also waits on ${others.join(", ")}; shown once, under the first, so it is not counted twice.`
        : null,
      node.terminal ? "Terminal: nothing follows it." : null,
      node.capability === null ? null : `Runs ${JSON.stringify(node.capability)}.`,
    ].filter((p): p is string => p !== null);

    const kids = (children.get(node.node_id) ?? []).flatMap((child) => {
      if (trail.has(child.node_id)) {
        cycles.push(`${node.node_id} -> ${child.node_id}`);
        return [];
      }
      seen.add(child.node_id);
      return [build(child, new Set([...trail, child.node_id]))];
    });

    return {
      branchID: node.node_id,
      label: node.operation,
      status,

      ...(work.some((item) => item.node_id === node.node_id)
        ? { selects: { kind: "call", callID: work.find((item) => item.node_id === node.node_id)!.work_id } }
        : {}),

      note: parts.join(" "),
      ...(kids.length > 0 ? { branches: kids } : {}),
    };
  };

  const built = roots.map((node) => { seen.add(node.node_id); return build(node, new Set([node.node_id])); });

  const stranded = nodes.filter((node) => !seen.has(node.node_id));
  for (const node of stranded) {
    if (seen.has(node.node_id)) continue;
    seen.add(node.node_id);
    const branch = build(node, new Set([node.node_id]));
    branch.note = `${branch.note} Nothing in this program reaches it from a root, so its dependencies ` +
      "loop; it is shown here so the work is visible rather than missing.";
    built.push(branch);
    cycles.push(`${node.node_id} is in a cycle`);
  }

  return {
    branches: built,
    cycles: [...new Set(cycles)],
    says:
      `${nodes.length} node${nodes.length === 1 ? "" : "s"} in ${built.length} ` +
      `${built.length === 1 ? "root" : "roots"}.` +
      (dangling.length > 0 ? ` ${dangling.join("; ")}.` : "") +
      (cycles.length > 0
        ? ` ${cycles.length} dependency cycle${cycles.length === 1 ? "" : "s"} (${[...new Set(cycles)].join(", ")}) — ` +
          "reported rather than cut, because a program that loops is a defect and hiding it here is " +
          "hiding it where somebody is looking for it."
        : "") +
      (stranded.length > 0
        ? ` ${stranded.length} node${stranded.length === 1 ? "" : "s"} (${stranded.map((n) => n.node_id).join(", ")}) ` +
          "had no root and were rooted where they stand, so nothing is missing from the outline."
        : ""),
  };
}

export function jobsOf(work: readonly WorkLike[], nodes: readonly ProgramNode[] = []): JobRecord[] {
  const operation = new Map(nodes.map((node) => [node.node_id, node.operation]));
  return work.map((item) => ({
    jobID: item.work_id,

    label: operation.get(item.node_id) ?? item.node_id,

    state: item.status,

  }));
}
