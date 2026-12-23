import { execFile } from "node:child_process";
import { pythonInterpreter } from "../python-interpreter.js";

export const VISION_MAX_SIDE = 1600;

export interface Sized {
  bytes: Buffer;
  mediaType: string;
  width: number | null;
  height: number | null;

  downscaledFrom?: { width: number; height: number };

  notDownscaled?: string;
}

export function imageDimensions(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  if (bytes.length >= 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) { at += 1; continue; }
      const marker = bytes[at + 1]!;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue; }
      const length = bytes.readUInt16BE(at + 2);
      const startOfFrame = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf);
      if (startOfFrame) return { height: bytes.readUInt16BE(at + 5), width: bytes.readUInt16BE(at + 7) };
      at += 2 + length;
    }
    return null;
  }
  if (bytes.length >= 30 && bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") {
    const chunk = bytes.subarray(12, 16).toString("latin1");
    if (chunk === "VP8X") return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
    if (chunk === "VP8 ") return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  }
  return null;
}

const RESIZE = [
  "import sys",
  "from PIL import Image",
  "from io import BytesIO",
  "data = sys.stdin.buffer.read()",
  "im = Image.open(BytesIO(data))",
  "im.load()",
  "if im.mode not in ('RGB', 'RGBA', 'L'): im = im.convert('RGB')",
  "im.thumbnail((int(sys.argv[1]), int(sys.argv[1])), Image.LANCZOS)",
  "out = BytesIO(); im.save(out, format='PNG', optimize=True)",
  "sys.stdout.buffer.write(out.getvalue())",
].join("\n");

export async function downscaleForVision(bytes: Buffer, mediaType: string, options: { maxSide?: number; python?: string; timeoutMs?: number } = {}): Promise<Sized> {
  const maxSide = options.maxSide ?? VISION_MAX_SIDE;
  const dims = imageDimensions(bytes);
  if (!dims) return { bytes, mediaType, width: null, height: null, notDownscaled: "its dimensions could not be read" };
  if (Math.max(dims.width, dims.height) <= maxSide) return { bytes, mediaType, width: dims.width, height: dims.height };
  const python = options.python ?? pythonInterpreter();
  try {
    const out = await new Promise<Buffer>((resolve, reject) => {
      const child = execFile(python, ["-c", RESIZE, String(maxSide)], { encoding: "buffer", maxBuffer: 64 * 1024 * 1024, timeout: options.timeoutMs ?? 60_000 }, (error, stdout) => {
        if (error) reject(error); else resolve(stdout as Buffer);
      });
      child.stdin?.on("error", () => undefined);
      child.stdin?.end(bytes);
    });
    const resized = imageDimensions(out);
    if (!resized || out.length === 0) throw new Error("the resized picture is not a picture");
    return { bytes: out, mediaType: "image/png", width: resized.width, height: resized.height, downscaledFrom: dims };
  } catch (error) {
    const why = error instanceof Error ? error.message.split("\n")[0]! : "unknown";
    return { bytes, mediaType, width: dims.width, height: dims.height, notDownscaled: `${python} could not resize it: ${why}` };
  }
}
