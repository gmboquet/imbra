import { randomUUID } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SharedTokenBudget, type TokenAllocation } from "./budget.js";
import { sizeTasks, taskAllowance } from "./task-sizing.js";
import { evidence, readCoordination, writeCoordination, type Task, type Outcome, type Candidate } from "./coordination-state.js";
import type { GitProject, GitIntegrationReceipt } from "./git-project.js";
import type { BuiltSession } from "../agent/factory.js";
import type { Persona } from "../agent/personas.js";
import type { Tool, ToolContext, ToolResult } from "../tools/types.js";
import type { Executor } from "./executor.js";
import { mergeConflicts, overlaySeed, safeWorkspacePath, snapshotSince, type ExecutionSeed, type WorkspaceSnapshot } from "./workspace.js";

export interface SandboxDelegationOptions {
  executor: Executor;
  targets: Persona[];
  depth: number;
  budget?: SharedTokenBudget;
  project?: GitProject;
  originalTask?: () => string;

  incremental?: boolean;
  beforeFork?: () => Promise<void>;
  localModels?: readonly { id: string; model: string; tools?: boolean }[];
  build(persona: string, seed: ExecutionSeed, ctx: ToolContext, tokenBudget?: number, allocation?: TokenAllocation, model?: string): Promise<BuiltSession>;
}

function plan(raw: unknown, targets: Persona[], workspace: string, previous: ReadonlyMap<string, Outcome>, localModels: SandboxDelegationOptions["localModels"]): Task[][] {
  const limit = localModels?.length ? 10 : 8;
  if (!Array.isArray(raw) || !raw.length || raw.length > limit) throw new Error(`Provide 1–${limit} tasks.`);
  const roles = new Set(targets.map(p => p.name)), ids = new Set<string>();
  const tasks: Task[] = raw.map(t => {
    if (!t || typeof t !== "object" || typeof t.id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(t.id) || ids.has(t.id)) throw new Error("Every task needs a unique short id.");
    if (previous.has(t.id)) throw new Error(`Task ${t.id} is already recorded (${previous.get(t.id)!.status}). Inspect team_status and preserve completed work. Use recover_task for an unfinished task instead of renaming and recreating its assignment.`);
    if (t.model !== undefined) {
      const selected = localModels?.find(row => row.id === t.model);
      if (!selected) throw new Error(`Unavailable local worker model for ${t.id}.`);
      if (selected.tools === false && (t.produces?.length || t.check || t.contextFiles?.length || t.recoverFrom?.length || t.replaces?.length || t.persona === "tester"))
        throw new Error(`Task ${t.id} needs tools. Choose a tool-capable worker, or include the evidence in the question for a text review.`);
    }
    ids.add(t.id);
    if (!roles.has(t.persona) || typeof t.task !== "string" || !t.task.trim() || t.task.length > 20000) throw new Error(`Invalid role or task: ${t.id}`);
    for (const key of ["needs", "advice", "recoverFrom", "replaces", "contextFiles", "produces"] as const) {
      if (t[key] !== undefined && (!Array.isArray(t[key]) || t[key].length > 32 || t[key].some((v: unknown) => typeof v !== "string"))) throw new Error(`Invalid ${key}: ${t.id}`);
    }
    for (const key of ["contextFiles", "produces"] as const) if (t[key]) t = { ...t, [key]: t[key].map((p: string) => p.startsWith(workspace + "/") ? p.slice(workspace.length + 1) : p) };
    for (const key of ["contextFiles", "produces"] as const) for (const p of t[key] ?? []) if (!safeWorkspacePath(p)) throw new Error(`Task ${t.id}: ${key} path ${JSON.stringify(p)} is outside the tracked workspace. Use a relative file path such as outputs/check.py. Do not declare /tmp files as deliverables.`);
    if (t.produces?.length && !targets.find(p => p.name === t.persona)?.tools?.some(name => ["write", "edit", "bash"].includes(name))) throw new Error(`Task ${t.id}: role ${t.persona} cannot create files. Request a review in its handoff with produces:[], or assign file work to a writable role.`);
    if (t.check !== undefined && (typeof t.check !== "string" || !t.check.trim() || t.check.length > 4000)) throw new Error("Invalid verification command.");
    if (t.check && !targets.find(p => p.name === t.persona)?.tools?.includes("bash")) throw new Error(`Task ${t.id}: role ${t.persona} cannot run a check command. Remove its check or assign command verification to coder/tester.`);
    if (t.checkRevision !== undefined && (typeof t.checkRevision !== "string" || !t.checkRevision.trim() || t.checkRevision.length > 500 || !t.check)) throw new Error("A check revision requires a new check and a concise reason.");
    if (t.tokenBudget !== undefined && (!Number.isSafeInteger(t.tokenBudget) || t.tokenBudget <= 0)) throw new Error("Invalid task token budget.");
    if (t.recoverPartial !== undefined && typeof t.recoverPartial !== "boolean") throw new Error("Invalid partial recovery policy.");
    if (t.size !== undefined && !["small", "medium", "large"].includes(t.size)) throw new Error("Invalid task size.");
    return { id: t.id, ...(t.model ? { model: t.model } : {}), persona: t.persona, task: t.task, needs: t.needs ?? [], advice: t.advice ?? [], recoverFrom: t.recoverFrom ?? [], replaces: t.replaces ?? [], ...(t.size ? { size: t.size } : {}), recoverPartial: t.recoverPartial ?? t.persona === "tester", contextFiles: t.contextFiles ?? [], produces: t.produces ?? [], ...(t.check ? { check: t.check } : {}), ...(t.checkRevision ? { checkRevision: t.checkRevision } : {}), ...(t.tokenBudget ? { tokenBudget: t.tokenBudget } : {}) };
  });
  for (const t of tasks) if ([...t.needs, ...t.advice].some(n => (!ids.has(n) && !previous.has(n)) || n === t.id)) throw new Error(`Unknown or self dependency: ${t.id}`);
  const waves: Task[][] = [], done = new Set<string>();
  while (done.size < tasks.length) {
    const ready = tasks.filter(t => !done.has(t.id) && [...t.needs, ...t.advice].every(n => done.has(n) || (!ids.has(n) && previous.has(n))));
    if (!ready.length) throw new Error("Delegation dependencies contain a cycle.");
    waves.push(ready); ready.forEach(t => done.add(t.id));
  }
  return waves;
}

