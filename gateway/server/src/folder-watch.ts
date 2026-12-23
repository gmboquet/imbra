import { watch, type FSWatcher } from "node:fs";

export interface FolderWatch {

  refresh(): Promise<string[]>;
  close(): void;
  watching(): string[];
}

export type WatchFn = (
  path: string,
  options: { recursive: boolean; persistent: boolean },
  listener: (event: string, name: string | Buffer | null) => void,
) => Pick<FSWatcher, "close" | "on">;

export function worthReading(name: string | null): boolean {
  if (name === null || name === "") return true;
  const parts = name.split(/[\\/]+/).filter(Boolean);
  if (parts.some((part) => part.startsWith("."))) return false;
  const leaf = parts[parts.length - 1] ?? "";
  return !/(?:~|\.swp|\.swx|\.tmp|\.temp|\.crdownload|\.part|\.partial|\.download)$/i.test(leaf);
}

export function watchAddedFolders(options: {
  folders: () => Promise<readonly string[]>;
  changed: (folder: string) => void;

  quietMs?: number;

  longestMs?: number;
  watchFn?: WatchFn;
  now?: () => number;
}): FolderWatch {

  const quiet = options.quietMs ?? 1_500;
  const longest = options.longestMs ?? 60_000;
  const now = options.now ?? Date.now;
  const watchFn: WatchFn = options.watchFn ?? (watch as unknown as WatchFn);
  const watchers = new Map<string, Pick<FSWatcher, "close" | "on">>();
  const pending = new Map<string, { since: number; timer: ReturnType<typeof setTimeout> }>();
  let closed = false;

  const settle = (folder: string): void => {
    const held = pending.get(folder);
    if (held) clearTimeout(held.timer);
    const since = held?.since ?? now();
    const timer = setTimeout(() => {
      pending.delete(folder);
      if (!closed && watchers.has(folder)) options.changed(folder);
    }, Math.max(0, Math.min(quiet, since + longest - now())));
    (timer as { unref?: () => void }).unref?.();
    pending.set(folder, { since, timer });
  };

  const forget = (folder: string): void => {
    watchers.get(folder)?.close();
    watchers.delete(folder);
    const held = pending.get(folder);
    if (held) clearTimeout(held.timer);
    pending.delete(folder);
  };

  return {
    async refresh(): Promise<string[]> {
      if (closed) return [];
      let wanted: Set<string>;
      try {
        wanted = new Set(await options.folders());
      } catch {
        return [];
      }
      for (const folder of [...watchers.keys()]) if (!wanted.has(folder)) forget(folder);
      const added: string[] = [];
      for (const folder of wanted) {
        if (watchers.has(folder) || closed) continue;
        try {
          const watcher = watchFn(folder, { recursive: true, persistent: false }, (_event, name) => {
            if (worthReading(name === null ? null : String(name))) settle(folder);
          });

          watcher.on("error", () => forget(folder));
          watchers.set(folder, watcher);
          added.push(folder);
        } catch {

        }
      }
      return added;
    },
    close(): void {
      closed = true;
      for (const folder of [...watchers.keys()]) forget(folder);
    },
    watching(): string[] {
      return [...watchers.keys()];
    },
  };
}

export function whenFree(sync: () => Promise<"ran" | "skipped">, retryMs = 30_000): () => void {
  let waiting: ReturnType<typeof setTimeout> | null = null;
  const attempt = (): void => {
    void sync().then(
      (result) => {
        if (result !== "skipped" || waiting !== null) return;
        waiting = setTimeout(() => {
          waiting = null;
          attempt();
        }, retryMs);
        (waiting as { unref?: () => void }).unref?.();
      },
      () => undefined,
    );
  };
  return attempt;
}
