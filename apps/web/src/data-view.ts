import { mountStructuredPreview } from "./resource-preview-view.js";
import type { ResourcePreview } from "./resource-preview-data.js";
import { artifactPicture } from "./artifact-picture.js";
import { DATA_KINDS, kindDescription, rangeOf, readNpy, sliceOf, type DataKind, type NpyArray } from "./data-kinds.js";
import { drawRaster, drawSeries, themeColour } from "./panel-render.js";
import type { SeriesBand } from "./research-run.js";
import { isSpreadsheetPath, type SpreadsheetAccess } from "./spreadsheet-data.js";
import { mountSpreadsheet } from "./spreadsheet-view.js";
import { t } from "./i18n.js";

/**
 * A viewer for each of the fourteen native data kinds.
 *
 * The store holds arrays, grids, traces, meshes, pictures and documents, and until now the explorer
 * could show a picture and nothing else — every other kind was a row of metadata. A viewer that
 * covered the easy two thirds would be worse than it sounds: the kinds it skipped are the scientific
 * ones, so the formats this product exists for would be the formats it could not show.
 *
 * So the dispatch below is exhaustive over `DATA_KINDS` and the compiler enforces it. Where bytes
 * genuinely cannot be drawn in a browser — a mesh, a shapefile — the answer is a description of what
 * the thing is and a plain statement of why it is not drawn, which is a different thing from a blank
 * pane and reads as one.
 *
 * These local byte adapters are display-only reading aids. They do not publish decoded Data,
 * assign scientific axes or units, or turn previews into admitted Knowledge; those remain producer
 * responsibilities. The preview scope is visible beside every locally decoded numeric view.
 *
 * **Nothing here invents a number.** A colour ramp is scaled to the finite values only, holes are
 * left as background rather than painted at the low end, and every array says its shape, its dtype
 * and how much of it is being shown — because a slice of a volume rendered without saying which
 * slice is a picture that cannot be checked against anything.
 */

export class DataViewError extends Error {}

/** File extensions supported by the runtime's preview adapters. */
const ADAPTED = /\.(sgy|segy|su|nc|nc4|cdf|netcdf|h5|hdf5|he5|grib|grb|grib2|grb2|shp|geojson|kml|gpkg|gml|sac|mseed|miniseed)$/i;

/** Whether the daemon draws this file through one of its shipped format adapters. */
export function drawnByAdapter(path: string): boolean {
  return ADAPTED.test(path);
}

/** Bytes larger than this are described rather than fetched. A preview must not become a download. */
export const PREVIEW_LIMIT = 24 * 1024 * 1024;

export interface DataSource {
  kind: DataKind | null;
  /** Bounded backend-decoded display data; the client never reads binary scientific formats as text. */
  preview?: (band?: number) => Promise<ResourcePreview>;
  /**
   * Whether the daemon draws this file through a format adapter this workspace was taught, which the
   * extension alone cannot say: a taught reader is known only from the daemon's list of formats.
   */
  adapted?: boolean;
  /** Where the file is on this machine, for the readers that work by path rather than by bytes. */
  path?: string | null;
  /** Fetch a well log's curves from the daemon, which owns reading scientific formats. */
  wellLog?: ((path: string) => Promise<LogTracks>) | undefined;
  label: string;
  /** Where the bytes are, or null when this client cannot reach them. */
  href: string | null;
  mediaType: string | null;
  sizeBytes: number | null;
  /** Text already in hand — a claim's statement — so the common case needs no fetch at all. */
  text?: string | null;
  /**
   * Said above `text` when the text is not the file itself — passages the workspace read from it, say —
   * so nobody takes a reading for the bytes.
   */
  textNote?: string | null;
  /**
   * Why there are no bytes to fetch, in the words of a caller that knows. Without it the viewer can
   * only report that it found no copy, which reads like a fault when the truth is "not read yet".
   */
  absent?: string | null;
  /** Opens a workbook on this machine as an editable table; absent where the gateway cannot. */
  spreadsheet?: SpreadsheetAccess | undefined;
}

