export interface MeshGeometry {
  kind: "geometry";
  format: string;
  positions: number[];
  triangles: number[];
  lines: number[];
  colors: number[] | null;
  coordinate_system: string | null;
  original_count: number;
  shown_count: number;
}
export const MESH_EXTENSIONS: ReadonlySet<string> = new Set([".obj", ".stl", ".ply"]);
export const MESH_FILE_LIMIT = 24 * 1024 * 1024;
const VERTEX_LIMIT = 50_000;
const FACE_LIMIT = 100_000;
export class MeshFormatError extends Error {
  constructor(public readonly code: "unsupported" | "too_large" | "invalid_data", message: string) { super(message); this.name = "MeshFormatError"; }
}
function fail(code: MeshFormatError["code"], message: string): never { throw new MeshFormatError(code, message); }
const finite = (x: number): number => Number.isFinite(x) ? x : fail("invalid_data", "The resource contains non-finite coordinates.");
function geometry(format: string, positions: number[], triangles: number[], lines: number[] = [], original = positions.length / 3, coordinate_system: string | null = null): MeshGeometry {
  if (!positions.length) fail("invalid_data", "No displayable coordinates were found.");
  positions.forEach(finite);
  return { kind: "geometry", format, positions, triangles, lines, colors: null, coordinate_system, original_count: original, shown_count: positions.length / 3 };
}

export function decodeMeshGeometry(bytes: Buffer, extension: string): { geometry: MeshGeometry; limits: string[] } {
  if (bytes.length > MESH_FILE_LIMIT) fail("too_large", "This format needs a file smaller than 24 MiB for preview.");
  const limits: string[] = [];
  const format = extension.toLowerCase();
  const result = format === ".obj" ? objPreview(bytes.toString("utf8"), limits)
    : format === ".stl" ? stlPreview(bytes, limits)
    : format === ".ply" ? plyPreview(bytes, limits)
    : fail("unsupported", "A prepared visual preview is not available for this format.");
  return { geometry: result, limits };
}

export function describeMesh(bytes: Buffer, extension: string) {
  const decoded = decodeMeshGeometry(bytes, extension), mesh = decoded.geometry;
  const minimum = [Infinity, Infinity, Infinity], maximum = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i++) {
    const axis = i % 3, value = mesh.positions[i]!;
    minimum[axis] = Math.min(minimum[axis]!, value);
    maximum[axis] = Math.max(maximum[axis]!, value);
  }
  const limits = [...decoded.limits,
    "Counts and bounds describe decoded coordinate records; repeated coordinates are not deduplicated. Polygon faces may be triangulated for display.",
    "Units and coordinate frame are unspecified. Materials, topology quality, object identity and scientific properties have not been established.",
    "Raw vertices and faces are retained in the source file, not copied into searchable text. Access to that file depends on the source remaining available."];
  const facts = {
    geometry_kind: mesh.triangles.length ? "mesh" : mesh.lines.length ? "line_geometry" : "point_geometry",
    coordinate_records: mesh.positions.length / 3,
    preview_triangles: mesh.triangles.length / 3,
    line_segments: mesh.lines.length / 2,
    source_bytes: bytes.length,
    coordinate_bounds: { minimum, maximum },
    bounds_basis: "decoded_source_coordinates",
    coordinate_units: null,
    coordinate_frame: null,
    raw_geometry_indexed: false,
    scientific_properties_established: false,
  };
  const text = `${mesh.format} geometry with ${facts.coordinate_records} coordinate records, ${facts.preview_triangles} display triangles and ${facts.line_segments} line segments. ` +
    `Coordinate bounds: minimum (${minimum.join(", ")}); maximum (${maximum.join(", ")}).`;
  return { format: mesh.format, text, facts, limits };
}

