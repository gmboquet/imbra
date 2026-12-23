import { scopeSummary } from "./record-scope.js";
import { chip, element, emptyState, errorState, listOf, textOf, type PanelContext, type PanelDefinition } from "./panel-frame.js";
import { t } from "./i18n.js";

/**
 * What this workspace records about how its results were made, and what happens when they are made again.
 *
 * **The seven verdicts are not a pass/fail split, and pooling them would destroy the point.** Only
 * `reproduced` says the result came back identical. `differs` is a defect. But `version_moved`,
 * `input_changed`, `not_registered` and `not_deterministic` are all statements about the *record*
 * rather than about the result: the code changed, the inputs changed, nobody registered the operator,
 * or the operator is not expected to agree with itself. A bar chart of "N reproduced, M failed" turns
 * four different situations into a failure, and three of them are not.
 *
 * **`version_moved` is the one most worth reading.** It says a difference now would be explained by
 * the code having changed, so re-running proves nothing either way — which is exactly the case where
 * a green tick would be most misleading. This workspace is full of them, and that is correct: an
 * operator's behaviour changed and its version was bumped to say so.
 *
 * **Re-running is bounded and the bound is stated.** Asking for everything wedged the daemon for
 * minutes and the client reported only that the gateway did not answer, which reads as a broken
 * server rather than as a request nobody should make.
 */

export interface Derivation {
  outputRef: string;
  operator: string;
  operatorVersion: string;
  outputDigest?: string;
}

export interface Ran {
  outputRef: string;
  verdict: string;
  digest: string | null;
  because: string;
}

export interface RerunReply {
  ran: Ran[];
  counts: Record<string, number>;
  says: string;
}

export interface ReproducibilityOptions {
  derivations?(): Promise<{ derivations: unknown[]; count: number; because: string }>;
  rerun?(refs: string[]): Promise<RerunReply | { code: string; message: string }>;
}

/** How many to send at once. The daemon's own cap is 200; this stays well inside it. */
const BATCH = 25;

/**
 * What each verdict means, and how it should read.
 *
 * `reproduced` is the only good one. `differs` is the only bad one. The rest are neither — they are
 * the record saying it cannot answer the question, and colouring them as failures would teach people
 * that most of their work is broken when what is true is that most of it has not been tested.
 */
const VERDICTS: Record<string, { tone: "plain" | "warn" | "bad" | "good"; means: string }> = {
  reproduced: { tone: "good", means: "ran again and came back byte for byte identical" },
  differs: { tone: "bad", means: "ran again and came back different, with nothing to explain it" },
  input_changed: { tone: "warn", means: "an input is not what it was, so a difference says nothing about the operator" },
  version_moved: { tone: "warn", means: "made by a version the registry no longer holds, so re-running proves nothing either way" },
  not_registered: { tone: "plain", means: "the operator is not registered here, so there is nothing to run" },
  not_deterministic: { tone: "plain", means: "this operator is not expected to agree with itself" },
  not_reproducible: { tone: "warn", means: "the record is missing something it would need" },
  // Not the daemon's word: the panel's, for a result the reply listed as run and gave no verdict for.
  verdict_not_stated: { tone: "warn", means: "the reply lists these as run and gives no verdict, so nothing here says how they came back" },
};

const object = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export function readDerivations(raw: unknown): Derivation[] {
  const list = Array.isArray(raw) ? raw : object(raw) && Array.isArray(raw["derivations"]) ? raw["derivations"] : [];
  return list.flatMap((item): Derivation[] => {
    if (!object(item)) return [];
    const ref = typeof item["outputRef"] === "string" ? item["outputRef"] : "";
    const operator = typeof item["operator"] === "string" ? item["operator"] : "";
    // A derivation with no operator names nothing that could be run, and listing it as a row with a
    // blank operator would read as an operator called nothing rather than as a record with a hole.
    if (ref === "" || operator === "") return [];
    return [{
      outputRef: ref,
      operator,
      operatorVersion: typeof item["operatorVersion"] === "string" ? item["operatorVersion"] : "unversioned",
      ...(typeof item["outputDigest"] === "string" ? { outputDigest: item["outputDigest"] } : {}),
    }];
  });
}

