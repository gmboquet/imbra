import type { KnowledgeClaim } from "./workbench-models.js";
import { t } from "./i18n.js";
import { claimStanding } from "./app/support.js";
import { deletionWarning } from "./admin-model.js";
import { runOfEvidence } from "./info-view.js";
import { claimExtras, readClaim } from "./claim-shape.js";
import { retireControl } from "./retire-control.js";
import { externalLink } from "./external-link.js";

/**
 * One row of Info › Facts: what a stored fact says, where it came from, and what can be done to it.
 *
 * The same facts were listed twice — here and in Settings › Stored knowledge — each titled with the
 * statement exactly as stored, which for a passage of a grid was two thousand characters of numbers.
 * This is now the one list. A shaped statement leads with one line saying what it is (see
 * `claim-shape.ts`); the source is the file by name, not the recorder every indexed fact cites; and
 * the row's controls sit together in one row, Retire beside Correct, so a wrong fact can be removed
 * where it was found.
 */

/** A source that names who recorded a reading or where a fact was remembered, rather than a file. */
const idLike = (value: string): boolean => /^[a-z][a-z0-9+.-]*:\/\//i.test(value) || /^remembered:/.test(value);

/** The file a fact was read from, as a person would name it; null for a fact remembered from a chat. */
export function fileNameOf(claim: Pick<KnowledgeClaim, "source" | "source_path">): string | null {
  const source = claim.source?.trim() ?? "";
  if (source !== "" && !idLike(source)) return source;
  const path = claim.source_path?.trim() ?? "";
  return path === "" ? null : path.split(/[\\/]/).pop() || path;
}

/**
 * Where a fact came from and what it stands on, in one line: "read from porosity.csv · current".
 *
 * The file by its name, never the recorder: every fact read from a file cites `agent://runtime:indexer`,
 * which says who did the reading and nothing about where it was read.
 */
export function claimOrigin(claim: KnowledgeClaim): string {
  const name = fileNameOf(claim);
  const decoded = claim.basis === "decoded";
  const where = name !== null
    ? (decoded || !claim.basis ? t("info.readFrom", { name }) : t("info.fromFile", { name }))
    : runOfEvidence(claim.evidence_ids) !== null ? t("info.rememberedInChat") : null;
  const standing = claimStanding(claim.state, claim.confidence, claim.basis, claim.described_by, claim.modality, name !== null && decoded);
  // Which recogniser read it, which only Settings said: a recognised page is only as good as that.
  const by = claim.basis === "recognized" && claim.recognized_by ? t("info.recognisedBy", { name: claim.recognized_by }) : null;
  // Label semantic matches alongside the source so readers can explain a result without a keyword match.
  const meaning = claim.found_by === "meaning" ? t("info.foundByMeaning") : null;
  return [where, standing, by, meaning].filter((part): part is string => !!part).join(" · ");
}

/**
 * The facts that other facts rest on, and the warning each one's Retire control carries.
 *
 * A fact others cite is not safe to retire without saying so: their lineage would point at nothing.
 * Settings computed this over the window the workbench carries, and so does this.
 */
export function retireWarnings(claims: readonly Pick<KnowledgeClaim, "claim_id" | "evidence_ids">[]): Map<string, string> {
  const citing = new Map<string, string[]>();
  for (const claim of claims) {
    for (const cited of claim.evidence_ids ?? []) {
      if (cited !== claim.claim_id) citing.set(cited, [...(citing.get(cited) ?? []), claim.claim_id]);
    }
  }
  const warnings = new Map<string, string>();
  for (const claim of claims) {
    const dependents = citing.get(claim.claim_id);
    if (!dependents) continue;
    const warning = deletionWarning(claim.claim_id, dependents.map((id) => ({ id, provenance: [claim.claim_id] })));
    if (warning) warnings.set(claim.claim_id, warning);
  }
  return warnings;
}

export interface FactRowContext {
  /** The fact a Retire press has armed, so its control is still drawn armed after a redraw. */
  armed: string | null;
  /** What retiring this one would orphan, when other facts rest on it. */
  warning: string | null;
}

const span = (text: string, className: string): HTMLSpanElement => {
  const node = document.createElement("span");
  node.className = className;
  node.textContent = text;
  return node;
};

const action = (text: string, data: Record<string, string>): HTMLButtonElement => {
  const button = document.createElement("button");
  button.type = "button";
  // A list row's controls: the small size, so a fact is its line and its source rather than its buttons.
  button.className = "secondary button-small";
  button.textContent = text;
  Object.assign(button.dataset, data);
  return button;
};

/** Longer than three lines of the list at its usual width. */
const LONG_FACT = 400;

/*
 * A fact the length of a paragraph, held to three lines in the list; pressing it shows the rest.
 *
 * A passage of a page is a paragraph, and the list printed each one whole: six lines a row, the four
 * rows of a fact sheet filling the screen, when the list is for finding the fact rather than reading it.
 * The text itself is what opens, so the row gains nothing to read or aim at.
 */
