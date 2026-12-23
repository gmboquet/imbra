import { open, readdir, stat } from "node:fs/promises";
import { extname, join } from "node:path";
import {
  type EarthTile,
  type ReadAt,
  mostAlike,
  openEarthTile,
  sweep,
  vectorAt,
} from "../agent/earth-embedding.js";
import { type Box, boxHolds, boxesMeet, renderBox } from "../agent/projection.js";
import { resolveReadablePath } from "./fs.js";
import type { Tool } from "./types.js";
import { err, ok, wholeInRange } from "./types.js";

const MAX_BANDS_SHOWN = 12;

function summarise(tile: EarthTile): string {
  const grid = tile.grid;
  const lines: string[] = [];
  if (grid === null) {
    lines.push(`${tile.path}: not placed on the earth.`);
  } else {
    const box = tile.footprint;
    lines.push(
      `${tile.path}: ${grid.width} by ${grid.height} pixels, ${tile.bands} band` +
        `${tile.bands === 1 ? "" : "s"}, ${grid.pixelX} ${grid.zone ? "m" : "°"} per pixel` +
        `${grid.crs ? `, ${grid.crs}` : ""}.`,
    );
    if (box) lines.push(`It covers ${renderBox(box)}.`);
  }
  lines.push(tile.limits);
  return lines.join("\n");
}

function showVector(vector: Float32Array): string {
  const shown = [...vector.slice(0, MAX_BANDS_SHOWN)].map((v) => v.toFixed(4)).join(", ");
  const rest = vector.length > MAX_BANDS_SHOWN ? `, … (${vector.length} bands in all)` : "";
  let norm = 0;
  for (const v of vector) norm += v * v;
  return `[${shown}${rest}]  length ${Math.sqrt(norm).toFixed(4)}`;
}

export const earthEmbeddingTool: Tool = {
  name: "earth_embedding",
  description:
    "Read a georeferenced raster — a satellite embedding tile, a scene, an elevation grid — at a " +
    "longitude and latitude. With no coordinate it describes the file's footprint, resolution and " +
    "bands. With one it returns the band vector for that ground. With `similar` it also reports the " +
    "places in the tile whose vectors are closest to that one. Given a folder rather than a file, it " +
    "reports which rasters in it cover the coordinate, and which of them overlap each other.",
  mutating: false,

  deterministic: true,
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description:
          "Path to the raster (GeoTIFF), or to a folder of them. A folder answers which of its " +
          "rasters cover a coordinate rather than reading one.",
      },
      longitude: { type: "number", description: "Longitude in degrees, WGS 84. East is positive." },
      latitude: { type: "number", description: "Latitude in degrees, WGS 84. North is positive." },
      similar: {
        type: "number",
        description:
          "How many similar places to report. Requires a coordinate. The tile is sampled on a coarse " +
          "grid rather than pixel by pixel; `across` sets how coarse.",
      },
      across: { type: "number", description: "Samples per side when searching. Default 32." },
    },
    required: ["path"],
  },
  async run(input, ctx) {
    const given = typeof input["path"] === "string" ? input["path"] : "";
    if (given === "") return err("Missing required parameter: path");

    let path: string;
    try {
      path = await resolveReadablePath(ctx.cwd, given, ctx);
    } catch (error) {
      return err(error instanceof Error ? error.message : `Cannot read ${given}`);
    }

    let size: number;
    let isFolder = false;
    try {
      const about = await stat(path);
      size = about.size;
      isFolder = about.isDirectory();
    } catch {
      return err(`No such file: ${given}`);
    }

    if (isFolder) {
      const longitude = input["longitude"];
      const latitude = input["latitude"];
      if (typeof longitude !== "number" || typeof latitude !== "number") {
        return err("A folder needs a longitude and latitude: it answers which rasters cover a place.");
      }
      return ok(await coverageIn(path, { longitude, latitude }));
    }

    const file = await open(path, "r");
    const readAt: ReadAt = async (offset, length) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await file.read(buffer, 0, length, offset);
      return buffer.subarray(0, bytesRead);
    };
    try {
      const tile = await openEarthTile(path, readAt, size);
      if (tile === null) return err(`${given} is not a TIFF this can read.`);

      const longitude = input["longitude"];
      const latitude = input["latitude"];
      if (typeof longitude !== "number" || typeof latitude !== "number") {
        return ok(summarise(tile));
      }
      if (!tile.readable) {

        return ok(`${summarise(tile)}\n\nNo band vector can be read from it.`);
      }
      const place = { longitude, latitude };
      const vector = await vectorAt(tile, readAt, place);
      if (vector === null) {
        const box = tile.footprint;
        return ok(
          `${longitude}, ${latitude} is not on this tile.` +
            (box ? ` It covers ${renderBox(box)}.` : ""),
        );
      }
      const lines = [
        `${given} at ${latitude}°, ${longitude}°:`,
        showVector(vector),
      ];

      const wanted = wholeInRange(input["similar"], { fallback: 0, min: 0 });
      if (wanted > 0) {
        const across = wholeInRange(input["across"], { fallback: 32, min: 2, max: 256 });
        const samples = await sweep(tile, readAt, across);
        const found = mostAlike(samples, vector, Math.min(wanted + 1, samples.length));
        lines.push("", `Closest of ${samples.length} places sampled across the tile:`);
        for (const hit of found) {
          lines.push(
            `  ${hit.place.latitude.toFixed(5)}°, ${hit.place.longitude.toFixed(5)}° — ${hit.score.toFixed(4)}`,
          );
        }

        lines.push(
          "Scores are cosine similarity. There is no measured threshold for this model, so none is applied.",
        );
      }
      lines.push("", tile.limits);
      return ok(lines.join("\n"));
    } finally {
      await file.close();
    }
  },
};

