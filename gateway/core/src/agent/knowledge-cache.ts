import { readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setImmediate as yieldToRequests } from "node:timers/promises";
import {
  extendKnowledgeDeltaHistory,
  sealKnowledgeItem,
  validateKnowledgeDeltaHistory,
  type KnowledgeDelta,
  type KnowledgeItem,
} from "../knowledge.js";
import { count } from "../plural.js";
import { readMixleItems } from "./mixle-substrate.js";

export interface KnowledgeSnapshot {

  readonly items: readonly KnowledgeItem[];

  readonly unreadable: ReadonlyMap<string, Error>;

  readonly substrateError: Error | null;

  readonly deltas: readonly KnowledgeDelta[] | null;
  readonly historyError: Error | null;

  readonly retired: ReadonlySet<string>;

  readonly version: number;
}

export interface LeftOut {
  path: string;
  because: string;
}

export function leftOutSaid(files: readonly LeftOut[]): string {
  if (files.length === 0) return "";
  if (files.length === 1) return ` The knowledge store's ${files[0]!.path} could not be read, so it was left out: ${files[0]!.because}.`;
  return ` ${count(files.length, "file")} of the knowledge store could not be read, so they were left out: ` +
    `${files.slice(0, 3).map((file) => `${file.path} (${file.because})`).join("; ")}${files.length > 3 ? `; and ${files.length - 3} more` : ""}.`;
}

const SETTLED_MS = 3_000;

const RELIST_MS = 30_000;

const TAIL_CHECKED = 16;

const READ_WIDTH = 32;

interface Mark {

  key: string | null;
  mtimeMs: number;
}

async function markOf(path: string): Promise<Mark> {
  try {
    const found = await stat(path, { bigint: true });
    return { key: `${found.ino}:${found.mtimeNs}:${found.size}`, mtimeMs: Number(found.mtimeMs) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") {
      return { key: "absent", mtimeMs: 0 };
    }
    return { key: null, mtimeMs: 0 };
  }
}

export function byDeltaNumber(a: string, b: string): number {
  const x = /^\d+/.exec(a)?.[0].replace(/^0+(?=\d)/, "");
  const y = /^\d+/.exec(b)?.[0].replace(/^0+(?=\d)/, "");
  if (x !== undefined && y !== undefined && x !== y) return x.length !== y.length ? x.length - y.length : x < y ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

async function listJson(dir: string, order?: (a: string, b: string) => number): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((name) => name.endsWith(".json")).sort(order);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR") return [];
    throw error;
  }
}

function inNameOrder(names: string[], name: string): void {
  let low = 0;
  let high = names.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (names[middle]! < name) low = middle + 1;
    else high = middle;
  }
  if (names[low] !== name) names.splice(low, 0, name);
}

async function readEach<T>(names: readonly string[], read: (name: string) => Promise<T>): Promise<T[]> {
  const out = new Array<T>(names.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < names.length) {
      const at = next++;
      out[at] = await read(names[at]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(READ_WIDTH, names.length) }, worker));
  return out;
}

type ItemRead = { item: KnowledgeItem } | { error: Error; mark: string | null } | { gone: true };

let versions = 0;

export class KnowledgeStoreCache {

  itemFilesRead = 0;

  deltaFilesRead = 0;

  historyReplays = 0;

  itemListings = 0;

  private names: string[] = [];
  private readonly byName = new Map<string, KnowledgeItem>();

  private readonly failures = new Map<string, { error: Error; mark: string | null }>();
  private substrate: { key: string | null; items: readonly KnowledgeItem[]; error: Error | null } = { key: "absent", items: [], error: null };
  private deltaNames: string[] = [];

  private readonly deltaTail = new Map<string, string>();
  private history: KnowledgeDelta[] = [];
  private historyError: Error | null = null;

  private historyStale = true;
  private marks: { items: string | null; deltas: string | null } = { items: null, deltas: null };
  private listedAt = { items: 0, deltas: 0 };
  private current: KnowledgeSnapshot | null = null;
  private running: Promise<KnowledgeSnapshot> | null = null;
  private queued: Promise<KnowledgeSnapshot> | null = null;

