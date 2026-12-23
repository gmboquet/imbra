import type { KnowledgeItem, ResearchRun } from "./research-run.js";
import { spanOf } from "./extent.js";

/**
 * The knowledge store as a graph, laid out the same way every time.
 *
 * The store is content-addressed and immutable, and a list makes it look like neither. What a list
 * cannot show at all is the shape: which findings a conclusion rests on, which were written from the
 * same work, and — the one that matters — which numbers went *into* the store and came back out as
 * citations.
 *
 * That last one is why this exists. A number the model computed itself, stored, and then cited back
 * reads as sourced, because the store's authority has quietly replaced the number's provenance. As a
 * graph it is a **cycle**: a call writes an item, a later call reads it, and the answer cites the
 * result. Drawn as two unrelated nodes it is invisible; drawn as a loop it is unmistakable. The
 * reference run does this ten times.
 *
 * **The layout is deterministic and that is a requirement, not an optimisation.** Two people looking
 * at the same run must see the same graph, or they cannot talk about it — "the node at the top left"
 * has to mean something. So the force simulation is seeded from the run's own ids, run for a fixed
 * number of steps, and frozen. Nothing here reads `Math.random`, and re-running it is an explicit
 * action rather than something a resize does.
 */

/* ------------------------------------------------------------------------------------- the nodes */

export interface GraphNode {
  itemID: string;
  shortID: string;
  /**
   * The last path segment of the schema uri: `impoundment`, `validation`, `hazard_judgment`.
   *
   * A label, not an identity. The short id sits beside it on every node because this store is
   * content-addressed and the id *is* the identity — two items can share a schema and be different
   * facts, and a graph labelled only by schema would draw them as the same thing.
   */
  label: string;
  schema: string | null;
  modality: string | null;
  /** Payload bytes. What sizes the node, so a one-line fact does not look like a whole finding. */
  bytes: number;
  /** Radius in pixels, from the bytes, on a square-root scale so area tracks size. */
  radius: number;
  writtenByCallID: string | null;
  readByCallIDs: string[];
  /**
   * Every store that landed on this item, the first being the one that made it.
   *
   * A re-store of an identical fact draws as a second arrow into this node, never as a second node.
   * The store did not grow and the model wrote twice, and only two arrows into one node says both.
   */
  writeCallIDs: string[];
  unchanged: boolean;
  /** Write order within the run, or `null` for an item the run did not write. Drives the scrubber. */
  wroteAt: number | null;
  x: number;
  y: number;
}

/* ------------------------------------------------------------------------------------- the edges */

/**
 * What one line between two items means.
 *
 * Only `reference` is a relation the store actually records. `co-derivation` is an inference from
 * overlapping provenance and is drawn thinner and dashed to say so. Schema kinship is deliberately
 * **not** an edge type: same-schema items are pulled together by the layout and never joined by a
 * line, because "these are the same kind of thing" is not a claim that one rests on the other, and an
 * arrow would say it does.
 */
export type GraphEdgeKind = "reference" | "co-derivation";

export interface GraphEdge {
  from: string;
  to: string;
  kind: GraphEdgeKind;
  /** For a co-derivation, how many calls the two items share. `0` for a reference. */
  shared: number;
}

/* ------------------------------------------------------------------------------------ the cycles */

/**
 * A number that went into the store and came back out.
 *
 * The laundering pattern, named. A call writes an item; a later call reads it; from that point the
 * value carries the store's authority rather than its own provenance. This is not an accusation —
 * round-tripping is a legitimate way to carry a finding forward — but it is the thing a reader has to
 * be able to see, because the alternative is a conclusion whose source is a fact the model made up
 * earlier in the same run.
 */
export interface StoreCycle {
  itemID: string;
  writtenByCallID: string;
  readByCallIDs: string[];
}

export interface KnowledgeGraph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  cycles: StoreCycle[];
  /** Modalities present, in a stable order, so a legend can be drawn. */
  modalities: string[];
  /** How many writes the run made, which is not how many items the store holds. */
  writes: number;
  /** Where in the run the writing happened, as a fraction of the run's calls. */
  writeWindow: { firstAt: number | null; lastAt: number | null; ofCalls: number };
}

/* ------------------------------------------------------------------------------- the seeded layout */

/**
 * A deterministic generator, seeded from a string.
 *
 * `Math.random` would make the graph different on every reload, which would mean two people looking
 * at the same run could not point at anything. Mulberry32 over a hash of the run's ids: stable
 * across machines, across reloads, and across a resize.
 */
function seeded(seed: string): () => number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  let state = hash >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SIZE = 1000;
const STEPS = 320;

