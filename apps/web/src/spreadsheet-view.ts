import { cellRef, columnName, type SpreadsheetAccess, type SpreadsheetDocument, type SpreadsheetEdit } from "./spreadsheet-data.js";
import { t } from "./i18n.js";

/**
 * A workbook in the Library, as a table.
 *
 * Read-only unless `editable` is set. When it is, saving overwrites the original on disk: the daemon
 * refuses the write if the file changed after it was opened, and keeps the previous version in the
 * workspace's backups before replacing it. Formula cells are shown with their last computed value and
 * cannot be edited: writing a value over a formula would silently remove it.
 *
 * The Library uses the read-only view.
 */

const PAGE = 200;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", content = ""): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content) node.textContent = content;
  return node;
};

const statusOf = (error: unknown): { status: number; code: string; message: string } => {
  const held = error as { status?: unknown; code?: unknown; message?: unknown } | null;
  return {
    status: typeof held?.status === "number" ? held.status : 0,
    code: typeof held?.code === "string" ? held.code : "",
    message: error instanceof Error ? error.message : "The spreadsheet could not be saved.",
  };
};

export function mountSpreadsheet(host: HTMLElement, path: string, access: SpreadsheetAccess, { editable = false }: { editable?: boolean } = {}): { destroy(): void } {
  let doc: SpreadsheetDocument | null = null;
  let sheetIndex = 0;
  let shownRows = PAGE;
  let active = { row: 0, column: 0 };
  let editing: { row: number; column: number; input: HTMLInputElement } | null = null;
  let saving = false;
  let alive = true;
  /** Pending values by sheet name, then A1 reference. */
  const edits = new Map<string, Map<string, string>>();

  const root = el("div", "sheet");
  const heading = el("div", "sheet-head");
  const tabs = el("div", "sheet-tabs");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", t("library.sheets"));
  const note = el("p", "sheet-note muted");
  const toolbar = el("div", "sheet-toolbar");
  const save = el("button", "", t("library.saveChanges")); save.type = "button";
  const discard = el("button", "secondary", t("library.discard")); discard.type = "button";
  const reload = el("button", "secondary", t("library.reload")); reload.type = "button"; reload.hidden = true;
  const status = el("p", "sheet-status muted"); status.setAttribute("role", "status");
  toolbar.append(save, discard, reload, status);
  save.hidden = discard.hidden = !editable;
  const scroll = el("div", "sheet-scroll");
  const table = el("table", "sheet-grid");
  scroll.append(table);
  const more = el("button", "secondary sheet-more", t("library.showMoreRows")); more.type = "button";
  root.append(heading, tabs, note, toolbar, scroll, more);
  host.append(root);

  const sheet = () => doc?.sheets[sheetIndex] ?? null;
  const pending = (): number => [...edits.values()].reduce((sum, cells) => sum + cells.size, 0);
  const valueAt = (row: number, column: number): string => {
    const current = sheet();
    if (!current) return "";
    return edits.get(current.name)?.get(cellRef(row, column)) ?? current.cells[row]?.[column] ?? "";
  };
  const isFormula = (row: number, column: number): boolean => sheet()?.kinds[cellRef(row, column)] === "formula";

  function say(message: string): void { status.textContent = message; }

  function renderToolbar(): void {
    const changed = pending();
    save.disabled = saving || changed === 0;
    discard.disabled = saving || changed === 0;
    if (!saving && !reload.hidden) return;
    if (!saving) say(!editable ? t("library.readOnly") : changed === 0 ? t("library.clickACellToEdit") : (changed === 1 ? t("library.cellChangedNotSavedYet", { changed }) : t("library.cellsChangedNotSavedYet", { changed })));
  }

  function renderTabs(): void {
    tabs.replaceChildren();
    tabs.hidden = !doc || doc.sheets.length < 2;
    doc?.sheets.forEach((each, index) => {
      const tab = el("button", "sheet-tab", each.name);
      tab.type = "button";
      tab.setAttribute("role", "tab");
      tab.setAttribute("aria-selected", String(index === sheetIndex));
      const changed = edits.get(each.name)?.size ?? 0;
      if (changed) tab.textContent = `${each.name} · ${changed}`;
      tab.addEventListener("click", () => { commit(); sheetIndex = index; shownRows = PAGE; active = { row: 0, column: 0 }; render(); });
      tabs.append(tab);
    });
  }

  function cell(row: number, column: number): HTMLTableCellElement {
    const td = el("td");
    const ref = cellRef(row, column);
    const current = sheet()!;
    td.dataset["cell"] = ref;
    td.textContent = valueAt(row, column);
    td.tabIndex = row === active.row && column === active.column ? 0 : -1;
    const kind = current.kinds[ref];
    if (kind) td.classList.add(`is-${kind}`);
    if (edits.get(current.name)?.has(ref)) td.classList.add("is-edited");
    if (kind === "formula") td.title = editable ? t("library.aFormulaItsLastComputed2") : t("library.aFormulaItsLastComputed");
    td.addEventListener("click", () => {
      if (editing?.row === row && editing.column === column) return; // a click inside the open editor
      focusCell(row, column); startEdit(row, column);
    });
    td.addEventListener("keydown", (event) => onCellKey(event as KeyboardEvent, row, column));
    return td;
  }

  function renderTable(): void {
    const current = sheet();
    table.replaceChildren();
    if (!current) return;
    const head = el("thead");
    const headRow = el("tr");
    headRow.append(el("th", "sheet-corner"));
    for (let column = 0; column < current.columns; column++) {
      const th = el("th", "", columnName(column));
      th.setAttribute("scope", "col");
      headRow.append(th);
    }
    head.append(headRow);
    const body = el("tbody");
    const last = Math.min(current.rows, shownRows);
    for (let row = 0; row < last; row++) {
      const tr = el("tr");
      const th = el("th", "", String(row + 1));
      th.setAttribute("scope", "row");
      tr.append(th);
      for (let column = 0; column < current.columns; column++) tr.append(cell(row, column));
      body.append(tr);
    }
    table.append(head, body);
    more.hidden = current.rows <= shownRows;
    if (!more.hidden) more.textContent = t("library.showMoreRowsOf", { last, rows: current.rows });
  }

  function render(): void {
    if (!alive) return;
    editing = null;
    heading.replaceChildren(el("strong", "", doc?.name ?? path));
    const current = sheet();
    note.hidden = !current?.truncated;
    if (current?.truncated) {
      note.textContent = t("library.showingTheFirstRowsAnd", { toLocaleString: current.rows.toLocaleString(), columns: current.columns }) +
        `${current.totalRows.toLocaleString()} × ${current.totalColumns}.` + (editable ? t("library.cellsBeyondThemAreKept") : "");
    }
    renderTabs();
    renderTable();
    renderToolbar();
  }

  function cellElement(row: number, column: number): HTMLTableCellElement | null {
    return table.querySelector<HTMLTableCellElement>(`[data-cell="${cellRef(row, column)}"]`);
  }

  function focusCell(row: number, column: number): void {
    const current = sheet();
    if (!current) return;
    const next = { row: Math.max(0, Math.min(Math.min(current.rows, shownRows) - 1, row)), column: Math.max(0, Math.min(current.columns - 1, column)) };
    const before = cellElement(active.row, active.column);
    if (before) before.tabIndex = -1;
    active = next;
    const target = cellElement(next.row, next.column);
    if (target) { target.tabIndex = 0; target.focus(); }
  }

  function startEdit(row: number, column: number): void {
    if (!editable || saving || editing) return;
    if (isFormula(row, column)) { say(t("library.holdsAFormulaEditIt", { cellRef: cellRef(row, column) })); return; }
    const td = cellElement(row, column);
    if (!td) return;
    const input = el("input", "sheet-input");
    input.type = "text";
    input.value = valueAt(row, column);
    input.setAttribute("aria-label", t("library.cell", { cellRef: cellRef(row, column) }));
    input.addEventListener("keydown", (event) => {
      const key = (event as KeyboardEvent).key;
      if (key === "Enter") { event.preventDefault(); commit(); focusCell(row + 1, column); }
      else if (key === "Tab") { event.preventDefault(); commit(); focusCell(row, column + ((event as KeyboardEvent).shiftKey ? -1 : 1)); }
      else if (key === "Escape") { event.preventDefault(); cancel(); focusCell(row, column); }
    });
    input.addEventListener("blur", () => commit());
    td.replaceChildren(input);
    editing = { row, column, input };
    input.focus();
    input.select?.();
  }

  function commit(): void {
    const held = editing;
    const current = sheet();
    if (!held || !current) return;
    editing = null;
    const ref = cellRef(held.row, held.column);
    const original = current.cells[held.row]?.[held.column] ?? "";
    const cells = edits.get(current.name) ?? new Map<string, string>();
    if (held.input.value === original) cells.delete(ref); else cells.set(ref, held.input.value);
    if (cells.size) edits.set(current.name, cells); else edits.delete(current.name);
    const td = cellElement(held.row, held.column);
    if (td) {
      td.textContent = valueAt(held.row, held.column);
      td.classList.toggle("is-edited", cells.has(ref));
    }
    renderTabs();
    renderToolbar();
  }

  function cancel(): void {
    const held = editing;
    editing = null;
    const td = held ? cellElement(held.row, held.column) : null;
    if (held && td) td.textContent = valueAt(held.row, held.column);
  }

  function onCellKey(event: KeyboardEvent, row: number, column: number): void {
    if (editing) return;
    const moves: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    const move = moves[event.key];
    if (move) { event.preventDefault(); focusCell(row + move[0], column + move[1]); return; }
    if (event.key === "Enter" || event.key === "F2") { event.preventDefault(); startEdit(row, column); }
  }

  async function load(message?: string): Promise<void> {
    say(t("library.openingTheSpreadsheet"));
    try {
      const next = await access.load(path);
      if (!alive) return;
      doc = next;
      sheetIndex = Math.min(sheetIndex, Math.max(0, next.sheets.length - 1));
      reload.hidden = true;
      render();
      if (message) say(message);
      if (next.sheets.length === 0) say(t("library.thisWorkbookHasNoSheets"));
    } catch (error) {
      if (!alive) return;
      doc = null;
      render();
      save.disabled = discard.disabled = true;
      say(statusOf(error).message);
    }
  }

  save.addEventListener("click", async () => {
    commit();
    const current = doc;
    if (!current || saving || pending() === 0) return;
    const list: SpreadsheetEdit[] = [];
    for (const [name, cells] of edits) for (const [ref, value] of cells) list.push({ sheet: name, cell: ref, value });
    saving = true;
    say((list.length === 1 ? t("library.savingCellToTheFile", { length: list.length }) : t("library.savingCellsToTheFile", { length: list.length })));
    renderToolbar();
    try {
      const saved = await access.save({ path, expectedSha256: current.sha256, edits: list });
      if (!alive) return;
      edits.clear();
      saving = false;
      await load((saved.edited === 1 ? t("library.savedCellThePreviousVersion", { edited: saved.edited, backupPath: saved.backupPath }) : t("library.savedCellsThePreviousVersion", { edited: saved.edited, backupPath: saved.backupPath })) +
        (saved.reread ? t("library.theLibraryIsReadingThe") : ""));
    } catch (error) {
      if (!alive) return;
      saving = false;
      const failure = statusOf(error);
      if (failure.status === 409 || failure.code === "changed") {
        reload.hidden = false;
        say(t("library.thisFileChangedAfterIt"));
      } else {
        say(t("library.nothingWasSavedYourEdits", { message: failure.message }));
      }
      renderToolbar();
    }
  });

  discard.addEventListener("click", () => { editing = null; edits.clear(); render(); });
  reload.addEventListener("click", () => { edits.clear(); void load(); });
  more.addEventListener("click", () => { commit(); shownRows += PAGE; renderTable(); });

  render();
  void load();
  return {
    destroy() {
      alive = false;
      root.remove();
    },
  };
}
