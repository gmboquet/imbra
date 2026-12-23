import { inflateRawSync, inflateSync } from "node:zlib";

export interface PdfTextResult {

  text: string;

  pages: number;

  undecodedRuns: number;

  images: number;

  unreadStreams: number;

  pageTexts: string[];

  placements: ImagePlacement[];

  pageSizes: Array<{ width: number; height: number }>;

  pagePictured: number[];

  pageHidden: number[];
}

export interface ImagePlacement {

  page: number;

  object: number;

  matrix: Matrix;

  rotate: number;
}

type Matrix = [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

function times(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

function formMatrix(body: string): Matrix {
  const numbers = (valueOf(body, "Matrix") ?? "").match(/[+-]?(?:\d+\.?\d*|\.\d+)/g)?.map(Number) ?? [];
  return numbers.length === 6 && numbers.every(Number.isFinite) ? numbers as Matrix : IDENTITY;
}

export const WORD_GAP = -100;

interface Font {

  twoByte: boolean;

  toUnicode: Map<number, string> | null;

  encoding: "WinAnsiEncoding" | "MacRomanEncoding" | "StandardEncoding" | null;

  differences: Map<number, string> | null;

  unicodeCodes?: boolean;
}

export function pdfObjects(raw: string): Map<number, string> {
  const objects = new Map<number, string>();
  for (const match of raw.matchAll(/(?:^|[^0-9])(\d+)\s+\d+\s+obj\b([\s\S]*?)\bendobj\b/g)) {
    objects.set(Number(match[1]), match[2] ?? "");
  }
  for (const [, body] of [...objects]) {
    if (!/\/Type\s*\/ObjStm\b/.test(body)) continue;
    const text = streamText(body);
    if (text === null) continue;
    const first = Number(valueOf(body, "First") ?? NaN);
    const count = Number(valueOf(body, "N") ?? NaN);
    if (!Number.isFinite(first) || !Number.isFinite(count)) continue;
    const header = text.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i < count; i++) {
      const number = header[2 * i];
      const offset = header[2 * i + 1];
      const next = i + 1 < count ? header[2 * i + 3] : undefined;
      if (number === undefined || offset === undefined || !Number.isFinite(number)) continue;
      objects.set(number, text.slice(first + offset, next === undefined ? undefined : first + next));
    }
  }
  return objects;
}

export function valueOf(body: string, key: string): string | undefined {
  const at = topLevelKey(body, key);
  if (at < 0) return undefined;
  let i = at + key.length + 1;
  while (i < body.length && /\s/.test(body[i]!)) i++;
  if (i >= body.length) return undefined;
  const rest = body.slice(i);
  const reference = /^(\d+)\s+(\d+)\s+R\b/.exec(rest);
  if (reference) return `${reference[1]} ${reference[2]} R`;
  if (rest.startsWith("<<")) return balanced(rest, "<<", ">>");
  if (rest.startsWith("[")) return balanced(rest, "[", "]");
  if (rest.startsWith("(")) return /^\((?:\\[\s\S]|[^\\)])*\)/.exec(rest)?.[0];
  if (rest.startsWith("<")) return /^<[^>]*>/.exec(rest)?.[0];
  return /^\/?[^\s/<>\[\]()]+/.exec(rest)?.[0];
}

function topLevelKey(body: string, key: string): number {
  const name = `/${key}`;
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === "(") {

      let nest = 1;
      for (i++; i < body.length && nest > 0; i++) {
        if (body[i] === "\\") i++;
        else if (body[i] === "(") nest++;
        else if (body[i] === ")") nest--;
      }
      i--;
      continue;
    }
    if (c === "<") {
      if (body[i + 1] === "<") { depth++; i++; continue; }
      const close = body.indexOf(">", i + 1);
      if (close < 0) return -1;
      i = close;
      continue;
    }
    if (c === ">" && body[i + 1] === ">") {
      depth--;
      i++;
      if (depth <= 0) return -1;
      continue;
    }
    if (c === "[") { depth++; continue; }
    if (c === "]") { depth--; continue; }
    if (c === "/" && depth === 1 && body.startsWith(name, i)) {

      const next = body[i + name.length];
      if (next === undefined || /[\s/<[(]/.test(next)) return i;
    }
  }
  return -1;
}

