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
import { t } from "./i18n.js";

/**
 * Freeze the prediction, reveal the reserved record, score one against the other, and export what was
 * shown.
 *
 * The acceptance row has three clauses and each of them is a way this normally goes wrong. *Evaluation
 * uses the frozen version* — because a prediction that can still move while the answer is being read
 * is not a prediction. *Failures remain visible* — because the natural shape of a demonstration is to
 * present the parts that worked. *Exported numbers match displayed results* — because a dossier
 * assembled by a second code path is a second opinion, and the two diverge quietly.
 *
 * So: the score is computed once, by `scoreFrozen`, and both the table and the export read that same
 * value. There is no filter on the table. And the panel refuses to score anything the frozen document
 * did not fix — no tolerance is invented, no missing observation is treated as agreement.
 *
 * **Inconclusive is a third outcome, not a soft failure.** A prediction whose held-out quantity was
 * searched for and not found has not failed; the search failed. A prediction stated without a
 * tolerance cannot be decided either way, and calling it a pass because the numbers are close is the
 * decision the prediction declined to make in advance. Both are inconclusive, they are counted
 * separately from failures, and each one says which of the two it is.
 *
 * The distinctions that must not collapse:
 *
 * | | means |
 * |---|---|
 * | `frozen: null` | nothing has been frozen — there is no prediction to score |
 * | `observations: null` | the reserved record is not in this run at all |
 * | `observations: []` | the record is here and carries no observations |
 * | `observed: null` with a `searched` note | this search did not find it — not that it is absent |
 * | `tolerance: null` | the prediction stated no tolerance, so agreement cannot be decided |
 */

/* --------------------------------------------------------------------------------- the vocabulary */

/** Pass, fail, and the third one that is not a softened fail. */
export type Outcome = "pass" | "fail" | "inconclusive";

export interface PredictionStatement {
  statementID: string;
  text: string;
  /** The predicted figure, when the prediction was quantitative. */
  predicted: number | null;
  unit: string | null;
  /**
   * The agreement band the prediction claimed, fixed before the answer was seen.
   *
   * `null` is the interesting case. A prediction with no stated tolerance cannot be scored: deciding
   * after the fact what counts as close enough is the judgement the prediction was supposed to make
   * in advance, and making it here would turn every near miss into a pass.
   */
  tolerance: number | null;
  fromCallIDs: readonly string[];
}

export interface FrozenPrediction {
  /** The case revision this was frozen at. What is scored is this, whatever the case does next. */
  revision: string;
  at: string | null;
  /** Digest of the frozen document, so what is scored can be checked against what was frozen. */
  sha256: string | null;
  statements: readonly PredictionStatement[];
}

export interface HeldOutObservation {
  statementID: string;
  /** The measured figure. `null` with a `searched` note means this search did not find it. */
  observed: number | null;
  unit: string | null;
  /** What was searched, when nothing was found. The difference between not-found and absent. */
  searched: string | null;
  note: string | null;
}

export interface HeldOutEvidence {
  /** The reserved record, by name — the D2 the plan withholds until the prediction is frozen. */
  name: string;
  revealed: boolean;
  /** Why it has not been revealed. */
  because: string | null;
  /** Null: the record is not in this run. Empty: it is here and carries no observations. */
  observations: readonly HeldOutObservation[] | null;
}

export interface ValidationState {
  caseID: string;
  /** What was frozen, or null when nothing has been. */
  frozen: FrozenPrediction | null;
  /** The revision the case is on now, so a frozen evaluation can say what it is behind. */
  currentRevision: string | null;
  heldOut: HeldOutEvidence | null;
}

/* ------------------------------------------------------------------------------------ the reading */

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function readStatements(raw: unknown): PredictionStatement[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry): PredictionStatement[] => {
    if (!object(entry)) return [];
    const text = str(entry["text"]);
    if (text === null) return [];
    const tolerance = num(entry["tolerance"]);
    return [{
      statementID: str(entry["statementID"]) ?? text.slice(0, 40),
      text,
      predicted: num(entry["predicted"]),
      unit: str(entry["unit"]),
      // A negative tolerance is not a band. Dropped to null so it reads as "none stated" rather than
      // producing a comparison nothing can satisfy.
      tolerance: tolerance !== null && tolerance >= 0 ? tolerance : null,
      fromCallIDs: Array.isArray(entry["fromCallIDs"])
        ? entry["fromCallIDs"].filter((c): c is string => typeof c === "string")
        : [],
    }];
  });
}