function objPreview(text: string, limits: string[]): MeshGeometry {
  const positions: number[] = [], triangles: number[] = [], lines: number[] = [];
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/); const tag = parts.shift();
    if (tag === "v") {
      if (positions.length / 3 >= VERTEX_LIMIT) fail("too_large", "The mesh has more than 50,000 vertices. Prepare a decimated mesh.");
      if (parts.length < 3) fail("invalid_data", "The mesh has an incomplete vertex.");
      positions.push(...parts.slice(0, 3).map(x => finite(Number(x))));
    } else if (tag === "f" || tag === "l") {
      const count = positions.length / 3;
      const indices = parts.map(p => { const token = p.split("/")[0]!; if (!/^-?\d+$/.test(token)) fail("invalid_data", "The mesh has an invalid index."); const n = Number(token); const i = n < 0 ? count + n : n - 1; if (i < 0 || i >= count) fail("invalid_data", "The mesh refers to a missing vertex."); return i; });
      if (tag === "f") { for (let i = 1; i + 1 < indices.length; i++) triangles.push(indices[0]!, indices[i]!, indices[i + 1]!); }
      else { for (let i = 1; i < indices.length; i++) lines.push(indices[i - 1]!, indices[i]!); }
      if (triangles.length > FACE_LIMIT * 3 || lines.length > FACE_LIMIT * 2) fail("too_large", "The mesh has too many faces for this preview.");
    }
  }
  limits.push("Source geometry; materials and textures are not included.");
  return geometry("OBJ", positions, triangles, lines);
}
function stlPreview(bytes: Buffer, limits: string[]): MeshGeometry {
  const positions: number[] = [], triangles: number[] = [];
  const count = bytes.length >= 84 ? bytes.readUInt32LE(80) : 0;
  if (count > 0 && 84 + count * 50 === bytes.length) {
    if (count * 3 > VERTEX_LIMIT) fail("too_large", "The STL mesh needs decimation for preview.");
    for (let i = 0; i < count; i++) for (let v = 0; v < 3; v++) { const at = 84 + i * 50 + 12 + v * 12; triangles.push(positions.length / 3); positions.push(bytes.readFloatLE(at), bytes.readFloatLE(at + 4), bytes.readFloatLE(at + 8)); }
  } else {
    const text = bytes.toString("utf8");
    if (!/^\s*solid\b/.test(text)) fail("invalid_data", "The STL file is truncated or invalid.");
    for (const m of text.matchAll(/\bvertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) { triangles.push(positions.length / 3); positions.push(Number(m[1]), Number(m[2]), Number(m[3])); if (triangles.length > VERTEX_LIMIT) fail("too_large", "The STL mesh needs decimation for preview."); }
    if (triangles.length % 3) fail("invalid_data", "The STL file has an incomplete triangle.");
  }
  limits.push("Source geometry; STL does not record coordinate units.");
  return geometry("STL", positions, triangles);
}
function plyPreview(bytes: Buffer, limits: string[]): MeshGeometry {
  const boundary = bytes.indexOf("end_header");
  if (boundary < 0 || boundary > 64 * 1024) fail("invalid_data", "The PLY header is unavailable.");
  const end = bytes.indexOf(10, boundary); if (end < 0) fail("invalid_data", "The PLY header is incomplete.");
  const header = bytes.toString("ascii", 0, end);
  if (!/^ply\r?\nformat ascii 1\.0\b/.test(header)) fail("unsupported", "This preview supports ASCII PLY. Export a mesh as OBJ or ASCII PLY.");
  type Property = { name: string; list: boolean };
  const elements: Array<{ name: string; count: number; properties: Property[] }> = [];
  for (const line of header.split(/\r?\n/).slice(2)) {
    const fields = line.trim().split(/\s+/);
    if (fields[0] === "element") {
      const count = Number(fields[2]);
      if (fields.length !== 3 || !Number.isSafeInteger(count) || count < 0 || count > FACE_LIMIT || elements.some(e => e.name === fields[1])) fail("invalid_data", "The PLY element declaration is invalid.");
      elements.push({ name: fields[1]!, count, properties: [] });
    } else if (fields[0] === "property") {
      const element = elements.at(-1), list = fields[1] === "list";
      if (!element || fields.length !== (list ? 5 : 3)) fail("invalid_data", "The PLY property declaration is invalid.");
      const name = fields.at(-1)!;
      if (element.properties.some(p => p.name === name)) fail("invalid_data", "The PLY property name is repeated.");
      element.properties.push({ name, list });
    }
  }
  const vertices = elements.find(e => e.name === "vertex");
  const n = vertices?.count ?? 0;
  if (!Number.isSafeInteger(n) || n < 1 || n > VERTEX_LIMIT) fail("too_large", "The PLY mesh must have between 1 and 50,000 vertices.");
  if (["x", "y", "z"].some(name => !vertices!.properties.some(p => p.name === name && !p.list))) fail("invalid_data", "The PLY file has no scalar xyz vertex properties.");
  const rows = bytes.toString("utf8", end + 1).trim().split(/\r?\n/);
  if (rows.length !== elements.reduce((count, e) => count + e.count, 0)) fail("invalid_data", "The PLY element records do not match the declared counts.");
  const positions: number[] = [], triangles: number[] = [];
  let rowIndex = 0;
  for (const element of elements) for (let i = 0; i < element.count; i++) {
    const row = rows[rowIndex++]!.trim().split(/\s+/).map(Number), values = new Map<string, number[]>();
    let cursor = 0;
    for (const property of element.properties) {
      const count = property.list ? row[cursor++]! : 1;
      if (!Number.isSafeInteger(count) || count < 0 || count > VERTEX_LIMIT || cursor + count > row.length) fail("invalid_data", "The PLY property record is truncated or invalid.");
      values.set(property.name, row.slice(cursor, cursor + count)); cursor += count;
    }
    if (cursor !== row.length || row.some(v => !Number.isFinite(v))) fail("invalid_data", "The PLY property record is invalid.");
    if (element.name === "vertex") positions.push(...["x", "y", "z"].map(name => values.get(name)![0]!));
    if (element.name === "face") {
      const ids = values.get("vertex_indices") ?? values.get("vertex_index");
      if (!ids || ids.length < 3 || ids.some(id => !Number.isInteger(id) || id < 0 || id >= n)) fail("invalid_data", "The PLY face refers to an invalid vertex list.");
      for (let j = 1; j + 1 < ids.length; j++) triangles.push(ids[0]!, ids[j]!, ids[j + 1]!);
      if (triangles.length > FACE_LIMIT * 3) fail("too_large", "The PLY mesh has too many triangles.");
    }
  }
  limits.push("Source geometry; additional vertex attributes are not shown.");
  return geometry("PLY", positions, triangles);
}
