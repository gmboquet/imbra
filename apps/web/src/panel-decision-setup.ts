import {
  chip,
  element as el,
  emptyState,
  formatNumber,
  label,
  type PanelContext,
  type PanelDefinition,
  type PanelHandle,
} from "./panel-frame.js";
import { count } from "./presentation.js";
import { numberOrNull } from "./read-number.js";
import { t } from "./i18n.js";
import { sourceOf, type SelectionSource } from "./selection.js";

/**
 * The decision contract: what is being decided, by when, under what limit, and what would count.
 *
 * The plan's first item in its definition of a complete result is "a precise decision contract: target
 * area, decision date, feasible actions, capital limits, success criterion, evidence cutoff, and
 * accepted assumptions", and the acceptance row for this view adds the clause that shapes the whole
 * file: **no form demands every parameter up front.**
 *
 * That clause is not a convenience. A form that refuses to render until every box is filled forces the
 * person setting up a case to type a capital limit they have not been given and a success criterion
 * nobody has agreed, and those invented values then travel into the action comparison as if somebody
 * had authorised them. The failure is silent and it is the expensive kind: the number on the screen at
 * the end is arithmetic performed on a placeholder.
 *
 * So a partly specified contract is a valid contract here. It renders, it persists, and it says which
 * parts are still open. What it will never do is fill one in.
 *
 * The distinctions that must not collapse, in this file:
 *
 * | | means |
 * |---|---|
 * | `{ state: "unset" }` | nobody has set this yet — not "this case has none" |
 * | `{ state: "declined" }` | somebody decided this is deliberately not part of the contract, and said why |
 * | `actions: null` | nobody enumerated the feasible actions |
 * | `actions: []` | the actions were enumerated and there are none |
 * | `feasible: null` | nobody assessed this action — not "it cannot be done" |
 * | `feasible: false, because: null` | it is ruled out and the reason was not recorded, so the ruling cannot be checked |
 *
 * The last row is the one with teeth. An action struck off with no reason is indistinguishable from an
 * action struck off because somebody found it inconvenient, and "a four-month survey does not fit a
 * two-week bid window" is a finding — it is the constraint doing the deciding. A contract that dropped
 * it would present a narrowed choice as if it were the whole one.
 */

/* --------------------------------------------------------------------------------- the vocabulary */

/**
 * A part of the contract that may legitimately have no value.
 *
 * Three states, because two would be a lie. A blank capital limit because nobody has been told the
 * budget, and a blank capital limit because this decision is explicitly not capital-constrained, are
 * different facts about the case, and a single "—" renders them identically.
 */
export type Field<T> =
  | { state: "set"; value: T }
  | { state: "unset" }
  | { state: "declined"; because: string };

export interface TargetArea {
  name: string;
  /** `[south, west, north, east]`, in the workspace's selection order. Null when only a name is known. */
  bbox: [number, number, number, number] | null;
  /** The frame the bbox is in. A bbox with no CRS is four numbers, not a place, so it stays unplaced. */
  crs: string | null;
}

export interface Money {
  amount: number;
  currency: string;
}

export interface DecisionAction {
  actionID: string;
  label: string;
  /** Whether it can be taken. `null` means nobody assessed it, which is not a refusal. */
  feasible: boolean | null;
  /** Why it is infeasible. Required reading when `feasible` is false; `null` means nobody said. */
  because: string | null;
}

export interface Assumption {
  text: string;
  /** Who accepted it. `null` means nobody is recorded as having, which is not "everybody agreed". */
  acceptedBy: string | null;
  at: string | null;
  /** The figure or source it fixes, so a scenario number can be traced to the person who allowed it. */
  basis: string | null;
}

export interface DecisionContract {
  caseID: string;
  question: string;
  targetArea: Field<TargetArea>;
  decisionDate: Field<string>;
  /** Null: nobody enumerated the actions. Empty: they were enumerated and there are none. */
  actions: readonly DecisionAction[] | null;
  capitalLimit: Field<Money>;
  successCriterion: Field<string>;
  evidenceCutoff: Field<string>;
  /** Null: nobody recorded any. Empty: checked, and none has been accepted. */
  assumptions: readonly Assumption[] | null;
  /** When this contract was last written down. `null` means nothing has persisted it. */
  savedAt: string | null;
}

/* ------------------------------------------------------------------------------------ the reading */

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * A bounding box a reader can check, rather than four numbers in an order they have to remember.
 *
 * The tuple is `[south, west, north, east]` and printing it bare invites the reader to assume the
 * order they last saw somewhere else — which is how a box gets transcribed into another tool
 * transposed. Naming each edge costs four characters and removes the guess.
 */
export function describeBounds(bbox: readonly [number, number, number, number], crs: string | null): string {
  const [south, west, north, east] = bbox;
  /*
   * Edges named in words, because the values carry their own sign.
   *
   * A letter after each number was meant as the edge and read as the hemisphere: Cape Flats showed
   * "-34.1 S, 18.45 W", which says north and west of where it is.
   */
  const named = `south ${formatNumber(south)}, west ${formatNumber(west)}, north ${formatNumber(north)}, east ${formatNumber(east)}` +
    (west > east ? ", crossing the 180° meridian" : "");
  return crs === null ? `${named}, in an unstated frame` : `${named}, in ${crs}`;
}

