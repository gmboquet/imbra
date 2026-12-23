import {
  chip,
  element,
  emptyState,
  formatNumber,
  label,
  type PanelDefinition,
} from "./panel-frame.js";
import { count } from "./presentation.js";
import { format, t } from "./i18n.js";

/**
 * Render the original observation with its sample depth, scale and image source.
 * Distinguish extracted captions from recorded ones.
 */

export type ImageKind = "core" | "thin-section" | "sem" | "scan" | "figure" | "satellite";

export interface ScaleBar {
  /** How many micrometres one pixel of the stored image covers. */
  micronsPerPixel: number;
  /** How that was established — a stamped scale bar, an instrument field, or somebody's note. Null when not stated. */
  from: string | null;
}

export interface Observation {
  imageID: string;
  /**
   * Null when the record does not say, or names a kind this panel does not know.
   *
   * It was read as "figure", and a figure is drawn with claims about itself: "source attached", and a
   * note that its originals and redrawings are marked in the source notes — about an image that recorded
   * neither a kind nor a source.
   */
  kind: ImageKind | null;
  label: string;
  url: string;
  /** Depth of the sample, in the well's own datum, when it is known. */
  depthM: number | null;
  sample: string | null;
  /** `null` when no scale was recorded, which is shown rather than assumed. */
  scale: ScaleBar | null;
  /** Instrument settings as recorded. Never inferred from the image. */
  settings: Record<string, string>;
  caption: string | null;
  /** True when the caption was read out of a document rather than recorded as a field. */
  captionExtracted: boolean;
  fromCallID: string | null;
  /** Null when no source was recorded; said in the reader's language where it is drawn. */
  source: string | null;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function readObservations(raw: unknown): Observation[] {
  if (!isObject(raw)) return [];
  const list = Array.isArray(raw["images"]) ? raw["images"] : [];
  const kinds: ImageKind[] = ["core", "thin-section", "sem", "scan", "figure", "satellite"];
  return list.flatMap((entry): Observation[] => {
    if (!isObject(entry)) return [];
    const url = str(entry["url"]);
    const label_ = str(entry["label"]);
    if (url === null || label_ === null) return [];
    const microns = num(isObject(entry["scale"]) ? entry["scale"]["micronsPerPixel"] : null);
    const settings: Record<string, string> = {};
    if (isObject(entry["settings"])) {
      for (const [key, value] of Object.entries(entry["settings"])) {
        const text = str(value);
        if (text !== null) settings[key] = text;
      }
    }
    return [
      {
        imageID: str(entry["imageID"]) ?? url,
        kind: kinds.find((item) => item === str(entry["kind"])) ?? null,
        label: label_,
        url,
        depthM: num(entry["depthM"]),
        sample: str(entry["sample"]),
        // A scale with no number is no scale. Half a scale would be worse than none, because it
        // would be drawn.
        scale:
          microns === null || microns <= 0
            ? null
            : { micronsPerPixel: microns, from: str(isObject(entry["scale"]) ? entry["scale"]["from"] : null) },
        settings,
        caption: str(entry["caption"]),
        captionExtracted: entry["captionExtracted"] === true,
        fromCallID: str(entry["fromCallID"]),
        source: str(entry["source"]),
      },
    ];
  });
}

/**
 * How long a scale bar should be, and what to call it.
 *
 * A round number of micrometres that lands between a fifth and a half of the image's width, so the
 * bar is a measuring stick rather than a decoration. Returns `null` when there is no scale, which the
 * view renders as a statement instead of a bar.
 */
export function scaleBarFor(
  observation: Observation,
  displayWidthPx: number,
  naturalWidthPx: number,
): { microns: number; widthPx: number; caption: string } | null {
  if (observation.scale === null || naturalWidthPx <= 0 || displayWidthPx <= 0) return null;
  // The displayed image is scaled, so a micron covers fewer displayed pixels than stored ones.
  const perDisplayPixel = observation.scale.micronsPerPixel * (naturalWidthPx / displayWidthPx);
  const target = perDisplayPixel * displayWidthPx * 0.3;
  const power = 10 ** Math.floor(Math.log10(target || 1));
  const microns = [1, 2, 5].map((f) => f * power).find((v) => v >= target * 0.6) ?? 10 * power;
  const widthPx = microns / perDisplayPixel;
  const caption = microns >= 1e9 ? `${formatNumber(microns/1e9)} km` : microns >= 1e6 ? `${formatNumber(microns/1e6)} m` : microns >= 1000 ? `${formatNumber(microns / 1000)} mm` : `${formatNumber(microns)} µm`;
  return { microns, widthPx, caption };
}

export const imageryPanel: PanelDefinition = {
  type: "imagery",
  get name() {
    return t("panel.imagery");
  },
  minWidth: 240,
  minHeight: 200,
  expresses: ["call"],
  mount(body, context) {
    const observations = context.run?.observations ?? [];
    const toolbar = element("div", "wb-toolbar");
    const stage = element("div", "wb-stage wb-imagery");
    body.append(toolbar, stage);

    if (observations.length === 0) {
      stage.append(
        emptyState(
          context.run?.absences["imagery"] ??
            t("geoscience.noRunIsLoadedSo"),
        ),
      );
      return { subtitle: () => "no images" };
    }

    const picker = document.createElement("select");
    picker.className = "wb-select";
    picker.setAttribute("aria-label", t("geoscience.whichObservation"));
    for (const [index, item] of observations.entries()) {
      const option = document.createElement("option");
      option.value = String(index);
      option.textContent = `${item.label}${item.depthM === null ? "" : ` · ${formatNumber(item.depthM)} m`}`;
      picker.append(option);
    }
    let showing = readIndex(context.params["image"], observations.length);
    picker.value = String(showing);
    toolbar.append(label("observation"), picker);
    toolbar.append(
      element("span", "wb-progress-head-note", t("geoscience.inThisRun", { count: count(observations.length, t("geoscience.image")) })),
    );
    let playback:ReturnType<typeof setInterval>|null=null;
    const previous=element("button","wb-bar-button","‹"),next=element("button","wb-bar-button","›"),play=element("button","wb-bar-button","▶");
    previous.type=next.type=play.type="button";
    previous.setAttribute("aria-label",t("geoscience.previousObservation"));next.setAttribute("aria-label",t("geoscience.nextObservation"));play.setAttribute("aria-label",t("geoscience.playObservationSequence"));
    toolbar.append(previous,play,next);
    const stop=():void=>{if(playback)clearInterval(playback);playback=null;play.textContent="▶";};

    const frame = element("div", "wb-imagery-frame");
    const reference=document.createElement("img");reference.className="wb-imagery-reference";reference.hidden=true;reference.src=observations[0]!.url;reference.alt=observations[0]!.label;
    const image = document.createElement("img");
    image.className = "wb-imagery-image";
    image.alt = "";
    const bar = element("div", "wb-imagery-scale");
    const facts = element("div", "wb-imagery-facts");
    frame.append(reference,image, bar);
    const compare=element("button","wb-bar-button",t("imagery.compareFirst"));compare.type="button";compare.setAttribute("aria-pressed","false");
    if(observations.length>1)toolbar.append(compare);
    compare.addEventListener("click",()=>{const on=reference.hidden;reference.hidden=!on;frame.classList.toggle("is-comparing",on);compare.setAttribute("aria-pressed",String(on));paintScale(bar,observations[showing]!,image);});
    stage.append(frame, facts);

    const paint = (): void => {
      const item = observations[showing]!;
      image.src = item.url;
      // The description a screen reader gets is the recorded one, and says when it was extracted.
      image.alt = item.caption ?? `${item.kind ?? t("geoscience.image")} — ${item.label}`;
      paintFacts(facts, item, (callID) =>
        context.bus.publish({ kind: "call", callID }, context.instanceID),
      );
      paintScale(bar, item, image);
    };

    // The bar depends on the rendered size, which is not known until the image has loaded.
    image.addEventListener("load", () => paintScale(bar, observations[showing]!, image));
    // A file that will not load is said so, rather than leaving an empty frame that reads as blank
    // evidence.
    image.addEventListener("error", () => {
      bar.replaceChildren(chip("IMAGE DID NOT LOAD", "bad"));
    });

    picker.addEventListener("change", () => {
      stop();
      showing = readIndex(picker.value, observations.length);
      context.setParams({ ...context.params, image: showing });
      paint();
    });
    // Recorded, like the picker's own change: the arrows moved the image and said nothing, so a
    // reload went back to whichever one the select had last stored.
    const advance=(offset:number):void=>{showing=(showing+offset+observations.length)%observations.length;picker.value=String(showing);context.setParams({ ...context.params, image: showing });paint();};
    previous.addEventListener("click",()=>{stop();advance(-1);});next.addEventListener("click",()=>{stop();advance(1);});
    play.addEventListener("click",()=>{if(playback){stop();return;}play.textContent="Ⅱ";playback=setInterval(()=>advance(1),1800);});
    paint();

    return {
      subtitle: () => {
        const item = observations[showing]!;
        return (
          `${item.kind ?? "kind not stated"} · ${item.label}` +
          (item.scale === null ? " · NO SCALE" : "") +
          (item.depthM === null ? "" : ` · ${formatNumber(item.depthM)} m`)
        );
      },
      compact: () => {
        const noScale = observations.filter((item) => item.scale === null).length;
        return (
          `${count(observations.length, "image")}; ${noScale} of them record no scale and cannot ` +
          "be measured from."
        );
      },
      resize: () => paintScale(bar, observations[showing]!, image),
      destroy:stop,
    };
  },
};

function readIndex(raw: unknown, length: number): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isInteger(n) && n >= 0 && n < length ? n : 0;
}

