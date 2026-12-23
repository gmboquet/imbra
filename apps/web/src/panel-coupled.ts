import { scientificDraft, type ScientificDraft } from "./scientific-draft.js";
import { chip, element, errorState, label, listOf, textOf, type PanelContext, type PanelDefinition } from "./panel-frame.js";
import { numberOrNull } from "./read-number.js";
import { t } from "./i18n.js";

/**
 * How a set of models is wired together, and where that wiring lies.
 *
 * Each model in a coupled system is usually fine. What breaks is at the joins, and in the same few
 * ways every time — a unit read differently on each side, a grid change nobody averaged, a value read
 * from a model that has not advanced to this time, a loop nobody iterated.
 *
 * **Findings are graded, not pooled.** A number that is *meaningless* and a number that is *wrong by
 * a factor* call for different responses, and a warnings list mixing them is a list people stop
 * reading. So the severity decides the tone, and the headline counts the two apart.
 *
 * **A loop is not a defect.** Flow changes stress and stress changes flow; that is the physics, and a
 * panel that flagged circularity as an error would be wrong about the world. What matters is whether
 * the loop was iterated — run once it produces a first pass around the cycle that is
 * indistinguishable from a converged one. That is why each row carries an `iterated` tick: without
 * it this panel could describe the problem in its own text and never let anyone state the answer.
 */

export interface Finding {
  couplingID: string;
  problem: string;
  severity: "breaks" | "distorts" | "worth_saying";
  because: string;
}

export interface System {
  findings: Finding[];
  loops: string[][];
  openLoops: string[][];
  says: string;
}

export interface CoupledOptions {
  initialDraft?: ScientificDraft<Row[]>;
  check?(body: { couplings: unknown[] }): Promise<System | { code: string; message: string }>;
}

export interface Row {
  id: string;
  fromModel: string; fromQuantity: string; fromUnit: string; fromCell: string;
  toModel: string; toUnit: string; toCell: string;
  averaging: string;
  iterated: boolean;
}

/**
 * Two models feeding each other, so the panel opens on both of the things it is for: permeability
 * averaged arithmetically across a ten-fold coarsening, and a loop nobody has said is iterated.
 */
const DEFAULT: Row[] = [
  {
    id: "geo-to-flow", fromModel: "geology", fromQuantity: "permeability", fromUnit: "mD", fromCell: "25",
    toModel: "flow", toUnit: "mD", toCell: "250", averaging: "arithmetic", iterated: false,
  },
  {
    id: "flow-to-geo", fromModel: "flow", fromQuantity: "pressure", fromUnit: "bar", fromCell: "250",
    toModel: "geology", toUnit: "psi", toCell: "250", averaging: "none", iterated: false,
  },
];

const AVERAGING = ["arithmetic", "harmonic", "geometric", "none"];

const TONE: Record<string, "plain" | "warn" | "bad" | "good"> = {
  breaks: "bad",
  distorts: "warn",
  worth_saying: "plain",
};

const SAYS: Record<string, string> = {
  breaks: "meaningless as connected",
  distorts: "wrong by a factor",
  worth_saying: "worth knowing",
};

function field(placeholder: string, value: string, basis: string): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = placeholder;
  // `label()` renders a span, not a <label for>, so nothing here would name this control to a screen
  // reader — and a placeholder is not an accessible name: it is gone the moment somebody types.
  input.setAttribute("aria-label", placeholder);
  input.value = value;
  input.style.flex = `1 1 ${basis}`;
  input.style.minWidth = "3.5rem";
  input.style.width = "auto";
  return input;
}

