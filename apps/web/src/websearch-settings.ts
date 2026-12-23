/** Configure the runtime's search engines, their order and the permitted models. */
import { t, type MessageKey } from "./i18n.js";
import {
  BROWSER_SITES,
  choiceOf,
  engineId,
  engineSave,
  moved,
  policyBody,
  readWebSearch,
  settingFor,
  withSetting,
  type ModelSetting,
  type SearchChoice,
  type SearchEngine,
  type SearchKind,
  type SearchModel,
  type SearchPolicy,
  type WebSearchSettings,
} from "./websearch.js";

export interface WebSearchActions {
  /** `GET /v1/web-search`. */
  load(): Promise<unknown>;
  /** `PUT /v1/web-search`; answers with the section as it now stands. */
  savePolicy(body: unknown): Promise<unknown>;
  /** `PUT /v1/connections/{id}` with a new engine and, for a keyed kind, its key. */
  saveEngine(id: string, body: unknown): Promise<unknown>;
  removeEngine(id: string, revision: number): Promise<void>;
  testEngine(id: string, revision: number): Promise<{ summary: string }>;
}

const KIND_NAMES: Record<string, MessageKey> = {
  wikipedia: "websearch.kind.wikipedia",
  searxng: "websearch.kind.searxng",
  "brave-search": "websearch.kind.braveSearch",
  tavily: "websearch.kind.tavily",
  kagi: "websearch.kind.kagi",
  exa: "websearch.kind.exa",
  serper: "websearch.kind.serper",
  "google-cse": "websearch.kind.googleCse",
  browser: "websearch.kind.browser",
};
const kindName = (kind: SearchKind): string => (KIND_NAMES[kind.protocol] ? t(KIND_NAMES[kind.protocol]!) : kind.label);
const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  if (className) made.className = className;
  if (text) made.textContent = text;
  return made;
}

function button(label: string, run: () => void, className = "secondary"): HTMLButtonElement {
  const made = node("button", className, label);
  made.type = "button";
  made.addEventListener("click", run);
  return made;
}

function option(value: string, label: string): HTMLOptionElement {
  const made = node("option", "", label);
  made.value = value;
  return made;
}

/** A model as the rows name it: its name, and where it runs or which saved connection reaches it. */
function modelName(model: SearchModel): string {
  if (model.connection) return t("websearch.modelConnection", { name: model.provider || model.model });
  return model.local ? t("websearch.modelLocal", { model: model.model }) : t("websearch.modelRemote", { model: model.model, provider: model.provider });
}

