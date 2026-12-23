import { readWorkers, type Worker } from "./worker-view.js";
import { detailOf, type Activity } from "./activity.js";

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The gateway's saved, bounded result excerpts; never a reconstructed provider transcript. */
export function recordedActivity(raw: unknown, run: string): Activity[] {
  if (!object(raw) || raw["run_id"] !== run || !Array.isArray(raw["chain"])) throw new Error("Saved tool history did not match this run.");
  return raw["chain"].flatMap((row): Activity[] => {
    if (!object(row) || typeof row["call_id"] !== "string" || typeof row["tool"] !== "string" || typeof row["ok"] !== "boolean") return [];
    const tool = typeof row["tool_name"] === "string" ? row["tool_name"] : row["tool"];
    const args = object(row["args"]) ? row["args"] : {};
    return [{ id: row["call_id"], tool, detail: detailOf(tool, args), outcome: row["ok"] ? "ok" : "failed",
      output: typeof row["result"] === "string" ? row["result"] : "Recorded output unavailable", outputExcerpt: true,
      occurredAt: typeof row["occurred_at"] === "string" ? row["occurred_at"] : "",
      ...(typeof row["persona"] === "string" ? { by: row["persona"] } : {}),
      ...(typeof row["model"] === "string" ? { model: row["model"] } : {}),
    }];
  });
}

/** In-memory only: tool output must not crowd out the durable transcript in browser storage. */
export class RecordedActivityCache {
  private readonly workers = new Map<string, Worker[]>();
  private readonly saved = new Map<string, Activity[]>();
  private readonly pending = new Map<string, Promise<void>>();
  private readonly failed = new Map<string, number>();
  constructor(private readonly load: (run: string) => Promise<unknown>) {}
  get(run: string): readonly Activity[] | undefined { return this.saved.get(run); }
  workersFor(run: string): readonly Worker[] { return this.workers.get(run) ?? []; }
  async restore(run: string): Promise<void> {
    if (this.saved.has(run) || Date.now() - (this.failed.get(run) ?? 0) < 30_000) return;
    const pending = this.pending.get(run);
    if (pending) return pending;
    const job = Promise.resolve().then(() => this.load(run)).then(raw => {
      this.saved.set(run, recordedActivity(raw, run));
      this.workers.set(run, readWorkers(raw, run));
      this.failed.delete(run);
    }).catch(error => { this.failed.set(run, Date.now()); throw error; })
      .finally(() => this.pending.delete(run));
    this.pending.set(run, job);
    return job;
  }
}
