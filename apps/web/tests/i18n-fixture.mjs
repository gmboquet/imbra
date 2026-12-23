/**
 * The web client's i18n module with every locale's resources already loaded, for tests that switch
 * language synchronously, plus `MESSAGES`: a read-only `{ key: { en, de, … } }` view of the resources.
 */
const i18n = await import("../dist/src/i18n.js");
const codes = i18n.LOCALES.map((locale) => locale.code);
await Promise.all(codes.map((code) => i18n.loadLocale(code)));

export const MESSAGES = {};
for (const code of codes) {
  const { default: bundle } = await import(`@imbra/localization/messages/${code}.js`);
  for (const [key, message] of Object.entries(bundle)) (MESSAGES[key] ??= {})[code] = message;
}
export const {
  LOCALES, LOCALE_CHANGED, coverageOf, decimalCommaIn, exponentIn, format, formatNumberIn, inEnglish, labelled, listIn,
  loadLocale, locale, localeInfo, marker, numberSeparatorIn, setLocale, t, translate, useLocale,
} = i18n;
