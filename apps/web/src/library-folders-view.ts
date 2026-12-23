import type { AddedFolder, RemovedFolder } from "./gateway.js";
import { dateIn, t } from "./i18n.js";
import { iconButton } from "./icons.js";

/**
 * The folders the daemon keeps in step, and taking one off the list.
 *
 * Every folder somebody added was checked every quarter of an hour and read again whenever it changed,
 * for good, and nothing in the app said which folders those were or offered a way to stop one: a folder
 * added by mistake, or one full of somebody else's files, went on being read into the store. Removing
 * asks first, and says what is kept.
 */
export interface AddedFoldersSource {
  listAddedFolders(): Promise<AddedFolder[] | null>;
  removeAddedFolder(path: string): Promise<RemovedFolder>;
  /**
   * Read a folder now rather than at its next check; resolves once the read is queued.
   *
   * A file saved into a watched folder waited up to a quarter of an hour to be found, and nothing
   * here could say "now" to the folder somebody had just changed.
   */
  readFolderNow?(path: string): Promise<void>;
}

export interface AddedFoldersView {
  refresh(): Promise<void>;
  destroy(): void;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = ""): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  node.textContent = text;
  if (cls) node.className = cls;
  return node;
};

const button = (label: string, action: () => void, cls = "secondary"): HTMLButtonElement => {
  const made = el("button", label, cls);
  made.type = "button";
  made.addEventListener("click", action);
  return made;
};

function nameOf(path: string): string {
  const parts = path.replace(/\/+$/, "").split("/");
  return parts[parts.length - 1] || path;
}

/**
 * A moment as the rest of the Library says it: "Sep 29, 2:35 PM", and the year only when it is not this
 * one. Each folder said "Last read 9/29/2026, 2:35:00 PM" -- to the second, in the one list whose files
 * were "read Sep 29, 2026" and whose reads were "Done · 07:24 AM" (2026-09-30).
 */