export interface DataViewHandle {
  destroy(): void;
}

/**
 * A well log reduced to depth tracks by the daemon.
 *
 * Fetched rather than parsed here on purpose. Reading scientific formats is the platform's job, and
 * a second Log ASCII Standard parser in the browser would drift from the one that produced the
 * claims — so a track could disagree with the sentence beside it about the same file.
 */
export interface LogTracks {
  well: Record<string, string>;
  depthUnit: string | null;
  start: number | null;
  stop: number | null;
  decimation: number;
  depths: number;
  curves: Array<{
    mnemonic: string; unit: string | null; description: string | null;
    recorded: number; min: number | null; max: number | null;
    band: Array<[number, number, number] | null>;
  }>;
  limits: string;
}

/** `.las` is a well log or a lidar cloud; only content decides, so the daemon is asked. */
const LOG_EXTENSION = /\.(las|lsx|lis)$/i;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

const note = (text: string): HTMLElement => el("p", "dv-note muted", text);

/**
 * Render a thing, whatever it is.
 *
 * Returns a handle rather than nothing because several of these hold something that must be let go:
 * an object URL, a running video, a resize observer. A viewer that leaked one per selection would
 * keep every artifact a reader clicked alive for the life of the page.
 */
/**
 * Whether the daemon draws this format from the file itself — documents, meshes, rasters, logs — so
 * the viewer asks for a decoded preview rather than for bytes or text.
 */
export function drawnByPreview(source: Pick<DataSource, "path" | "label" | "mediaType" | "kind">): boolean {
  // SEG-Y too: the daemon describes a line's headers as a scientific preview, and read as bytes here the
  // file was parsed as a NumPy array and refused with "bad magic".
  return /\.(docx?|pptx?|pdf|obj|stl|ply|gltf|glb|las|laz|gpml|gpmlz|hdr|bip|bil|bsq|dat|bin|img|tiff?|sgy|segy)$/i.test(source.path ?? source.label)
    || /^application\/(?:pdf|msword|vnd\.ms-powerpoint|vnd\.openxmlformats-officedocument\.(?:wordprocessingml|presentationml)\.)/i.test(source.mediaType ?? "")
    || ["mesh", "geometry", "field"].includes(source.kind ?? "");
}