function balanced(text: string, open: string, close: string): string {
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    if (text[i] === "(") {
      const string = /^\((?:\\[\s\S]|[^\\)])*\)/.exec(text.slice(i));
      i += string ? string[0].length : 1;
      continue;
    }
    if (text.startsWith(open, i)) { depth++; i += open.length; continue; }
    if (text.startsWith(close, i)) {
      depth--;
      i += close.length;
      if (depth === 0) return text.slice(0, i);
      continue;
    }
    i++;
  }
  return text;
}

const REFERENCE = /^(\d+)\s+\d+\s+R$/;

function resolved(objects: Map<number, string>, value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const reference = REFERENCE.exec(value.trim());
  return reference ? objects.get(Number(reference[1])) : value;
}

export function streamText(body: string): string | null {
  const match = /stream\r?\n?([\s\S]*?)endstream/.exec(body);
  if (!match) return null;
  const header = body.slice(0, match.index);
  let data: Buffer = Buffer.from(match[1] ?? "", "latin1");
  for (const filter of filtersOf(header)) {
    const next = FILTERS[filter]?.(data);
    if (next === undefined || next === null) return null;
    data = next;
  }
  return data.toString("latin1");
}

function filtersOf(header: string): string[] {
  const listed = /\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/.exec(header)?.[1] ?? "";
  return [...listed.matchAll(/\/([A-Za-z0-9]+)/g)].map((m) => m[1]!);
}

const FILTERS: Record<string, (data: Buffer) => Buffer | null> = {
  FlateDecode: (data) => {
    try {
      return inflateRawSync(data.subarray(2));
    } catch {
      try {
        return inflateSync(data);
      } catch {
        return null;
      }
    }
  },
  ASCII85Decode: ascii85,
  ASCIIHexDecode: (data) => {
    const hex = data.toString("latin1").split(">")[0]!.replace(/[^0-9A-Fa-f]/g, "");
    return Buffer.from(hex.length % 2 ? `${hex}0` : hex, "hex");
  },
  RunLengthDecode: (data) => {
    const out: number[] = [];
    for (let i = 0; i < data.length;) {
      const length = data[i]!;
      if (length === 128) break;
      if (length < 128) {
        out.push(...data.subarray(i + 1, i + 2 + length));
        i += length + 2;
      } else {
        out.push(...new Array<number>(257 - length).fill(data[i + 1] ?? 0));
        i += 2;
      }
    }
    return Buffer.from(out);
  },
};

function ascii85(data: Buffer): Buffer | null {
  let text = data.toString("latin1").replace(/^\s*<~/, "");
  const end = text.indexOf("~>");
  if (end >= 0) text = text.slice(0, end);
  const out: number[] = [];
  const group: number[] = [];
  const emit = (digits: number[], keep: number): void => {
    let value = 0;
    for (const digit of digits) value = value * 85 + digit;
    out.push(...[Math.floor(value / 16777216) % 256, Math.floor(value / 65536) % 256, Math.floor(value / 256) % 256, value % 256].slice(0, keep));
  };
  for (const character of text) {
    if (character <= " ") continue;
    if (character === "z" && group.length === 0) {
      out.push(0, 0, 0, 0);
      continue;
    }
    const digit = character.charCodeAt(0) - 33;
    if (digit < 0 || digit > 84) return null;
    group.push(digit);
    if (group.length === 5) {
      emit(group, 4);
      group.length = 0;
    }
  }
  if (group.length === 1) return null;
  if (group.length > 1) emit([...group, ...new Array<number>(5 - group.length).fill(84)], group.length - 1);
  return Buffer.from(out);
}

function referencesIn(array: string | undefined): number[] {
  if (!array) return [];
  return [...array.matchAll(/(\d+)\s+\d+\s+R\b/g)].map((m) => Number(m[1]));
}

interface Page {
  body: string;

  inherited: string | undefined;

  size: { width: number; height: number } | null;
}

function boxSize(objects: Map<number, string>, value: string | undefined): { width: number; height: number } | null {
  const numbers = (resolved(objects, value) ?? "").match(/[+-]?(?:\d+\.?\d*|\.\d+)/g)?.map(Number) ?? [];
  if (numbers.length !== 4 || !numbers.every(Number.isFinite)) return null;
  const [x0, y0, x1, y1] = numbers as [number, number, number, number];
  const width = Math.abs(x1 - x0);
  const height = Math.abs(y1 - y0);
  return width > 0 && height > 0 ? { width, height } : null;
}

