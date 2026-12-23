import type { RasterGrid } from "./research-run.js";

/** Horizontal grid distance. Unknown CRS units cannot support a distance scale. */
export function rasterWidthKilometres(grid: Pick<RasterGrid, "bounds" | "crs">): number | null {
  if (!grid.bounds || !grid.crs || !grid.bounds.every(Number.isFinite)) return null;
  const [south, west, north, east] = grid.bounds;
  if (east <= west || north <= south) return null;
  const crs = grid.crs.toUpperCase();
  if (crs === "EPSG:4326" || crs === "OGC:CRS84" || crs === "CRS84") {
    if (south < -90 || north > 90 || west < -180 || east > 180) return null;
    return (east - west) * 111.32 * Math.cos(((north + south) / 2) * Math.PI / 180);
  }
  // WGS84 UTM coordinates use metres in both hemispheres.
  const utm = /^EPSG:32[67](\d{2})$/.exec(crs);
  if (utm && Number(utm[1]) >= 1 && Number(utm[1]) <= 60) return (east - west) / 1000;
  return null;
}
