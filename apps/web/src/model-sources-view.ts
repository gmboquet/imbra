/**
 * Adding a model and removing one, in Resources › Models.
 *
 * Found on 2026-09-29: "Add model" opened a connection form (endpoint, protocol, authentication, model
 * name), which is the right form for a service and the wrong one for everything else a person means by
 * adding a model -- a name from the Ollama library, a GGUF from Hugging Face. Nothing on the page could
 * fetch one, and removing was a saved connection's "Remove" under Manage, which deleted nothing.
 *
 * One Add, with its sources in one list: the Ollama library, Hugging Face and the publishers people go to
 * it for (Unsloth, bartowski, LM Studio's), what is already on this machine, and a service's endpoint (the
 * form it always was). A download is the daemon's job, drawn here with its progress and a Cancel; it
 * carries on if the page is closed and is still there when it is opened again. A press is the decision:
 * what a download costs is on the button before it is pressed.
 *
 * One Remove on a model's row, saying which of two different things it does: stop using the model here
 * (a saved connection, a provider in this machine's configuration -- nothing leaves the disk), or delete
 * it from this machine (the runtime's copy, with the space that frees). A file this app did not download
 * is never deleted, and the confirmation says where it stays.
 *
 * The Hugging Face token gated repositories need is a credential, so it is set where credentials are, in
 * Settings › Credentials (`mountModelFolder`); a gated repository says so in one sentence, with a link
 * to that field and to the page where its terms are accepted.
 */
import { externalLink } from "./external-link.js";
import { dateIn, locale, t } from "./i18n.js";
import { iconButton } from "./icons.js";
import {
  ACTIVE, PUBLISHERS, SOURCES, secondsLeft, sizeText,
  type HubListing, type HubQuant, type HubRepo, type ModelFolder, type ModelJob, type ModelSourcesGateway, type RemovalTarget, type Source,
} from "./model-sources.js";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = ""): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
const button = (label: string, action: () => void, cls = "secondary"): HTMLButtonElement => {
  const b = el("button", label, cls);
  b.type = "button";
  b.addEventListener("click", action);
  return b;
};
const said = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/* i18n-exempt: the Hub's and the publishers' own names, the same in every language */
const NAMES: Partial<Record<Source, string>> = { huggingface: "Hugging Face", unsloth: "Unsloth", bartowski: "bartowski", "lmstudio-community": "LM Studio community" };
const sourceName = (source: Source): string =>
  source === "ollama" ? t("models.sourceOllama") : source === "machine" ? t("models.sourceMachine") : source === "service" ? t("models.sourceService") : NAMES[source] ?? source;

/** The source last added from, kept per browser; a private window keeps it for the page. */
const SOURCE_KEY = "imbra.model_add_source";
function readSource(): Source {
  try {
    const held = globalThis.localStorage?.getItem(SOURCE_KEY);
    return (SOURCES as readonly string[]).includes(held ?? "") ? held as Source : "ollama";
  } catch {
    return "ollama";
  }
}
function writeSource(source: Source): void {
  try { globalThis.localStorage?.setItem(SOURCE_KEY, source); } catch { /* kept for this page only */ }
}

/** A finished addition stays on the page this long, to say it happened and offer the model to chat. */
const DONE_SHOWN_MS = 10 * 60 * 1000;

/** A placeholder's mark inside a translated sentence, so the language decides where each link goes. */
const MARK = "\u0000";
/** A translated sentence with elements standing where its placeholders were. */
function sentenceWith(text: string, parts: Record<string, HTMLElement>): Array<HTMLElement | Text> {
  return text.split(MARK).flatMap((piece, i): Array<HTMLElement | Text> => {
    if (i % 2 === 1 && parts[piece]) return [parts[piece]];
    return piece ? [document.createTextNode(piece)] : [];
  });
}

export interface ModelSourcesActions {
  gateway: ModelSourcesGateway;
  /** Draw the endpoint form (a service) in the slot given. */
  connectService(slot: HTMLElement): void;
  /** The models on this machine changed: read the directory again. */
  changed(): void;
  /** Choose the named model for the chat; false when the directory does not list it yet. */
  use(model: string): boolean;
  removeConnection(id: string, revision: number): Promise<void>;
  removeProvider?(id: string): Promise<void>;
  announce(message: string, error?: boolean): void;
  /** Show Settings › Credentials with the Hugging Face token field, for a gated repository. */
  openTokenSetting?(): void;
  pollMs?: number;
  /**
   * How often the downloads are read while none is under way. A download the chat starts, once the
   * person approves it there, is listed here too, and nothing else would tell this page it began.
   */
  idleMs?: number;
}

