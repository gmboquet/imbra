import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export const CAVEAT_OPENING = "Recognised from the picture";

export function withoutRecognitionCaveat(text: string): string {
  const trimmed = text.trimEnd();
  if (!trimmed.endsWith(")")) return text;
  const opened = trimmed.lastIndexOf(`(${CAVEAT_OPENING}`);
  return opened === -1 ? text : trimmed.slice(0, opened).trimEnd();
}

export class OpticalError extends Error {}

export interface OpticalWord {
  text: string;

  confidence: number;

  left: number;
  top: number;
  width: number;
  height: number;

  block: number;
  paragraph: number;
  line: number;
}

export interface Attempt {
  segmentation: string;
  words: number;
  confidence: number;
  score: number;
}

export interface OpticalRead {

  text: string;
  words: OpticalWord[];

  confidence: number;

  segmentation: string;
  tried: Attempt[];
  engine: string;

  width: number;
  height: number;

  convertedBy?: string;

  limits: string;
}

export const SEGMENTATIONS: ReadonlyArray<{ psm: number; name: string }> = [
  { psm: 3, name: "auto" },
  { psm: 4, name: "single_column" },
  { psm: 6, name: "single_block" },
  { psm: 11, name: "sparse_text" },
];

export interface OpticalOptions {

  convert?: boolean;

  converter?: { binary: string; args: (from: string, to: string) => string[] };

  converted?: string;

  binary?: string;
  language?: string;

  segmentation?: string;

  wordsFile?: string;
  timeoutMs?: number;

  runFn?: (binary: string, args: readonly string[], timeoutMs: number) => Promise<string>;
}

const LEVEL = { page: 1, word: 5 } as const;

export function parseTsv(tsv: string): { words: OpticalWord[]; width: number; height: number } {
  const lines = tsv.split("\n");
  const header = (lines[0] ?? "").split("\t").map((h) => h.trim());
  const at = (name: string): number => header.indexOf(name);
  const columns = {
    level: at("level"), block: at("block_num"), par: at("par_num"), line: at("line_num"),
    left: at("left"), top: at("top"), width: at("width"), height: at("height"),
    conf: at("conf"), text: at("text"),
  };
  if (columns.level < 0 || columns.text < 0 || columns.conf < 0) {
    throw new OpticalError("the engine's output had no level, text or confidence column");
  }

  const words: OpticalWord[] = [];
  let width = 0;
  let height = 0;
  for (const raw of lines.slice(1)) {
    if (raw.trim() === "") continue;
    const cell = raw.split("\t");
    const level = Number(cell[columns.level]);
    if (level === LEVEL.page) {
      width = Number(cell[columns.width]) || width;
      height = Number(cell[columns.height]) || height;
      continue;
    }
    if (level !== LEVEL.word) continue;

    const text = (cell[columns.text] ?? "").trim();
    if (text === "") continue;
    const conf = Number(cell[columns.conf]);

    if (!Number.isFinite(conf) || conf < 0) continue;
    words.push({
      text,

      confidence: Math.round(Math.min(1, conf / 100) * 1000) / 1000,
      left: Number(cell[columns.left]) || 0,
      top: Number(cell[columns.top]) || 0,
      width: Number(cell[columns.width]) || 0,
      height: Number(cell[columns.height]) || 0,
      block: Number(cell[columns.block]) || 0,
      paragraph: Number(cell[columns.par]) || 0,
      line: Number(cell[columns.line]) || 0,
    });
  }
  return { words, width, height };
}

export function assemble(words: readonly OpticalWord[]): string {
  const paragraphs: string[][] = [];
  let currentParagraph: string[] | null = null;
  let currentLine: string[] | null = null;
  let key = "";
  let paragraphKey = "";
  for (const word of words) {
    const nextParagraph = `${word.block}/${word.paragraph}`;
    const nextLine = `${nextParagraph}/${word.line}`;
    if (nextParagraph !== paragraphKey) {
      currentParagraph = [];
      paragraphs.push(currentParagraph);
      paragraphKey = nextParagraph;
      key = "";
    }
    if (nextLine !== key) {
      currentLine = [];
      currentParagraph?.push("");
      key = nextLine;
    }
    currentLine?.push(word.text);
    if (currentParagraph) currentParagraph[currentParagraph.length - 1] = currentLine!.join(" ");
  }
  return paragraphs.map((lines) => lines.join("\n")).join("\n\n").trim();
}

