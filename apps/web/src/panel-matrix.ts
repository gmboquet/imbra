import {
  chip,
  element,
  emptyState,
  label,
  type PanelDefinition,
} from "./panel-frame.js";
import { count } from "./presentation.js";
import { t } from "./i18n.js";
import {
  AVAILABILITY_LABEL,
  completed,
  EVIDENCE_LABEL,
  tally,
  unsupported,
  type EvidenceMatrix,
  type MatrixCell,
} from "./evidence-matrix.js";

/** Every cell shows the state and source of its evidence, including unsuccessful searches. */

/**
 * The row noun, pluralised only where appending an "s" is the right thing to do.
 *
 * `rowsAre` comes from the manifest, so it is whatever language the producer wrote in, and `count`
 * makes a plural by adding an s — "2 井s" for a Chinese manifest. A noun carrying no ASCII letters
 * does not take an English plural and is left alone.
 */
function rowCount(n: number, noun: string): string {
  return /[a-z]/i.test(noun) ? count(n, noun) : `${n} ${noun}`;
}

export const matrixPanel: PanelDefinition = {
  type: "matrix",
  get name() {
    return t("panel.matrix");
  },
  minWidth: 280,
  minHeight: 200,
  expresses: ["call"],
  mount(body, context) {
    const matrices = context.run?.matrices ?? [];
    const toolbar = element("div", "wb-toolbar");
    const stage = element("div", "wb-stage wb-matrix");
    body.append(toolbar, stage);

    if (matrices.length === 0) {
      stage.append(
        emptyState(
          context.run?.absences["matrix"] ??
            t("geoscience.noRunIsLoadedSo4"),
        ),
      );
      return { subtitle: () => "no matrices" };
    }

    const picker = document.createElement("select");
    picker.className = "wb-select";
    picker.setAttribute("aria-label", t("geoscience.whichMatrix"));
    for (const [index, matrix] of matrices.entries()) {
      const option = document.createElement("option");
      option.value = String(index);
      option.textContent = matrix.title;
      picker.append(option);
    }
    let showing = readIndex(context.params["matrix"], matrices.length);
    picker.value = String(showing);
    toolbar.append(label("matrix"), picker);

    const counts = element("span", "wb-matrix-counts");
    toolbar.append(counts);

    const scopeBox = element("p", "wb-note wb-matrix-scope");
    const gridBox = element("div", "wb-matrix-scroll");
    const gapBox = element("div", "wb-matrix-gaps");
    stage.append(scopeBox, gridBox, gapBox);

    const paint = (): void => {
      const matrix = matrices[showing]!;
      paintCounts(counts, matrix);
      // Each unsuccessful lookup is relative to the search scope shown above the table.
      scopeBox.textContent =
        matrix.searched.length === 0
          ? t("geoscience.thisMatrixRecordsNoSearch")
          : t("geoscience.searchedANotFoundBelow", { join: matrix.searched.join(" · ") });
      paintGrid(gridBox, matrix, (callID) =>
        context.bus.publish({ kind: "call", callID }, context.instanceID),
      );
      paintGaps(gapBox, matrix);
    };

    picker.addEventListener("change", () => {
      showing = readIndex(picker.value, matrices.length);
      context.setParams({ ...context.params, matrix: showing });
      paint();
    });
    paint();

    return {
      subtitle: () => {
        const matrix = matrices[showing]!;
        const counted = tally(matrix);
        return (
          `${rowCount(matrix.rows.length, matrix.rowsAre)} × ${count(matrix.columns.length, "column")} · ` +
          `${counted.held} held · ${counted.absent} not done · ${counted.notFound} not found`
        );
      },
      compact: () => {
        const matrix = matrices[showing]!;
        const counted = tally(matrix);
        return (
          `${matrix.title}: ${counted.held} of ${counted.total} cells held, ` +
          `${counted.absent} recorded as not done, ${counted.notFound} not found in what was searched.`
        );
      },
      react: (selection) => {
        for (const cell of gridBox.querySelectorAll<HTMLElement>(".wb-matrix-cell")) {
          cell.classList.toggle(
            "is-selected",
            selection?.kind === "call" && cell.dataset["callId"] === selection.callID,
          );
        }
      },
    };
  },
};

