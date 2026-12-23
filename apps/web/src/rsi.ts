import { parseCanonicalJson } from "@imbra/client-contracts";
import { locale, t } from "./i18n.js";
import { element } from "./panel-frame.js";

export const MAX_RSI_BYTES = 8 * 1024 * 1024;
interface Study {
  id: string;
  title: string;
  status: "recorded" | "partial";
  kind: "collection" | "experiment" | "training";
  facts: {label: string; value: string}[];
  metrics: {group: string; name: string; value: number; unit: string}[];
  steps: {step: number; action: string; status: string; repair_of: number}[];
  warnings: string[];
}

const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const label = (x: unknown): x is string => typeof x === "string" && !!x.trim() && x.length <= 256;
const list = (a: unknown, limit: number, check: (v: unknown, i: number) => boolean) =>
  Array.isArray(a) && a.length <= limit && a.every(check);

function study(x: unknown): boolean {
  return object(x) && label(x.id) && /^[a-zA-Z0-9_.-]{1,100}$/.test(x.id) && label(x.title)
    && (x.status === "recorded" || x.status === "partial")
    && (x.kind === "experiment" || x.kind === "collection" || x.kind === "training")
    && list(x.facts, 40, v => object(v) && label(v.label) && label(v.value))
    && list(x.warnings, 20, label)
    && list(x.metrics, 500, m => object(m) && label(m.name) && label(m.group) && label(m.unit)
      && typeof m.value === "number" && Number.isFinite(m.value))
    && list(x.steps, 500, (s, i) => object(s) && s.step === i + 1 && label(s.action) && label(s.status)
      && typeof s.repair_of === "number" && Number.isInteger(s.repair_of) && s.repair_of >= 0 && s.repair_of <= i);
}

export function readRSI(text: string): Study[] {
  try {
    if (text.length <= MAX_RSI_BYTES && new TextEncoder().encode(text).length <= MAX_RSI_BYTES) {
      const doc = parseCanonicalJson(text);
      if (object(doc) && doc.schema === "imbra.rsi.report/v1" && Array.isArray(doc.cards)
          && doc.cards.length && list(doc.cards, 128, study)) {
        const cards = doc.cards as unknown as Study[];
        if (new Set(cards.map(c => c.id)).size === cards.length) return cards;
      }
    }
  } catch { /* Surface the file format, never raw input or parser details. */ }
  throw new Error(t("research.rsiInvalid"));
}

function button(text: string, action: () => void, style = "") {
  const control = element("button", style, text);
  control.type = "button";
  control.addEventListener("click", action);
  return control;
}

function preview(title: string) {
  const article = element("article", "rw-answer rsi-report");
  article.tabIndex = 0;
  article.setAttribute("aria-label", title);
  return article;
}

function studyPicker(cards: Study[], optional: boolean) {
  const select = element("select");
  const title = optional ? t("research.rsiCompare") : t("research.rsiStudy");
  select.setAttribute("aria-label", title);
  if (optional) {
    const blank = element("option", "", t("research.rsiSingle"));
    blank.value = "";
    select.append(blank);
  }
  const options = cards.map((card, i) => {
    const option = element("option", "", (i + 1) + " · " + card.title);
    option.value = card.id;
    select.append(option);
    return option;
  });
  select.value = optional ? "" : cards[0]!.id;
  const control = element("label", "rsi-picker");
  control.append(element("span", "", cards.length > 1 ? (optional ? "B · " : "A · ") + title : title), select);
  const detail = element("div");
  const pane = element("div", "rsi-study");
  pane.append(control, detail);
  function update(exclude?: string) {
    for (const option of options) option.disabled = option.value === exclude;
    if (select.value === exclude) select.value = "";
    const card = cards.find(c => c.id === select.value);
    detail.replaceChildren();
    if (!card) return;
    const notes = element("details");
    notes.append(element("summary", "", t("research.rsiContext") + " · " + card.id));
    const facts = element("dl");
    for (const fact of card.facts) facts.append(element("dt", "", fact.label), element("dd", "", fact.value));
    notes.append(element("strong", "", card.title), facts);
    detail.append(notes);
    if (card.status === "partial") detail.append(element("strong", "rsi-warning", t("research.rsiPartial")));

    return card;
  }
  function filter(matches: Set<string>) {
    const selected = select.value;
    select.replaceChildren(...(optional ? [select.children[0]!] : []),
      ...options.filter(option => matches.has(option.value) || option.value === selected));
    select.value = selected;
  }
  return {pane, select, update, filter};
}

