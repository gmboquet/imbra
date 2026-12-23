import { mountCaseBar, readCaseState, type CaseState } from "./case-bar.js";
import type { PreviewSource } from "./resource-preview-events.js";
import { runShape } from "./research-journey-model.js";
import type { RunReply } from "./run-reply.js";
import { sourcesPanel } from "./panel-sources.js";
import { supportPanel } from "./panel-support.js";
import { qualificationPanel } from "./panel-qualification.js";
import { hypothesesPanel } from "./panel-hypotheses.js";
import { branchesPanel } from "./panel-branches.js";
import { questionsPanel } from "./panel-questions.js";
import { inversionPanel } from "./panel-inversion.js";
import { rulesPanel } from "./panel-rules.js";
import { coupledPanel } from "./panel-coupled.js";
import { waveformPanel } from "./panel-waveform.js";
import { spatialPanel } from "./panel-spatial.js";
import { reproducibilityPanel } from "./panel-reproducibility.js";
import { tasksPanel } from "./panel-tasks.js";
import { standardsPanel } from "./panel-standards.js";
import { calibrationPanel } from "./panel-calibration.js";
import type { EventEnvelope, Problem, Program } from "@imbra/client-contracts";
import { PRESETS, type PanelType } from "./dock.js";
import { Dock } from "./dock-view.js";
import { element, mountContained, type PanelHandle } from "./panel-frame.js";
import { chainPanel, callsPanel } from "./panel-chain.js";
import { computationPanel } from "./panel-computation.js";
import { dataPanel } from "./panel-data.js";
import { evidencePanel } from "./panel-evidence.js";
import { knowledgePanel } from "./panel-knowledge.js";
import { mapPanel } from "./panel-map.js";
import { spatialEvidencePanel } from "./panel-spatial-evidence.js";
import { crossplotPanel } from "./panel-crossplot.js";
import { gapPanel } from "./panel-gap.js";
import { seismicPanel } from "./panel-seismic.js";
import { geoScenePanel } from "./panel-geo-scene.js";
import { capabilityPanel } from "./panel-capability.js";
import { decisionSetupPanel } from "./panel-decision-setup.js";
import { actionComparisonPanel } from "./panel-action-comparison.js";
import { validationPanel } from "./panel-validation.js";
import { evidenceCoveragePanel } from "./panel-evidence-coverage.js";
import { evidenceUpdatePanel } from "./panel-evidence-update.js";
import { sectionPanel } from "./panel-section.js";
import { imageryPanel } from "./panel-imagery.js";
import { matrixPanel } from "./panel-matrix.js";
import { wellPanel } from "./panel-well.js";
import { progressPanel } from "./panel-progress.js";
import { projectPanel } from "./panel-project.js";
import { filePreviewPanel } from "./panel-file-preview.js";
import { reasoningPanel } from "./panel-reasoning.js";
import { projectView, type AddressableLike } from "./project-model.js";
import type { Modality } from "./modalities.js";
import type { ResearchRun } from "./research-run.js";
import { SelectionBus, describeSelection, type Selection } from "./selection.js";
import { LOCALE_CHANGED, t } from "./i18n.js";
import type { ProgramNode } from "./decomposition.js";
import { mountResearchJourney } from "./research-journey.js";
import type {
  SmartGisAcceptedConnection,
  SmartGisAnalysisInput,
  SmartGisAnalysisReceipt,
  SmartGisStatus,
  SmartGisVerificationRequestReceipt,
} from "./smartgis.js";

/**
 * The research workbench: a dock, the panels registered in it, and the one selection they share.
 *
 * This is the only file that knows about all of them, and it is deliberately thin. Everything it does
 * is assembly — which panels exist, what a preset is, where the layout is stored, and how a panel that
 * wants to say something to the person reaches the transport that carries user intent.
 */

/**
 * The panels a reader can arrange. Progress is deliberately not among them.
 *
 * It pins under the workspace title bar in every arrangement instead of being a tab somebody has to
 * choose — how far a run got is the question every reading of it starts with, and a strip that has to
 * be opened is a strip most readers never see. Registering it here as well would give a stored layout
 * a second copy as a tab, so it is mounted directly below.
 */
