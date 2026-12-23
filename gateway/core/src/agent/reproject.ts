import { DATUM_ELLIPSOID, isGeographic, toGeographic, toProjected, zoneFrom, type Ellipsoid, type Geographic, type Projected } from "./projection.js";

export class ReprojectError extends Error {}

export interface Step {
  from: string;
  to: string;

  method: string;

  accuracyM: number;
  because: string;
}

export interface Route {
  steps: Step[];

  accuracyM: number;
  says: string;
}

export function datumOf(crs: string | null | undefined): string | null {
  if (crs === null || crs === undefined) return null;
  const s = crs.toLowerCase();
  if (/nad[ _]*27|clarke[ _]*1866/.test(s)) return "NAD27";
  if (/nad[ _]*83|grs[ _]*80/.test(s)) return "NAD83";
  if (/etrs[ _]*89/.test(s)) return "ETRS89";
  if (/ed[ _]*50|european[ _]*1950/.test(s)) return "ED50";
  if (/agd[ _]*(66|84)/.test(s)) return "AGD";
  if (/osgb[ _]*(19)?36|airy/.test(s)) return "OSGB36";
  if (/wgs[ _]*(19)?84|gcs_wgs_1984/.test(s)) return "WGS84";
  return null;
}

const DATUM_SEPARATION_M: Record<string, number> = {
  "NAD27|NAD83": 200,
  "NAD27|WGS84": 200,
  "NAD83|WGS84": 1,
  "ETRS89|WGS84": 1,
  "ED50|WGS84": 150,
  "OSGB36|WGS84": 120,
  "AGD|WGS84": 200,
};

function separation(a: string, b: string): number | null {
  if (a === b) return 0;
  const key = [a, b].sort().join("|");
  return DATUM_SEPARATION_M[key] ?? null;
}

export interface DatumShift {
  from: string;
  to: string;

  dx: number;
  dy: number;
  dz: number;

  accuracyM: number;

  source: string;
}

const SEMI_MAJOR = 6_378_137.0;
const FLATTENING = 1 / 298.257223563;
const E2 = FLATTENING * (2 - FLATTENING);

function toGeocentric(longitude: number, latitude: number): { x: number; y: number; z: number } {
  const lat = (latitude * Math.PI) / 180;
  const lon = (longitude * Math.PI) / 180;
  const n = SEMI_MAJOR / Math.sqrt(1 - E2 * Math.sin(lat) ** 2);
  return {
    x: n * Math.cos(lat) * Math.cos(lon),
    y: n * Math.cos(lat) * Math.sin(lon),
    z: n * (1 - E2) * Math.sin(lat),
  };
}

function toGeodetic(x: number, y: number, z: number): { longitude: number; latitude: number } {
  const p = Math.hypot(x, y);
  let lat = Math.atan2(z, p * (1 - E2));
  for (let i = 0; i < 5; i += 1) {
    const n = SEMI_MAJOR / Math.sqrt(1 - E2 * Math.sin(lat) ** 2);
    const height = p / Math.cos(lat) - n;
    lat = Math.atan2(z, p * (1 - (E2 * n) / (n + height)));
  }
  return { longitude: (Math.atan2(y, x) * 180) / Math.PI, latitude: (lat * 180) / Math.PI };
}

const PROJECTED = /UTM|mercator|albers|lambert|stereographic|state\s*plane/i;

function ellipsoidFor(crs: string): Ellipsoid | undefined {
  const datum = datumOf(crs);
  return datum === null ? undefined : DATUM_ELLIPSOID[datum];
}

function geographic(crs: string): boolean {
  return isGeographic(crs) || (zoneFrom(crs, { onOwnDatum: true }) === null && !PROJECTED.test(crs));
}

