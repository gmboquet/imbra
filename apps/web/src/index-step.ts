import { translate } from "./i18n.js";

/**
 * What the daemon says it is doing to a file, in this interface's language.
 *
 * Found on 2026-09-29: in Chinese the Processing list said "describing figure 2 of 7 with
 * base2.5-vl-local" and "recognising the words on page 3 of 12" in English, since the daemon sent only its
 * own phrase. It now sends a code and the values the phrase names beside it. A code this client knows,
 * with every value it names, is said in the interface's words; anything else -- an older daemon, a code
 * added since -- is the daemon's phrase as it came.
 */
const STEPS: Readonly<Record<string, { key: string; names: readonly string[] }>> = {
  reading: { key: "library.stepReading", names: [] },
  listening: { key: "library.stepListening", names: [] },
  recognising: { key: "library.stepRecognising", names: [] },
  watching: { key: "library.stepWatching", names: ["model"] },
  describing: { key: "library.stepDescribing", names: ["model"] },
  "describing-figure": { key: "library.stepDescribingFigure", names: ["figure", "of", "model"] },
  "describing-page": { key: "library.stepDescribingPage", names: ["page", "model"] },
  "recognising-page": { key: "library.stepRecognisingPage", names: ["page", "pages"] },
  "recognising-scanned-page": { key: "library.stepRecognisingScannedPage", names: ["page", "scanned", "of"] },
};

export function stepText(code: unknown, values: unknown, phrase: string | null | undefined): string | null {
  const known = typeof code === "string" && Object.prototype.hasOwnProperty.call(STEPS, code) ? STEPS[code] : undefined;
  const given = values !== null && typeof values === "object" && !Array.isArray(values) ? values as Record<string, unknown> : {};
  if (known && known.names.every((name) => typeof given[name] === "string" || typeof given[name] === "number")) {
    return translate(known.key, Object.fromEntries(known.names.map((name) => [name, given[name] as string | number])));
  }
  return phrase ?? null;
}