export function mountDataView(host: HTMLElement, source: DataSource): DataViewHandle {
  host.replaceChildren();
  host.classList.add("dv");
  const cleanup: Array<() => void> = [];
  let live = true;

  const stop = (): void => {
    live = false;
    for (const undo of cleanup.splice(0)) {
      try { undo(); } catch { /* a viewer that throws while closing must not take the next one with it */ }
    }
  };

  /*
   * Formats the daemon draws through a format adapter -- seismic traces, gridded fields, vector maps,
   * waveforms, and anything this workspace has been taught to read. Asked before anything guesses a
   * kind from the extension: that guess read a SEG-Y as a NumPy array ("bad magic") and a NetCDF as
   * text, when the daemon can draw both.
   */
  if (source.preview && (drawnByAdapter(source.path ?? source.label) || source.adapted === true)) {
    return mountStructuredPreview(host, source.preview);
  }

  // A workbook is its cells, not the text the indexer ran together out of it.
  if (source.spreadsheet && isSpreadsheetPath(source.path)) {
    const sheet = mountSpreadsheet(host, source.path, source.spreadsheet);
    cleanup.push(() => sheet.destroy());
    return { destroy: stop };
  }

  const structured = drawnByPreview(source);
  if (source.preview && structured) return mountStructuredPreview(host, source.preview,
    source.wellLog && source.path && LOG_EXTENSION.test(source.path) ? () => {
      host.replaceChildren(); return wellLog(host, source, () => live, cleanup, stop);
    } : undefined);

  /*
   * Well logs are decided first, before anything asks what kind this is.
   *
   * A Log ASCII Standard file carries no media type worth the name and its extension is shared with
   * lidar, so `dataKind` correctly answers null for one — and the "nothing recognises this" branch
   * below then returns before the log is ever considered. Found by pointing the viewer at a real
   * Penobscot log: the tracks drew perfectly in a harness and would never have drawn in the pane.
   *
   * It is also not one of the fourteen native kinds. A log is a table in that vocabulary, and a
   * column of numbers is not what anybody means by one: it is curves against depth, and depth runs
   * down. The spec asks for linked depth tracks (V04), so it gets its own presentation.
   */
  if (source.wellLog && source.path !== null && source.path !== undefined && LOG_EXTENSION.test(source.path)) {
    host.append(el("p", "dv-kind muted", t("explorer.wellLogCurvesAgainstDepth")));
    return wellLog(host, source, () => live, cleanup, stop);
  }

  if (source.kind === null) {
    host.append(note(
      t("explorer.thisIsAndNothingHere", { value: source.mediaType ?? t("explorer.ofAnUnrecordedType") }) +
      t("explorer.itCanStillBeExported"),
    ));
    return { destroy: stop };
  }

  const heading = el("p", "dv-kind muted", `${source.kind} — ${kindDescription(source.kind)}`);
  host.append(heading);

  if (source.sizeBytes !== null && source.sizeBytes > PREVIEW_LIMIT) {
    // Said with the number, so "too large" is checkable rather than a policy nobody can see.
    host.append(note(
      t("explorer.mibIsLargerThanThis", { toFixed: (source.sizeBytes / 1024 ** 2).toFixed(1) }) +
      t("explorer.mibExportItToLook", { value: PREVIEW_LIMIT / 1024 ** 2 }),
    ));
    return { destroy: stop };
  }

  switch (source.kind) {
    case "image": return picture(host, source, stop);
    case "video": return media(host, source, "video", cleanup, stop);
    case "audio": return media(host, source, "audio", cleanup, stop);
    case "text":
    case "document": return words(host, source, () => live, stop);
    case "table": return table(host, source, () => live, stop);
    case "timeseries":
    case "signal": return series(host, source, () => live, stop);
    case "tensor":
    case "volume":
    case "field": return array(host, source, () => live, cleanup, stop);
    case "graph": return graph(host, source, () => live, stop);
    case "geometry":
    case "mesh": return shapes(host, source, stop);
  }
}

/* ------------------------------------------------------------------------------------ fetching */

async function bytesOf(source: DataSource): Promise<Uint8Array> {
  if (source.href === null) throw new DataViewError(source.absent ?? "There is no copy of this the workbench can reach.");
  const response = await fetch(source.href, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new DataViewError(`The workbench answered ${response.status} for these bytes.`);
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > PREVIEW_LIMIT) throw new DataViewError("Larger than this pane will show. Export it instead.");
  return new Uint8Array(buffer);
}

/** Run a fetch-and-draw, putting any failure on screen in words rather than in the console. */
function attempt(host: HTMLElement, alive: () => boolean, work: () => Promise<void>): void {
  const pending = note(t("explorer.reading"));
  host.append(pending);
  void work()
    .then(() => { if (alive()) pending.remove(); })
    .catch((error: unknown) => {
      if (!alive()) return;
      pending.className = "dv-note muted";
      pending.textContent = error instanceof Error ? error.message : t("explorer.theseBytesCouldNotBe");
    });
}

/* ------------------------------------------------------------------------------ the fourteen */

function picture(host: HTMLElement, source: DataSource, stop: () => void): DataViewHandle {
  if (source.href === null) host.append(note(t("explorer.thePictureItselfWasNever")));
  else host.append(artifactPicture(source.href, source.label));
  return { destroy: stop };
}

function media(
  host: HTMLElement, source: DataSource, tag: "video" | "audio",
  cleanup: Array<() => void>, stop: () => void,
): DataViewHandle {
  if (source.href === null) {
    host.append(note(t("explorer.theRecordingItselfWasNever")));
    return { destroy: stop };
  }
  const player = el(tag, "dv-media");
  player.controls = true;
  player.preload = "metadata";
  player.src = source.href;
  host.append(player);
  // Stopped explicitly: a video left playing in a detached pane keeps decoding and making sound.
  cleanup.push(() => { player.pause(); player.removeAttribute("src"); player.load(); });
  return { destroy: stop };
}

