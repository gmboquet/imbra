export type Marker = { state: "not-done" | "not-found" | "empty"; why: string };

const marker = (state: Marker["state"], why: string): Marker => ({ state, why });

export interface StudyArea {
  label: string | null;
  bbox: [number, number, number, number] | null;
  crs: string | null;
}

export interface CaseRecord {
  caseID: string;
  question?: string | Marker;
  studyArea?: StudyArea | Marker;
  evidenceRevision?: string[] | Marker;
  execution?: string | Marker;
  scenario?: { scenarioID: string; label: string } | Marker;
  scenarios?: { scenarioID: string; label: string }[];

  outputs?: string[] | Marker;
  permittedOperations?: string[] | Marker;
  prerequisites?: string[] | Marker;
}

const NO_PROBLEM = "(no problem has been submitted to this daemon yet)";

interface Placed { west: number; south: number; east: number; north: number; crs: string | null }

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

function placeOf(payload: unknown): Placed | null {
  if (typeof payload !== "object" || payload === null) return null;
  const p = payload as Record<string, unknown>;
  const west = num(p["west"]); const south = num(p["south"]);
  const east = num(p["east"]); const north = num(p["north"]);

  if (west === null || south === null || east === null || north === null) return null;
  return { west, south, east, north, crs: typeof p["crs"] === "string" ? p["crs"] : null };
}

export function studyAreaOf(
  evidence: readonly { payload?: unknown }[],
): StudyArea | Marker | undefined {
  const placed = evidence.map((item) => placeOf(item.payload)).filter((p): p is Placed => p !== null);
  if (placed.length === 0) {
    return evidence.length === 0
      ? undefined
      : marker("not-found", `none of the ${evidence.length} evidence items in scope carries an extent`);
  }
  const systems = [...new Set(placed.map((p) => p.crs).filter((c): c is string => c !== null))].sort();
  const across = systems.length === 0
    ? ", georeferenced in an unnamed system"
    : systems.length === 1
      ? `, georeferenced in ${systems[0]}`
      : ` across ${systems.length} coordinate systems (${systems.join(", ")})`;
  return {

    label: `the extent of ${placed.length} georeferenced evidence item${placed.length === 1 ? "" : "s"}${across}`,
    bbox: [
      Math.min(...placed.map((p) => p.west)),
      Math.min(...placed.map((p) => p.south)),
      Math.max(...placed.map((p) => p.east)),
      Math.max(...placed.map((p) => p.north)),
    ],

    crs: "EPSG:4326",
  };
}

export function sourceSystemsOf(evidence: readonly { payload?: unknown }[]): string[] {
  return [...new Set(evidence.map((i) => placeOf(i.payload)?.crs).filter((c): c is string => !!c))].sort();
}

export interface CaseInput {
  problemId: string;

  allowedEffects?: readonly string[] | null;

  objective: string | null;
  evidence: readonly { payload?: unknown }[];

  snapshot: { id: string | null; at: string | null };

  execution: { phase: string } | null;
}

export function caseFrom(input: CaseInput): CaseRecord {
  const asked = input.objective !== null && input.objective.trim() !== "" && input.objective !== NO_PROBLEM
    ? input.objective.trim()
    : null;
  const area = studyAreaOf(input.evidence);

  return {
    caseID: input.problemId,
    ...(asked === null ? {} : { question: asked }),
    ...(area === undefined ? {} : { studyArea: area }),
    ...(input.snapshot.id === null ? {} : {

      evidenceRevision: [
        input.snapshot.at === null
          ? `snapshot ${input.snapshot.id}`
          : `snapshot ${input.snapshot.id} as of ${input.snapshot.at}`,
      ],
    }),
    ...(input.execution === null ? {} : { execution: input.execution.phase }),

    ...(input.allowedEffects === undefined || input.allowedEffects === null
      ? {}
      : {
          permittedOperations: input.allowedEffects.length === 0
            ? marker("empty", "this session's authority permits no operations at all")
            : [...input.allowedEffects],
        }),

  };
}