type Metric = Study["metrics"][number];
type Step = Study["steps"][number];
interface Row<T> { heading: string; left: T | undefined; right: T | undefined }

function metricRows(a: Metric[], b: Metric[]): Row<Metric>[] {
  // Prefer the same group. Only align differing groups if the name and unit
  // identify a single observation on each side. Never drop repeated measures.
  const same = (x: Metric, y: Metric) => x.name === y.name && x.unit === y.unit;
  const remaining = new Set(b);
  const rows = a.map((left): Row<Metric> => {
    const candidates = b.filter(m => same(m, left));
    const unique = candidates.length === 1 && a.filter(m => same(m, left)).length === 1;
    const right = candidates.find(m => remaining.has(m) && (m.group === left.group || unique));
    if (right) remaining.delete(right);
    return {heading: left.name, left, right};
  });
  for (const right of remaining) rows.push({heading: right.name, left: undefined, right});
  return rows;
}

function studyTable(a: Study, b: Study | undefined, steps: boolean, initial: string) {
  const number = new Intl.NumberFormat(locale(), {maximumSignificantDigits: 8});
  const scientific = new Intl.NumberFormat(locale(), {notation: "scientific", maximumSignificantDigits: 8});
  const rows: Row<Metric | Step>[] = steps
    ? Array.from({length: Math.max(a.steps.length, b?.steps.length ?? 0)}, (_, i) =>
      ({heading: String(i + 1), left: a.steps[i], right: b?.steps[i]}))
    : metricRows(a.metrics, b?.metrics ?? []);
  const section = element("div");
  const bar = element("div", "rsi-filter");
  const search = element("input");
  search.type = "search";
  search.className = steps ? "rsi-filter-steps" : "rsi-filter-metrics";
  search.placeholder = steps ? t("research.rsiSearchSteps") : t("research.rsiSearch");
  search.setAttribute("aria-label", search.placeholder);
  const count = element("span", "rsi-caption");
  count.setAttribute("role", "status");
  bar.append(search, count);
  const grid = element("table", steps ? "rsi-steps" : "rsi-metrics");
  const head = element("thead");
  const header = element("tr");
  for (const title of [steps ? t("research.rsiStep") : t("research.rsiMeasure"),
    b ? "A · " + a.id : steps ? t("research.rsiSequence") : t("research.rsiValue"), ...(b ? ["B · " + b.id] : [])]) {
    const th = element("th");
    th.scope = "col";
    const caption = element("span", "", title);
    caption.title = title;
    th.append(caption);
    header.append(th);
  }
  head.append(header);
  const body = element("tbody");
  grid.append(head, body);
  const empty = element("p", "rsi-caption", t("research.rsiNoMatches"));
  const more = button(t("research.rsiMore"), () => append(true));
  const text = (item?: Step | Metric) => !item ? "" : "value" in item
    ? [item.group, item.name, item.unit].join(" ") : [item.step, item.action, item.status].join(" ");
  const indexed = rows.map(row => [text(row.left), text(row.right)].join(" ").toLowerCase());
  let matches = rows;
  let shown = 0;
  function append(advance: boolean) {
    const chunk = matches.slice(shown, shown + 40);
    for (const item of chunk) {
      const row = element("tr");
      const title = element("th", "", item.heading);
      title.scope = "row";
      row.append(title);
      for (const value of b ? [item.left, item.right] : [item.left]) {
        const cell = element("td");
        if (!value) {
          cell.textContent = "—";
          cell.setAttribute("aria-label", t("research.rsiMissing"));
        } else if ("value" in value) {
          const magnitude = Math.abs(value.value);
          const format = magnitude >= 1e10 || (magnitude > 0 && magnitude < 1e-5) ? scientific : number;
          const score = element("strong", "", format.format(value.value));
          score.title = String(value.value);
          cell.append(score, element("span", "", " " + value.unit), element("small", "", value.group));
        } else {
          cell.append(element("strong", "", value.action), element("small", "", value.status));
          if (value.repair_of) cell.append(element("small", "rsi-repair", t("research.rsiRepair") + " " + value.repair_of));
        }
        row.append(cell);
      }
      body.append(row);
      if (advance && item === chunk[0]) {
        row.tabIndex = -1;
        row.focus();
      }
    }
    shown += chunk.length;
    count.textContent = shown + " / " + matches.length;
    more.hidden = shown === matches.length;
    grid.hidden = !matches.length;
    empty.hidden = !!matches.length;
  }
  function filter() {
    const q = search.value.trim().toLowerCase();
    matches = rows.filter((_, i) => indexed[i]!.includes(q));
    shown = 0;
    body.replaceChildren();
    append(false);
  }
  search.addEventListener("input", filter);
  section.append(bar, empty, grid, more);
  search.value = initial;
  filter();
  return section;
}