function words(host: HTMLElement, source: DataSource, alive: () => boolean, stop: () => void): DataViewHandle {
  const show = (text: string): void => {
    const block = el("pre", "dv-text");
    // Bounded: a 4 MB log pasted into the DOM freezes the pane for seconds.
    const shown = text.slice(0, 40_000);
    block.textContent = shown;
    host.append(block);
    if (shown.length < text.length) host.append(note(t("explorer.showingTheFirstOfCharacters", { toLocaleString: shown.length.toLocaleString(), toLocaleString2: text.length.toLocaleString() })));
  };
  if (source.text) {
    if (source.textNote) host.append(note(source.textNote));
    show(source.text);
    return { destroy: stop };
  }
  if (source.kind === "document" && !/\.(txt|md|html?)$/i.test(source.path ?? source.label)) {
    host.append(note(t("explorer.thisConnectionHasNoDocument")));
    return { destroy: stop };
  }
  attempt(host, alive, async () => {
    const bytes = await bytesOf(source);
    show(new TextDecoder("utf-8", { fatal: false }).decode(bytes));
  });
  return { destroy: stop };
}

/** Guess the separator from the first complete record, counting only separators outside quotes. */
function delimiterOf(text: string): string {
  let quoted = false, commas = 0, tabs = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') i += 1;
      else quoted = !quoted;
    } else if (!quoted) {
      if (ch === "\r" || ch === "\n") break;
      if (ch === ",") commas += 1;
      if (ch === "\t") tabs += 1;
    }
  }
  return tabs > commas ? "\t" : ",";
}

/**
 * Parse display records, including quoted newlines and escaped quotes. Record boundaries only exist
 * outside a quoted field. Interior blank records are retained: in a signal, they are missing samples.
 * This does not infer a scientific schema or write decoded data back to the platform.
 */
export function parseDelimitedRows(text: string, delimiter?: string): string[][] {
  const body = text.replace(/^\uFEFF/, "");
  const separator = delimiter ?? delimiterOf(body);
  if (separator !== "," && separator !== "\t") throw new DataViewError("Unsupported preview delimiter.");
  if (body === "") return [];
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false, closedQuote = false, recordStarted = false;
  const endCell = (): void => { row.push(cell); cell = ""; closedQuote = false; };
  const endRow = (): void => { endCell(); rows.push(row); row = []; recordStarted = false; };
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]!;
    if (quoted) {
      if (ch === '"' && body[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') { quoted = false; closedQuote = true; }
      else cell += ch;
      continue;
    }
    if (ch === separator) { endCell(); recordStarted = true; }
    else if (ch === "\r" || ch === "\n") {
      endRow();
      if (ch === "\r" && body[i + 1] === "\n") i += 1;
    } else if (ch === '"' && cell === "" && !closedQuote) {
      quoted = true; recordStarted = true;
    } else {
      if (closedQuote || ch === '"') throw new DataViewError("Malformed delimited data: unexpected text beside a quoted field.");
      cell += ch; recordStarted = true;
    }
  }
  if (quoted) throw new DataViewError("Malformed delimited data: a quoted field was not closed.");
  if (recordStarted || row.length > 0 || cell !== "") endRow();
  return rows;
}

/** A single logical row, retained for callers that already have its record boundaries. */
export function splitRow(line: string, delimiter: string): string[] {
  const rows = parseDelimitedRows(line, delimiter);
  if (rows.length > 1) throw new DataViewError("Expected one delimited record.");
  return rows[0] ?? [""];
}

