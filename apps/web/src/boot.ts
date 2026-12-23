/**
 * Own no application imports until the startup boundary can report their failure.
 *
 * The interface language is settled first, from the localization resources, so no view renders a word
 * before it knows which language to render it in. If those resources cannot load, the application still
 * starts — in English, which is what the runtime falls back to — and the failure screen below still has
 * something to say.
 */
const root = document.querySelector<HTMLElement>("#imbra-app");
const entry = document.querySelector<HTMLScriptElement>("script[data-imbra-entry]")?.dataset["imbraEntry"];

/*
 * i18n-exempt: the words for the one screen shown when the resources themselves could not be loaded.
 * `boot-fallback.test.mjs` checks they match the English resources, so they cannot drift.
 */
export const BOOT_FALLBACK: Readonly<Record<string, string>> = {
  "boot.couldNotStart": "Imbra could not start",
  "boot.reloadAdvice": "Reload to try again. If this continues, check the application build and connection.",
  "boot.technicalDetails": "Technical details",
  "boot.unknownFailure": "Unknown startup failure",
  "boot.reload": "Reload Imbra",
  "boot.entryNotConfigured": "This application entry point is not configured.",
};
let say = (key: string): string => BOOT_FALLBACK[key] ?? key;

try {
  const [i18n, { PreferenceStore }] = await Promise.all([import("./i18n.js"), import("./preferences.js")]);
  let preference = "system";
  try {
    preference = new PreferenceStore(window.localStorage).load().language;
  } catch {
    // Storage refused (a private window): follow the system language.
  }
  await i18n.startLocalization({ preference });
  say = (key) => i18n.translate(key);
} catch (error) {
  console.warn("imbra: starting without localization resources", error);
}

try {
  if (entry === "production" && document.querySelector('meta[name="imbra-harness"][content="local"]')) {
    if (!root) throw new Error(say("boot.entryNotConfigured"));
    await (await import("./unified.js")).mountUnified(root);
  } else if (entry === "production") await import("./main.js");
  else if (entry === "demo") await import("./demo.js");
  else throw new Error(say("boot.entryNotConfigured"));
} catch (error) {
  const host = root ?? document.body;
  const failure = document.createElement("section");
  failure.className = "startup-failure";
  failure.setAttribute("role", "alert");
  const title = document.createElement("h2");
  title.textContent = say("boot.couldNotStart");
  const message = document.createElement("p");
  message.textContent = say("boot.reloadAdvice");
  const detail = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = say("boot.technicalDetails");
  const reason = document.createElement("p");
  reason.textContent = error instanceof Error ? error.message : say("boot.unknownFailure");
  detail.append(summary, reason);
  const retry = document.createElement("button");
  retry.type = "button";
  retry.textContent = say("boot.reload");
  retry.addEventListener("click", () => window.location.reload());
  failure.append(title, message, retry, detail);
  host.replaceChildren(failure);
}