function readFrozen(raw: unknown): FrozenPrediction | null {
  if (!object(raw)) return null;
  const revision = str(raw["revision"]);
  // A freeze with no revision cannot be pointed at, and "the frozen version" is exactly the claim the
  // acceptance row asks this panel to make good on.
  if (revision === null) return null;
  const sha = raw["sha256"];
  return {
    revision,
    at: str(raw["at"]),
    sha256: typeof sha === "string" && /^[a-f0-9]{64}$/.test(sha) ? sha : null,
    statements: readStatements(raw["statements"]),
  };
}

function readHeldOut(raw: unknown): HeldOutEvidence | null {
  if (!object(raw)) return null;
  const name = str(raw["name"]);
  if (name === null) return null;
  const observations = raw["observations"];
  return {
    name,
    revealed: raw["revealed"] === true,
    because: str(raw["because"]),
    observations: !Array.isArray(observations)
      // Absent is "the record is not in this run", which is not "the record is empty".
      ? null
      : observations.flatMap((entry): HeldOutObservation[] => {
          if (!object(entry)) return [];
          const statementID = str(entry["statementID"]);
          if (statementID === null) return [];
          return [{
            statementID,
            observed: num(entry["observed"]),
            unit: str(entry["unit"]),
            searched: str(entry["searched"]),
            note: str(entry["note"]),
          }];
        }),
  };
}

export function readValidation(raw: unknown): ValidationState | null {
  if (!object(raw)) return null;
  const caseID = str(raw["caseID"]);
  if (caseID === null) return null;
  return {
    caseID,
    frozen: readFrozen(raw["frozen"]),
    currentRevision: str(raw["currentRevision"]),
    heldOut: readHeldOut(raw["heldOut"]),
  };
}

/* -------------------------------------------------------------------------------------- the score */

export interface ScoreLine {
  statementID: string;
  text: string;
  outcome: Outcome;
  /** Why this outcome, in a sentence. An inconclusive with no reason is a fail in disguise. */
  because: string;
  predicted: number | null;
  observed: number | null;
  unit: string | null;
  /** `|observed − predicted|`, when both exist. */
  difference: number | null;
  tolerance: number | null;
}

export interface Scorecard {
  lines: readonly ScoreLine[];
  passed: number;
  failed: number;
  inconclusive: number;
  /** The revision the score was computed against. Null when nothing is frozen. */
  againstRevision: string | null;
  /** True when the case has moved past the frozen revision, so the score is deliberately behind. */
  caseMovedOn: boolean;
  /** Why nothing could be scored. Null when at least one statement produced a line. */
  because: string | null;
}

/**
 * Score the frozen prediction against the reserved record.
 *
 * Everything here is a refusal to round. A statement is a pass only when the frozen document fixed a
 * number *and* a tolerance, the record was revealed, and the record carries a measurement — and the
 * measured difference is inside the band the prediction claimed before it saw the answer. Every other
 * combination is inconclusive with the reason attached, and the reasons are different from each other
 * because the situations are.
 *
 * Note what is scored: `state.frozen`, always. If the case has moved on, the score is deliberately
 * behind and the card says which revision it is behind by. Scoring the current version instead would
 * be the exact failure the requirement names — evaluating a prediction that was allowed to move after
 * the answer arrived.
 */
