import type { CorrectedPage } from "./optical-training.js";
import { pageCorrections } from "./optical-training.js";
import { count } from "../plural.js";
import type { Example } from "./training.js";

export const HELD_OUT_FRACTION = 0.2;

export const MIN_HELD_OUT = 20;

export const MIN_CORRECTED_PAGES = Math.ceil(MIN_HELD_OUT / HELD_OUT_FRACTION);

export function readerExamples(pages: readonly CorrectedPage[]): Example[] {
  return pageCorrections(pages);
}

export function whyNotFittable(
  pages: readonly CorrectedPage[],
  examples: readonly Example[],
  minimum = MIN_CORRECTED_PAGES,
): string | null {
  if (pages.length === 0) {
    return (
      "No page has been answered by hand yet, so there is nothing to fit a reader on. Correcting a " +
      "scanned passage in Knowledge records what the page really says, and that is the corpus."
    );
  }
  if (examples.length === 0) {
    return (
      `${pages.length === 1 ? "The one answered page was" : `All ${count(pages.length, "answered page")} were`} ` +
      "read correctly, so there is nothing for a " +
      "reader to learn to repair. That is the recogniser doing well rather than a shortage."
    );
  }
  if (examples.length < minimum) {
    return (
      `${count(examples.length, "page")} ${examples.length === 1 ? "was" : "were"} read wrongly and ` +
      `answered, against the ${minimum} a fit ` +
      `needs: the gate will not promote on a held-out set below ${MIN_HELD_OUT}, and the split keeps a ` +
      `fifth. Every page corrected in Knowledge adds one, and they are already improving the repair ` +
      "layer in the meantime."
    );
  }
  return null;
}
