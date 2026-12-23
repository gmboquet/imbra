/**
 * What a drop actually carried, and what to do when it carried no location.
 *
 * A browser hands a page the *bytes* of a dropped file and deliberately withholds where it came from.
 * The daemon reads from disk by path, so a drop with no path is unreadable — but it is not a dead end:
 * exactly one fact is missing, which folder the file sits in, and that is a question with an answer.
 * Naming the folder is also what grants access to it, so the same answer settles both.
 *
 * Nothing here touches a disk. It says what was dropped, where a granted folder would put it, and what
 * to ask.
 */
import { count } from "./presentation.js";

const FILE_URI = /^file:\/\//i;

/**
 * A dropped file whose location was withheld but whose contents were not.
 *
 * Exactly what a `File` is, narrowed to the two things worth having: what it is called, because every
 * decoder dispatches on the extension, and how to get the bytes, because the bytes are the file.
 */
export type CarriedFile = {
  readonly name: string;
  readonly size?: number;
  readonly relativePath?: string;
  slice?(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> };
  /**
   * What the browser took it for, which is what a thumbnail's blob needs to be labelled with.
   *
   * Absent when the browser had no guess, which is ordinary for an extension it does not know.
   */
  readonly type?: string;
  arrayBuffer(): Promise<ArrayBuffer>;
};

export type Dropped = {
  /** Where the shell said the files are. Readable straight away. */
  readonly paths: readonly string[];
  /**
   * The names of files whose location the drop withheld, and only those.
   *
   * Empty whenever `paths` holds anything: the two describe the same drop from different sources, and
   * a caller acting on both would read every file twice.
   */
  readonly names: readonly string[];
  /**
   * Those same files, with their contents.
   *
   * A drop that withheld the location did not withhold the file — the bytes are right there, and they
   * are what the daemon needs. Carrying them beside the names is what lets a browser hand over the file
   * itself rather than interrogate somebody about where it lives.
   */
  readonly carried: readonly CarriedFile[];
};

/** A `File` as a drop presents one: a name always, and a path only where the shell discloses it. */
type Transferred = {
  readonly name?: unknown;
  readonly path?: unknown;
  readonly type?: unknown;
  readonly arrayBuffer?: unknown;
  /**
   * Byte length, when the drop declared one.
   *
   * Read so a folder is not mistaken for a file with nothing in it. A directory arrives in `files`
   * alongside real files and reports zero, and treating it as carried would upload an empty artifact
   * under the folder's name.
   */
  readonly size?: unknown;
};

export type TransferLike = {
  readonly items?: ArrayLike<{ getAsEntry?: () => EntryLike | null; webkitGetAsEntry?: () => EntryLike | null }> | null;
  readonly files?: ArrayLike<Transferred> | null | undefined;
  readonly getData?: (format: string) => string;
};

/** Structural subset of the browser directory API, also usable in deterministic tests. */
export type EntryLike = {
  readonly name: string;
  readonly isDirectory: boolean;
  readonly isFile: boolean;
  file?: (success: (file: CarriedFile) => void, failure: (error: unknown) => void) => void;
  createReader?: () => { readEntries: (success: (entries: EntryLike[]) => void, failure: (error: unknown) => void) => void };
};

export type FolderDrop = Dropped & { issues: Array<{ path: string; message: string }> };

/** Capture directory handles synchronously during the drop event, then visit every page.
 * Bytes are not read here. Each directory page and file handle has a deadline, cancellation
 * remains available between entries, and failed subfolders do not discard readable siblings.
 */