export function pdfPages(objects: Map<number, string>): Page[] {
  const pages: Page[] = [];
  const seen = new Set<number>();

  const sizeOf = (body: string, inherited: Page["size"]): Page["size"] =>
    boxSize(objects, valueOf(body, "CropBox")) ?? boxSize(objects, valueOf(body, "MediaBox")) ?? inherited;
  const walk = (number: number, inherited: string | undefined, size: Page["size"], depth: number): void => {
    if (seen.has(number) || depth > 64) return;
    seen.add(number);
    const body = objects.get(number);
    if (body === undefined) return;
    const resources = valueOf(body, "Resources") ?? inherited;
    if (/\/Type\s*\/Pages\b/.test(body)) {
      for (const kid of referencesIn(valueOf(body, "Kids"))) walk(kid, resources, sizeOf(body, size), depth + 1);
    } else if (/\/Type\s*\/Page\b/.test(body)) {
      pages.push({ body, inherited: resources, size: sizeOf(body, size) });
    }
  };
  for (const [, body] of objects) {
    if (!/\/Type\s*\/Catalog\b/.test(body)) continue;
    const root = referencesIn(valueOf(body, "Pages"))[0];
    if (root !== undefined) walk(root, undefined, null, 0);
  }
  if (pages.length > 0) return pages;
  for (const [, body] of objects) {
    if (/\/Type\s*\/Page\b/.test(body)) pages.push({ body, inherited: undefined, size: sizeOf(body, null) });
  }
  return pages;
}

function utf16(hex: string): string {
  const clean = hex.replace(/\s+/g, "");
  let out = "";
  for (let i = 0; i + 4 <= clean.length; i += 4) out += String.fromCharCode(parseInt(clean.slice(i, i + 4), 16));
  if (clean.length % 4 === 2) out += String.fromCharCode(parseInt(clean.slice(-2), 16));
  return out;
}

export function parseCMap(text: string): { map: Map<number, string>; codeBytes: number | null } {
  const map = new Map<number, string>();
  let codeBytes: number | null = null;
  const space = /begincodespacerange([\s\S]*?)endcodespacerange/.exec(text);
  const low = space ? /<([0-9A-Fa-f]+)>/.exec(space[1] ?? "") : null;
  if (low) codeBytes = Math.max(1, Math.ceil((low[1] ?? "").length / 2));
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of (block[1] ?? "").matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]*)>/g)) {
      map.set(parseInt(pair[1]!, 16), utf16(pair[2] ?? ""));
    }
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    const tokens = (block[1] ?? "").match(/<[0-9A-Fa-f]*>|\[|\]/g) ?? [];
    let i = 0;
    while (i + 2 < tokens.length) {
      const lo = parseInt(tokens[i]!.slice(1, -1), 16);
      const hi = parseInt(tokens[i + 1]!.slice(1, -1), 16);
      if (tokens[i + 2] === "[") {
        let code = lo;
        let j = i + 3;
        while (j < tokens.length && tokens[j] !== "]") {
          if (code <= hi) map.set(code++, utf16(tokens[j]!.slice(1, -1)));
          j++;
        }
        i = j + 1;
      } else {
        const start = utf16(tokens[i + 2]!.slice(1, -1));
        const last = start.charCodeAt(start.length - 1);
        for (let code = lo; code <= hi && code - lo < 65536; code++) {
          map.set(code, start.slice(0, -1) + String.fromCharCode(last + (code - lo)));
        }
        i += 3;
      }
    }
  }
  return { map, codeBytes };
}

const WINANSI_HIGH: Record<number, string> = {
  0x80: "€", 0x82: "‚", 0x83: "ƒ", 0x84: "„", 0x85: "…", 0x86: "†", 0x87: "‡", 0x88: "ˆ", 0x89: "‰",
  0x8a: "Š", 0x8b: "‹", 0x8c: "Œ", 0x8e: "Ž", 0x91: "‘", 0x92: "’", 0x93: "“", 0x94: "”", 0x95: "•",
  0x96: "–", 0x97: "—", 0x98: "˜", 0x99: "™", 0x9a: "š", 0x9b: "›", 0x9c: "œ", 0x9e: "ž", 0x9f: "Ÿ",
};