export interface ModelSourcesView {
  /** Open the Add dialog in the slot (under the directory's heading), or close it when it is open there. */
  open(slot: HTMLElement): void;
  /** Ask, in the row's slot, which of its two removals is meant, and do it. */
  removal(slot: HTMLElement, target: RemovalTarget): void;
  refresh(): Promise<void>;
  /** The Hugging Face token was saved or removed: read the repositories listed in the dialog again. */
  hubTokenChanged(): void;
  destroy(): void;
}

export function mountModelSources(downloads: HTMLElement, actions: ModelSourcesActions): ModelSourcesView {
  const gateway = actions.gateway;
  const pollMs = actions.pollMs ?? 1_000;
  const idleMs = actions.idleMs ?? 10_000;
  const list = el("ul", "", "model-jobs");
  list.setAttribute("aria-live", "polite");
  downloads.replaceChildren(list);
  let jobs: ModelJob[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let destroyed = false;
  let reading = false;
  // Asked for while a read was under way: that read may predate a download just started, so read again.
  let again = false;
  // The dialog's buttons that started a job, by model, given back when the job is cancelled or fails.
  const pressed = new Map<string, { button: HTMLButtonElement; label: string }>();
  // Each repository row drawn in the dialog, told when the token changes so it reads its listing again.
  const listings = new Set<() => void>();

  async function refresh(): Promise<void> {
    if (destroyed) return;
    if (reading) { again = true; return; }
    reading = true;
    try {
      const next = await gateway.jobs();
      // News only for what this page watched finish: a job done before it opened is not.
      const finished = next.some((job) => job.state === "done" && jobs.some((before) => before.jobId === job.jobId && ACTIVE.has(before.state)));
      jobs = next;
      draw();
      for (const [model, held] of pressed) {
        const job = jobs.find((each) => each.model === model);
        if (job && ACTIVE.has(job.state)) continue;
        pressed.delete(model);
        if (job?.state === "done") { held.button.textContent = t("models.added"); continue; }
        held.button.textContent = held.label;
        held.button.disabled = false;
      }
      if (finished) actions.changed();
    } catch {
      // The last list stays; the next look tries again.
    } finally {
      reading = false;
      if (again) { again = false; void refresh(); } else schedule();
    }
  }

  function schedule(): void {
    if (timer) clearTimeout(timer);
    if (destroyed) { timer = null; return; }
    // Often while something downloads; seldom otherwise, and not while the page is hidden, to notice one
    // the chat started.
    const busy = jobs.some((job) => ACTIVE.has(job.state));
    timer = setTimeout(() => {
      if (busy || (globalThis.document as Document | undefined)?.visibilityState !== "hidden") void refresh();
      else schedule();
    }, busy ? pollMs : idleMs);
  }

  function stateLine(job: ModelJob): string {
    if (job.state === "queued") return t("models.jobQueued");
    if (job.state === "checking") return t("models.jobChecking");
    if (job.state === "importing") return t("models.jobImporting");
    if (job.state === "done") return job.reused ? t("models.jobDoneReused") : t("models.added");
    if (job.state === "failed") return t("models.jobFailed", { reason: job.error ?? "" });
    const parts = [t("models.jobDownloading")];
    if (job.total !== null && job.total > 0) parts.push(t("models.jobOf", { done: sizeText(job.received), total: sizeText(job.total) }));
    if (job.rate) parts.push(`${sizeText(job.rate)}/s`);
    const left = secondsLeft(job);
    if (left !== null) parts.push(left < 60 ? t("models.jobUnderMinute") : t("models.jobMinutesLeft", { minutes: Math.round(left / 60) }));
    return parts.join(" · ");
  }

  function jobRow(job: ModelJob): HTMLLIElement {
    const item = el("li", "", `model-job model-job-${job.state}`);
    item.dataset["jobId"] = job.jobId;
    const line = el("div", "", "model-job-line");
    const name = el("strong", job.model);
    name.title = job.model;
    line.append(name, el("span", stateLine(job), "model-job-state"));
    if (ACTIVE.has(job.state)) {
      const cancel = button(t("common.cancel"), () => {
        cancel.disabled = true;
        void gateway.cancel(job.jobId).catch((error: unknown) => actions.announce(said(error), true)).finally(() => void refresh());
      });
      line.append(cancel);
    } else if (job.state === "failed") {
      const retry = button(t("common.retry"), () => {
        retry.disabled = true;
        void gateway.resume(job.jobId).catch((error: unknown) => actions.announce(said(error), true)).finally(() => void refresh());
      });
      const discard = button(t("models.discard"), () => {
        discard.disabled = true;
        void gateway.cancel(job.jobId).then((freed) => { if (freed > 0) actions.announce(t("models.discarded", { size: sizeText(freed) })); })
          .catch((error: unknown) => actions.announce(said(error), true)).finally(() => void refresh());
      });
      line.append(retry, discard);
    } else {
      line.append(button(t("common.useInChat"), () => { if (!actions.use(job.model)) actions.announce(t("models.notListedYet", { name: job.model })); }));
      // Forgetting a finished job frees nothing: the runtime has the model, and this app kept no copy.
      line.append(iconButton("close", t("models.dismiss"), () => {
        jobs = jobs.filter((each) => each.jobId !== job.jobId);
        draw();
        void gateway.cancel(job.jobId).catch(() => undefined);
      }));
    }
    item.append(line);
    if (ACTIVE.has(job.state) && job.total !== null && job.total > 0) {
      const bar = el("progress");
      bar.max = job.total;
      bar.value = Math.min(job.received, job.total);
      bar.setAttribute("aria-label", job.model);
      item.append(bar);
    }
    return item;
  }

  function draw(): void {
    const now = Date.now();
    const shown = jobs.filter((job) => job.state !== "done" || (job.finishedAt !== null && now - Date.parse(job.finishedAt) < DONE_SHOWN_MS));
    list.replaceChildren(...shown.map(jobRow));
    list.hidden = shown.length === 0;
  }

  /**
   * Start an addition. Its progress is the downloads line above the dialog, so the dialog says nothing
   * more than the pressed button does, and stays open for the next one.
   */
  async function start(request: Parameters<ModelSourcesGateway["start"]>[0], note: HTMLElement, trigger: HTMLButtonElement): Promise<boolean> {
    trigger.disabled = true;
    note.textContent = t("models.working");
    const label = trigger.textContent ?? "";
    try {
      const job = await gateway.start(request);
      note.textContent = "";
      pressed.set(job.model, { button: trigger, label });
      jobs = [...jobs.filter((each) => each.jobId !== job.jobId), job];
      draw();
      void refresh();
      return true;
    } catch (error) {
      note.textContent = said(error);
      trigger.disabled = false;
      return false;
    }
  }

  // ------------------------------------------------------------------------------------ the sources

  function ollama(body: HTMLElement, note: HTMLElement): void {
    const form = el("form", "", "model-add-find");
    const input = el("input");
    input.type = "text";
    input.name = "model";
    input.placeholder = "model:tag"; /* i18n-exempt: a model's name */
    input.setAttribute("aria-label", t("models.ollamaName"));
    input.spellcheck = false;
    input.autocomplete = "off";
    const go = el("button", t("models.download"));
    go.type = "submit";
    form.append(input, go);
    const library = externalLink("https://ollama.com/library", t("models.browseLibrary"), "model-add-link");
    body.append(form, library);
    let asked = 0;
    let wait: ReturnType<typeof setTimeout> | undefined;
    // What the name is, while it is typed: here already, or how big it is, on the button that fetches it.
    input.addEventListener("input", () => {
      clearTimeout(wait);
      go.textContent = t("models.download");
      go.disabled = false;
      note.textContent = "";
      const name = input.value.trim();
      if (!name) return;
      wait = setTimeout(() => {
        const mine = ++asked;
        void gateway.ollamaCheck(name).then((found) => {
          if (mine !== asked) return;
          if (!found.reachable) note.textContent = t("models.runtimeDown");
          else if (found.onMachine) { note.textContent = t("models.alreadyHere", { name: found.name }); go.disabled = true; }
          else if (found.size !== null) go.textContent = t("models.downloadSize", { size: sizeText(found.size) });
        }).catch((error: unknown) => { if (mine === asked) note.textContent = said(error); });
      }, 500);
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name) { input.focus(); return; }
      clearTimeout(wait);
      asked += 1;
      void start({ source: "ollama", name }, note, go).then((started) => {
        if (!started) return;
        input.value = "";
        go.textContent = t("models.download");
        go.disabled = false;
      });
    });
    input.focus();
  }

  function hub(body: HTMLElement, note: HTMLElement, publisher: Source | null): void {
    const form = el("form", "", "model-add-find");
    const input = el("input");
    input.type = "search";
    input.name = "q";
    const hint = publisher ? t("models.searchPublisher", { name: NAMES[publisher] ?? publisher }) : t("models.searchHub");
    input.placeholder = hint;
    input.setAttribute("aria-label", hint);
    input.spellcheck = false;
    const go = el("button", t("common.search"));
    go.type = "submit";
    form.append(input, go);
    const results = el("ul", "", "model-add-results");
    body.append(form, results);
    const run = async (): Promise<void> => {
      const query = input.value.trim();
      if (!query && !publisher) { results.replaceChildren(); note.textContent = ""; input.focus(); return; }
      note.textContent = t("models.searching");
      go.disabled = true;
      try {
        const repos = await gateway.search(query, publisher);
        results.replaceChildren(...repos.map((repo) => repoRow(repo, note)));
        note.textContent = repos.length ? "" : t("models.noResults");
      } catch (error) {
        note.textContent = said(error);
      } finally {
        go.disabled = false;
      }
    };
    form.addEventListener("submit", (event) => { event.preventDefault(); void run(); });
    // A publisher is a list worth seeing before anything is typed: its most downloaded models.
    if (publisher) void run();
    input.focus();
  }

  function repoRow(repo: HubRepo, note: HTMLElement): HTMLLIElement {
    const item = el("li", "", "model-add-repo");
    const line = el("div", "", "model-add-repo-line");
    const name = el("button", repo.repo, "model-add-repo-name");
    name.type = "button";
    name.setAttribute("aria-expanded", "false");
    const facts = [t("models.downloadCount", { count: new Intl.NumberFormat(locale(), { notation: "compact" }).format(repo.downloads) })];
    if (repo.updated) facts.push(dateIn(repo.updated, { dateStyle: "medium" }));
    line.append(name, el("span", facts.join(" · "), "muted"));
    const sizes = el("div", "", "model-add-quants");
    sizes.hidden = true;
    item.append(line, sizes);
    let filled = false;
    const fill = (): void => {
      filled = true;
      sizes.replaceChildren(el("p", t("common.loading"), "muted"));
      void gateway.listing(repo.repo).then((listing) => quantRows(sizes, listing, note)).catch((error: unknown) => {
        filled = false;
        sizes.replaceChildren(el("p", said(error), "muted"));
      });
    };
    // A token saved or removed changes what a gated repository offers: read again now if open, else when opened.
    listings.add(() => { filled = false; if (!sizes.hidden) fill(); });
    name.addEventListener("click", () => {
      const opening = sizes.hidden;
      sizes.hidden = !opening;
      name.setAttribute("aria-expanded", String(opening));
      if (!opening || filled) return;
      fill();
    });
    return item;
  }

  /** The size to download first on its own line, the others folded under it. */
  function quantRows(host: HTMLElement, listing: HubListing, note: HTMLElement): void {
    const locked = listing.gated && !listing.signedIn;
    const row = (quant: HubQuant): HTMLElement => {
      const line = el("div", "", "model-add-quant");
      const facts = [sizeText(quant.size + (listing.projectorSize ?? 0))];
      if (quant.parts > 1) facts.push(t("models.parts", { count: quant.parts }));
      line.append(el("span", quant.quant, "model-add-quant-name"), el("span", facts.join(" · "), "muted"));
      const where = listing.onMachine[quant.quant];
      const label = where === "added" ? t("models.added") : where ? t("models.addFromHere") : t("models.download");
      const go = button(label, () => void start({ source: "huggingface", repo: listing.repo, quant: quant.quant }, note, go).then((started) => {
        if (started) go.textContent = t("models.jobDownloading");
      }), where === "added" ? "secondary" : "");
      go.disabled = where === "added" || locked;
      line.append(go);
      return line;
    };
    const first = listing.quants.find((quant) => quant.quant === listing.preferred) ?? listing.quants[0];
    host.replaceChildren();
    if (!first) { host.append(el("p", t("models.noResults"), "muted")); return; }
    host.append(row(first));
    const rest = listing.quants.filter((quant) => quant !== first);
    if (rest.length) {
      const more = el("details", "", "model-add-more");
      more.append(el("summary", t("models.otherSizes", { count: rest.length })), ...rest.map(row));
      host.append(more);
    }
    if (listing.projectorSize !== null) host.append(el("p", t("models.projector", { size: sizeText(listing.projectorSize) }), "muted"));
    if (locked) host.append(gated(listing.repo));
  }

  /** What a gated repository needs, in one sentence: its terms accepted on its page, and a token saved. */
  function gated(repo: string): HTMLElement {
    const line = el("p", "", "muted model-add-gated");
    const page = externalLink(`https://huggingface.co/${repo.split("/").map(encodeURIComponent).join("/")}`, t("models.gatedPage"));
    let settings: HTMLElement = el("span", t("models.gatedSettings"));
    if (actions.openTokenSetting) {
      const open = actions.openTokenSetting;
      settings = button(t("models.gatedSettings"), () => open(), "file-link");
    }
    line.append(...sentenceWith(t("models.gated", { page: `${MARK}page${MARK}`, settings: `${MARK}settings${MARK}` }), { page, settings }));
    return line;
  }

  function machine(body: HTMLElement, note: HTMLElement): void {
    note.textContent = t("models.looking");
    void gateway.found().then((found) => {
      note.textContent = "";
      body.append(el("p", found.reachable ? t("models.machineListed", { count: found.runtimeModels }) : t("models.runtimeDown"), "muted"));
      if (!found.files.length) { body.append(el("p", t("models.machineNoFiles"), "muted")); return; }
      body.append(el("p", t("models.machineFiles")));
      const files = el("ul", "", "model-add-results");
      for (const file of found.files) {
        const item = el("li", "", "model-add-quant");
        const name = el("span", file.model, "model-add-quant-name");
        name.title = file.path;
        item.append(name, el("span", `${sizeText(file.size)} · ${file.where === "hub_cache" ? t("models.fromHubCache") : t("models.fromFolder")}`, "muted"));
        const add = button(t("common.add"), () => void start({ source: "file", path: file.path }, note, add), "");
        item.append(add);
        files.append(item);
      }
      body.append(files);
    }).catch((error: unknown) => { note.textContent = said(error); });
  }

  function open(slot: HTMLElement): void {
    const held = slot.querySelector(".model-add");
    if (held) { slot.replaceChildren(); return; }
    const dialog = el("section", "", "model-add");
    dialog.setAttribute("aria-label", t("models.addHeading"));
    const head = el("div", "", "model-add-head");
    const label = el("label", t("models.addFrom"));
    const select = el("select");
    select.setAttribute("aria-label", t("models.addFrom"));
    for (const source of SOURCES) {
      const option = el("option", sourceName(source));
      option.value = source;
      select.append(option);
    }
    select.value = readSource();
    label.append(select);
    head.append(label, iconButton("close", t("common.close"), () => slot.replaceChildren()));
    const body = el("div", "", "model-add-body");
    const note = el("p", "", "muted model-add-status");
    note.setAttribute("role", "status");
    dialog.append(head, body, note);
    slot.replaceChildren(dialog);
    let watching: MutationObserver | null = null;
    const draw = (): void => {
      const source = select.value as Source;
      writeSource(source);
      watching?.disconnect();
      // The rows drawn for the last source are gone with it; only this source's are read again.
      listings.clear();
      body.replaceChildren();
      note.textContent = "";
      if (source === "ollama") ollama(body, note);
      else if (source === "machine") machine(body, note);
      else if (source === "service") {
        actions.connectService(body);
        // The endpoint form closes itself when it is saved or cancelled; the dialog goes with it.
        watching = new MutationObserver(() => { if (body.children.length === 0) { watching?.disconnect(); slot.replaceChildren(); } });
        watching.observe(body, { childList: true });
      }
      else hub(body, note, PUBLISHERS.has(source) ? source : null);
    };
    select.addEventListener("change", draw);
    draw();
  }

  // ------------------------------------------------------------------------------------- removing

  function removal(slot: HTMLElement, target: RemovalTarget): void {
    if (slot.querySelector(".model-remove")) { slot.replaceChildren(); return; }
    const box = el("div", "", "model-remove");
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", t("models.removeLabel", { name: target.label }));
    type Choice = { kind: "stop" | "delete"; title: string; detail: HTMLElement };
    const choices: Choice[] = [];
    if (target.connection) choices.push({ kind: "stop", title: t("models.stopUsing"), detail: el("span", t("models.stopConnection", { label: target.connection.label }), "muted") });
    else if (target.provider && actions.removeProvider) {
      const provider = /^configured-[0-9a-f]{64}$/.test(target.provider.label) ? t("connections.existingConfiguration") : target.provider.label;
      choices.push({ kind: "stop", title: t("models.stopUsing"), detail: el("span", t("models.stopProvider", { provider }), "muted") });
    }
    const deleting = target.runtime ? { kind: "delete" as const, title: t("models.deleteHere"), detail: el("span", t("models.checkingSize"), "muted") } : null;
    if (deleting) choices.push(deleting);
    if (!choices.length) return;
    let chosen = choices[0]!.kind;
    let frees: number | null = null;
    const confirm = el("button", "", "model-remove-confirm");
    confirm.type = "button";
    const labelConfirm = (): void => {
      confirm.textContent = chosen === "stop" ? t("models.stopButton") : frees !== null && frees > 0 ? t("models.deleteButtonSize", { size: sizeText(frees) }) : t("models.deleteButton");
    };
    const status = el("p", "", "muted");
    status.setAttribute("role", "status");
    const group = `remove-${Math.random().toString(36).slice(2)}`;
    for (const choice of choices) {
      // A label only where there is something to choose; a single outcome is a sentence.
      const row = el(choices.length > 1 ? "label" : "div", "", "model-remove-choice");
      const text = el("span");
      text.append(el("strong", choice.title), choice.detail);
      if (choices.length > 1) {
        const radio = el("input");
        radio.type = "radio";
        radio.name = group;
        radio.value = choice.kind;
        radio.checked = choice.kind === chosen;
        radio.addEventListener("change", () => { if (radio.checked) { chosen = choice.kind; labelConfirm(); } });
        row.append(radio);
      }
      row.append(text);
      box.append(row);
    }
    if (deleting && target.runtime) {
      const name = target.runtime;
      void gateway.runtime().then((runtime) => {
        const row = runtime.models.find((each) => each.name === name);
        if (!row) { deleting.detail.textContent = runtime.reachable ? t("models.notInRuntime") : t("models.runtimeDown"); return; }
        frees = row.frees;
        deleting.detail.textContent = row.sharedWith.length ? t("models.deleteShared", { others: row.sharedWith.join(", ") }) : t("models.deleteFrees", { size: sizeText(row.frees) });
        if (row.keptFile) deleting.detail.after(el("span", t("models.keptFile", { path: row.keptFile }), "muted model-remove-kept"));
        labelConfirm();
      }).catch((error: unknown) => { deleting.detail.textContent = said(error); });
    }
    labelConfirm();
    confirm.addEventListener("click", () => {
      confirm.disabled = true;
      status.textContent = t("models.working");
      const done = chosen === "stop"
        ? (target.connection ? actions.removeConnection(target.connection.id, target.connection.revision) : actions.removeProvider!(target.provider!.id))
          .then(() => t("models.stopped", { name: target.label }))
        : gateway.deleteFromMachine(target.runtime!).then((result) => t("models.deleted", { name: result.model, size: sizeText(result.freed) }));
      void done.then((message) => {
        slot.replaceChildren();
        actions.announce(message);
        actions.changed();
      }).catch((error: unknown) => {
        status.textContent = said(error);
        confirm.disabled = false;
      });
    });
    const controls = el("div", "", "connection-actions");
    const cancel = button(t("common.cancel"), () => slot.replaceChildren());
    controls.append(confirm, cancel);
    box.append(controls, status);
    slot.replaceChildren(box);
    // Focus on the choice, or on Cancel: an Enter pressed twice must not delete anything.
    ([...box.querySelectorAll("input")].find((radio) => radio.checked) ?? cancel).focus();
  }

  void refresh();
  return {
    open,
    removal,
    refresh,
    hubTokenChanged() {
      for (const reread of listings) reread();
    },
    destroy() {
      destroyed = true;
      if (timer) clearTimeout(timer);
      downloads.replaceChildren();
    },
  };
}

