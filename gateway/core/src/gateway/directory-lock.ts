import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rm, rmdir, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export class DirectoryLockBusy extends Error {}

function dead(pid: number): boolean {
  try { process.kill(pid, 0); return false; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
}

export async function withDirectoryLock<T>(path: string, action: () => Promise<T>, timeoutMs = 10_000): Promise<T> {
  await mkdir(dirname(path), { recursive: true });
  const root = await realpath(dirname(path));
  const lock = join(root, path.slice(path.lastIndexOf("/") + 1));
  const owner = { pid: process.pid, host: hostname(), token: randomUUID() };
  const started = Date.now();
  for (;;) {
    try { await mkdir(lock, { mode: 0o700 }); break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;

      const reaper = `${lock}.reaper`;
      let reaping = false;
      try {
        await mkdir(reaper, { mode: 0o700 }); reaping = true;
        const held = JSON.parse(await readFile(join(lock, "owner.json"), "utf8"));
        if (held.host === hostname() && Number.isInteger(held.pid) && held.pid > 0 && dead(held.pid)) {
          await rm(lock, { recursive: true });
        }
      } catch {   }
      finally { if (reaping) await rmdir(reaper); }
      if (Date.now() - started >= timeoutMs) throw new DirectoryLockBusy("The event history is busy. Retry after the current operation finishes.");
      await delay(15 + Math.floor(Math.random() * 20));
    }
  }
  try {
    await writeFile(join(lock, "owner.json"), JSON.stringify(owner), { flag: "wx", mode: 0o600 });
    return await action();
  } finally {
    const held = await readFile(join(lock, "owner.json"), "utf8").catch(() => null);
    if (held === JSON.stringify(owner)) await rm(lock, { recursive: true });
  }
}
