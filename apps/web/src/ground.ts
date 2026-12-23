/**
 * Binding measured ground to words, in the panel where somebody decides to do it.
 *
 * A satellite embedding tile is sixty-four numbers per pixel and no model on earth can look at one and
 * say what it is, so the description route every other modality takes — read it, describe it, store the
 * words — has a hard ceiling here. A learned map does not: fitted on places a sheet names, it lets a
 * question in words rank patches of earth, with neither encoder knowing the other exists.
 *
 * The machinery for that was written, proven, and imported by nothing. This panel is the part that
 * lets a person use it, and the part that stops the app claiming it already had.
 *
 * **What it says when there is nothing.** The two halves of a pair — a sheet whose names can be read,
 * and a measurement tile over the same ground — are both ordinary things to be missing, and which one
 * is missing decides what somebody should do next. So the counts are on screen before the button is
 * pressed, and the button's own label says whether pressing it can work.
 */

import { t } from "./i18n.js";
export interface GroundBinding {
  fitted: boolean;
  /** Pairs the map was fitted on. */
  pairs: number;
  /** How often the right words came first, on pairs it never saw. Null when nothing is fitted. */
  recallAt1: number | null;
  /** What first would be worth by luck, given how many candidates there were. */
  chance: number | null;
  verdict: string;
  fittedAt: string | null;
  /** Sheets with legible names, tiles of measurements, and names over ground a tile covers. */
  sheets: number;
  tiles: number;
  names: number;
  /** Where the labels were written as files anything else can open. Null when there are none. */
  featuresAt: string | null;
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const rate = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function readGroundBinding(raw: unknown): GroundBinding | null {
  if (raw === null || typeof raw !== "object") return null;
  const it = raw as Record<string, unknown>;
  return {
    fitted: it["fitted"] === true,
    pairs: num(it["pairs"]),
    recallAt1: rate(it["recall_at_1"]),
    chance: rate(it["chance"]),
    verdict: typeof it["verdict"] === "string" ? it["verdict"] : "",
    fittedAt: typeof it["fitted_at"] === "string" ? it["fitted_at"] : null,
    sheets: num(it["sheets"]),
    tiles: num(it["tiles"]),
    names: num(it["names"]),
    featuresAt: typeof it["features_at"] === "string" && it["features_at"] !== "" ? it["features_at"] : null,
  };
}

/** How many pairs before a fit is worth attempting. Matches the daemon's own floor. */
export const ENOUGH_NAMES = 40;

/**
 * Whether pressing the button can do anything, and what to say if not.
 *
 * Said before it is pressed rather than after, because the answer is already known: the counts come
 * from files this workspace has already read. A button that runs for a minute to report a shortage
 * somebody could have been told about immediately is a button that wastes their time twice.
 */
export function canFit(binding: GroundBinding): { ok: boolean; because: string } {
  if (binding.tiles === 0 && binding.sheets === 0) {
    return {
      ok: false,
      because:
        "Nothing georeferenced has been read in yet. A pair is one place: the measurement at a pixel, " +
        "and the words printed at that pixel on a map of the same ground.",
    };
  }
  if (binding.tiles === 0) {
    return {
      ok: false,
      because:
        `${binding.sheets} map sheet${binding.sheets === 1 ? "" : "s"} here and no measurement tile. A ` +
        "tile carries a vector per pixel; a scan of a map carries a colour, and binding ink to place " +
        "names would measure well and mean nothing.",
    };
  }
  if (binding.sheets === 0) {
    return {
      ok: false,
      because:
        `${binding.tiles} measurement tile${binding.tiles === 1 ? "" : "s"} here and no sheet whose ` +
        "names can be read. The names are where the words in a pair come from.",
    };
  }
  if (binding.names < ENOUGH_NAMES) {
    return {
      ok: false,
      because:
        `${binding.names} legible name${binding.names === 1 ? "" : "s"} over ground a tile covers, ` +
        `against the ${ENOUGH_NAMES} needed. A map fitted on fewer describes those places rather than ` +
        "the modality.",
    };
  }
  return { ok: true, because: `${binding.names} names over covered ground, which is enough to fit on.` };
}

/**
 * The fit in one line, in the terms it was actually judged on.
 *
 * A percentage on its own is unreadable here — 24% sounds poor and is four times chance when there are
 * seventeen candidates. The comparison is the fact; the percentage alone is a number people
 * misinterpret in the pessimistic direction.
 */
export function fitLine(binding: GroundBinding): string {
  if (!binding.fitted || binding.recallAt1 === null || binding.chance === null) return binding.verdict;
  const times = binding.chance > 0 ? binding.recallAt1 / binding.chance : 0;
  return (
    t("research.fittedOnPairsItRanks", { pairs: binding.pairs }) +
    t("research.ofThePlacesItWas", { round: Math.round(binding.recallAt1 * 100) }) +
    t("research.byChanceTimesBetter", { round: Math.round(binding.chance * 100), toFixed: times.toFixed(1) })
  );
}

function paragraph(className: string, body: string): HTMLParagraphElement {
  const el = document.createElement("p");
  el.className = className;
  el.textContent = body;
  return el;
}

export function renderGround(container: HTMLElement, binding: GroundBinding | null): void {
  container.replaceChildren();
  // No heading of its own: Settings draws this into a section whose opening line carries it.

  if (binding === null) {
    container.append(paragraph("muted", t("research.thisDaemonDoesNotFit")));
    return;
  }

  container.append(
    paragraph(
      "muted",
      t("research.aSatelliteEmbeddingTileIs") +
        t("research.whatItIsAMap") +
        t("research.earthInsteadAndIsRefused"),
    ),
  );

  const state = paragraph("admin-verdict", fitLine(binding));
  state.dataset["ground"] = binding.fitted ? "fitted" : "unfitted";
  container.append(state);

  if (binding.fitted && binding.fittedAt) {
    container.append(paragraph("muted", t("research.fittedFromWhatThisWorkspace", { slice: binding.fittedAt.slice(0, 10) })));
  }

  // What it has to work with, said as the two halves rather than as one total: which half is missing
  // is the whole of what somebody needs to know.
  container.append(
    paragraph(
      "muted",
      (binding.tiles === 1 ? t("research.measurementTile", { tiles: binding.tiles }) : t("research.measurementTiles", { tiles: binding.tiles })) +
        (binding.sheets === 1 ? t("research.sheetWithLegibleNames", { sheets: binding.sheets }) : t("research.sheetsWithLegibleNames", { sheets: binding.sheets })) +
        (binding.names === 1 ? t("research.nameOverGroundATile", { names: binding.names }) : t("research.namesOverGroundATile", { names: binding.names })),
    ),
  );

  /*
   * Where the labels went, said in the panel that reads them.
   *
   * `toGeoJSON` was written, tested, and called by nothing, so digitising a map produced passages
   * searchable here and no file anybody could open elsewhere — which is most of what digitising a map
   * is for. They are written now, and a path nobody is told about is not much better than no path.
   */
  if (binding.featuresAt) {
    container.append(
      paragraph(
        "muted",
        t("research.theLabelsReadOffEach", { featuresAt: binding.featuresAt }) +
          t("research.filePerSheetInLongitude"),
      ),
    );
  }

  const ready = canFit(binding);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary";
  button.dataset["fitGround"] = "true";
  button.disabled = !ready.ok;
  button.textContent = binding.fitted ? t("research.fitItAgain") : t("research.fitAMap");
  button.setAttribute("aria-label", t("research.fitAMapBetweenMeasured"));
  container.append(button);
  // The reason sits under the button whether or not it is usable: when it is, it says what the fit
  // would run on, and when it is not, it says what to add.
  container.append(paragraph("muted", ready.because));
}