export const PANELS = [
  chainPanel,
  dataPanel,
  mapPanel,
  spatialEvidencePanel,
  reasoningPanel,
  knowledgePanel,
  callsPanel,
  matrixPanel,
  wellPanel,
  crossplotPanel,
  imageryPanel,
  gapPanel,
  seismicPanel,
  geoScenePanel,
  capabilityPanel,
  decisionSetupPanel,
  evidenceCoveragePanel,
  sourcesPanel,
  supportPanel,
  qualificationPanel,
  hypothesesPanel,
  branchesPanel,
  questionsPanel,
  inversionPanel,
  rulesPanel,
  coupledPanel,
  waveformPanel,
  spatialPanel,
  reproducibilityPanel,
  tasksPanel,
  standardsPanel,
  calibrationPanel,
  actionComparisonPanel,
  evidenceUpdatePanel,
  validationPanel,
  sectionPanel,
  computationPanel,
  evidencePanel,
  projectPanel,
  filePreviewPanel,
];

export interface WorkbenchOptions {
  /** Display metadata of an explicitly opened record, separate from the admitted live Problem. */
  objective?: string;
  recordedModel?: string;
  recordedReviewer?: string;
  /** What the run said back, read from its events. */
  reply?: RunReply | null;
  run: ResearchRun | null;
  problem: Problem | null;
  program: Program | null;
  principals: readonly string[];
  addressable: readonly AddressableLike[];
  /** Which daemon and which problem this arrangement belongs to. Two runs do not share a layout. */
  workspace: string;
  /** Hand a composed sentence to whatever carries what a person wants done. */
  request?(text: string): void;
  artifactUrl?(artifactID: string): string;
  /** Record the person's own verdict on a reply — see `research-journey.ts`. */
  judgeReply?(runID: string, delivered: boolean): Promise<boolean | void> | void;
  /** Attach a project id to a conversation — see `Conversation.attachedProjectIds` in `conversations.ts`. */
  attachProject?(conversationId: string, projectId: string): void;
  /** Open the local project workspace with the currently selected conversation, if any. */
  openProject?(): void;
  /** Give a bare source (a path, a guessed kind) the fetchers that make it previewable — see `panel-file-preview.ts`. */
  resolvePreview?(source: PreviewSource): PreviewSource;
  /** What this machine says it can read, so a project can be told its inputs are unreadable. */
  modalities?: readonly Modality[];
  /** Read fresh: a correlation that only sees the events present at mount finds nothing. */
  eventsNow?(): readonly EventEnvelope[];
  /**
   * The case this workspace is working on.
   *
   * Absent on a gateway with no case route, and the bar is then not mounted at all rather than
   * mounted empty — "no case is loaded" is a statement about the workspace, and a client talking to a
   * daemon that cannot answer the question has no business making it.
   */
  caseOf?(): Promise<unknown>;
  /** What this workspace has read. Absent on a gateway with no source inventory. */
  sourcesOf?(): Promise<{ sources: unknown[]; because: string }>;
  /** The alternatives this workspace holds, each with where it stands against the current snapshot. */
  branchesOf?(): Promise<{ branches: unknown[]; because: string }>;
  takeBranch?(input: { label: string; parentId: string | null; problemId: string | null; changes: string[] }): Promise<{ branch: unknown }>;
  /** The questions this investigation is pursuing, each with where its newest assessment stands. */
  questionsOf?(): Promise<{ questions: unknown[]; because: string }>;
  askQuestion?(input: { text: string; problemId: string | null }): Promise<{ question: unknown }>;
  assessQuestion?(input: { questionId: string; assessment: string; supports: string[]; challenges: string[] }): Promise<{ question: unknown }>;
  /** Check standing rules against records. Absent on a gateway without the route. */
  checkRules?(body: unknown): Promise<never>;
  /** Check how models are wired together. Absent on a gateway without the route. */
  checkCoupled?(body: unknown): Promise<never>;
  /** What is near a place. Absent on a gateway that holds no coordinates. */
  spatialNear?(query: { x: number; y: number; crs: string; radius: number | null; limit: number }): Promise<never>;
  /** Which observations fall inside a shape. */
  spatialInside?(shape: { crs: string; ring: { x: number; y: number }[] | null; extent: number[] | null }): Promise<never>;
  /** Move a point between coordinate systems, recording the path. */
  spatialReproject?(query: {
    x: number; y: number; from: string; to: string;
    shift: { dx: number; dy: number; dz: number; accuracy: number; source: string } | null;
  }): Promise<never>;
  /** What holds up a surface at one point. */
  supportAt?(x: number, y: number, signal?: AbortSignal): Promise<never>;
  /** Fold one observation into a prior estimate. */
  assimilate?(body: unknown): Promise<never>;
  /** Everything this workspace records about how its results were made. */
  derivationsOf?(): Promise<{ derivations: unknown[]; count: number; because: string }>;
  /** Make a bounded set of results again. */
  rerunDerivations?(refs: string[]): Promise<never>;
  /** The program as a tree and the run as jobs. */
  taskOutline?(): Promise<never>;
  /** Whether two results under a standard can be put beside each other. */
  comparableResults?(body: unknown): Promise<never>;
  /** How well this workspace's own confidence numbers match what happened. */
  calibration?: unknown;
  /** Read a recording's amplitude over time. Absent on a gateway that cannot decode one. */
  audioEnvelope?(path: string, options: { buckets: number }): Promise<never>;
  /** What frequencies a stretch of a recording contains. */
  audioSpectrum?(path: string, options: { from: number; to: number }): Promise<never>;
  /** Fit a model to observations. Absent on a gateway without the route. */
  fitModel?(body: unknown): Promise<never>;
  /** Hold competing explanations and say what follows. Absent on a gateway without the route. */
  believe?(body: unknown): Promise<never>;
  /** What each fitted capability was established on. Absent on a gateway with no registry. */
  qualificationsOf?(): Promise<never>;
  /** Which parts of a surface over an extent are measured rather than drawn. */
  supportOver?(grid: { west: number; south: number; east: number; north: number; width: number; height: number }, signal?: AbortSignal): Promise<never>;
  /** What an absence of a thing, in a place, is entitled to mean. */
  absenceOf?(what: string, where: string | null): Promise<{ entitlement: { kind: string; sources: string[]; because: string } }>;
  /** Run a SmartGIS analysis through the credential-owning local gateway and retain it on this run. */
  smartGisAnalyze?(input: SmartGisAnalysisInput): Promise<SmartGisAnalysisReceipt>;
  /** Read local SmartGIS credential readiness without implying remote acceptance. */
  smartGisStatus?(): Promise<SmartGisStatus>;
  /** Establish remote acceptance through read-only service and model discovery. */
  smartGisCheckConnection?(): Promise<SmartGisAcceptedConnection>;
  /** Ask Zero2x to send a one-time login code to the account owner. */
  smartGisRequestEmailCode?(email: string): Promise<SmartGisVerificationRequestReceipt>;
  /** Exchange the one-time code and accept the session only after read-only catalogue checks. */
  smartGisCompleteEmailLogin?(email: string, code: string): Promise<SmartGisAcceptedConnection>;
  /** The admitted Problem's own acceptance keys, so the editor extends a vocabulary that exists. */
  acceptanceKeys?: readonly string[];
  /** Send an objective to the platform, reporting what happened rather than assuming. */
  submit?(objective: string, wallSeconds: number): Promise<{ ok: boolean; why: string }>;
  /** Say what a keyboard command did, for a reader who cannot see the layout change. */
  announce?(message: string): void;
}

