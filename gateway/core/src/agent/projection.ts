export interface Ellipsoid {
  name: string;

  a: number;

  invF: number;
}

export const ELLIPSOIDS: Record<string, Ellipsoid> = {
  WGS84: { name: "WGS 84", a: 6378137.0, invF: 298.257223563 },
  GRS80: { name: "GRS 80", a: 6378137.0, invF: 298.257222101 },
  CLARKE1866: { name: "Clarke 1866", a: 6378206.4, invF: 294.9786982 },
  INTERNATIONAL1924: { name: "International 1924", a: 6378388.0, invF: 297.0 },
  AIRY1830: { name: "Airy 1830", a: 6377563.396, invF: 299.3249646 },
};

export const DATUM_ELLIPSOID: Record<string, Ellipsoid> = {
  WGS84: ELLIPSOIDS["WGS84"]!,
  NAD83: ELLIPSOIDS["GRS80"]!,
  ETRS89: ELLIPSOIDS["GRS80"]!,
  NAD27: ELLIPSOIDS["CLARKE1866"]!,
  ED50: ELLIPSOIDS["INTERNATIONAL1924"]!,
  OSGB36: ELLIPSOIDS["AIRY1830"]!,
};

function shapeOf(ellipsoid: Ellipsoid = ELLIPSOIDS["WGS84"]!): { a: number; e2: number; ep2: number } {
  const f = 1 / ellipsoid.invF;
  const e2 = 2 * f - f * f;
  return { a: ellipsoid.a, e2, ep2: e2 / (1 - e2) };
}

const SCALE = 0.9996;
const FALSE_EASTING = 500000;

const FALSE_NORTHING = 10000000;

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

export interface Geographic {
  longitude: number;
  latitude: number;
}

export interface Projected {
  easting: number;
  northing: number;
  zone: number;
  north: boolean;
}

export function zoneFor(longitude: number): number {
  const wrapped = ((((longitude + 180) % 360) + 360) % 360) - 180;
  return Math.min(60, Math.max(1, Math.floor((wrapped + 180) / 6) + 1));
}

export function centralMeridian(zone: number): number {
  return (zone - 1) * 6 - 180 + 3;
}

const OTHER_DATUMS =
  /\bNAD\s*(?:19)?(?:27|83)\b|\bED\s*(?:19)?50\b|\bOSGB\b|\bGDA\s*(?:19)?94\b|\bAGD\s*(?:19)?(?:66|84)\b|\bPulkovo\b|\bBeijing\b|\bTokyo\b|\bClarke\b|\bBessel\b|\bInternational\s*1924\b|\bKrasov\w*\b|\bAiry\b|\bSAD\s*(?:19)?69\b|\bETRS\s*(?:19)?89\b/i;

export function zoneFrom(
  crs: string | null | undefined,
  options?: { onOwnDatum?: boolean },
): { zone: number; north: boolean } | null {
  if (typeof crs !== "string" || crs.trim() === "") return null;
  const text = crs.trim();
  const epsg = /(?:^|[^0-9])(?:EPSG:?\s*)?(32[67])(\d{2})(?:$|[^0-9])/i.exec(text);
  if (epsg) {
    const zone = Number(epsg[2]);
    if (zone >= 1 && zone <= 60) return { zone, north: epsg[1] === "326" };
  }

  if (OTHER_DATUMS.test(text) && options?.onOwnDatum !== true) return null;
  const named = /UTM\s*(?:zone\s*)?(\d{1,2})\s*([NS])?\b/i.exec(text);
  if (!named) return null;
  const zone = Number(named[1]);
  if (zone < 1 || zone > 60) return null;

  const south = named[2] ? named[2].toUpperCase() === "S" : /\bsouth\b/i.test(text);
  return { zone, north: !south };
}

export function isGeographic(crs: string | null | undefined): boolean {
  if (typeof crs !== "string") return false;
  if (/UTM|zone|mercator|albers|lambert|stereographic|state\s*plane/i.test(crs)) return false;
  return /WGS\s*84|EPSG:?\s*4326|geographic|lon\s*\/?\s*lat|WGS84/i.test(crs);
}

function meridianArc(latitude: number, ellipsoid?: Ellipsoid): number {
  const { a: SEMI_MAJOR, e2 } = shapeOf(ellipsoid);
  const e4 = e2 * e2;
  const e6 = e4 * e2;
  return (
    SEMI_MAJOR *
    ((1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256) * latitude -
      ((3 * e2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * latitude) +
      ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * latitude) -
      ((35 * e6) / 3072) * Math.sin(6 * latitude))
  );
}