/**
 * Read one optional part, keeping the three states apart.
 *
 * `undefined` and `null` are both "nobody set it": a document that omits the key and one that writes
 * an explicit null are saying the same thing, and neither is a decision. A declination has to be
 * written as a declination and has to carry a reason — `{ declined: "…" }` — because "we are
 * deliberately not setting this" without a why is just a blank with a confident tone.
 */
function readField<T>(raw: unknown, read: (value: unknown) => T | null): Field<T> {
  if (raw === undefined || raw === null) return { state: "unset" };
  if (object(raw) && "declined" in raw) {
    const because = str(raw["declined"]);
    // A declination with no reason is not a decision anybody can check, so it falls back to unset
    // rather than acquiring the authority of one.
    return because === null ? { state: "unset" } : { state: "declined", because };
  }
  const value = read(raw);
  return value === null ? { state: "unset" } : { state: "set", value };
}

function readArea(raw: unknown): TargetArea | null {
  if (typeof raw === "string") return str(raw) === null ? null : { name: raw.trim(), bbox: null, crs: null };
  if (!object(raw)) return null;
  const name = str(raw["name"]);
  if (name === null) return null;
  const box = raw["bbox"];
  const numbers = Array.isArray(box) ? box.map(num) : [];
  const bbox: [number, number, number, number] | null =
    numbers.length === 4 && numbers.every((n): n is number => n !== null)
      ? [numbers[0]!, numbers[1]!, numbers[2]!, numbers[3]!]
      : null;
  const crs = str(raw["crs"]);
  /*
   * Four numbers with no frame are not a place.
   *
   * `map-layers.ts` already refuses to draw a layer whose bounds carry no CRS, for the same reason: a
   * box in an unstated projection can be plotted anywhere, and a target area plotted in the wrong
   * place is worse than one with no box at all. So the name survives and the box does not.
   */
  if (bbox !== null && crs === null) return { name, bbox: null, crs: null };
  if (bbox !== null && boundsProblem(bbox) !== null) return { name, bbox: null, crs };
  return { name, bbox, crs };
}

function readMoney(raw: unknown): Money | null {
  if (!object(raw)) return null;
  const amount = num(raw["amount"]);
  const currency = str(raw["currency"]);
  // An amount with no currency is a number somebody will read as dollars. Both or neither.
  if (amount === null || currency === null) return null;
  return { amount, currency };
}

function readActions(raw: unknown): DecisionAction[] | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) return null;
  return raw.flatMap((entry): DecisionAction[] => {
    if (!object(entry)) return [];
    const label = str(entry["label"]);
    if (label === null) return [];
    const feasible = typeof entry["feasible"] === "boolean" ? entry["feasible"] : null;
    return [{
      actionID: str(entry["actionID"]) ?? label,
      label,
      feasible,
      because: str(entry["because"]),
    }];
  });
}

function readAssumptions(raw: unknown): Assumption[] | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) return null;
  return raw.flatMap((entry): Assumption[] => {
    if (typeof entry === "string") {
      return str(entry) === null ? [] : [{ text: entry.trim(), acceptedBy: null, at: null, basis: null }];
    }
    if (!object(entry)) return [];
    const text = str(entry["text"]);
    if (text === null) return [];
    return [{
      text,
      // Defaults to null rather than to the case owner. An assumption nobody is recorded as having
      // accepted must not read as an accepted one; that is how a scenario figure becomes a fact.
      acceptedBy: str(entry["acceptedBy"]),
      at: str(entry["at"]),
      basis: str(entry["basis"]),
    }];
  });
}

/**
 * Read one contract, refusing only when there is no case to speak of.
 *
 * The identity and the question are the whole of what is required, and that is the point: everything
 * else is allowed to be open. A reader with a study area and a deadline and nothing else has a real,
 * incomplete contract, and the panel's job is to show it and name what is still open — not to reject
 * it until somebody invents a capital limit.
 */
export function readDecisionContract(raw: unknown): DecisionContract | null {
  if (!object(raw)) return null;
  const question = str(raw["question"]);
  const caseID = str(raw["caseID"]);
  if (question === null && caseID === null) return null;
  return {
    caseID: caseID ?? question!.slice(0, 40),
    question: question ?? "No question is recorded for this case.",
    targetArea: readField(raw["targetArea"], readArea),
    decisionDate: readField(raw["decisionDate"], str),
    actions: readActions(raw["actions"]),
    capitalLimit: readField(raw["capitalLimit"], readMoney),
    successCriterion: readField(raw["successCriterion"], str),
    evidenceCutoff: readField(raw["evidenceCutoff"], str),
    assumptions: readAssumptions(raw["assumptions"]),
    savedAt: str(raw["savedAt"]),
  };
}

