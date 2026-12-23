import { largestOf } from "./extent.js";
export type ResourcePreviewTarget = string | { artifactId: string };
export interface ResourcePreview {
  schema_version: "1.0.0";
  source: { path: string; bytes: number; modified_at: string };
  preview: DocumentPreview | GeometryPreview | RasterPreview | ScientificPreview;
  limits: string[];
}
export interface DocumentPreview {
  kind: "document"; format: "docx" | "pptx" | "pdf";
  sections: { label: string; text: string; images: { media_type: string; data_url: string }[] }[];
}
export interface GeometryPreview {
  kind: "geometry"; format: string; positions: number[]; triangles: number[]; lines: number[];
  colors: number[] | null; coordinate_system: string | null; original_count: number; shown_count: number;
}
export interface RasterPreview {
  kind: "raster"; format: string; width: number; height: number; source_width: number; source_height: number;
  bands: number; band: number; values: (number | null)[]; wavelength: string | null;
}
/**
 * What a file's own header states, read by the daemon: SEG-Y and Seismic Unix so far. A paragraph in
 * the format's terms and the named values it was written from; the traces themselves are not read.
 */
export interface ScientificPreview {
  kind: "scientific"; format: string; text: string; facts: Record<string, string | number>;
  /**
   * Pictures of the data itself -- a section from the traces, a slice of a grid, a map, a waveform --
   * drawn by a format adapter. Absent where only a header was read.
   */
  images?: { media_type: "image/png"; data_url: string; caption: string }[];
  /** Which adapter drew them; a `taught` one was written in this workspace and approved by its person. */
  adapter?: { id: string; origin: "shipped" | "taught"; version: number };
}
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid resource preview.");
  return value as Record<string, unknown>;
};
const string = (value: unknown, max = 10000): string => {
  if (typeof value !== "string" || value.length > max) throw new Error("Invalid preview text."); return value;
};
const integer = (value: unknown, min: number, max: number): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) throw new Error("Invalid preview dimensions."); return value;
};
const numbers = (value: unknown, max: number, nullable = false): (number | null)[] => {
  if (!Array.isArray(value) || value.length > max || value.some(n => !(nullable && n === null) && (typeof n !== "number" || !Number.isFinite(n)))) throw new Error("Invalid preview samples.");
  return value as (number | null)[];
};
export function readResourcePreview(value: unknown): ResourcePreview {
  const row = object(value), source = object(row["source"]), raw = object(row["preview"]);
  if (row["schema_version"] !== "1.0.0") throw new Error("This preview needs a newer Imbra client.");
  const base = { schema_version: "1.0.0" as const, source: { path: string(source["path"]), bytes: integer(source["bytes"], 0, Number.MAX_SAFE_INTEGER), modified_at: string(source["modified_at"]) },
    limits: Array.isArray(row["limits"]) ? row["limits"].slice(0, 30).map(v => string(v)) : [] };
  if (raw["kind"] === "document") {
    if (!["docx", "pptx", "pdf"].includes(String(raw["format"])) || !Array.isArray(raw["sections"]) || raw["sections"].length > 500) throw new Error("Invalid document preview.");
    let imageBytes = 0, textLength = 0;
    const sections = raw["sections"].map(value => {
      const section = object(value), text = string(section["text"], 2_000_000); textLength += text.length;
      if (!Array.isArray(section["images"]) || section["images"].length > 100) throw new Error("Invalid preview figures.");
      const images = section["images"].map(value => {
        const image = object(value), media_type = string(image["media_type"]), data_url = string(image["data_url"], 12_000_000);
        if (!/^image\/(png|jpeg|webp|gif)$/.test(media_type) || !data_url.startsWith(`data:${media_type};base64,`)) throw new Error("Unsupported preview figure.");
        imageBytes += data_url.length; return { media_type, data_url };
      });
      return { label: string(section["label"]), text, images };
    });
    if (imageBytes > 32_000_000 || textLength > 4_000_000) throw new Error("Document preview is too large.");
    return { ...base, preview: { kind: "document", format: raw["format"] as DocumentPreview["format"], sections } };
  }
  if (raw["kind"] === "geometry") {
    const positions = numbers(raw["positions"], 1_500_000) as number[];
    if (positions.length % 3) throw new Error("Invalid preview coordinates.");
    const indices = (value: unknown, stride: number): number[] => {
      const list = numbers(value, 1_500_000) as number[];
      if (list.length % stride || list.some(i => !Number.isSafeInteger(i) || i < 0 || i >= positions.length / 3)) throw new Error("Invalid preview geometry indices."); return list;
    };
    const colors = raw["colors"] === null ? null : numbers(raw["colors"], positions.length) as number[];
    if (colors && (colors.length !== positions.length || colors.some(v => v < 0 || v > 1))) throw new Error("Invalid preview colors.");
    return { ...base, preview: { kind: "geometry", format: string(raw["format"]), positions,
      triangles: indices(raw["triangles"], 3), lines: indices(raw["lines"], 2), colors,
      coordinate_system: raw["coordinate_system"] === null ? null : string(raw["coordinate_system"]),
      original_count: integer(raw["original_count"], 0, Number.MAX_SAFE_INTEGER), shown_count: integer(raw["shown_count"], 0, positions.length / 3) } };
  }
  if (raw["kind"] === "raster") {
    const width = integer(raw["width"], 1, 2048), height = integer(raw["height"], 1, 2048), values = numbers(raw["values"], 4_194_304, true);
    if (values.length !== width * height) throw new Error("Preview raster dimensions do not match its samples.");
    const bands = integer(raw["bands"], 1, 100000);
    return { ...base, preview: { kind: "raster", format: string(raw["format"]), width, height, values, bands,
      band: integer(raw["band"], 0, bands - 1), source_width: integer(raw["source_width"], 1, Number.MAX_SAFE_INTEGER), source_height: integer(raw["source_height"], 1, Number.MAX_SAFE_INTEGER),
      wavelength: raw["wavelength"] === null ? null : string(raw["wavelength"]) } };
  }
  if (raw["kind"] === "scientific") {
    const facts = object(raw["facts"]), entries = Object.entries(facts);
    if (entries.length > 200 || entries.some(([key, value]) => key.length > 80 || !(typeof value === "number" ? Number.isFinite(value) : typeof value === "string" && value.length <= 2000))) throw new Error("Invalid preview facts.");
    let imageBytes = 0;
    const images = raw["images"] === undefined ? undefined : (() => {
      if (!Array.isArray(raw["images"]) || raw["images"].length > 6) throw new Error("Invalid preview pictures.");
      return raw["images"].map(value => {
        const image = object(value), data_url = string(image["data_url"], 12_000_000);
        if (image["media_type"] !== "image/png" || !data_url.startsWith("data:image/png;base64,")) throw new Error("Unsupported preview picture.");
        imageBytes += data_url.length;
        return { media_type: "image/png" as const, data_url, caption: typeof image["caption"] === "string" ? image["caption"].slice(0, 300) : "" };
      });
    })();
    if (imageBytes > 24_000_000) throw new Error("Preview pictures are too large.");
    const adapterRaw = raw["adapter"] === undefined ? undefined : object(raw["adapter"]);
    const adapter = adapterRaw && (adapterRaw["origin"] === "shipped" || adapterRaw["origin"] === "taught")
      ? { id: string(adapterRaw["id"], 48), origin: adapterRaw["origin"] as "shipped" | "taught", version: integer(adapterRaw["version"], 1, 100_000) }
      : undefined;
    return { ...base, preview: { kind: "scientific", format: string(raw["format"], 120), text: string(raw["text"], 200_000),
      facts: facts as Record<string, string | number>, ...(images ? { images } : {}), ...(adapter ? { adapter } : {}) } };
  }
  throw new Error("This resource preview format is not supported.");
}

/** Display camera only; the source coordinates are retained unchanged. */
export function geometryCamera(positions: readonly number[], yaw: number, pitch: number): number[] {
  if (!positions.length) return [];
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) { const axis = i % 3; low[axis] = Math.min(low[axis]!, positions[i]!); high[axis] = Math.max(high[axis]!, positions[i]!); }
  const center = low.map((v, i) => (v + high[i]!) / 2), extent = largestOf(high.map((v, i) => v - low[i]!)) || 1;
  const out: number[] = [], cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  for (let i = 0; i < positions.length; i += 3) {
    const x = (positions[i]! - center[0]!) / extent, y = (positions[i + 1]! - center[1]!) / extent, z = (positions[i + 2]! - center[2]!) / extent;
    const a = cy * x + sy * z, b = -sy * x + cy * z;
    out.push(a, cp * y - sp * b, sp * y + cp * b);
  }
  return out;
}