function studies(cards: Study[], comparePair = false) {
  const content = element("div", "rsi-content");
  const primary = studyPicker(cards, false);
  const compare = studyPicker(cards, true);
  if (comparePair && cards.length === 2) compare.select.value = cards[1]!.id;
  const pickers = element("div", "rsi-pickers");
  pickers.append(primary.pane);
  if (cards.length > 1) pickers.append(compare.pane);
  const tabs = element("div", "rsi-tabs");
  const warnings = element("div", "rsi-warnings");
  const tables = element("div");
  content.append(element("h3", "", t("research.rsiTitle") + " · " + cards.length),
    element("p", "rsi-caption", t("research.rsiNotice")));
  if (cards.length > 2) {
    const bar = element("div", "rsi-filter");
    const search = element("input");
    search.type = "search";
    search.placeholder = t("research.rsiFind");
    search.setAttribute("aria-label", search.placeholder);
    const count = element("span", "rsi-caption");
    count.setAttribute("role", "status");
    const index = cards.map(c => [c.title, c.id, ...c.facts.map(f => f.value)].join(" ").toLowerCase());
    search.addEventListener("input", () => {
      const query = search.value.trim().toLowerCase();
      const matches = new Set(cards.filter((_, i) => index[i]!.includes(query)).map(c => c.id));
      primary.filter(matches);
      compare.filter(matches);
      count.textContent = matches.size + " / " + cards.length;
    });
    bar.append(search, count);
    content.append(bar);
  }
  content.append(pickers, warnings, tabs, tables);
  let decisions = false;
  function update() {
    const a = primary.update()!;
    const b = compare.update(a.id);
    warnings.replaceChildren();
    for (const warning of new Set([...a.warnings, ...(b?.warnings ?? [])])) {
      const source = !b || (a.warnings.includes(warning) && b.warnings.includes(warning)) ? ""
        : a.warnings.includes(warning) ? "A · " : "B · ";
      warnings.append(element("p", "rsi-warning", source + warning));
    }
    const hasSteps = !!(a.steps.length || b?.steps.length);
    const hasMetrics = !!(a.metrics.length || b?.metrics.length);
    decisions = hasSteps && (!hasMetrics || decisions);
    const metricFilter = tables.querySelector<HTMLInputElement>(".rsi-filter-metrics");
    const stepFilter = tables.querySelector<HTMLInputElement>(".rsi-filter-steps");
    const metrics = hasMetrics ? studyTable(a, b, false, metricFilter?.value ?? "") : undefined;
    const steps = hasSteps ? studyTable(a, b, true, stepFilter?.value ?? "") : undefined;
    const metricTab = button(t("research.rsiMeasures"), () => show(false));
    const stepTab = button(t("research.rsiSequence"), () => show(true));
    function show(sequence: boolean) {
      decisions = sequence;
      metricTab.setAttribute("aria-pressed", String(!sequence));
      stepTab.setAttribute("aria-pressed", String(sequence));
      if (metrics) metrics.hidden = sequence;
      if (steps) steps.hidden = !sequence;
    }
    tabs.replaceChildren();
    tables.replaceChildren();
    if (metrics) { tabs.append(metricTab); tables.append(metrics); }
    if (steps) { tabs.append(stepTab); tables.append(steps); }
    tabs.hidden = !(hasMetrics && hasSteps);
    if (!metrics && !steps) {
      for (const notes of pickers.querySelectorAll("details")) notes.open = true;
    }
    show(decisions);
  }
  primary.select.addEventListener("change", update);
  compare.select.addEventListener("change", update);
  update();
  return content;
}

