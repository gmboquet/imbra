import { usableRead, type OpticalRead, type OpticalWord } from "./optical-text.js";
import { repairWord, type Confusion } from "./optical-repair.js";
import type { ScientificSurface } from "./scientific-formats.js";
import { isGeographic, toGeographic, zoneFrom } from "./projection.js";

export class DigitizeError extends Error {}

export interface Toponym {
  text: string;

  confidence: number;

  x: number;
  y: number;

  easting: number;
  northing: number;
}

export interface Digitization {
  features: Toponym[];

  crs: string | null;

  pixelSize: { x: number; y: number };

  limits: string;
}

export const JOIN_GAP = 1.5;

export const SPACES_BETWEEN_WORDS = 2;

export const LABEL_FLOOR = 0.4;

export function labelsFrom(words: readonly OpticalWord[], gap = JOIN_GAP): OpticalWord[][] {
  const byLine = new Map<string, OpticalWord[]>();
  for (const word of words) {
    const key = `${word.block}/${word.paragraph}/${word.line}`;
    byLine.set(key, [...(byLine.get(key) ?? []), word]);
  }
  const labels: OpticalWord[][] = [];
  for (const line of byLine.values()) {
    const ordered = [...line].sort((a, b) => a.left - b.left);
    let current: OpticalWord[] = [];
    for (const word of ordered) {
      if (current.length === 0) {
        current = [word];
        continue;
      }
      const previous = current[current.length - 1]!;
      const distance = word.left - (previous.left + previous.width);

      const drop = Math.abs(word.top + word.height / 2 - (previous.top + previous.height / 2));

      const spacing = previous.width / Math.max(1, previous.text.length);
      const roomy = !Number.isFinite(spacing) || spacing <= 0 || spacing > Math.max(previous.height, word.height);
      const together =
        distance <= Math.max(previous.height, word.height) * gap &&
        (roomy || distance <= spacing * SPACES_BETWEEN_WORDS) &&
        drop <= Math.max(previous.height, word.height);
      if (together) current.push(word);
      else {
        labels.push(current);
        current = [word];
      }
    }
    if (current.length > 0) labels.push(current);
  }
  return labels;
}

export function georeferenced(surface: ScientificSurface): boolean {
  const f = surface.facts;
  return (
    surface.kind === "raster" &&
    typeof f["pixel_size_x"] === "number" &&
    typeof f["pixel_size_y"] === "number" &&
    typeof f["origin_x"] === "number" &&
    typeof f["origin_y"] === "number" &&
    typeof f["width"] === "number" &&
    typeof f["height"] === "number"
  );
}

export interface DigitizeOptions {

  repair?: { confusions: readonly Confusion[]; vocabulary: ReadonlySet<string> };
}

