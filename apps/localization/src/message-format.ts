/**
 * Messages written in ICU MessageFormat — the part of it an interface needs.
 *
 * A message is text with named holes: `{name}`, `{count, plural, one {# file} other {# files}}`,
 * `{kind, select, image {picture} other {file}}`, `{size, number}`, `{when, date, medium}`. That is the
 * syntax every translation tool reads (Crowdin, Lokalise, Weblate, Phrase) and the one translators are
 * trained on, so a resource file can go to any of them without a converter in between.
 *
 * Plurals are the reason not to invent something smaller. English has two forms and joining "1 file"
 * from a number and a word works; Russian has four, Arabic six, and Japanese one. A message decides its
 * own forms per language through `Intl.PluralRules`, which is the only way "2 файла" and "5 файлов" can
 * both be right.
 *
 * Quoting follows ICU: an apostrophe starts literal text only before `{`, `}` (or `#` inside a plural),
 * `''` is one apostrophe, and every other apostrophe is just an apostrophe — so "l'unité" and "isn't"
 * need no escaping.
 */

export type Part =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "value"; readonly name: string }
  | { readonly kind: "number"; readonly name: string; readonly style: NumberStyle }
  | { readonly kind: "date" | "time"; readonly name: string; readonly style: DateStyle }
  | {
      readonly kind: "plural";
      readonly name: string;
      readonly ordinal: boolean;
      readonly offset: number;
      readonly options: Readonly<Record<string, readonly Part[]>>;
    }
  | { readonly kind: "select"; readonly name: string; readonly options: Readonly<Record<string, readonly Part[]>> }
  | { readonly kind: "count" };

export type NumberStyle = "decimal" | "integer" | "percent";
export type DateStyle = "short" | "medium" | "long" | "full";

export type MessageValue = string | number | boolean | Date | null | undefined;
export type MessageValues = Readonly<Record<string, MessageValue>>;

const NUMBER_STYLES: readonly string[] = ["decimal", "integer", "percent"];
const DATE_STYLES: readonly string[] = ["short", "medium", "long", "full"];

export class MessageSyntaxError extends Error {
  readonly position: number;

  constructor(reason: string, position: number) {
    super(`${reason} (at character ${position})`);
    this.name = "MessageSyntaxError";
    this.position = position;
  }
}

/** Parse a message. Throws `MessageSyntaxError` naming where it stopped making sense. */
export function parseMessage(source: string): readonly Part[] {
  let at = 0;

  const fail = (reason: string): never => {
    throw new MessageSyntaxError(reason, at);
  };
  const skipSpace = (): void => {
    while (at < source.length && /\s/.test(source[at]!)) at += 1;
  };
  const expect = (char: string): void => {
    if (source[at] !== char) fail(`Expected "${char}"`);
    at += 1;
  };
  const readName = (): string => {
    const match = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(at));
    if (match === null) return "";
    at += match[0].length;
    return match[0];
  };

  function parseParts(inPlural: boolean, depth: number): Part[] {
    const parts: Part[] = [];
    let text = "";
    const flush = (): void => {
      if (text !== "") parts.push({ kind: "text", text });
      text = "";
    };
    while (at < source.length) {
      const char = source[at]!;
      if (char === "'") {
        const next = source[at + 1];
        if (next === "'") {
          text += "'";
          at += 2;
        } else if (next === "{" || next === "}" || (inPlural && next === "#")) {
          at += 1;
          while (at < source.length) {
            if (source[at] === "'") {
              if (source[at + 1] === "'") {
                text += "'";
                at += 2;
                continue;
              }
              at += 1;
              break;
            }
            text += source[at];
            at += 1;
          }
        } else {
          text += "'";
          at += 1;
        }
        continue;
      }
      if (char === "{") {
        flush();
        parts.push(parseArgument(inPlural, depth));
        continue;
      }
      if (char === "}") {
        if (depth === 0) fail('Unmatched "}"');
        break;
      }
      if (char === "#" && inPlural) {
        flush();
        parts.push({ kind: "count" });
        at += 1;
        continue;
      }
      text += char;
      at += 1;
    }
    flush();
    return parts;
  }

  function parseArgument(inPlural: boolean, depth: number): Part {
    at += 1;
    skipSpace();
    const name = readName();
    if (name === "") fail("Expected an argument name");
    skipSpace();
    if (source[at] === "}") {
      at += 1;
      return { kind: "value", name };
    }
    expect(",");
    skipSpace();
    const type = readName();
    skipSpace();

    if (type === "number" || type === "date" || type === "time") {
      let style = type === "number" ? "decimal" : "medium";
      if (source[at] === ",") {
        at += 1;
        skipSpace();
        style = readName();
        skipSpace();
        const allowed = type === "number" ? NUMBER_STYLES : DATE_STYLES;
        if (!allowed.includes(style)) fail(`Unknown ${type} style "${style}"`);
      }
      expect("}");
      return type === "number"
        ? { kind: "number", name, style: style as NumberStyle }
        : { kind: type, name, style: style as DateStyle };
    }

    if (type === "plural" || type === "selectordinal" || type === "select") {
      expect(",");
      skipSpace();
      let offset = 0;
      if (type !== "select" && source.startsWith("offset:", at)) {
        at += "offset:".length;
        skipSpace();
        const digits = /^\d+/.exec(source.slice(at));
        if (digits === null) fail("Expected a number after offset:");
        offset = Number(digits![0]);
        at += digits![0].length;
        skipSpace();
      }
      const options: Record<string, readonly Part[]> = {};
      while (at < source.length && source[at] !== "}") {
        const selector = /^(=\d+|[A-Za-z_][A-Za-z0-9_-]*)/.exec(source.slice(at));
        if (selector === null) fail("Expected a selector");
        const key = selector![0];
        if (Object.prototype.hasOwnProperty.call(options, key)) fail(`Duplicate selector "${key}"`);
        at += key.length;
        skipSpace();
        expect("{");
        options[key] = parseParts(type === "select" ? inPlural : true, depth + 1);
        expect("}");
        skipSpace();
      }
      if (!Object.prototype.hasOwnProperty.call(options, "other")) fail(`{${name}, ${type}} needs an "other" option`);
      expect("}");
      return type === "select"
        ? { kind: "select", name, options }
        : { kind: "plural", name, ordinal: type === "selectordinal", offset, options };
    }

    return fail(type === "" ? `Expected a type after "{${name},"` : `Unknown argument type "${type}"`);
  }

  const parts = parseParts(false, 0);
  if (at < source.length) fail("Unexpected text after the message");
  return parts;
}

