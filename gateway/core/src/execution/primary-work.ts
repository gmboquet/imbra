import { createHash, randomUUID } from "node:crypto";
import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunOutcome } from "../agent/session.js";
import type { Tool, ToolContext } from "../tools/types.js";
import type { Executor } from "./executor.js";
import type { GitProject, GitIntegrationReceipt } from "./git-project.js";
import type { WorkspaceFile } from "./workspace.js";

export const manifestDigest = (files: WorkspaceFile[]): string => createHash("sha256").update(JSON.stringify([...files].sort((a, b) => a.path.localeCompare(b.path)))).digest("hex");
export interface CodingCheck { command: string; passed: boolean; output: string; before: string; after: string; elapsedMs: number; observedAt: string }
export interface CodingReceipt {
  schema: "imbra.coding-run/1"; id: string; status: "checked" | "partial" | "unchanged";
  terminal: RunOutcome["terminal"]; base: string; head: string; paths: string[];
  checks: CodingCheck[]; checkpoints: GitIntegrationReceipt[]; summary: string;
  startedAt: string; finishedAt: string; independentAcceptance: "not_evaluated";
}

export class PrimaryWork {
  readonly id = randomUUID();
  readonly checks: CodingCheck[] = [];
  private checkpoints: GitIntegrationReceipt[] = [];
  private startedAt = new Date().toISOString();
  private submitted?: "complete" | "partial" | "unchanged";
  private summary = "No completion submitted; workspace retained.";
  private receipt?: CodingReceipt;
  private constructor(private readonly executor: Executor, private readonly project: GitProject, private readonly base: string,
    private readonly original: WorkspaceFile[], private readonly unfinished: () => Promise<string | undefined>) {}
  static async create(executor: Executor, project: GitProject, unfinished: () => Promise<string | undefined>) {
    return new PrimaryWork(executor, project, await project.revision(), (await project.snapshot()).manifest, unfinished);
  }
  async checkpoint(): Promise<void> {
    const jobs = await this.executor.tools.get("list_jobs")?.run({}, { cwd: this.executor.workspace, approve: async () => true });
    if (jobs && (jobs.isError || JSON.parse(jobs.output).some((j: { state: string }) => j.state === "running"))) throw new Error("Finish or stop live jobs before checkpointing or delegating source changes.");
    const base = await this.project.snapshot(), delta = await this.executor.snapshot(base.manifest);
    if (delta.changes.length) this.checkpoints.push(await this.project.integrate(base.manifest, delta, `primary-${this.id}`, base.manifest));
    await this.executor.refreshRepository();
  }
  private async verify(command: string, ctx: ToolContext): Promise<CodingCheck> {
    const start = Date.now(), before = manifestDigest((await this.executor.snapshot()).manifest);
    const result = await this.executor.tools.get("bash")!.run({ command }, ctx);
    const after = manifestDigest((await this.executor.snapshot()).manifest);
    const check = { command, passed: !result.isError && before === after, output: result.output.slice(-8000), before, after,
      elapsedMs: Date.now() - start, observedAt: new Date().toISOString() };
    if (before !== after) check.output += "\nSource files changed during verification; rerun against the final file state.";
    this.checks.push(check);
    return check;
  }
  get verifyTool(): Tool {
    return { name: "verify_work", mutating: true, description: "Run a repository verification command and record its exit result against the exact source manifest. After further edits or specialist merges, verify again. This records observed checks, not independent validation of all requirements.",
      parameters: { type: "object", properties: { command: { type: "string", maxLength: 4000 } }, required: ["command"], additionalProperties: false },
      run: async (input, ctx) => {
        if (typeof input.command !== "string" || !input.command.trim() || input.command.length > 4000) return { output: "Provide a verification command of 1–4000 characters.", isError: true };
        const check = await this.verify(input.command, ctx); return { output: JSON.stringify(check), isError: !check.passed };
      } };
  }
  get submitTool(): Tool {
    return { name: "submit_work", mutating: true, description: "Finish the primary task with complete, partial, or unchanged status and a concise factual summary. Complete requires a nonempty patch, a passing verify_work check on the final source state, no live jobs, and no unfinished mandatory specialists. Optional check runs that verification now. Partial retains unfinished work; unchanged explicitly reports no requested code change. Git checkpoints are not proof of correctness.",
      parameters: { type: "object", properties: { status: { type: "string", enum: ["complete", "partial", "unchanged"] }, summary: { type: "string", maxLength: 2000 }, check: { type: "string", maxLength: 4000 } }, required: ["status", "summary"], additionalProperties: false },
      run: async (input, ctx) => {
        if (!["complete", "partial", "unchanged"].includes(String(input.status)) || typeof input.summary !== "string" || !input.summary.trim() || input.summary.length > 2000) return { output: "Provide complete, partial or unchanged status and a short summary.", isError: true };
        if (input.check !== undefined) {
          if (typeof input.check !== "string" || !input.check.trim() || input.check.length > 4000) return { output: "Invalid check command.", isError: true };
          await this.verify(input.check, ctx);
        }
        const delta = await this.executor.snapshot(this.original);
        if (input.status === "unchanged" && delta.changes.length) return { output: "This task has a patch; report complete with verification or partial.", isError: true };
        if (input.status === "complete") {
          const reason = !delta.changes.length ? "No code change was recorded. Continue the implementation or explicitly submit unchanged/partial."
            : await this.unfinished() ?? await this.verificationProblem(delta.manifest, ctx);
          if (reason) return { output: reason, isError: true };
        }
        if (input.status === "partial") await this.executor.stopJobs();
        await this.checkpoint();
        this.submitted = input.status as typeof this.submitted; this.summary = input.summary;
        return { output: `${this.submitted === "complete" ? "Patch and observed checks recorded" : this.submitted === "partial" ? "Unfinished work retained" : "No change reported"}. ${this.summary}` };
      } };
  }
  private async verificationProblem(manifest: WorkspaceFile[], ctx?: ToolContext): Promise<string | undefined> {
    const last = this.checks.at(-1);
    if (!last?.passed || last.after !== manifestDigest(manifest)) return "No passing verification is bound to the final source state. Use verify_work after your last edit, or submit partial with the remaining blocker.";
    if (ctx && this.executor.tools.get("list_jobs")) {
      const result = await this.executor.tools.get("list_jobs")!.run({}, ctx);
      if (result.isError || JSON.parse(result.output).some((j: { state: string }) => j.state === "running")) return "Finish or stop live jobs before submitting; background writes could invalidate verification.";
    }
  }
  completionGuard = async (): Promise<string | undefined> => "Submit the original task with submit_work. A prose answer alone does not establish a patch or verification. Continue working, or record partial/unchanged explicitly.";
  finishOutcome = (): RunOutcome => this.submitted === "partial" ? { terminal: "error", message: `Work remains incomplete: ${this.summary}` } : { terminal: "done", stopReason: "end" };
  async finalize(outcome: RunOutcome): Promise<CodingReceipt> {
    if (this.receipt) return this.receipt;
    await this.executor.stopJobs();
    const final = await this.executor.snapshot(this.original);
    const verified = this.submitted === "complete" && outcome.terminal === "done" && final.changes.length > 0 && !await this.unfinished() && !await this.verificationProblem(final.manifest);
    await this.checkpoint();
    const receipt: CodingReceipt = { schema: "imbra.coding-run/1", id: this.id, status: verified ? "checked" : this.submitted === "unchanged" && !final.changes.length ? "unchanged" : "partial",
      terminal: outcome.terminal, base: this.base, head: await this.project.revision(), paths: final.changes.map(c => c.path), checks: this.checks,
      checkpoints: this.checkpoints, summary: this.summary, startedAt: this.startedAt, finishedAt: new Date().toISOString(), independentAcceptance: "not_evaluated" };
    await appendFile(join(this.project.directory, "coding-runs.jsonl"), JSON.stringify(receipt) + "\n", { mode: 0o600 });
    this.receipt = receipt; return receipt;
  }
}