export function digitize(
  read: OpticalRead,
  surface: ScientificSurface,
  options: DigitizeOptions = {},
): Digitization {
  if (!georeferenced(surface)) {
    throw new DigitizeError(
      surface.kind === "raster"
        ? "this raster carries no tie point or pixel scale, so nothing in it has a location"
        : `a ${surface.kind} file is not a map raster`,
    );
  }

  if (!usableRead(read)) {
    throw new DigitizeError(
      `the recogniser read this image at ${Math.round(read.confidence * 100)}% over ` +
        `${read.words.length} word${read.words.length === 1 ? "" : "s"}, which is noise rather than labels`,
    );
  }

  const f = surface.facts as Record<string, number | string>;
  const rasterWidth = f["width"] as number;
  const rasterHeight = f["height"] as number;
  const pixelX = f["pixel_size_x"] as number;
  const pixelY = f["pixel_size_y"] as number;
  const originX = f["origin_x"] as number;
  const originY = f["origin_y"] as number;

  if (read.width <= 0 || read.height <= 0) {
    throw new DigitizeError("the recogniser reported no image size, so its pixels cannot be placed");
  }
  const scaleX = rasterWidth / read.width;
  const scaleY = rasterHeight / read.height;

  const features: Toponym[] = [];
  let dropped = 0;
  let repaired = 0;
  const fix = (word: string): string => {
    if (!options.repair) return word;
    const better = repairWord(word, options.repair.confusions, options.repair.vocabulary);
    if (better === null || better === word) return word;
    repaired += 1;
    return better;
  };
  for (const label of labelsFrom(read.words)) {
    const text = label.map((w) => fix(w.text)).join(" ");

    const glyphs = text.replace(/[^\p{L}\p{N}]/gu, "");
    if (glyphs.length < 2) continue;

    if (new Set(glyphs.toLowerCase()).size === 1) {
      dropped += 1;
      continue;
    }
    const sureness =
      label.reduce((s2, w) => s2 + w.confidence * w.text.length, 0) /
      Math.max(1, label.reduce((n, w) => n + w.text.length, 0));
    if (sureness < LABEL_FLOOR) {
      dropped += 1;
      continue;
    }
    const left = Math.min(...label.map((w) => w.left));
    const right = Math.max(...label.map((w) => w.left + w.width));
    const top = Math.min(...label.map((w) => w.top));
    const bottom = Math.max(...label.map((w) => w.top + w.height));
    const x = (left + right) / 2;
    const y = (top + bottom) / 2;
    const letters = label.reduce((n, w) => n + w.text.length, 0);
    features.push({
      text,
      confidence:
        letters === 0
          ? 0
          : Math.round((label.reduce((s, w) => s + w.confidence * w.text.length, 0) / letters) * 1000) / 1000,
      x: Math.round(x * 100) / 100,
      y: Math.round(y * 100) / 100,

      easting: Math.round((originX + x * scaleX * pixelX) * 1000) / 1000,
      northing: Math.round((originY - y * scaleY * pixelY) * 1000) / 1000,
    });
  }

  const crs = typeof f["crs"] === "string" ? (f["crs"] as string) : null;
  return {
    features,
    crs,
    pixelSize: { x: pixelX, y: pixelY },
    limits:
      `Labels only: the lines, symbols and shading on the map were not read, and nothing here says ` +
      `what kind of feature each label names. Positions are the centre of the text, which is beside ` +
      `the thing it labels rather than on it.` +
      (dropped > 0
        ? ` ${dropped} further mark${dropped === 1 ? " was" : "s were"} read too doubtfully to be called a label.`
        : "") +
      (repaired > 0
        ? ` ${repaired} name${repaired === 1 ? " was" : "s were"} repaired against words the store already holds.`
        : "") +
      (crs === null ? " The raster names no coordinate system, so these numbers have no datum." : "") +
      (scaleX === 1 && scaleY === 1
        ? ""
        : ` Recognised at ${read.width} by ${read.height} against a ${rasterWidth} by ${rasterHeight} raster, so pixel positions were scaled by ${Math.round(scaleX * 1000) / 1000}.`),
  };
}

function locatable(feature: Toponym): boolean {
  return Number.isFinite(feature.easting) && Number.isFinite(feature.northing);
}

export function toGeoJSON(digitization: Digitization, source?: string): string {
  const zone = zoneFrom(digitization.crs);
  const alreadyDegrees = isGeographic(digitization.crs);
  const converted = zone !== null;
  const positionOf = (feature: Toponym): [number, number] => {
    if (!converted) return [feature.easting, feature.northing];
    const point = toGeographic({
      easting: feature.easting,
      northing: feature.northing,
      zone: zone.zone,
      north: zone.north,
    });

    return [Math.round(point.longitude * 1e6) / 1e6, Math.round(point.latitude * 1e6) / 1e6];
  };
  return JSON.stringify(
    {
      type: "FeatureCollection",

      properties: {
        source: source ?? null,
        coordinate_system: digitization.crs,
        coordinates_are:
          converted || alreadyDegrees
            ? "longitude and latitude"
            : "in the raster's own coordinate system, not longitude and latitude",

        ...(digitization.features.some((f) => !locatable(f))
          ? {
              omitted: digitization.features.filter((f) => !locatable(f)).length,
              omitted_because: "their position could not be computed, so they have no coordinates to write",
            }
          : {}),
        ...(converted
          ? { converted_from: digitization.crs }
          : {}),
        limits: digitization.limits,
      },

      features: digitization.features.filter(locatable).map((feature) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: positionOf(feature) },
        properties: {
          name: feature.text,
          confidence: feature.confidence,
          pixel: [feature.x, feature.y],
          ...(converted ? { easting: feature.easting, northing: feature.northing } : {}),
        },
      })),
    },
    null,
    2,
  );
}

export function renderDigitization(digitization: Digitization): string {
  if (digitization.features.length === 0) {
    return `No labels could be read from this map. ${digitization.limits}`;
  }
  const named = digitization.features
    .slice()
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, 12)
    .map((f) => `${f.text} at ${f.easting}, ${f.northing}`);
  return (
    `${digitization.features.length} labelled feature${digitization.features.length === 1 ? "" : "s"} ` +
    `read from this map` +
    (digitization.crs ? `, in ${digitization.crs}` : "") +
    `: ${named.join("; ")}${digitization.features.length > 12 ? "; and more" : ""}. ` +
    digitization.limits
  );
}