function table(host: HTMLElement, source: DataSource, alive: () => boolean, stop: () => void): DataViewHandle {
  attempt(host, alive, async () => {
    const bytes = await bytesOf(source);
    const text = new TextDecoder().decode(bytes);
    let rows: string[][];
    if ((source.mediaType ?? "").includes("json") || text.trimStart().startsWith("[")) {
      const parsed = JSON.parse(text) as unknown;
      if (!Array.isArray(parsed)) throw new DataViewError("This JSON is not a list of rows.");
      const keys = [...new Set(parsed.flatMap((r) => (r && typeof r === "object" ? Object.keys(r as object) : [])))];
      rows = [keys, ...parsed.map((r) => keys.map((k) => String((r as Record<string, unknown>)?.[k] ?? "")))];
    } else {
      rows = parseDelimitedRows(text);
    }
    if (!alive()) return;
    if (rows.length === 0 || rows.every((row) => row.every((cell) => cell.trim() === ""))) {
      host.append(note(t("explorer.thisTableIsEmptyThere")));
      return;
    }
    const shown = rows.slice(0, 201);
    const node = el("table", "dv-table");
    shown.forEach((cells, index) => {
      const tr = el("tr");
      for (const cell of cells.slice(0, 40)) tr.append(el(index === 0 ? "th" : "td", "", cell));
      node.append(tr);
    });
    const scroll = el("div", "dv-scroll");
    scroll.append(node);
    host.append(scroll);
    host.append(note(
      t("explorer.rowsColumns", { toLocaleString: (rows.length - 1).toLocaleString(), length: rows[0]!.length }) +
      (rows.length > 201 ? (rows[0]!.length > 40 ? t("explorer.showingTheFirst200First") : t("explorer.showingTheFirst200Local")) : (rows[0]!.length > 40 ? t("explorer.first40ColumnsLocalPreview") : t("explorer.localPreviewColumnTypesAnd"))),
    ));
  });
  return { destroy: stop };
}

/** Numbers out of a delimited or JSON body, for a trace. */
function numbersFrom(text: string): { label: string; values: number[] }[] {
  const trimmed = text.trimStart();
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    const parsed = JSON.parse(text) as unknown;
    const numeric = (v: unknown): v is Array<number | null> =>
      Array.isArray(v) && v.every((n) => n === null || typeof n === "number");
    const samples = (v: Array<number | null>): number[] => v.map((n) => n ?? NaN);
    if (numeric(parsed)) return [{ label: "value", values: samples(parsed) }];
    if (parsed && typeof parsed === "object") {
      return Object.entries(parsed as Record<string, unknown>)
        .filter((entry): entry is [string, Array<number | null>] => numeric(entry[1]))
        .map(([label, v]) => ({ label, values: samples(v) }));
    }
    return [];
  }
  const rows = parseDelimitedRows(text);
  const head = rows[0];
  if (!head) return [];
  const numericHeader = head.every((c) => c.trim() !== "" && Number.isFinite(Number(c)));
  const names = numericHeader ? head.map((_, i) => `column ${i + 1}`) : head;
  const body = numericHeader ? rows : rows.slice(1);
  const columns: number[][] = names.map(() => []);
  for (const cells of body) {
    // Iterate columns, not supplied cells: a short record still occupies one sample in every trace.
    columns.forEach((column, i) => {
      const cell = cells[i]?.trim();
      column.push(cell === undefined || cell === "" ? NaN : Number(cell));
    });
  }
  return names
    .map((label, i) => ({ label, values: columns[i] ?? [] }))
    // A column of names is not a trace; keeping it would draw a flat line labelled "station".
    .filter((c) => c.values.length > 0 && c.values.some((v) => Number.isFinite(v)));
}

