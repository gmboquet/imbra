import { element } from "./panel-frame.js";
import { t } from "./i18n.js";

/** Editable input supplied by a caller, never an admission or a producer result. */
export interface ScientificDraft<T> {
  values: T;
  origin: string;
  kind: "user" | "project" | "example";
}

interface DraftControls<T> {
  exampleName: string;
  read(): T;
  replace(values: T): void;
  empty(): T;
  initial?: ScientificDraft<T>;
}

/**
 * Keep form input origin apart from result provenance. Resetting a form is local and reversible;
 * it neither dispatches a request nor changes a Knowledge record. Capture the origin when a real
 * request is sent so later edits cannot relabel the response as evidence from another source.
 */
export function scientificDraft<T>(form: HTMLFormElement, options: DraftControls<T>): {
  element: HTMLElement;
  receipt: HTMLElement;
  edited(): void;
  submitted(): void;
} {
  const example = structuredClone(options.read());
  const exampleOrigin = `Imbra built-in ${options.exampleName}`;
  const emptyOrigin = "Empty draft; enter your own inputs";
  let origin = options.initial?.origin ?? exampleOrigin;
  let kind = options.initial?.kind ?? "example";
  let edited = false;
  let previous: { values: T; origin: string; kind: typeof kind; edited: boolean } | null = null;
  const root = element("section", "scientific-draft");
  root.setAttribute("aria-label", t("research.inputOriginAndDraftActions"));
  const status = element("p", "scientific-draft-origin");
  status.setAttribute("role", "status");
  const note = element("p", "scientific-draft-note");
  const actions = element("div", "scientific-draft-actions");
  const load = element("button", "scientific-draft-action", t("research.loadExample"));
  const clear = element("button", "scientific-draft-action", t("research.clearInputs"));
  const restore = element("button", "scientific-draft-action", t("research.restorePreviousDraft"));
  for (const button of [load, clear, restore]) button.type = "button";
  restore.disabled = true;
  restore.title = t("research.availableAfterLoadingAnExample");
  actions.append(load, clear, restore);
  root.append(status, note, actions);
  const receipt = element("p", "scientific-draft-receipt");
  receipt.setAttribute("role", "status");
  receipt.hidden = true;
  const describe = (): string => (edited ? t("research.editedDraft", { value: kind === "example" ? t("research.example") : kind === "project" ? t("research.projectInput") : t("research.userInput"), origin }) : t("research.draft", { value: kind === "example" ? t("research.example") : kind === "project" ? t("research.projectInput") : t("research.userInput"), origin }));
  const paint = (): void => {
    status.textContent = describe();
    load.disabled = kind === "example" && origin === exampleOrigin && !edited;
    load.title = load.disabled ? t("research.thisBuiltInExampleIs") : t("research.loadTheBuiltInExample");
    clear.disabled = kind === "user" && origin === emptyOrigin && !edited;
    clear.title = clear.disabled ? t("research.inputsAreAlreadyEmpty") : t("research.clearTheseInputsThePrevious");
    note.textContent = (kind === "example"
      ? t("research.illustrativeInputsSuppliedByImbra")
      : t("research.editableInputsTheirSourceLabel")) +
      t("research.runningThisFormDoesNot");
  };
  const replace = (values: T, nextOrigin: string, nextKind: typeof kind): void => {
    previous = { values: structuredClone(options.read()), origin, kind, edited };
    options.replace(structuredClone(values));
    origin = nextOrigin;
    kind = nextKind;
    edited = false;
    receipt.hidden = true;
    receipt.textContent = "";
    restore.disabled = false;
    restore.title = t("research.restoreTheInputsPresentBefore");
    paint();
  };
  load.addEventListener("click", () => {
    if (!load.disabled) replace(example, exampleOrigin, "example");
  });
  clear.addEventListener("click", () => {
    if (!clear.disabled) replace(options.empty(), emptyOrigin, "user");
  });
  restore.addEventListener("click", () => {
    if (previous === null) return;
    const saved = previous;
    // Reversible in both directions: a second restore returns to the draft just replaced.
    replace(saved.values, saved.origin, saved.kind);
    edited = saved.edited;
    paint();
  });
  const changed = (): void => { if (!edited) { edited = true; paint(); } };
  form.addEventListener("input", changed);
  form.addEventListener("change", changed);
  if (options.initial !== undefined) options.replace(structuredClone(options.initial.values));
  paint();
  return {
    element: root,
    receipt,
    edited: changed,
    submitted(): void {
      receipt.textContent = t("research.lastSubmittedInputsGatewayResponse", { describe: describe() });
      receipt.hidden = false;
    },
  };
}
