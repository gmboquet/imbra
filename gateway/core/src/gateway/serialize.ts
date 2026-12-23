import { userInfo } from "node:os";
import { basename } from "node:path";
import type { DelegationRequest, DelegationOutcome, Verification } from "../agent/delegate.js";
import type { Persona } from "../agent/personas.js";
import type { RunOutcome } from "../agent/session.js";
import {
  buildAuthority,
  buildProblem,
  buildProgram,
  buildProgramNode,
  buildResourceBudget,
  buildResult,
  type Authority,
  type Effect,
  type Problem,
  type Program,
  type ProgramNode,
  type Result,
  type ResultStatus,
} from "../contracts/index.js";

export interface BudgetConfig {
  maxDelegationDepth: number;
}

export const TEXT_RESULT_SCHEMA = "mixle-agent://result/text/1";

export function principalId(): string {
  try {
    return `user:${userInfo().username}`;
  } catch {
    return "user:local";
  }
}

export function workspaceScope(cwd: string): string {
  return `workspace:${basename(cwd) || "root"}`;
}

const READ_TOOLS = new Set(["read", "ls", "glob", "grep", "search_knowledge"]);
const WRITE_TOOLS = new Set(["write", "edit", "contribute_knowledge", "record_gap"]);

const EXTERNAL_TOOLS = new Set(["bash", "python", "analyze_seismic", "web_search", "fetch_page"]);

export function allowedEffects(toolNames: readonly string[] | undefined): Effect[] {
  if (!toolNames) return ["pure", "read", "write", "external"];
  const effects = new Set<Effect>(["pure"]);
  if (toolNames.some((t) => READ_TOOLS.has(t))) effects.add("read");
  if (toolNames.some((t) => WRITE_TOOLS.has(t))) effects.add("write");
  if (toolNames.some((t) => EXTERNAL_TOOLS.has(t))) effects.add("external");
  return [...effects];
}

export function authorityFor(persona: Persona | undefined, cwd: string): Authority {
  const principal = principalId();
  const scope = workspaceScope(cwd);
  const effects = allowedEffects(persona?.tools);
  return buildAuthority({
    principals: [principal],
    readable_scopes: effects.includes("read") ? [scope] : [],
    writable_scopes: effects.includes("write") ? [scope] : [],
    allowed_effects: effects,
    approvals: [],
  });
}

export function budgetFor(
  config: BudgetConfig,
  tokenBudget?: number,
  wallSeconds?: number,
  costLimit?: number,
): ReturnType<typeof buildResourceBudget> {
  return buildResourceBudget({

    wall_seconds: wallSeconds ?? 0,
    cpu_seconds: 0, accelerator_seconds: 0,
    memory_bytes: 0, storage_bytes: 0, network_bytes: 0,
    tokens: tokenBudget ?? 0,

    cost: costLimit ?? 0,
    child_depth: config.maxDelegationDepth,
  });
}

function acceptanceFor(check: string | undefined, requires: DelegationRequest["requires"]): Record<string, unknown> {
  const acceptance: Record<string, unknown> = { terminal: "done" };
  if (check) acceptance.check = check;
  if (requires === "deterministic") acceptance.requires = "deterministic";
  else if (requires) acceptance.requires_confidence = requires.confidence;
  return acceptance;
}

export function problemForRequest(
  req: DelegationRequest,
  parentProblemId: string,
  persona: Persona | undefined,
  cwd: string,
  config: BudgetConfig,
): Problem {
  return buildProblem({
    problem_id: `${parentProblemId}/${req.id}`,
    objective: req.task,
    output_schema: TEXT_RESULT_SCHEMA,
    acceptance: acceptanceFor(req.check, req.requires),
    evidence: req.contextKnowledge ?? [],
    inputs: [],
    authority: authorityFor(persona, cwd),
    budget: budgetFor(config, req.tokenBudget),
    parent_problem_id: parentProblemId,
    extensions: persona ? { "mixle-agent:persona": persona.name } : {},
  });
}

export function rootProblem(input: {
  problemId: string;
  objective: string;
  cwd: string;
  config: BudgetConfig;
  persona?: Persona;
  tokenBudget?: number;

  wallSeconds?: number;
  costLimit?: number;
  check?: string;
  requires?: DelegationRequest["requires"];

  authority?: Authority;
}): Problem {
  return buildProblem({
    problem_id: input.problemId,
    objective: input.objective,
    output_schema: TEXT_RESULT_SCHEMA,
    acceptance: acceptanceFor(input.check, input.requires),
    evidence: [],
    inputs: [],

    authority: input.authority ?? authorityFor(input.persona, input.cwd),
    budget: budgetFor(input.config, input.tokenBudget, input.wallSeconds, input.costLimit),
    parent_problem_id: null,
    extensions: {},
  });
}