const RASTERS = new Set([".tif", ".tiff", ".gtif", ".geotiff", ".ntf", ".nitf"]);

const MOST_FILES = 400;

async function coverageIn(folder: string, place: { longitude: number; latitude: number }): Promise<string> {
  let entries: string[];
  try {
    entries = (await readdir(folder)).filter((name) => RASTERS.has(extname(name).toLowerCase()));
  } catch {
    return `${folder} could not be read.`;
  }
  if (entries.length === 0) return `No georeferenced rasters in ${folder}.`;

  const tooMany = entries.length > MOST_FILES;
  const looked = entries.slice(0, MOST_FILES).sort();
  const covering: Array<{ name: string; box: Box }> = [];
  let unplaced = 0;

  for (const name of looked) {
    const full = join(folder, name);
    const file = await open(full, "r").catch(() => null);
    if (file === null) continue;
    try {
      const size = (await stat(full)).size;
      const tile = await openEarthTile(full, async (offset, length) => {
        const buffer = Buffer.alloc(length);
        const { bytesRead } = await file.read(buffer, 0, length, offset);
        return buffer.subarray(0, bytesRead);
      }, size);

      if (!tile?.footprint) {
        unplaced += 1;
        continue;
      }
      if (boxHolds(tile.footprint, place)) covering.push({ name, box: tile.footprint });
    } finally {
      await file.close();
    }
  }

  const lines: string[] = [];
  if (covering.length === 0) {
    lines.push(`Nothing in ${folder} covers ${place.latitude}°, ${place.longitude}°.`);
  } else {
    lines.push(`${covering.length} of ${looked.length} rasters cover ${place.latitude}°, ${place.longitude}°:`);
    for (const hit of covering) lines.push(`  ${hit.name} — ${renderBox(hit.box)}`);

    const pairs: string[] = [];
    for (let i = 0; i < covering.length; i += 1) {
      for (let j = i + 1; j < covering.length; j += 1) {
        if (boxesMeet(covering[i]!.box, covering[j]!.box)) {
          pairs.push(`  ${covering[i]!.name} and ${covering[j]!.name}`);
        }
      }
    }
    if (pairs.length > 0) {
      lines.push("", "Overlapping each other:", ...pairs);
    }
  }

  if (unplaced > 0) {
    lines.push(
      "",
      `${unplaced} raster${unplaced === 1 ? "" : "s"} could not be placed on the earth — no ` +
        `georeferencing, or a coordinate system this does not read. They are not counted either way.`,
    );
  }
  if (tooMany) {
    lines.push("", `Only the first ${MOST_FILES} of ${entries.length} rasters were opened.`);
  }
  return lines.join("\n");
}
