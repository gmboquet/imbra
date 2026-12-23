/**
 * The files the knowledge store holds passages of, listed where somebody adds files.
 *
 * The Library's "Your files, ready to use" asked for files above an import box and listed none of the
 * files already read: twenty-three files dropped into chats and read into ninety passages appeared
 * nowhere in it, and the only way to learn what the store held was to search it for something already
 * known to be there. The daemon groups every standing passage by the file it came from
 * (`imbra.app:stored_files`); this draws that list, newest first, with each file's facts one press away.
 */
import { t } from "./i18n.js";

/** One file the store holds passages of. */
export interface StoredFile {
  path: string;
  name: string;
  /** Read from a folder somebody added, or dropped into or sent with a chat message. */
  origin: "folder" | "chat";
  /** The added folder a folder's file was read from; null for a chat's. */
  folder: string | null;
  passages: number;
  modality: string;
  /** When its newest standing passage was written; "" when the daemon did not say. */
  readAt: string;
}

export interface StoredFiles {
  /** Whether the daemon published the list at all; an older one does not, which is not "nothing stored". */
  present: boolean;
  total: number;
  passages: number;
  files: StoredFile[];
  historyPassages: number;
  unfiled: number;
}

const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const record = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

export function readStoredFiles(raw: unknown): StoredFiles {
  const root = record(raw);
  const rows = root !== null && Array.isArray(root["files"]) ? (root["files"] as unknown[]) : [];
  return {
    present: root !== null,
    total: count(root?.["total"]),
    passages: count(root?.["passages"]),
    historyPassages: count(root?.["history_passages"]),
    unfiled: count(root?.["unfiled"]),
    files: rows.flatMap((entry): StoredFile[] => {
      const row = record(entry);
      const path = text(row?.["path"]);
      if (row === null || !path.startsWith("/")) return [];
      const folder = text(row["folder"]);
      return [{
        path,
        name: text(row["name"]) || path.slice(path.lastIndexOf("/") + 1),
        origin: row["origin"] === "chat" ? "chat" : "folder",
        folder: folder === "" ? null : folder,
        passages: count(row["passages"]),
        modality: text(row["modality"]) || "text",
        readAt: text(row["read_at"]),
      }];
    }),
  };
}

/** Rows shown before "Show all", so the import controls under the list stay in reach. */
export const FIRST_ROWS = 8;

export interface StoredFilesOptions {
  /** Open the file's facts; left out, the rows have no button. */
  showFacts?: (file: StoredFile) => void;
  /**
   * Read the chosen files again, with the model named or, for null, the one Settings › Readers names.
   * Left out, rows cannot be chosen. Resolves once the reads are queued.
   */
  readAgain?: (files: StoredFile[], model: string | null) => Promise<void>;
  /** The models a file may be read again with, as `provider:model` and the name to show. */
  readAgainModels?: ReadonlyArray<{ value: string; label: string }>;
  /** The name of the model Settings › Readers reads pictures with now, for the list's first entry. */
  readerNow?: string;
  /**
   * Files the store holds whose name answers what was typed, beyond the newest the list was given.
   *
   * The Library is given the newest three hundred files and the count of all of them. With 2,308 held,
   * the filter searched those three hundred, found nothing for the other 2,008, and the button under
   * them offered to "Show all 300". Left out, the filter reaches only the list, as it did.
   */
  findFiles?: (text: string) => Promise<StoredFile[]>;
}

/** What each host is showing, kept across redraws: the list is rebuilt on every refresh. */
const shown = new WeakMap<HTMLElement, { all: boolean }>();
/** The list each host was last given, for the listeners made on its first draw. */
const latest = new WeakMap<HTMLElement, { stored: StoredFiles; options: StoredFilesOptions }>();
/** The files chosen in each host, by path, kept through the refreshes that redraw the rows. */
const chosen = new WeakMap<HTMLElement, Set<string>>();
/** What the store answered for what was typed, beyond the list, and the lookup waiting to be made. */
const foundBeyond = new WeakMap<HTMLElement, { query: string; files: StoredFile[] }>();
const lookups = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

/** Whether a row matches what was typed into the filter, by its name or the folder it came from. */
export function matchesFilter(file: StoredFile, filter: string): boolean {
  const wanted = filter.trim().toLowerCase();
  if (wanted === "") return true;
  return file.name.toLowerCase().includes(wanted) || (file.folder ?? "").toLowerCase().includes(wanted);
}

/**
 * Draw the list into `host`.
 *
 * The summary, the filter and the list are made once and then updated in place, so a filter being
 * typed into keeps its words and its focus through the refresh that arrives mid-word.
 */
/**
 * Where a file is, in the words a list can hold: the folder added to the Library, and when the file is
 * deeper in it, the last two folders it is in. A folder read of slides listed "slide-7.png · 202608" a
 * dozen times over, one for each deck it held (2026-09-30).
 */
