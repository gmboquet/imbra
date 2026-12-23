import { navigationKey, readNavigation } from "./workspace-navigation.js";
import { ReferenceGateway } from "../mocks/reference-gateway.js";
import { mountImbraApp } from "./app.js";
import { t } from "./i18n.js";

// Load the workbench now and fetch the synthetic research data when its view opens.
const gateway = await ReferenceGateway.fromURL(
  "./dist/vendor/reference-fixtures/application-workbench.valid.json",
  "./dist/vendor/reference-fixtures/research-run.reference.json",
);
const root = document.querySelector<HTMLElement>("#imbra-app");
if (!root) throw new Error("Application root is missing.");
const returning = readNavigation(window.localStorage, navigationKey("view", [gateway.workspace])).view;
const app = await mountImbraApp({ root, gateway });
if (!returning) app.showView("research");

// The reference gateway has no model. Keep sample interactions local and explain the limitation.
const composer = root.querySelector<HTMLFormElement>("#messenger-composer");
const newChat = root.querySelector<HTMLButtonElement>("#conversation-new");
if (newChat) {
  newChat.disabled = true;
  newChat.title = t("actions.demoChat");
}
const input = composer?.querySelector<HTMLTextAreaElement>("#messenger-input");
const send = composer?.querySelector<HTMLButtonElement>('button[type="submit"]');
if (input) {
  input.readOnly = true;
  input.placeholder = t("actions.demoChat");
}
if (send) {
  send.disabled = true;
  send.title = t("actions.demoChat");
}
composer?.addEventListener("submit", event => {
  event.preventDefault();
  event.stopImmediatePropagation();
  app.announce(t("actions.demoChat"));
}, true);

// The in-memory sample has no live gateway or connection health to display.
for (const selector of ["#connection-state", "#open-connection-details"]) {
  const control = root.querySelector<HTMLElement>(selector);
  if (control) control.hidden = true;
}
const label = document.createElement("strong");
label.textContent = t("actions.demo");
document.title = `${label.textContent} · ${document.title}`;
root.querySelector(".workspace-statusbar")?.prepend(label);
