/**
 * Which of the languages we have is the one somebody reads.
 *
 * The request is the operating system's ordered list of preferred languages — `navigator.languages`
 * in a browser, `NSLocale.preferredLanguages` for the desktop host — and the answer is the first of
 * them we can actually speak, or English when we speak none of them.
 *
 * The rules live in `locales.json` as the tags each locale answers to, so the web client and the
 * desktop host (which reads the same file in Rust) cannot disagree about who gets what. The cases they
 * must agree on are in `negotiation-cases.json`, and both test suites run them.
 *
 * The part that is not a prefix match is Chinese: `zh-TW` and `zh-HK` read Traditional characters and
 * `zh-CN` Simplified, while a tag with an explicit script (`zh-Hant-US`) says so directly and must win
 * over whatever its region would suggest. Candidate forms are tried most specific first, which is what
 * makes `zh-Hans-HK` Simplified and `zh-HK` Traditional.
 */

export interface LocaleInfo {
  /** The code resources are filed under, e.g. `zh-Hans`. */
  readonly code: string;
  /** What the language calls itself. A picker in English is a picker for English readers. */
  readonly endonym: string;
  readonly english: string;
  readonly dir: "ltr" | "rtl";
  /** Language tags this locale answers to, compared case-insensitively on whole subtags. */
  readonly matches: readonly string[];
}

/** The forms a tag can match, most specific first: `zh-Hant-TW` → zh-hant-tw, zh-hant, zh-tw, zh. */
export function candidateForms(tag: string): string[] {
  const subtags = tag.trim().replace(/_/g, "-").split("-").filter((subtag) => subtag !== "").map((subtag) => subtag.toLowerCase());
  // Extensions (`-u-ca-buddhist`) and private use (`-x-…`) say nothing about which language.
  const singleton = subtags.findIndex((subtag, index) => index > 0 && subtag.length === 1);
  const parts = singleton === -1 ? subtags : subtags.slice(0, singleton);
  const [language, ...rest] = parts;
  if (language === undefined || !/^[a-z]{2,3}$/.test(language)) return [];
  const script = rest.find((subtag) => /^[a-z]{4}$/.test(subtag));
  const region = rest.find((subtag) => /^([a-z]{2}|\d{3})$/.test(subtag));
  const forms = [parts.join("-")];
  if (script !== undefined && region !== undefined) forms.push(`${language}-${script}-${region}`);
  if (script !== undefined) forms.push(`${language}-${script}`);
  if (region !== undefined) forms.push(`${language}-${region}`);
  forms.push(language);
  return [...new Set(forms)];
}

/** The first requested language that one of `available` answers to, or `fallback`. */
export function negotiateLocale(requested: readonly string[], available: readonly LocaleInfo[], fallback = "en"): string {
  for (const tag of requested) {
    for (const form of candidateForms(tag)) {
      const found = available.find((info) => info.matches.some((match) => match.toLowerCase() === form));
      if (found !== undefined) return found.code;
    }
  }
  return fallback;
}