export function mountWebSearchSettings(host: HTMLElement, actions: WebSearchActions, section?: HTMLElement | null): { refresh(): Promise<void> } {
  let settings: WebSearchSettings | null = null;
  let busy = false;
  let confirming: string | null = null;
  // What the last test of each engine said, until the daemon's own record of it is read back.
  const tests = new Map<string, string>();
  const testing = new Set<string>();

  const lead = node("p", "muted websearch-lead", t("websearch.lead"));
  const status = node("p", "muted websearch-status");
  status.setAttribute("role", "status");
  const enginesHeading = node("h4", "websearch-heading", t("websearch.engines"));
  const engineList = node("ol", "websearch-engines");
  const empty = node("p", "muted websearch-empty", t("websearch.noEngines"));

  /* The add form: built once, so a key being typed is not lost to a redraw. */
  const form = node("form", "websearch-add");
  const kindLabel = node("label", "websearch-field");
  const kindPick = node("select", "websearch-kind");
  kindPick.name = "kind";
  kindLabel.append(node("span", "", t("websearch.engine")), kindPick);
  const keyLabel = node("label", "websearch-field");
  const keyInput = node("input", "websearch-key");
  keyInput.type = "password";
  keyInput.name = "api_key";
  keyInput.autocomplete = "off";
  keyInput.spellcheck = false;
  keyLabel.append(node("span", "", t("connections.apiKey")), keyInput);
  const cxLabel = node("label", "websearch-field");
  const cxInput = node("input", "websearch-cx");
  cxInput.name = "cx";
  cxInput.spellcheck = false;
  cxLabel.append(node("span", "", t("websearch.engineId")), cxInput);
  const addressLabel = node("label", "websearch-field");
  const addressInput = node("input", "websearch-address");
  addressInput.name = "address";
  addressInput.spellcheck = false;
  addressLabel.append(node("span", "", t("websearch.address")), addressInput);
  const siteLabel = node("label", "websearch-field");
  const sitePick = node("select", "websearch-site");
  sitePick.name = "site";
  sitePick.append(...BROWSER_SITES.map((site) => option(site, new URL(site).hostname)));
  siteLabel.append(node("span", "", t("websearch.site")), sitePick);
  const add = node("button", "", t("websearch.add"));
  add.type = "submit";
  form.append(kindLabel, keyLabel, cxLabel, addressLabel, siteLabel, add);

  const modelsHeading = node("h4", "websearch-heading", t("websearch.models"));
  const modelRows = node("div", "websearch-models");
  host.replaceChildren(lead, status, enginesHeading, engineList, empty, form, modelsHeading, modelRows);

  const say = (message: string, error = false) => {
    status.textContent = message;
    status.classList.toggle("error", error);
  };

  const chosenKind = (): SearchKind | undefined => settings?.kinds.find((kind) => kind.protocol === kindPick.value);

  /**
   * Only the fields the chosen kind needs are shown, emptied for it.
   *
   * Found on 2026-09-29, adding a SearXNG server and then Wikipedia: the address typed for the server
   * stayed in the field, and Wikipedia was saved pointing at the SearXNG server. An address belongs to
   * the kind it was typed for, so choosing another kind starts from that kind's own. Wikipedia's is
   * filled in, so choosing another language's wiki is an edit, not a lookup.
   */
  const fitForm = () => {
    const kind = chosenKind();
    keyLabel.hidden = !kind?.key;
    cxLabel.hidden = !kind?.options.includes("cx");
    addressLabel.hidden = !kind || !["searxng", "wikipedia"].includes(kind.protocol);
    siteLabel.hidden = kind?.protocol !== "browser";
    addressInput.placeholder = kind?.endpoint ?? "http://127.0.0.1:8888"; // i18n-exempt: an address, not words
    addressInput.value = kind?.protocol === "wikipedia" ? kind.endpoint ?? "" : "";
    keyInput.value = "";
    cxInput.value = "";
  };
  kindPick.addEventListener("change", fitForm);

  /** Run one change against the daemon, then draw what it now holds. */
  const change = async (work: () => Promise<unknown>, failed: (message: string) => string = (message) => t("websearch.failed", { reason: message })) => {
    if (busy) return false;
    busy = true;
    draw();
    try {
      const answer = await work();
      settings = readWebSearch(answer ?? (await actions.load()));
      return true;
    } catch (error) {
      say(failed(reason(error)), true);
      // What the daemon holds now, since the change may have gone halfway; the message above stays.
      try { settings = readWebSearch(await actions.load()); } catch { /* the message already says what failed */ }
      return false;
    } finally {
      busy = false;
      draw();
    }
  };

  const savePolicy = async (next: SearchPolicy) => {
    say("");
    if (await change(() => actions.savePolicy(policyBody(next)))) say(t("websearch.saved"));
  };

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const kind = chosenKind();
    if (!kind || busy) return;
    const address = kind.protocol === "browser" ? sitePick.value : addressInput.value;
    const made = engineSave(kind, { key: keyInput.value, cx: cxInput.value, address });
    if (made.problem !== null || made.body === null) {
      say(t(made.problem ?? "websearch.needsAddress"), true);
      return;
    }
    say("");
    void change(async () => {
      await actions.saveEngine(engineId(kind.protocol), made.body);
      // The key is not kept in the page once it is saved, and the next engine starts from an empty form.
      fitForm();
      return actions.load();
    });
  });

  function engineRow(engine: SearchEngine, index: number, count: number): HTMLElement {
    const row = node("li", "connection-card websearch-engine");
    row.dataset["engineId"] = engine.id;
    const heading = node("div", "connection-card-heading");
    const checked = engine.check === null ? "not-checked" : engine.check.ok ? "checked" : "check-failed";
    const state = !engine.enabled ? t("connections.disabled") : engine.credential === "missing" ? t("connections.needsCredentials")
      : engine.check === null ? t("connections.notChecked") : engine.check.ok ? t("connections.checked") : t("connections.checkFailed");
    heading.append(node("strong", "", engine.label), node("span", `connection-status ${checked}`, state));
    const key = engine.credential === "configured" ? t("websearch.keySaved") : engine.credential === "missing" ? t("connections.needsCredentials") : t("websearch.noKey");
    row.append(heading, node("p", "muted websearch-sends", `${engine.sendsTo} · ${key}`));
    const said = tests.get(engine.id) ?? engine.check?.summary ?? "";
    if (said) row.append(node("p", "muted websearch-check", said));

    const controls = node("div", "connection-actions");
    const up = button("↑", () => void savePolicy({ ...settings!.policy, order: moved(settings!.engines, engine.id, -1) }), "secondary websearch-move");
    up.setAttribute("aria-label", t("websearch.moveUp", { label: engine.label }));
    up.title = t("websearch.moveUp", { label: engine.label });
    up.disabled = busy || index === 0;
    const down = button("↓", () => void savePolicy({ ...settings!.policy, order: moved(settings!.engines, engine.id, 1) }), "secondary websearch-move");
    down.setAttribute("aria-label", t("websearch.moveDown", { label: engine.label }));
    down.title = t("websearch.moveDown", { label: engine.label });
    down.disabled = busy || index === count - 1;
    const test = button(testing.has(engine.id) ? t("websearch.testing") : t("websearch.test"), () => {
      testing.add(engine.id);
      say("");
      void change(async () => {
        try {
          const result = await actions.testEngine(engine.id, engine.revision);
          tests.set(engine.id, result.summary);
        } catch (error) {
          // A failed test is an answer about the engine, said on it; the check is kept by the daemon too.
          tests.set(engine.id, reason(error));
        } finally {
          testing.delete(engine.id);
        }
        return actions.load();
      });
    }, "secondary websearch-test");
    test.disabled = busy || !engine.enabled;
    const remove = button(t("common.remove"), () => { confirming = engine.id; draw(); }, "secondary websearch-remove");
    remove.disabled = busy;
    controls.append(up, down, test, remove);
    row.append(controls);
    if (confirming === engine.id) {
      const confirm = node("div", "connection-remove-confirm websearch-confirm");
      confirm.append(
        node("p", "", t("websearch.removeConfirm", { label: engine.label })),
        button(t("common.remove"), () => {
          confirming = null;
          say("");
          tests.delete(engine.id);
          void change(async () => { await actions.removeEngine(engine.id, engine.revision); return actions.load(); });
        }, "websearch-remove-confirmed"),
        button(t("common.cancel"), () => { confirming = null; draw(); }),
      );
      row.append(confirm);
    }
    return row;
  }

  /** One row of the models list: every model's setting (`key` null), or one model's own. */
  function modelRow(place: number, key: string | null, name: string, held: ModelSetting | undefined, policy: SearchPolicy, engines: readonly SearchEngine[]): HTMLElement {
    const row = node("div", "reader-row websearch-model");
    row.dataset["modelKey"] = key ?? "";
    const label = node("label", "reader-kind websearch-model-name", name);
    const pick = node("select", "reader-choice websearch-choice");
    pick.id = `websearch-model-${place}`;
    label.htmlFor = pick.id;
    const choices: Array<[SearchChoice, string]> = [
      ...(key === null ? [] : [["inherit", t("websearch.asAll")] as [SearchChoice, string]]),
      ["every", t("websearch.every")], ["some", t("websearch.some")], ["off", t("websearch.off")],
    ];
    pick.append(...choices.map(([value, text]) => option(value, text)));
    const choice = key === null ? choiceOf(policy.default) : choiceOf(held);
    pick.value = choice;
    pick.disabled = busy;
    pick.addEventListener("change", () => {
      const wanted = pick.value as SearchChoice;
      const from = key === null ? policy.default : held ?? policy.default;
      void savePolicy(withSetting(policy, key, wanted === "inherit" ? null : settingFor(wanted, engines, from)));
    });
    row.append(label, pick);
    if (choice === "some") {
      const picks = node("div", "websearch-picks");
      picks.setAttribute("role", "group");
      picks.setAttribute("aria-label", t("websearch.picksFor", { model: name }));
      const allowed = new Set((key === null ? policy.default : held)?.engines ?? []);
      for (const engine of engines) {
        const box = node("input", "websearch-pick");
        box.type = "checkbox";
        box.checked = allowed.has(engine.id);
        box.disabled = busy;
        box.dataset["engineId"] = engine.id;
        box.addEventListener("change", () => {
          const chosen = engines.filter((one) => (one.id === engine.id ? box.checked : allowed.has(one.id))).map((one) => one.id);
          void savePolicy(withSetting(policy, key, { search: true, engines: chosen }));
        });
        const holder = node("label", "websearch-pick-label");
        holder.append(box, node("span", "", engine.label));
        picks.append(holder);
      }
      row.append(picks);
    }
    return row;
  }

  function draw(): void {
    lead.hidden = settings === null;
    for (const part of [enginesHeading, engineList, form, modelsHeading, modelRows]) part.hidden = settings === null;
    empty.hidden = settings === null || settings.engines.length > 0;
    if (settings === null) return;
    const current = settings;
    if (current.notice) say(current.notice, true);

    // The kinds, offered once they are known; the choice already made is kept.
    const signature = JSON.stringify(current.kinds.map((kind) => kind.protocol));
    if (kindPick.dataset["offered"] !== signature) {
      const was = kindPick.value;
      kindPick.replaceChildren(...current.kinds.map((kind) => option(kind.protocol, kindName(kind))));
      kindPick.dataset["offered"] = signature;
      kindPick.value = current.kinds.some((kind) => kind.protocol === was) ? was : current.kinds[0]?.protocol ?? "";
      fitForm();
    }
    add.disabled = busy;
    kindPick.disabled = busy;

    engineList.replaceChildren(...current.engines.map((engine, index) => engineRow(engine, index, current.engines.length)));

    // Every model the daemon can run, and any with a setting of its own it no longer lists, so that
    // setting can still be taken away.
    const listed = new Map(current.models.map((model) => [model.key, modelName(model)]));
    for (const key of Object.keys(current.policy.models)) if (!listed.has(key)) listed.set(key, key);
    modelRows.replaceChildren(
      modelRow(0, null, t("websearch.allModels"), undefined, current.policy, current.engines),
      ...[...listed].map(([key, name], index) => modelRow(index + 1, key, name, current.policy.models[key], current.policy, current.engines)),
    );
  }

  async function refresh(): Promise<void> {
    try {
      settings = readWebSearch(await actions.load());
      // A reading that worked leaves nothing earlier to say.
      if (!busy) say("");
    } catch (error) {
      settings = null;
      say(t("websearch.unavailable", { reason: reason(error) }), true);
    }
    draw();
  }

  draw();
  // Read when the section is opened, and again each time, so a model added meanwhile is listed.
  if (!section) void refresh();
  else {
    if ((section as HTMLDetailsElement).open) void refresh();
    section.addEventListener("toggle", () => { if ((section as HTMLDetailsElement).open) void refresh(); });
  }
  return { refresh };
}