function readIndex(raw: unknown, length: number): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isInteger(n) && n >= 0 && n < length ? n : 0;
}

/**
 * The three states, counted apart.
 *
 * Never summed into "missing". A reader deciding whether to commission core analysis needs to know
 * how much was *not done* against how much was simply *not found*, because only one of those is
 * answered by looking harder.
 */
function paintCounts(box: HTMLElement, matrix: EvidenceMatrix): void {
  const counted = tally(matrix);
  box.replaceChildren();
  box.append(chip(`${counted.held} HELD`, "good"));
  box.append(chip(`${counted.absent} NOT DONE`, "plain"));
  box.append(chip(`${counted.notFound} NOT FOUND`, "warn"));
  if (counted.extracted > 0) {
    // Extracted values are shown and may not be computed on, so they are counted where a reader
    // deciding what to trust will see the number.
    box.append(chip(`${counted.extracted} EXTRACTED`, "warn"));
  }
}

/* -------------------------------------------------------------------------------------- the grid */

function paintGrid(box: HTMLElement, matrix: EvidenceMatrix, select: (callID: string) => void): void {
  box.replaceChildren();
  const grid = element("div", "wb-matrix-grid");
  grid.style.setProperty("--matrix-columns", String(matrix.columns.length));

  const head = element("div", "wb-matrix-row is-head");
  head.append(element("span", "wb-matrix-label", matrix.rowsAre));
  for (const column of matrix.columns) head.append(element("span", "wb-matrix-cell", column));
  grid.append(head);

  // `completed` fills in whatever the source skipped, so no cell in this grid can be blank.
  for (const row of completed(matrix)) {
    const line = element("div", "wb-matrix-row");
    line.append(element("span", "wb-matrix-label", row.label));
    for (const column of matrix.columns) {
      line.append(cellNode(row.cells[column]!, select));
    }
    grid.append(line);
  }
  box.append(grid);
}

function cellNode(cell: MatrixCell, select: (callID: string) => void): HTMLElement {
  const node = element("span", `wb-matrix-cell is-${cell.state}`);
  /*
   * A mark in every cell, including the two kinds of absence.
   *
   * `·` for "not done" and `?` for "not found" — different glyphs because they are different findings,
   * and a reader scanning a column has to be able to tell them apart without reading.
   */
  const mark = cell.state === "held" ? "" : cell.state === "absent" ? "·" : "?";
  node.append(element("span", "wb-matrix-mark", cell.value ?? mark));
  if (cell.kind === "extracted") node.append(chip("EXT", "warn"));
  else if (cell.kind === "cited") node.append(chip("CITED", "plain"));
  else if (cell.kind === "inferred") node.append(chip("INF", "warn"));

  // The whole of it on hover, so the grid stays a grid and nothing is lost.
  node.title = `${AVAILABILITY_LABEL[cell.state]} · ${EVIDENCE_LABEL[cell.kind]}\n${cell.source}`;
  if (cell.fromCallID !== null) {
    node.dataset["callId"] = cell.fromCallID;
    node.classList.add("is-linked");
    node.addEventListener("click", () => select(cell.fromCallID!));
  }
  return node;
}

/* -------------------------------------------------------------------------------------- the gaps */

/** Derive the list of gaps from the same cells as the grid. */
function paintGaps(box: HTMLElement, matrix: EvidenceMatrix): void {
  box.replaceChildren();
  const gaps = unsupported(matrix);
  const head = element("div", "wb-progress-head");
  head.append(label("not found"));
  head.append(
    element(
      "span",
      "wb-progress-head-note",
      gaps.length === 0
        ? t("geoscience.everyCellWasFoundIn")
        : t("geoscience.withSomethingMissing", { rowCount: rowCount(gaps.length, matrix.rowsAre) }),
    ),
  );
  box.append(head);
  for (const gap of gaps) {
    const row = element("div", "wb-matrix-gap");
    row.append(element("span", "wb-matrix-label", gap.label));
    row.append(element("span", "wb-dim", gap.columns.join(", ")));
    box.append(row);
  }
}
