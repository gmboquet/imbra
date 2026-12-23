export interface ImageSize {
  width: number;
  height: number;
}

export const SMALLEST_DESCRIBABLE = 128;

const u16be = (b: Buffer, at: number): number => (b[at]! << 8) | b[at + 1]!;
const u32be = (b: Buffer, at: number): number => b.readUInt32BE(at);

export function imageSize(bytes: Buffer): ImageSize | null {
  if (bytes.length < 16) return null;

  if (bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47 && bytes.toString("latin1", 12, 16) === "IHDR") {
    return { width: u32be(bytes, 16), height: u32be(bytes, 20) };
  }

  const gif = bytes.toString("latin1", 0, 6);
  if (gif === "GIF87a" || gif === "GIF89a") {
    return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
  }

  if (bytes.toString("latin1", 0, 2) === "BM" && bytes.length >= 26) {
    return { width: Math.abs(bytes.readInt32LE(18)), height: Math.abs(bytes.readInt32LE(22)) };
  }

  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") {
    const chunk = bytes.toString("latin1", 12, 16);

    if (chunk === "VP8 " && bytes.length >= 30) {
      return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
    }

    if (chunk === "VP8L" && bytes.length >= 25) {
      const bits = bytes.readUInt32LE(21);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }

    if (chunk === "VP8X" && bytes.length >= 30) {
      const at = 24;
      const width = (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16)) + 1;
      const height = (bytes[at + 3]! | (bytes[at + 4]! << 8) | (bytes[at + 5]! << 16)) + 1;
      return { width, height };
    }
    return null;
  }

  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) {
        at += 1;
        continue;
      }
      const marker = bytes[at + 1]!;

      if (marker === 0xff) {
        at += 1;
        continue;
      }
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: u16be(bytes, at + 5), width: u16be(bytes, at + 7) };
      }

      if (marker === 0xda) return null;
      const length = u16be(bytes, at + 2);
      if (length < 2) return null;
      at += 2 + length;
    }
    return null;
  }

  return null;
}

export function worthDescribing(size: ImageSize | null, floor = SMALLEST_DESCRIBABLE): boolean {
  if (size === null) return true;
  if (!Number.isFinite(size.width) || !Number.isFinite(size.height)) return true;
  if (size.width <= 0 || size.height <= 0) return true;
  return size.width >= floor && size.height >= floor;
}

export function tooSmallToDescribe(size: ImageSize, floor = SMALLEST_DESCRIBABLE): string {
  return `${size.width} by ${size.height} pixels, below the ${floor} a description could say anything specific about`;
}