export function folderWords(folder: string, path: string): string {
  const root = folder.replace(/\/+$/, "");
  const name = root.slice(root.lastIndexOf("/") + 1);
  if (!path.startsWith(`${root}/`)) return name;
  const within = path.slice(root.length + 1).split("/").slice(0, -1);
  if (within.length === 0) return name;
  return `${name} › ${within.length > 2 ? "…/" : ""}${within.slice(-2).join("/")}`;
}

export function renderStoredFiles(host: HTMLElement, stored: StoredFiles, options: StoredFilesOptions = {}): void {
  host.hidden = !stored.present;
  if (!stored.present) return;
  latest.set(host, { stored, options });
  const redraw = (): void => {
    const now = latest.get(host);
    if (now) renderStoredFiles(host, now.stored, now.options);
  };
  let summary = host.querySelector<HTMLParagraphElement>(".stored-files-summary");
  let filter = host.querySelector<HTMLInputElement>(".stored-files-filter");
  let list = host.querySelector<HTMLUListElement>(".stored-files");
  let more = host.querySelector<HTMLButtonElement>(".stored-files-more");
  let actions = host.querySelector<HTMLDivElement>(".stored-files-actions");
  if (summary === null || filter === null || list === null || more === null || actions === null) {
    host.replaceChildren();
    summary = document.createElement("p");
    summary.className = "muted stored-files-summary";
    summary.setAttribute("role", "status");
    filter = document.createElement("input");
    filter.type = "search";
    filter.className = "stored-files-filter";
    filter.placeholder = t("library.filterStoredFiles");
    filter.setAttribute("aria-label", t("library.filterStoredFiles"));
    list = document.createElement("ul");
    list.className = "stored-files";
    more = document.createElement("button");
    more.type = "button";
    more.className = "secondary button-small stored-files-more";
    filter.addEventListener("input", redraw);
    more.addEventListener("click", () => {
      const state = shown.get(host) ?? { all: false };
      shown.set(host, { all: !state.all });
      redraw();
    });
    actions = document.createElement("div");
    actions.className = "stored-files-actions";
    actions.hidden = true;
    const count = document.createElement("span");
    count.className = "stored-files-chosen";
    const withLabel = document.createElement("label");
    withLabel.className = "muted";
    withLabel.textContent = t("library.readAgainWith");
    const model = document.createElement("select");
    model.className = "stored-files-model";
    model.id = "stored-files-model";
    withLabel.htmlFor = model.id;
    const again = document.createElement("button");
    again.type = "button";
    again.className = "button-small stored-files-again";
    again.textContent = t("library.readAgain");
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "secondary button-small stored-files-clear";
    clear.textContent = t("library.clearChoice");
    clear.addEventListener("click", () => { chosen.get(host)?.clear(); redraw(); });
    again.addEventListener("click", () => {
      const now = latest.get(host);
      const picked = chosen.get(host);
      if (!now?.options.readAgain || !picked || picked.size === 0) return;
      const files = [...now.stored.files, ...(foundBeyond.get(host)?.files ?? [])].filter((file, at, all) =>
        picked.has(file.path) && all.findIndex((other) => other.path === file.path) === at);
      again.disabled = true;
      void now.options.readAgain(files, model.value === "" ? null : model.value).finally(() => {
        again.disabled = false;
        picked.clear();
        redraw();
      });
    });
    actions.append(count, withLabel, model, again, clear);
    host.append(summary, filter, actions, list, more);
  }
  // The files, and only the files: passages a run contributed or history supplied are facts, and Info
  // lists them. Said here they were two more sentences about things this list does not show.
  summary.textContent = stored.total === 0 ? t("library.nothingStoredYet") : t("library.storedFilesSummary", { files: stored.total, passages: stored.passages });

  /*
   * Beyond the newest the list was given: asked of the store once the typing pauses, and kept to files
   * whose name or folder answers what was typed, as the rows above it are.
   */
  const query = filter.value.trim();
  const beyond = stored.total > stored.files.length && options.findFiles !== undefined;
  const held = foundBeyond.get(host);
  if (beyond && query !== "" && held?.query !== query) {
    const waiting = lookups.get(host);
    if (waiting !== undefined) clearTimeout(waiting);
    const find = options.findFiles!;
    lookups.set(host, setTimeout(() => {
      lookups.delete(host);
      void find(query).then((files) => {
        if ((host.querySelector<HTMLInputElement>(".stored-files-filter")?.value.trim() ?? "") !== query) return;
        foundBeyond.set(host, { query, files });
        redraw();
      }).catch(() => undefined);
    }, 250));
  }
  const listed = new Set(stored.files.map((file) => file.path));
  const extra = beyond && query !== "" && held?.query === query
    ? held.files.filter((file) => !listed.has(file.path) && matchesFilter(file, query))
    : [];
  const matching = [...stored.files.filter((file) => matchesFilter(file, filter.value)), ...extra];
  const all = shown.get(host)?.all === true || filter.value.trim() !== "";
  const rows = all ? matching : matching.slice(0, FIRST_ROWS);
  // What was chosen and is no longer listed is let go, so the count never names a file nobody can see.
  const picked = chosen.get(host) ?? new Set<string>();
  chosen.set(host, picked);
  for (const path of [...picked]) if (!matching.some((file) => file.path === path) && !stored.files.some((file) => file.path === path)) picked.delete(path);
  // Choosing a file marks its row and repaints the bar, and nothing else: rebuilding the rows would
  // take the focus off the box just ticked, and a second click would land on a row no longer there.
  const bar = actions;
  const choose = options.readAgain !== undefined
    ? (file: StoredFile, on: boolean, row: HTMLLIElement): void => {
        if (on) picked.add(file.path); else picked.delete(file.path);
        if (on) row.dataset["chosen"] = "true"; else delete row.dataset["chosen"];
        paintActions(bar, picked.size, latest.get(host)?.options ?? options);
      }
    : undefined;
  list.replaceChildren(...rows.map((file) => storedFileRow(file, options, picked.has(file.path), choose)));
  paintActions(actions, picked.size, options);
  filter.hidden = stored.files.length <= FIRST_ROWS;
  const hiddenRows = matching.length - rows.length;
  more.hidden = filter.value.trim() !== "" || (hiddenRows <= 0 && shown.get(host)?.all !== true) || stored.files.length <= FIRST_ROWS;
  more.textContent = shown.get(host)?.all === true ? t("library.showFewerFiles")
    : stored.total > stored.files.length ? t("library.showNewestFiles", { count: stored.files.length, total: stored.total })
      : t("library.showAllFiles", { count: stored.files.length });
}