/**
 * The models folder, in Settings: where downloads go, and where files already here are looked for. And
 * the Hugging Face token gated repositories are downloaded with: typed once, kept by the daemon as every
 * key is, never shown again -- the field only ever says whether one is saved. `tokenChanged` is told
 * when it is saved or removed, so an open Add dialog reads its repositories again.
 */
export function mountModelFolder(host: HTMLElement, gateway: ModelSourcesGateway, tokenChanged: () => void = () => undefined): { refresh(): Promise<void> } {
  const form = el("form", "", "model-folder");
  const input = el("input");
  input.type = "text";
  input.name = "folder";
  input.spellcheck = false;
  input.autocomplete = "off";
  input.setAttribute("aria-label", t("models.folderLabel"));
  const save = el("button", t("common.save"));
  save.type = "submit";
  const reset = button(t("models.folderDefault"), () => void set(null));
  reset.hidden = true;
  form.append(input, save, reset);
  const status = el("p", "", "muted");
  status.setAttribute("role", "status");
  const tokenForm = el("form", "", "model-folder model-hub-token");
  const token = el("input");
  token.type = "password";
  token.name = "hf-token";
  token.autocomplete = "off";
  token.spellcheck = false;
  token.placeholder = "hf_…"; /* i18n-exempt: the shape of a Hugging Face token */
  token.setAttribute("aria-label", t("models.tokenHeading"));
  const saveToken = el("button", t("common.save"));
  saveToken.type = "submit";
  const removeToken = button(t("common.remove"), () => void setToken(null));
  removeToken.hidden = true;
  tokenForm.append(token, saveToken, removeToken);
  const tokenStatus = el("p", "", "muted");
  tokenStatus.setAttribute("role", "status");
  host.replaceChildren(el("h3", t("models.folderHeading")), el("p", t("models.folderLead"), "muted"), form, status,
    el("h3", t("models.tokenHeading")), el("p", t("models.tokenLead"), "muted"), tokenForm, tokenStatus);
  const showToken = (folder: ModelFolder): void => {
    removeToken.hidden = folder.hubToken !== "saved";
    tokenStatus.textContent = folder.hubToken === "saved" ? t("models.tokenSaved") : folder.hubToken === "environment" ? t("models.tokenEnvironment") : "";
  };
  const show = (folder: ModelFolder): void => {
    input.value = folder.folder;
    input.placeholder = folder.defaultFolder;
    reset.hidden = folder.chosen === null;
    status.textContent = folder.freeBytes !== null ? t("models.folderFree", { size: sizeText(folder.freeBytes) }) : "";
    showToken(folder);
  };
  const setToken = async (value: string | null): Promise<void> => {
    saveToken.disabled = removeToken.disabled = true;
    try {
      const folder = await gateway.setHubToken(value);
      // Out of the page as soon as the daemon has it.
      token.value = "";
      showToken(folder);
      tokenChanged();
    } catch (error) {
      tokenStatus.textContent = said(error);
    } finally {
      saveToken.disabled = removeToken.disabled = false;
    }
  };
  tokenForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = token.value.trim();
    if (!value) { token.focus(); return; }
    void setToken(value);
  });
  const set = async (value: string | null): Promise<void> => {
    save.disabled = true;
    try {
      const folder = await gateway.setFolder(value);
      show(folder);
      status.textContent = t("models.folderSaved");
    } catch (error) {
      status.textContent = said(error);
    } finally {
      save.disabled = false;
    }
  };
  form.addEventListener("submit", (event) => { event.preventDefault(); void set(input.value.trim() || null); });
  const refresh = async (): Promise<void> => {
    try { show(await gateway.folder()); } catch (error) { status.textContent = said(error); }
  };
  void refresh();
  return { refresh };
}
