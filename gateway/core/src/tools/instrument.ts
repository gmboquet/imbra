import { open, stat } from "node:fs/promises";
import { relative } from "node:path";
import { HEADER_BYTES, readScientificFile, scientificExtensions } from "../agent/scientific-formats.js";
import { resolveReadablePath } from "./fs.js";
import type { Tool } from "./types.js";
import { err, ok } from "./types.js";

function completeness(declared: unknown, actual: number): string | null {
  if (typeof declared !== "number" || !Number.isFinite(declared) || declared <= 0) return null;
  if (declared === actual) return `Complete: it states ${declared} bytes and ${actual} are here.`;
  if (actual < declared) {
    const missing = declared - actual;
    return (
      `Truncated: it states ${declared} bytes and only ${actual} are here, ${missing} short. ` +
      `Anything read past the header would be a guess, and a reader that decoded it would be decoding ` +
      `whatever the transfer stopped on.`
    );
  }
  return `Longer than it says: it states ${declared} bytes and ${actual} are here, ${actual - declared} more.`;
}

function describe(
  where: string,
  surface: NonNullable<Awaited<ReturnType<typeof readScientificFile>>>,
  bytesOnDisk: number,
): string {
  const facts = Object.entries(surface.facts)
    .map(([name, value]) => `  ${name}: ${String(value)}`)
    .join("\n");
  const whole = completeness(surface.facts["declared_bytes"], bytesOnDisk);
  return [
    `${where} — ${surface.format} (${surface.kind})`,
    "",
    surface.text,
    "",
    facts ? `What the header states:\n${facts}` : "The header states nothing further.",
    ...(whole ? ["", whole] : []),
    "",
    `What was not read: ${surface.limits}`,
  ].join("\n");
}

export const readInstrumentTool: Tool = {
  name: "read_instrument",
  deterministic: true,
  description:
    "Read the header of a scientific instrument file and report what it says about itself: seismic " +
    "(SEG-Y, Seismic Unix), sonar (XTF), radar and imagery (NITF, including SAR), rasters (GeoTIFF, " +
    "satellite embedding tiles), weather and ocean grids (GRIB, NetCDF), and lidar (LAS/LAZ). " +
    "Identified by content rather than by extension, so a survey under an unregistered name is still " +
    "read. No samples, pixels or points are decoded — this is the file describing itself, and what was " +
    "not looked at is reported alongside what was.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "File path (absolute or relative to cwd), or the id of a knowledge item from search_knowledge, which opens the file it was read from." },
    },
    required: ["path"],
  },
  async run(input, ctx) {
    const asked = typeof input["path"] === "string" ? input["path"].trim() : "";
    if (!asked) return err("Missing required parameter: path");
    let path: string;
    try {
      path = await resolveReadablePath(ctx.cwd, asked, ctx);
    } catch (e) {
      return err((e as Error).message);
    }

    const shown = ((): string => {
      const rel = relative(ctx.cwd, path);
      return rel === "" || rel.startsWith("..") ? asked : rel;
    })();
    try {
      const info = await stat(path);
      if (!info.isFile()) return err(`${asked} is not a file.`);

      const handle = await open(path, "r");
      try {
        const surface = await readScientificFile(path, async (offset, length) => {
          const buffer = Buffer.alloc(Math.min(length, 8 * 1024 * 1024));
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
          return buffer.subarray(0, bytesRead);
        });
        if (!surface) {

          const known = [...scientificExtensions()].sort().join(" ");
          return ok(
            `${shown} is not a file any instrument reader here claims. ` +
              `Nothing was decoded from it; that is what was found, not a failure to look. The first ` +
              `${HEADER_BYTES} bytes were examined. Formats read here: ${known}. For text or source, use \`read\`.`,
          );
        }
        return ok(describe(shown, surface, info.size));
      } finally {
        await handle.close().catch(() => {});
      }
    } catch (e) {
      return err(`Could not read ${asked}: ${(e as Error).message}`);
    }
  },
};