export function planRoute(from: string, to: string, shift?: DatumShift): Route {
  const fromDatum = datumOf(from);
  const toDatum = datumOf(to);

  if (fromDatum === null || toDatum === null) {
    throw new ReprojectError(
      `Cannot plan a route from ${from} to ${to}: ` +
      `${fromDatum === null ? from : to} does not name a datum this recognises. ` +
      "An unrecognised system is not assumed to share a datum with anything, because assuming it is " +
      "how a coordinate moves hundreds of metres without anyone noticing.",
    );
  }

  if (fromDatum !== toDatum) {
    const usable = shift !== undefined &&
      ((shift.from === fromDatum && shift.to === toDatum) || (shift.from === toDatum && shift.to === fromDatum));
    if (shift !== undefined && !usable) {

      throw new ReprojectError(
        `The transformation supplied goes ${shift.from} to ${shift.to}, and this route is ` +
        `${fromDatum} to ${toDatum}. It does not apply here.`,
      );
    }
    if (!usable) {
      const apart = separation(fromDatum, toDatum);
      throw new ReprojectError(
      `${from} rests on ${fromDatum} and ${to} rests on ${toDatum}. ` +
      (apart === null
        ? "How far apart those datums are is not recorded here, so the size of the error from ignoring " +
          "the shift is unknown. "
        : `They are about ${apart} m apart on the ground. Projecting across them without the datum ` +
          `transformation produces a coordinate wrong by roughly that much, which looks exactly like ` +
          "a correct one. ") +
      "Supply the datum transformation and this will record it as a step.",
      );
    }
  }

  const fromZone = zoneFrom(from, { onOwnDatum: true });
  const toZone = zoneFrom(to, { onOwnDatum: true });
  const fromGeo = geographic(from);
  const toGeo = geographic(to);
  const steps: Step[] = [];

  const unknownEllipsoid = [
    !fromGeo && DATUM_ELLIPSOID[fromDatum] === undefined ? fromDatum : null,
    !toGeo && DATUM_ELLIPSOID[toDatum] === undefined ? toDatum : null,
  ].filter((d): d is string => d !== null);
  if (unknownEllipsoid.length > 0) {
    throw new ReprojectError(
      `No ellipsoid is recorded for ${unknownEllipsoid.join(" or ")}, and a projection cannot be worked ` +
      "without one. Its parameters would default to WGS 84, which is wrong by hundreds of metres on a " +
      "datum that is not WGS 84 — and wrong in a way that still looks like a coordinate.",
    );
  }

  if (!fromGeo && fromZone !== null) {
    steps.push({
      from, to: `${fromDatum} geographic`, method: "inverse transverse Mercator",
      accuracyM: 0,
      because: `Zone ${fromZone.zone}${fromZone.north ? "N" : "S"} to degrees on ` +
        `${DATUM_ELLIPSOID[fromDatum]?.name ?? "WGS 84"}. Exact but for the series truncation, which is ` +
        "under a millimetre inside the zone.",
    });
  } else if (!fromGeo && fromZone === null) {
    throw new ReprojectError(
      `${from} is projected and names no UTM zone this can read, so there is no way back to degrees ` +
      "from it here.",
    );
  }

  if (shift !== undefined && fromDatum !== toDatum) {
    steps.push({
      from: `${fromDatum} geographic`, to: `${toDatum} geographic`,
      method: "geocentric translation",
      accuracyM: shift.accuracyM,
      because: `${shift.dx}, ${shift.dy}, ${shift.dz} m from ${shift.source}, stated good to ` +
        `${shift.accuracyM} m. Three parameters only: a full transformation adds rotations and a ` +
        "scale, and a national grid adds a correction raster.",
    });
  }

  if (!toGeo && toZone !== null) {
    steps.push({
      from: `${toDatum} geographic`, to, method: "forward transverse Mercator",
      accuracyM: 0,
      because: `Degrees to zone ${toZone.zone}${toZone.north ? "N" : "S"} on ${DATUM_ELLIPSOID[toDatum]?.name ?? "WGS 84"}.`,
    });
  } else if (!toGeo && toZone === null) {
    throw new ReprojectError(`${to} is projected and names no UTM zone this can read, so nothing can project into it.`);
  }

  return {
    steps,
    accuracyM: steps.reduce((sum, s) => sum + s.accuracyM, 0),
    says: steps.length === 0
      ? `${from} and ${to} are the same system; nothing needs doing.`
      : `${steps.length} step${steps.length === 1 ? "" : "s"}: ` +
        steps.map((s) => s.method).join(", then ") +
        (fromDatum === toDatum
          ? `. All within ${fromDatum}, so no datum error.`
          : `. Across ${fromDatum} to ${toDatum} by a transformation the caller supplied, good to ` +
            `${shift?.accuracyM ?? 0} m — which is the floor on this result and does not shrink.`),
  };
}

export interface Reprojected {
  longitude: number;
  latitude: number;
  easting?: number;
  northing?: number;
  zone?: number;

  path: Step[];
  accuracyM: number;
  because: string;
}

export function reproject(
  point: { x: number; y: number },
  from: string,
  to: string,
  shift?: DatumShift,
): Reprojected {
  const route = planRoute(from, to, shift);
  const fromZone = zoneFrom(from, { onOwnDatum: true });

  let geo: Geographic;
  if (geographic(from)) {
    geo = { longitude: point.x, latitude: point.y };
  } else {
    if (fromZone === null) throw new ReprojectError(`${from} names no zone.`);
    const projected: Projected = { easting: point.x, northing: point.y, zone: fromZone.zone, north: fromZone.north };
    geo = toGeographic(projected, undefined, ellipsoidFor(from));
  }

  if (shift !== undefined && datumOf(from) !== datumOf(to)) {

    const forward = shift.from === datumOf(from);
    const ecef = toGeocentric(geo.longitude, geo.latitude);
    const sign = forward ? 1 : -1;
    geo = toGeodetic(ecef.x + sign * shift.dx, ecef.y + sign * shift.dy, ecef.z + sign * shift.dz);
  }

  const toZone = zoneFrom(to, { onOwnDatum: true });
  if (geographic(to) || toZone === null) {
    return {
      longitude: geo.longitude, latitude: geo.latitude,
      path: route.steps, accuracyM: route.accuracyM,
      because: `${route.says} Result in degrees.`,
    };
  }
  const out = toProjected(geo, toZone.zone, ellipsoidFor(to));
  return {
    longitude: geo.longitude, latitude: geo.latitude,
    easting: out.easting, northing: out.northing, zone: out.zone,
    path: route.steps, accuracyM: route.accuracyM,
    because: `${route.says} Result in zone ${out.zone}${out.north ? "N" : "S"}.`,
  };
}

export function withinTolerance(
  from: string, to: string, toleranceM: number, shift?: DatumShift,
): { yes: boolean; because: string } {
  try {
    const route = planRoute(from, to, shift);
    return route.accuracyM <= toleranceM
      ? { yes: true, because: `${route.says} Within ${toleranceM} m.` }
      : { yes: false, because: `${route.says} That is ${route.accuracyM} m, beyond the ${toleranceM} m allowed.` };
  } catch (error) {
    return { yes: false, because: error instanceof Error ? error.message : "The route could not be planned." };
  }
}