/** Every contract a document offers, for the case picker. */
export function readDecisionContracts(raw: unknown): DecisionContract[] {
  if (!object(raw)) return [];
  const many = raw["decisionCases"];
  if (Array.isArray(many)) {
    return many.flatMap((entry) => {
      const contract = readDecisionContract(entry);
      return contract === null ? [] : [contract];
    });
  }
  const one = readDecisionContract(raw["decisionContract"]) ?? readDecisionContract(raw);
  return one === null ? [] : [one];
}

/**
 * Write a contract back out, so what was validated is what persists.
 *
 * A round trip through this and `readDecisionContract` must preserve which parts are unset and which
 * were declined. Serialising an unset field as an empty string would quietly convert "nobody has
 * decided" into "decided to be nothing" every time the workspace saved.
 */
export function writeDecisionContract(contract: DecisionContract): Record<string, unknown> {
  const field = <T>(part: Field<T>, out: (value: T) => unknown): unknown => {
    if (part.state === "unset") return null;
    if (part.state === "declined") return { declined: part.because };
    return out(part.value);
  };
  return {
    caseID: contract.caseID,
    question: contract.question,
    targetArea: field(contract.targetArea, (area) => ({
      name: area.name,
      bbox: area.bbox,
      crs: area.crs,
    })),
    decisionDate: field(contract.decisionDate, (date) => date),
    actions:
      contract.actions === null
        ? null
        : contract.actions.map((action) => ({
            actionID: action.actionID,
            label: action.label,
            feasible: action.feasible,
            because: action.because,
          })),
    capitalLimit: field(contract.capitalLimit, (money) => ({ ...money })),
    successCriterion: field(contract.successCriterion, (text) => text),
    evidenceCutoff: field(contract.evidenceCutoff, (text) => text),
    assumptions:
      contract.assumptions === null
        ? null
        : contract.assumptions.map((item) => ({ ...item })),
    savedAt: contract.savedAt,
  };
}

/* ------------------------------------------------------------------------------------- the status */

/**
 * What this contract establishes and what is still open — as two lists, never as one badge.
 *
 * The same reasoning as `gateStatus` in `capability-record.ts`. A contract's interesting state is
 * almost always partial: an area and a deadline but no budget, or a full budget and no criterion for
 * success. A single "incomplete" chip renders "one field short" and "nothing but a title" identically,
 * and the reader cannot tell which of the two they are looking at without opening every field.
 *
 * `declined` is a third list rather than a shortage. A part somebody deliberately left out of the
 * contract, with a reason, is finished work — it is not outstanding, and filing it as outstanding
 * would put a permanent complaint on a decision that was made.
 */
export interface ContractStatus {
  /** Nothing outstanding. Declinations do not stop a contract being complete. */
  complete: boolean;
  established: readonly string[];
  outstanding: readonly string[];
  declined: readonly string[];
}

export function contractStatus(contract: DecisionContract): ContractStatus {
  const established: string[] = [];
  const outstanding: string[] = [];
  const declined: string[] = [];

  const scalar = <T>(part: Field<T>, name: string, said: (value: T) => string, missing: string): void => {
    if (part.state === "declined") declined.push(`${name}: deliberately not part of this contract — ${part.because}`);
    else if (part.state === "unset") outstanding.push(missing);
    else established.push(said(part.value));
  };

  scalar(
    contract.targetArea,
    "Target area",
    (area) =>
      area.bbox === null
        ? `Target area ${area.name}, with no bounds drawn.`
        : `Target area ${area.name}, ${describeBounds(area.bbox, area.crs)}.`,
    "No target area is set. Nobody has drawn one; this is not a case without a location.",
  );
  scalar(
    contract.decisionDate,
    "Decision date",
    (date) => `The decision is due ${date}.`,
    "No decision date is set, so no action can be checked against the time it takes.",
  );
  scalar(
    contract.capitalLimit,
    "Capital limit",
    (money) => `Capital is limited to ${formatNumber(money.amount)} ${money.currency}.`,
    "No capital limit is set, so no action can be checked against a budget.",
  );
  scalar(
    contract.successCriterion,
    "Success criterion",
    (text) => `Success is: ${text}`,
    "No success criterion is set, so nothing here decides whether an outcome was the one wanted.",
  );
  scalar(
    contract.evidenceCutoff,
    "Evidence cutoff",
    (text) => `Answerable to evidence available at ${text}.`,
    "No evidence cutoff is set, so which evidence this decision answers to is undefined.",
  );

  if (contract.actions === null) {
    outstanding.push(
      "No actions are listed. Nobody has enumerated them, which is not the same as there being none.",
    );
  } else if (contract.actions.length === 0) {
    outstanding.push("The actions were enumerated and there are none, so there is nothing to choose between.");
  } else {
    const feasible = contract.actions.filter((a) => a.feasible === true);
    const ruledOut = contract.actions.filter((a) => a.feasible === false);
    const unassessed = contract.actions.filter((a) => a.feasible === null);
    established.push(
      `${count(contract.actions.length, "action")} listed: ${feasible.length} feasible, ${ruledOut.length} ruled out` +
      `${unassessed.length > 0 ? `, ${unassessed.length} not assessed` : ""}.`,
    );
    /*
     * An action ruled out with no reason is the one thing here that cannot be allowed to pass quietly.
     *
     * The narrowed list is what the rest of the case argues over, so every removal from it is doing
     * work. "A four-month survey does not fit a two-week bid window" is a constraint a reader can
     * check and, if the window moves, revisit. A blank is a choice nobody can audit.
     */
    const unexplained = ruledOut.filter((a) => a.because === null);
    if (unexplained.length > 0) {
      outstanding.push(
        `No reason is recorded for ${count(unexplained.length, "ruled-out action")}, so the ruling ` +
        `cannot be checked: ${unexplained.map((a) => a.label).join(", ")}.`,
      );
    }
    if (unassessed.length > 0) {
      outstanding.push(
        `${count(unassessed.length, "action")} ${unassessed.length === 1 ? "has" : "have"} not been ` +
        `assessed for feasibility: ${unassessed.map((a) => a.label).join(", ")}. Unassessed is not infeasible.`,
      );
    }
  }

  if (contract.assumptions === null) {
    outstanding.push(
      "No assumptions are recorded. Nobody looked; that is different from a decision resting on none.",
    );
  } else if (contract.assumptions.length === 0) {
    established.push("Checked for accepted assumptions, and this contract carries none.");
  } else {
    established.push(`${count(contract.assumptions.length, "accepted assumption")}.`);
    const unowned = contract.assumptions.filter((a) => a.acceptedBy === null);
    if (unowned.length > 0) {
      outstanding.push(
        `No approver is recorded for ${count(unowned.length, "assumption")}, so nothing here says ` +
        `${unowned.length === 1 ? "it was" : "they were"} agreed.`,
      );
    }
  }

  if (contract.savedAt === null) {
    outstanding.push("This contract has never been saved, so nothing has persisted it.");
  } else {
    established.push(`Saved ${contract.savedAt}.`);
  }

  return { complete: outstanding.length === 0, established, outstanding, declined };
}