/**
 * Force-directed, then frozen.
 *
 * Repulsion between every pair, springs along the edges, and a weak pull towards the centre of the
 * items sharing a schema — which is how kinship is expressed without drawing a line for it. Run for a
 * fixed number of steps rather than to convergence, because "converged" is a stopping rule that can
 * depend on floating-point order and this has to be reproducible.
 */
function layout(nodes: GraphNode[], edges: readonly GraphEdge[], seed: string): void {
  const random = seeded(seed);
  for (const node of nodes) {
    node.x = random() * SIZE;
    node.y = random() * SIZE;
  }
  if (nodes.length < 2) {
    if (nodes[0]) {
      nodes[0].x = SIZE / 2;
      nodes[0].y = SIZE / 2;
    }
    return;
  }

  const at = new Map(nodes.map((node, index) => [node.itemID, index]));
  const springs = edges.flatMap((edge) => {
    const a = at.get(edge.from);
    const b = at.get(edge.to);
    return a === undefined || b === undefined ? [] : [{ a, b, kind: edge.kind }];
  });
  // Same-schema items pull together. Proximity, never an arrow.
  const kin = new Map<string, number[]>();
  for (const [index, node] of nodes.entries()) {
    const key = node.schema ?? "";
    if (key === "") continue;
    kin.set(key, [...(kin.get(key) ?? []), index]);
  }

  const vx = new Array<number>(nodes.length).fill(0);
  const vy = new Array<number>(nodes.length).fill(0);
  for (let step = 0; step < STEPS; step += 1) {
    const cooling = 1 - step / STEPS;
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        let dx = nodes[i]!.x - nodes[j]!.x;
        let dy = nodes[i]!.y - nodes[j]!.y;
        let distance = Math.hypot(dx, dy);
        if (distance < 1e-6) {
          // Two nodes exactly on top of each other have no direction to separate along, and the seeded
          // generator can land them there. Nudged by the index so the tie-break is reproducible too.
          dx = ((i % 7) - 3) / 10;
          dy = ((j % 7) - 3) / 10;
          distance = Math.hypot(dx, dy) || 1;
        }
        const push = (24000 / (distance * distance)) * cooling;
        vx[i]! += (dx / distance) * push;
        vy[i]! += (dy / distance) * push;
        vx[j]! -= (dx / distance) * push;
        vy[j]! -= (dy / distance) * push;
      }
    }
    for (const spring of springs) {
      const dx = nodes[spring.b]!.x - nodes[spring.a]!.x;
      const dy = nodes[spring.b]!.y - nodes[spring.a]!.y;
      const distance = Math.hypot(dx, dy) || 1;
      // A reference holds harder than a co-derivation, because it is the stronger claim.
      const pull = (distance - 160) * (spring.kind === "reference" ? 0.02 : 0.008) * cooling;
      vx[spring.a]! += (dx / distance) * pull;
      vy[spring.a]! += (dy / distance) * pull;
      vx[spring.b]! -= (dx / distance) * pull;
      vy[spring.b]! -= (dy / distance) * pull;
    }
    for (const group of kin.values()) {
      if (group.length < 2) continue;
      const cx = group.reduce((sum, index) => sum + nodes[index]!.x, 0) / group.length;
      const cy = group.reduce((sum, index) => sum + nodes[index]!.y, 0) / group.length;
      for (const index of group) {
        vx[index]! += (cx - nodes[index]!.x) * 0.01 * cooling;
        vy[index]! += (cy - nodes[index]!.y) * 0.01 * cooling;
      }
    }
    for (let i = 0; i < nodes.length; i += 1) {
      // Towards the middle, so a disconnected node drifts to the edge rather than off the canvas.
      vx[i]! += (SIZE / 2 - nodes[i]!.x) * 0.004;
      vy[i]! += (SIZE / 2 - nodes[i]!.y) * 0.004;
      nodes[i]!.x = clamp(nodes[i]!.x + vx[i]! * 0.35);
      nodes[i]!.y = clamp(nodes[i]!.y + vy[i]! * 0.35);
      vx[i]! *= 0.72;
      vy[i]! *= 0.72;
    }
  }
}

const clamp = (value: number): number => Math.max(20, Math.min(SIZE - 20, value));