export interface MountedWorkbench {
  dock: Dock;
  bus: SelectionBus;
  updateRun(run: ResearchRun | null, problem: Problem | null, reply?: RunReply | null): void;
  showPanel(type: string, callID?: string, requested?: Record<string, unknown>): void;
  /**
   * Bring a Dock panel forward, switching into panels mode first if the guided journey is showing.
   *
   * `dock.revealType` alone adds or focuses the tile in the tree, but the mode toggle that actually
   * shows the Dock (`changeMode`) is this module's own closure state — a tile revealed while guided mode
   * is on screen landed in the tree correctly and stayed invisible, because nothing told the workbench
   * to switch. Attaching a project or opening a file is exactly the moment that switch belongs.
   */
  reveal(type: PanelType, params?: Record<string, unknown>, options?: { maximise?: boolean }): void;
  destroy(): void;
}

/**
 * Move an arrangement off the key it used to live under, and clear the rest.
 *
 * Layouts were once stored per problem, which meant a new one every time anything was submitted: a
 * person who had arranged their workspace lost it on their next question, and every abandoned key
 * stayed in storage for good. Adopting the newest of them rather than starting from a preset means
 * the fix does not itself throw away the arrangement it exists to protect.
 *
 * Runs once and is then a no-op, because it removes what it reads.
 */
/*
 * The shape a per-problem key actually had, and nothing wider.
 *
 * The migration matched every key starting `imbra.app:dock:${workspace}:`, and two things that are not
 * old layouts start that way. An opened run record stores its arrangement under
 * `${workspace}:imported-record`, so every app open deleted it — and when the live workspace had no
 * layout of its own, adopted the record's map-and-evidence arrangement as the live one. And `:` is
 * both this key's separator and part of an origin, so for a daemon on the default port the prefix
 * `imbra.app:dock:http://127.0.0.1:` matched another workspace's key, `…127.0.0.1:8732`, and took it.
 *
 * Old keys were `${workspace}:${problemID}`, where the id is `no-problem` or `problem-…` and holds no
 * colon. Matching that exactly leaves every other key where it is, without changing a key format that
 * stored layouts depend on.
 */