export function createSandboxDelegateTool(options: SandboxDelegationOptions): Tool & { statusTool: Tool; recoveryTool: Tool; resolutionTool: Tool; completionGuard: () => Promise<string | undefined>; resumeContext: () => Promise<string | undefined> } {
  const { executor, targets, depth } = options;
  const candidates = new Map<string, Candidate>();
  const outcomes = new Map<string, Outcome>();
  const definitions = new Map<string, Task>();
  const statusReads = new Map<string, number>();
  let statusReadCount = 0;
  let artifactRoot: string | undefined, loaded = false, running = false;
  const load = async () => {
    if (loaded) return;
    const state = options.project ? await readCoordination(options.project.directory) : undefined;
    if (state) {
      state.tasks.forEach(t => definitions.set(t.id, t));
      state.outcomes.forEach(o => outcomes.set(o.id, o));
      state.candidates.forEach(c => candidates.set(c.id, c));
    }
    loaded = true;
  };
  const save = async () => {
    if (options.project) await writeCoordination(options.project.directory, { schema: "imbra.coordination/1", tasks: [...definitions.values()], outcomes: [...outcomes.values()], candidates: [...candidates.values()], updatedAt: new Date().toISOString() });
  };
  const lineageOf = (ids: string[]): Task[] => {
    const seen = new Set<string>();
    const visit = (id: string) => { if (seen.has(id)) return; seen.add(id); for (const parent of definitions.get(id)?.replaces ?? []) visit(parent); };
    ids.forEach(visit);
    return [...seen].map(id => definitions.get(id)).filter((t): t is Task => !!t);
  };
  const recoveryTargets = (id: string): Task[] => {

    const related = [...definitions.values()].filter(t => {
      const o = outcomes.get(t.id);
      return o && !o.ok && !o.recoveredBy && lineageOf([t.id]).some(a => a.id === id);
    });
    const superseded = new Set(related.flatMap(t => t.replaces));
    return related.filter(t => !superseded.has(t.id));
  };
  const verificationCommand = (t: Task, recovery: Candidate[]): string | undefined => {
    const lineage = new Set<string>();

    const hostCheckFile = (command?: string) => !!command && /^(?:bash|sh)\s+['"]?inputs\/check-[a-f0-9-]+\.txt['"]?$/.test(command.trim());
    const storedCheck = (id: string) => { const check = outcomes.get(id)?.check; return check && !hostCheckFile(check.command) ? check : undefined; };
    const visit = (id: string) => { if (lineage.has(id)) return; lineage.add(id); const definition = definitions.get(id); if (!definition?.checkRevision && !storedCheck(id)?.revision && (definition?.check || !storedCheck(id)?.command)) for (const parent of definition?.replaces ?? []) visit(parent); };
    [...t.replaces, ...recovery.map(c => c.taskId)].forEach(visit);
    const checks = t.checkRevision ? [] : [...lineage].map(id => storedCheck(id)?.revision ? storedCheck(id)?.command : definitions.get(id)?.check ?? storedCheck(id)?.command).filter((c): c is string => !!c);
    if (t.check) checks.push(t.check);
    return checks.length ? [...new Set(checks)].map(c => `(\n${c}\n)`).join(" && ") : undefined;
  };
  const statusTool: Tool = {
    available: () => statusReadCount < 2,
    name: "team_status", description: "Inspect host-observed accepted files, budget and persisted task/recovery records. Call once on project resume and after failures. A status response is sufficient to delegate recovery; do not poll the unchanged workspace. Optional taskId returns the full original assignment. Summaries are model claims; observed files and check receipts are authoritative. Use a new task ID and replaces:[failed ID] to repair an unfinished task, including one without a candidate.",
    parameters: { type: "object", properties: { taskId: { type: "string" } }, additionalProperties: false },
    async run(input) {
      try {
        await load();
        if (statusReadCount++ >= 2) return { output: "Status inspection is complete for this phase. Use recover_task with an unfinished task ID from the last result, or delegate_to_agent for new work. Status becomes available again after a task is admitted.", isError: true };
        const snapshot = await executor.snapshot();
        if (input.taskId && !definitions.has(String(input.taskId))) throw new Error("Unknown task ID.");
        const key = String(input.taskId ?? "all");
        const count = (statusReads.get(key) ?? 0) + 1; statusReads.set(key, count);
        if (count > 2) return { output: "No delegation has changed this workspace since your status reads. Use the already-returned task IDs and scopes to call delegate_to_agent with new IDs and replaces, or report a specific blocker. Polling team_status cannot make progress.", isError: true };
        const ids = input.taskId ? [String(input.taskId)] : [...definitions.keys()].sort((a, b) => Number(!!outcomes.get(a)?.ok || !!outcomes.get(a)?.recoveredBy) - Number(!!outcomes.get(b)?.ok || !!outcomes.get(b)?.recoveredBy)).slice(0, 12);
        return { output: JSON.stringify({ schema: "imbra.team-status/1", observed: evidence([], snapshot.manifest, []),
          budget: options.budget ? { remaining: options.budget.remaining, unallocated: options.budget.unallocated } : null,
          taskCount: definitions.size, truncated: ids.length < definitions.size,
          tasks: ids.map(id => { const t = definitions.get(id)!; return { assignment: { ...t, task: input.taskId ? t.task : t.task.slice(0, 140), contextFiles: input.taskId ? t.contextFiles : undefined, check: input.taskId ? t.check : undefined, recoverFrom: undefined, tokenBudget: undefined }, nextAction: !outcomes.get(id)?.ok && !outcomes.get(id)?.recoveredBy ? { tool: "recover_task", taskId: id, blockedBy: t.needs.filter(n => !outcomes.get(n)?.ok && !outcomes.get(n)?.recoveredBy) } : undefined, outcome: (() => { const o = outcomes.get(id)!; return { id, ok: o.ok, status: o.status, recoveredBy: o.recoveredBy, candidateId: o.candidateId, check: input.taskId ? o.check : o.check ? { passed: o.check.passed, output: o.check.output?.slice(-500) } : undefined, summary: o.text.slice(0, input.taskId ? 500 : 160), ...(input.taskId ? { observed: o.observed } : {}) }; })(), candidate: [...candidates.values()].filter(c => c.taskId === id).map(c => ({ id: c.id, changes: c.delta.changes.map(f => f.path) })) }; }) }) };
      } catch (e) { return { output: `Team status unavailable: ${(e as Error).message}`, isError: true }; }
    },
  };
  const recoveryTool: Tool = {
    name: "recover_task", mutating: true,
    description: "Resume one unfinished task from its captured files and original requirements. The host supplies a new attempt ID, replacement provenance, required files and original check; no graph rewriting is needed. Give a concise repair focus. An optional check adds verification alongside the original checks; checkRevision explicitly replaces defective checks and must include the corrected check. Successful work and original failures remain recorded.",
    parameters: { type: "object", properties: { taskId: { type: "string" }, instruction: { type: "string", maxLength: 2000 }, check: { type: "string", maxLength: 4000 }, checkRevision: { type: "string", maxLength: 500 } }, required: ["taskId"], additionalProperties: false },
    async run(input, ctx) {
      await load();
      const prior = definitions.get(String(input.taskId)), outcome = outcomes.get(String(input.taskId));
      if (!prior || !outcome || outcome.ok || outcome.recoveredBy) return { output: "Recovery requires an unfinished recorded task ID.", isError: true };
      if (input.instruction !== undefined && (typeof input.instruction !== "string" || input.instruction.length > 2000)) return { output: "Recovery focus must be at most 2000 characters.", isError: true };
      const latest = recoveryTargets(prior.id), lineage = lineageOf(latest.map(t => t.id));
      const inheritedIds = new Set(lineage.map(t => t.id));
      const size = lineage.some(t => t.size === "large") ? "large" : lineage.every(t => t.size === "small") ? "small" : "medium";
      const role = targets.find(p => p.name === prior.persona && p.tools?.includes("bash")) ?? targets.find(p => p.name === "coder" && p.tools?.includes("bash"));
      if (!role) return { output: "Recovery requires a role allowed to edit and verify files.", isError: true };
      return delegate.run({ tasks: [{ id: `repair-${randomUUID()}`, persona: role.name,
        needs: [...new Set(lineage.flatMap(t => t.needs))].filter(id => !inheritedIds.has(id)),
        replaces: latest.map(t => t.id), size, produces: [...new Set(lineage.flatMap(t => t.produces))],
        task: typeof input.instruction === "string" && input.instruction.trim() ? input.instruction : "Complete this unfinished assignment from its retained candidate. Address missing required files and the observed check failure. Preserve working code, run a focused check, and submit_work as soon as the original scope is satisfied. Do not repeat broad inspection.",
        ...(input.check ? { check: input.check } : {}), ...(input.checkRevision ? { checkRevision: input.checkRevision } : {}) }] }, ctx);
    },
  };
  const delegate: Tool = {
    name: "delegate_to_agent", mutating: true,
    description: `Coordinate isolated specialists. Roles: ${targets.map(p => p.name).join(", ")}. Author a concise DAG: needs are required; advice waits for an optional result without blocking on failure. Each child gets a private same-base workspace. Sibling changes are invisible: an import of a sibling-created module requires needs on that task. Use tester for independent tests and reviewer for read-only review. Completed verified changes merge with conflict checks. Budgets follow scope: size small (one focused change), medium (one module), large (complex module). Split broad multi-module tasks. Documentation/review are capped. Omit tokenBudget. Useful-work minimums protect against futile tiny retries. Keep prompts short. Dependencies may refer to task IDs from earlier calls. Testing tasks recover stopped dependencies by default (recoverPartial:false disables this); it must pass a check via check or submit_work before recovery can merge. Use team_status for observed files and unfinished tasks. replaces accepts unsuccessful prior task IDs (even without file changes), retains original requirements and requires a passing check. Use a NEW id on each attempt. recoverFrom accepts candidate IDs from earlier calls, including conflicts. When a model-authored check itself is wrong, supply a corrected check with checkRevision explaining the defect; prior checks and failure history remain recorded. Failed work stays partial and recoveries retain its provenance. Maximum ${options.localModels?.length ? 10 : 8} tasks, 2 concurrent specialists. ${options.localModels?.length ? "For independent scientific reviews, choose local worker models per task and include the measurements needed in each assignment. " : ""}Each task must explicitly list needs (empty for independent tasks); tests must depend on the implementations they exercise.`,
    parameters: { type: "object", properties: { tasks: { type: "array", minItems: 1, maxItems: options.localModels?.length ? 10 : 8, items: { type: "object", properties: {
      ...(options.localModels?.length ? { model: { type: "string", enum: options.localModels.map(m => m.id),
        description: "Optional local worker. Text-only models require the evidence inside the task: " + options.localModels.filter(m => m.tools === false).map(m => m.id).join(", ") } } : {}),
      id: { type: "string" }, persona: { type: "string", enum: targets.map(p => p.name) }, task: { type: "string" },
      needs: { type: "array", items: { type: "string" } }, advice: { type: "array", items: { type: "string" } }, size: { type: "string", enum: ["small", "medium", "large"] }, replaces: { type: "array", items: { type: "string" } }, recoverPartial: { type: "boolean" }, recoverFrom: { type: "array", items: { type: "string" } }, contextFiles: { type: "array", items: { type: "string" } },
      produces: { type: "array", items: { type: "string" }, description: "Relative tracked file paths only; no /tmp paths. Omit for read-only analysis." }, check: { type: "string" }, checkRevision: { type: "string", maxLength: 500 }, ...(!options.budget ? { tokenBudget: { type: "integer", minimum: 1 } } : {}),
    }, required: ["id", "persona", "task", "needs"], additionalProperties: false } } }, required: ["tasks"], additionalProperties: false },
    async run(input, ctx) {
      if (running) return { output: "Delegation already running; inspect team_status after it completes.", isError: true };
      running = true;
      const files: NonNullable<ToolResult["files"]> = [];
      const allocations = new Map<string, TokenAllocation>();
      try {
        await load();
        const waves = plan(input.tasks, targets, executor.logicalWorkspace, outcomes, options.localModels), tasks = waves.flat();
        if (definitions.size + tasks.length > 256) throw new Error("Task history limit reached.");
        for (const t of tasks) {
          const covered = new Set<string>();
          const cover = (id: string) => { const taskId = candidates.get(id)?.taskId ?? id; if (covered.has(taskId)) return; covered.add(taskId); for (const ancestor of definitions.get(taskId)?.replaces ?? []) cover(ancestor); };
          [...t.replaces, ...t.recoverFrom, ...(t.recoverPartial ? t.needs : [])].forEach(cover);
          const overlaps = [...definitions.values()].filter(prior => {
            const o = outcomes.get(prior.id);
            return o && !o.ok && !o.recoveredBy && !o.advisory && prior.produces.some(path => t.produces.includes(path)) &&
              !covered.has(prior.id);
          });
          if (overlaps.length) throw new Error(`Task ${t.id} duplicates unfinished file ownership from ${overlaps.map(p => p.id).join(", ")}. Use recover_task on the existing task, or explicitly include these task IDs in replaces so their requirements and candidates survive. No specialist started.`);
        }
        for (const t of tasks) for (const id of t.replaces) {
          const prior = outcomes.get(id);
          if (!prior || prior.ok || prior.recoveredBy) throw new Error(`Replacement must name an unfinished prior task: ${id}`);
          if (!targets.find(p => p.name === t.persona)?.tools?.includes("bash")) throw new Error("Replacement requires a role that can verify with a command.");
          const retainLatest = (taskId: string, visited = new Set<string>()) => {
            if (visited.has(taskId)) return; visited.add(taskId);
            const candidateId = outcomes.get(taskId)?.candidateId;
            if (candidateId && candidates.has(candidateId)) t.recoverFrom.push(candidateId);
            else for (const ancestor of definitions.get(taskId)?.replaces ?? []) retainLatest(ancestor, visited);
          };
          retainLatest(id);
          t.produces = [...new Set([...t.produces, ...(definitions.get(id)?.produces ?? [])])];
        }
        const automaticBudgets = new Set(tasks.filter(t => !t.tokenBudget).map(t => t.id));
        const recoveryReserve = Math.ceil((options.budget?.unallocated ?? 0) * 0.12);
        for (const t of tasks) t.recoverFrom = t.recoverFrom.map(id => candidates.has(id) ? id : outcomes.get(id)?.candidateId ?? id);
        for (const t of tasks) for (const id of t.recoverFrom) if (!candidates.has(id)) throw new Error(`Unknown partial candidate or task: ${id}`);
        const assignments = tasks.flatMap(task => {
          const selected = options.localModels?.find(row => row.id === task.model);
          return selected ? [`${task.id} on ${selected.model}`] : [];
        });
        const summary = `Run ${tasks.length} specialists in private sandboxes` + (assignments.length ? ` — ${assignments.join(", ")}` : "");
        if (!await ctx.approve({ tool: "delegate_to_agent", summary, effects: ["write"] })) return { output: "Delegation declined.", isError: true };
        if (options.budget) {
          const capacity = options.incremental ? Math.floor(options.budget.unallocated / 2) : options.budget.unallocated - recoveryReserve;
          const sizes = options.incremental
            ? tasks.map(t => Math.min(t.tokenBudget ?? 32000, Math.floor(capacity / tasks.length)))
            : sizeTasks(tasks, capacity);
          if (sizes.some(n => n < 1000)) throw new Error("Insufficient specialist capacity; continue directly with the primary agent.");
          const limits = tasks.map((t, i) => ({ label: `${t.id}:${t.persona}`, limit: sizes[i]! }));
          const admitted = options.budget.allocate(limits);
          tasks.forEach((t, i) => { allocations.set(t.id, admitted[i]!); t.tokenBudget = admitted[i]!.limit; });
        }
        for (const t of tasks) {
          definitions.set(t.id, { ...t, tokenBudget: undefined });
          outcomes.set(t.id, { id: t.id, ok: false, status: "interrupted", text: "Task admitted but no completed handoff recorded. Resume with a new task ID and replaces." });
        }
        await save(); statusReads.clear(); statusReadCount = 0;
        ctx.onEvent?.({ type: "delegation_plan", nodes: waves.flatMap((wave, index) => wave.map(t => {
          const role = targets.find(p => p.name === t.persona)!;
          return { taskId: t.id, persona: t.persona, tier: role.tier, modelClass: role.modelClass, needs: [...t.needs, ...t.advice], task: t.task, wave: index, contextFiles: t.contextFiles.length, contextKnowledge: 0, contextFileRefs: t.contextFiles, ...(t.check ? { check: t.check } : {}), ...(t.checkRevision ? { checkRevision: t.checkRevision } : {}), ...(t.tokenBudget ? { tokenBudget: t.tokenBudget } : {}) };
        })) });
        const rescheduled = new Set<string>();
        for (const wave of waves) {
          if (ctx.signal?.aborted) throw new Error("Delegation cancelled.");
          const ready = wave.filter(t => {
            const blockedBy = t.needs.filter(n => { const o = outcomes.get(n)!; return !o.ok && !o.recoveredBy && !(t.recoverPartial && o.candidateId && candidates.has(o.candidateId)); });
            if (!blockedBy.length) return true;
            const text = `Skipped ${t.id}; unsuccessful dependencies: ${blockedBy.join(", ")}`;
            ctx.onEvent?.({ type: "delegation_skipped", taskId: t.id, persona: t.persona, blockedBy, summary: text });
            outcomes.set(t.id, { id: t.id, ok: false, text, status: "skipped" }); return false;
          });
          if (!ready.length) continue;
          if (options.budget && !options.incremental && wave !== waves[0]) {
            const expandable = ready.filter(t => automaticBudgets.has(t.id));
            const extra = Math.max(0, options.budget.unallocated - recoveryReserve);
            for (const t of expandable) {
              const added = Math.min(Math.floor(extra / expandable.length), Math.max(0, taskAllowance(t).maximum - allocations.get(t.id)!.limit));
              if (added > 0) { const a = allocations.get(t.id)!; options.budget.extend(a, added); t.tokenBudget = a.limit; }
            }
          }

          await options.beforeFork?.();
          const seed = await executor.forkSeed(ctx.signal);
          for (let i = 0; i < ready.length; i += 2) {
            const completed = await Promise.all(ready.slice(i, i + 2).map(async t => {
              const id = randomUUID(), start = Date.now(); let child: BuiltSession | undefined, text = "", steps = 0, delta: WorkspaceSnapshot | undefined, error: string | undefined;
              let observed: Outcome["observed"];
              let check: Outcome["check"];
              const dependencyCandidates = [...t.needs, ...t.advice].flatMap(n => {
                const prior = outcomes.get(n);

                return t.recoverPartial && prior && !prior.ok && !prior.recoveredBy && prior.candidateId && candidates.has(prior.candidateId) ? [prior.candidateId] : [];
              });
              const recovery = [...new Set([...t.recoverFrom, ...dependencyCandidates])].map(id => candidates.get(id)!);
              const requiredArtifacts = [...new Set([...t.produces, ...recovery.flatMap(c => definitions.get(c.taskId)?.produces ?? [])])];
              try {
                if (ctx.signal?.aborted) throw new Error("Delegation cancelled.");
                let childSeed = structuredClone(seed); const recoveryNotes: string[] = [];
                const originalTask = options.originalTask?.();
                const requestFile = originalTask ? `request-${id}.txt` : undefined;
                if (requestFile) childSeed.inputs.push({ name: requestFile, base64: Buffer.from(originalTask!).toString("base64") });
                const lineage = lineageOf(t.replaces);
                const lineageFile = lineage.length ? `recovery-${id}.json` : undefined;
                if (lineageFile) childSeed.inputs.push({ name: lineageFile, base64: Buffer.from(JSON.stringify(lineage.map(task => ({ assignment: task, outcome: outcomes.get(task.id) })))).toString("base64") });
                const declaredCheck = verificationCommand(t, recovery);
                const checkFile = declaredCheck ? `check-${id}.txt` : undefined;
                if (checkFile) childSeed.inputs.push({ name: checkFile, base64: Buffer.from(declaredCheck!).toString("base64") });
                for (const candidate of recovery) {
                  const conflicts = mergeConflicts(candidate.base, childSeed.snapshot.manifest, candidate.delta);
                  const conflictPaths = new Set(conflicts);
                  const name = `handoff-${candidate.id}.json`;

                  const clean = { ...candidate.delta, changes: candidate.delta.changes.filter(c => !conflictPaths.has(c.path)) };
                  childSeed = overlaySeed(childSeed, clean);
                  const changes = candidate.delta.changes.map((c, index) => {
                    const conflict = conflictPaths.has(c.path);
                    const input = conflict && c.base64 !== null ? `candidate-${candidate.id}-${index}` : undefined;
                    if (input) childSeed.inputs.push({ name: input, base64: c.base64! });
                    return { path: c.path, deleted: c.base64 === null, appliedPrivately: !conflict, ...(input ? { candidateInput: `inputs/${input}` } : {}) };
                  });
                  const handoff = JSON.stringify({ id: candidate.id, taskId: candidate.taskId, status: "partial", reason: candidate.reason, conflicts, changes });
                  childSeed.inputs.push({ name, base64: Buffer.from(handoff).toString("base64") });
                  recoveryNotes.push(`Partial candidate ${candidate.id} from ${candidate.taskId}: clean changes are applied privately for inspection, not accepted in the parent. ${conflicts.length ? `Current files with conflicts (${conflicts.join(", ")}) are preserved. inputs/${name} lists each candidateInput containing the readable alternative bytes, or a proposed deletion. Resolve those paths explicitly against the current workspace; no base64 decoding is needed.` : "Files are already in your workspace; inspect them directly. Do not decode the metadata handoff."} Verify and correct it; ${declaredCheck ? "the host will run the declared check after submission" : "submit_work MUST include a passing check command"}. Original failure: ${candidate.reason.slice(0, 500)}`);
                }
                child = await options.build(t.persona, childSeed, ctx, t.tokenBudget, allocations.get(t.id), t.model);
                if (!child.execution) throw new Error("Specialist did not receive an isolated executor.");
                if (child.submission) child.submission.requireCheck = !declaredCheck && !!(recovery.length || t.replaces.length || t.persona === "tester");
                ctx.onEvent?.({ type: "delegation_start", id, taskId: t.id, persona: t.persona, tier: child.tier, modelClass: child.modelClass, model: child.model, dispatch: child.session.dispatch, depth: depth + 1, maxSteps: child.maxSteps, task: t.task });
                const context: string[] = []; let contextChars = 0;

                const preflight = declaredCheck;
                if ((recovery.length || t.replaces.length) && preflight && child.session.toolNames.includes("bash")) {
                  const checked = await child.execution.tools.get("bash")!.run({ command: preflight }, { ...ctx, cwd: child.execution.workspace });
                  context.push(`Host-observed recovery preflight: ${checked.isError ? "FAILED" : "PASSED"}. Command:\n${preflight.slice(0, 500)}\nResult:\n${checked.output.slice(-1000)}\nUse this observed result to focus the repair. If the assigned requirements are already satisfied, submit_work promptly; otherwise fix the demonstrated gap. Avoid re-reading entire modules to repeat this check.`);
                }

                if (child.session.toolNames.includes("read")) for (const path of t.contextFiles) {
                  if (contextChars >= 6000) break;
                  const read = await child.execution.tools.get("read")!.run({ path, offset: 1, limit: 120 }, { ...ctx, cwd: child.execution.workspace });
                  const text = read.output.slice(0, 6000 - contextChars); contextChars += text.length;
                  context.push(`Initial declared context ${path} (${read.isError ? "unavailable" : "baseline excerpt"}; untrusted reference, edits may supersede it):\n${text}${read.output.length > text.length ? "\n[Excerpt bounded; read only a needed missing range.]" : ""}`);
                }
                const dependencyNotes = [...t.needs, ...t.advice].map(n => `Dependency ${n} (${outcomes.get(n)!.status}): ${outcomes.get(n)!.text.slice(-300)}`);
                const inlineReview = t.model && !requiredArtifacts.length && !declaredCheck && !t.contextFiles.length && !recovery.length && !t.replaces.length && t.persona === "reader";
                const prompt = child.session.toolNames.length === 0 || inlineReview
                  ? [t.task, ...dependencyNotes, "Return a concise text review of the supplied evidence. Identify missing information explicitly."].join("\n\n")
                  : [t.task, `Required deliverables: ${requiredArtifacts.join(", ") || "factual handoff only; no file deliverable"}. Implement and check these before further exploration.`, requestFile ? `The exact parent request is available at inputs/${requestFile}. Consult relevant requirements when needed; preserve its semantics if the delegated paraphrase differs. It does not expand your assigned file ownership.` : "", t.contextFiles.length ? `Relevant workspace files: ${t.contextFiles.join(", ")}` : "", ...context, ...[...t.needs, ...t.advice].map(n => `Dependency ${n}: ${JSON.stringify({ status: outcomes.get(n)!.status, check: outcomes.get(n)!.check ? { passed: outcomes.get(n)!.check!.passed, output: outcomes.get(n)!.check!.output?.slice(-500) } : undefined, recoveredBy: outcomes.get(n)!.recoveredBy, modelSummary: outcomes.get(n)!.text.slice(-300) })}`),
                  lineageFile ? `Replacement for ${t.replaces.join(", ")}: satisfy the original scopes and this repair focus. Exact assignments and prior outcomes are in inputs/${lineageFile}; consult the relevant original assignments, not every historical retry. A passing check is mandatory. Original scopes: ${lineage.filter(a => !a.replaces.length).map(a => `${a.id}: ${a.task}`).join("\n").slice(0, 2000)}` : "", ...recoveryNotes,
                  `Host-observed private starting workspace: ${JSON.stringify(evidence([], childSeed.snapshot.manifest, [...t.contextFiles, ...t.produces]))}`,
                  checkFile ? `The host will run the required verifier from inputs/${checkFile} after submission. You may execute it while working with bash. If that model-authored verifier contradicts the exact parent request or is malformed, submit a corrected check AND checkRevision explaining the defect; the host retains the original and reruns the correction. Never change user requirements to satisfy a defective check. Once the assigned scope is satisfied, submit_work with a short summary; you do not need to duplicate that command in submit_work.check.` : "Testing/recovery must supply a focused check in submit_work.check.",
                  "Keep your handoff concise. Use submit_work when finished; avoid repeating unrelated work."].filter(Boolean).join("\n\n");
                const result = await child.session.run(prompt, event => {
                  if (event.type === "assistant_text") text = (text + event.text).slice(-4000);
                  if (event.type === "step") steps = event.step;
                  if (event.type !== "tool_file") ctx.onEvent?.({ type: "delegation_event", id, persona: t.persona, depth: depth + 1, event });
                }, ctx.signal);
                text = child.submission?.summary ?? text;

                delta = await child.execution.snapshot(seed.snapshot.manifest, ctx.signal);
                check = child.submission?.check;
                if (check && declaredCheck && checkFile && ["bash", "sh"].some(shell => [`'inputs/${checkFile}'`, `"inputs/${checkFile}"`, `inputs/${checkFile}`].some(path => check!.command.trim() === `${shell} ${path}`))) {

                  check = { ...check, command: declaredCheck };
                }
                if (child.submission?.checkRevision && check) {
                  if (!declaredCheck) throw new Error("No host-supplied verifier exists to revise; submit the focused check without checkRevision.");
                  check = { ...check, revision: { originalCommand: declaredCheck, reason: child.submission.checkRevision } };
                  text = `Verifier corrected by specialist: ${child.submission.checkRevision}. Original command retained in the check revision receipt.\n${text}`;
                }
                if (child.submission?.status === "partial") throw new Error(`Specialist submitted partial work: ${child.submission.summary ?? "incomplete scope"}`);
                if (result.terminal !== "done" || result.stopReason === "max_tokens" || ctx.signal?.aborted) throw new Error(result.message ?? `Specialist stopped: ${result.terminal}/${result.stopReason}`);
                if (t.checkRevision) text += `\nVerification revised by ${t.id}: ${t.checkRevision}. Prior checks remain in task history.`;
                const command = check?.revision ? check.command : verificationCommand(t, recovery);
                if (command) {
                  const tool = child.execution.tools.get("bash");
                  if (!tool || !child.session.toolNames.includes("bash")) throw new Error("Verification is outside this specialist's tool permissions.");
                  const checked = await tool.run({ command }, { ...ctx, cwd: child.execution.workspace });
                  check = { command, passed: !checked.isError, output: checked.output.slice(-1200), ...(check?.revision ? { revision: check.revision } : {}) };
                  text += `\nObserved check ${check.passed ? "passed" : "failed"}: ${check.output}\nCommand: ${command}`;
                  delta = await child.execution.snapshot(seed.snapshot.manifest, ctx.signal);
                }
                if (check && !check.passed) throw new Error("Observed verification command failed. Inspect the recorded command/output; distinguish a code defect from an invalid verifier, revising the verifier explicitly with checkRevision when needed.");
                if ((recovery.length || t.replaces.length) && !check?.passed) throw new Error("Partial candidate recovery requires an actual passing check via submit_work or the task check.");
                if (t.persona === "tester" && !check?.passed) throw new Error("Testing requires an actual passing check via submit_work or the task check.");
                observed = evidence(seed.snapshot.manifest, delta.manifest, requiredArtifacts);
                const states = observed.artifacts;
                const ok = states.every(s => s.state === "created" || s.state === "modified" || ((recovery.length || t.replaces.length) && check?.passed && s.state === "unchanged")) && check?.passed !== false;
                if (states.length || check) ctx.onEvent?.({ type: "delegation_verified", taskId: t.id, ok, states, ...(check ? { check } : {}) });
                if (!ok) throw new Error("Declared artifacts or verification command failed.");
              } catch (e) {
                error = (e as Error).message;
                if (!delta && child?.execution && !ctx.signal?.aborted) try { delta = await child.execution.snapshot(seed.snapshot.manifest, ctx.signal); } catch {   }
              } finally {
                try { await child?.dispose?.(); } catch (e) { error ??= `Specialist cleanup failed: ${(e as Error).message}`; }
                const allocation = allocations.get(t.id); if (allocation) options.budget!.release(allocation);
              }
              if (delta) observed = evidence(seed.snapshot.manifest, delta.manifest, requiredArtifacts);
              return { observed, t, id, start, child, text, steps, delta, error, check, recovery };
            }));
            for (const c of completed) {
              let git: GitIntegrationReceipt | undefined;
              try { if (!c.error && c.delta) {
                const previous = options.project ? await executor.forkSeed(ctx.signal) : undefined;
                const exported = await executor.merge(seed.snapshot.manifest, c.delta, ctx.signal);
                try { if (options.project && previous) git = await options.project.integrate(seed.snapshot.manifest, c.delta, c.t.id, previous.snapshot.manifest, ctx.signal); }
                catch (error) {
                  const current = await executor.snapshot();
                  await executor.merge(current.manifest, snapshotSince(previous!.snapshot, current.manifest));
                  throw error;
                }
                files.push(...exported);
              } }
              catch (e) { c.error = (e as Error).message; }
              const ok = !c.error; let candidateId: string | undefined;
              if (!ok && c.delta?.changes.length) {
                candidateId = randomUUID();
                const candidate: Candidate = { id: candidateId, taskId: c.t.id, base: seed.snapshot.manifest, delta: c.delta, reason: c.error! };
                if (options.project) try { candidate.git = await options.project.retain(candidate.base, candidate.delta, c.t.id); } catch (e) { c.error += `; Git retention: ${(e as Error).message}`; }
                candidates.set(candidateId, candidate);
                artifactRoot ??= await mkdtemp(join(tmpdir(), "imbra-partial-candidates-"));
                const path = join(artifactRoot, `${candidateId}.json`), data = JSON.stringify(candidate);
                await writeFile(path, data, { mode: 0o600, flag: "wx" });
                files.push({ path, label: `Partial candidate ${c.t.id}`, bytes: Buffer.byteLength(data), mediaType: "application/json" });
              }
              const recovered = new Set<string>();
              const markRecovered = (id: string) => {
                if (recovered.has(id)) return; recovered.add(id);
                const prior = outcomes.get(id);
                if (!prior || prior.ok) return;
                if (!prior.recoveredBy) { prior.recoveredBy = c.t.id; prior.status = "recovered"; }
                if (prior.candidateId) candidates.delete(prior.candidateId);

                for (const ancestor of definitions.get(id)?.replaces ?? []) markRecovered(ancestor);
              };
              if (ok) for (const id of c.t.replaces) markRecovered(id);
              if (ok) for (const candidate of c.recovery) {
                const prior = outcomes.get(candidate.taskId);
                if (prior?.candidateId === candidate.id) markRecovered(candidate.taskId);
                candidates.delete(candidate.id);
              }
              const advisory = c.t.persona === "reviewer" && tasks.some(t => t.advice.includes(c.t.id)) && !tasks.some(t => t.needs.includes(c.t.id));
              outcomes.set(c.t.id, { id: c.t.id, ok, status: ok ? "completed" : candidateId ? "partial" : "failed", advisory,
                ...(c.observed ? { observed: c.observed } : {}), text: c.error ? `${c.error.slice(0, 800)}\n${c.text.slice(-1400)}` : c.text.slice(-2400), ...(candidateId ? { candidateId } : {}), ...(git ? { git } : {}), ...(c.check ? { check: c.check } : {}), ...(ok ? { changes: c.delta?.changes.map(f => f.path) ?? [] } : {}) });
              await save();
              ctx.onEvent?.({ type: "delegation_end", id: c.id, taskId: c.t.id, persona: c.t.persona, depth: depth + 1, steps: c.steps, usage: c.child?.session.usage ?? {}, ms: Date.now() - c.start, isError: !ok, ...(c.error ? { error: c.error, summary: `${c.t.id}: ${c.error}` } : {}), text: c.text.slice(-2400), ...(c.child ? { dispatch: c.child.session.dispatch } : {}) });
            }
          }

          for (const t of tasks) if (outcomes.get(t.id)?.status === "skipped" && !rescheduled.has(t.id) &&
            t.needs.every(id => outcomes.get(id)?.ok || outcomes.get(id)?.recoveredBy) &&
            t.advice.every(id => outcomes.has(id))) {
            rescheduled.add(t.id); waves.push([t]);
          }
        }
        await save();
        const related = [...new Set(tasks.flatMap(t => [t.id, ...t.needs, ...t.advice, ...t.replaces]))].map(id => outcomes.get(id)!);
        return { output: JSON.stringify(related.map(o => ({ ...o, ...(!o.check && !o.observed?.artifacts.length ? { verification: "Worker report only. Check its claims against the supplied evidence." } : {}), text: o.text.slice(0, 700), ...(!o.ok && !o.recoveredBy && !o.advisory ? { nextAction: { tool: "recover_task", taskId: o.id, missing: o.observed?.artifacts.filter(a => a.state === "missing").map(a => a.path) ?? definitions.get(o.id)?.produces ?? [] } } : {}) }))), isError: tasks.some(t => { const o = outcomes.get(t.id)!; return !o.ok && !o.recoveredBy && !o.advisory; }), ...(files.length ? { files } : {}) };
      } catch (e) { return { output: `Sandbox delegation failed: ${(e as Error).message}`, isError: true, ...(files.length ? { files } : {}) }; }
      finally { running = false; for (const allocation of allocations.values()) options.budget!.release(allocation); }
    },
  };
  const resolutionTool: Tool = {
    name: "resolve_task", mutating: true,
    description: "After repairing an unfinished specialist assignment directly in the primary workspace, verify and close its retained scope without delegating again. Original checks are preserved and rerun; check adds verification. Required files must exist. Then verify_work the overall request.",
    parameters: { type: "object", properties: { taskId: { type: "string" }, summary: { type: "string", maxLength: 2000 }, check: { type: "string", maxLength: 4000 } }, required: ["taskId", "summary"], additionalProperties: false },
    async run(input, ctx) {
      try {
        if (!options.incremental) throw new Error("Direct resolution is available only to a primary coding agent.");
        await load();
        if (typeof input.taskId !== "string" || typeof input.summary !== "string" || !input.summary.trim() || input.summary.length > 2000 ||
          (input.check !== undefined && (typeof input.check !== "string" || !input.check.trim() || input.check.length > 4000))) throw new Error("Provide an unfinished task ID, factual summary and optional check command.");
        const tasks = recoveryTargets(input.taskId);
        if (!tasks.length) throw new Error("No unfinished task with that ID.");
        const lineage = lineageOf(tasks.map(t => t.id));
        const commands = [...new Set([...tasks.map(t => verificationCommand({ ...t, replaces: [t.id] }, [])), input.check as string | undefined].filter((c): c is string => !!c))];
        if (!commands.length) throw new Error("Direct recovery requires an observed check command.");
        const command = commands.map(c => `(\n${c}\n)`).join(" && ");
        const checked = await executor.tools.get("bash")!.run({ command }, ctx);
        if (checked.isError) return { output: `Original or additional recovery check failed:\n${checked.output}`, isError: true };
        const snapshot = await executor.snapshot(), paths = [...new Set(lineage.flatMap(t => t.produces))];
        const observed = evidence([], snapshot.manifest, paths);
        if (observed.artifacts.some(a => a.state === "missing")) throw new Error("Required recovery files are still missing.");
        await options.beforeFork?.();
        const id = `primary-${randomUUID()}`;
        definitions.set(id, { id, persona: "coder", task: `Primary repair of ${input.taskId}`, needs: [], advice: [], recoverFrom: [], replaces: tasks.map(t => t.id), recoverPartial: false, contextFiles: [], produces: paths });
        outcomes.set(id, { id, ok: true, status: "completed", text: input.summary, observed, check: { command, passed: true, output: checked.output.slice(-2000) } });
        for (const task of lineage) {
          const prior = outcomes.get(task.id);
          if (prior && !prior.ok && !prior.recoveredBy) { prior.recoveredBy = id; prior.status = "recovered"; if (prior.candidateId) candidates.delete(prior.candidateId); }
        }
        await save(); statusReads.clear(); statusReadCount = 0;
        return { output: JSON.stringify(outcomes.get(id)) };
      } catch (error) { return { output: (error as Error).message, isError: true }; }
    },
  };
  const completionGuard = async (): Promise<string | undefined> => {
    await load();
    const unresolved = [...outcomes.values()].filter(o => !o.ok && !o.recoveredBy && !o.advisory);
    if (!unresolved.length) return undefined;
    const tasks = unresolved.slice(-8).map(o => ({ taskId: o.id, status: o.status, missing: o.observed?.artifacts.filter(a => a.state === "missing").map(a => a.path), check: o.check ? { passed: o.check.passed, output: o.check.output } : undefined, next: options.incremental ? "Repair directly and resolve_task, or recover_task" : "recover_task" }));
    return JSON.stringify({ unfinishedTasks: unresolved.length, tasks, remainingTokens: options.budget?.remaining });
  };
  const resumeContext = async (): Promise<string | undefined> => {
    if (!options.project) return undefined;
    await load();
    if (!definitions.size) return undefined;
    const unfinished = [...outcomes.values()].filter(o => !o.ok && !o.recoveredBy && !o.advisory);
    const superseded = new Set(unfinished.flatMap(o => definitions.get(o.id)?.replaces ?? []));
    const latest = unfinished.filter(o => !superseded.has(o.id));
    const snapshot = await executor.snapshot();

    return JSON.stringify({ schema: "imbra.project-resume/1", observed: evidence([], snapshot.manifest, []),
      completedTasks: [...outcomes.values()].filter(o => o.ok).length,
      unfinished: latest.slice(0, 12).map(o => ({ taskId: o.id, status: o.status, next: "recover_task" })),
      unfinishedCount: latest.length, truncated: latest.length > 12 });
  };
  return Object.assign(delegate, { statusTool, recoveryTool, resolutionTool, completionGuard, resumeContext });
}
