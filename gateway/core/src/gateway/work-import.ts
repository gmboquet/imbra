import type { WorkStore } from "./work-store.js";

export class WorkImportError extends Error {}

interface RemoteTask {
  id?: unknown;
  title?: unknown;
  milestone?: unknown;
  due?: unknown;
  assignee?: unknown;
  state?: unknown;
}

export interface WorkImportReport {

  imported: number;

  keptLocal: string[];

  unreadable: number;
  because: string;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

export async function importWorkspaceTasks(
  store: WorkStore,
  options: {
    baseUrl: string;
    projectId: string;
    fetchFn?: typeof fetch;
    timeoutMs?: number;

    label?: string;
  },
): Promise<WorkImportReport> {
  const fetchFn = options.fetchFn ?? fetch;
  const url = new URL(`projects/${encodeURIComponent(options.projectId)}/tasks?limit=50`, options.baseUrl.endsWith("/") ? options.baseUrl : `${options.baseUrl}/`);

  let payload: { items?: unknown };
  try {
    const response = await fetchFn(url, { signal: AbortSignal.timeout(options.timeoutMs ?? 30_000) });
    if (!response.ok) {
      throw new WorkImportError(`The workspace service answered ${response.status}.`);
    }
    payload = (await response.json()) as { items?: unknown };
  } catch (error) {
    if (error instanceof WorkImportError) throw error;
    throw new WorkImportError(
      `The workspace service at ${url.origin} could not be reached: ${error instanceof Error ? error.message : "unknown"}. No tasks were imported and none were changed.`,
    );
  }

  const rows = Array.isArray(payload.items) ? (payload.items as RemoteTask[]) : [];
  const held = new Set((await store.tasks()).map((t) => t.taskId));
  const keptLocal: string[] = [];
  let imported = 0;
  let unreadable = 0;

  for (const row of rows) {
    const id = text(row.id);
    const title = text(row.title);
    if (id === null || title === null) {

      unreadable += 1;
      continue;
    }
    const taskId = `workspace:${id}`;
    if (held.has(taskId)) {
      keptLocal.push(taskId);
      continue;
    }
    await store.putTask({
      taskId,
      title,
      ...(text(row.assignee) === null ? {} : { assignee: text(row.assignee) }),
      ...(text(row.milestone) === null ? {} : { milestone: text(row.milestone) }),
      ...(text(row.due) === null ? {} : { startsAfter: text(row.due) }),

      confidence: "guessed",
      notes: `Imported from ${options.label ?? url.origin}${text(row.state) === null ? "" : `, state ${text(row.state)}`}.`,
    });
    imported += 1;
  }

  return {
    imported,
    keptLocal,
    unreadable,
    because:
      rows.length === 0

        ? "The workspace service answered, and this project has no tasks."
        : `${imported} imported` +
          (keptLocal.length > 0 ? `, ${keptLocal.length} left alone because this store already has them` : "") +
          (unreadable > 0 ? `, ${unreadable} unreadable` : "") +
          ". Imported tasks are marked guessed: the service gives a due date, not a duration.",
  };
}
