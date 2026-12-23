import { readFile, writeFile, mkdir, appendFile, open as openFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { GroundNote } from "./index-directory.js";
import { openEarthTile, type EarthTile } from "./earth-embedding.js";
import { boxesMeet } from "./projection.js";
import { fitBinding, pairsFromMap, whyNotBound, MIN_PAIRS, type Binding, type Pair } from "./cross-modal-bind.js";
import { toGeoJSON, type Digitization } from "./map-digitize.js";

export const MEASUREMENT_BANDS = 8;

export interface StoredGround extends GroundNote {
  at: string;
}

export async function rememberGround(path: string, note: GroundNote): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, `${JSON.stringify({ ...note, at: new Date().toISOString() })}\n`, "utf8");
}

export function featuresFileName(sheetPath: string): string {
  const flat = sheetPath.replace(/^\/+/, "").replace(/[^A-Za-z0-9._-]+/g, "-");
  return `${flat.replace(/\.[^.]+$/, "")}.geojson`;
}

export async function writeFeatures(directory: string, note: GroundNote): Promise<string | null> {
  if (!note.features || note.features.length === 0) return null;
  const path = join(directory, featuresFileName(note.path));
  try {
    await mkdir(directory, { recursive: true });
    await writeFile(
      path,
      toGeoJSON(
        {
          features: note.features,
          crs: note.crs,
          pixelSize: note.pixelSize ?? { x: 1, y: 1 },
          limits: "",
        },
        note.path,
      ),
      "utf8",
    );
    return path;
  } catch {

    return null;
  }
}

export async function knownGround(path: string): Promise<StoredGround[]> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return [];
  }
  const byPath = new Map<string, StoredGround>();
  for (const line of raw.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const held = JSON.parse(line) as StoredGround;
      if (typeof held.path === "string" && held.path !== "") byPath.set(held.path, held);
    } catch {

    }
  }
  return [...byPath.values()];
}

export async function syncFeatures(directory: string, ground: readonly StoredGround[]): Promise<number> {
  let wrote = 0;
  for (const note of ground) {
    if (!note.features || note.features.length === 0) continue;
    const path = join(directory, featuresFileName(note.path));
    try {
      await stat(path);
      continue;
    } catch {

    }
    if (await writeFeatures(directory, note)) wrote += 1;
  }
  return wrote;
}

export interface Overlap {
  sheet: StoredGround;
  tile: StoredGround;

  names: number;
}

export function overlaps(ground: readonly StoredGround[]): Overlap[] {
  const sheets = ground.filter((g) => (g.features?.length ?? 0) > 0);

  const tiles = ground.filter((g) => g.where !== null && (g.bands ?? 0) >= MEASUREMENT_BANDS);
  const out: Overlap[] = [];
  for (const sheet of sheets) {
    for (const tile of tiles) {
      if (sheet.path === tile.path) continue;

      if (sheet.where !== null && tile.where !== null && !boxesMeet(sheet.where, tile.where)) continue;
      out.push({ sheet, tile, names: sheet.features?.length ?? 0 });
    }
  }

  return out.sort((a, b) => b.names - a.names);
}

async function readerFor(path: string): Promise<{ readAt: (o: number, l: number) => Promise<Buffer>; size: number; close: () => Promise<void> }> {
  const handle = await openFile(path, "r");
  const size = (await stat(path)).size;
  return {
    size,
    readAt: async (offset: number, length: number) => {
      const buf = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buf, 0, length, offset);
      return buf.subarray(0, bytesRead);
    },
    close: () => handle.close(),
  };
}

export interface FitOutcome {
  ok: boolean;

  pairs: number;
  because: string;
  binding?: Binding;

  from?: { sheet: string; tile: string };
}