const MACROMAN_HIGH: Record<number, string> = {
  0x80: "Ä", 0x81: "Å", 0x82: "Ç", 0x83: "É", 0x84: "Ñ", 0x85: "Ö", 0x86: "Ü", 0x87: "á", 0x88: "à",
  0x89: "â", 0x8a: "ä", 0x8b: "ã", 0x8c: "å", 0x8d: "ç", 0x8e: "é", 0x8f: "è", 0x90: "ê", 0x91: "ë",
  0x92: "í", 0x93: "ì", 0x94: "î", 0x95: "ï", 0x96: "ñ", 0x97: "ó", 0x98: "ò", 0x99: "ô", 0x9a: "ö",
  0x9b: "õ", 0x9c: "ú", 0x9d: "ù", 0x9e: "û", 0x9f: "ü", 0xa0: "†", 0xa1: "°", 0xa5: "•", 0xa7: "ß",
  0xa8: "®", 0xa9: "©", 0xaa: "™", 0xc9: "…", 0xca: " ", 0xd0: "–", 0xd1: "—", 0xd2: "“", 0xd3: "”",
  0xd4: "‘", 0xd5: "’", 0xde: "ﬁ", 0xdf: "ﬂ",
};

const GLYPH_NAMES: Record<string, string> = {
  space: " ", hyphen: "-", endash: "–", emdash: "—", quoteleft: "‘", quoteright: "’", quotedblleft: "“",
  quotedblright: "”", quotesingle: "'", quotedbl: "\"", bullet: "•", ellipsis: "…", periodcentered: "·",
  fi: "ﬁ", fl: "ﬂ", ff: "ﬀ", ffi: "ﬃ", ffl: "ﬄ", degree: "°", minus: "−", multiply: "×", plusminus: "±",
  section: "§", paragraph: "¶", registered: "®", copyright: "©", trademark: "™", percent: "%", ampersand: "&",
  period: ".", comma: ",", colon: ":", semicolon: ";", slash: "/", parenleft: "(", parenright: ")",
  question: "?", exclam: "!", numbersign: "#", dollar: "$", asterisk: "*", plus: "+", equal: "=", less: "<",
  greater: ">", at: "@", bracketleft: "[", bracketright: "]", underscore: "_", braceleft: "{", braceright: "}",
  bar: "|", tilde: "~", asciicircum: "^", asciitilde: "~", grave: "`", backslash: "\\",
  zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9",
};

function glyph(name: string): string | undefined {
  if (GLYPH_NAMES[name] !== undefined) return GLYPH_NAMES[name];
  if (name.length === 1) return name;
  const uni = /^uni([0-9A-Fa-f]{4})$/.exec(name);
  if (uni) return String.fromCharCode(parseInt(uni[1]!, 16));
  return undefined;
}

export function fontFrom(objects: Map<number, string>, body: string): Font {
  const subtype = valueOf(body, "Subtype");
  const twoByte = subtype === "/Type0";
  let toUnicode: Map<number, string> | null = null;
  let codeBytes: number | null = null;
  const cmapObject = resolved(objects, valueOf(body, "ToUnicode"));
  const cmapText = cmapObject === undefined ? null : streamText(cmapObject);
  if (cmapText) {
    const parsed = parseCMap(cmapText);
    if (parsed.map.size > 0) toUnicode = parsed.map;
    codeBytes = parsed.codeBytes;
  }
  let encoding: Font["encoding"] = null;
  let differences: Map<number, string> | null = null;
  const encodingValue = valueOf(body, "Encoding");
  const encodingBody = encodingValue === undefined ? undefined : resolved(objects, encodingValue);
  const named = /\/(WinAnsiEncoding|MacRomanEncoding|StandardEncoding)\b/.exec(encodingBody ?? "");
  if (named) encoding = named[1] as Font["encoding"];
  const diffs = encodingBody === undefined ? undefined : valueOf(encodingBody, "Differences");
  if (diffs) {
    differences = new Map();
    let code = 0;
    for (const token of diffs.matchAll(/(\d+)|\/([^\s/\[\]<>()]+)/g)) {
      if (token[1] !== undefined) { code = Number(token[1]); continue; }
      const text = glyph(token[2] ?? "");
      if (text !== undefined) differences.set(code, text);
      code++;
    }
  }
  const unicodeCodes = twoByte && /^\/Uni[A-Za-z]*-(UCS2|UTF16)-[HV]$/.test(encodingValue?.trim() ?? "");
  return { twoByte: twoByte && codeBytes !== 1, toUnicode, encoding, differences, ...(unicodeCodes ? { unicodeCodes } : {}) };
}

