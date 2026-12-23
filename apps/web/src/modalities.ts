/** Advertised readers and their format-level limits, separate from completed file reads. */
import { t } from "./i18n.js";
export type ReadingLevel = "recognized" | "metadata_only" | "decoded" | "ocr" | "described";
export interface FormatSupport {
  format: string;
  variant: string | null;
  levels: ReadingLevel[];
  available: boolean | null;
  limitation: string | null;
}

export interface Modality {
  modality: string;
  reading: string;
  formats: string[];
  by: string;
  available: boolean;
  /** Whose shortage it is when unavailable: software absent, or nothing fitted here yet. */
  missingFrom: "machine" | "workspace";
  missing: string | null;
  /**
   * The variable that nominates this reader, where one does.
   *
   * The `missing` message names it and goes null the moment a reader is set, so a workspace with a
   * transcriber showed which program reads its recordings and never said how to change it. Absent for
   * a reader that is built in, which nothing nominates.
   */
  nominateWith: string | null;
  /** Null means an older or incomplete capability response did not state format-level support. */
  formatSupport: FormatSupport[] | null;
  executionVerified: boolean | null;
}

function text(raw: Record<string, unknown>, key: string): string {
  const value = raw[key];
  return typeof value === "string" ? value.trim() : "";
}

const LEVELS: readonly ReadingLevel[] = ["recognized", "metadata_only", "decoded", "ocr", "described"];
const LEVEL_LABEL: Record<ReadingLevel, string> = {
  recognized: "Recognized", metadata_only: "Metadata only", decoded: "Decoded",
  ocr: "OCR text", described: "Described",
};
function readFormatSupport(raw: unknown): FormatSupport[] | null {
  if (!Array.isArray(raw)) return null;
  return raw.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    const row = entry as Record<string, unknown>;
    const format = text(row, "format");
    if (format === "") return [];
    const levels = Array.isArray(row["levels"])
      ? [...new Set(row["levels"].filter((level): level is ReadingLevel =>
        typeof level === "string" && LEVELS.includes(level as ReadingLevel)))] : [];
    return [{ format, variant: text(row, "variant") || null, levels,
      available: typeof row["available"] === "boolean" ? row["available"] : null,
      limitation: text(row, "limitation") || null }];
  });
}

/**
 * The rows the daemon published, ignoring anything malformed.
 *
 * A row missing its name is dropped rather than rendered blank: this list is read by somebody deciding
 * whether their files are worth adding, and an empty row invites the conclusion that something is
 * broken.
 */
export function readModalities(raw: unknown): Modality[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    const row = entry as Record<string, unknown>;
    const modality = text(row, "modality");
    if (modality === "") return [];
    const formats = Array.isArray(row["formats"])
      ? (row["formats"] as unknown[]).filter((f): f is string => typeof f === "string")
      : [];
    const missing = text(row, "missing");
    return [{
      modality,
      reading: text(row, "reading"),
      formats,
      by: text(row, "by"),
      formatSupport: readFormatSupport(row["format_support"]),
      executionVerified: typeof row["execution_verified"] === "boolean" ? row["execution_verified"] : null,
      available: row["available"] === true,
      missing: missing === "" ? null : missing,
      nominateWith: text(row, "nominateWith") === "" ? null : text(row, "nominateWith"),
      // Whose shortage it is. An older daemon does not say, and "the machine" is the reading it always
      // had, so that is what absence means.
      missingFrom: row["missing_from"] === "workspace" ? "workspace" : "machine",
    }];
  });
}

/** Reader availability is a configuration fact, never a claim that every listed file is decoded. */
export function modalitySummary(rows: readonly Modality[]): string {
  if (rows.length === 0) return "";
  const available = rows.filter((row) => row.available).length;
  const waiting = rows.filter((row) => !row.available && row.missingFrom === "workspace").length;
  const absent = rows.length - available - waiting;
  const shortages = [
    ...(waiting > 0 ? [`${waiting} ${waiting === 1 ? "kind needs" : "kinds need"} a workspace fit`] : []),
    ...(absent > 0 ? [`${absent} ${absent === 1 ? "kind needs" : "kinds need"} software or configuration`] : []),
  ];
  return t("explorer.readersAvailableForOfData", { available, length: rows.length }) +
    (shortages.length > 0 ? `${shortages.join("; ")}. ` : "") +
    t("explorer.seeFormatSupportAndLimits");
}

/**
 * Formats as a reader scans them.
 *
 * Truncated, because the raster row alone carries six extensions and the list is scenery: somebody is
 * looking for "does it take my .segy", and a wall of dotted words makes that harder to find, not
 * easier. The count of what is hidden is stated so the list never looks like the whole set.
 */
export function formatLine(formats: readonly string[], most = 6): string {
  if (formats.length === 0) return "";
  if (formats.length <= most) return formats.join(", ");
  return t("explorer.andMore", { join: formats.slice(0, most).join(", "), value: formats.length - most });
}

