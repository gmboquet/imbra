/**
 * The interface in the language somebody reads.
 *
 * The words are not here. Every message lives in `apps/localization/messages/<locale>/<namespace>.json`,
 * keyed, with English as the source; this module chooses a locale, loads its resources and hands out
 * messages by key. Code says `t("library.addFolder")` and never spells the words, so wording can be
 * changed, reviewed and translated without touching a view, and the localization package's tests refuse
 * a locale that is missing a message, drops an argument or lacks a plural form.
 *
 * **Which language.** The one the person chose in Settings, or — until they choose — the operating
 * system's: the first of `navigator.languages` that we have resources for, and English when we have
 * none of them. Resolved before the application is imported (`startLocalization`, called by
 * `boot.ts`), so nothing renders in one language and then switches.
 *
 * **Changing it reloads.** Every view reads its words when it renders; a page that has already rendered
 * keeps them. A reload is how a desktop application changes language, and it is the only way every
 * panel, menu and announcement changes together rather than some of them.
 *
 * **Numbers are formatted for the locale, not translated into it.** `1,234.56` and `1 234,56` are the
 * same number for different readers, and an application whose findings are numbers has to get that
 * right or its figures are misread. That half is not a resource at all, and stays here.
 */

import {
  createTranslator,
  LOCALES as RESOURCE_LOCALES,
  negotiateLocale,
  PSEUDO_LOCALE,
  SOURCE_LOCALE,
  type MessageValues,
  type Messages,
  type Translator,
} from "@imbra/localization";
import type { MessageArguments, MessageKey } from "@imbra/localization/keys";
import english from "@imbra/localization/messages/en.js";

export type { MessageKey } from "@imbra/localization/keys";

/** A locale we have resources for (`zh-Hans`, `de`, …), or the pseudo-locale. */
export type LocaleCode = string;

export interface LocaleInfo {
  code: LocaleCode;
  /** What the language calls itself. A picker in English is a picker for English readers. */
  endonym: string;
  english: string;
  dir: "ltr" | "rtl";
}

export const LOCALES: readonly LocaleInfo[] = RESOURCE_LOCALES;

/** The preference value meaning "whatever the operating system says". */
export const SYSTEM_LANGUAGE = "system";

export const localeInfo = (code: string): LocaleInfo =>
  LOCALES.find((item) => item.code === code) ??
  (code === PSEUDO_LOCALE ? { code, endonym: "Pseudo", english: "Pseudo-locale", dir: "ltr" } : LOCALES[0]!);

const known = (code: string): boolean => code === PSEUDO_LOCALE || LOCALES.some((item) => item.code === code);

/* ------------------------------------------------------------------------------------ the lookup */

const loaded = new Map<LocaleCode, Messages>([[SOURCE_LOCALE, english]]);
const missing = new Set<string>();
const reportMissing = (key: string): void => {
  if (missing.has(key)) return;
  missing.add(key);
  // A key that exists in no resource is a bug in the code that asked for it; say which one.
  if (typeof console !== "undefined") console.warn(`imbra: no message "${key}" in any locale`);
};
const translatorFor = (code: LocaleCode): Translator =>
  createTranslator(code, loaded.get(code) ?? english, english, SOURCE_LOCALE, reportMissing);

let active: Translator = translatorFor(SOURCE_LOCALE);
const inSource: Translator = translatorFor(SOURCE_LOCALE);

/**
 * Announced, for the few views that relabel in place (the dock and the research view hold state a
 * reload would lose in tests). Settings reloads the page instead of relying on it.
 */
export const LOCALE_CHANGED = "imbra.app:locale-changed";

/** Fetch a locale's resources. Resolves to the locale now loaded, which is English if it failed. */
export async function loadLocale(code: string): Promise<LocaleCode> {
  if (!known(code)) return SOURCE_LOCALE;
  if (loaded.has(code)) return code;
  try {
    // Only codes from the locale list reach here, so the specifier cannot be steered anywhere else.
    const module = (await import(`@imbra/localization/messages/${code}.js`)) as { default: Messages };
    loaded.set(code, module.default);
    return code;
  } catch (error) {
    if (typeof console !== "undefined") console.warn(`imbra: the ${code} resources could not be loaded`, error);
    return SOURCE_LOCALE;
  }
}

/**
 * Switch to a locale whose resources are loaded. A locale that is not loaded yet switches to English
 * rather than showing keys; `useLocale` is the form that waits.
 */
export function setLocale(code: string): LocaleCode {
  const next = known(code) && loaded.has(code) ? code : SOURCE_LOCALE;
  const changed = next !== active.locale;
  active = translatorFor(next);
  if (changed && typeof CustomEvent === "function" && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(LOCALE_CHANGED, { detail: { locale: next } }));
  }
  return next;
}

