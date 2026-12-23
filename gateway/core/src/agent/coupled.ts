import { convert, compatible, parseUnit, UnitError } from "./units.js";

export class CouplingError extends Error {}

export interface Port {

  model: string;

  quantity: string;
  unit: string;

  cellSize: number | null;

  timeStep: number | null;
}

export type Averaging = "arithmetic" | "harmonic" | "geometric" | "none";

export interface Coupling {
  id: string;
  from: Port;
  to: Port;

  averaging: Averaging;

  iterated?: boolean;
}

export type Problem = "incompatible_units" | "unstated_averaging" | "wrong_averaging_for_flow"
  | "timing_mismatch" | "one_way_loop" | "scale_jump";

export interface Finding {
  couplingID: string;
  problem: Problem;
  severity: "breaks" | "distorts" | "worth_saying";
  because: string;
}

const FLOW_QUANTITIES = new Map<string, Averaging>([
  ["permeability", "harmonic"],
  ["conductivity", "harmonic"],
  ["hydraulic conductivity", "harmonic"],
  ["transmissivity", "harmonic"],
  ["resistivity", "harmonic"],
]);

const SCALE_JUMP = 2;

export function checkCoupling(coupling: Coupling): Finding[] {
  const found: Finding[] = [];
  const { from, to } = coupling;

  const fromUnit = parseUnit(from.unit);
  const toUnit = parseUnit(to.unit);
  const fit = compatible(from.unit, to.unit);
  if (fromUnit === null || toUnit === null || !fit.compatible) {
    found.push({
      couplingID: coupling.id, problem: "incompatible_units", severity: "breaks",
      because: `${from.model} sends ${from.quantity} in ${from.unit} and ${to.model} reads it in ${to.unit}. ` +
        (fromUnit === null || toUnit === null
          ? "At least one of those is not a unit this can parse, so nothing can check the conversion."
          : "These measure different things, so the number that arrives is not the number that was sent."),
    });
  }

  const coarsening = from.cellSize !== null && to.cellSize !== null && to.cellSize > from.cellSize;
  if (coarsening) {
    const ratio = to.cellSize! / from.cellSize!;
    if (coupling.averaging === "none") {
      found.push({
        couplingID: coupling.id, problem: "unstated_averaging", severity: "distorts",
        because: `${from.model} works at ${from.cellSize} m and ${to.model} at ${to.cellSize} m, so each ` +
          `${to.model} cell covers about ${Math.round(ratio ** 2)} of ${from.model}'s. Nothing records how ` +
          "they are combined, and the choice changes the value by a factor rather than a percent.",
      });
    }
    const wants = FLOW_QUANTITIES.get(from.quantity.trim().toLowerCase());
    if (wants !== undefined && coupling.averaging === "arithmetic") {
      found.push({
        couplingID: coupling.id, problem: "wrong_averaging_for_flow", severity: "distorts",
        because: `${from.quantity} is averaged arithmetically across a ${ratio.toPrecision(2)}-fold coarsening. ` +
          `Flow through cells in series sees the ${wants} mean, which is lower — often by an order of ` +
          "magnitude in a layered sequence — so this systematically overstates what gets through.",
      });
    }
    if (ratio > SCALE_JUMP && coupling.averaging !== "none") {
      found.push({
        couplingID: coupling.id, problem: "scale_jump", severity: "worth_saying",
        because: `A ${ratio.toPrecision(2)}-fold change of grid is a modelling step, not a copy: whatever ` +
          `structure ${from.model} resolves below ${to.cellSize} m does not reach ${to.model} at all.`,
      });
    }
  }

  if (from.timeStep !== null && to.timeStep !== null && from.timeStep > to.timeStep) {
    found.push({
      couplingID: coupling.id, problem: "timing_mismatch", severity: "worth_saying",
      because: `${to.model} advances every ${to.timeStep} s and reads ${from.quantity} from ${from.model}, ` +
        `which advances every ${from.timeStep} s. Between ${from.model}'s steps the value ${to.model} reads ` +
        "is stale rather than interpolated, and how stale depends on where in the cycle it asks.",
    });
  }

  return found;
}

export interface System {
  couplings: readonly Coupling[];
  findings: Finding[];

  loops: string[][];

  openLoops: string[][];
  says: string;
}

export function checkSystem(couplings: readonly Coupling[]): System {
  const findings = couplings.flatMap(checkCoupling);

  const loops: string[][] = [];
  const openLoops: string[][] = [];
  for (const a of couplings) {
    for (const b of couplings) {
      if (a.id >= b.id) continue;
      if (a.from.model === b.to.model && a.to.model === b.from.model) {
        const loop = [a.id, b.id];
        loops.push(loop);
        if (a.iterated !== true || b.iterated !== true) {
          openLoops.push(loop);
          findings.push({
            couplingID: `${a.id}+${b.id}`, problem: "one_way_loop", severity: "distorts",
            because: `${a.from.model} and ${a.to.model} feed each other and the loop is not marked as ` +
              "iterated to convergence. Run once, the result is a first pass around the cycle and is " +
              "indistinguishable from a converged one.",
          });
        }
      }
    }
  }

  const breaks = findings.filter((f) => f.severity === "breaks").length;
  const distorts = findings.filter((f) => f.severity === "distorts").length;
  return {
    couplings, findings, loops, openLoops,
    says:
      findings.length === 0
        ? `${couplings.length} coupling${couplings.length === 1 ? "" : "s"} checked and nothing is wrong at the joins.`
        : `${breaks} coupling${breaks === 1 ? "" : "s"} would carry a meaningless number, ` +
          `${distorts} would carry a number wrong by a factor, and ` +
          `${findings.length - breaks - distorts} ${findings.length - breaks - distorts === 1 ? "is" : "are"} worth knowing about` +
          `${loops.length > 0 ? `. ${loops.length} loop${loops.length === 1 ? "" : "s"} found, ${openLoops.length} not iterated to convergence` : ""}.`,
  };
}

export function carry(coupling: Coupling, value: number): { value: number; because: string } {
  let converted: number;
  try {
    converted = convert(value, coupling.from.unit, coupling.to.unit);
  } catch (error) {

    throw new CouplingError(
      `${coupling.id} connects ${coupling.from.unit} to ${coupling.to.unit}, which do not measure the same thing. ` +
      "Carrying a number across would change what it means without changing how it looks. " +
      (error instanceof UnitError ? error.message : ""),
    );
  }
  const needsAveraging = coupling.from.cellSize !== null && coupling.to.cellSize !== null
    && coupling.to.cellSize > coupling.from.cellSize;
  return {
    value: converted,
    because:
      `${value} ${coupling.from.unit} is ${converted.toPrecision(6)} ${coupling.to.unit}.` +
      (needsAveraging
        ? ` This is one value, unaveraged: crossing from ${coupling.from.cellSize} m to ${coupling.to.cellSize} m ` +
          `needs the ${coupling.averaging} mean of a field, which is not something a single number can carry.`
        : ""),
  };
}