export function meanConfidence(words: readonly OpticalWord[]): number {
  let weight = 0;
  let total = 0;
  for (const word of words) {
    weight += word.text.length;
    total += word.confidence * word.text.length;
  }
  return weight === 0 ? 0 : Math.round((total / weight) * 1000) / 1000;
}

export function scoreOf(words: readonly OpticalWord[]): number {
  return Math.round(words.reduce((sum, w) => sum + w.confidence * w.text.length, 0) * 100) / 100;
}

export function usableRead(read: OpticalRead): boolean {

  const letters = read.text.replace(/[^\p{L}\p{N}]/gu, "").length;

  return letters >= 12 && (read.confidence >= 0.5 || scoreOf(read.words) >= CONFIDENT_CHARACTERS);
}

export function legibleLines(read: OpticalRead, sure = 0.6): { text: string; kept: number; setAside: number } {
  const lines = new Map<string, OpticalWord[]>();
  for (const word of read.words) {
    const key = `${word.block}/${word.paragraph}/${word.line}`;
    const line = lines.get(key);
    if (line) line.push(word);
    else lines.set(key, [word]);
  }
  const kept: OpticalWord[] = [];
  let setAside = 0;
  for (const line of lines.values()) {
    const characters = line.reduce((sum, word) => sum + word.text.length, 0);
    const confident = line.filter((word) => word.confidence >= sure).reduce((sum, word) => sum + word.text.length, 0);
    const says = line.map((word) => word.text).join(" ");
    if (characters > 0 && confident * 2 >= characters && /\p{N}|\p{L}{3}/u.test(says)) kept.push(...line);
    else setAside += 1;
  }
  return { text: assemble(kept), kept: lines.size - setAside, setAside };
}

export const CONFIDENT_CHARACTERS = 400;