export function scoreFrozen(state: ValidationState): Scorecard {
  const frozen = state.frozen;
  const moved =
    frozen !== null && state.currentRevision !== null && state.currentRevision !== frozen.revision;

  if (frozen === null) {
    return {
      lines: [],
      passed: 0,
      failed: 0,
      inconclusive: 0,
      againstRevision: null,
      caseMovedOn: false,
      because: "Nothing has been frozen, so there is no prediction to score.",
    };
  }
  if (frozen.statements.length === 0) {
    return {
      lines: [],
      passed: 0,
      failed: 0,
      inconclusive: 0,
      againstRevision: frozen.revision,
      caseMovedOn: moved,
      because: `Revision ${frozen.revision} was frozen and states no predictions, so there is nothing to score.`,
    };
  }

  const held = state.heldOut;
  const byStatement = new Map(
    (held?.observations ?? []).map((observation) => [observation.statementID, observation] as const),
  );

  const lines = frozen.statements.map((statement): ScoreLine => {
    const base = {
      statementID: statement.statementID,
      text: statement.text,
      predicted: statement.predicted,
      unit: statement.unit,
      tolerance: statement.tolerance,
    };
    if (held === null) {
      return { ...base, outcome: "inconclusive", observed: null, difference: null,
        because: "No held-out record is attached to this case, so nothing can test this." };
    }
    if (!held.revealed) {
      /*
       * Unrevealed is inconclusive, and the panel keeps the statement on screen anyway.
       *
       * Hiding unscored predictions until the reveal would let somebody trim the list in between, and
       * the whole value of a frozen prediction is that its contents were fixed before the answer.
       */
      return { ...base, outcome: "inconclusive", observed: null, difference: null,
        because: `${held.name} has not been revealed${held.because === null ? "" : ` — ${held.because}`}.` };
    }
    if (held.observations === null) {
      return { ...base, outcome: "inconclusive", observed: null, difference: null,
        because: `${held.name} is marked revealed but carries no observations in this run.` };
    }
    const observation = byStatement.get(statement.statementID);
    if (observation === undefined) {
      // Not-found, not absent. The record was opened and this quantity was not among what it holds;
      // that is a statement about the search, not about the ground.
      return { ...base, outcome: "inconclusive", observed: null, difference: null,
        because: `${held.name} was searched and carries no entry for this prediction. That is a search that found nothing, not a measurement of zero.` };
    }
    if (observation.observed === null) {
      return { ...base, outcome: "inconclusive", observed: null, difference: null,
        because: observation.searched === null
          ? `${held.name} has an entry for this prediction but no value in it.`
          : `Not found in ${observation.searched}. This search did not find it, which is not a finding that it is absent.` };
    }
    if (statement.predicted === null) {
      // Kept and counted, because a qualitative prediction that turned out wrong is still a result;
      // it is just not one arithmetic can settle.
      return { ...base, outcome: "inconclusive", observed: observation.observed, difference: null,
        because: `The frozen prediction states no figure, so the measured ${formatNumber(observation.observed)} cannot be scored against it numerically.` };
    }
    const difference = Math.abs(observation.observed - statement.predicted);
    if (statement.tolerance === null) {
      /*
       * The one place a pass would be easiest and is refused.
       *
       * With no band fixed in advance, "within a few percent" is a judgement made after seeing the
       * answer. The difference is reported so a reader can form their own view; the panel does not
       * form one on their behalf.
       */
      return { ...base, outcome: "inconclusive", observed: observation.observed, difference,
        because: `The frozen prediction stated no tolerance, so agreement cannot be decided. Measured ${formatNumber(observation.observed)} against a predicted ${formatNumber(statement.predicted)}, a difference of ${formatNumber(difference)}.` };
    }
    const inside = difference <= statement.tolerance;
    return { ...base, outcome: inside ? "pass" : "fail", observed: observation.observed, difference,
      because: `${formatNumber(difference)} from the predicted ${formatNumber(statement.predicted)}, against a stated tolerance of ${formatNumber(statement.tolerance)}.` };
  });

  return {
    lines,
    passed: lines.filter((line) => line.outcome === "pass").length,
    failed: lines.filter((line) => line.outcome === "fail").length,
    inconclusive: lines.filter((line) => line.outcome === "inconclusive").length,
    againstRevision: frozen.revision,
    caseMovedOn: moved,
    because: null,
  };
}

/* ------------------------------------------------------------------------------------- the export */

/**
 * The dossier, built from the same score the panel rendered.
 *
 * One code path, deliberately. The requirement is that exported numbers match displayed results, and
 * the reliable way to break that is to assemble the export from the state a second time with slightly
 * different rules. So this calls `scoreFrozen` — the function the table was drawn from — and copies
 * its lines out whole, failures and inconclusives included.
 */
export function dossier(state: ValidationState): Record<string, unknown> {
  const score = scoreFrozen(state);
  return {
    caseID: state.caseID,
    // Named so a reader of the file knows the numbers in it are behind the case on purpose.
    evaluatedAgainstRevision: score.againstRevision,
    currentRevision: state.currentRevision,
    caseMovedOnSinceFreeze: score.caseMovedOn,
    frozen: state.frozen === null ? null : {
      revision: state.frozen.revision,
      at: state.frozen.at,
      sha256: state.frozen.sha256,
      statements: state.frozen.statements.length,
    },
    heldOut: state.heldOut === null ? null : {
      name: state.heldOut.name,
      revealed: state.heldOut.revealed,
      because: state.heldOut.because,
      // Null and empty are different in the export too, or a round trip through the file would lose
      // the distinction the panel worked to keep.
      observations: state.heldOut.observations === null ? null : state.heldOut.observations.length,
    },
    score: {
      passed: score.passed,
      failed: score.failed,
      inconclusive: score.inconclusive,
      because: score.because,
      lines: score.lines.map((line) => ({ ...line })),
    },
  };
}

