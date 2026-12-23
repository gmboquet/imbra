import { element } from "./panel-frame.js";
import { t } from "./i18n.js";

export interface ProjectQuestion {
  title: string;
  label: string;
  initial?: string;
  multiline?: boolean;
  confirm: string;
  explanation: string;
  /** Return a validation error to keep the question and entered text visible. */
  accept(value: string): string | null;
  cancel?(): void;
}

const active = new WeakMap<HTMLElement, () => void>();
export const dismissProjectQuestion = (host: HTMLElement): void => active.get(host)?.();

/** An inline, non-modal question: no native browser prompt is required by the desktop host. */
export function projectQuestion(host: HTMLElement, question: ProjectQuestion, opener: HTMLElement | null): void {
  dismissProjectQuestion(host);
  const form = element("form", "wb-field-block wb-project-question");
  form.setAttribute("role", "dialog");
  form.setAttribute("aria-label", question.title);
  form.setAttribute("aria-modal", "false");
  const title = element("h3", "wb-section-title", question.title);
  const description = element("p", "wb-note", question.explanation);
  const field = question.multiline ? element("textarea", "wb-textarea") : element("input", "wb-input");
  if (question.multiline) (field as HTMLTextAreaElement).rows = 6;
  if (!question.multiline) field.setAttribute("type", "text");
  field.value = question.initial ?? "";
  field.setAttribute("aria-label", question.label);
  field.setAttribute("aria-required", "true");
  const error = element("p", "wb-note");
  error.setAttribute("role", "alert");
  const actions = element("div", "wb-field-top");
  const confirm = element("button", "wb-button", question.confirm);
  confirm.type = "submit";
  const cancel = element("button", "wb-link", t("project.cancel"));
  cancel.type = "button";
  const close = (cancelled = false): void => {
    active.delete(host); host.replaceChildren();
    if (cancelled) question.cancel?.();
    opener?.focus();
  };
  active.set(host, () => close(true));
  cancel.addEventListener("click", () => close(true));
  const accept = (): void => {
    const value = field.value.trim();
    const message = value === "" ? `Enter ${question.label.toLowerCase()}.` : question.accept(value);
    if (message !== null) {
      error.textContent = message;
      field.setAttribute("aria-invalid", "true");
      field.focus();
      return;
    }
    close();
  };
  field.addEventListener("input", () => { field.removeAttribute("aria-invalid"); error.textContent = ""; });
  form.addEventListener("submit", (event) => { event.preventDefault(); accept(); });
  form.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); }
    else if (question.multiline && event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault(); accept();
    }
  });
  actions.append(confirm, cancel);
  const fieldLabel = element("label", "wb-field-block", question.label);
  fieldLabel.append(field);
  form.append(title, description, fieldLabel, error, actions);
  host.replaceChildren(form);
  field.focus();
  field.setSelectionRange(0, field.value.length);
}