export async function fitGroundBinding(
  ground: readonly StoredGround[],
  embedText: (texts: readonly string[]) => Promise<Float32Array[]>,
  options: { least?: number; now?: () => Date } = {},
): Promise<FitOutcome> {
  const found = overlaps(ground);
  if (found.length === 0) {
    const sheets = ground.filter((g) => (g.features?.length ?? 0) > 0).length;
    const tiles = ground.filter((g) => g.where !== null && (g.bands ?? 0) >= MEASUREMENT_BANDS).length;
    return {
      ok: false,
      pairs: 0,
      because:
        sheets === 0 && tiles === 0
          ? "Nothing georeferenced has been read into this workspace. A pair is one place: the " +
            "measurement at a pixel, and the words printed at that pixel on a map of the same ground."
          : sheets === 0
            ? `${tiles} measurement tile${tiles === 1 ? "" : "s"} and no map sheet with legible names. ` +
              "The names are where the words in a pair come from; a tile on its own gives none."
            : `${sheets} map sheet${sheets === 1 ? "" : "s"} with names and no measurement tile over the ` +
              `same ground. A tile needs ${MEASUREMENT_BANDS} bands or more to be a measurement rather ` +
              "than a picture of one.",
    };
  }

  const pairs: Pair[] = [];
  let from: { sheet: string; tile: string } | undefined;
  for (const overlap of found) {
    let reader: Awaited<ReturnType<typeof readerFor>> | null = null;
    try {
      reader = await readerFor(overlap.tile.path);
      const tile: EarthTile | null = await openEarthTile(overlap.tile.path, reader.readAt, reader.size);
      if (tile === null) continue;
      const digitization: Digitization = {
        features: overlap.sheet.features ?? [],
        crs: overlap.sheet.crs,
        pixelSize: overlap.sheet.pixelSize ?? { x: 1, y: 1 },
        limits: "",
      };
      const got = await pairsFromMap(tile, reader.readAt, digitization, embedText, {
        ...(options.least !== undefined ? { least: options.least } : {}),

        sheet: {
          ...(overlap.sheet.zone !== undefined ? { zone: overlap.sheet.zone } : {}),
          ...(overlap.sheet.projection ? { projection: overlap.sheet.projection } : {}),
        },
      });
      if (got.length > 0 && from === undefined) from = { sheet: overlap.sheet.path, tile: overlap.tile.path };
      pairs.push(...got);
    } catch {

    } finally {
      await reader?.close().catch(() => undefined);
    }
  }

  const short = whyNotBound(pairs.length);
  if (short !== null) return { ok: false, pairs: pairs.length, because: short };

  const fitted = fitBinding(pairs, {
    from: "measured ground",
    to: "words",
    ...(options.now ? { now: options.now } : {}),
  });
  if (!fitted.ok) return { ok: false, pairs: pairs.length, because: fitted.because };
  return {
    ok: true,
    pairs: pairs.length,
    because: fitted.binding.quality.verdict,
    binding: fitted.binding,
    ...(from ? { from } : {}),
  };
}

interface StoredBinding extends Omit<Binding, "weights"> {
  weights: number[];
  from_files?: { sheet: string; tile: string };
}

export async function saveBinding(path: string, binding: Binding, from?: { sheet: string; tile: string }): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const held: StoredBinding = { ...binding, weights: [...binding.weights], ...(from ? { from_files: from } : {}) };

  const staging = `${path}.writing`;
  await writeFile(staging, JSON.stringify(held), "utf8");
  const { rename } = await import("node:fs/promises");
  await rename(staging, path);
}

export async function loadBinding(path: string): Promise<(Binding & { fromFiles?: { sheet: string; tile: string } }) | null> {
  try {
    const held = JSON.parse(await readFile(path, "utf8")) as StoredBinding;
    if (!Array.isArray(held.weights) || held.weights.length === 0) return null;
    if (held.weights.length !== held.sourceDimensions * held.targetDimensions) return null;
    return {
      ...held,
      weights: Float32Array.from(held.weights),
      ...(held.from_files ? { fromFiles: held.from_files } : {}),
    };
  } catch {

    return null;
  }
}

export function groundState(
  binding: Binding | null,
  ground: readonly StoredGround[],
  canEmbed: boolean,
): { available: boolean; by: string; missing: string | null } {
  if (!canEmbed) {
    return {
      available: false,
      by: "nothing on this machine",
      missing:
        "Pull an embedding model. Pairs then come from a georeferenced sheet whose place names can be " +
        `read: one pair per name, and about ${MIN_PAIRS} before a map is worth fitting.`,
    };
  }
  if (binding !== null) {
    const q = binding.quality;
    return {
      available: true,
      by:
        `a map fitted here on ${binding.fittedOn} pairs, ranking the right patch first ` +
        `${Math.round(q.recallAt1 * 100)}% of the time against ${Math.round(q.chance * 100)}% by chance`,
      missing: null,
    };
  }
  const found = overlaps(ground);
  const possible = found.reduce((n, o) => n + o.names, 0);
  return {

    available: false,
    by: "nothing fitted here yet",
    missing:
      found.length > 0
        ? `${possible} legible name${possible === 1 ? "" : "s"} sit on a sheet over ground a measurement ` +
          `tile covers${possible >= MIN_PAIRS ? ", which is enough to fit a map" : `, against the ${MIN_PAIRS} needed`}.`
        : (whyNotBound(0) ?? ""),
  };
}
