import { formatParts, parseMessage, type MessageValues, type Part } from "./message-format.js";

export type Messages = Readonly<Record<string, string>>;

export interface Translator {
  readonly locale: string;
  /** The message in this locale, or in the source language when this locale does not have it. */
  translate(key: string, values?: MessageValues): string;
  /** Whether the key exists at all, in this locale or the source language. */
  has(key: string): boolean;
}

/**
 * Messages for one locale, falling back to the source language key by key.
 *
 * The fallback exists for a build that is ahead of its translations — never for a release, whose
 * resource tests refuse a locale that is missing anything. A key that exists nowhere comes back as the
 * key itself and is reported, because showing `library.addFolder` is a bug somebody files, while
 * showing nothing is a button nobody can find.
 */
export function createTranslator(
  locale: string,
  messages: Messages,
  source: Messages,
  sourceLocale = "en",
  onMissing: (key: string) => void = () => {},
): Translator {
  const parsed = new Map<string, readonly Part[] | null>();
  const parse = (id: string, text: string): readonly Part[] | null => {
    let held = parsed.get(id);
    if (held === undefined) {
      try {
        held = parseMessage(text);
      } catch {
        held = null;
      }
      parsed.set(id, held);
    }
    return held;
  };
  const own = (key: string): boolean => Object.prototype.hasOwnProperty.call(messages, key);
  const inSource = (key: string): boolean => Object.prototype.hasOwnProperty.call(source, key);

  return {
    locale,
    has: (key) => own(key) || inSource(key),
    translate(key, values = {}) {
      if (own(key)) {
        const parts = parse(`${locale}|${key}`, messages[key]!);
        if (parts !== null) return formatParts(parts, values, locale);
      }
      if (inSource(key)) {
        const parts = parse(`${sourceLocale}|${key}`, source[key]!);
        if (parts !== null) return formatParts(parts, values, sourceLocale);
        return source[key]!;
      }
      onMissing(key);
      return key;
    },
  };
}