function series(host: HTMLElement, source: DataSource, alive: () => boolean, stop: () => void): DataViewHandle {
  attempt(host, alive, async () => {
    const bytes = await bytesOf(source);
    const columns = numbersFrom(new TextDecoder().decode(bytes)).filter((column) => column.values.some(Number.isFinite));
    if (!alive()) return;
    if (columns.length === 0) {
      host.append(note(t("explorer.nothingInThisReadsAs")));
      return;
    }
    const canvas = el("canvas", "dv-canvas");
    host.append(canvas);
    const colours = ["--accent", "--warning", "--error", "--accent-text"].map((n) => themeColour(host, n, "#0d7a5a"));
    // A non-finite sample becomes null rather than zero. Zero is a reading; a gap is not, and a
    // trace that drops to the axis where the instrument stopped is a picture of an event that did
    // not happen.
    const bands: SeriesBand[] = columns.slice(0, 4).map((c) => ({
      key: c.label,
      label: c.label,
      units: null,
      values: c.values.map((v) => (Number.isFinite(v) ? v : null)),
    }));
    const layout = drawSeries(canvas, bands, {
      width: Math.max(240, host.clientWidth - 8),
      height: 220,
      colours,
      axis: themeColour(host, "--text-3", "#667"),
      windowFill: themeColour(host, "--accent-soft", "#e7f3ee"),
    });
    // A path with only moveTo is invisible. Mark isolated finite samples without connecting them
    // across missing values, using the renderer's actual plot bounds and the same per-band scale.
    const ctx = layout === null ? null : canvas.getContext("2d");
    const isolated: string[] = [];
    let isolatedCount = 0;
    for (const [bandIndex, band] of bands.entries()) {
      const { min, max } = rangeOf(columns[bandIndex]!.values);
      const span = max - min || 1;
      if (ctx) ctx.fillStyle = colours[bandIndex % colours.length]!;
      for (const [sampleIndex, sample] of band.values.entries()) {
        if (sample === null || band.values[sampleIndex - 1] != null || band.values[sampleIndex + 1] != null) continue;
        isolatedCount += 1;
        if (isolated.length < 20) isolated.push(`${band.label}, sample ${sampleIndex + 1}: ${sample}`);
        if (ctx && layout) {
          const x = layout.left + sampleIndex / Math.max(1, band.values.length - 1) * layout.width;
          const y = layout.top + layout.height - (sample - min) / span * layout.height;
          ctx.fillRect(x - 2, y - 2, 4, 4);
        }
      }
    }
    if (isolatedCount > 0) {
      const values = note(t("explorer.isolatedSamplesAreMarkedWith", { join: isolated.join("; ") }) +
        (isolatedCount > isolated.length ? t("explorer.showingValuesForTheFirst", { length: isolated.length, isolatedCount }) : "") +
        t("explorer.samplePositionsStartAt1"));
      values.classList.add("dv-series-isolated");
      host.append(values);
    }
    host.append(note(
      (columns.length === 1 ? t("explorer.numericColumn", { length: columns.length }) : t("explorer.numericColumns", { length: columns.length })) +
      (columns.length > 4 ? t("explorer.samplesDrawingTheFirstFour", { toLocaleString: columns[0]!.values.length.toLocaleString() }) : t("explorer.samplesLocalPreviewInSample", { toLocaleString: columns[0]!.values.length.toLocaleString() })),
    ));
  });
  return { destroy: stop };
}

