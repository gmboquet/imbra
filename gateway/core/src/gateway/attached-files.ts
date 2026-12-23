import { readFileSync, statSync } from "node:fs";
import { basename, extname } from "node:path";

const TEXT_LIKE = new Set([".txt", ".csv", ".tsv", ".pck", ".dat", ".json", ".md", ".log", ".prn", ".xyz"]);
const PICTURES = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".tif", ".tiff", ".bmp"]);
const AUDIO = new Set([".wav", ".mp3", ".m4a", ".aac", ".flac", ".ogg", ".opus"]);
const DOCUMENTS = new Set([".pdf", ".docx", ".doc", ".pptx", ".xlsx", ".rtf"]);
const SEISMIC = new Set([".sgy", ".segy", ".su"]);
const HEAD_BYTES = 256 * 1024;
const MAX_FILES = 20;

export function attachedFileSummary(path: string): string {
  const ext = extname(path).toLowerCase();
  let size = 0;
  try { size = statSync(path).size; } catch { return "not readable"; }
  const bytes = `${formatBytes(size)}`;
  if (ext === ".las") return `${lasSummary(path) ?? "LAS well log"}, ${bytes}`;
  if (PICTURES.has(ext)) return `picture, ${bytes}; what a vision model read off it is in the packet when it was read`;
  if (AUDIO.has(ext)) return `audio, ${bytes}; its transcript is in the packet when it was transcribed`;

  if (DOCUMENTS.has(ext)) return `document, ${bytes}; the read tool returns its text`;
  if (SEISMIC.has(ext)) return `seismic trace file, ${bytes}; its headers are in the packet, the traces are not`;
  if (TEXT_LIKE.has(ext) || ext === "") {
    const shape = textShape(path, size);
    return shape ? `${shape}, ${bytes}` : `${bytes}`;
  }
  return `${ext.slice(1) || "unknown"} file, ${bytes}`;
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} bytes`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function head(path: string, max = HEAD_BYTES): string {
  try {
    const buffer = readFileSync(path);
    return buffer.subarray(0, max).toString("latin1");
  } catch {
    return "";
  }
}

function lasSummary(path: string): string | null {
  const text = head(path);
  if (!/~V/i.test(text)) return null;
  const field = (name: string): { unit: string; value: string } | null => {
    const found = new RegExp(`^\\s*${name}\\s*\\.(\\S*)\\s+(\\S+)`, "m").exec(text);
    return found ? { unit: found[1] ?? "", value: found[2] ?? "" } : null;
  };
  const start = field("STRT"), stop = field("STOP"), step = field("STEP"), well = field("WELL");
  const curves: string[] = [];
  const curveSection = /~C[^\n]*\n([\s\S]*?)(?=\n~|$)/i.exec(text)?.[1] ?? "";
  for (const line of curveSection.split("\n")) {
    const found = /^\s*([A-Za-z0-9_:.-]+?)\s*\./.exec(line);
    if (found && !line.trim().startsWith("#")) curves.push(found[1]!);
  }
  const wellName = well ? text.match(/^\s*WELL\s*\.\s*(.*?)\s*:/m)?.[1]?.trim() : null;
  const parts = [`LAS well log${wellName ? ` for ${wellName}` : ""}`];
  if (curves.length) parts.push(`${curves.length} curves (${curves.slice(0, 16).join(", ")}${curves.length > 16 ? ", …" : ""})`);
  if (start && stop) parts.push(`depth ${start.value}–${stop.value} ${start.unit || stop.unit}${step ? ` step ${step.value}` : ""}`);
  return parts.join(": ").replace(": depth", ", depth");
}

function textShape(path: string, size: number): string | null {
  const text = head(path);
  if (text === "" || /[\u0000]/.test(text.slice(0, 4096))) return size ? "binary" : null;
  const headLines = text.split("\n");
  const first = headLines.find((line) => line.trim() !== "")?.trim() ?? "";
  const lines = size <= HEAD_BYTES ? headLines.length - (text.endsWith("\n") ? 1 : 0) : Math.round((headLines.length - 1) * (size / text.length));
  return `text, about ${lines.toLocaleString("en-US")} lines${first ? `; first line: ${first.length > 100 ? `${first.slice(0, 99)}…` : first}` : ""}`;
}

export function attachedKinds(paths: readonly string[]): string[] {
  const kinds = new Set<string>();
  for (const path of paths) {
    const ext = extname(path).toLowerCase();
    kinds.add(ext === ".las" ? "well log" : PICTURES.has(ext) ? "picture" : AUDIO.has(ext) ? "recording"
      : DOCUMENTS.has(ext) ? "document" : SEISMIC.has(ext) ? "seismic" : TEXT_LIKE.has(ext) ? "table or text" : "other");
  }
  return [...kinds];
}

export function attachedFilesNote(paths: readonly string[]): string {
  const staged = paths.slice(0, MAX_FILES);
  if (staged.length === 0) return "";
  const lines = staged.map((path) => `- ${basename(path)} — ${path} — ${attachedFileSummary(path)}`);
  const more = paths.length > MAX_FILES ? `\n- and ${paths.length - MAX_FILES} more` : "";
  return (
    "Attached files, staged where your tools can open them. The passages above are excerpts of these files for " +
    "reading; for any computation, plot or measurement open the file itself at its path, with Python or the file tools.\n" +
    lines.join("\n") + more
  );
}