export function rsiPreview(cards: Study[]) {
  const article = preview(t("research.rsiTitle"));
  article.append(studies(cards));
  return article;
}

export function jobEndpoint(location: Location | undefined): string | null {
  if (!location) return null;
  if (location.protocol === "tauri:" && location.hostname === "localhost")
    return "http://127.0.0.1:8733/__imbra/rsi/jobs";
  if (location.protocol === "http:" && location.hostname === "127.0.0.1")
    return "/__imbra/rsi/jobs";
  return null;
}

interface Job {
  id: string;
  kind: "collect" | "train" | "evaluate";
  title: string;
  status: "ready" | "running" | "completed" | "interrupted" | "failed";
  attempt: number;
  exit_code: number | null;
  can_resume: boolean;
  can_start?: boolean;
  blocked?: string;
}

function jobList(data: unknown) {
  const valid = (job: unknown): job is Job =>
    object(job) && label(job.id) && label(job.title)
    && (job.kind === "collect" || job.kind === "train" || job.kind === "evaluate")
    && (job.status === "ready" || job.status === "running" || job.status === "completed"
      || job.status === "interrupted" || job.status === "failed")
    && typeof job.attempt === "number" && Number.isSafeInteger(job.attempt) && job.attempt >= 0
    && (job.exit_code === null || Number.isSafeInteger(job.exit_code))
    && typeof job.can_resume === "boolean"
    && (job.can_start === undefined || typeof job.can_start === "boolean")
    && (job.blocked == null || label(job.blocked));
  if (!object(data) || !label(data.session) || !Array.isArray(data.jobs) || !data.jobs.every(valid)
    || new Set(data.jobs.map(job => job.id)).size !== data.jobs.length) throw new Error();
  return {session: data.session, jobs: data.jobs, report: data.report === true};
}

type Command = {id: string; attempt: number; resume: boolean};

