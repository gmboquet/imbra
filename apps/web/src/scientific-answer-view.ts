import { answerBlocks } from "./answer-blocks.js";
import { plainMath } from "./plain-math.js";
import { t } from "./i18n.js";

/** A list item that opens with a mark of its own: a tick, a cross, an arrow, a pictograph. */
const MARKED = /^\s*(?:[✓✔✗✘☑☒•▪◦→➜➤⇒]|\p{Extended_Pictographic})/u;

/** Format the model's text; this renderer makes no claim that its contents are verified. */
export function renderScientificAnswer(target: HTMLElement, text: string, inline: (target: HTMLElement, text: string) => void): void {
  // A model's LaTeX as readable text, before anything else reads it (`plainMath`).
  text = plainMath(text);
  const blocks = answerBlocks(text);
  if (!blocks.some(block => ["heading", "list", "table", "rule"].includes(block.kind))) { inline(target, text); return; }
  target.classList.add("scientific-answer");
  target.replaceChildren();
  for (const block of blocks) {
    if (block.kind === "rule") { target.append(document.createElement("hr")); continue; }
    if (block.kind === "heading" || block.kind === "paragraph") {
      const node = document.createElement(block.kind === "paragraph" ? "p" : block.level === 1 ? "h3" : block.level === 2 ? "h4" : "h5");
      inline(node, text.slice(block.start, block.end)); target.append(node);
    } else if (block.kind === "code") {
      const pre = document.createElement("pre"), code = document.createElement("code");
      code.textContent = text.slice(block.start, block.end); if (block.language) code.dataset["language"] = block.language;
      pre.append(code); target.append(pre);
    } else if (block.kind === "list") {
      const list = document.createElement(block.ordered ? "ol" : "ul");
      if (block.ordered && block.items[0]) {
        const prefix = text.slice(text.lastIndexOf("\n", block.items[0].start - 1) + 1, block.items[0].start);
        const number = /([0-9]+)[.)]\s*$/.exec(prefix)?.[1];
        if (number) list.setAttribute("start", number);
      }
      for (const item of block.items) {
        const row = document.createElement("li"), said = text.slice(item.start, item.end);
        /*
         * A task list's box drawn as a box. "Open items before 6 Oct" came out as "[ ] Culvert jetting
         * completed and signed off" under its bullets (2026-10-01).
         */
        const task = /^\[( |x|X)\]\s+/.exec(said);
        if (task) {
          const done = task[1] !== " ", box = document.createElement("span"), state = document.createElement("span"), words = document.createElement("span");
          box.className = "task-box"; box.textContent = done ? "☑" : "☐"; box.setAttribute("aria-hidden", "true");
          // The box is drawn; its state is said, before the words, to whoever is listening.
          state.className = "visually-hidden"; state.textContent = `${t(done ? "chat.taskDone" : "chat.taskOpen")} `;
          row.dataset["done"] = String(done);
          inline(words, said.slice(task[0].length)); row.append(box, state, words);
        } else inline(row, said);
        list.append(row);
      }
      if (!block.ordered && block.items.length > 0 && block.items.every(item => /^\[( |x|X)\]\s+/.test(text.slice(item.start, item.end)))) list.classList.add("task-list");
      // Items that each carry their own mark (✓, ✗, →) are drawn without a second one beside it.
      if (!block.ordered && block.items.length > 0 && block.items.every(item => MARKED.test(text.slice(item.start, item.end)))) list.classList.add("symbol-list");
      target.append(list);
    } else if (block.kind === "table") {
      const tableRows = block.rows;
      const frame = document.createElement("div"); frame.className = "scientific-table"; frame.tabIndex = 0; frame.setAttribute("role", "region"); frame.setAttribute("aria-label", t("chat.tableInTheResponse"));
      const table = document.createElement("table"), head = document.createElement("thead"), header = document.createElement("tr"), body = document.createElement("tbody");
      const maxColumns = tableRows.reduce((maximum, row) => Math.max(maximum, row.length), block.header.length);
      // Never silently omit columns or discard scientific values from an irregular/wide table.
      if (maxColumns > 24 || block.rows.some(row => row.length !== block.header.length)) {
        const raw = document.createElement("pre");
        const first = block.header[0], last = block.rows.at(-1)?.at(-1) ?? block.header.at(-1);
        raw.textContent = first && last ? text.slice(first.start, last.end) : "";
        frame.append(raw); target.append(frame); continue;
      }
      for (const cell of block.header) { const th = document.createElement("th"); th.scope = "col"; inline(th, text.slice(cell.start, cell.end)); header.append(th); }
      head.append(header); table.append(head, body); frame.append(table);
      let page = 0;
      const controls = document.createElement("div"); controls.className = "scientific-table-controls";
      function paint(): void {
        body.replaceChildren(); controls.replaceChildren();
        for (const cells of tableRows.slice(page * 50, (page + 1) * 50)) {
          const tr = document.createElement("tr");
          for (const cell of cells) { const td = document.createElement("td"); inline(td, text.slice(cell.start, cell.end)); tr.append(td); }
          body.append(tr);
        }
        if (tableRows.length <= 50) return;
        const status = document.createElement("span"); status.setAttribute("role", "status"); status.textContent = t("chat.rowsOf", { value: page * 50 + 1, min: Math.min((page + 1) * 50, tableRows.length), length: tableRows.length }); controls.append(status);
        for (const [label, enabled, step] of [["Previous rows", page > 0, -1], ["Next rows", (page + 1) * 50 < tableRows.length, 1]] as const) {
          const button = document.createElement("button"); button.type = "button"; button.textContent = label; button.disabled = !enabled;
          button.addEventListener("click", () => { page += step; paint(); frame.focus(); }); controls.append(button);
        }
      }
      paint(); target.append(frame, controls);
    }
  }
}