  private readonly said = new Map<string, Map<string, string>>();

  private listedKey: string | null = null;

  private written: { key: string; names: readonly string[] } | null = null;

  private readonly writtenDeltas = new Set<string>();

  private writing = 0;
  private overlapped = false;

  constructor(readonly root: string) {}

  snapshot(): Promise<KnowledgeSnapshot> {
    if (this.queued) return this.queued;
    if (this.running) {
      const after = this.running.then(() => undefined, () => undefined).then(() => {
        this.queued = null;
        return this.start();
      });
      this.queued = after;
      return after;
    }
    return this.start();
  }

  touched(): void {
    this.marks = { items: null, deltas: null };
    this.written = null;
    this.writtenDeltas.clear();
  }

  async follow<T extends { items: readonly string[]; delta: string }>(write: () => Promise<T>): Promise<T> {
    const itemsDir = join(this.root, "items");
    this.writing += 1;
    if (this.writing > 1) this.overlapped = true;
    let before: string | null = null;
    if (!this.overlapped && this.current !== null) {
      const key = (await markOf(itemsDir)).key;
      if (key !== null && (key === this.listedKey || key === this.written?.key)) before = key;
    }
    let done: T;
    try {
      done = await write();
    } catch (error) {

      const after = before === null ? null : (await markOf(itemsDir)).key;
      this.ended(after !== null && after === before ? { key: after, items: [], delta: null } : null);
      throw error;
    }
    const after = before === null ? null : (await markOf(itemsDir)).key;
    this.ended(after === null ? null : { key: after, items: done.items, delta: done.delta });
    return done;
  }

  private ended(followed: { key: string; items: readonly string[]; delta: string | null } | null): void {
    const alone = !this.overlapped;
    this.writing -= 1;
    if (this.writing === 0) this.overlapped = false;
    if (followed === null || !alone) {
      this.touched();
      return;
    }
    this.written = { key: followed.key, names: [...(this.written?.names ?? []), ...followed.items] };
    if (followed.delta !== null) {
      this.writtenDeltas.add(followed.delta);

      this.marks.deltas = null;
    }
  }

  unsaid(now: KnowledgeSnapshot, reader: string): LeftOut[] {
    const failing = new Map([...now.unreadable].map(([name, error]) => [join(this.root, "items", name), error.message] as const));
    if (now.substrateError) failing.set(join(this.root, "mixle-substrate", "items.jsonl"), now.substrateError.message);
    let said = this.said.get(reader);
    if (!said) this.said.set(reader, (said = new Map()));
    for (const path of [...said.keys()]) if (!failing.has(path)) said.delete(path);
    const fresh: LeftOut[] = [];
    for (const [path, because] of failing) {
      if (said.get(path) === because) continue;
      said.set(path, because);
      fresh.push({ path, because });
    }
    return fresh;
  }

  private start(): Promise<KnowledgeSnapshot> {
    const run = this.read().finally(() => {
      if (this.running === run) this.running = null;
    });
    this.running = run;
    return run;
  }