const LEGACY_PROBLEM = /^(?:no-problem|problem-[^:]*)$/;

export function adoptOldLayout(storageKey: string, workspace: string): void {
  try {
    const prefix = `imbra.app:dock:${workspace}:`;
    // `length` and `key()`, the Storage interface, rather than `Object.keys(localStorage)`, which leans
    // on the object's legacy named properties. The test fixture's storage has none, so there the
    // migration saw no keys at all and its tests passed without it ever running.
    const all = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
      .filter((key): key is string => key !== null);
    const stale = all.filter(
      (key) => key.startsWith(prefix) && LEGACY_PROBLEM.test(key.slice(prefix.length)),
    );
    if (stale.length === 0) return;
    if (localStorage.getItem(storageKey) === null) {
      // The last one written is the arrangement somebody was actually using.
      const newest = stale[stale.length - 1]!;
      const held = localStorage.getItem(newest);
      if (held !== null) localStorage.setItem(storageKey, held);
    }
    for (const key of stale) localStorage.removeItem(key);
  } catch {
    /* A browser refusing storage costs the migration and nothing else. */
  }
}

export function mountWorkbench(root: HTMLElement, options: WorkbenchOptions): MountedWorkbench {
  root.replaceChildren();
  root.classList.add("workbench");

  const bus = new SelectionBus();
  const modeBar = element("div", "rj-mode");
  const journeyRoot = element("div");
  const bar = element("div", "wb-bar");
  const caseHost = element("div", "wb-case-host");
  const strip = element("div", "wb-strip-host");
  const dockRoot = element("div", "wb-dock-root");
  const status = element("p", "wb-status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  /*
   * The case first, because it is what qualifies everything under it. A study area or an evidence
   * revision discovered *after* reading a result is a correction; read before, it is context.
   *
   * `bar` is not in this list: the arrangement controls ride on the mode row instead of holding a
   * band of their own. Four bands of header — mode, case, arrangement, run status — took the top
   * quarter of the window before a single panel began, and three of those four were chrome about how
   * the workbench is put together rather than about the run. Which arrangement is showing and how to
   * change it are the same subject, so they share the one row.
   */
  root.append(modeBar, caseHost, journeyRoot, strip, dockRoot, status);

  const announce = (message: string): void => {
    status.textContent = message;
    options.announce?.(message);
  };

  const problemID = options.problem?.problem_id ?? "no-problem";
  /*
   * The arrangement belongs to the workspace, not to a Problem.
   *
   * Keying it per problem sounded right — two runs, two arrangements — and is wrong the first time
   * somebody uses it: submitting anything mints a new problem id, so the layout they had just built
   * vanished and the workspace reset to a preset at the exact moment they pressed a button. An
   * arrangement is a way of looking at work, and it outlives any one question.
   */
  const storageKey = `imbra.app:dock:${options.workspace}`;
  adoptOldLayout(storageKey, options.workspace);

  /*
   * Everything a panel needs that is not the run itself.
   *
   * Passed as shared parameters rather than through a second channel, so a panel reads one bag and a
   * layout restored from storage cannot end up with a panel that has half its inputs.
   */
  const sharedParams: Record<string, unknown> = {
    /*
     * Which workspace these panels belong to.
     *
     * Carried rather than read from a module-level default: records scoped by a shared default in
     * this codebase once leaked one workspace's into every other, and every caller saw the same
     * object so nothing caught it. A panel that stores anything per workspace reads this.
     */
    workspace: options.workspace,
    programNodes: (options.program?.nodes ?? []) as unknown as ProgramNode[],
    /*
     * Absent on a gateway with no inventory route, and the panel then says it cannot tell what was
     * looked at — which is a different sentence from saying nothing was.
     */
    /*
     * Absent on a gateway with no branch route, and the panel then says the workspace cannot record
     * alternatives — which is a different sentence from saying none have been taken.
     */
    branches: {
      ...(options.branchesOf ? { list: options.branchesOf } : {}),
      ...(options.takeBranch ? { take: options.takeBranch } : {}),
    },
    questions: {
      ...(options.questionsOf ? { list: options.questionsOf } : {}),
      ...(options.askQuestion ? { ask: options.askQuestion } : {}),
      ...(options.assessQuestion ? { assess: options.assessQuestion } : {}),
    },
    sources: {
      ...(options.sourcesOf ? { sources: options.sourcesOf } : {}),
      ...(options.absenceOf ? { absence: options.absenceOf } : {}),
    },
    support: {
      ...(options.supportOver ? { supportOver: options.supportOver } : {}),
      ...(options.supportAt ? { supportAt: options.supportAt } : {}),
    },
    qualification: { ...(options.qualificationsOf ? { qualifications: options.qualificationsOf } : {}) },
    hypotheses: { ...(options.believe ? { believe: options.believe } : {}) },
    inversion: {
      ...(options.fitModel ? { fit: options.fitModel } : {}),
      ...(options.assimilate ? { assimilate: options.assimilate } : {}),
    },
    rules: { ...(options.checkRules ? { check: options.checkRules } : {}) },
    coupled: { ...(options.checkCoupled ? { check: options.checkCoupled } : {}) },
    tasks: { ...(options.taskOutline ? { outline: options.taskOutline } : {}) },
    standards: { ...(options.comparableResults ? { comparable: options.comparableResults } : {}) },
    calibration: { ...(options.calibration === undefined ? {} : { calibration: options.calibration }) },
    reproducibility: {
      ...(options.derivationsOf ? { derivations: options.derivationsOf } : {}),
      ...(options.rerunDerivations ? { rerun: options.rerunDerivations } : {}),
    },
    spatial: {
      ...(options.spatialNear ? { near: options.spatialNear } : {}),
      ...(options.spatialInside ? { inside: options.spatialInside } : {}),
      ...(options.spatialReproject ? { reproject: options.spatialReproject } : {}),
    },
    smartgis: {
      ...(options.smartGisAnalyze ? { analyze: options.smartGisAnalyze } : {}),
      ...(options.smartGisStatus ? { status: options.smartGisStatus } : {}),
      ...(options.smartGisCheckConnection ? { check: options.smartGisCheckConnection } : {}),
      ...(options.smartGisRequestEmailCode ? { requestEmailCode: options.smartGisRequestEmailCode } : {}),
      ...(options.smartGisCompleteEmailLogin ? { completeEmailLogin: options.smartGisCompleteEmailLogin } : {}),
    },
    waveform: {
      ...(options.audioEnvelope ? { envelopeOf: options.audioEnvelope } : {}),
      ...(options.audioSpectrum ? { spectrumOf: options.audioSpectrum } : {}),
    },
    project: {
      view: projectView({
        problem: options.problem,
        program: options.program,
        run: options.run,
        principals: options.principals,
        addressable: options.addressable,
      }),
      workspace: options.workspace,
      principalID: options.principals[0] ?? "you",
      modalities: options.modalities ?? [],
      acceptanceKeys: options.acceptanceKeys ?? Object.keys(options.problem?.acceptance ?? {}),
      budgetedWallSeconds: options.problem?.budget?.wall_seconds ?? null,
      ...(options.eventsNow ? { eventsNow: options.eventsNow } : {}),
      ...(options.submit ? { submit: options.submit } : {}),
      ...(options.request ? { request: options.request } : {}),
      ...(options.attachProject ? { attachProject: options.attachProject } : {}),
    },
    filePreview: {
      ...(options.resolvePreview ? { resolve: options.resolvePreview } : {}),
    },
  };

  /*
   * Open on the thing there is to do.
   *
   * `Investigate` reads a finished run, and on a workspace where nothing has run it is four panels
   * each explaining that there is nothing to show — with the one panel that does have work in it, the
   * project, reachable only from a button somebody has no reason to press. So a workspace with no
   * calls opens on `Project`, and one with a run opens on the run.
   */
  const hasRun = (options.run?.calls.length ?? 0) > 0;
  const dock = new Dock(dockRoot, PANELS, {
    storageKey,
    bus,
    run: options.run,
    sharedParams,
    announce,
    defaultPreset: hasRun ? "investigate" : "project",
  });

  let pendingRecords = false;
  const panelUpdates = element("button", "rw-update-button", t("journey.refresh"));
  panelUpdates.type = "button";
  panelUpdates.hidden = true;
  /*
   * The journey's toolbar (its side-pane toggles and the view's name) shares the mode row. As a row of
   * its own it made three bands of chrome above every run -- title, mode, toolbar -- for two lines of
   * content; while panels are arranged it is hidden with the journey it belongs to.
   */
  const journeyToolbar = element("div", "rj-journey-toolbar");
  const journey = mountResearchJourney(journeyRoot, {
    toolbarHost: journeyToolbar,
    run: options.run, problem: options.problem, bus, panels: PANELS, sharedParams,
    ...(options.openProject ? { openProject: options.openProject } : {}),
    ...(options.objective ? { objective: options.objective } : {}),
    ...(options.recordedModel ? { recordedModel: options.recordedModel } : {}),
    ...(options.recordedReviewer ? { recordedReviewer: options.recordedReviewer } : {}),
    ...(options.reply ? { reply: options.reply } : {}),
    ...(options.artifactUrl ? { artifactUrl: options.artifactUrl } : {}),
    ...(options.judgeReply ? { judgeReply: options.judgeReply } : {}),
    ...(options.request ? { request: options.request } : {}),
    applied: (run, problem) => {
      pendingRecords = false;
      panelUpdates.hidden = true;
      options.run = run;
      options.problem = problem;
      (sharedParams["project"] as Record<string, unknown>)["view"] = projectView({
        problem, program: options.program, run,
        principals: options.principals, addressable: options.addressable,
      });
      dock.updateRun(run);
      stripHandle.destroy?.();
      strip.replaceChildren();
      stripHandle = mountProgress();
    },
  });
  let showingPanels = false;
  const guidedButton = element("button", "", t("journey.guided"));
  const panelsButton = element("button", "", t("journey.panels"));
  guidedButton.type = panelsButton.type = "button";
  const changeMode = (panels: boolean): void => {
    showingPanels = panels;
    journeyRoot.hidden = journeyToolbar.hidden = panels;
    bar.hidden = strip.hidden = dockRoot.hidden = !panels;
    panelUpdates.hidden = !panels || !pendingRecords;
    guidedButton.setAttribute("aria-pressed", String(!panels));
    panelsButton.setAttribute("aria-pressed", String(panels));
  };
  guidedButton.addEventListener("click", () => changeMode(false));
  panelsButton.addEventListener("click", () => changeMode(true));
  panelUpdates.addEventListener("click", () => journey.applyPending());
  modeBar.append(guidedButton, panelsButton, journeyToolbar, panelUpdates, bar);
  changeMode(false);
  // A case needs research evidence. Navigation and layout also serve planning before a run exists.
  let reply = options.reply ?? null;
  const fitShape = (): void => {
    const research = runShape(options.run, reply) === "research";
    caseHost.hidden = !research;
    // Layout tools and project work remain available even when this run only has a reply.
    modeBar.hidden = false;
  };
  fitShape();

  /*
   * The preset buttons relabel rather than rebuild.
   *
   * `PRESETS[n].name` reads the catalogue on every access, but a button's text is set once — so a
   * language chosen after the workbench was built would leave these in whatever language the page
   * started in. `relabel` is collected here and run again when the language changes.
   */
  const relabel: Array<() => void> = [];
  const offeredPanels = PANELS;
  const presets = element("select", "wb-select");
  presets.setAttribute("aria-label", t("journey.arrangement"));
  const presetPlaceholder=element("option");presetPlaceholder.value="";presets.append(presetPlaceholder);
  for(const item of PRESETS){const option=element("option","",item.name);option.value=item.id;presets.append(option);relabel.push(()=>{option.textContent=item.name;});}
  relabel.push(()=>{presetPlaceholder.textContent=t("journey.arrangement");presets.setAttribute("aria-label",t("journey.arrangement"));});
  presets.addEventListener("change",()=>{
    const chosen=PRESETS.find(item=>item.id===presets.value);if(!chosen)return;
    dock.usePreset(chosen.id);announce(t("app.layoutApplied",{name:chosen.name}));presets.value="";
  });
  bar.append(presets);

  const adder = document.createElement("select");
  adder.className = "wb-select";
  adder.setAttribute("aria-label", t("app.addAPanel"));
  const placeholder = document.createElement("option");
  placeholder.value = "";
  adder.append(placeholder);
  for (const definition of offeredPanels) {
    const option = document.createElement("option");
    option.value = definition.type;
    adder.append(option);
  }
  relabel.push(() => {
    placeholder.textContent = t("workbench.addPanel");
    for (const [index, definition] of offeredPanels.entries()) {
      const option = adder.options[index + 1];
      if (option) option.textContent = definition.name;
    }
  });
  adder.addEventListener("change", () => {
    if (adder.value === "") return;
    dock.add(adder.value);
    // The panel's name, which is what the reader chose from; the type is an internal id, so picking
    // "Made again" announced "reproducibility panel added".
    const added = offeredPanels.find((definition) => definition.type === adder.value);
    announce(t("app.panelAdded", { value: added?.name ?? adder.value }));
    adder.value = "";
  });
  bar.append(adder);

  /*
   * Named layouts, so a person can keep more than one way of looking at the same run.
   *
   * The picker is rebuilt after every save rather than appended to, because a saved name that replaces
   * an existing one must replace its row too — a list that grows a second "Audit" every time somebody
   * re-saves is a list nobody trusts to load the right thing.
   */
  const layouts = document.createElement("select");
  layouts.className = "wb-select";
  layouts.setAttribute("aria-label", t("app.savedLayouts"));
  const refreshLayouts = (): void => {
    layouts.replaceChildren();
    const none = document.createElement("option");
    none.value = "";
    none.textContent = t("workbench.savedLayouts");
    layouts.append(none);
    for (const name of dock.savedLayouts()) {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = name;
      layouts.append(option);
    }
  };
  refreshLayouts();
  layouts.addEventListener("change", () => {
    if (layouts.value === "") return;
    announce(dock.loadLayout(layouts.value) ? t("app.loaded", { value: layouts.value }) : t("app.couldNotBeLoaded", { value: layouts.value }));
    layouts.value = "";
  });
  const save = element("button", "wb-bar-button", t("workbench.saveLayout"));
  (save as HTMLButtonElement).type = "button";
  relabel.push(() => {
    save.textContent = t("workbench.saveLayout");
  });
  save.addEventListener("click", () => {
    const name = typeof prompt === "function" ? prompt(t("app.nameThisLayout")) : null;
    if (name === null || name.trim() === "") return;
    dock.saveLayout(name.trim());
    refreshLayouts();
    announce(t("app.saved", { trim: name.trim() }));
  });
  bar.append(layouts, save);

  /*
   * Run the labellers once, now, rather than only when the language changes.
   *
   * `relabel` was written as a re-labeller and became the *only* labeller for the panel picker: its
   * options were built with a `value` and no text, so the control rendered as thirty-six blank rows
   * until somebody happened to switch language. The preset buttons beside it are constructed with
   * their text and so looked fine, which is why an empty select sat in the toolbar unnoticed. At the
   * time it was the only entry point for ten panels that appeared in no stage list, so those were
   * reachable in the source and unreachable to a reader; nine have since been named in a stage, and
   * `project` is the one that is still only reachable here.
   *
   * Calling it here means construction and re-labelling are one path; a control that forgets its text
   * now renders blank in every language rather than in the first one only.
   */
  for (const run of relabel) run();

  /*
   * Progress, pinned, under every arrangement.
   *
   * Mounted here rather than docked: it survives a preset change, a saved layout being loaded and a
   * panel being closed, because none of those are answers to "how far did this run get". It gets the
   * same context every panel gets, so selecting a failed call from it still reaches the chain.
   */
  /*
   * Shown the selection that stands, the way the dock shows a panel it mounts. The strip is remounted
   * when new records are applied, and the new one was told of no selection: call-5 marked, records
   * applied, and the strip unmarked while the bus still said call-5.
   */
  const shownSelection = (handle: PanelHandle): PanelHandle => {
    if (bus.selection !== null) handle.react?.(bus.selection, "mount");
    return handle;
  };
  const mountProgress = () => shownSelection(mountContained(progressPanel.name, strip, () => progressPanel.mount(strip, {
    instanceID: "progress-strip",
    params: { ...sharedParams, strip: true },
    run: options.run,
    bus,
    setParams: () => {
      /* A pinned strip has nowhere to store parameters and needs none. */
    },
    reveal: (type, params) => dock.revealType(type, params ?? {}),
  })));
  let stripHandle = mountProgress();
  /*
   * The pinned strip hears the selection too.
   *
   * It is mounted outside the dock, so the dock's own forwarding never reached it: clicking call-5 in the
   * strip and then selecting call-30 in Chain left the bar saying call-30 and the strip still marking
   * call-5. Read through the variable, because the strip is remounted when the run changes.
   */
  const unsubscribeStrip = bus.subscribe((selection, origin) => {
    if (origin !== "progress-strip") stripHandle.react?.(selection, origin);
  });

  /*
   * The case, above everything that depends on it.
   *
   * Mounted only when the gateway can actually answer, and left absent when it cannot: a bar reading
   * "no case is loaded" against a daemon that has no case route would be reporting the client's own
   * ignorance as a property of the workspace. Refreshed on workbench updates because execution can finish within the same run.
   * Equal replies preserve focused controls; late replies never update a destroyed workbench.
   */
  let caseHandle: ReturnType<typeof mountCaseBar> | null = null;
  let caseReadPending = false;
  let caseDestroyed = false;
  let lastCase = "";
  const refreshCase = (): void => {
    if (!options.caseOf || caseReadPending || caseDestroyed) return;
    caseReadPending = true;
    void options.caseOf().then(raw => {
      if (caseDestroyed) return;
      const fingerprint = JSON.stringify(raw);
      if (fingerprint !== lastCase) {
        lastCase = fingerprint;
        caseHandle?.show({ kind: "loaded", state: readCaseState(raw) });
      }
    }).catch((error: unknown) => {
      if (caseDestroyed) return;
      lastCase = "";
      caseHandle?.show({ kind: "failed", request: "GET v1/case", why: error instanceof Error ? error.message : String(error) });
    }).finally(() => { caseReadPending = false; });
  };
  if (options.caseOf !== undefined) {
    caseHandle = mountCaseBar(caseHost, null, {
      instanceID: "case-bar",
      params: sharedParams,
      run: options.run,
      bus,
      setParams: () => {
        /* The bar shows the case; it has no parameters of its own to remember. */
      },
      reveal: (type, params) => dock.revealType(type, params ?? {}),
    });
    // Loading first, so the bar is never "no case" before anyone has asked.
    caseHandle.show({ kind: "loading" });
    refreshCase();
  }

  /*
   * Relabel in place when the language changes, and tell the dock to redraw its own title bars.
   *
   * The arrangement, the scroll positions and anything a panel has borrowed all survive, which is the
   * whole reason this is an event rather than a remount.
   */
  const onLocale = (): void => {
    guidedButton.textContent = t("journey.guided");
    panelsButton.textContent = t("journey.panels");
    panelUpdates.textContent = t("journey.refresh");
    changeMode(showingPanels);
    for (const run of relabel) run();
    refreshLayouts();
    dock.refreshTitles();
  };
  if (typeof window !== "undefined") window.addEventListener(LOCALE_CHANGED, onLocale);

  const selectionLine = element("span", "wb-bar-selection");
  /*
   * A way to clear what is selected, which there was not.
   *
   * `SelectionBus.toggle` had no callers and nothing published `null`, so a selection — including the one
   * the guided workbench used to make on its own — could not be undone: "show on map", Escape, click
   * again, and the panels it dimmed stayed dim for the session. The control shows only while something is
   * selected, and Escape in the workbench does the same.
   */
  const clearSelection = element("button", "wb-bar-button wb-clear-selection", t("selection.clear")) as HTMLButtonElement;
  clearSelection.type = "button";
  clearSelection.setAttribute("aria-label", t("selection.clearLabel"));
  relabel.push(() => {
    clearSelection.textContent = t("selection.clear");
    clearSelection.setAttribute("aria-label", t("selection.clearLabel"));
  });
  clearSelection.addEventListener("click", () => bus.publish(null, "selection-bar"));
  bar.append(selectionLine, clearSelection);
  const showSelection = (selection: Selection): void => {
    // What the workspace is pointed at, in the one place that is always visible. Panels dim when they
    // cannot express it, and a reader needs somewhere to see what "it" is.
    selectionLine.textContent = selection === null ? "" : t("app.selected", { describeSelection: describeSelection(selection) });
    clearSelection.hidden = selection === null;
  };
  // Read now as well as on change: a selection published before this subscribed was otherwise invisible.
  showSelection(bus.selection);
  const unsubscribe = bus.subscribe((selection) => showSelection(selection));
  const onEscape = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && bus.selection !== null) bus.publish(null, "selection-bar");
  };
  root.addEventListener("keydown", onEscape as EventListener);

  return {
    dock,
    bus,
    showPanel: (type, callID, requested) => { changeMode(false); journey.showPanel(type, callID, requested); },
    /*
     * `app.ts`'s `placeResearch` decides which container this subtree is currently sitting in — beside
     * Chat or under the Research tab — before this ever runs; `changeMode(true)` is what switches *that*
     * container from the guided journey to the panels/Dock view the reveal is meant to land in, whichever
     * one it is. `options.maximise` reaches `dock.revealType` unchanged — see its own doc comment.
     */
    reveal: (type, params, options) => {
      changeMode(true);
      dock.revealType(type, params ?? {}, options);
    },
    updateRun: (run, problem, nextReply = reply) => {
      refreshCase();
      reply = nextReply;
      pendingRecords = journey.update(run, problem, nextReply);
      fitShape();
      panelUpdates.hidden = !showingPanels || !pendingRecords;
    },
    destroy: () => {
      caseDestroyed = true;
      journey.destroy();
      unsubscribe();
      unsubscribeStrip();
      root.removeEventListener("keydown", onEscape as EventListener);
      if (typeof window !== "undefined") window.removeEventListener(LOCALE_CHANGED, onLocale);
      stripHandle.destroy?.();
      // The dock first: a panel may be holding something it borrowed, and emptying the root without
      // telling it takes that with it.
      dock.destroy();
      root.replaceChildren();
    },
  };
}