export function mountReproducibility(
  body: HTMLElement,
  options: ReproducibilityOptions,
  _context: PanelContext,
): { subtitle(): string; destroy(): void } {
  const stage = element("div", "wb-stage repro");
  body.append(stage);
  const scope = element("p", "record-scope muted", scopeSummary(undefined)); stage.append(scope);
  let subtitle = "reading…";

  if (options.derivations === undefined) {
    stage.append(emptyState(
      t("panels.thisGatewayRecordsNothingAbout") +
      t("panels.anyOfThemCouldBe")));
    subtitle = "no record here";
    return { subtitle: () => subtitle, destroy: () => stage.remove() };
  }

  /*
   * One re-run at a time, enforced here rather than trusted.
   *
   * This is the costly click in the workbench: each re-run may re-read files, and the store's own
   * note records that too many at once "wedged the daemon for minutes and made every other route time
   * out". A double-click sent fifty.
   */
  let running = false;
  const summary = element("p", "repro-says", t("panels.reading"));
  const groups = element("div", "repro-groups");
  const answer = element("div", "repro-answer");
  stage.append(summary, groups, answer);

  /** The re-run reply's own list, read the way `readDerivations` reads the other one. */
  const readRan = (raw: unknown): Ran[] =>
    listOf(raw).items.flatMap((item): Ran[] => {
      if (typeof item !== "object" || item === null) return [];
      const r = item as Record<string, unknown>;
      // Kept without a verdict rather than dropped: dropped, a result that ran was counted as one
      // that never came back.
      return [{
        outputRef: typeof r["outputRef"] === "string" ? r["outputRef"] : "an unnamed result",
        verdict: typeof r["verdict"] === "string" && r["verdict"] !== "" ? r["verdict"] : "verdict_not_stated",
        digest: typeof r["digest"] === "string" ? r["digest"] : null,
        because: typeof r["because"] === "string" ? r["because"] : "",
      }];
    });

  const show = (reply: RerunReply, asked: number): void => {
    answer.replaceChildren();
    /*
     * No list of what ran is not a list of nothing. Read as empty it headlined "0 NOT TESTABLE BY
     * RE-RUNNING" over "3 asked for and 0 came back" — a verdict about the batch, from a reply that
     * gave none.
     */
    if (listOf(reply.ran).absent) {
      answer.append(chip("NO RUNS RETURNED", "warn"), element("p", "repro-why",
        textOf(reply.says) ?? t("panels.theReplyCarriedNoList2")));
      subtitle = "no runs returned";
      return;
    }
    const ran = readRan(reply.ran);
    // Built from the verdicts, so an omitted `counts` cannot throw after the answer has rendered.
    const tally = new Map<string, number>();
    for (const item of ran) tally.set(item.verdict, (tally.get(item.verdict) ?? 0) + 1);
    const kinds = [...tally].filter(([, n]) => n > 0);
    const reproduced = ran.filter((r) => r.verdict === "reproduced").length;
    const differs = ran.filter((r) => r.verdict === "differs").length;
    /*
     * The headline names the untested share, not a pass rate.
     *
     * "0 of 10 reproduced" is true and reads as total failure; what happened is that ten results were
     * made by code that has since changed, which nothing can test by re-running.
     */
    /*
     * Counted from the verdicts, not by subtracting one reply field from another.
     *
     * `ran.length - reproduced - differs` mixed `ran` with `counts`, and the panel's own note says
     * the two legitimately differ in length because a re-run pulls in what it depends on. An omitted
     * `counts` made every result "not testable"; a `counts` covering the closure made the figure
     * negative and the subtitle read "13 of 10 reproduced".
     */
    // A result with no verdict is not one that cannot be tested; it is one the reply said nothing about.
    const unstated = ran.filter((r) => r.verdict === "verdict_not_stated").length;
    const untestable = ran.filter((r) => r.verdict !== "reproduced" && r.verdict !== "differs" && r.verdict !== "verdict_not_stated").length;
    answer.append(chip(
      differs > 0 ? `${differs} DIFFER`
        : reproduced === ran.length && ran.length > 0 ? `${reproduced} REPRODUCED`
        : untestable > 0 || unstated === 0 ? `${untestable} NOT TESTABLE BY RE-RUNNING`
        : `${unstated} WITHOUT A VERDICT`,
      differs > 0 ? "bad" : untestable === 0 && unstated === 0 && ran.length > 0 ? "good" : "warn",
    ));
    answer.append(element("p", "repro-why", textOf(reply.says) ?? t("panels.theReplyCarriedNoSummary")));
    if (ran.length > asked) {
      // Said, because asking for four and getting ten back looks like a bug until you know that a
      // derivation pulls in what it depends on.
      answer.append(element("p", "repro-why",
        t("panels.askedForRunADerivation", { asked, length: ran.length }) +
        t("panels.whatItWasBuiltFrom")));
    } else if (ran.length < asked) {
      /*
       * And the other way, which was silent.
       *
       * Ask for 25 and get 3 back, and the chips read "3 REPRODUCED" over "3 of 3 reproduced" with
       * nothing saying the other 22 never came back — a verdict about a twelfth of what was asked,
       * indistinguishable from a verdict about all of it. The opposite case is narrated two lines up.
       */
      answer.append(element("p", "repro-why",
        t("panels.askedForAndCameBack", { asked, length: ran.length, value: asked - ran.length }) +
        t("panels.inThisResultAtAll")));
    }
    for (const [verdict, n] of kinds) {
      const known = VERDICTS[verdict];
      const line = element("div", "repro-kind");
      line.append(chip(`${n} ${verdict.replace(/_/g, " ")}`, known?.tone ?? "plain"));
      line.append(element("p", "repro-why", known?.means ?? t("panels.noDescriptionOfThisVerdict")));
      answer.append(line);
    }
    // One worked example per verdict, because the count says what happened and the sentence says why.
    const seen = new Set<string>();
    for (const item of ran) {
      if (seen.has(item.verdict)) continue;
      seen.add(item.verdict);
      const line = element("div", "repro-example");
      line.append(element("span", "repro-ref", item.outputRef.slice(0, 28)));
      line.append(element("p", "repro-why", item.because));
      answer.append(line);
    }
    /*
     * The same count the headline makes, not a pass rate.
     *
     * "0 of 10 reproduced" is the exact phrasing the comment above says must not be shown: it reads
     * as total failure where the truth is that ten results were made by code that has since changed,
     * which re-running cannot test either way.
     */
    subtitle = differs > 0 ? `${differs} differ`
      : untestable > 0 ? `${untestable} not testable`
      : unstated > 0 ? `${unstated} without a verdict`
      : `${reproduced} of ${ran.length} reproduced`;
  };

  void options.derivations()
    .then((read) => {
      scope.textContent = scopeSummary((read as { scope?: unknown }).scope);
      const items = readDerivations(read);
      summary.textContent = read.because;
      if (items.length === 0) {
        groups.replaceChildren(emptyState(read.because));
        // Looked, found none — which the no-route branch above must not be able to say.
        subtitle = "nothing recorded";
        return;
      }
      subtitle = `${items.length} recorded`;
      // Grouped by operator and version, because that pair is what decides whether re-running can
      // mean anything: same version is a test, a moved version is not.
      const byOperator = new Map<string, Derivation[]>();
      for (const item of items) {
        const key = `${item.operator} ${item.operatorVersion}`;
        byOperator.set(key, [...(byOperator.get(key) ?? []), item]);
      }
      groups.replaceChildren();
      for (const [key, list] of [...byOperator].sort((a, b) => b[1].length - a[1].length)) {
        const line = element("div", "repro-group");
        line.append(element("span", "repro-op", key));
        line.append(element("span", "repro-n", (list.length === 1 ? t("panels.result", { toLocaleString: list.length.toLocaleString("en") }) : t("panels.results", { toLocaleString: list.length.toLocaleString("en") }))));
        if (options.rerun !== undefined) {
          const go = element("button", "repro-go", t("panels.reRun", { min: Math.min(BATCH, list.length) }));
          go.setAttribute("type", "button");
          go.addEventListener("click", () => {
            if (running) return;
            running = true;
            for (const other of groups.querySelectorAll("button")) (other as HTMLButtonElement).disabled = true;
            const refs = list.slice(0, BATCH).map((d) => d.outputRef);
            answer.replaceChildren(element("p", "repro-why", t("panels.reRunning", { length: refs.length })));
            void options.rerun!(refs)
              .then((reply) => {
                if ("code" in reply) {
                  answer.replaceChildren(chip("DECLINED", "warn"), element("p", "repro-why", reply.message));
                  // The `.catch` below carries a comment about exactly this; its `.then` sibling was
                  // missed, so a declined second run kept the first run's "1 differ" in the title bar.
                  subtitle = "re-run declined";
                  return;
                }
                show(reply, refs.length);
              })
              .catch(() => {
                answer.replaceChildren(errorState(t("panels.theyCouldNotBeRe"), "POST v1/derivations/rerun" /* i18n-exempt: an identifier, the same in every language */));
                // `show` sets the subtitle from the verdicts, so a failed second run would otherwise
                // leave the first run's "3 differ" standing over "They could not be re-run."
                subtitle = "could not be re-run";
              })
              .finally(() => {
                running = false;
                for (const other of groups.querySelectorAll("button")) (other as HTMLButtonElement).disabled = false;
              });
          });
          line.append(go);
        }
        groups.append(line);
      }
      if (options.rerun !== undefined) {
        groups.append(element("p", "repro-why",
          t("panels.reRunningIsCappedAt", { BATCH }) +
          t("panels.resultsAndWouldHoldThe", { toLocaleString: items.length.toLocaleString("en") }) +
          t("panels.likeAFailureRatherThan")));
      }
    })
    .catch(() => {
      stage.replaceChildren(errorState(t("panels.theDerivationRecordCouldNot"), t("panels.getV1Derivations")));
      subtitle = "could not be read";
    });

  return { subtitle: () => subtitle, destroy: () => stage.remove() };
}

export const reproducibilityPanel: PanelDefinition = {
  type: "reproducibility",
  get name() {
    return "Made again";
  },
  minWidth: 300,
  minHeight: 260,
  expresses: [],
  mount(body, context) {
    const options = (context.params["reproducibility"] ?? {}) as ReproducibilityOptions;
    return mountReproducibility(body, options, context);
  },
};