function getPersona(name: string, personas: readonly Persona[]): Persona | undefined {
  return personas.find((p) => p.name === name);
}

export function programNodesFromRequests(
  requests: readonly DelegationRequest[],
  parentProblemId: string,
  cwd: string,
  config: BudgetConfig,
  personas: readonly Persona[],
): ProgramNode[] {
  const neededBy = new Set(requests.flatMap((r) => r.needs ?? []));
  return requests.map((req) =>
    buildProgramNode({
      node_id: req.id,
      operation: "delegate",
      capability: null,
      dependencies: req.needs ?? [],
      input_refs: [...(req.contextKnowledge ?? []), ...(req.contextFiles ?? [])],
      child_problem: problemForRequest(req, parentProblemId, getPersona(req.persona, personas), cwd, config),
      terminal: !neededBy.has(req.id as string),
    }),
  );
}

function directAnswerNode(): ProgramNode {
  return buildProgramNode({
    node_id: "respond",
    operation: "respond",
    capability: null,
    dependencies: [],
    input_refs: [],
    child_problem: null,
    terminal: true,
  });
}

export function programFor(input: {
  programId: string;
  problemId: string;
  requests: readonly DelegationRequest[];
  cwd: string;
  config: BudgetConfig;
  personas: readonly Persona[];
  architectureEpoch: string;
  revision?: number;
  parentProgramSha256?: string | null;
}): Program {
  const nodes =
    input.requests.length > 0
      ? programNodesFromRequests(input.requests, input.problemId, input.cwd, input.config, input.personas)
      : [directAnswerNode()];
  return buildProgram({
    program_id: input.programId,
    problem_id: input.problemId,
    nodes,
    architecture_epoch: input.architectureEpoch,
    revision: input.revision ?? 1,
    parent_program_sha256: input.parentProgramSha256 ?? null,
  });
}

export interface PieceAssessment {
  id: string;
  failed: boolean;

  unverified: boolean;
  detail: string;
}

export function assessPiece(id: string, outcome: DelegationOutcome | undefined, verification: Verification | undefined, blockedBy: string | undefined): PieceAssessment {
  if (blockedBy !== undefined) {
    return { id, failed: true, unverified: false, detail: `"${id}" did not run: blocked by ${blockedBy}` };
  }
  if (!outcome) {
    return { id, failed: true, unverified: false, detail: `"${id}" never ran` };
  }
  if (outcome.error) {
    return { id, failed: true, unverified: false, detail: `"${id}" failed: ${outcome.error}` };
  }
  if (!verification) {
    return { id, failed: false, unverified: true, detail: `"${id}" completed but declared nothing to verify against` };
  }
  if (!verification.ok) {
    const why = verification.check && !verification.check.passed
      ? `its check failed: ${verification.check.output}`
      : "the runtime did not observe the declared change";
    return { id, failed: true, unverified: false, detail: `"${id}" did not verify: ${why}` };
  }
  return { id, failed: false, unverified: false, detail: `"${id}" verified` };
}

export function resultStatus(outcome: RunOutcome, pieces: readonly PieceAssessment[]): ResultStatus {
  switch (outcome.terminal) {
    case "aborted": return "cancelled";
    case "error": return "failed";
    case "budget_exhausted": return "budget_exhausted";
    case "step_limit": return "insufficient";
    case "empty": return "insufficient";
  }
  if (pieces.length === 0) return "satisfied";
  const failedCount = pieces.filter((p) => p.failed).length;
  if (failedCount === pieces.length) return "unsupported";
  if (failedCount > 0) return "partial";
  return pieces.some((p) => p.unverified) ? "partial" : "satisfied";
}

export function resultFor(input: {
  problemId: string;
  runId: string;
  outcome: RunOutcome;
  pieces: readonly PieceAssessment[];
  output: Result["output"];
  evidence: Result["evidence"];
  hasProducedFiles?: boolean;

  notes?: readonly string[];
}): Result {
  const noted = input.notes ?? [];
  let assessed = resultStatus(input.outcome, input.pieces);
  if ((noted.length && assessed === "satisfied") || (input.outcome.terminal === "empty" && input.hasProducedFiles)) assessed = "partial";
  const limitations = [...input.pieces.filter((p) => p.failed || p.unverified).map((p) => p.detail), ...noted];
  if (input.outcome.terminal !== "done" && input.outcome.message) limitations.push(input.outcome.message);

  const status: ResultStatus = assessed === "satisfied" && input.output === null ? "insufficient" : assessed;
  if (status !== assessed) {
    limitations.push("The run finished without producing any output to return.");
  }
  const unresolved = input.pieces.filter((p) => p.failed).map((p) => p.detail);

  return buildResult({
    problem_id: input.problemId,
    status,
    output: input.output,
    evidence: input.evidence,
    limitations,
    unresolved,
    run_id: input.runId,
  });
}