export function toProjected(
  point: Geographic,
  zone = zoneFor(point.longitude),
  ellipsoid?: Ellipsoid,
): Projected {
  const { a: SEMI_MAJOR, e2: ECC2, ep2: ECC2_PRIME } = shapeOf(ellipsoid);
  const lat = point.latitude * RAD;
  const lon = point.longitude * RAD;
  const originLon = centralMeridian(zone) * RAD;

  const sinLat = Math.sin(lat);
  const cosLat = Math.cos(lat);
  const tanLat = Math.tan(lat);

  const n = SEMI_MAJOR / Math.sqrt(1 - ECC2 * sinLat * sinLat);
  const t = tanLat * tanLat;
  const c = ECC2_PRIME * cosLat * cosLat;

  let delta = lon - originLon;
  while (delta > Math.PI) delta -= 2 * Math.PI;
  while (delta < -Math.PI) delta += 2 * Math.PI;
  const a = delta * cosLat;
  const a2 = a * a;

  const m = meridianArc(lat, ellipsoid);

  const easting =
    SCALE *
      n *
      (a +
        ((1 - t + c) * a2 * a) / 6 +
        ((5 - 18 * t + t * t + 72 * c - 58 * ECC2_PRIME) * a2 * a2 * a) / 120) +
    FALSE_EASTING;

  const northing =
    SCALE *
    (m +
      n *
        tanLat *
        (a2 / 2 +
          ((5 - t + 9 * c + 4 * c * c) * a2 * a2) / 24 +
          ((61 - 58 * t + t * t + 600 * c - 330 * ECC2_PRIME) * a2 * a2 * a2) / 720));

  const north = point.latitude >= 0;
  return {
    easting,
    northing: north ? northing : northing + FALSE_NORTHING,
    zone,
    north,
  };
}

export interface TransverseMercator {

  centralMeridian: number;

  scale: number;
  falseEasting: number;
  falseNorthing: number;
}

export function toGeographic(
  point: Projected,
  projection?: TransverseMercator,
  ellipsoid?: Ellipsoid,
): Geographic {
  const { a: SEMI_MAJOR, e2: ECC2, ep2: ECC2_PRIME } = shapeOf(ellipsoid);
  const scale = projection?.scale ?? SCALE;
  const falseEasting = projection?.falseEasting ?? FALSE_EASTING;
  const meridian = projection ? projection.centralMeridian : centralMeridian(point.zone);
  const falseNorthing = projection ? projection.falseNorthing : point.north ? 0 : FALSE_NORTHING;

  const y = point.northing - falseNorthing;
  const x = point.easting - falseEasting;

  const m = y / scale;
  const e2 = ECC2;
  const e4 = e2 * e2;
  const e6 = e4 * e2;
  const mu = m / (SEMI_MAJOR * (1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256));
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const e1_2 = e1 * e1;
  const e1_3 = e1_2 * e1;
  const e1_4 = e1_3 * e1;

  const foot =
    mu +
    ((3 * e1) / 2 - (27 * e1_3) / 32) * Math.sin(2 * mu) +
    ((21 * e1_2) / 16 - (55 * e1_4) / 32) * Math.sin(4 * mu) +
    ((151 * e1_3) / 96) * Math.sin(6 * mu) +
    ((1097 * e1_4) / 512) * Math.sin(8 * mu);

  const sinFoot = Math.sin(foot);
  const cosFoot = Math.cos(foot);
  const tanFoot = Math.tan(foot);

  const c1 = ECC2_PRIME * cosFoot * cosFoot;
  const t1 = tanFoot * tanFoot;
  const n1 = SEMI_MAJOR / Math.sqrt(1 - ECC2 * sinFoot * sinFoot);
  const r1 = (SEMI_MAJOR * (1 - ECC2)) / Math.pow(1 - ECC2 * sinFoot * sinFoot, 1.5);
  const d = x / (n1 * scale);
  const d2 = d * d;

  const latitude =
    foot -
    ((n1 * tanFoot) / r1) *
      (d2 / 2 -
        ((5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - 9 * ECC2_PRIME) * d2 * d2) / 24 +
        ((61 + 90 * t1 + 298 * c1 + 45 * t1 * t1 - 252 * ECC2_PRIME - 3 * c1 * c1) * d2 * d2 * d2) /
          720);

  const longitude =
    meridian * RAD +
    (d -
      ((1 + 2 * t1 + c1) * d2 * d) / 6 +
      ((5 - 2 * c1 + 28 * t1 - 3 * c1 * c1 + 8 * ECC2_PRIME + 24 * t1 * t1) * d2 * d2 * d) / 120) /
      cosFoot;

  return { longitude: longitude * DEG, latitude: latitude * DEG };
}

export interface Box {
  west: number;
  south: number;
  east: number;
  north: number;
}

export function boxOf(
  corners: readonly Projected[],
): Box | null {
  if (corners.length === 0) return null;
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const corner of corners) {
    const point = toGeographic(corner);
    if (!Number.isFinite(point.longitude) || !Number.isFinite(point.latitude)) return null;
    west = Math.min(west, point.longitude);
    east = Math.max(east, point.longitude);
    south = Math.min(south, point.latitude);
    north = Math.max(north, point.latitude);
  }
  return { west, south, east, north };
}

export function boxHolds(box: Box, point: Geographic): boolean {
  return (
    point.longitude >= box.west &&
    point.longitude <= box.east &&
    point.latitude >= box.south &&
    point.latitude <= box.north
  );
}

export function boxesMeet(a: Box, b: Box): boolean {
  return a.west <= b.east && b.west <= a.east && a.south <= b.north && b.south <= a.north;
}

export function renderBox(box: Box): string {
  const ns = (v: number) => `${Math.abs(v).toFixed(4)}°${v >= 0 ? "N" : "S"}`;
  const ew = (v: number) => `${Math.abs(v).toFixed(4)}°${v >= 0 ? "E" : "W"}`;
  return `${ns(box.south)}–${ns(box.north)}, ${ew(box.west)}–${ew(box.east)}`;
}