export async function useLocale(code: string): Promise<LocaleCode> {
  return setLocale(await loadLocale(code));
}

export const locale = (): LocaleCode => active.locale;

type ValuesFor<K extends MessageKey> = keyof MessageArguments[K] extends never ? [] : [values: MessageArguments[K]];

/**
 * A message in the current language.
 *
 * The key and its values are checked when the web client compiles: the localization build generates a
 * type for every English message, so a misspelt key or a message that needs `{count}` and was not
 * given one does not build.
 */
export function t<K extends MessageKey>(key: K, ...values: ValuesFor<K>): string {
  return active.translate(key, values[0] as MessageValues | undefined);
}

/** A message whose key is only known at run time. Prefer `t`, which the compiler checks. */
export function translate(key: string, values?: MessageValues): string {
  return active.translate(key, values);
}

/** A message in English whatever the interface language, for search keywords that must match English. */
export function inEnglish(key: string, values?: MessageValues): string {
  return inSource.translate(key, values);
}

/** Kept for the callers that predate `t` taking values. */
export function format(key: string, values: MessageValues): string {
  return active.translate(key, values);
}

/**
 * A marker's text in the current language, found by what it says in English.
 *
 * Panels pass status words that arrive with the data ("REJECTED", "NOT CHECKED"), so these are looked
 * up by their English rather than by key. Scoped to the families a marker or a label comes from: an
 * index over everything assumes every English word means one thing, and `label("show")` in a filter
 * once found the workbench's show/hide toggle and rendered German "einblenden" — the wrong word.
 */
const FAMILIES = {
  chip: ["chip.", "progress."],
  label: ["map.", "progress.", "computation.", "label."],
} as const;
const INDEXES: { chip?: Map<string, string>; label?: Map<string, string> } = {};

function indexFor(kind: keyof typeof FAMILIES): Map<string, string> {
  const held = INDEXES[kind];
  if (held !== undefined) return held;
  const built = new Map<string, string>();
  for (const [key, text] of Object.entries(english)) {
    if (!FAMILIES[kind].some((prefix) => key.startsWith(prefix))) continue;
    if (!built.has(text)) built.set(text, key);
  }
  INDEXES[kind] = built;
  return built;
}

/** A status marker in the current language, found by its English among the marker families. */
export function marker(text: string): string {
  const key = indexFor("chip").get(text);
  return key === undefined ? text : active.translate(key);
}

/** A panel label in the current language, found by its English among the label families. */
export function labelled(text: string): string {
  const key = indexFor("label").get(text);
  return key === undefined ? text : active.translate(key);
}

export interface Coverage {
  translated: number;
  total: number;
  /** Keys with no translation in this locale, so a gap can be found rather than guessed at. */
  missing: string[];
}

/** How much of the English resources a loaded locale has. A locale not loaded has nothing. */
export function coverageOf(code: LocaleCode): Coverage {
  const keys = Object.keys(english);
  const messages = loaded.get(code);
  const absent = messages === undefined ? keys : keys.filter((key) => !Object.prototype.hasOwnProperty.call(messages, key));
  return { translated: keys.length - absent.length, total: keys.length, missing: absent };
}

/* ------------------------------------------------------------------------------------ the start */

/** The operating system's language, as the first of its preferences we have resources for. */
export function systemLocale(languages: readonly string[] = typeof navigator === "undefined" ? [] : navigator.languages ?? [navigator.language]): LocaleCode {
  return negotiateLocale(languages.filter((tag): tag is string => typeof tag === "string"), RESOURCE_LOCALES, SOURCE_LOCALE);
}

/** A stored preference as a locale: a code we have, or the system's language for anything else. */
export function resolveLanguage(preference: string, languages?: readonly string[]): LocaleCode {
  return preference !== SYSTEM_LANGUAGE && known(preference) ? preference : systemLocale(languages);
}

/**
 * Fill the static document from resources.
 *
 * `index.html` carries keys, not words: `data-i18n="nav.chat"` for an element's text, and
 * `data-i18n-placeholder`, `data-i18n-title`, `data-i18n-aria-label`, `data-i18n-alt` and
 * `data-i18n-content` for attributes.
 */
export function localizeDocument(root: ParentNode): void {
  if (typeof (root as Element).querySelectorAll !== "function") return;
  const elements = [...(root as Element).querySelectorAll<HTMLElement>("*")];
  if ((root as Element).nodeType === 1) elements.unshift(root as HTMLElement);
  for (const element of elements) {
    const key = element.getAttribute("data-i18n");
    if (key !== null) element.textContent = active.translate(key);
    for (const attribute of [...element.attributes]) {
      if (!attribute.name.startsWith("data-i18n-")) continue;
      element.setAttribute(attribute.name.slice("data-i18n-".length), active.translate(attribute.value));
    }
  }
}

