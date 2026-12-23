import type { DiffResult } from "./diff.js";
import { t } from "./i18n.js";

/** Render a delta with text-only DOM operations and explicit change semantics. */
export function renderDiff(container: HTMLElement, result: DiffResult): void {
  const list = document.createElement("ol");
  list.className = "diff";
  list.setAttribute("aria-label", t("research.revisionDifferences"));
  for (const line of result.lines) {
    const row = document.createElement("li");
    row.className = `diff-${line.kind}`;
    if (line.kind === "fold") {
      row.textContent = t("research.unchangedOrTruncatedLinesOmitted", { value: line.omitted ?? 0 });
      row.setAttribute("aria-label", row.textContent);
    } else {
      const marker = line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " ";
      row.textContent = `${marker} ${line.text}`;
      row.setAttribute(
        "aria-label",
        t("research.line", { kind: line.kind, value: line.oldLine ?? line.newLine ?? t("research.unknown"), text: line.text }),
      );
    }
    list.append(row);
  }
  container.replaceChildren(list);
}