async function defaultRun(binary: string, args: readonly string[], timeoutMs: number): Promise<string> {
  const { stdout } = await run(binary, [...args], { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

export const RECOGNISER_ENV = "IMBRA_GATEWAY_RECOGNISER";

export const USUAL_PLACES = [
  "/opt/homebrew/bin/tesseract",
  "/usr/local/bin/tesseract",
  "/usr/bin/tesseract",
  "/opt/local/bin/tesseract",
  "tesseract",
];

export async function findOpticalBinary(
  options: Pick<OpticalOptions, "runFn" | "timeoutMs"> & { places?: readonly string[] } = {},
): Promise<string | null> {

  const nominated = process.env[RECOGNISER_ENV];
  const places = options.places ?? (nominated ? [nominated, ...USUAL_PLACES] : USUAL_PLACES);
  for (const place of places) {
    if ((await opticalEngine({ binary: place, runFn: options.runFn, timeoutMs: options.timeoutMs })) !== null) {
      return place;
    }
  }
  return null;
}

const engineNames = new Map<string, string>();

async function engineName(
  binary: string,
  runFn: OpticalOptions["runFn"],
  timeoutMs: number,
): Promise<string> {
  const known = engineNames.get(binary);
  if (known !== undefined) return known;
  const found = (await opticalEngine({ binary, runFn, timeoutMs }))?.engine ?? binary;
  engineNames.set(binary, found);
  return found;
}

export async function opticalEngine(
  options: Pick<OpticalOptions, "binary" | "runFn" | "timeoutMs"> = {},
): Promise<{ engine: string; languages: string[] } | null> {
  const binary = options.binary ?? "tesseract";
  const runner = options.runFn ?? defaultRun;
  try {
    const version = await runner(binary, ["--version"], options.timeoutMs ?? 10_000);
    const first = version.split("\n")[0]?.trim() ?? "tesseract";
    let languages: string[] = [];
    try {
      const listed = await runner(binary, ["--list-langs"], options.timeoutMs ?? 10_000);
      languages = listed.split("\n").slice(1).map((l) => l.trim()).filter((l) => l !== "");
    } catch {

    }
    return { engine: first, languages };
  } catch {
    return null;
  }
}

export const CONVERTER_ENV = "IMBRA_GATEWAY_IMAGE_CONVERTER";

const CONVERTERS: ReadonlyArray<{ binary: string; args: (from: string, to: string) => string[] }> = [
  { binary: "sips", args: (from, to) => ["-s", "format", "png", from, "--out", to] },
  { binary: "magick", args: (from, to) => [from, to] },
  { binary: "convert", args: (from, to) => [from, to] },
  { binary: "gdal_translate", args: (from, to) => ["-of", "PNG", from, to] },
];

export async function findImageConverter(
  options: Pick<OpticalOptions, "runFn" | "timeoutMs"> = {},
): Promise<{ binary: string; args: (from: string, to: string) => string[] } | null> {
  const runner = options.runFn ?? defaultRun;
  const nominated = process.env[CONVERTER_ENV];
  const candidates = nominated
    ? [{ binary: nominated, args: (from: string, to: string) => ["-s", "format", "png", from, "--out", to] }, ...CONVERTERS]
    : CONVERTERS;
  for (const candidate of candidates) {
    try {
      await runner(candidate.binary, ["--version"], options.timeoutMs ?? 10_000);
      return candidate;
    } catch {

      if (candidate.binary === "sips") {
        try {
          await runner("sips", ["--help"], options.timeoutMs ?? 10_000);
          return candidate;
        } catch {

        }
      }
    }
  }
  return null;
}

function isFormatRefusal(message: string): boolean {
  return /tiled format is not supported|Unsupported.{0,20}(format|compression)|pixReadFromTiffStream|cannot read input file|Image file .* cannot be (read|opened)/i.test(
    message,
  );
}

export async function readOptically(path: string, options: OpticalOptions = {}): Promise<OpticalRead | null> {
  const binary = options.binary ?? "tesseract";
  const language = options.language ?? "eng";
  const runner = options.runFn ?? defaultRun;
  const timeoutMs = options.timeoutMs ?? 120_000;

  const modes = options.segmentation
    ? SEGMENTATIONS.filter((m) => m.name === options.segmentation)
    : SEGMENTATIONS;
  if (modes.length === 0) throw new OpticalError(`unknown segmentation ${options.segmentation}`);

  const tried: Attempt[] = [];
  let best: { words: OpticalWord[]; width: number; height: number; mode: string; score: number } | null = null;
  let firstFailure: string | null = null;

  for (const mode of modes) {
    const args = [path, "-", "-l", language, "--psm", String(mode.psm)];
    if (options.wordsFile) args.push("--user-words", options.wordsFile);
    args.push("tsv");
    let tsv: string;
    try {
      tsv = await runner(binary, args, timeoutMs);
    } catch (error) {

      firstFailure ??= error instanceof Error ? error.message : "unknown";
      continue;
    }
    const { words, width, height } = parseTsv(tsv);
    const score = scoreOf(words);
    tried.push({ segmentation: mode.name, words: words.length, confidence: meanConfidence(words), score });
    if (best === null || score > best.score) best = { words, width, height, mode: mode.name, score };
  }

  if (best === null && firstFailure !== null && isFormatRefusal(firstFailure) && options.convert !== false) {
    const converter = options.converter ?? (await findImageConverter({ runFn: options.runFn, timeoutMs }));
    if (converter) {
      const to = join(await mkdtemp(join(tmpdir(), "imbra-convert-")), "page.png");
      try {
        await runner(converter.binary, converter.args(path, to), timeoutMs);
        const second = await readOptically(to, { ...options, convert: false, converted: converter.binary });
        if (second !== null) return { ...second, convertedBy: converter.binary };
      } catch (error) {

        firstFailure = `${firstFailure} — converting with ${converter.binary} failed too: ${
          error instanceof Error ? error.message.slice(0, 200) : "unknown"
        }`;
      } finally {
        await rm(dirname(to), { recursive: true, force: true }).catch(() => {});
      }
    } else {
      firstFailure =
        `${firstFailure} — and no image converter is on this machine, so it could not be turned into ` +
        `something the recogniser opens. Install one (sips ships with macOS; ImageMagick or GDAL do as ` +
        `well) or set ${CONVERTER_ENV}.`;
    }
  }

  if (best === null) {
    throw new OpticalError(
      `no segmentation could be run on ${path}: ${firstFailure ?? "the engine produced nothing"}`,
    );
  }
  if (best.words.length === 0) return null;

  const engine = await engineName(binary, options.runFn, timeoutMs);
  const confidence = meanConfidence(best.words);
  const unsure = best.words.filter((w) => w.confidence < 0.6).length;
  return {
    text: assemble(best.words),
    words: best.words,
    confidence,
    segmentation: best.mode,
    tried,
    engine,
    width: best.width,
    height: best.height,
    limits:
      `${CAVEAT_OPENING} rather than read from text, so the glyphs may be wrong; the engine ` +
      `puts this page at ${Math.round(confidence * 100)}%` +
      (unsure > 0 ? `, and was unsure of ${unsure} of its ${best.words.length} words.` : ".") +
      (modes.length > 1 ? ` Layout chosen as ${best.mode} of ${tried.length} tried.` : ""),
  };
}
