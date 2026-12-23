import { icon, type IconName } from "./icons.js";
import {mountVisualEvidence} from "./visual-evidence-view.js";
import { mountInvestigationView } from "./investigation-view.js";
import { element } from "./panel-frame.js";
import { mountWorkbench } from "./workbench-view.js";
import { parseResearchRecord } from "./research-record.js";
import { readAssessmentPackage } from "./scientific-assessment-reader.js";
import { mountScientificAssessments } from "./scientific-assessment-view.js";
import { harnessPreview, MAX_HARNESS_BYTES, readHarnessSummary } from "./harness-summary.js";
import { jobEndpoint, jobsPreview, MAX_RSI_BYTES, readRSI, rsiPreview } from "./rsi.js";
import { t } from "./i18n.js";

export interface ResearchRecordLoader {
  hasRecord(): boolean;
  showingHome(): boolean;
  showWorkspace(): void;
  setRun(available: boolean): void;
  destroy(): void;
}

export function mountResearchRecordLoader(panel:HTMLElement, workspace:string, request:(text:string)=>void, announce:(text:string)=>void, changed:(imported:boolean)=>void=()=>{}):ResearchRecordLoader {
  const space=panel.querySelector<HTMLElement>("#research-workspace")!;
  const toolbar=element("div","research-record-toolbar");
  const menu=element("details","research-open") as HTMLDetailsElement;
  const opener=element("summary","research-open-label",t("research.open"));
  const choices=element("div","research-open-menu");
  const open=element("button","",t("research.runRecordFile"));open.type="button";
  const assessment=element("button","",t("research.assessmentPackage"));assessment.type="button";
  const harness=element("button","",t("research.harnessOpen"));harness.type="button";
  const live=element("button","",t("research.backToLiveRun"));live.type="button";live.hidden=true;
  const label=element("span","research-record-label","");label.hidden=true;
  const input=element("input");input.type="file";input.accept=".json,application/json";input.hidden=true;input.setAttribute("aria-label",t("research.openResearchRunRecord"));
  const assessmentInput=element("input");assessmentInput.type="file";assessmentInput.accept=".json,application/json";assessmentInput.hidden=true;assessmentInput.setAttribute("aria-label",t("research.openScientificAssessmentPackage"));
  const harnessInput=element("input");harnessInput.type="file";harnessInput.accept=".json,application/json";harnessInput.hidden=true;harnessInput.setAttribute("aria-label",t("research.harnessOpen"));
  const rsi=element("button","",t("research.rsiOpen"));rsi.type="button";
  const rsiInput=element("input");rsiInput.type="file";rsiInput.accept=".json,application/json";rsiInput.hidden=true;rsiInput.setAttribute("aria-label",t("research.rsiOpen"));
  const jobs=element("button","",t("research.rsiJobs"));jobs.type="button";
  const api = jobEndpoint(globalThis.location);
  const endpoint = api && (globalThis.location?.protocol === "tauri:" ||
    document.querySelector('meta[name="imbra-rsi-host"]')) ? api : null;
  choices.append(open,harness,rsi,assessment);
  if(endpoint) choices.append(jobs);
  menu.append(opener,choices);
  for(const choice of [open,harness,assessment,rsi,jobs])choice.addEventListener("click",()=>{menu.open=false;});
  toolbar.append(menu,live,label,input,assessmentInput,harnessInput,rsiInput);
  const header=panel.querySelector(".workspace-pane-header");
  if(header)header.append(toolbar);else panel.insertBefore(toolbar,space);
  const preview=element("div","research-imported-host");preview.hidden=true;space.append(preview);
  let mounted:{destroy():void}|null=null;
  // Return keyboard focus to the entry point after closing a record.
  let returnOpener:HTMLElement=opener;
  let generation=0;
  const liveHost=():HTMLElement|null=>panel.querySelector<HTMLElement>("#research-workbench");
  const home = element("section", "research-home");
  home.tabIndex = -1;
  const intro = element("div", "research-start");
  const title = element("h3", "", t("shell.researchStart"));
  const note = element("p", "", t("shell.researchIntro"));
  const local = element("div", "study-options");
  const files = element("div", "study-options");
  const shared = element("button", "", t("shell.studyLibrary"));
  shared.type = "button";
  const library = element("button", "", t("shell.researchHome"));
  library.type = "button";
  library.hidden = true;
  toolbar.append(library);
  const action = (button: HTMLButtonElement, symbol: IconName, copy: string) => {
    const link = element("button", "study-action");
    link.type = "button";
    const words = element("span");
    words.append(element("strong", "", (button.textContent ?? "").replace(/…$/, "")), element("span", "", copy));
    link.append(icon(symbol), words, icon("chevronRight"));
    link.addEventListener("click", () => { returnOpener = link; button.click(); });
    return link;
  };
  const saved = action(shared, "books", t("shell.studyHint"));
  const tasks = action(jobs, "flask", t("shell.jobsHint"));
  saved.dataset["researchAction"] = "studies";
  tasks.dataset["researchAction"] = "jobs";
  saved.hidden = shared.hidden = true;
  if (endpoint) {
    choices.append(shared);
    local.append(saved, tasks);
    // Probe only the fixed local host. The collection itself is loaded on request.
    void fetch(endpoint, {headers: {"X-Imbra-Client": "rsi"}, cache: "no-store", credentials: "omit", redirect: "error"})
      .then(async response => {
        if (!response.ok) throw new Error();
        const data = await response.json();
        saved.hidden = shared.hidden = data?.studies !== true;
      }).catch(() => { tasks.hidden = true; });
  }
  files.append(action(rsi, "chart", t("shell.importExperiments")), action(open, "history", t("shell.importRecord")),
    action(harness, "terminal", t("shell.importHarness")), action(assessment, "check", t("shell.importAssessment")));
  intro.append(title, note, local, element("h4", "", t("shell.openFile")), files);
  home.append(intro);
  space.append(home);
  let haveRun = true;
  let panelRequested = false;
  let browsing = globalThis.location?.hash === "#research";
  const sync = () => {
    const available = haveRun || panelRequested;
    home.hidden = !!mounted || (available && !browsing);
    live.hidden = !mounted && (!available || !browsing);
    live.textContent = available && !(mounted && browsing)
      ? (haveRun ? t("research.backToLiveRun") : t("shell.workbench")) : t("shell.researchHome");
    library.hidden = !available || !home.hidden || browsing;
    const host = liveHost();
    if (host) host.hidden = !home.hidden || !!mounted;
  };
  const reset = (browse: boolean) => {
    generation++;
    mounted?.destroy();
    mounted = null;
    preview.hidden = label.hidden = true;
    label.textContent = "";
    browsing = browse && (haveRun || panelRequested);
    sync();
    changed(false);
    (home.hidden ? opener : home.contains?.(returnOpener) ? returnOpener : home).focus();
    returnOpener = opener;
  };
  library.addEventListener("click", () => reset(true));
  menu.addEventListener("keydown", event => {
    if (event.key === "Escape" && menu.open) {
      event.preventDefault();
      menu.open = false;
      opener.focus();
    }
  });
  menu.addEventListener("focusout", event => {
    if (event.relatedTarget && !menu.contains(event.relatedTarget as Node)) menu.open = false;
  });
  sync();
  open.addEventListener("click",()=>input.click());
  const showPreview = (article: HTMLElement, title: string) => {
    mounted?.destroy();
    preview.replaceChildren(article);
    mounted = { destroy() { preview.replaceChildren(); } };
    preview.hidden = false;
    const host = liveHost();
    if (host) host.hidden = true;
    sync(); changed(true);
    live.hidden = label.hidden = false;
    label.textContent = title;
    article.focus();
  };
  jobs.addEventListener("click", () => {
    if (!endpoint) return;
    generation++;
    showPreview(jobsPreview(endpoint), t("research.rsiJobs"));
  });
  shared.addEventListener("click", async () => {
    menu.open = false;
    if (!endpoint) return;
    const current = ++generation;
    try {
      const response = await fetch(endpoint.replace(/jobs$/, "studies"), {
        credentials: "omit", redirect: "error", cache: "no-store", headers: {"X-Imbra-Client": "rsi"}
      });
      if (!response.ok || Number(response.headers.get("Content-Length")) > MAX_RSI_BYTES) throw new Error();
      const records = readRSI(await response.text());
      if (current === generation) showPreview(rsiPreview(records), t("shell.studyLibrary"));
    } catch {
      if (current === generation) announce(t("research.rsiInvalid"));
    }
  });
  rsi.addEventListener("click", () => rsiInput.click());
  rsiInput.addEventListener("change", async () => {
    const file = rsiInput.files?.[0];
    if (!file) return;
    rsiInput.value = "";
    const current = ++generation;
    try {
      if (file.size > MAX_RSI_BYTES) throw new Error();
      const text = await file.text();
      if (current !== generation) return;
      showPreview(rsiPreview(readRSI(text)), t("research.rsiTitle"));
    } catch {
      if (current === generation) announce(t("research.rsiInvalid"));
    }
  });
  harness.addEventListener("click", () => harnessInput.click());
  harnessInput.addEventListener("change", async () => {
    const file = harnessInput.files?.[0];
    if (!file) return;
    harnessInput.value = "";
    const current = ++generation;
    try {
      if (file.size > MAX_HARNESS_BYTES) throw new Error(t("research.harnessInvalid"));
      const text = await file.text();
      if (current !== generation) return;
      const article = harnessPreview(readHarnessSummary(text));
      showPreview(article, t("research.harnessTitle"));
    } catch {
      if (current === generation) announce(t("research.harnessInvalid"));
    }
  });
  assessment.addEventListener("click",()=>assessmentInput.click());
  assessmentInput.addEventListener("change",()=>{
    const file=assessmentInput.files?.[0];if(!file)return;
    assessmentInput.value="";
    const current=++generation;
    void(async()=>{
      try{
        if(file.size>1024*1024)throw new Error("Assessment package exceeds 1 MiB.");
        const bytes = await file.arrayBuffer();
        if (current !== generation) return;
        const verified = await readAssessmentPackage(new Uint8Array(bytes));
        if(current!==generation)return;
        mounted?.destroy();preview.hidden=false;mounted=mountScientificAssessments(preview,verified);
        const host=liveHost();if(host)host.hidden=true;
        sync(); changed(true);live.hidden=false;label.hidden=false;label.textContent=t("research.preparedAssessmentPackage", { name: file.name });
        announce(`Opened ${verified.collection.assessments.length} assessment records with checked source integrity. Package is read-only and unbound. Live session preserved.`);
      }catch(error){if (current === generation) announce(error instanceof Error?error.message:"Could not read the assessment package.");}
    })();
  });
  live.addEventListener("click", () => reset(!!mounted && browsing));
  input.addEventListener("change",()=>{
    const file=input.files?.[0];if(!file)return;
    input.value="";
    const current=++generation;
    void(async()=>{
      try{
        if(file.size>50*1024*1024)throw new Error("Run record exceeds 50 MB.");
        const text = await file.text();
        if (current !== generation) return;
        const record = parseResearchRecord(text, file.name);
        mounted?.destroy();preview.hidden=false;
        const workbenchOptions={run:record.run,problem:null,program:null,principals:[],addressable:[],workspace:`${workspace}:imported-record`,objective:record.objective,recordedModel:record.model,recordedReviewer:record.reviewer,request,announce};
        if(record.investigation){
          preview.replaceChildren();
          const modes=element("div","wb-toolbar"),journeyButton=element("button","",t("investigation.modeInvestigation")),workbenchButton=element("button","",t("investigation.modeWorkbench"));
          journeyButton.type=workbenchButton.type="button";
          const journeyHost=element("div"),workbenchHost=element("div");
          journeyHost.className="investigation-host";
          workbenchHost.hidden=true;modes.append(journeyButton,workbenchButton);preview.append(modes,journeyHost,workbenchHost);
          const journey=mountInvestigationView(journeyHost,record.investigation);
          const visualHost=element("div"),visualButton=element("button","",t("investigation.modeVisual"));visualButton.type="button";visualHost.hidden=true;preview.append(visualHost);
          const visual=record.visualEvidence?mountVisualEvidence(visualHost,record.visualEvidence):null;if(visual)modes.prepend(visualButton);
          let workbench:ReturnType<typeof mountWorkbench>|null=null;
          const selectMode=(investigation:boolean)=>{
            visualHost.hidden=true;visualButton.setAttribute("aria-pressed","false");journeyHost.hidden=!investigation;workbenchHost.hidden=investigation;
            journeyButton.setAttribute("aria-pressed",String(investigation));workbenchButton.setAttribute("aria-pressed",String(!investigation));
            if(!investigation&&!workbench)workbench=mountWorkbench(workbenchHost,workbenchOptions);
          };
          journeyButton.addEventListener("click",()=>selectMode(true));workbenchButton.addEventListener("click",()=>selectMode(false));selectMode(true);
          const selectVisual=()=>{journeyHost.hidden=true;workbenchHost.hidden=true;visualHost.hidden=false;visualButton.setAttribute("aria-pressed","true");journeyButton.setAttribute("aria-pressed","false");workbenchButton.setAttribute("aria-pressed","false");};visualButton.addEventListener("click",selectVisual);if(visual)selectVisual();
          mounted={destroy(){visual?.destroy();journey.destroy();workbench?.destroy();preview.replaceChildren();}};
        }else mounted=mountWorkbench(preview,workbenchOptions);
        const host=liveHost();if(host)host.hidden=true;
        sync(); changed(true);live.hidden=false;label.hidden=false;label.textContent=t("research.readOnlyRecord", { name: file.name });
        announce(`Opened ${file.name}: ${record.run.calls.length} recorded calls. Live session preserved.`);
      }catch(error){if (current === generation) announce(error instanceof Error?error.message:"Could not read the run record.");}
    })();
  });
  return {
    hasRecord: () => mounted !== null,
    showingHome: () => !home.hidden,
    showWorkspace() {
      panelRequested = true;
      if (mounted) reset(false);
      browsing = false;
      sync();
    },
    setRun(available) {
      if (haveRun === available) return;
      haveRun = available;
      panelRequested = false;
      sync();
    },
    destroy() {
      generation++;
      mounted?.destroy();
      mounted = null;
      home.remove();
      preview.remove();
      toolbar.remove();
      const host = liveHost();
      if (host) host.hidden = false;
      changed(false);
    },
  };
}