/**
 * Whether these four numbers are a box, and what is wrong with them when they are not.
 *
 * Returned as a sentence rather than a boolean, because the panel refuses the edit and has to say why
 * on the same line as the inputs. A silently rejected bounds edit is the worst of both: the reader
 * believes the area changed and it did not.
 */
/** Every contract edited in this workspace, by case: the per-case map, and the single slot it replaced. */
function editedContracts(params: Record<string, unknown>): DecisionContract[] {
  const found = new Map<string, DecisionContract>();
  const legacy = params["decisionContract"];
  if (legacy !== undefined && legacy !== null) {
    const read = readDecisionContract(legacy);
    if (read !== null) found.set(read.caseID, read);
  }
  const map = params["decisionContracts"];
  if (typeof map === "object" && map !== null && !Array.isArray(map)) {
    for (const raw of Object.values(map as Record<string, unknown>)) {
      const read = readDecisionContract(raw);
      if (read !== null) found.set(read.caseID, read);
    }
  }
  return [...found.values()];
}

export function boundsProblem(bbox: readonly [number, number, number, number]): string | null {
  const [south, west, north, east] = bbox;
  if (![south, west, north, east].every((n) => Number.isFinite(n))) return "All four bounds must be numbers.";
  if (south >= north) return "The south bound must be below the north bound.";
  if (south < -90 || north > 90) return "Latitudes must lie between −90 and 90.";
  if (west < -180 || east > 180 || east < -180 || west > 180) return "Longitudes must lie between −180 and 180.";
  if (west === east) return "The west and east bounds are the same line, so the box has no width.";
  /*
   * West beyond east is a box across the 180° meridian — Amchitka Pass is 178.5 to −178 — and was
   * refused, so it could not be entered at all and one read from a record was dropped as "no bounds
   * drawn". Refused only when the box it would describe spans most of the globe, which is what swapped
   * edges look like: −59.6 to −60.1 would run the long way round, 359.5 degrees.
   */
  if (west > east && 360 - (west - east) >= 180) {
    return `West is east of east. Across the 180° meridian this box would span ${formatNumber(360 - (west - east))}° of longitude, which reads as swapped edges.`;
  }
  return null;
}

/* -------------------------------------------------------------------------------------- the panel */

function fieldText(part: Field<unknown>, show: (value: never) => string): string {
  if (part.state === "unset") return t("evidence.notSetNobodyHasFilled");
  if (part.state === "declined") return t("evidence.deliberatelyLeftOut2", { because: part.because });
  return show(part.value as never);
}