/**
 * The bar, or the sentence that there is no bar.
 *
 * An image without a scale is not shown with a plausible one. A reader sizing a pore against a
 * remembered micrograph is measuring their memory, and the way to stop that is to say the scale is
 * missing where the scale would be.
 */
function paintScale(box: HTMLElement, observation: Observation, image: HTMLImageElement): void {
  box.replaceChildren();
  const rect = image.getBoundingClientRect?.() ?? { width: 0 };
  const natural = image.naturalWidth ?? 0;
  const bar = scaleBarFor(observation, rect.width || image.clientWidth || 0, natural);
  if (bar === null) {
    if (observation.kind === "figure") {
      box.append(element("span", "wb-imagery-note", t("imagery.figureScale")));
      return;
    }
    box.append(
      chip(observation.scale === null ? "NO SCALE RECORDED" : "SCALE PENDING", "warn"),
    );
    if (observation.scale === null) {
      box.append(
        element("span", "wb-imagery-note", t("imagery.cannotMeasure")),
      );
    }
    return;
  }
  const rule = element("span", "wb-imagery-rule");
  rule.style.width = `${bar.widthPx.toFixed(1)}px`;
  box.append(rule);
  box.append(element("span", "wb-imagery-note", bar.caption));
  // Where the scale came from: a stamped bar and somebody's note are different evidence.
  box.append(element("span", "wb-dim wb-imagery-note", observation.scale?.from ?? t("imagery.scaleFromNotStated")));
}