export function literalBytes(literal: string): number[] {
  const inner = literal.slice(1, -1);
  const out: number[] = [];
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]!;
    if (c !== "\\") { out.push(c.charCodeAt(0) & 0xff); continue; }
    const next = inner[i + 1];
    if (next === undefined) break;
    if (/[0-7]/.test(next)) {
      let digits = next;
      while (digits.length < 3 && /[0-7]/.test(inner[i + 1 + digits.length] ?? "")) digits += inner[i + 1 + digits.length];
      out.push(parseInt(digits, 8) & 0xff);
      i += digits.length;
      continue;
    }
    if (next === "\r") { i += inner[i + 2] === "\n" ? 2 : 1; continue; }
    if (next === "\n") { i += 1; continue; }
    const named: Record<string, number> = { n: 10, r: 13, t: 9, b: 8, f: 12 };
    out.push(named[next] ?? next.charCodeAt(0));
    i += 1;
  }
  return out;
}

export function hexBytes(hex: string): number[] {
  const digits = hex.slice(1, -1).replace(/\s+/g, "");
  const out: number[] = [];
  for (let i = 0; i < digits.length; i += 2) out.push(parseInt((digits.slice(i, i + 2) + "0").slice(0, 2), 16));
  return out;
}

function decodeBytes(bytes: number[], font: Font | undefined): string | null {
  if (font?.twoByte) {
    if (!font.toUnicode && font.unicodeCodes) {

      let out = "";
      for (let i = 0; i + 1 < bytes.length; i += 2) out += String.fromCharCode((bytes[i]! << 8) | bytes[i + 1]!);
      return out;
    }
    if (!font.toUnicode) return null;
    let out = "";
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      const code = (bytes[i]! << 8) | bytes[i + 1]!;
      out += font.toUnicode.get(code) ?? "";
    }
    return out;
  }
  let out = "";
  for (const byte of bytes) {
    const mapped = font?.toUnicode?.get(byte) ?? font?.differences?.get(byte);
    if (mapped !== undefined) { out += mapped; continue; }
    if (font?.encoding === "MacRomanEncoding") { out += byte >= 0x80 ? (MACROMAN_HIGH[byte] ?? "") : String.fromCharCode(byte); continue; }
    if (byte >= 0x80 && byte <= 0x9f) { out += WINANSI_HIGH[byte] ?? ""; continue; }
    out += String.fromCharCode(byte);
  }
  return out;
}

function fontsOf(objects: Map<number, string>, resources: string | undefined, cache: Map<number, Font>): Map<string, Font> {
  const fonts = new Map<string, Font>();
  const resourcesBody = resolved(objects, resources);
  const fontDict = resourcesBody === undefined ? undefined : resolved(objects, valueOf(resourcesBody, "Font"));
  if (!fontDict) return fonts;
  for (const entry of fontDict.matchAll(/\/([^\s/<>\[\]()]+)\s+(\d+)\s+\d+\s+R\b/g)) {
    const number = Number(entry[2]);
    let font = cache.get(number);
    if (!font) {
      const body = objects.get(number);
      if (body === undefined) continue;
      font = fontFrom(objects, body);
      cache.set(number, font);
    }
    fonts.set(entry[1]!, font);
  }
  return fonts;
}