function array(
  host: HTMLElement, source: DataSource, alive: () => boolean,
  cleanup: Array<() => void>, stop: () => void,
): DataViewHandle {
  attempt(host, alive, async () => {
    const bytes = await bytesOf(source);
    let parsed: NpyArray;
    try {
      parsed = readNpy(bytes);
    } catch (error) {
      // Named, not swallowed: "unsupported dtype <c16" tells somebody what to do next, and a blank
      // pane does not.
      throw new DataViewError(error instanceof Error ? error.message : "This array could not be read.");
    }
    if (!alive()) return;
    // Validate dimensionality before mounting a canvas or slider. Higher axes must never disappear.
    let at = sliceOf(parsed).at;
    const canvas = el("canvas", "dv-canvas");
    const caption = note("");
    const controls = el("div", "dv-controls");
    host.append(canvas, controls, caption);

    const paint = (): void => {
      const slice = sliceOf(parsed, at);
      const { min, max, finite } = rangeOf(slice.values);
      const width = Math.max(240, host.clientWidth - 8);
      // Holes stay holes. `drawRaster` leaves a null cell as the panel's background rather than
      // painting it at the ramp's low end, which would be a made-up measurement over exactly the
      // area where there was none — so a NaN must arrive here as null and not as a number.
      const rows: Array<Array<number | null>> = [];
      for (let y = 0; y < slice.height; y += 1) {
        const row: Array<number | null> = new Array(slice.width);
        for (let x = 0; x < slice.width; x += 1) {
          const v = slice.values[y * slice.width + x];
          row[x] = v === undefined || !Number.isFinite(v) ? null : v;
        }
        rows.push(row);
      }
      drawRaster(
        canvas,
        { width: slice.width, height: slice.height, values: rows, min, max, bounds: null, crs: null, units: null, decimation: 1 },
        { width, height: 260, ramp: "viridis", hillshade: false },
      );
      caption.textContent =
        t("explorer.of", { join: parsed.shape.join(" × "), dtype: parsed.dtype }) +
        `${parsed.fortranOrder ? t("explorer.columnMajor") : ""} — ` +
        t("explorer.sliceOfValuesTo", { value: slice.at + 1, of: slice.of, toPrecision: min.toPrecision(4), toPrecision2: max.toPrecision(4) }) +
        `${finite < slice.values.length ? t("explorer.cellsWithNoValue", { value: slice.values.length - finite }) : ""}. ` +
        t("explorer.localPreviewInFileAxis");
    };

    const depth = parsed.shape.length >= 3 ? parsed.shape[0]! : 1;
    if (depth > 1) {
      const slider = el("input", "dv-slider");
      slider.type = "range";
      slider.min = "0";
      slider.max = String(depth - 1);
      slider.value = String(at);
      slider.setAttribute("aria-label", t("explorer.whichSlice"));
      slider.addEventListener("input", () => { at = Number(slider.value); paint(); });
      controls.append(slider);
    }
    paint();

    // Repainted on resize: a canvas sized once is a canvas that is wrong the moment the pane moves.
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(() => { if (alive()) paint(); });
      observer.observe(host);
      cleanup.push(() => observer.disconnect());
    }
  });
  return { destroy: stop };
}

function graph(host: HTMLElement, source: DataSource, alive: () => boolean, stop: () => void): DataViewHandle {
  attempt(host, alive, async () => {
    const bytes = await bytesOf(source);
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { nodes?: unknown[]; edges?: unknown[]; links?: unknown[] };
    if (!alive()) return;
    const nodes = Array.isArray(parsed.nodes) ? parsed.nodes : [];
    const edges = Array.isArray(parsed.edges) ? parsed.edges : Array.isArray(parsed.links) ? parsed.links : [];
    if (nodes.length === 0 && edges.length === 0) {
      host.append(note(t("explorer.thisDoesNotReadAs")));
      return;
    }
    host.append(note(t("explorer.nodesEdges", { toLocaleString: nodes.length.toLocaleString(), toLocaleString2: edges.length.toLocaleString() })));
    const list = el("ul", "dv-list");
    for (const node of nodes.slice(0, 40)) {
      const record = node as Record<string, unknown>;
      list.append(el("li", "", String(record["label"] ?? record["name"] ?? record["id"] ?? "(unnamed)")));
    }
    host.append(list);
    if (nodes.length > 40) host.append(note(t("explorer.showing40OfNodes", { toLocaleString: nodes.length.toLocaleString() })));
  });
  return { destroy: stop };
}

function shapes(host: HTMLElement, source: DataSource, stop: () => void): DataViewHandle {
  /*
   * Named rather than drawn, and that is a decision worth stating.
   *
   * A shapefile or an OBJ needs a projection and a 3-D renderer to mean anything, and this workbench
   * already has one — the geological scene — which works from a scene manifest rather than from raw
   * bytes. Drawing a wireframe here would be a second, worse renderer competing with it.
   */
  host.append(note(
    source.kind === "mesh"
      ? t("explorer.meshesAreShownInThe") +
        t("explorer.addThisToAScene")
      : t("explorer.shapesNeedAProjectionTo") +
        t("explorer.hereItCanBeExported"),
  ));
  return { destroy: stop };
}

