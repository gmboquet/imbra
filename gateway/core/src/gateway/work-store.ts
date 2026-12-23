import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";

export class WorkError extends Error {}

export type TaskConfidence = "measured" | "estimated" | "guessed";

export interface Need {
  kind: "technology" | "dataset" | "hardware" | "facility" | "hire" | "approval";
  label: string;
  state: "absent" | "in_progress" | "ready";
}

export interface Task {
  taskId: string;
  projectId: string | null;
  title: string;

  assignee: string | null;
  dependencies: string[];
  milestone: string | null;
  startsAfter: string | null;
  estimate: { optimistic: number | null; likely: number; pessimistic: number | null } | null;
  needs: Need[];
  confidence: TaskConfidence;
  state: "queued" | "doing" | "blocked" | "done" | "abandoned";
  notes: string | null;
  createdAt: string;
}

export interface Project {
  projectId: string;
  title: string;
  notes: string | null;
  createdAt: string;
}

interface Document { schema_version: "1.0.0"; projects: Project[]; tasks: Task[] }
const EMPTY: Document = { schema_version: "1.0.0", projects: [], tasks: [] };

const CONFIDENCE = new Set<TaskConfidence>(["measured", "estimated", "guessed"]);
const STATES = new Set(["queued", "doing", "blocked", "done", "abandoned"]);
const slug = (t: string): string => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "task";

export class WorkStore {
  private readonly path: string;
  private document: Document = { ...EMPTY, projects: [], tasks: [] };
  private loaded = false;

  constructor(cwd: string) {
    this.path = join(cwd, ".imbra-gateway", "work.json");
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    try {
      const raw = JSON.parse(await readFile(this.path, "utf8")) as Partial<Document>;
      this.document = {
        schema_version: "1.0.0",
        projects: Array.isArray(raw.projects) ? raw.projects.filter((p): p is Project => typeof (p as Project)?.projectId === "string") : [],
        tasks: Array.isArray(raw.tasks) ? raw.tasks.filter((t): t is Task => typeof (t as Task)?.taskId === "string") : [],
      };
    } catch {
      this.document = { ...EMPTY, projects: [], tasks: [] };
    }
    this.loaded = true;
  }

  private async save(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.path, `${JSON.stringify(this.document, null, 2)}\n`, "utf8");
  }

  async tasks(): Promise<Task[]> { await this.load(); return [...this.document.tasks]; }
  async projects(): Promise<Project[]> { await this.load(); return [...this.document.projects]; }

  async putProject(input: { projectId?: string; title: string; notes?: string | null }, now = new Date()): Promise<Project> {
    await this.load();
    const title = input.title.trim();
    if (title === "") throw new WorkError("a project needs a title");
    const id = input.projectId ?? `${slug(title)}-${createHash("sha256").update(title + now.toISOString()).digest("hex").slice(0, 6)}`;
    const existing = this.document.projects.find((p) => p.projectId === id);
    const project: Project = { projectId: id, title, notes: input.notes ?? existing?.notes ?? null, createdAt: existing?.createdAt ?? now.toISOString() };
    this.document.projects = [...this.document.projects.filter((p) => p.projectId !== id), project];
    await this.save();
    return project;
  }

  async putTask(

    input: Omit<Partial<Task>, "confidence"> & { title: string; confidence: unknown },
    now = new Date(),
  ): Promise<Task> {
    await this.load();
    const title = input.title.trim();
    if (title === "") throw new WorkError("a task needs a title");

    if (typeof input.confidence !== "string" || !CONFIDENCE.has(input.confidence as TaskConfidence)) {
      throw new WorkError('confidence must be "measured", "estimated" or "guessed" — say which, because the chart cannot tell and will not guess for you');
    }
    const id = input.taskId ?? `${slug(title)}-${createHash("sha256").update(title + now.toISOString()).digest("hex").slice(0, 6)}`;
    const existing = this.document.tasks.find((t) => t.taskId === id);

    const estimate = input.estimate === undefined ? existing?.estimate ?? null : input.estimate;
    if (estimate !== null && estimate !== undefined) {
      if (typeof estimate.likely !== "number" || !(estimate.likely > 0)) throw new WorkError("a likely duration must be a positive number of days");
      const { optimistic, pessimistic } = estimate;

      if (typeof optimistic === "number" && optimistic > estimate.likely) throw new WorkError("the optimistic estimate is longer than the likely one");
      if (typeof pessimistic === "number" && pessimistic < estimate.likely) throw new WorkError("the pessimistic estimate is shorter than the likely one");
    }

    const task: Task = {
      taskId: id,
      projectId: input.projectId ?? existing?.projectId ?? null,
      title,
      assignee: input.assignee ?? existing?.assignee ?? null,

      dependencies: [...new Set((input.dependencies ?? existing?.dependencies ?? []).filter((d) => d !== id))],
      milestone: input.milestone ?? existing?.milestone ?? null,
      startsAfter: input.startsAfter ?? existing?.startsAfter ?? null,
      estimate: estimate ?? null,
      needs: input.needs ?? existing?.needs ?? [],
      confidence: input.confidence as TaskConfidence,
      state: STATES.has(String(input.state)) ? (input.state as Task["state"]) : existing?.state ?? "queued",
      notes: input.notes ?? existing?.notes ?? null,
      createdAt: existing?.createdAt ?? now.toISOString(),
    };
    this.document.tasks = [...this.document.tasks.filter((t) => t.taskId !== id), task];
    await this.save();
    return task;
  }

  async drop(taskId: string): Promise<void> {
    await this.load();
    this.document.tasks = this.document.tasks
      .filter((t) => t.taskId !== taskId)
      .map((t) => t.dependencies.includes(taskId) ? { ...t, dependencies: t.dependencies.filter((d) => d !== taskId) } : t);
    await this.save();
  }
}