export function dossierJSON(state: ValidationState): string {
  return JSON.stringify(dossier(state), null, 2);
}

/* -------------------------------------------------------------------------------------- the panel */

const OUTCOME_TONE: Record<Outcome, "good" | "bad" | "warn"> = {
  pass: "good",
  fail: "bad",
  inconclusive: "warn",
};

export function mountValidation(
  body: HTMLElement,
  state: ValidationState | null,
  context: PanelContext,
): PanelHandle {
  const root = el("div", "validation");
  body.append(root);

  if (state === null) {
    root.append(emptyState(
      t("panels.noValidationStateHasBeen") +
      t("panels.whichIsNotTheSame"),
    ));
    return {
      subtitle: () => "no validation",
      compact: () => "Nothing has been frozen or reserved for this case.",
    };
  }

  /** The reveal is a local decision persisted to the workspace; the record itself is unchanged. */
  let revealed = state.heldOut?.revealed === true || context.params["revealHeldOut"] === true;
  let armed = false;
  let exported: string | null = null;
  let saved: string | null = null;
  /*
   * An export is of the score as it stood, so revealing invalidates it.
   *
   * Exporting a sealed record and then revealing it left both on screen: chips reading
   * "1 PASSED 1 FAILED", and beneath them a dossier saying "0 passed, 0 failed, 2 inconclusive" under
   * a note promising it "carries the score above, line for line, including the failures". Dropping it
   * is right rather than recomputing silently, because the reader asked to export one thing and the
   * thing changed; they can ask again.
   */
  const dropExport = (): void => {
    exported = null;
    saved = null;
  };

  const current = (): ValidationState =>
    state.heldOut === null ? state : { ...state, heldOut: { ...state.heldOut, revealed } };

  function render(): void {
    root.replaceChildren();
    const now = current();
    const score = scoreFrozen(now);

    /* --------------------------------------------------------------------------------- the freeze */

    const freeze = el("div", "validation-freeze");
    freeze.append(label("frozen prediction"));
    if (now.frozen === null) {
      freeze.append(chip("NOT FROZEN", "bad"));
      freeze.append(el("p", "validation-unknown",
        t("panels.nothingHasBeenFrozenFor")));
    } else {
      /*
       * Green only where the freeze can be checked.
       *
       * The chip said FROZEN in green and the sentence two lines below it said "no digest was kept,
       * so what is scored cannot be checked against what was frozen" — a reassuring mark directly
       * above the reason it is not reassuring. A freeze with no digest is a claim in the record that
       * nothing can test, which is not the same kind of fact as one that can be.
       */
      freeze.append(now.frozen.sha256 === null
        ? chip(`FROZEN AT ${now.frozen.revision}, UNCHECKABLE`, "warn")
        : chip(`FROZEN AT ${now.frozen.revision}`, "good"));
      freeze.append(el("span", "validation-detail",
        now.frozen.at === null ? t("panels.noTimeRecorded") : t("panels.frozen", { at: now.frozen.at })));
      freeze.append(el(
        "span",
        now.frozen.sha256 === null ? "validation-unknown" : "validation-detail",
        // Without a digest nobody can check that what is being scored is what was frozen, which is
        // the only thing the freeze was for.
        now.frozen.sha256 === null
          ? t("panels.noDigestWasKeptSo")
          : t("panels.sha256", { slice: now.frozen.sha256.slice(0, 16) }),
      ));
      if (score.caseMovedOn) {
        /*
         * Said in the loudest place on the panel.
         *
         * "Evaluation uses the frozen version" is an acceptance clause, and a reader looking at a score
         * has to be able to see that it is behind the case on purpose — otherwise the first person to
         * notice the mismatch reports it as a stale panel.
         */
        freeze.append(chip("CASE HAS MOVED ON", "warn"));
        freeze.append(el("p", "validation-note",
          t("panels.theCaseIsNowAt", { currentRevision: String(now.currentRevision) }) +
          t("panels.deliberatelyBecauseThatIsThe", { revision: now.frozen.revision })));
      }
    }
    root.append(freeze);

    /* --------------------------------------------------------------------------------- the reveal */

    const reveal = el("div", "validation-reveal");
    reveal.append(label("held-out evidence"));
    if (now.heldOut === null) {
      reveal.append(el("p", "validation-unknown",
        t("panels.noRecordHasBeenReserved")));
    } else {
      reveal.append(el("span", "validation-detail", now.heldOut.name));
      reveal.append(revealed ? chip("REVEALED", "good") : chip("SEALED", "warn"));

      const button = el(
        "button",
        "validation-reveal-button",
        revealed ? t("panels.revealed") : armed ? t("panels.pressAgainToReveal") : t("panels.reveal", { name: now.heldOut.name }),
      ) as HTMLButtonElement;
      button.type = "button";
      if (armed) button.dataset["armed"] = "true";

      /*
       * Why this control is refused, said inline rather than by greying out.
       *
       * Three different reasons, and they are not interchangeable: nothing frozen means revealing
       * would destroy the test; no observations means there is nothing here to reveal; already
       * revealed means the press would do nothing. A single disabled button says none of them.
       */
      const refusal =
        revealed
          ? t("panels.alreadyRevealedThisCannotBe")
          : now.frozen === null
            ? t("panels.nothingIsFrozenSoRevealing")
            : now.heldOut.observations === null
              ? t("panels.isNamedButIsNot", { name: now.heldOut.name })
              : null;

      if (refusal !== null) {
        button.disabled = true;
        button.setAttribute("aria-disabled", "true");
      } else {
        button.addEventListener("click", () => {
          // Two presses on one button. A Tauri webview implements no `WKUIDelegate`, so a `confirm`
          // here would return without asking anybody anything and the reveal would be unguarded.
          if (!armed) {
            armed = true;
            render();
            return;
          }
          armed = false;
          revealed = true;
          // The exported dossier was of the sealed score; it is not of this one.
          dropExport();
          context.setParams({ ...context.params, revealHeldOut: true });
          render();
        });
      }
      reveal.append(button);
      if (refusal !== null) reveal.append(el("span", "validation-why", refusal));
      else if (armed) {
        reveal.append(el("span", "validation-why",
          t("panels.revealingEndsTheBlindTest")));
      }
      if (!revealed && now.heldOut.because !== null) {
        reveal.append(el("p", "validation-note", now.heldOut.because));
      }
      if (now.heldOut.observations !== null && now.heldOut.observations.length === 0) {
        reveal.append(el("p", "validation-unknown",
          t("panels.isPresentAndCarriesNo", { name: now.heldOut.name })));
      }
    }
    root.append(reveal);

    /* ---------------------------------------------------------------------------------- the score */

    const card = el("div", "validation-score");
    card.append(label("prediction score"));
    if (score.because !== null) {
      card.append(el("p", "validation-unknown", score.because));
    } else {
      const summary = el("div", "validation-summary");
      summary.append(chip(`${score.passed} PASSED`, "good"));
      // Failures are chipped in the summary, not counted away in a footnote.
      summary.append(chip(`${score.failed} FAILED`, score.failed > 0 ? "bad" : "plain"));
      summary.append(chip(`${score.inconclusive} INCONCLUSIVE`, score.inconclusive > 0 ? "warn" : "plain"));
      summary.append(el("span", "validation-detail",
        t("panels.scoredAgainst", { value: score.againstRevision ?? t("panels.anUnnamedRevision") })));
      card.append(summary);
      card.append(el("p", "validation-note",
        // Said out loud, because a viewer's first instinct on seeing three outcome kinds is to look
        // for the control that shows only the good one.
        t("panels.everyFrozenStatementIsListed") +
        t("panels.inconclusiveIsAThirdOutcome")));

      for (const line of score.lines) {
        const entry = el("div", "validation-line");
        entry.dataset["outcome"] = line.outcome;
        entry.dataset["statementId"] = line.statementID;
        const head = el("div", "validation-line-head");
        head.append(chip(line.outcome.toUpperCase(), OUTCOME_TONE[line.outcome]));
        head.append(el("span", "validation-line-text", line.text));
        entry.append(head);

        const numbers = el("div", "validation-numbers");
        const pair = (name: string, value: number | null, unit: string | null, missing: string): void => {
          numbers.append(el("span", "validation-number-name", name));
          numbers.append(el(
            "span",
            value === null ? "validation-unknown" : "validation-number",
            value === null ? missing : `${formatNumber(value)}${unit === null ? "" : ` ${unit}`}`,
          ));
        };
        pair(t("panels.predicted"), line.predicted, line.unit, t("panels.noFigureWasPredicted"));
        pair(t("panels.observed"), line.observed, line.unit, t("panels.notMeasuredHere"));
        pair(t("panels.difference"), line.difference, line.unit, t("panels.noDifferenceCanBeTaken"));
        // The tolerance, spelled out when absent, because "no tolerance" is why an outcome is
        // inconclusive rather than a pass.
        pair(t("panels.tolerance"), line.tolerance, line.unit, t("panels.noneWasStatedInAdvance"));
        entry.append(numbers);
        entry.append(el("p", "validation-because", line.because));
        card.append(entry);
      }
    }
    root.append(card);

    /* --------------------------------------------------------------------------------- the export */

    const exportBox = el("div", "validation-export");
    exportBox.append(label("dossier"));
    const button = el("button", "validation-export-button", t("panels.exportDossier")) as HTMLButtonElement;
    button.type = "button";
    button.addEventListener("click", () => {
      // Built from `scoreFrozen`, the same call the table above was drawn from. There is no second
      // assembly of these numbers to drift from the first.
      exported = dossierJSON(current());
      saved = download(`${now.caseID}-dossier.json`, exported);
      render();
    });
    exportBox.append(button);
    exportBox.append(el("span", "validation-note",
      t("panels.theDossierCarriesTheScore")));
    if (saved !== null) exportBox.append(el("p", "validation-detail", saved));
    if (exported !== null) {
      /*
       * The bytes, on screen.
       *
       * A download in an embedded webview may be silently discarded, and a reader who has to trust
       * that the file matched the table has been given nothing. Showing the exact exported text means
       * the claim "exported numbers match displayed results" can be checked by looking.
       */
      const shown = el("pre", "validation-exported");
      shown.textContent = exported;
      exportBox.append(shown);
    }
    root.append(exportBox);
  }

  render();

  return {
    subtitle: () => {
      const score = scoreFrozen(current());
      if (score.because !== null) return "nothing scored";
      return `${score.passed}/${score.lines.length} passed · ${score.failed} failed · ${score.inconclusive} inconclusive`;
    },
    compact: () => {
      const now = current();
      const score = scoreFrozen(now);
      if (now.frozen === null) return "Nothing is frozen for this case, so no prediction can be scored.";
      return (
        `Frozen at ${now.frozen.revision}: ${score.passed} passed, ${score.failed} failed, ` +
        `${score.inconclusive} inconclusive.`
      );
    },
    react: (selection) => {
      // Highlight the statement a selected call fed, in place.
      if (selection === null || selection.kind !== "call") return;
      const wanted = (state.frozen?.statements ?? [])
        .filter((statement) => statement.fromCallIDs.includes(selection.callID))
        .map((statement) => statement.statementID);
      for (const line of root.querySelectorAll<HTMLElement>(".validation-line")) {
        const id = line.dataset["statementId"] ?? "";
        if (wanted.includes(id)) line.dataset["active"] = "true";
        else delete line.dataset["active"];
      }
    },
  };
}

