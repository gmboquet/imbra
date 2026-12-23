export const PLAYABLE: Readonly<Record<string, string>> = {
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".flac": "audio/flac",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".aiff": "audio/aiff",
  ".aif": "audio/aiff",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};

export type ByteRange = { kind: "whole" } | { kind: "part"; start: number; end: number } | { kind: "unsatisfiable" };

export function byteRange(header: string | undefined, size: number): ByteRange {
  if (header === undefined || header.trim() === "") return { kind: "whole" };
  const unit = /^\s*bytes\s*=(.*)$/i.exec(header);
  if (unit === null) return { kind: "unsatisfiable" };
  const specs = unit[1]!.split(",");
  if (specs.length > 1) return specs.every((spec) => /^\s*(?:\d+-\d*|-\d+)\s*$/.test(spec)) ? { kind: "whole" } : { kind: "unsatisfiable" };
  const spec = /^\s*(\d*)-(\d*)\s*$/.exec(specs[0]!);
  if (spec === null || (spec[1] === "" && spec[2] === "")) return { kind: "unsatisfiable" };
  if (spec[1] === "") {
    const suffix = Number(spec[2]);
    return suffix === 0 || size === 0 ? { kind: "unsatisfiable" } : { kind: "part", start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(spec[1]);
  const last = spec[2] === "" ? size - 1 : Number(spec[2]);
  if (start >= size || last < start) return { kind: "unsatisfiable" };
  return { kind: "part", start, end: Math.min(last, size - 1) };
}