function jobRow(job: Job, prerequisite: string | undefined, submit: (command: Command) => void) {
  const {id, title, status, kind, attempt, exit_code} = job;
  const paused = status === "failed" && job.can_resume && exit_code === 75;
  const blocked = !!prerequisite && status !== "running" && status !== "completed";
  const state = paused ? "paused" : blocked ? "blocked" : status;
  const labels = {
    ready: t("research.rsiReady"), running: t("research.rsiRunning"), completed: t("research.rsiCompleted"),
    failed: t("research.rsiFailed"), interrupted: t("research.rsiInterrupted"), paused: t("research.rsiPaused"),
    blocked: t("research.rsiBlocked"),
  };
  const kinds = {
    collect: t("research.rsiCollect"), train: t("research.rsiTrain"), evaluate: t("research.rsiEvaluate"),
  };
  const row = element("section", "rsi-job");
  row.dataset.state = state;
  row.setAttribute("aria-label", title);
  row.tabIndex = -1;
  const info = element("div");
  const meta = element("div", "rsi-meta");
  meta.append(element("span", "rsi-state", labels[state]), element("span", "", kinds[kind]));
  if (attempt) meta.append(element("span", "", t("research.rsiAttempt", {attempt})));
  if (exit_code && !paused) meta.append(element("span", "", t("research.rsiExit") + " " + exit_code));
  info.append(meta, element("strong", "rsi-name", title));
  if (blocked) info.append(element("p", "rsi-caption", t("research.rsiPrerequisite", {job: prerequisite!})));
  else if (paused) info.append(element("p", "rsi-caption", t("research.rsiSaved")));
  else if (status === "failed" || status === "interrupted") {
    info.append(element("p", "rsi-caption", job.can_resume ? t("research.rsiSaved") : t("research.rsiCheckLog")));
  }
  row.append(info);
  if (status === "running" || blocked) return row;
  const controls = element("div", "rsi-controls");
  function action(resume: boolean) {
    const start = {
      collect: t("research.rsiStartCollect"), train: t("research.rsiStartTrain"), evaluate: t("research.rsiStartEvaluate"),
    };
    const name = resume ? t("research.rsiResume") : attempt ? t("research.rsiStart") : start[kind];
    const open = button(name, () => {
      const prompt = element("div", "rsi-prompt");
      prompt.setAttribute("role", "group");
      const question = t("research.rsiConfirm", {action: name, job: title, id});
      prompt.setAttribute("aria-label", question);
      prompt.append(element("strong", "", question),
        element("p", "", resume ? t("research.rsiConfirmResume") : t("research.rsiConfirmStart")));
      const choices = element("div", "rsi-controls");
      const cancel = button(t("research.rsiCancel"), () => {
        prompt.remove();
        controls.hidden = false;
        open.focus();
      });
      const confirm = button(name, () => submit({id, attempt, resume}), "rsi-primary");
      choices.append(cancel, confirm);
      prompt.append(choices);
      prompt.addEventListener("keydown", event => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        cancel.click();
      });
      controls.hidden = true;
      row.append(prompt);
      cancel.focus();
    }, resume || !attempt ? "rsi-primary" : "");
    open.setAttribute("aria-label", name + " · " + title);
    controls.append(open);
  }
  if (job.can_resume) action(true);
  if (job.can_start !== false) action(false);
  if (controls.children.length) row.append(controls);
  return row;
}