export function mountCoupled(
  body: HTMLElement,
  options: CoupledOptions,
  _context: PanelContext,
): { subtitle(): string; destroy(): void } {
  const stage = element("div", "wb-stage coupled");
  body.append(stage);
  let subtitle = "nothing wired yet";

  if (options.check === undefined) {
    stage.append(element("p", "cpl-why",
      t("panels.thisGatewayCannotCheckHow") +
      t("panels.nowhereToSendIt")));
    subtitle = "cannot check here";
    return { subtitle: () => subtitle, destroy: () => stage.remove() };
  }

  // The later ask wins. Without this the *slower* reply won, because every `then` replaces the
  // whole answer — so a second check could be overwritten by the first one arriving late.
  let turn = 0;
  const rows: Row[] = DEFAULT.map((r) => ({ ...r }));
  const editor = element("div", "cpl-rows");
  const answer = element("div", "cpl-answer");

  const paint = (): void => {
    editor.replaceChildren();
    for (const [n, row] of rows.entries()) {
      const line = element("div", "cpl-row");
      const parts: [keyof Row, string, string][] = [
        ["fromModel", "from model", "5rem"],
        ["fromQuantity", "quantity", "5rem"],
        ["fromUnit", "unit", "3rem"],
        ["fromCell", "cell m", "3rem"],
        ["toModel", "to model", "5rem"],
        ["toUnit", "unit", "3rem"],
        ["toCell", "cell m", "3rem"],
      ];
      for (const [key, placeholder, basis] of parts) {
        const input = field(placeholder, String(row[key]), basis);
        input.addEventListener("input", () => { (rows[n] as unknown as Record<string, string>)[key] = input.value; });
        line.append(input);
      }
      const averaging = document.createElement("select");
      averaging.className = "cpl-avg";
      averaging.setAttribute("aria-label", t("panels.howTheValueIsAveraged"));
      for (const name of AVERAGING) {
        const option = document.createElement("option");
        option.value = name;
        option.textContent = name;
        averaging.append(option);
      }
      averaging.value = row.averaging;
      averaging.addEventListener("change", () => { rows[n]!.averaging = averaging.value; });
      // The tick that makes a loop reportable as solved rather than merely present.
      const iterated = document.createElement("input");
      iterated.type = "checkbox";
      iterated.className = "cpl-iter";
      iterated.checked = row.iterated;
      iterated.title = t("panels.iteratedToConvergenceWithIts");
      iterated.addEventListener("change", () => { rows[n]!.iterated = iterated.checked; });
      const tick = element("label", "cpl-tick");
      tick.append(iterated, element("span", "cpl-word", t("panels.iterated")));
      line.append(averaging, tick);
      editor.append(line);
    }
  };

  const add = element("button", "cpl-add", t("panels.anotherCoupling"));
  add.setAttribute("type", "button");
  add.addEventListener("click", () => {
    draft.edited();
    rows.push({
      id: `c${rows.length + 1}`, fromModel: "", fromQuantity: "", fromUnit: "", fromCell: "",
      toModel: "", toUnit: "", toCell: "", averaging: "none", iterated: false,
    });
    paint();
  });

  const run = element("button", "cpl-go", t("panels.checkTheJoins"));
  run.setAttribute("type", "submit");
  const form = element("form", "cpl-form");
  form.append(label("each coupling: what flows, in what units, at what cell size"), editor, add, run);
  const draft = scientificDraft<Row[]>(form, {
    exampleName: "model coupling example",
    read: () => rows,
    replace: (values) => {
      ++turn; answer.replaceChildren(); subtitle = "draft inputs";
      rows.splice(0, rows.length, ...values); paint();
    },
    empty: () => [{ id: "c1", fromModel: "", fromQuantity: "", fromUnit: "", fromCell: "",
      toModel: "", toUnit: "", toCell: "", averaging: "none", iterated: false }],
    ...(options.initialDraft === undefined ? {} : { initial: options.initialDraft }),
  });
  stage.append(draft.element, form, draft.receipt, answer);
  paint();

  /*
   * A cell size that will not read is refused, not sent as "not gridded".
   *
   * This was the last form panel using the `Number()`-then-`isFinite` idiom the shared reader exists
   * to replace, and here the substitution is silent *and* consequential: `null` means "not gridded",
   * so a mistyped cell size removed the grid change from the check entirely — no coarsening, no
   * averaging finding, plausibly JOINS SOUND over the very mistake the panel opens on.
   */
  const size = (text: string): number | null => numberOrNull(text);

  const show = (reply: System): void => {
    // `findings` was the one field in this reply still read raw, while `loops` and `openLoops` three
    // lines below were guarded in the same commit that left it.
    const read = listOf(reply.findings);
    /*
     * Every finding the reply sent, graded or not.
     *
     * One with no `severity` was filtered out, so a reply whose only finding forgot to grade itself
     * showed a green JOINS SOUND — the one headline a finding of any kind contradicts. An ungraded
     * finding is a finding whose weight is unknown, and it is shown and counted as that.
     */
    const findings = read.items
      .filter((f): f is Record<string, unknown> => typeof f === "object" && f !== null)
      .map((f) => ({
        couplingID: textOf(f["couplingID"]) ?? "coupling not named",
        severity: typeof f["severity"] === "string" ? (f["severity"] as Finding["severity"]) : null,
        because: textOf(f["because"]) ?? "The finding carried no reason.",
      }));
    const unreadable = read.items.length - findings.length;
    const breaks = findings.filter((f) => f.severity === "breaks").length;
    const distorts = findings.filter((f) => f.severity === "distorts").length;
    const ungraded = findings.filter((f) => f.severity === null).length;
    /*
     * The headline names what was found, in the words of the worst of it.
     *
     * Counting only the two graded kinds left a set of `worth_saying` findings reading
     * "0 MEANINGLESS · 0 OFF BY A FACTOR" in a warning colour — a headline of zeroes above a list of
     * findings, which is the sort of thing that teaches people the banner means nothing.
     */
    /*
     * A loop nobody iterated is a finding, and the headline has to carry it.
     *
     * `findings` and `openLoops` are separate fields, and this read only the first — so a system with
     * an un-iterated loop showed a green JOINS SOUND directly above "1 loop: 0 iterated to
     * convergence, 1 not". The panel's own doc says the iterated distinction is the whole point of it.
     */
    /*
     * Absent is unknown, not zero — which is how the loop list two hundred lines below already reads
     * it. A reply carrying loops and no `openLoops` gave a green JOINS SOUND directly above
     * "1 loop: nothing in the reply says which of them were iterated to convergence".
     */
    const openNow = Array.isArray(reply.openLoops) ? reply.openLoops.length : null;
    // Something the reply listed that could not be read is not evidence the joins hold either.
    const headline = findings.length === 0 && unreadable > 0 ? "FINDINGS UNREADABLE"
      : findings.length === 0 && openNow === null ? "ITERATION NOT STATED"
      : findings.length === 0 && openNow === 0 ? "JOINS SOUND"
      : findings.length === 0 ? `${openNow} LOOP${openNow === 1 ? "" : "S"} NOT ITERATED`
      : breaks > 0 && distorts > 0 ? `${breaks} MEANINGLESS · ${distorts} OFF BY A FACTOR`
      : breaks > 0 ? `${breaks} MEANINGLESS`
      : distorts > 0 ? `${distorts} OFF BY A FACTOR`
      : ungraded > 0 ? `${ungraded} OF UNSTATED WEIGHT`
      : `${findings.length} WORTH KNOWING`;
    if (read.absent) {
      // A reply that carries no findings list has not said the joins are sound; it has said nothing
      // about them, and the headline below would otherwise read as the first.
      answer.append(chip("NO FINDINGS RETURNED", "warn"), element("p", "cpl-why",
        t("panels.theReplyCarriedNoList") +
        t("panels.thatIsDifferentFromA")));
      subtitle = "no findings returned";
      return;
    }
    answer.append(chip(headline,
      findings.length === 0 && unreadable === 0 && openNow === 0 ? "good"
        : breaks > 0 ? "bad"
        : distorts > 0 || ungraded > 0 || unreadable > 0 || openNow === null || openNow > 0 ? "warn"
        : "plain"));
    answer.append(element("p", "cpl-why", textOf(reply.says) ?? t("panels.theReplyCarriedNoSummary")));

    for (const finding of findings) {
      const line = element("div", "cpl-find");
      const head = element("div", "cpl-head");
      head.append(element("span", "cpl-id", finding.couplingID));
      head.append(finding.severity === null
        ? chip("WEIGHT NOT STATED", "warn")
        : chip(SAYS[finding.severity] ?? finding.severity, TONE[finding.severity] ?? "plain"));
      line.append(head, element("p", "cpl-why", finding.because));
      answer.append(line);
    }
    if (unreadable > 0) {
      answer.append(element("p", "cpl-why",
        t("panels.inTheReplyCouldNot", { value: unreadable === 1 ? t("panels.oneFinding") : t("panels.findings", { unreadable }) }) +
        (unreadable === 1 ? t("panels.isNotShown") : t("panels.areNotShown"))));
    }

    /*
     * Loops are stated even when every one of them is iterated.
     *
     * A circular coupling is worth a reader knowing about whether or not it is a problem, and saying
     * so only when it is unresolved would leave a converged system looking like one with no loops at
     * all — which is the same screen for two very different pieces of physics.
     */
    const loops = Array.isArray(reply.loops) ? reply.loops : [];
    const openLoops = Array.isArray(reply.openLoops) ? reply.openLoops : null;
    if (loops.length > 0) {
      /*
       * Convergence is read, never inferred by subtraction.
       *
       * `loops.length - openLoops.length` asserted that every loop the reply did not list as open had
       * been iterated to convergence — so a reply that omits `openLoops` announced "2 loops: 2
       * iterated to convergence", which nothing in it said, and a longer `openLoops` produced minus
       * one. Whether a loop was iterated is the distinction this panel exists for; it is not
       * something to arrive at by counting what is absent.
       */
      /*
       * Each loop looked up, rather than counted by difference.
       *
       * The clamp added last round left the subtraction in place under a comment saying it was gone:
       * two loops with one listed open still reported the other as iterated to convergence, which the
       * reply never said, and an `openLoops` longer than `loops` produced counts that do not add up.
       * A loop is open if it is in the list; anything else is unknown, and unknown is not converged.
       */
      const key = (loop: readonly string[]): string => loop.join("\u0000");
      const openKeys = openLoops === null ? null : new Set(openLoops.map(key));
      const closed = openKeys === null ? null : loops.filter((loop) => !openKeys.has(key(loop))).length;
      const unlisted = openKeys === null ? 0 : openLoops!.filter((loop) => !loops.some((l) => key(l) === key(loop))).length;
      answer.append(element("p", "cpl-loops",
        (loops.length === 1 ? t("panels.loop", { length: loops.length }) : t("panels.loops", { length: loops.length })) +
        (closed === null
          ? t("panels.nothingInTheReplySays")
          : t("panels.iteratedToConvergenceNot", { closed, value: loops.length - closed })) +
        (unlisted > 0
          ? (unlisted === 1 ? t("panels.moreLoopListedAsNot", { unlisted }) : t("panels.moreLoopsListedAsNot", { unlisted })) +
            (unlisted === 1 ? t("panels.isNotAmongTheLoops") : t("panels.areNotAmongTheLoops")) +
            t("panels.agreeWithItself")
          : "") +
        loops.map((loop) => loop.join(" ⇄ ")).join("; ") + "."));
    }
    // The same three-way reading the headline makes, or the subtitle printed "null loops not iterated".
    subtitle = findings.length === 0 && openNow === null ? "iteration not stated"
      : findings.length === 0 && openNow === 0 ? "joins sound"
      : findings.length === 0 ? `${openNow} loop${openNow === 1 ? "" : "s"} not iterated`
      : `${findings.length} finding${findings.length === 1 ? "" : "s"}`;
  };

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    // Bumped before the "needs a unit on both ends" refusal, so a reply in flight cannot wipe it.
    const mine = ++turn;
    const usable = rows.filter((r) =>
      r.fromModel.trim() !== "" && r.toModel.trim() !== "" && r.fromUnit.trim() !== "" && r.toUnit.trim() !== "");
    if (options.check === undefined) return;
    const badSizes = usable.flatMap((r) => [
      ...(r.fromCell.trim() !== "" && numberOrNull(r.fromCell) === null ? [`${r.id} from-cell "${r.fromCell.trim()}"`] : []),
      ...(r.toCell.trim() !== "" && numberOrNull(r.toCell) === null ? [`${r.id} to-cell "${r.toCell.trim()}"`] : []),
    ]);
    if (badSizes.length > 0) {
      answer.replaceChildren(chip("CELL SIZE NOT A NUMBER", "bad"), element("p", "cpl-why",
        t("panels.aCellSizeThatCannot", { join: badSizes.join(", ") }) +
        t("panels.notGriddedAndSendingIt")));
      subtitle = "cell size not a number";
      return;
    }
    if (usable.length === 0) {
      answer.replaceChildren(element("p", "cpl-why",
        t("panels.eachCouplingNeedsAModel") +
        t("panels.pointACouplingWithOne")));
      // Every other refusal in this handler sets one; this was the sibling that did not, so a good
      // check followed by a blanked form left "joins sound" over a body saying the form is unfinished.
      subtitle = "nothing to check";
      return;
    }
    // The caption follows the body: leaving the last run's verdict here puts a finished
    // answer over a body saying the next one is still being computed.
    answer.replaceChildren(element("p", "cpl-why", t("panels.checking")));
    subtitle = "checking…";
    draft.submitted();
    void options.check({
      couplings: usable.map((r) => ({
        id: r.id,
        averaging: r.averaging,
        iterated: r.iterated,
        from: { model: r.fromModel, quantity: r.fromQuantity, unit: r.fromUnit, cellSize: size(r.fromCell), timeStep: null },
        to: { model: r.toModel, quantity: r.fromQuantity, unit: r.toUnit, cellSize: size(r.toCell), timeStep: null },
      })),
    })
      .then((reply) => {
        if (mine !== turn) return;
        answer.replaceChildren();
        if ("code" in reply) {
          // A malformed system is a well-formed answer about the wiring, not a failure of the panel.
          answer.append(chip("BAD COUPLING", "bad"), element("p", "cpl-why", reply.message));
          subtitle = "bad coupling";
          return;
        }
        show(reply);
      })
      .catch(() => {
        if (mine !== turn) return;
        answer.replaceChildren(errorState(t("panels.theJoinsCouldNotBe"), "POST v1/coupled/check" /* i18n-exempt: an identifier, the same in every language */));
        subtitle = "could not be checked";
      });
  });

  return { subtitle: () => subtitle, destroy: () => stage.remove() };
}

export const coupledPanel: PanelDefinition = {
  type: "coupled",
  get name() {
    return "Model joins";
  },
  minWidth: 320,
  minHeight: 260,
  expresses: [],
  mount(body, context) {
    const options = (context.params["coupled"] ?? {}) as CoupledOptions;
    return mountCoupled(body, options, context);
  },
};