export function mountDecisionSetup(
  body: HTMLElement,
  contract: DecisionContract | null,
  context: PanelContext,
): PanelHandle {
  const root = el("div", "decision");
  body.append(root);

  if (contract === null) {
    root.append(emptyState(
      // Not "empty contract". Nobody has written one, and the panel will not open a blank form and
      // invite somebody to type a capital limit they were never given.
      t("evidence.noDecisionContractHasBeen") +
      t("evidence.forThisCaseAndThis"),
    ));
    return {
      subtitle: () => "no contract",
      compact: () => "No decision contract has been written for this case.",
    };
  }

  let working: DecisionContract = contract;
  /** Which destructive button is armed, if any. Cleared by any other press and by a re-render. */
  let armed: string | null = null;
  /**
   * A bbox handed over by the workspace selection, offered rather than applied.
   *
   * With the source it was published with: a target area is checked against evidence, so which
   * revision these bounds were read under belongs beside them. Adopted without it, two target areas
   * checked against different evidence are stored as the same four numbers.
   */
  let offered: { bbox: [number, number, number, number]; crs: string; source: SelectionSource | null } | null = null;

  /**
   * The line saying where the offered numbers came from, painted in place.
   *
   * It used to be built only inside the full render, while `react` deliberately does not re-render —
   * so following a link filled the boxes and the sentence explaining why they had changed arrived
   * only if something else happened to redraw the panel. Four numbers changing under the reader with
   * no stated reason is the one outcome this note exists to prevent, so it is repainted directly.
   */
  const paintOrigin = (bounds: HTMLElement): void => {
    bounds.querySelector(".decision-bounds-origin")?.remove();
    if (offered === null) return;
    const note = el("p", "decision-note decision-bounds-origin", t("evidence.theseBoundsCameFromThe"));
    /*
     * Which evidence, beside where. An unstated revision says so rather than reading as the current
     * one: "no revision was stated" and "the revision is D0+D1" are different things to adopt into a
     * decision, and only the second of them was checked against anything.
     */
    const revision = offered.source?.revision ?? null;
    note.append(el("span", "decision-note-revision", revision === null
      ? t("evidence.selectionStatedNoRevision")
      : t("evidence.selectedAtEvidenceRevision", { revision })));
    if (offered.source !== null && offered.source.through.length > 0) {
      note.setAttribute("title", offered.source.through.join(" · "));
    }
    bounds.append(note);
  };
  let problem: string | null = null;

  const persist = (): void => {
    /*
     * Validated on the way out, not on the way in.
     *
     * What persists is the result of `readDecisionContract(writeDecisionContract(working))`, so a field
     * this panel could not have produced never reaches storage, and the round trip that the workspace
     * will perform on the next open is the one that just happened.
     */
    const written = writeDecisionContract({ ...working, savedAt: new Date().toISOString() });
    const validated = readDecisionContract(written);
    if (validated === null) {
      problem = "This contract could not be re-read after editing, so nothing was saved.";
      return;
    }
    working = validated;
    /*
     * Under its own case, beside the others, rather than in one slot every case shares.
     *
     * `decisionContract` held a single contract, so editing bravo and then alpha stored alpha and
     * silently discarded bravo's edit — reload, and bravo's accepted assumption is gone. Read back
     * through `editedContracts`, which also reads the old single slot so nothing stored before this
     * is lost on the way.
     */
    const held = editedContracts(context.params);
    context.setParams({
      ...context.params,
      decisionContracts: { ...Object.fromEntries(held.map((c) => [c.caseID, writeDecisionContract(c)])), [validated.caseID]: written },
      decisionContract: null,
    });
  };

  function render(): void {
    root.replaceChildren();

    /* --------------------------------------------------------------------------------- the head */

    const head = el("div", "decision-head");
    head.append(el("h4", "decision-heading", working.caseID));
    const status = contractStatus(working);
    head.append(
      status.complete
        ? chip("CONTRACT COMPLETE", "good")
        // Plural given explicitly: `count` would otherwise append a lowercase s to an uppercase chip.
        : chip(`${count(status.outstanding.length, "PART", "PARTS")} STILL OPEN`, "warn"),
    );
    if (working.savedAt === null) head.append(chip("UNSAVED", "bad"));
    root.append(head);
    root.append(el("p", "decision-question", working.question));

    /*
     * Open parts are shown, not blocking.
     *
     * The acceptance row says no form may demand every parameter up front, so this sentence sits where
     * a validation error would in an ordinary form, and says the opposite thing.
     */
    root.append(el(
      "p",
      "decision-note",
      status.complete
        ? t("evidence.everyPartOfThisContract")
        : t("evidence.stillOpenThisContractIs", { count: count(status.outstanding.length, t("evidence.part")) }) +
          t("evidence.whatIsOpenIsListed"),
    ));

    /* ------------------------------------------------------------------------------- the columns */

    const columns = el("div", "decision-columns");
    const column = (name: string, lines: readonly string[], tone: string, none: string): HTMLElement => {
      const box = el("div", "decision-column");
      box.append(el("h5", "", `${name} (${lines.length})`));
      if (lines.length === 0) box.append(el("p", "decision-muted", none));
      for (const line of lines) box.append(el("p", tone, line));
      return box;
    };
    columns.append(column(t("evidence.established"), status.established, "decision-good", t("evidence.nothingYet")));
    columns.append(column(t("evidence.stillOpen"), status.outstanding, "decision-bad", t("evidence.nothingOutstanding")));
    // Only when there are any: an always-present empty third column reads as a shortage.
    if (status.declined.length > 0) {
      columns.append(column(t("evidence.deliberatelyLeftOut"), status.declined, "decision-declined", ""));
    }
    root.append(columns);

    /* -------------------------------------------------------------------------------- the fields */

    const fields = el("div", "decision-fields");
    const row = (name: string, text: string, set: boolean): void => {
      const line = el("div", "decision-field");
      line.append(label(name, "decision-field-name"));
      line.append(el("span", set ? "decision-field-value" : "decision-unset", text));
      fields.append(line);
    };
    row("target area", fieldText(working.targetArea, (area: TargetArea) =>
      area.bbox === null
        ? `${area.name} — no bounds drawn`
        : `${area.name} — ${describeBounds(area.bbox, area.crs)}`,
    ), working.targetArea.state === "set");
    row("decision date", fieldText(working.decisionDate, (date: string) => date), working.decisionDate.state === "set");
    row("capital limit", fieldText(working.capitalLimit, (money: Money) =>
      `${formatNumber(money.amount)} ${money.currency}`), working.capitalLimit.state === "set");
    row("success criterion", fieldText(working.successCriterion, (text: string) => text),
      working.successCriterion.state === "set");
    row("evidence cutoff", fieldText(working.evidenceCutoff, (text: string) => text),
      working.evidenceCutoff.state === "set");
    root.append(fields);

    /* ------------------------------------------------------------------------------- the actions */

    const actions = el("div", "decision-actions");
    actions.append(label("feasible actions"));
    if (working.actions === null) {
      actions.append(el("p", "decision-unset",
        t("evidence.nobodyHasEnumeratedTheActions")));
    } else if (working.actions.length === 0) {
      actions.append(el("p", "decision-unset",
        t("evidence.theActionsWereEnumeratedAnd")));
    } else {
      for (const action of working.actions) {
        const line = el("div", "decision-action");
        line.dataset["actionId"] = action.actionID;
        line.append(el("span", "decision-action-label", action.label));
        line.append(
          action.feasible === true
            ? chip("FEASIBLE", "good")
            : action.feasible === false
              ? chip("RULED OUT", "bad")
              // Not assessed is its own chip. Rendering it as ruled out would delete an option nobody
              // has actually examined.
              : chip("NOT ASSESSED", "warn"),
        );

        const carry = el("button", "decision-carry", t("evidence.compare")) as HTMLButtonElement;
        carry.type = "button";
        if (action.feasible === true) {
          carry.addEventListener("click", () =>
            context.reveal("action-comparison", { actionID: action.actionID }));
        } else {
          /*
           * Disabled, and saying why on the same line.
           *
           * A greyed-out control with no explanation is read as a bug, and the reader's next move is
           * to look for the thing they did wrong. The reason an action is unavailable *is* part of the
           * decision — "a four-month survey does not fit a two-week bid window" is the constraint
           * doing the work — so it belongs beside the control it disables, not in a tooltip.
           */
          carry.disabled = true;
          carry.setAttribute("aria-disabled", "true");
        }
        line.append(carry);

        if (action.feasible === false) {
          line.append(el(
            "span",
            "decision-action-why",
            action.because === null
              ? t("evidence.ruledOutWithNoRecorded")
              : action.because,
          ));
        } else if (action.feasible === null) {
          line.append(el("span", "decision-action-why",
            t("evidence.notAssessedSoItCannot")));
        }
        actions.append(line);
      }
    }
    root.append(actions);

    /* -------------------------------------------------------------------------- the bounds editor */

    const bounds = el("div", "decision-bounds");
    bounds.append(label("bounds"));
    const current = working.targetArea.state === "set" ? working.targetArea.value : null;
    const start = offered?.bbox ?? current?.bbox ?? null;
    const inputs: HTMLInputElement[] = [];
    const grid = el("div", "decision-bounds-grid");
    for (const [index, name] of ["south", "west", "north", "east"].entries()) {
      const box = el("label", "decision-input");
      box.append(el("span", "", name));
      const input = el("input") as HTMLInputElement;
      input.type = "number";
      input.setAttribute("aria-label", name);
      input.value = start === null ? "" : String(start[index]);
      box.append(input);
      inputs.push(input);
      grid.append(box);
    }
    const crsBox = el("label", "decision-input");
    crsBox.append(el("span", "", t("evidence.crs")));
    const crsInput = el("input") as HTMLInputElement;
    crsInput.setAttribute("aria-label", t("evidence.crs"));
    crsInput.value = offered?.crs ?? current?.crs ?? "";
    crsBox.append(crsInput);
    grid.append(crsBox);
    bounds.append(grid);

    paintOrigin(bounds);

    const apply = el("button", "decision-apply", t("evidence.applyBounds")) as HTMLButtonElement;
    apply.type = "button";
    apply.addEventListener("click", () => {
      /*
       * `numberOrNull`, because `boundsProblem`'s own guard cannot catch a blank box.
       *
       * It opens with `every(Number.isFinite)` and `Number("")` is 0, which is finite — so leaving
       * south empty was accepted and the case's target area was persisted with south = 0. The equator,
       * never typed, and afterwards indistinguishable from a typed 0.
       */
      const read = inputs.map((input) => numberOrNull(input.value));
      const blank = ["south", "west", "north", "east"].filter((_, n) => read[n] === null);
      const values = read as [number, number, number, number];
      const crs = crsInput.value.trim();
      const wrong = blank.length > 0 ? null : boundsProblem(values);
      // One `render()` at the end of the chain, the way every other refusal here reaches it.
      if (blank.length > 0) {
        problem = `${blank.join(", ")} ${blank.length === 1 ? "is not a number" : "are not numbers"}. ` +
          "A bound left blank would be recorded as 0, which is a real place and not the one you meant.";
      } else if (wrong !== null) {
        problem = wrong;
      } else if (crs === "") {
        // Four numbers with no frame can be plotted anywhere. Refused with the reason, not silently.
        problem = "A coordinate reference system is required: four numbers with no frame are not a place.";
      } else {
        problem = null;
        const name = current?.name ?? working.caseID;
        working = { ...working, targetArea: { state: "set", value: { name, bbox: values, crs } } };
        offered = null;
        persist();
      }
      render();
    });
    bounds.append(apply);

    if (current !== null && current.bbox !== null) {
      /*
       * Clearing returns the field to "nobody has set this", and says so.
       *
       * Without the sentence, a reader who cleared the box would have no way to tell the result apart
       * from a deliberate decision that the case has no area — which is the distinction this whole
       * panel exists to hold open.
       */
      const clear = el("button", "decision-clear", armed === "bounds" ? t("evidence.pressAgainToClear") : t("evidence.clearBounds")) as HTMLButtonElement;
      clear.type = "button";
      if (armed === "bounds") clear.dataset["armed"] = "true";
      clear.addEventListener("click", () => {
        if (armed !== "bounds") {
          armed = "bounds";
          render();
          return;
        }
        armed = null;
        working = { ...working, targetArea: { state: "unset" } };
        persist();
        render();
      });
      bounds.append(clear);
      bounds.append(el("span", "decision-note",
        t("evidence.clearingReturnsThisToNobody")));
    }
    if (problem !== null) bounds.append(el("p", "decision-error", problem));
    root.append(bounds);

    /* --------------------------------------------------------------------- the assumptions editor */

    const assumptions = el("div", "decision-assumptions");
    assumptions.append(label("accepted assumptions"));
    if (working.assumptions === null) {
      assumptions.append(el("p", "decision-unset",
        t("evidence.nobodyHasRecordedAnyAssumptions")));
    } else if (working.assumptions.length === 0) {
      assumptions.append(el("p", "decision-unset",
        t("evidence.checkedAndThisContractCarries")));
    } else {
      for (const [index, item] of working.assumptions.entries()) {
        const line = el("div", "decision-assumption");
        line.append(el("span", "decision-assumption-text", item.text));
        line.append(el(
          "span",
          "decision-assumption-basis",
          // Who accepted it, or the plain admission that nobody is recorded as having. An assumption
          // with no owner is the mechanism by which a scenario figure quietly becomes a fact.
          item.acceptedBy === null
            ? t("evidence.nobodyIsRecordedAsHaving")
            : t("evidence.acceptedBy", { acceptedBy: item.acceptedBy, value: item.at === null ? "" : t("evidence.on", { at: item.at }) }),
        ));
        if (item.basis !== null) line.append(el("span", "decision-assumption-basis", t("evidence.fixes", { basis: item.basis })));
        const key = `assumption:${index}`;
        const remove = el("button", "decision-remove", armed === key ? t("evidence.pressAgainToRemove") : t("evidence.remove2")) as HTMLButtonElement;
        remove.type = "button";
        if (armed === key) remove.dataset["armed"] = "true";
        remove.addEventListener("click", () => {
          /*
           * Two presses on the same button, not a confirm dialog.
           *
           * A Tauri webview implements no `WKUIDelegate`, so `window.confirm` returns without asking
           * anybody anything — a destructive action guarded by one is a destructive action guarded by
           * nothing, and the reader sees no dialog and no warning.
           */
          if (armed !== key) {
            armed = key;
            render();
            return;
          }
          armed = null;
          // Cleared, as the add path does: "An assumption needs words. Nothing was added." survived
          // a successful removal, so a message about a press that did nothing stayed on screen under
          // one that did something.
          problem = null;
          const held = working.assumptions ?? [];
          working = { ...working, assumptions: held.filter((_, at) => at !== index) };
          persist();
          render();
        });
        line.append(remove);
        assumptions.append(line);
      }
    }

    const entry = el("div", "decision-add");
    const text = el("input") as HTMLInputElement;
    text.setAttribute("aria-label", t("evidence.newAssumption"));
    text.placeholder = t("evidence.anAssumptionThisDecisionRests");
    entry.append(text);
    const add = el("button", "decision-accept", t("evidence.acceptAssumption")) as HTMLButtonElement;
    add.type = "button";
    add.addEventListener("click", () => {
      const written = text.value.trim();
      if (written === "") {
        problem = "An assumption needs words. Nothing was added.";
        render();
        return;
      }
      problem = null;
      armed = null;
      const held = working.assumptions ?? [];
      /*
       * `acceptedBy` stays null.
       *
       * Nothing in this panel knows who is at the keyboard, and stamping the case owner's name on an
       * assumption they did not accept would manufacture exactly the agreement the field exists to
       * record. The status list then says so, out loud, until somebody fills it in.
       */
      working = { ...working, assumptions: [...held, { text: written, acceptedBy: null, at: null, basis: null }] };
      persist();
      render();
    });
    entry.append(add);
    entry.append(el("span", "decision-note",
      t("evidence.acceptedHereWithNoRecorded")));
    assumptions.append(entry);
    root.append(assumptions);
  }

  render();

  return {
    subtitle: () => {
      const status = contractStatus(working);
      const total = status.established.length + status.outstanding.length;
      return `${working.caseID} · ${status.established.length}/${total} settled`;
    },
    compact: () => {
      const status = contractStatus(working);
      return status.complete
        ? `Decision contract for ${working.caseID}: complete.`
        : `Decision contract for ${working.caseID}: ${count(status.outstanding.length, "part")} still ` +
          "open, and usable as it stands.";
    },
    react: (selection) => {
      /*
       * A region selected elsewhere is offered, never applied.
       *
       * Rebuilding here would throw away whatever the reader had half-typed into the bounds boxes,
       * which is the cost of following a link and the reason people stop following them. So this
       * writes into the existing inputs and adds one line saying where the numbers came from.
       */
      if (selection === null || selection.kind !== "region") return;
      offered = { bbox: selection.bbox, crs: selection.crs, source: sourceOf(selection) };
      const grid = root.querySelector<HTMLElement>(".decision-bounds-grid");
      if (grid === null) return;
      for (const [index, input] of [...grid.querySelectorAll<HTMLInputElement>("input")].entries()) {
        input.value = index < 4 ? String(selection.bbox[index]) : selection.crs;
      }
      const bounds = grid.parentElement;
      if (bounds !== null) paintOrigin(bounds);
    },
  };
}

