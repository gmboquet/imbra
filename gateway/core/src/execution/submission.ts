import type { Tool } from "../tools/types.js";
import type { Executor } from "./executor.js";

export interface WorkSubmission {

  requireCheck?: boolean;
  summary?: string;
  status?: "complete" | "partial";
  check?: { command: string; passed: boolean; output: string };
  checkRevision?: string;
}

export function submissionTool(executor: Executor, canCheck: boolean, submission: WorkSubmission): Tool {
  return {
    name: "submit_work", mutating: canCheck,
    description: "Finish this specialist task now, without another model request. Give a concise factual handoff; file and check receipts remain authoritative. An optional check runs in this workspace and must pass for complete work. If the host-supplied model-authored verifier is defective, supply a corrected check AND checkRevision explaining the defect; the host retains the original command and reruns the correction. Preserve the original user requirements. Set status partial for unfinished work, retaining failed checks for recovery.",
    parameters: { type: "object", properties: { status: { type: "string", enum: ["complete", "partial"] }, summary: { type: "string", maxLength: 2000 }, ...(canCheck ? { check: { type: "string", maxLength: 4000 }, checkRevision: { type: "string", maxLength: 500 } } : {}) }, required: [], additionalProperties: false },
    async run(input, ctx) {
      if (input.status !== undefined && input.status !== "complete" && input.status !== "partial") return { output: "Submission status must be complete or partial.", isError: true };
      if (input.summary !== undefined && (typeof input.summary !== "string" || !input.summary.trim())) return { output: "Provide a nonempty textual handoff.", isError: true };
      if (input.checkRevision !== undefined && (!canCheck || typeof input.checkRevision !== "string" || !input.checkRevision.trim() || input.checkRevision.length > 500 || !input.check)) return { output: "A verifier correction requires a check command and a concise checkRevision reason within this specialist's permissions.", isError: true };
      if (submission.requireCheck && input.status !== "partial" && !input.check && !submission.check?.passed)
        return { output: "Completion requires an observed verification command. Call submit_work again with check containing the focused shell command to run, or submit status partial. A prose claim that tests passed is insufficient.", isError: true };
      if (input.check !== undefined) {
        if (!canCheck || typeof input.check !== "string" || !input.check.trim() || input.check.length > 4000) return { output: "Check is outside this specialist's permissions or is invalid.", isError: true };
        const result = await executor.tools.get("bash")!.run({ command: input.check }, ctx);
        submission.check = { command: input.check, passed: !result.isError, output: result.output.slice(-2000) };
        submission.checkRevision = typeof input.checkRevision === "string" ? input.checkRevision : undefined;
        if (result.isError && input.status !== "partial" && !ctx.finalHandoff) return { output: `Submission refused; check failed:\n${submission.check.output}`, isError: true };
      }

      submission.status = input.status === "partial" || (ctx.finalHandoff && submission.check?.passed === false) ? "partial" : "complete";
      submission.summary = typeof input.summary === "string" ? input.summary.length > 2000 ? input.summary.slice(0, 1000) + "\n[Long handoff shortened; full submission remains in the event history.]\n" + input.summary.slice(-800) : input.summary : "Work submitted. Inspect the file and verification receipts for the result.";
      if (ctx.finalHandoff && submission.check?.passed === false) submission.summary = `Final verification failed; candidate retained as partial for recovery.\n${submission.summary}`;
      return { output: submission.summary + (submission.check ? `\nObserved check: ${submission.check.command}\n${submission.check.output}` : "") };
    },
  };
}