  private async read(): Promise<KnowledgeSnapshot> {
    const now = Date.now();
    const deltasDir = join(this.root, "deltas");
    const itemsDir = join(this.root, "items");
    const substratePath = join(this.root, "mixle-substrate", "items.jsonl");
    const [deltasMark, itemsMark, substrateMark] = await Promise.all([markOf(deltasDir), markOf(itemsDir), markOf(substratePath)]);

    const retry = await this.failedFilesChanged(itemsDir);
    const recent = itemsMark.key !== null && now - this.listedAt.items < RELIST_MS && !retry;

    const itemsKnown = recent && itemsMark.key === this.marks.items && !this.written?.names.length;

    const written = !itemsKnown && recent && this.written !== null && itemsMark.key === this.written.key ? this.written : null;
    const deltasKnown = deltasMark.key !== null && deltasMark.key === this.marks.deltas && now - this.listedAt.deltas < RELIST_MS;
    if (this.current !== null && (itemsKnown || written?.names.length === 0) && deltasKnown && substrateMark.key === this.substrate.key) return this.current;

    let changed = this.current === null;
    let itemsChanged = this.current === null;

    const deltasListed = !deltasKnown;
    const deltaNames = deltasListed ? await listJson(deltasDir, byDeltaNumber) : this.deltaNames;

    const known = new Set(this.deltaNames);
    const followed = written !== null && !deltaNames.some((name) => !known.has(name) && !this.writtenDeltas.has(name)) ? written : null;
    let itemNames: string[] | null = null;
    if (!itemsKnown && followed === null) {

      this.written = null;
      this.listedKey = itemsMark.key;
      this.itemListings += 1;
      itemNames = await listJson(itemsDir);
    }
    if (deltasListed) this.listedAt.deltas = now;
    if (itemNames !== null) this.listedAt.items = now;

    if (itemNames !== null) {
      const listed = new Set(itemNames);
      let lost = false;
      for (const name of [...this.byName.keys()]) {
        if (listed.has(name)) continue;
        this.byName.delete(name);
        lost = true;
      }
      for (const name of [...this.failures.keys()]) {
        if (!listed.has(name)) {
          this.failures.delete(name);
          itemsChanged = true;

          lost = true;
        }
      }
      const unread = itemNames.filter((name) => !this.byName.has(name));
      const reads = await readEach(unread, (name) => this.readItem(itemsDir, name));
      for (const [index, name] of unread.entries()) {
        const read = reads[index]!;
        const failedBefore = this.failures.get(name);
        if ("item" in read) {
          this.byName.set(name, read.item);
          this.failures.delete(name);
          itemsChanged = true;
        } else if ("error" in read) {
          if (failedBefore?.error.message !== read.error.message) itemsChanged = true;
          this.failures.set(name, { error: read.error, mark: read.mark });
        } else if (failedBefore) {
          this.failures.delete(name);
          itemsChanged = true;
        }
      }
      if (lost) {
        itemsChanged = true;
        this.historyStale = true;
      }
      this.names = itemNames.filter((name) => this.byName.has(name));
    } else if (followed !== null && followed.names.length > 0) {

      const adding = followed.names.filter((name) => !this.byName.has(name));
      const reads = await readEach(adding, (name) => this.readItem(itemsDir, name));
      for (const [index, name] of adding.entries()) {
        const read = reads[index]!;
        if ("item" in read) {
          this.byName.set(name, read.item);
          this.failures.delete(name);
          inNameOrder(this.names, name);
          itemsChanged = true;
        } else if ("error" in read) {
          this.failures.set(name, { error: read.error, mark: read.mark });
          itemsChanged = true;
        }
      }

      const taken = new Set(followed.names);
      if (this.written !== null) this.written = { key: this.written.key, names: this.written.names.filter((name) => !taken.has(name)) };
    }

    if (substrateMark.key !== this.substrate.key) {
      try {
        const items = substrateMark.key === "absent" ? [] : (await readMixleItems(this.root)).map((item) => sealKnowledgeItem(item));
        this.substrate = { key: substrateMark.key, items, error: null };
      } catch (error) {
        this.substrate = { key: substrateMark.key, items: [], error: error instanceof Error ? error : new Error(String(error)) };
      }
      itemsChanged = true;
      this.historyStale = true;
    }
    changed ||= itemsChanged;

    const items = itemsChanged || this.current === null
      ? Object.freeze([...this.names.map((name) => this.byName.get(name)!), ...this.substrate.items])
      : this.current.items;

    let deltasChanged = false;
    if (deltasListed) {
      const sameStart = this.deltaNames.length <= deltaNames.length && this.deltaNames.every((name, index) => deltaNames[index] === name);
      if (!sameStart || !(await this.tailUnchanged(deltasDir))) {
        this.historyStale = true;
        deltasChanged = true;
      } else if (deltaNames.length > this.deltaNames.length) {
        deltasChanged = true;
      }
    }

    const replay = this.historyStale || (this.historyError !== null && (deltasChanged || itemsChanged));
    const unreadDeltas = replay ? deltaNames : deltaNames.slice(this.deltaNames.length);
    if (replay || (deltasChanged && this.historyError === null)) {
      changed = true;
      const identities = new Map<string, string>();
      try {
        const raws = await readEach(unreadDeltas, async (name) => {
          const path = join(deltasDir, name);
          const identity = (await markOf(path)).key;
          if (identity !== null) identities.set(name, identity);
          this.deltaFilesRead += 1;
          return JSON.parse(await readFile(path, "utf8")) as unknown;
        });

        const unread = new Set([...this.failures.keys()].map((name) => name.replace(/\.json$/, "")));
        if (replay) {
          this.historyReplays += 1;

          this.history = raws.length === 0 ? [] : await validateKnowledgeDeltaHistory(items, raws, yieldToRequests, unread);
        } else {
          this.history = [...this.history, ...await extendKnowledgeDeltaHistory(items, this.history, raws, yieldToRequests, unread)];
        }
        this.historyError = null;
      } catch (error) {
        this.history = [];
        this.historyError = error instanceof Error ? error : new Error(String(error));
      }
      this.historyStale = false;
      this.deltaNames = deltaNames;
      for (const name of unreadDeltas) this.writtenDeltas.delete(name);
      await this.rememberTail(deltasDir, identities);
    }

    if (changed) {
      versions += 1;
      const retired = new Set<string>();
      if (this.historyError === null) for (const delta of this.history) for (const id of delta.supersede_item_ids ?? []) retired.add(id);
      this.current = {
        items,
        unreadable: new Map([...this.failures].map(([name, failed]) => [name, failed.error] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
        substrateError: this.substrate.error,
        deltas: this.historyError === null ? Object.freeze([...this.history]) : null,
        historyError: this.historyError,
        retired,
        version: versions,
      };
    }

    const settled = (mark: Mark): string | null => (mark.key !== null && mark.mtimeMs <= now - SETTLED_MS ? mark.key : null);
    this.marks = { items: settled(itemsMark), deltas: settled(deltasMark) };
    return this.current!;
  }

  private async readItem(dir: string, name: string): Promise<ItemRead> {
    const path = join(dir, name);

    const failed = async (error: unknown): Promise<ItemRead> =>
      ({ error: error instanceof Error ? error : new Error(String(error)), mark: (await markOf(path)).key });
    let raw: string;
    try {
      raw = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { gone: true };
      return failed(error);
    }
    this.itemFilesRead += 1;
    try {

      return { item: sealKnowledgeItem(JSON.parse(raw), "bundle.items[0]") };
    } catch (error) {
      return failed(error);
    }
  }

  private async failedFilesChanged(dir: string): Promise<boolean> {
    for (const [name, failed] of this.failures) {
      if ((await markOf(join(dir, name))).key !== failed.mark) return true;
    }
    return false;
  }

  private async tailUnchanged(dir: string): Promise<boolean> {
    for (const [name, identity] of this.deltaTail) {
      if ((await markOf(join(dir, name))).key !== identity) return false;
    }
    return true;
  }

  private async rememberTail(dir: string, read: ReadonlyMap<string, string>): Promise<void> {
    const before = new Map(this.deltaTail);
    this.deltaTail.clear();
    for (const name of this.deltaNames.slice(-TAIL_CHECKED)) {
      const identity = read.get(name) ?? before.get(name) ?? (await markOf(join(dir, name))).key;
      if (identity !== null) this.deltaTail.set(name, identity);
    }
  }
}

const stores = new Map<string, KnowledgeStoreCache>();

export function knowledgeStoreAt(root: string): KnowledgeStoreCache {
  const key = resolve(root);
  let held = stores.get(key);
  if (!held) {
    held = new KnowledgeStoreCache(key);
    stores.set(key, held);
  }
  return held;
}

export function forgetKnowledgeStores(): void {
  stores.clear();
}