/** The last meaningful segment of a schema uri: `.../v1/impoundment` → `impoundment`. */
export function schemaLabel(schema: string | null): string {
  if (schema === null || schema === "") return "no schema";
  const parts = schema.split(/[/#]/).filter((part) => part !== "");
  // A trailing version is not a name. `.../geohazard-finding/v1` should read `geohazard-finding`.
  const last = parts[parts.length - 1] ?? "";
  if (/^v?\d+(\.\d+)*$/i.test(last) && parts.length > 1) return parts[parts.length - 2]!;
  return last === "" ? "no schema" : last;
}

/* ---------------------------------------------------------------------------------------- the read */

/** Node radius from payload bytes. Square-root, so the area is what tracks the size. */
export function radiusOf(bytes: number, largest: number): number {
  const smallest = 5;
  if (largest <= 0) return smallest;
  return smallest + Math.sqrt(Math.max(bytes, 0) / largest) * 13;
}

export function knowledgeGraph(run: ResearchRun): KnowledgeGraph {
  const items = run.knowledgeItems;
  const largest = items.reduce((most, item) => Math.max(most, item.payloadBytes), 0);
  const order = new Map<string, number>();
  // Imported subsets retain global call IDs/sequences; the scrubber counts this run's calls.
  const positions = new Map(run.calls.map((call, index) => [call.callID, index + 1]));
  for (const item of items) {
    if (item.writtenByCallID === null) continue;
    const position = positions.get(item.writtenByCallID);
    if (position !== undefined) order.set(item.itemID, position);
  }

  const nodes: GraphNode[] = items.map((item) => ({
    itemID: item.itemID,
    shortID: item.shortID,
    label: schemaLabel(item.schema),
    schema: item.schema,
    modality: item.modality,
    bytes: item.payloadBytes,
    radius: radiusOf(item.payloadBytes, largest),
    writtenByCallID: item.writtenByCallID,
    readByCallIDs: item.readByCallIDs,
    writeCallIDs: item.writeCallIDs,
    unchanged: item.unchanged,
    wroteAt: order.get(item.itemID) ?? null,
    x: 0,
    y: 0,
  }));

  const edges = edgesOf(items);
  // Seeded from the run's own contents: the same store lays out the same way on any machine, and a
  // different store lays out differently rather than inheriting somebody else's arrangement.
  layout(nodes, edges, `${run.runID}:${items.map((item) => item.itemID).join(",")}`);

  const sequences = [...order.values()];
  return {
    nodes,
    edges,
    cycles: items.flatMap((item) =>
      item.writtenByCallID !== null && item.readByCallIDs.length > 0
        ? [{ itemID: item.itemID, writtenByCallID: item.writtenByCallID, readByCallIDs: item.readByCallIDs }]
        : [],
    ),
    modalities: [...new Set(items.map((item) => item.modality ?? "not stated"))].sort(),
    writes: items.filter((item) => item.writtenByCallID !== null).length,
    writeWindow: {
      // Folded, not spread: a run's calls are not bounded, and past about 110,000 a spread throws.
      firstAt: spanOf(sequences)?.low ?? null,
      lastAt: spanOf(sequences)?.high ?? null,
      ofCalls: run.calls.length,
    },
  };
}

/**
 * The lines, in decreasing order of how much they are worth drawing.
 *
 * A reference is a fact the store records. A co-derivation is this view noticing two items came out
 * of overlapping work, which is weaker and is drawn as such. Nothing here draws a line for two items
 * merely sharing a schema — the layout expresses that, and an arrow would claim a dependency that
 * does not exist.
 */
export function edgesOf(items: readonly KnowledgeItem[]): GraphEdge[] {
  const known = new Set(items.map((item) => item.itemID));
  const edges: GraphEdge[] = [];
  for (const item of items) {
    for (const reference of item.references) {
      // A reference to an id the store does not hold is not drawn to nowhere; it is simply not an
      // edge, and the node's own row can say how many of its references resolved.
      if (reference !== item.itemID && known.has(reference)) {
        edges.push({ from: item.itemID, to: reference, kind: "reference", shared: 0 });
      }
    }
  }

  const referenced = new Set(edges.map((edge) => `${edge.from}\u0000${edge.to}`));
  const provenance = new Map(
    items.map((item) => [
      item.itemID,
      new Set([...(item.writtenByCallID === null ? [] : [item.writtenByCallID]), ...item.readByCallIDs]),
    ]),
  );
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const a = items[i]!;
      const b = items[j]!;
      const mine = provenance.get(a.itemID)!;
      const theirs = provenance.get(b.itemID)!;
      const shared = [...mine].filter((callID) => theirs.has(callID)).length;
      if (shared === 0) continue;
      // A reference already says the stronger thing. Two lines between the same pair is clutter that
      // reads as two relations.
      if (referenced.has(`${a.itemID}\u0000${b.itemID}`) || referenced.has(`${b.itemID}\u0000${a.itemID}`)) {
        continue;
      }
      edges.push({ from: a.itemID, to: b.itemID, kind: "co-derivation", shared });
    }
  }
  return edges;
}