const TOKEN = /\((?:\\[\s\S]|[^\\)])*\)|<<|>>|<[0-9A-Fa-f\s]*>|\[|\]|\/[^\s/<>\[\]()%]*|[+-]?(?:\d+\.?\d*|\.\d+)|[A-Za-z'"*]{1,3}|%[^\r\n]*/g;

interface Tally {
  undecodedRuns: number;
  images: number;
  unreadStreams: number;

  placements?: Array<{ object: number; matrix: Matrix }>;

  pictured?: number;

  hidden?: number;
}

function areaOf(m: Matrix): number {
  return Math.abs(m[0] * m[3] - m[1] * m[2]);
}

function interpret(
  objects: Map<number, string>,
  content: string,
  resources: string | undefined,
  cache: Map<number, Font>,
  out: string[],
  tally: Tally,
  depth: number,
  visited: Set<number>,

  outer: Matrix = IDENTITY,
): void {
  const fonts = fontsOf(objects, resources, cache);
  let font: Font | undefined;
  let operands: unknown[] = [];
  let arrayDepth = 0;
  let size = 1;
  let scale = 1;
  let lineStartX = 0;
  let lineStartY = 0;
  let currentX = 0;
  let lastLineY: number | null = null;

  const marked: Array<{ actual: string | null; from: number }> = [];

  let ctm: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];
  const savedCtm: Array<typeof ctm> = [];

  let render = 0;
  const savedRender: number[] = [];
  const onPage = (x: number, y: number): [number, number] =>
    [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
  const pageScale = (): number => Math.hypot(ctm[0], ctm[1]) || 1;

  const separator = (kind: "\n" | " "): void => {
    const last = out[out.length - 1];
    if (last === undefined) return;
    if (kind === "\n" ? !/\n$/.test(last) : !/[\s\n]$/.test(last)) out.push(kind);
  };

  const advance = (text: string): number => {
    let width = 0;
    for (const ch of text) {
      width +=
        ch === " " || ch === "\u00a0" ? 0.25
        : ch === "\u200b" ? 0
        : /[.,;:'|!il1IjtfrJ]/.test(ch) ? 0.3
        : /[MW]/.test(ch) ? 0.9
        : /[mw]/.test(ch) ? 0.8
        : /[A-Z]/.test(ch) ? 0.7
        : 0.5;
    }
    return width * size * scale * pageScale();
  };
  const moveTo = (tx: number, ty: number): void => {
    const [x, y] = onPage(tx, ty);
    const em = size * scale * pageScale();
    const lineTolerance = Math.max(0.5, 0.3 * em);

    const gapTolerance = Math.max(0.3, 0.2 * em);
    if (lastLineY === null || Math.abs(y - lastLineY) > lineTolerance) separator("\n");
    else if (x - currentX > gapTolerance) separator(" ");

    else if (currentX - x > 2 * em) separator("\n");
    lineStartX = tx;
    lineStartY = ty;
    currentX = x;
    lastLineY = y;
  };
  const nextLine = (): void => {
    separator("\n");
    lineStartY -= 1.2 * size * scale;
    [currentX, lastLineY] = onPage(lineStartX, lineStartY);
  };
  const show = (token: string): void => {
    const bytes = token.startsWith("(") ? literalBytes(token) : hexBytes(token);
    const text = decodeBytes(bytes, font);
    if (text === null) { tally.undecodedRuns++; currentX += 0.5 * size * scale * pageScale() * Math.ceil(bytes.length / (font?.twoByte ? 2 : 1)); return; }
    if (text !== "") out.push(text);
    if ((render === 3 || render === 7) && tally.hidden !== undefined) tally.hidden += text.replace(/[^\p{L}\p{N}]/gu, "").length;
    currentX += advance(text);
  };
  const actualTextOf = (): string | null => {
    const at = operands.findIndex((o) => o === "/ActualText");
    const value = at >= 0 ? operands[at + 1] : undefined;
    if (typeof value !== "string" || !/^[(<]/.test(value)) return null;
    const bytes = value.startsWith("(") ? literalBytes(value) : hexBytes(value);
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
      let text = "";
      for (let i = 2; i + 1 < bytes.length; i += 2) text += String.fromCharCode((bytes[i]! << 8) | bytes[i + 1]!);
      return text;
    }
    return decodeBytes(bytes, undefined) ?? "";
  };
  const showArray = (items: unknown[]): void => {
    for (const item of items) {
      if (typeof item === "string") { show(item); continue; }
      if (typeof item === "number") {
        currentX -= (item / 1000) * size * scale * pageScale();
        if (item < WORD_GAP) separator(" ");
      }
    }
  };
  const number = (index: number): number | undefined => {
    const value = operands[operands.length - index];
    return typeof value === "number" ? value : undefined;
  };

  const regex = new RegExp(TOKEN.source, "g");
  let match: RegExpExecArray | null;
  while ((match = regex.exec(content)) !== null) {
    const token = match[0];
    const head = token[0]!;
    if (head === "%") continue;
    if (token === "[") { operands.push("["); arrayDepth++; continue; }
    if (token === "]") {
      if (arrayDepth > 0) {
        arrayDepth--;
        const items: unknown[] = [];
        while (operands.length && operands[operands.length - 1] !== "[") items.unshift(operands.pop());
        operands.pop();
        operands.push(items);
      }
      continue;
    }
    if (head === "(" || (head === "<" && token !== "<<")) { operands.push(token); continue; }
    if (token === "<<" || token === ">>") { operands.push(token); continue; }
    if (head === "/") { operands.push(token); continue; }
    if (/^[+-]?(?:\d|\.\d)/.test(token)) { operands.push(Number(token)); continue; }
    if (arrayDepth > 0) continue;

    switch (token) {
      case "q":
        savedCtm.push([...ctm]);
        savedRender.push(render);
        break;
      case "Q":
        ctm = savedCtm.pop() ?? [1, 0, 0, 1, 0, 0];
        render = savedRender.pop() ?? 0;
        break;
      case "Tr": {
        const mode = number(1);
        if (mode !== undefined) render = mode;
        break;
      }
      case "cm": {
        const [a, b, c, d, e, f] = [number(6), number(5), number(4), number(3), number(2), number(1)];
        if ([a, b, c, d, e, f].every((v) => v !== undefined)) {
          const m = [a!, b!, c!, d!, e!, f!] as const;
          ctm = [
            m[0] * ctm[0] + m[1] * ctm[2], m[0] * ctm[1] + m[1] * ctm[3],
            m[2] * ctm[0] + m[3] * ctm[2], m[2] * ctm[1] + m[3] * ctm[3],
            m[4] * ctm[0] + m[5] * ctm[2] + ctm[4], m[4] * ctm[1] + m[5] * ctm[3] + ctm[5],
          ];
        }
        break;
      }
      case "BT":

        lineStartX = 0;
        lineStartY = 0;
        scale = 1;
        break;
      case "Tf": {
        const name = operands.find((o): o is string => typeof o === "string" && o.startsWith("/"));
        if (name !== undefined) font = fonts.get(name.slice(1)) ?? font;
        const declared = number(1);
        if (declared !== undefined && declared > 0) size = declared;
        break;
      }
      case "Tj": {
        const s = operands[operands.length - 1];
        if (typeof s === "string" && /^[(<]/.test(s)) show(s);
        break;
      }
      case "'":
      case "\"": {
        nextLine();
        const s = operands[operands.length - 1];
        if (typeof s === "string" && /^[(<]/.test(s)) show(s);
        break;
      }
      case "TJ": {
        const items = operands[operands.length - 1];
        if (Array.isArray(items)) showArray(items);
        break;
      }
      case "Td":
      case "TD": {
        const tx = number(2);
        const ty = number(1);
        if (tx !== undefined && ty !== undefined) moveTo(lineStartX + tx * scale, lineStartY + ty * scale);
        break;
      }
      case "Tm": {
        const a = number(6);
        const b = number(5);
        const x = number(2);
        const y = number(1);
        if (a !== undefined && b !== undefined && x !== undefined && y !== undefined) {
          scale = Math.hypot(a, b) || 1;
          moveTo(x, y);
        }
        break;
      }
      case "T*":
        nextLine();
        break;
      case "BDC":
        marked.push({ actual: actualTextOf(), from: out.length });
        break;
      case "BMC":
        marked.push({ actual: null, from: out.length });
        break;
      case "EMC": {
        const sequence = marked.pop();
        if (sequence?.actual !== null && sequence?.actual !== undefined) {

          out.splice(sequence.from, out.length - sequence.from, sequence.actual);
        }
        break;
      }
      case "BI": {

        if (tally.pictured !== undefined) tally.pictured += areaOf(times(ctm, outer));
        const end = /\sEI(?=\s|$)/g;
        end.lastIndex = regex.lastIndex;
        const stop = end.exec(content);
        regex.lastIndex = stop ? end.lastIndex : content.length;
        break;
      }
      case "Do": {
        const name = operands[operands.length - 1];
        if (typeof name === "string" && name.startsWith("/") && depth < 8) {
          const resourcesBody = resolved(objects, resources);
          const xobjects = resourcesBody === undefined ? undefined : resolved(objects, valueOf(resourcesBody, "XObject"));
          const reference = xobjects === undefined ? undefined
            : new RegExp(`/${name.slice(1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+(\\d+)\\s+\\d+\\s+R\\b`).exec(xobjects);
          const found = reference ? Number(reference[1]) : undefined;
          const body = found === undefined ? undefined : objects.get(found);
          if (body !== undefined && found !== undefined) {
            if (/\/Subtype\s*\/Image\b/.test(body)) {
              tally.images++;
              tally.placements?.push({ object: found, matrix: times(ctm, outer) });
              if (tally.pictured !== undefined) tally.pictured += areaOf(times(ctm, outer));
            } else if (/\/Subtype\s*\/Form\b/.test(body) && !visited.has(found)) {
              visited.add(found);
              const inner = streamText(body);
              if (inner === null) tally.unreadStreams++;
              else {
                separator("\n");
                interpret(objects, inner, valueOf(body, "Resources") ?? resources, cache, out, tally, depth + 1, visited, times(formMatrix(body), times(ctm, outer)));
                separator("\n");
              }
              visited.delete(found);
            }
          }
        }
        break;
      }
      default:
        break;
    }
    operands = [];
  }
}

function tidy(pieces: string[]): string {
  return pieces
    .join("")
    .replace(/[ \t ]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function readPdfText(buffer: Buffer): PdfTextResult | null {
  const raw = buffer.toString("latin1");
  const objects = pdfObjects(raw);
  const pages = pdfPages(objects);
  if (pages.length === 0) return null;
  const cache = new Map<number, Font>();
  const out: string[] = [];
  const tally: Tally = { undecodedRuns: 0, images: 0, unreadStreams: 0, placements: [], pictured: 0, hidden: 0 };
  const pageTexts: string[] = [];
  const placements: ImagePlacement[] = [];
  const pageSizes: Array<{ width: number; height: number }> = [];
  const pagePictured: number[] = [];
  const pageHidden: number[] = [];
  for (const [index, page] of pages.entries()) {
    const from = out.length;
    tally.pictured = 0;
    tally.hidden = 0;
    const resources = valueOf(page.body, "Resources") ?? page.inherited;
    const contents = valueOf(page.body, "Contents");
    const numbers = contents === undefined ? [] : referencesIn(contents.trim().startsWith("[") ? contents : `${contents}`);
    for (const number of numbers) {
      const body = objects.get(number);
      const text = body === undefined ? null : streamText(body);
      if (text === null) { tally.unreadStreams++; continue; }
      interpret(objects, text, resources, cache, out, tally, 0, new Set([number]));
    }
    if (out.length && !/\n$/.test(out[out.length - 1]!)) out.push("\n");
    pageTexts.push(tidy(out.slice(from)));
    const rotate = Number(valueOf(page.body, "Rotate") ?? 0);
    for (const drawn of tally.placements!.splice(0)) {
      placements.push({ page: index + 1, ...drawn, rotate: Number.isFinite(rotate) ? rotate : 0 });
    }
    const size = page.size ?? { width: 612, height: 792 };
    pageSizes.push(size);
    pagePictured.push(Math.round(Math.min(1, tally.pictured / (size.width * size.height)) * 1000) / 1000);
    pageHidden.push(tally.hidden);
  }
  const { placements: _drawn, pictured: _covered, hidden: _unseen, ...counted } = tally;
  return { text: tidy(out), pages: pages.length, ...counted, pageTexts, placements, pageSizes, pagePictured, pageHidden };
}

export function scanPdfStreams(buffer: Buffer): { text: string; imageStreams: number; unreadStreams: number } {
  const raw = buffer.toString("latin1");
  const out: string[] = [];
  const tally: Tally = { undecodedRuns: 0, images: 0, unreadStreams: 0 };
  let imageStreams = 0;
  const objects = new Map<number, string>();
  for (const match of raw.matchAll(/stream\r?\n?([\s\S]*?)endstream/g)) {
    const header = raw.slice(Math.max(0, (match.index ?? 0) - 400), match.index ?? 0);
    if (/\/(DCTDecode|JPXDecode|CCITTFaxDecode|JBIG2Decode)\b/.test(header)) { imageStreams++; continue; }
    const text = streamText(`${header.slice(-400)}stream\n${match[1] ?? ""}endstream`);
    if (text === null) { tally.unreadStreams++; continue; }
    if (/\/Type\s*\/(ObjStm|XRef)\b/.test(header) || /begincmap/.test(text)) continue;
    interpret(objects, text, undefined, new Map(), out, tally, 0, new Set());
    if (out.length && !/\n$/.test(out[out.length - 1]!)) out.push("\n");
  }
  return { text: tidy(out), imageStreams, unreadStreams: tally.unreadStreams };
}