export function listMoment(at: Date, now: Date = new Date()): string {
  return dateIn(at, {
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" as const }),
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
}

/**
 * What was added, less a file inside a folder that is listed too.
 *
 * "Read again" on one picture of an added folder recorded the picture as a folder of its own, and it was
 * listed here beside the folder holding it (2026-09-30). The daemon records no such file now; those
 * recorded before are the folder's, and are not listed again.
 */
export function ownRoots(folders: readonly AddedFolder[]): AddedFolder[] {
  const holders = folders.filter((folder) => folder.kind !== "file").map((folder) => `${folder.path.replace(/\/+$/, "")}/`);
  return folders.filter((folder) => folder.kind !== "file" || !holders.some((holder) => folder.path.startsWith(holder)));
}

/** Where a folder stands, in one line. */
export function folderStatus(folder: AddedFolder): string {
  if (folder.kind === "missing") return t("library.folderMissing");
  if (folder.job) return folder.job.state === "queued" ? t("library.jobQueued") : t("library.folderBeingRead");
  if (folder.held) return t("library.folderStopped");
  if (folder.due) return t("library.folderChanged");
  if (folder.lastReadAt) {
    const when = new Date(folder.lastReadAt);
    return t("library.folderLastRead", { when: Number.isNaN(when.getTime()) ? folder.lastReadAt : listMoment(when) });
  }
  return t("library.folderNeverRead");
}

/**
 * What the folder's last read could not read: one line, opening to each file and why.
 *
 * The daemon had been retrying two PDFs in a watched folder for a day, on a schedule and with a reason
 * for each, while the Library said only when the folder was last read.
 */
function unreadNote(unread: NonNullable<AddedFolder["unread"]>): HTMLElement {
  const count = unread.files.length + unread.more;
  const when = unread.nextAt === null ? null : new Date(unread.nextAt);
  const details = el("details", "", "added-folder-unread");
  details.append(el("summary", unread.nextAt === null
    ? t("library.folderUnreadAttention", { count })
    : t("library.folderUnreadRetry", { count, when: when && !Number.isNaN(when.getTime()) ? dateIn(when) : unread.nextAt })));
  const list = el("ul");
  for (const file of unread.files) list.append(el("li", file.because ? t("library.folderUnreadFile", { path: file.path, because: file.because }) : file.path));
  if (unread.more > 0) list.append(el("li", t("library.folderUnreadMore", { count: unread.more }), "muted"));
  details.append(list);
  return details;
}

/** Files that are not what they claim to be, or are damaged: said once, with why, and no retry promised. */
function unreadableNote(unreadable: NonNullable<AddedFolder["unreadable"]>): HTMLElement {
  const details = el("details", "", "added-folder-unread added-folder-unreadable");
  details.append(el("summary", t("library.folderUnreadable", { count: unreadable.files.length + unreadable.more })));
  const list = el("ul");
  for (const file of unreadable.files) list.append(el("li", file.because ? t("library.folderUnreadFile", { path: file.path, because: file.because }) : file.path));
  if (unreadable.more > 0) list.append(el("li", t("library.folderUnreadMore", { count: unreadable.more }), "muted"));
  details.append(list);
  return details;
}

export function mountAddedFolders(host: HTMLElement, source: AddedFoldersSource): AddedFoldersView {
  const heading = el("div", "", "catalog-heading");
  heading.append(el("h3", t("library.foldersHeading")), iconButton("refresh", t("library.foldersRefresh"), () => void refresh()));
  const intro = el("p", t("library.foldersIntro"), "muted");
  const status = el("p", "", "muted");
  status.setAttribute("role", "status");
  const list = el("ul", "", "added-folders");
  host.append(heading, intro, status, list);
  let destroyed = false;
  let pending = false;
  /** The folder whose removal is being confirmed, kept across a redraw so a refresh does not close it. */
  let confirming: string | null = null;
  const removing = new Set<string>();
  const reading = new Set<string>();

  const row = (folder: AddedFolder): HTMLLIElement => {
    const item = el("li", "", `added-folder added-folder-${folder.kind}`);
    const line = el("div", "", "added-folder-line");
    const name = el("strong", nameOf(folder.path));
    name.title = folder.path;
    line.append(name, el("span", folderStatus(folder), "muted added-folder-state"));
    const controls = el("div", "", "added-folder-actions");
    if (confirming === folder.path) {
      // The confirmation is the control: a Tauri webview never shows `window.confirm`.
      const ask = el("div", "", "added-folder-confirm");
      ask.append(
        el("p", t("library.folderRemoveQuestion", { name: nameOf(folder.path) })),
        el("p", t("library.folderRemoveExplain"), "muted"),
        button(t("library.folderRemoveConfirm"), () => void remove(folder.path)),
        button(t("library.folderKeep"), () => { confirming = null; draw(shown); }),
      );
      controls.append(ask);
    } else {
      if (source.readFolderNow && folder.kind !== "missing" && !folder.job) {
        const now = button(t("library.folderReadNow"), () => void readNow(folder.path));
        now.disabled = reading.has(folder.path) || removing.has(folder.path);
        controls.append(now);
      }
      const start = button(t("library.folderRemove"), () => { confirming = folder.path; draw(shown); });
      start.disabled = removing.has(folder.path);
      controls.append(start);
    }
    item.append(line, el("p", folder.path, "muted added-folder-path"));
    if (folder.unread) item.append(unreadNote(folder.unread));
    if (folder.unreadable) item.append(unreadableNote(folder.unreadable));
    item.append(controls);
    return item;
  };

  let shown: AddedFolder[] = [];
  const draw = (folders: AddedFolder[]): void => {
    shown = folders;
    list.replaceChildren(...ownRoots(folders).map(row));
  };

  async function readNow(path: string): Promise<void> {
    if (reading.has(path) || !source.readFolderNow) return;
    reading.add(path);
    draw(shown);
    try {
      await source.readFolderNow(path);
      status.textContent = "";
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      reading.delete(path);
      await refresh();
    }
  }

  async function remove(path: string): Promise<void> {
    if (removing.has(path)) return;
    removing.add(path);
    confirming = null;
    draw(shown);
    try {
      const done = await source.removeAddedFolder(path);
      status.textContent = t("library.folderRemoved", { name: nameOf(path), passages: done.passagesKept });
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      removing.delete(path);
      await refresh();
    }
  }

  async function refresh(): Promise<void> {
    if (destroyed || pending) return;
    pending = true;
    try {
      const folders = await source.listAddedFolders();
      if (folders === null) {
        intro.textContent = t("library.foldersUnavailable");
        draw([]);
        return;
      }
      intro.textContent = folders.length === 0 ? t("library.foldersNone") : t("library.foldersIntro");
      if (confirming !== null && !folders.some((folder) => folder.path === confirming)) confirming = null;
      draw(folders);
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      pending = false;
    }
  }

  void refresh();
  return {
    refresh,
    destroy() {
      destroyed = true;
      host.replaceChildren();
    },
  };
}