export function renderModalities(container: HTMLElement, rows: readonly Modality[]): void {
  container.replaceChildren();
  if (rows.length === 0) {
    // Distinguished from "this machine can do nothing": a daemon that published no list has not told
    // us anything, and saying it can read nothing would be inventing an answer.
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = t("explorer.thisMachineHasNotSaid");
    container.append(empty);
    return;
  }

  /*
   * A caveat that is true of every row is said once, under the list. Repeated per kind it was the same
   * two sentences thirteen times, and the lines that differ -- what is missing, and how to fix it --
   * drowned in them.
   */
  const unstatedEverywhere = rows.every((row) => row.formatSupport == null || row.formatSupport.length === 0);
  const oneVerification = new Set(rows.map((row) => row.executionVerified)).size === 1;
  const list = document.createElement("ul");
  list.className = "plain-list modality-list";
  for (const row of rows) {
    const item = document.createElement("li");
    if (!row.available) item.classList.add("unavailable");

    const name = document.createElement("strong");
    name.textContent = row.modality;
    item.append(name);

    if (row.reading !== "") {
      // The sentence alone: a "Reader description:" label on all thirteen rows said nothing twelve times.
      const what = document.createElement("span");
      what.className = "muted";
      what.textContent = row.reading;
      item.append(what);
    }

    const formats = formatLine(row.formats);
    if (formats !== "") {
      const line = document.createElement("span");
      line.className = "muted modality-formats";
      line.textContent = formats;
      item.append(line);
      // The format-by-format list below names every extension; a second disclosure of them was a copy.
      if (row.formats.length > 6 && (row.formatSupport == null || row.formatSupport.length === 0)) {
        const all = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = t("explorer.allExtensions", { length: row.formats.length });
        const names = document.createElement("p"); names.textContent = row.formats.join(", ");
        all.append(summary, names); item.append(all);
      }
    }

    /*
     * Format by format, folded: the raster kind alone lists a dozen formats, and each on its own line
     * stretched the panel past four thousand pixels for a reader who came to ask about one extension.
     */
    if (row.formatSupport != null && row.formatSupport.length > 0) {
      const support = document.createElement("details");
      support.className = "modality-support";
      const summary = document.createElement("summary");
      summary.textContent = t("explorer.formatByFormat", { count: row.formatSupport.length });
      support.append(summary);
      /*
       * A limit several formats share is said once, above them. Without a transcriber, all eight audio
       * formats carried the same paragraph about nominating one, so the list was that paragraph eight
       * times with a file extension in front of each.
       */
      const times = new Map<string, number>();
      for (const format of row.formatSupport) if (format.limitation !== null) times.set(format.limitation, (times.get(format.limitation) ?? 0) + 1);
      const shared = new Set([...times].filter(([, count]) => count > 1).map(([limitation]) => limitation));
      for (const limitation of shared) {
        const note = document.createElement("p"); note.className = "muted modality-format-shared"; note.textContent = limitation;
        support.append(note);
      }
      for (const format of row.formatSupport) {
        const line = document.createElement("p"); line.className = "modality-format-support";
        const name = `${format.format}${format.variant === null ? "" : ` (${format.variant})`}`;
        const levels = format.levels.length === 0 ? t("explorer.readingLevelUnknown") : format.levels.map(level => LEVEL_LABEL[level]).join(", ");
        const availability = format.available === false ? t("explorer.unavailable") : format.available === true ? t("explorer.available") : t("explorer.availabilityUnknown");
        line.textContent = `${name} · ${availability} · ${levels}${format.limitation === null || shared.has(format.limitation) ? "" : `. ${format.limitation}`}`;
        if (format.available === false) line.classList.add("unavailable");
        support.append(line);
      }
      item.append(support);
    } else if (!unstatedEverywhere) {
      const unknown = document.createElement("p"); unknown.className = "muted";
      unknown.textContent = t("explorer.formatLevelReadingSupportHas");
      item.append(unknown);
    }
    if (!oneVerification) item.append(verificationLine(row.executionVerified));

    if (row.by !== "") {
      const by = document.createElement("span");
      by.className = "muted";
      // Said even when it is "built in", because "what read this" is the question somebody asks when
      // they doubt an answer, and a blank there reads as nobody knowing.
      /*
       * And how to change it, where something nominates it.
       *
       * The `missing` line names the variable and disappears the moment a reader is set, so a
       * workspace with a transcriber saw which program reads its recordings and never how to point it
       * at another. Only where a reader is actually nominated: a built-in decoder has no variable, and
       * inventing one would send somebody looking for a setting that does not exist.
       */
      by.textContent =
        typeof row.nominateWith === "string" && row.nominateWith.trim() !== "" && row.available
          ? t("explorer.configuredReaderPointAtAnother", { by: row.by, nominateWith: row.nominateWith })
          : t("explorer.configuredReader", { by: row.by });
      item.append(by);
    }

    if (row.missing !== null) {
      // The actionable half. Marked rather than muted: this is the one line on the row that somebody
      // can do something about.
      const missing = document.createElement("span");
      missing.className = "measurement";
      missing.textContent = row.missing;
      item.append(missing);
    }

    list.append(item);
  }
  container.append(list);
  const caveats = [
    ...(unstatedEverywhere ? [t("explorer.formatLevelReadingSupportHas")] : []),
    ...(oneVerification ? [verificationLine(rows[0]!.executionVerified).textContent ?? ""] : []),
  ];
  if (caveats.length > 0) {
    const note = document.createElement("p");
    note.className = "muted modality-caveat";
    note.textContent = caveats.join(" ");
    container.append(note);
  }
}

function verificationLine(verified: boolean | null): HTMLParagraphElement {
  const line = document.createElement("p");
  line.className = "muted modality-execution";
  line.textContent = verified === true
    ? t("explorer.gatewayReportsAReaderCheck")
    : verified === false
      ? t("explorer.noReaderExecutionIsVerified")
      : t("explorer.readerExecutionStatusNotReported");
  return line;
}