export function jobsPreview(url: string) {
  const article = preview(t("research.rsiJobs"));
  const content = element("div", "rsi-content");
  const header = element("div", "rsi-header");
  const status = element("p", "rsi-caption", t("research.rsiWaiting"));
  status.setAttribute("role", "status");
  const error = element("p", "rsi-warning");
  error.setAttribute("role", "alert");
  error.hidden = true;
  const list = element("div", "rsi-list");
  const refresh = button(t("research.rsiRefresh"), () => void load());
  const results = button(t("research.rsiResults"), () => void report(), "rsi-primary");
  results.hidden = true;
  const controls = element("div", "rsi-controls");
  controls.append(results, refresh);
  header.append(element("h3", "", t("research.rsiJobs")), controls);
  content.append(header, status, error, list);
  article.append(content);

  let session = "";
  let running = false;
  let submitting = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let request: AbortController | undefined;
  const options = {credentials: "omit", redirect: "error", cache: "no-store"} as const;
  const headers = {"X-Imbra-Client": "rsi"};
  const rendered = new WeakMap<Element, string>();
  function stop() {
    clearTimeout(timer);
    request?.abort();
    request = undefined;
  }
  queueMicrotask(() => {
    if (!article.parentElement) return;
    const observer = new MutationObserver(() => {
      if (article.parentElement) return;
      observer.disconnect();
      stop();
    });
    observer.observe(article.parentElement, {childList: true});
  });

  function begin() {
    stop();
    const current = request = new AbortController();
    timer = setTimeout(() => current.abort(), 12000);
    return current;
  }
  function finish() {
    clearTimeout(timer);
    request = undefined;
    submitting = false;
    list.removeAttribute("aria-busy");
    refresh.removeAttribute("aria-busy");
    results.removeAttribute("aria-busy");
    if (running && !content.hidden) timer = setTimeout(() => {
      if (article.isConnected) void load();
    }, 2000);
  }

  function render(data: ReturnType<typeof jobList>) {
    const {jobs} = data;
    results.hidden = !data.report;
    running = jobs.some(job => job.status === "running");
    const completed = jobs.filter(job => job.status === "completed").length;
    const progress = jobs.length ? t("research.rsiProgress", {completed, total: jobs.length}) + " · "
      + (running ? t("research.rsiAutoRefresh") : t("research.rsiJobNotice")) : t("research.rsiNoJobs");
    if (status.textContent !== progress) status.textContent = progress;
    for (const [i, job] of jobs.entries()) {
      const prerequisite = jobs.find(other => other.id === job.blocked)?.title ?? job.blocked;
      // Keep open confirmations and keyboard focus on unaffected jobs.
      // A new session must invalidate every command even if its job looks unchanged.
      const key = JSON.stringify([job, prerequisite]);
      const old = list.children[i];
      if (session === data.session && old && rendered.get(old) === key) continue;
      const row = jobRow(job, prerequisite, command => {
        if (row.parentElement === list && session === data.session && article.parentElement) void load(command);
      });
      rendered.set(row, key);
      const focused = old?.contains(document.activeElement);
      if (old) old.replaceWith(row); else list.append(row);
      if (focused) row.focus({preventScroll: true});
    }
    while (list.children.length > jobs.length) list.lastElementChild!.remove();
    session = data.session;
  }

  async function load(command?: Command) {
    if (submitting) return;
    const current = begin();
    const signal = current.signal;
    refresh.setAttribute("aria-busy", "true");
    if (command) {
      submitting = true;
      list.setAttribute("aria-busy", "true");
      status.textContent = t("research.rsiSubmitting");
    }
    try {
      if (command) {
        const result = await fetch(url, {...options, signal, method: "POST", body: JSON.stringify(command),
          headers: {"X-Imbra-Session": session, "Content-Type": "application/json"}});
        if (result.status !== 202) throw new Error();
      }
      const response = await fetch(url, {...options, signal, headers});
      if (!response.ok) throw new Error();
      const data = jobList(await response.json());
      if (current !== request) return;
      error.hidden = true;
      list.removeAttribute("aria-disabled");
      render(data);
    } catch {
      if (current !== request) return;
      running = false;
      session = "";
      if (list.contains(document.activeElement)) refresh.focus({preventScroll: true});
      list.setAttribute("aria-disabled", "true");
      for (const control of list.querySelectorAll("button")) control.disabled = true;
      results.hidden = true;
      status.textContent = list.children.length ? t("research.rsiStale") : "";
      error.textContent = command ? t("research.rsiConflict") : t("research.rsiUnavailable");
      error.hidden = false;
    } finally { if (current === request) finish(); }
  }

  async function report() {
    if (submitting || results.hidden) return;
    const current = begin();
    results.setAttribute("aria-busy", "true");
    try {
      const response = await fetch(url.replace(/\/jobs$/, "/report"), {...options, signal: current.signal, headers});
      if (!response.ok || Number(response.headers.get("Content-Length")) > MAX_RSI_BYTES) throw new Error();
      const cards = readRSI(await response.text());
      if (current !== request) return;
      const study = studies(cards, true);
      const back = button(t("research.rsiBack"), () => {
        study.remove();
        content.hidden = false;
        results.focus();
        void load();
      });
      study.prepend(back);
      content.hidden = true;
      article.append(study);
      article.scrollTop = 0;
      back.focus();
    } catch {
      if (current !== request) return;
      error.textContent = t("research.rsiNoReport");
      error.hidden = false;
    } finally { if (current === request) finish(); }
  }

  void load();
  return article;
}