/** Every kind is handled. Fails the build rather than the reader if one is ever added. */
const _exhaustive: readonly DataKind[] = DATA_KINDS;
void _exhaustive;

/**
 * Depth tracks: one column per curve, depth running down, drawn as the envelope of each step.
 *
 * A band rather than a line because the daemon sends the lowest and highest reading in each step —
 * at 0.5 ft over 12,000 ft a log is 25,000 samples against a few hundred pixels, and a line through
 * every sixtieth sample smooths away exactly the thin beds and spikes somebody is reading a log to
 * find.
 *
 * Gaps stay gaps. An interval where a tool was not run is left blank rather than bridged, because a
 * line drawn across it asserts a reading nobody took.
 */
function wellLog(
  host: HTMLElement, source: DataSource, alive: () => boolean,
  cleanup: Array<() => void>, stop: () => void,
): DataViewHandle {
  attempt(host, alive, async () => {
    let log: LogTracks;
    try {
      log = await source.wellLog!(source.path!);
    } catch (error) {
      // A lidar cloud shares the extension, and the daemon says which it found. Reporting that is
      // more useful than "could not read", which reads as a broken file.
      throw new DataViewError(error instanceof Error ? error.message : "This log could not be read.");
    }
    if (!alive()) return;

    const name = log.well["WELL"] ?? t("explorer.anUnnamedWell");
    const unit = log.depthUnit ?? "";
    host.append(note(
      t("explorer.to", { name, value: log.start ?? "?", value2: log.stop ?? "?", unit }) +
      t("explorer.depthStepsCurvesWithReadings", { toLocaleString: log.depths.toLocaleString(), length: log.curves.length }),
    ));

    const strip = el("div", "dv-tracks");
    const height = 260;
    for (const curve of log.curves.slice(0, 8)) {
      if (curve.min === null || curve.max === null) continue;
      const column = el("div", "dv-track");
      column.append(el("span", "dv-track-name", curve.mnemonic));
      column.append(el("span", "dv-track-unit muted", curve.unit ?? ""));
      const canvas = el("canvas", "dv-track-canvas");
      column.append(canvas);
      // Range under the track, because a track with no numbers on it cannot be read against another.
      column.append(el("span", "dv-track-range muted", `${curve.min.toPrecision(3)} – ${curve.max.toPrecision(3)}`));
      strip.append(column);

      const draw = (): void => {
        const width = Math.max(48, canvas.clientWidth);
        const ratio = window.devicePixelRatio || 1;
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
        const ctx = canvas.getContext("2d");
        if (ctx === null) return;
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.clearRect(0, 0, width, height);
        const lo = curve.min!;
        const hi = curve.max!;
        const span = hi - lo || 1;
        const x = (v: number): number => ((v - lo) / span) * (width - 4) + 2;
        const y = (i: number): number => (i / Math.max(1, curve.band.length - 1)) * (height - 2) + 1;
        ctx.fillStyle = themeColour(host, "--accent-soft", "#e7f3ee");
        ctx.strokeStyle = themeColour(host, "--accent", "#0d7a5a");
        ctx.lineWidth = 1;
        curve.band.forEach((step, i) => {
          // A null step is a depth where nothing was recorded. Skipped, never bridged.
          if (step === null) return;
          const [, min, max] = step;
          const top = y(i);
          ctx.fillRect(x(min), top, Math.max(1, x(max) - x(min)), Math.max(1, (height - 2) / curve.band.length));
        });
      };
      draw();
      if (typeof ResizeObserver !== "undefined") {
        const observer = new ResizeObserver(() => { if (alive()) draw(); });
        observer.observe(canvas);
        cleanup.push(() => observer.disconnect());
      }
    }
    host.append(strip);
    if (log.curves.length > 8) host.append(note(t("explorer.showing8OfCurvesWith", { length: log.curves.length })));
    host.append(note(log.limits));
  });
  return { destroy: stop };
}