export async function readFolderDrop(transfer: TransferLike | null | undefined, {
  signal, maxEntries = 100_000, maxDepth = 64, timeoutMs = 10_000,
}: { signal?: AbortSignal; maxEntries?: number; maxDepth?: number; timeoutMs?: number } = {}): Promise<FolderDrop> {
  for (const value of [maxEntries, maxDepth, timeoutMs]) {
    if (!Number.isSafeInteger(value) || value < 1) throw new Error("Folder discovery bounds must be positive integers.");
  }
  const base = readDrop(transfer);
  const issues: FolderDrop["issues"] = [];
  if (base.paths.length > 0) return { ...base, issues };
  // Calling these after an await loses access to the drag data store in browsers.
  const entries = Array.from(transfer?.items ?? []).flatMap((item) => {
    try {
      const entry = item.getAsEntry?.() ?? item.webkitGetAsEntry?.();
      return entry ? [entry] : [];
    } catch (error) {
      issues.push({ path: "Dropped item", message: String(error) });
      return [];
    }
  });
  if (!entries.some((entry) => entry.isDirectory)) return { ...base, issues };
  const carried: CarriedFile[] = [];
  let visited = 0;
  const check = (): void => { if (signal?.aborted) throw new DOMException("Folder discovery cancelled", "AbortError"); };
  const callback = <T>(start: (done: (value: T) => void, fail: (error: unknown) => void) => void): Promise<T> =>
    new Promise((resolve, reject) => {
      const finish = (error: unknown, value?: T): void => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        if (error) reject(error); else resolve(value as T);
      };
      const cancel = (): void => finish(new DOMException("Folder discovery cancelled", "AbortError"));
      const timer = setTimeout(() => finish(new Error("Folder access timed out")), timeoutMs);
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) { cancel(); return; }
      try { start((value) => finish(null, value), (error) => finish(error)); } catch (error) { finish(error); }
    });
  const visit = async (entry: EntryLike, parent: string, depth: number): Promise<void> => {
    check();
    if (++visited > maxEntries) throw new Error(`Folder discovery stopped at ${maxEntries} entries. Add smaller folders to continue.`);
    const path = parent ? `${parent}/${entry.name}` : entry.name;
    try {
      if (depth > maxDepth) throw new Error(`Folder depth exceeds ${maxDepth}`);
      if (!entry.name || entry.name === "." || entry.name === ".." || /[\\/\0]/.test(entry.name)) throw new Error("Invalid folder entry name");
      if (entry.isFile && entry.file) {
        const file = await callback<CarriedFile>((done, fail) => entry.file!(done, fail));
        carried.push({ name: file.name, ...(file.size !== undefined ? { size: file.size } : {}),
          ...(file.type !== undefined ? { type: file.type } : {}), relativePath: path, arrayBuffer: () => file.arrayBuffer(),
          ...(file.slice ? { slice: (start: number, end: number) => file.slice!(start, end) } : {}) });
      } else if (entry.isDirectory && entry.createReader) {
        const reader = entry.createReader();
        while (true) {
          check();
          const page = await callback<EntryLike[]>((done, fail) => reader.readEntries(done, fail));
          if (page.length === 0) break;
          for (const child of page) await visit(child, path, depth + 1);
        }
      } else throw new Error("This entry cannot be read by the browser");
    } catch (error) {
      if (signal?.aborted || visited > maxEntries) throw error;
      issues.push({ path, message: error instanceof Error ? error.message : String(error) });
    }
  };
  try { for (const entry of entries) await visit(entry, "", 0); }
  catch (error) {
    if (signal?.aborted) throw error;
    issues.push({ path: "Folder import", message: error instanceof Error ? error.message : String(error) });
  }
  return { paths: [], names: carried.map((file) => file.relativePath ?? file.name), carried, issues };
}

const NOTHING: Dropped = { paths: [], names: [], carried: [] };

/**
 * Percent-decoding matters: a folder with a space arrives as `%20` and would otherwise be looked up
 * under a name nobody has.
 */
const pathOfURI = (line: string): string | null => {
  try {
    return decodeURIComponent(new URL(line).pathname);
  } catch {
    return null;
  }
};

