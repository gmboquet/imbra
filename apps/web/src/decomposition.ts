import type { ProgramNode as ContractProgramNode } from "@imbra/client-contracts";
import { largestOf } from "./extent.js";
import { t } from "./i18n.js";

/**
 * The shape of the work, rather than a list of the pieces.
 *
 * The program has always carried its structure — every node names what it `dependencies` on and whether
 * it opened a `child_problem` — and the screen threw all of it away, rendering a flat numbered list of
 * operations. So a run that broke a question into six pieces and handed three of them to other agents
 * looked exactly like a run that did one thing, and "what is this actually doing" had no answer anywhere
 * in the application.
 *
 * Two facts are worth the space, and they are the two the flat list lost:
 *
 *   - **what waits on what**, because that is what makes a plan a plan rather than a set of tasks; and
 *   - **which pieces became problems of their own**, because a sub-problem is where the work went, and a
 *     node that spawned one is not a step that ran but a step that delegated.
 *
 * Nothing here decides anything or asks the runtime for more than it already publishes. It reads the
 * program the daemon sent and says what shape it is.
 */

/**
 * A guard against the bug that produced this comment.
 *
 * This file declares its own minimal node shape so its tests can build one without a whole Problem.
 * That is fine right up until the two disagree — and they did: `child_problem` was declared here as a
 * string while the generated contract said it was a `Problem` object, so `delegated` was false on
 * every node of every real program and no test noticed, because every test passed a string.
 *
 * A cast cannot be checked at runtime, so it is checked here instead: if a contract ProgramNode ever
 * stops fitting the shape below, this stops compiling. That is the only moment at which the
 * disagreement is cheap to find.
 */
type AssertContractFits<T extends ProgramNode> = T;
export type _ContractProgramNodeFits = AssertContractFits<ContractProgramNode>;

export interface ProgramNode {
  node_id: string;
  operation: string;
  capability: { capability_id?: string } | null;
  dependencies: readonly string[];
  /**
   * The problem this node opened, or null.
   *
   * An object, not an id: the generated contract has said `Problem | null` all along, and this file
   * declared it as a string. Nothing caught the disagreement because the client parses the document
   * as JSON and casts, so `delegated` was quietly false on every node in every real program — the one
   * fact this whole view exists to show.
   */
  child_problem: { problem_id?: string } | string | null;
  terminal?: boolean;
}

export interface Row {
  node: ProgramNode;
  /** How many dependency hops from a node that waits for nothing. Drives the indent. */
  depth: number;
  /** The nodes this one waits for, by name, for the line that says so. */
  waitsFor: readonly string[];
  /** True when this node opened a problem of its own — where the work actually went. */
  delegated: boolean;
}

/**
 * Order the nodes so a reader can follow them, and say how deep each one sits.
 *
 * Depth is the longest path back to something that waits for nothing, which is what a person means by
 * "how far in is this". A cycle cannot arise from a validated program, but one is survived rather than
 * hung on: a node whose depth cannot be resolved is placed at the end at depth zero, because showing
 * the plan wrongly is better than showing nothing while trying to be sure.
 */
export function layout(nodes: readonly ProgramNode[]): Row[] {
  const byId = new Map(nodes.map((n) => [n.node_id, n]));
  const depths = new Map<string, number>();

  const depthOf = (id: string, seen: ReadonlySet<string>): number => {
    const held = depths.get(id);
    if (held !== undefined) return held;
    if (seen.has(id)) return 0; // a cycle: stop rather than recurse forever
    const node = byId.get(id);
    if (!node || node.dependencies.length === 0) {
      depths.set(id, 0);
      return 0;
    }
    const inner = new Set([...seen, id]);
    // Only dependencies that are actually in this program count. A reference to a node from another
    // program is a page boundary, not a parent, and treating it as one would bury this node under
    // something the reader cannot see.
    const known = node.dependencies.filter((d) => byId.has(d));
    const depth = known.length === 0 ? 0 : 1 + (largestOf(known.map((d) => depthOf(d, inner))) ?? 0);
    depths.set(id, depth);
    return depth;
  };

  const rows = nodes.map((node) => ({
    node,
    depth: depthOf(node.node_id, new Set()),
    waitsFor: node.dependencies.filter((d) => byId.has(d)),
    delegated: isDelegated(node.child_problem),
  }));

  // Shallowest first, and otherwise in the order the program declared them: the program's own order is
  // meaningful, and re-sorting within a level would invent a sequence the runtime never stated.
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => a.row.depth - b.row.depth || a.index - b.index)
    .map(({ row }) => row);
}

/**
 * Whether a node opened a problem of its own.
 *
 * Tolerates both shapes rather than picking one: the daemon sends the whole Problem, an older document
 * or a summarised one may carry only the id, and a view that renders the plan wrongly is worse than one
 * that accepts both. An empty string and an empty object are not a delegation.
 */
function isDelegated(child: ProgramNode["child_problem"]): boolean {
  if (child === null || child === undefined) return false;
  if (typeof child === "string") return child !== "";
  return typeof child.problem_id === "string" && child.problem_id !== "";
}

/** What a node is doing, in words, when it has no capability to name. */
export function operationOf(node: ProgramNode): string {
  return node.capability?.capability_id ?? "deterministic synthesis";
}

/**
 * A sentence describing the plan's shape, for the heading.
 *
 * A single node is not a decomposition and should not be dressed as one — most runs answer directly,
 * and a screen announcing "1 step, 0 delegated" over every reply is noise pretending to be insight.
 *
 * But a single *delegated* piece is not answering directly either. Found in the running app: a run
 * that handed its only piece to a frontier model on a paid provider was described as having answered
 * directly, with the row immediately beneath it reading "delegate" — the screen contradicting itself,
 * and the more expensive of the two readings being the true one.
 */
export function shapeOf(rows: readonly Row[]): string {
  if (rows.length === 0) return t("chat.nothingPlannedYet");
  if (rows.length === 1) {
    return rows[0]?.delegated
      ? t("chat.planOnePieceAssignedTo")
      : t("chat.planRespondDirectlyWithoutBreaking");
  }
  const delegated = rows.filter((r) => r.delegated).length;
  const deepest = largestOf(rows.map((r) => r.depth)) ?? 0;
  const stages = deepest === 0 ? t("chat.allAtOnce") : t("chat.inStages", { value: deepest + 1 });
  return delegated === 0
    ? t("chat.planPiecesScheduled", { length: rows.length, stages })
    : t("chat.planPiecesScheduledAssignedTo", { length: rows.length, stages, delegated });
}
