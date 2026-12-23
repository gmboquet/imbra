/**
 * The thing that reads words out of pictures, and how well it does it.
 *
 * A scan of a page enters the knowledge store as recognised text, which is neither a quotation nor a
 * model's impression: the words really are in the image, but they were drawn rather than written, and
 * the recogniser gets some of them wrong. Every claim it produces carries a confidence for exactly
 * that reason.
 *
 * This panel exists so that confidence means something. It says which engine is installed, whether it
 * has ever been checked against text this machine already holds, and what it has been measured to get
 * wrong — because a number attached to a claim with nothing behind it is worse than no number.
 *
 * Three states, and all three are worth showing:
 *
 * - **No engine.** A fact about the machine. Left silent, the panel would read as "no scans here",
 *   which is a different and much rarer thing.
 * - **Installed, never measured.** The ordinary state. The recogniser works and reports its own
 *   confidence; nothing has checked whether that confidence is honest.
 * - **Measured.** The engine's habits are listed in plain words, and so is the verdict — including
 *   when the verdict was to change nothing, which is a normal and frequent outcome.
 */

import { t } from "./i18n.js";
export interface Confusion {
  from: string;
  to: string;
  seen: number;
}

export interface Recogniser {
  installed: boolean;
  engine: string | null;
  languages: string[];
  confusions: Confusion[];
  measured: boolean;
  lastMeasured: { at: string; summary: string; accepted: boolean } | null;
  /**
   * Whether this reader is a model that could be fitted, or a program that cannot be.
   *
   * The daemon has published this and the corrected-page count since they were added, and the panel
   * rendered neither — so the one number that says how much ground truth this machine has gathered
   * was invisible, and so was the reason it improves the way it does.
   */
  trainable: boolean;
  /** Pages somebody read and answered. The whole of what this machine knows about its own reader. */
  correctedPages: number;
  /**
   * How many of those still have the page they were read off.
   *
   * A reader that repairs text learns from (what was read, what it said). A reader that *looks* needs
   * (the picture, what it said), and until the folder a passage came from was written down the
   * picture could not be named — so corrections kept one half and discarded the other. Two corpora
   * for two kinds of reader, and one number would report a workspace as ready to fit something it
   * cannot.
   */
  pagesWithPicture: number;
}

function text(source: Record<string, unknown>, key: string): string | null {
  const value = source[key];
  return typeof value === "string" && value !== "" ? value : null;
}

export function readRecogniser(raw: unknown): Recogniser | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const it = raw as Record<string, unknown>;
  const confusions = Array.isArray(it["confusions"])
    ? it["confusions"].flatMap((entry): Confusion[] => {
        if (!entry || typeof entry !== "object") return [];
        const row = entry as Record<string, unknown>;
        if (typeof row["from"] !== "string" || typeof row["to"] !== "string") return [];
        return [{
          from: row["from"],
          to: row["to"],
          seen: typeof row["seen"] === "number" && row["seen"] > 0 ? row["seen"] : 1,
        }];
      })
    : [];
  const last = it["last_measured"];
  return {
    installed: it["installed"] === true,
    engine: text(it, "engine"),
    trainable: it["trainable"] === true,
    correctedPages: typeof it["corrected_pages"] === "number" ? it["corrected_pages"] : 0,
    pagesWithPicture: typeof it["pages_with_picture"] === "number" ? it["pages_with_picture"] : 0,
    languages: Array.isArray(it["languages"]) ? it["languages"].filter((l): l is string => typeof l === "string") : [],
    confusions,
    measured: it["measured"] === true,
    lastMeasured:
      last && typeof last === "object" && typeof (last as Record<string, unknown>)["summary"] === "string"
        ? {
            at: text(last as Record<string, unknown>, "at") ?? "",
            summary: (last as Record<string, unknown>)["summary"] as string,
            accepted: (last as Record<string, unknown>)["accepted"] === true,
          }
        : null,
  };
}

/**
 * One habit, in words.
 *
 * "reads 'a' as 'o'" rather than "o→a". The arrow form is how the table is stored and is backwards to
 * read: the left side is what came out of the engine, which is the *second* thing that happened.
 */
export function habitInWords(confusion: Confusion): string {
  if (confusion.from === "") return t("explorer.dropsTheLetter", { to: confusion.to });
  if (confusion.to === "") return t("explorer.addsAStray", { from: confusion.from });
  return t("explorer.readsAs", { to: confusion.to, from: confusion.from });
}

/**
 * How many habits are worth showing.
 *
 * Six, and the rest counted. The list answers "what does this thing get wrong", which the commonest
 * few answer completely — the long tail is one sighting each of a punctuation mark, and it is in the
 * event log for anybody debugging a specific bad repair.
 */
export const HABITS_SHOWN = 6;

function paragraph(className: string, content: string): HTMLElement {
  const el = document.createElement("p");
  el.className = className;
  el.textContent = content;
  return el;
}