/** Read a drop, preferring a real path and falling back to the names of what arrived without one. */
export const readDrop = (transfer: TransferLike | null | undefined): Dropped => {
  if (!transfer) return NOTHING;
  const files = Array.from(transfer.files ?? []);

  const disclosed = files.flatMap((file) =>
    typeof file.path === "string" && file.path !== "" ? [file.path] : [],
  );
  if (disclosed.length > 0) {
    /*
     * A path *and* the bytes, when the drop gave both.
     *
     * This used to return the path and throw the `File` objects away, which cost a permission the
     * caller did not need to spend. A path sends the read to the daemon, and the daemon is a
     * command-line process: macOS attributes it to whichever shell started it, so reading anything in
     * Downloads, Desktop or Documents is refused with `EPERM` and there is no prompt to grant, because
     * TCC only ever prompts for a bundled application. The desktop shell *is* one and can be granted;
     * the daemon it delegates to never can. Sending a path moved the read to the process that cannot
     * ask.
     *
     * The bytes are already here — the drop handed them over. So both are carried and the caller
     * prefers whichever it can use, which for a file is always the bytes.
     *
     * Size is the discriminator. A folder arrives in `files` too, with nothing to read; carrying it as
     * though it had bytes would upload an empty artifact and call it the folder somebody dropped.
     */
    const alsoCarried = files.flatMap((file) =>
      typeof file.name === "string" && file.name !== ""
        && typeof file.arrayBuffer === "function"
        && typeof file.size === "number" && file.size > 0
        ? [file as unknown as CarriedFile]
        : [],
    );
    return { paths: disclosed, names: [], carried: alsoCarried };
  }

  const list = transfer.getData?.("text/uri-list") || transfer.getData?.("text/plain") || "";
  const located = list
    .split(/[\r\n]+/)
    .filter((line) => FILE_URI.test(line.trim()))
    .flatMap((line) => {
      const path = pathOfURI(line.trim());
      return path === null ? [] : [path];
    });
  if (located.length > 0) return { paths: located, names: [], carried: [] };

  // A file is worth carrying only if it can say what it is called and produce its bytes; one that
  // cannot do both is not something anything downstream could read.
  const carried = files.flatMap((file) =>
    typeof file.name === "string" && file.name !== "" && typeof file.arrayBuffer === "function"
      ? [file as unknown as CarriedFile]
      : [],
  );
  return {
    paths: [],
    names: files.flatMap((file) =>
      typeof file.name === "string" && file.name !== "" ? [file.name] : [],
    ),
    carried,
  };
};

/**
 * Where a granted folder puts one dropped name, or `null` when it puts it nowhere.
 *
 * The folder is the permission, so the name must not be able to walk out of it: only the last segment
 * survives, and `.` and `..` are refused outright. A file's own name cannot contain a separator, but
 * this string arrives from outside the application, and a name that could climb would turn "read my
 * Downloads folder" into "read anything on this machine".
 */
export const withinGrant = (folder: string, name: string): string | null => {
  const granted = folder.trim();
  if (granted === "") return null;
  const leaf = name.trim().split(/[\\/]/).filter(Boolean).pop() ?? "";
  if (leaf === "" || leaf === "." || leaf === "..") return null;
  // The separator the granted folder is already written with, so a Windows path stays one.
  const separator = granted.includes("\\") && !granted.includes("/") ? "\\" : "/";
  return `${granted.replace(/[\\/]+$/, "")}${separator}${leaf}`;
};

/** Every dropped name, placed inside the granted folder. Names it cannot place are dropped. */
export const grantedPaths = (folder: string, names: readonly string[]): string[] =>
  names.flatMap((name) => {
    const path = withinGrant(folder, name);
    return path === null ? [] : [path];
  });

export type PermissionRequest = { readonly heading: string; readonly detail: string };

/**
 * What to ask for, in the words of the drop that raised it.
 *
 * The file is named because it is the one thing the reader has to go and find, and the reason is
 * stated because "choose a folder" out of nowhere reads as the application being difficult rather than
 * as the drop having arrived incomplete.
 */
export const permissionRequest = (names: readonly string[]): PermissionRequest => {
  const first = names[0];
  const subject = names.length === 1 && first !== undefined ? first : count(names.length, "file");
  return {
    heading: names.length === 1 ? `Which folder is ${subject} in?` : `Which folder are those ${subject} in?`,
    detail:
      `The drop carried ${names.length === 1 ? "the file" : "the files"} but not the location, which is ` +
      "all a browser is allowed to hand over. Nothing on this machine is read without a path, so " +
      "choosing that folder is what gives this window access to it.",
  };
};