interface StartOptions {
  languages?: readonly string[];
  /** The stored preference, `system` or a locale code. */
  preference?: string;
  /** `?locale=` in the address, which wins over both for one page load (the pseudo-locale lives here). */
  search?: string;
}

/**
 * Choose, load and apply the interface language, before any view is built.
 *
 * Failing to load a locale leaves the interface in English and says so in the console, rather than
 * leaving the application unable to start over a translation file.
 */
export async function startLocalization(options: StartOptions = {}): Promise<LocaleCode> {
  const search = options.search ?? (typeof location === "undefined" ? "" : location.search);
  const asked = new URLSearchParams(search).get("locale");
  const code = asked !== null && known(asked) ? asked : resolveLanguage(options.preference ?? SYSTEM_LANGUAGE, options.languages);
  const chosen = await useLocale(code);
  if (typeof document !== "undefined" && document.documentElement) {
    document.documentElement.lang = chosen === PSEUDO_LOCALE ? "en" : chosen;
    document.documentElement.dir = localeInfo(chosen).dir;
    localizeDocument(document);
  }
  // The desktop host draws the menu bar; it relabels to match. Absent in a browser, and harmless to fail.
  const host = (globalThis as { __TAURI__?: { core?: { invoke?: (command: string, args: unknown) => Promise<unknown> } } }).__TAURI__;
  void host?.core?.invoke?.("set_interface_language", { code: chosen === PSEUDO_LOCALE ? SOURCE_LOCALE : chosen })?.catch(() => {});
  return chosen;
}

/* ------------------------------------------------------------------------------------ the numbers */

/**
 * A number written for the reader, which is the half of this that is not a translation.
 *
 * Significance is decided before the locale is: six figures at most, so a tool that returned
 * `758.9217` is not rendered as `758.9217000000001`, which is what the double's decimal expansion
 * offers and what a reader would take for a claim about the ten-thousandth.
 */
export function formatNumberIn(input: unknown, code: LocaleCode = active.locale): string {
  if (typeof input !== "number" || !Number.isFinite(input)) return "—";
  const magnitude = Math.abs(input);
  if (magnitude !== 0 && (magnitude < 1e-3 || magnitude >= 1e7)) return exponentIn(input, code);
  const significant = Number(input.toPrecision(6));
  try {
    return new Intl.NumberFormat(intlLocale(code), { maximumFractionDigits: 6, useGrouping: magnitude >= 10000 }).format(
      significant,
    );
  } catch {
    // A runtime without the locale's data still has to print the number.
    return String(significant);
  }
}

/** The pseudo-locale is for words; numbers in it are written as English writes them. */
const intlLocale = (code: LocaleCode): string => (code === PSEUDO_LOCALE ? SOURCE_LOCALE : code);

/**
 * A number in exponent form, with its mantissa written the reader's way.
 *
 * `toExponential` writes the mantissa with a point in every language, so German shows a variance of
 * "10.000" — ten thousand, by its own grouping — beside "1 / 10000 = 1.000e-4", where the same point
 * is now a decimal. The exponent stays as `e-4`: it has no local form a reader would miss.
 */
export function exponentIn(value: number, code: LocaleCode = active.locale, fractionDigits = 3): string {
  const [mantissa, exponent] = value.toExponential(fractionDigits).split("e");
  try {
    const written = new Intl.NumberFormat(intlLocale(code), {
      minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits, useGrouping: false,
    }).format(Number(mantissa));
    return `${written}e${exponent}`;
  } catch {
    return value.toExponential(fractionDigits);
  }
}

/** Whether this language writes its decimal point as a comma. */
export function decimalCommaIn(code: LocaleCode = active.locale): boolean {
  try {
    return new Intl.NumberFormat(intlLocale(code)).formatToParts(1.5).find((part) => part.type === "decimal")?.value === ",";
  } catch {
    return false;
  }
}

/**
 * What separates the numbers in a list, in this language.
 *
 * A comma, where the comma is also the decimal point, makes "[10, 29,9, 501]" read as four values; the
 * semicolon is what those languages use between numbers.
 */
export function numberSeparatorIn(code: LocaleCode = active.locale): string {
  return decimalCommaIn(code) ? "; " : ", ";
}

/** How this language writes a list, so three station names are joined the way its readers join them. */
export function listIn(items: readonly string[], code: LocaleCode = active.locale): string {
  try {
    return new Intl.ListFormat(intlLocale(code), { style: "short", type: "conjunction" }).format([...items]);
  } catch {
    return items.join(", ");
  }
}

/** A date written for the reader, or the given fallback when the value is not a date. */
export function dateIn(value: string | number | Date, style: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" }, code: LocaleCode = active.locale): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  try {
    return new Intl.DateTimeFormat(intlLocale(code), style).format(date);
  } catch {
    return date.toISOString();
  }
}