export function renderRecogniser(container: HTMLElement, recogniser: Recogniser | null): void {
  container.replaceChildren();
  // No heading of its own: Settings draws this into a section whose opening line carries it.

  if (recogniser === null || !recogniser.installed) {
    container.append(
      paragraph(
        "muted",
        t("explorer.noTextRecogniserIsInstalled") +
          t("explorer.visionModelRatherThanRead"),
      ),
    );
    return;
  }

  const languages = recogniser.languages.length > 0 ? t("explorer.reading2", { join: recogniser.languages.join(", ") }) : "";
  container.append(paragraph("muted", `${recogniser.engine ?? t("explorer.aTextRecogniser")}${languages}.`));

  /*
   * How this reader gets better here, which is a different answer for the two kinds.
   *
   * A program — tesseract, or the operating system's Vision — ships fixed and cannot be fitted on a
   * page somebody corrected. What improves it is the repair layer, learned from those same
   * corrections and applied afterwards. A model could be fitted on them directly.
   *
   * Both facts were published and neither was rendered, so the count of corrected pages — the whole
   * of what this machine knows about its own reader, and the thing a person adds to by answering one
   * — appeared nowhere at all.
   *
   * Said plainly for the trainable case rather than implied: this workspace does not fit a reader
   * yet. Claiming the corrections were training something would be inventing a capability, which is
   * the failure the corrections exist to measure.
   */
  const pages = recogniser.correctedPages;
  /*
   * And how many of them a reader that looks could learn from.
   *
   * Said only when it differs from the total, because two numbers where one would do is noise — and
   * when they differ the difference is the whole point: a correction made before the folder a passage
   * came from was written down kept what the page says and lost the page, and no reader that sees can
   * be fitted on it.
   */
  const withPicture = Math.min(recogniser.pagesWithPicture, pages);
  const kept =
    pages === 0 || withPicture === pages
      ? ""
      : (withPicture === 1 ? t("explorer.ofThemStillHasThe", { withPicture }) : t("explorer.ofThemStillHaveThe", { withPicture })) +
        t("explorer.readerThatLooksAtPictures");
  const gathered = pages === 0
    ? t("explorer.noPageHasBeenAnswered")
    : (pages === 1 ? t("explorer.pageAnsweredByHandWhich", { pages }) : t("explorer.pagesAnsweredByHandWhich", { pages })) +
      t("explorer.against", { kept });
  container.append(
    paragraph(
      "muted",
      recogniser.trainable
        ? t("explorer.thisReaderIsAModel", { gathered }) +
          t("explorer.thoughNothingHereFitsOne")
        : t("explorer.thisReaderIsAProgram", { gathered }) +
          t("explorer.repairLayerBelowLearnedFrom"),
    ),
  );

  if (!recogniser.measured) {
    container.append(
      paragraph(
        "muted",
        t("explorer.itHasNeverBeenChecked") +
          t("explorer.confirmedThatItIsRight") +
          t("explorer.readsThemBackAndCompares") +
          t("explorer.theCheckShowsAnImprovement"),
      ),
    );
  } else {
    /*
     * A compact list, not the bordered cards the other admin panels use.
     *
     * Each habit is one short fact — six words and a count — and eight of them as cards ran the panel
     * to 1,194 pixels, which is most of a screen given over to a diagnostic detail. `.plain-list` is
     * what this app already uses for short facts in a row.
     */
    const list = document.createElement("ul");
    list.className = "plain-list habit-list";
    list.setAttribute("aria-label", t("explorer.whatTheRecogniserHasBeen"));
    for (const confusion of recogniser.confusions.slice(0, HABITS_SHOWN)) {
      const row = document.createElement("li");
      const habit = document.createElement("strong");
      habit.textContent = habitInWords(confusion);
      const count = document.createElement("span");
      // Not `.muted`, which is `display: block` in this stylesheet and put every count on a line of
      // its own — six habits over twelve lines, in a panel whose whole problem was height.
      count.className = "habit-count";
      count.textContent = ` ${confusion.seen}\u00d7`;
      row.append(habit, count);
      list.append(row);
    }
    container.append(list);
    if (recogniser.confusions.length > HABITS_SHOWN) {
      container.append(
        paragraph("muted", t("explorer.andMoreOfTheSame", { value: recogniser.confusions.length - HABITS_SHOWN })),
      );
    }
    /*
     * The safety property, said where somebody reading a corrected page will look for it. A repair that
     * could rewrite a word the corpus already knows would be a machine for altering documents, and
     * "trust us" is not an adequate account of why it is not one.
     */
    container.append(
      paragraph(
        "muted",
        t("explorer.theseAreUsedToRepair") +
          t("explorer.alreadyHoldsAWordThe"),
      ),
    );
  }

  if (recogniser.lastMeasured) {
    const when = recogniser.lastMeasured.at.slice(0, 10);
    // Kept as one block, with its line breaks: the summary carries the numbers on separate lines, the
    // date says how stale they are, and the last line is the caveat that qualifies both.
    container.append(
      paragraph("muted measurement", t("explorer.lastChecked", { when, summary: recogniser.lastMeasured.summary })),
    );
  }

  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary";
  button.dataset.measureRecogniser = "true";
  button.setAttribute("aria-label", t("explorer.checkTheTextRecogniserAgainst"));
  button.textContent = recogniser.measured ? t("explorer.checkItAgain") : t("explorer.checkItAgainstWhatIs");
  container.append(button);
  container.append(
    paragraph(
      "muted",
      t("explorer.takesAboutAMinuteMeasured") +
        t("explorer.reportsIsAnUpperBound"),
    ),
  );
}
