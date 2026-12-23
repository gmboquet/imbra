export type GenericTextAssessment = { safe: true } | { safe: false; because: string };

const SIGNATURES: ReadonlyArray<readonly [string, Buffer]> = [
  ["PDF", Buffer.from("%PDF-")],
  ["ZIP", Buffer.from([0x50, 0x4b, 3, 4])],
  ["ZIP", Buffer.from([0x50, 0x4b, 5, 6])],
  ["ZIP", Buffer.from([0x50, 0x4b, 7, 8])],
  ["PNG", Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10])],
  ["JPEG", Buffer.from([0xff, 0xd8, 0xff])],
  ["GIF", Buffer.from("GIF87a")], ["GIF", Buffer.from("GIF89a")],
  ["TIFF", Buffer.from([0x49, 0x49, 42, 0])], ["TIFF", Buffer.from([0x4d, 0x4d, 0, 42])],
  ["BigTIFF", Buffer.from([0x49, 0x49, 43, 0])], ["BigTIFF", Buffer.from([0x4d, 0x4d, 0, 43])],
  ["HDF5", Buffer.from([0x89, 0x48, 0x44, 0x46, 13, 10, 26, 10])],
  ["HDF4", Buffer.from([14, 3, 19, 1])],
  ["NetCDF", Buffer.from([0x43, 0x44, 0x46, 1])],
  ["NetCDF", Buffer.from([0x43, 0x44, 0x46, 2])],
  ["NetCDF", Buffer.from([0x43, 0x44, 0x46, 5])],
  ["GLB", Buffer.from("glTF")], ["LAS", Buffer.from("LASF")],
  ["NumPy", Buffer.from([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59])],
  ["SQLite", Buffer.from("SQLite format 3\u0000")],
  ["Ogg", Buffer.from("OggS")], ["FLAC", Buffer.from("fLaC")],
  ["RIFF", Buffer.from("RIFF")],
  ["EBML", Buffer.from([0x1a, 0x45, 0xdf, 0xa3])],
  ["gzip", Buffer.from([0x1f, 0x8b])], ["bzip2", Buffer.from("BZh")],
  ["xz", Buffer.from([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0])],
  ["7-Zip", Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])],
  ["ELF", Buffer.from([0x7f, 0x45, 0x4c, 0x46])],
  ["WebAssembly", Buffer.from([0, 0x61, 0x73, 0x6d])],
];

export function assessGenericText(bytes: Buffer, decodedText: string): GenericTextAssessment {
  for (const [name, signature] of SIGNATURES) {
    if (bytes.length >= signature.length && bytes.subarray(0, signature.length).equals(signature)) {
      return { safe: false, because: `${name} signature requires a format decoder; generic text extraction was refused` };
    }
  }
  let controls = 0, surrogates = 0;
  for (let i = 0; i < decodedText.length; i++) {
    const code = decodedText.charCodeAt(i);
    if (code === 0) return { safe: false, because: "decoded NUL characters indicate non-text content; generic text extraction was refused" };

    if ((code < 32 && ![9, 10, 12, 13].includes(code)) || (code >= 127 && code <= 159 && code !== 133)) controls++;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = decodedText.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
      else surrogates++;
    } else if (code >= 0xdc00 && code <= 0xdfff) surrogates++;
  }
  if (surrogates > 0) return { safe: false, because: "unpaired UTF-16 surrogates are not readable text; generic text extraction was refused" };
  if (controls >= 3 && controls / Math.max(1, decodedText.length) > 0.02) {
    return { safe: false, because: "control-heavy content is not readable text; generic text extraction was refused" };
  }
  const utf8Bytes = bytes.subarray(bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])) ? 3 : 0);

  if (decodedText === utf8Bytes.toString("utf8")) {
    const replacements = (decodedText.match(/\ufffd/g) ?? []).length;
    let literal = 0;
    for (let i = 0; i < utf8Bytes.length - 2; i++) {
      if (utf8Bytes[i] === 0xef && utf8Bytes[i + 1] === 0xbf && utf8Bytes[i + 2] === 0xbd) { literal++; i += 2; }
    }
    const damaged = replacements - literal;
    if (damaged >= 4 && damaged / Math.max(1, decodedText.length) > 0.2) {
      return { safe: false, because: "heavy text decoding corruption requires a supported format or encoding; generic text extraction was refused" };
    }
  }
  return { safe: true };
}
