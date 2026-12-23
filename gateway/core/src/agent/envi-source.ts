import { createHash } from "node:crypto";
import { basename, dirname, extname, relative, resolve } from "node:path";
import { previewResource, ResourcePreviewError } from "../gateway/resource-preview.js";

export const ENVI_EXTENSIONS = new Set([".hdr", ".bin", ".bip", ".bil", ".bsq", ".img", ".dat"]);

export async function describeEnviSource(path: string, expectedHash: string) {
  const parent = dirname(resolve(path));
  const read = await previewResource({ cwd: parent, path, includeSourceHashes: true });
  if (read.preview.kind !== "raster" || read.preview.format !== "ENVI") throw new ResourcePreviewError("unsupported", "This source is not an ENVI raster with a readable companion header.");
  const files = read.source.files!;
  const primary = files.find(file => file.path === read.source.path);
  if (!primary || primary.sha256 !== expectedHash) throw new ResourcePreviewError("invalid_data", "The source changed while indexing. Retry with stable source bytes.");
  const sources = files.map(file => ({ filename: relative(parent, file.path), bytes: file.bytes, sha256: file.sha256,
    role: extname(file.path).toLowerCase() === ".hdr" ? "header" : "raster" })).sort((a, b) => a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0);
  const role = extname(path).toLowerCase() === ".hdr" ? "header" : "raster";
  const bundleHash = createHash("sha256").update(JSON.stringify({ primary: basename(path), sources })).digest("hex");
  const raster = read.preview;
  const limits = "Source structure only. Preview samples validate a bounded portion; numerical pixels are not indexed as text. Spectral calibration, material identity, SAR phase interpretation and scientific validity have not been established.";
  return { bundleHash, text: `${basename(path)} is an ENVI ${role} source for a ${raster.source_width} by ${raster.source_height} raster with ${raster.bands} bands.`, limits,
    facts: { format: "ENVI", source_role: role, width: raster.source_width, height: raster.source_height, bands: raster.bands, source_files: sources,
      source_content_hash: expectedHash, raw_values_indexed: false, scientific_properties_established: false } };
}
