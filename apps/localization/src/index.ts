/**
 * Interface text for Imbra clients, kept as resources rather than as code.
 *
 * Every word the interface shows lives in `messages/<locale>/<namespace>.json`, keyed, with English as
 * the source. Code asks for `library.addFolder` and never spells the words itself, so a wording can be
 * changed, reviewed or translated without touching or rebuilding a view, and the resource tests can
 * refuse a release in which any locale is missing a message, breaks an argument, or drops a plural form.
 *
 * This module is the runtime half: choosing a locale, parsing and formatting messages. The build writes
 * one module per locale (`messages/<code>.js`), and the generated `keys` types make an unknown key or a
 * missing value a compile error in the web client.
 */

export { LOCALES, SOURCE_LOCALE } from "./locales.js";
export { candidateForms, negotiateLocale, type LocaleInfo } from "./negotiate.js";
export {
  argumentsOf,
  formatParts,
  MessageSyntaxError,
  parseMessage,
  pluralCategory,
  printMessage,
  selectorsOf,
  textOf,
  type ArgumentKind,
  type DateStyle,
  type MessageValue,
  type MessageValues,
  type NumberStyle,
  type Part,
} from "./message-format.js";
export { PSEUDO_CLOSE, PSEUDO_LOCALE, PSEUDO_OPEN, pseudoLocalize } from "./pseudo.js";
export { createTranslator, type Messages, type Translator } from "./translator.js";