/* ----------------------------------------------------------------------------------- formatting */

const pluralRules = new Map<string, Intl.PluralRules>();
const numberFormats = new Map<string, Intl.NumberFormat>();
const dateFormats = new Map<string, Intl.DateTimeFormat>();

function cached<T>(cache: Map<string, T>, key: string, make: () => T): T {
  let held = cache.get(key);
  if (held === undefined) {
    held = make();
    cache.set(key, held);
  }
  return held;
}

/** Which plural form a number takes in a language: "one", "few", "many", "other", … */
export function pluralCategory(value: number, locale: string, ordinal = false): string {
  try {
    return cached(pluralRules, `${locale}|${ordinal}`, () =>
      new Intl.PluralRules(locale, { type: ordinal ? "ordinal" : "cardinal" })).select(value);
  } catch {
    return "other";
  }
}

function formatNumber(value: number, locale: string, style: NumberStyle): string {
  try {
    const options: Intl.NumberFormatOptions =
      style === "integer" ? { maximumFractionDigits: 0 } : style === "percent" ? { style: "percent" } : {};
    return cached(numberFormats, `${locale}|${style}`, () => new Intl.NumberFormat(locale, options)).format(value);
  } catch {
    return String(value);
  }
}

function formatDate(value: MessageValue, locale: string, kind: "date" | "time", style: DateStyle): string | null {
  const date = value instanceof Date ? value : typeof value === "number" || typeof value === "string" ? new Date(value) : null;
  if (date === null || Number.isNaN(date.getTime())) return null;
  try {
    const options: Intl.DateTimeFormatOptions = kind === "date" ? { dateStyle: style } : { timeStyle: style };
    return cached(dateFormats, `${locale}|${kind}|${style}`, () => new Intl.DateTimeFormat(locale, options)).format(date);
  } catch {
    return date.toISOString();
  }
}

/**
 * A parsed message with its values filled in, for a language.
 *
 * A value that was not supplied is left showing as `{name}`: a hole that is visible is a bug somebody
 * reports, and a hole that silently closes up is a sentence that says something else.
 *
 * A number put in a plain `{name}` is written exactly as JavaScript writes it. Rounding and grouping
 * are choices a message makes by saying `{name, number}`, because a figure quietly shortened to three
 * decimals is a different figure.
 */
export function formatParts(parts: readonly Part[], values: MessageValues, locale: string): string {
  return render(parts, values, locale, null);
}