/**
 * Hand the reader a file, and say plainly when the runtime would not.
 *
 * Returns the sentence the panel shows. A webview that discards the download must not leave the
 * reader believing a file was written, so the failure is reported rather than swallowed — and the
 * exported text is on screen either way.
 */
function download(name: string, text: string): string {
  const bytes = new TextEncoder().encode(text).length;
  try {
    const anchor = document.createElement("a") as HTMLAnchorElement & { click?: () => void };
    if (typeof URL.createObjectURL !== "function" || typeof anchor.click !== "function") {
      return `This runtime offers no file download. The exact ${bytes} bytes are below.`;
    }
    const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return `Wrote ${name}, ${bytes} bytes.`;
  } catch (error) {
    return `The download failed (${error instanceof Error ? error.message : String(error)}). The exact ${bytes} bytes are below.`;
  }
}

/**
 * The panel, as the dock sees it.
 *
 * `expresses: ["call"]` so a frozen statement can be reached from the execution that produced it —
 * the link that makes "the evaluation used the frozen version" checkable rather than asserted.
 */
export const validationPanel: PanelDefinition = {
  type: "validation",
  get name() {
    return "Validation and export";
  },
  minWidth: 320,
  minHeight: 260,
  expresses: ["call"],
  mount(body, context) {
    const run = context.run as unknown as Record<string, unknown> | null;
    const supplied = context.params["validation"] ?? run?.["validation"];
    return mountValidation(body, readValidation(supplied), context);
  },
};