/**
 * The panel, as the dock sees it.
 *
 * `expresses: ["region"]` because the one selection this panel has something to say about is a place:
 * a region chosen on the map is a candidate target area, and this is where it would be adopted.
 */
export const decisionSetupPanel: PanelDefinition = {
  type: "decision-setup",
  get name() {
    return "Decision setup";
  },
  minWidth: 320,
  minHeight: 240,
  expresses: ["region"],
  mount(body, context) {
    /*
     * Where the contract comes from.
     *
     * The workspace's own parameters first, because an edit made here is written back there and must
     * win over whatever the run shipped with; then the run document. Neither is required, and when
     * neither has one the panel says nobody wrote a contract rather than opening an empty form.
     */
    const run = context.run as unknown as Record<string, unknown> | null;
    /*
     * The edited contract replaces its own case, not the list.
     *
     * `edited !== null ? [edited] : …` threw away every other case the run carried the moment
     * anything was edited, and the edit is written back to the workspace parameters — so the other
     * cases did not come back on reload either. Driven: a run with three cases, choose the second,
     * accept one assumption, and the picker is empty from then on.
     */
    const published = readDecisionContracts(run ?? {});
    // Read when asked, because an edit made after mount has to be what a case switch opens.
    const contractsNow = (): DecisionContract[] => {
      const edits = editedContracts(context.params);
      const merged = published.map((c) => edits.find((e) => e.caseID === c.caseID) ?? c);
      return [...merged, ...edits.filter((e) => !published.some((c) => c.caseID === e.caseID))];
    };
    const contracts = contractsNow();

    const selectedID = String(context.params["caseID"] ?? contracts[0]?.caseID ?? "");
    const chosen = contracts.find((c) => c.caseID === selectedID) ?? contracts[0] ?? null;

    // The case picker sits above the contract and is not part of it, so switching cases replaces the
    // contract view and leaves the picker where the reader's hand already is.
    const picker = el("div", "decision-cases");
    const pane = el("div", "decision-pane");
    body.append(picker, pane);

    let handle = mountDecisionSetup(pane, chosen, context);
    if (contracts.length > 1) {
      for (const contract of contracts) {
        const button = el("button", "decision-case", contract.caseID) as HTMLButtonElement;
        button.type = "button";
        if (contract.caseID === chosen?.caseID) button.dataset["active"] = "true";
        button.addEventListener("click", () => {
          context.setParams({ ...context.params, caseID: contract.caseID });
          for (const other of picker.querySelectorAll<HTMLElement>(".decision-case")) {
            delete other.dataset["active"];
          }
          button.dataset["active"] = "true";
          handle.destroy?.();
          pane.replaceChildren();
          // As it stands now. Opening the copy captured at mount dropped an edit made to this case
          // before switching away, and the next edit then wrote over the one that had been saved.
          const current = contractsNow().find((c) => c.caseID === contract.caseID) ?? contract;
          handle = mountDecisionSetup(pane, current, context);
        });
        picker.append(button);
      }
    }

    return {
      subtitle: () => handle.subtitle(),
      compact: () => handle.compact?.() ?? handle.subtitle(),
      react: (selection, origin) => handle.react?.(selection, origin),
      resize: (width, height) => handle.resize?.(width, height),
      destroy: () => handle.destroy?.(),
    };
  },
};