function render(
  parts: readonly Part[],
  values: MessageValues,
  locale: string,
  count: { value: number; offset: number } | null,
): string {
  let out = "";
  for (const part of parts) {
    switch (part.kind) {
      case "text":
        out += part.text;
        break;
      case "count":
        out += count === null ? "#" : formatNumber(count.value - count.offset, locale, "decimal");
        break;
      case "value": {
        const value = values[part.name];
        out += value === undefined || value === null ? `{${part.name}}` : value instanceof Date ? value.toISOString() : String(value);
        break;
      }
      case "number": {
        const value = values[part.name];
        const number = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN;
        out += Number.isFinite(number) ? formatNumber(number, locale, part.style) : `{${part.name}}`;
        break;
      }
      case "date":
      case "time":
        out += formatDate(values[part.name], locale, part.kind, part.style) ?? `{${part.name}}`;
        break;
      case "plural": {
        const raw = values[part.name];
        const value = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
        if (!Number.isFinite(value)) {
          out += `{${part.name}}`;
          break;
        }
        const exact = part.options[`=${value}`];
        const chosen =
          exact ?? part.options[pluralCategory(value - part.offset, locale, part.ordinal)] ?? part.options["other"]!;
        out += render(chosen, values, locale, { value, offset: part.offset });
        break;
      }
      case "select": {
        const raw = values[part.name];
        const key = raw === undefined || raw === null ? "other" : String(raw);
        const chosen = Object.prototype.hasOwnProperty.call(part.options, key) ? part.options[key]! : part.options["other"]!;
        out += render(chosen, values, locale, count);
        break;
      }
    }
  }
  return out;
}

/* ------------------------------------------------------------------------------------ inspection */

export type ArgumentKind = "value" | "number" | "date" | "time" | "plural" | "selectordinal" | "select";

/** Every argument a message reads, by name, with how it reads it. Used to check a translation. */
export function argumentsOf(parts: readonly Part[]): Map<string, Set<ArgumentKind>> {
  const found = new Map<string, Set<ArgumentKind>>();
  const add = (name: string, kind: ArgumentKind): void => {
    const kinds = found.get(name) ?? new Set<ArgumentKind>();
    kinds.add(kind);
    found.set(name, kinds);
  };
  const walk = (list: readonly Part[]): void => {
    for (const part of list) {
      if (part.kind === "value" || part.kind === "number" || part.kind === "date" || part.kind === "time") add(part.name, part.kind);
      else if (part.kind === "plural") {
        add(part.name, part.ordinal ? "selectordinal" : "plural");
        for (const option of Object.values(part.options)) walk(option);
      } else if (part.kind === "select") {
        add(part.name, "select");
        for (const option of Object.values(part.options)) walk(option);
      }
    }
  };
  walk(parts);
  return found;
}

/** The plural and select arguments, with the selectors each one offers. */
export function selectorsOf(parts: readonly Part[]): Map<string, { kind: "plural" | "selectordinal" | "select"; selectors: Set<string> }> {
  const found = new Map<string, { kind: "plural" | "selectordinal" | "select"; selectors: Set<string> }>();
  const walk = (list: readonly Part[]): void => {
    for (const part of list) {
      if (part.kind !== "plural" && part.kind !== "select") continue;
      const kind = part.kind === "select" ? "select" : part.ordinal ? "selectordinal" : "plural";
      const entry = found.get(part.name) ?? { kind, selectors: new Set<string>() };
      for (const [selector, option] of Object.entries(part.options)) {
        entry.selectors.add(selector);
        walk(option);
      }
      found.set(part.name, entry);
    }
  };
  walk(parts);
  return found;
}

/** The text a reader sees, without any argument syntax. Used to check which script a message is in. */
export function textOf(parts: readonly Part[]): string {
  return parts
    .map((part) =>
      part.kind === "text"
        ? part.text
        : part.kind === "plural" || part.kind === "select"
          ? Object.values(part.options).map(textOf).join(" ")
          : " ")
    .join("");
}

/** Write parts back out as a message, quoting whatever would otherwise be read as syntax. */
export function printMessage(parts: readonly Part[], inPlural = false): string {
  return parts
    .map((part) => {
      switch (part.kind) {
        case "text":
          return quote(part.text, inPlural);
        case "count":
          return "#";
        case "value":
          return `{${part.name}}`;
        case "number":
          return part.style === "decimal" ? `{${part.name}, number}` : `{${part.name}, number, ${part.style}}`;
        case "date":
        case "time":
          return part.style === "medium" ? `{${part.name}, ${part.kind}}` : `{${part.name}, ${part.kind}, ${part.style}}`;
        case "plural": {
          const head = `${part.name}, ${part.ordinal ? "selectordinal" : "plural"},${part.offset ? ` offset:${part.offset}` : ""}`;
          const options = Object.entries(part.options).map(([key, value]) => `${key} {${printMessage(value, true)}}`);
          return `{${head} ${options.join(" ")}}`;
        }
        case "select": {
          const options = Object.entries(part.options).map(([key, value]) => `${key} {${printMessage(value, inPlural)}}`);
          return `{${part.name}, select, ${options.join(" ")}}`;
        }
      }
    })
    .join("");
}

function quote(text: string, inPlural: boolean): string {
  // An apostrophe that would start a quote has to be doubled; so does one next to a quoted span.
  const special = inPlural ? /[{}#]/ : /[{}]/;
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    if (char === "'") {
      const next = text[i + 1];
      out += next !== undefined && (next === "'" || special.test(next)) ? "''" : "'";
    } else if (special.test(char)) {
      out += `'${char}'`;
    } else {
      out += char;
    }
  }
  return out;
}