function holdToLines(title: HTMLElement): void {
  if ((title.textContent ?? "").length <= LONG_FACT) return;
  title.classList.add("fact-long");
  title.tabIndex = 0;
  title.setAttribute("role", "button");
  title.setAttribute("aria-expanded", "false");
  const toggle = (): void => {
    const open = title.classList.toggle("fact-open");
    title.setAttribute("aria-expanded", String(open));
  };
  title.addEventListener("click", toggle);
  title.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggle(); }
  });
}

/**
 * The words a transcript's engine was least sure of, as the claim's limits name them.
 *
 * A voice note's "the staff got re-at 42 centimeters" read in the list like any other sentence, and the
 * engine had put "re" at 53%. The daemon names such words in the limits ("least sure of "re" (53%)…"),
 * and nothing else carries them to the client, so they are read back from that sentence; worded any
 * other way, the row only loses its marks.
 */
export function doubtfulIn(limits: string | null | undefined): Array<{ word: string; percent: number }> {
  const clause = /least sure of (.+?): those words may be misheard/.exec(limits ?? "")?.[1];
  if (!clause) return [];
  return [...clause.matchAll(/"([^"]+)" \((\d{1,3})%\)/g)].map((match) => ({ word: match[1]!, percent: Number(match[2]) }));
}

/** Underline each doubtful word where the text says it, with how sure the engine was on hover. */
function markDoubtful(title: HTMLElement, text: string, doubtful: ReadonlyArray<{ word: string; percent: number }>): void {
  if (doubtful.length === 0) return;
  const escape = (word: string): string => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(${doubtful.map((entry) => escape(entry.word)).join("|")})(?![\\p{L}\\p{N}])`, "gu");
  const pieces: Node[] = [];
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    const word = match[1]!;
    if (start > at) pieces.push(document.createTextNode(text.slice(at, start)));
    const mark = span(word, "doubtful-word");
    mark.title = t("info.doubtfulWord", { percent: doubtful.find((entry) => entry.word === word)?.percent ?? 0 });
    pieces.push(mark);
    at = start + word.length;
  }
  if (pieces.length === 0) return;
  if (at < text.length) pieces.push(document.createTextNode(text.slice(at)));
  title.replaceChildren(...pieces);
}

export function factRow(claim: KnowledgeClaim, context: FactRowContext): HTMLLIElement {
  const item = document.createElement("li");
  item.className = "fact-row";
  item.dataset["claimId"] = claim.claim_id;
  const read = readClaim(claim.statement, { source: claim.source ?? claim.source_path ?? null, payload: claim.payload });
  const title = document.createElement("strong");
  title.textContent = read.line ?? claim.statement;
  markDoubtful(title, read.line ?? claim.statement, doubtfulIn(claim.limits));
  const origin = span(claimOrigin(claim), "muted");
  holdToLines(title);
  item.append(title, ...claimExtras(claim.statement, read), origin);
  /*
   * Where on the web, and when.
   *
   * A page is a reading of a URL at a moment, and the same URL tomorrow may say something else — so a
   * fact taken from one is only checkable if it says which page and which moment. The link opens the
   * page as it is now, which is the check: if it no longer says this, that is the finding.
   */
  if (claim.source_url) {
    const line = span("", "muted claim-web-source");
    // In the person's browser, where the desktop app would otherwise drop a new-window link.
    const link = externalLink(claim.source_url, claim.source_url.replace(/^https?:\/\//, "").slice(0, 64));
    link.title = claim.source_url;
    line.append(link, span(claim.retrieved_at ? t("info.webReadAt", { at: claim.retrieved_at }) : t("info.webNeverDated"), "muted"));
    item.append(line);
  }
  /*
   * What the extractor did not read, on the line that says where the fact was read, for whoever points
   * at it. Printed under the row it was the same sentence under nearly every fact of a document ("The
   * prose as it renders, with the markup removed…"); a recognised picture's caveat is in its text.
   */
  if (claim.limits) origin.title = claim.limits;

  // What the controls are named for: the line the row leads with, so they do not all say the same.
  const names = (read.line ?? claim.statement).replace(/\s+/g, " ").trim().slice(0, 60);
  const actions = document.createElement("div");
  actions.className = "claim-actions";
  if (claim.source_path) {
    actions.append(action(t("info.showInFiles"), {
      openPath: claim.source_path,
      openLabel: claim.source ?? claim.source_path.split("/").pop() ?? claim.source_path,
    }));
  }
  const remembered = runOfEvidence(claim.evidence_ids);
  if (remembered) actions.append(action(t("info.openChat"), { openRun: remembered }));
  const correct = action(t("app.correct2"), { correctClaim: claim.claim_id });
  correct.setAttribute("aria-label", t("app.correct", { slice: names }));
  const retire = retireControl(claim.claim_id, names, context.armed === claim.claim_id, context.warning);
  retire.classList.add("button-small");
  actions.append(correct, retire);
  item.append(actions);
  if (context.warning) {
    const note = span(context.warning, "muted claim-warning");
    note.id = `warn-${claim.claim_id.replace(/[^A-Za-z0-9_-]/g, "_")}`;
    retire.setAttribute("aria-describedby", note.id);
    item.append(note);
  }
  return item;
}