/** The bar that acts on the chosen files: shown while any are chosen. */
function paintActions(actions: HTMLDivElement, count: number, options: StoredFilesOptions): void {
  actions.hidden = count === 0 || options.readAgain === undefined;
  const said = actions.querySelector<HTMLElement>(".stored-files-chosen");
  if (said) said.textContent = t("library.filesChosen", { count });
  const model = actions.querySelector<HTMLSelectElement>(".stored-files-model");
  if (!model) return;
  const entries: Array<[string, string]> = [
    ["", options.readerNow ? t("library.readerFromSettingsNamed", { model: options.readerNow }) : t("library.readerFromSettings")],
    ...(options.readAgainModels ?? []).map((entry): [string, string] => [entry.value, entry.label]),
  ];
  const signature = JSON.stringify(entries);
  if (model.dataset["offered"] !== signature) {
    const held = model.value;
    model.replaceChildren(...entries.map(([value, label]) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = label;
      return option;
    }));
    model.dataset["offered"] = signature;
    model.value = entries.some(([value]) => value === held) ? held : "";
  }
}

function storedFileRow(file: StoredFile, options: StoredFilesOptions, isChosen = false, choose?: (file: StoredFile, on: boolean, row: HTMLLIElement) => void): HTMLLIElement {
  const row = document.createElement("li");
  row.dataset["storedFile"] = file.path;
  if (isChosen) row.dataset["chosen"] = "true";
  if (choose !== undefined) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "stored-file-choose";
    box.checked = isChosen;
    box.setAttribute("aria-label", t("library.chooseFile", { name: file.name }));
    box.addEventListener("change", () => choose(file, box.checked, row));
    row.append(box);
  }
  /*
   * The name is what opens it: a button beside every row said "Open" eight times on the first page, and a
   * name that can be pressed is the one thing to aim at in a list of files.
   */
  const show = options.showFacts;
  const name = document.createElement(show !== undefined ? "button" : "span");
  name.className = "stored-file-name";
  name.textContent = file.name;
  name.title = file.path;
  if (show !== undefined) {
    (name as HTMLButtonElement).type = "button";
    name.dataset["showFacts"] = file.path;
    name.setAttribute("aria-label", t("library.showFileFactsLabel", { name: file.name }));
    name.addEventListener("click", () => show(file));
  }
  const where = file.origin === "chat" ? t("library.fromAChat") : file.folder === null ? "" : folderWords(file.folder, file.path);
  const meta = document.createElement("span");
  meta.className = "muted stored-file-meta";
  const said = [where, t("library.filePassages", { count: file.passages })];
  if (file.readAt !== "" && !Number.isNaN(Date.parse(file.readAt))) said.push(t("library.fileReadAt", { when: file.readAt }));
  meta.textContent = said.filter((part) => part !== "").join(" · ");
  if (file.folder !== null) meta.title = file.path.slice(0, file.path.lastIndexOf("/")) || file.folder;
  row.append(name, meta);
  return row;
}