function paintFacts(box: HTMLElement, observation: Observation, select: (callID: string) => void): void {
  box.replaceChildren();
  const first = element("div", "wb-imagery-line");
  first.append(observation.kind === null ? chip("KIND NOT STATED", "warn") : chip(observation.kind.toUpperCase(), "plain"));
  if (observation.sample !== null) first.append(element("span", "", observation.sample));
  first.append(
    element(
      "span",
      observation.depthM === null ? "wb-imagery-note is-missing" : "wb-num",
      // A depth nobody recorded is said, not left blank: an image that cannot be put beside a log is
      // a different kind of evidence from one that can.
      observation.kind === "satellite"
        ? format("imagery.surfaceObservation", { platform: observation.settings["platform"] ?? t("imagery.satellite") })
        : observation.kind === "figure"
          ? t(observation.source === null ? "imagery.figureUnsourced" : "imagery.figureSourced")
          : observation.depthM === null ? t("imagery.depthNotRecorded") : `${formatNumber(observation.depthM)} m`,
    ),
  );
  if (observation.fromCallID !== null) {
    const link = element("button", "wb-link", observation.fromCallID);
    (link as HTMLButtonElement).type = "button";
    link.addEventListener("click", () => select(observation.fromCallID!));
    first.append(link);
  } else {
    first.append(chip("NO CALL", "warn"));
  }
  box.append(first);

  if (observation.caption !== null) {
    const caption = element("div", "wb-imagery-line");
    caption.append(element("span", "", observation.caption));
    // A caption read out of a document is a candidate like any other extracted field.
    if (observation.captionExtracted) caption.append(chip("CAPTION EXTRACTED", "warn"));
    box.append(caption);
  }

  const settings = Object.entries(observation.settings);
  if (settings.length > 0) {
    const row = element("div", "wb-imagery-line");
    row.append(label("as recorded"));
    for (const [key, value] of settings) {
      row.append(element("span", "wb-dim wb-imagery-note", `${key} ${value}`));
    }
    box.append(row);
  }
  box.append(element("span", "wb-dim wb-imagery-note", observation.source ?? t("imagery.sourceNotRecorded")));
  box.append(
    element(
      "p",
      "wb-note",
      t(observation.kind === "satellite" ? "imagery.satelliteNote" : observation.kind === "figure" ? "imagery.figureNote"
        : observation.kind === null ? "imagery.storedNote" : "imagery.micrographNote"),
    ),
  );
}
