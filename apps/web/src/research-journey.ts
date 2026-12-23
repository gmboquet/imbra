import type { Problem } from "@imbra/client-contracts";
import type { PanelType } from "./dock.js";
import { element, formatNumber, mountContained, type PanelDefinition, type PanelHandle } from "./panel-frame.js";
import { LOCALE_CHANGED, t, translate } from "./i18n.js";
import type { ResearchRun } from "./research-run.js";
import type { ToolCallEntry } from "./tool-call.js";
import { describeSelection, sameSelection, type Selection, type SelectionBus } from "./selection.js";
import { renderScientificAnswer } from "./scientific-answer-view.js";
import { renderInline } from "./messenger-view.js";
import { JOURNEY_STAGES, journeyFacts, journeyRevision, runShape, stagesWithContent, type JourneyStage, type RunShape } from "./research-journey-model.js";
import { artifactPicture } from "./artifact-picture.js";
import type { RunReply } from "./run-reply.js";
import { mountEvidenceLineage } from "./research-lineage.js";
import { renderResearchResultSummary, type ResultDestination } from "./research-result-summary.js";
import { browserPreferences } from "./experience.js";
import { renderResearchEvidence } from "./research-evidence-view.js";
import { renderContextReceipt } from "./context-view.js";
import { iconButton } from "./icons.js";
import { createSash, type Sash } from "./sash.js";

export interface JourneyOptions {
  run: ResearchRun | null;
  problem: Problem | null;
  bus: SelectionBus;
  panels: readonly PanelDefinition[];
  sharedParams: Record<string, unknown>;
  objective?: string;
  recordedModel?: string;
  recordedReviewer?: string;
  /** What the run said back, from its events: who answered, the reply, a picture, why it ended. */
  reply?: RunReply | null;
  request?: (text: string) => void;
  artifactUrl?: (artifactID: string) => string;
  openProject?: () => void;
  applied?: (run: ResearchRun | null, problem: Problem | null) => void;
  /** Record the person's own word on a reply: it answered, or it did not. */
  judgeReply?: (runID: string, delivered: boolean) => Promise<boolean | void> | void;
  /**
   * Where the toolbar goes (the side-pane toggles and the view's name), when the host has a row for it.
   * Without one it is a row of its own above the journey.
   */
  toolbarHost?: HTMLElement;
}
export interface ResearchJourney {
  update(run: ResearchRun | null, problem: Problem | null, reply?: RunReply | null): boolean;
  applyPending(): void;
  showPanel(type: string, callID?: string, requested?: Record<string, unknown>): void;
  destroy(): void;
}
let nextContextID = 0;

export function toolFollowup(runID: string, call: ToolCallEntry): string {
  const bounded = (value: unknown, limit: number): unknown => {
    if (value === undefined) return { recorded: false };
    const text = JSON.stringify(value);
    return text.length <= limit ? value : { truncated: true, total_characters: text.length, excerpt: text.slice(0, limit) };
  };
  const evidence = { run_id: runID, call_id: call.callID, tool: call.tool, modality: call.modality,
    execution_ok: call.ok, scientific_validation: "not_established_by_tool_execution",
    derived_from_call_ids: bounded(call.derivedFromCallIDs, 2000),
    inputs: bounded(call.args, 5000), output: bounded(call.result, 10000) };
  return `${t("journey.toolFollowup", { tool: call.tool, id: call.callID, run: runID })}\n\n${t("journey.toolFollowupEvidence")}\n${JSON.stringify(evidence, null, 2)}`;
}
const say = (key: string): string => translate(`journey.${key}`);

/*
 * The question over a reply, held to a few lines when it is a brief rather than a question.
 *
 * Runs are often asked with a page of instructions (periods, sources, what not to claim), and the
 * whole of it headed the overview at 18px: 380 pixels of question before the first word of the answer.
 * The first lines are enough to say which run this is; the rest is a click away.
 */
const LONG_QUESTION = 240;
function questionHeading(question: string): HTMLElement[] {
  const heading = element("h3", "rw-reply-question", question);
  if (question.length <= LONG_QUESTION) return [heading];
  heading.classList.add("rw-reply-question-long");
  const more = element("button", "rw-reply-question-more", say("wholeQuestion"));
  more.type = "button";
  more.setAttribute("aria-expanded", "false");
  more.addEventListener("click", () => {
    const open = heading.classList.toggle("rw-reply-question-open");
    more.textContent = say(open ? "lessOfQuestion" : "wholeQuestion");
    more.setAttribute("aria-expanded", String(open));
  });
  return [heading, more];
}
const button = (text: string, action: () => void, className = "rw-button"): HTMLButtonElement => {
  const node = element("button", className, text); node.type = "button";
  node.addEventListener("click", action); return node;
};
const panelNames: Partial<Record<PanelType, string>> = {
  data:"data", map:"map", imagery:"images", well:"wells", seismic:"sections", section:"crossSection",
  computation:"calculations", calls:"sources", chain:"timeline", reasoning:"trace", evidence:"fusion", gap:"gapReports", knowledge:"knowledge",
  sources:"sourcesRead", support:"measuredDrawn", qualification:"establishedOn", hypotheses:"explanations", inversion:"fitResolution", rules:"standingRules", coupled:"modelJoins", waveform:"recording", spatial:"whereThingsAre", reproducibility:"madeAgain", tasks:"taskOutline", standards:"comparableResults", calibration:"confidenceCalibration",
  // The nine below were registered and named nowhere. The only way to open any of them was a select
  // whose options carried a value and no text, so each was reachable in the source and invisible to a
  // reader. Three of them have no producer in this workspace and will say so; that is a statement
  // about the workspace, and it is worth more than a panel nobody can find.
  matrix:"coverageMatrix", crossplot:"crossplot", "geo-scene":"scene", capability:"capabilityRecord",
  "decision-setup":"decisionSetup", "evidence-coverage":"evidenceCoverage",
  "action-comparison":"actionComparison", "evidence-update":"changeImpact", validation:"validationRecord",
};
type View = PanelType | "claim-review" | "answer" | "lineage";
interface CachedPanel { body: HTMLElement; handle: PanelHandle; observer: ResizeObserver | null }
const stageViews: Record<JourneyStage, View[]> = {
  overview: [],
  data: ["data","imagery","well","seismic","section","waveform","matrix"],
  analysis: ["computation","evidence","chain","calls","hypotheses","tasks","crossplot"],
  map: ["map","support","spatial","geo-scene"],
  knowledge: ["lineage","knowledge","sources","rules","coupled","reproducibility","evidence-coverage","evidence-update"],
  review: ["claim-review","answer","reasoning","gap","qualification","inversion","standards","calibration","validation","capability","decision-setup","action-comparison"],
};

/** A stable workspace: changing a view keeps its controls, scroll position and local what-if edits. */
export function mountResearchJourney(root: HTMLElement, options: JourneyOptions): ResearchJourney {
  root.className = "research-journey";
  const contextID = `research-context-${++nextContextID}`;
  let run = options.run, problem = options.problem, reply = options.reply ?? null;
  let shape: RunShape = runShape(run, reply);
  /** A stage opened on request — a playback step, a result link — stays reachable even when it holds nothing of its own. */
  let requestedStage: JourneyStage | null = null;
  let facts = journeyFacts(run);
  let stage: JourneyStage = "overview";
  let activeKey = "";
  let activeView: View = "computation";
  let revision = journeyRevision(run, problem?.objective ?? "", reply);
  let pending: {run:ResearchRun|null;problem:Problem|null;reply:RunReply|null}|null = null;
  const cache = new Map<string, CachedPanel>();
  const params = new Map<PanelType, Record<string, unknown>>();
  const lastViews = new Map<JourneyStage, View>();
  const storage = browserPreferences();
  const workspace = options.sharedParams["workspace"];
  const navigationKey = typeof workspace === "string" ? `imbra.app:research-navigation:${workspace}` : null;
  const narrow = typeof window === "undefined" ? null : window.matchMedia?.("(max-width: 600px)");
  let navigationOpen = !narrow?.matches;
  let compactNavigation = false;
  let wideNavigation = true;
  let wideContext = false;
  let contextOpen = false, planOpen = false;
  try {
    const saved = JSON.parse(navigationKey ? storage?.getItem(navigationKey) ?? "null" : "null");
    if (saved && typeof saved === "object") {
      wideNavigation = saved.navigation !== false;
      wideContext = saved.context === true;
      compactNavigation = saved.compactNavigation === true;
      navigationOpen = narrow?.matches ? compactNavigation : wideNavigation;
      contextOpen = !narrow?.matches && wideContext;
      if (saved.runID === (run?.runID ?? null) && JOURNEY_STAGES.includes(saved.stage)) {
        stage = saved.stage;
        if (typeof saved.view === "string" && (stageViews[stage].includes(saved.view) ||
          (stage === "overview" && ["questions", "branches", "project"].includes(saved.view)))) lastViews.set(stage, saved.view);
      }
    }
  } catch { /* Unavailable or old presentation state never prevents research. */ }
  function remember(): void {
    if (narrow?.matches) compactNavigation = navigationOpen;
    else { wideNavigation = navigationOpen; wideContext = contextOpen; }
    if (!navigationKey) return;
    try { storage?.setItem(navigationKey, JSON.stringify({runID:run?.runID??null,stage,view:lastViews.get(stage)??null,navigation:wideNavigation,compactNavigation,context:wideContext})); }
    catch { /* Layout is still usable when browser storage is unavailable. */ }
  }
  const kept: NonNullable<Selection>[] = [];
  const expandedDetails = new Set<string>();
  let claimQuery = "", claimFilter = "all", claimPage = 0;
  let lineage:{destroy():void}|null=null;
  // The navigator's and the context's sashes, made again with the frame on every repaint.
  let sashes:Sash[]=[];
  let resultReturn: { stage: JourneyStage; view: View; destination: ResultDestination; callID?: string } | null = null;
  let main: HTMLElement, viewer: HTMLElement, inspector: HTMLElement, controls: HTMLElement, viewTitle: HTMLElement;
  const updates = element("div", "rw-updates"); updates.hidden = true; updates.setAttribute("role", "status");
  const frame = element("div", "rw-frame"); root.append(updates, frame);

  function resultSummary(): HTMLElement {
    return renderResearchResultSummary(run, {
      ...options,
      model: reply?.model ?? null,
      open(destination, callID) {
        resultReturn = { stage, view: activeView, destination, ...(callID ? { callID } : {}) };
        // A saved source filter must not hide the exact receipt the reader just asked to inspect.
        if (destination === "calls" && callID) {
          const held = cache.get("calls");
          held?.observer?.disconnect(); held?.handle.destroy?.(); cache.delete("calls");
        }
        if (destination === "claim-review") { claimQuery = ""; claimFilter = "all"; claimPage = 0; }
        if (callID) options.bus.publish({kind:"call",callID},"result-summary");
        navigate(destination === "calls" ? "analysis" : "review");
        openView(destination, callID ? { focusCallID: callID } : undefined);
        const back = button(say("backToResult"), () => {
          const origin = resultReturn; resultReturn = null;
          if (!origin) return;
          navigate(origin.stage);
          if (origin.stage !== "overview") openView(origin.view);
          const summary = viewer.querySelector(".rw-result-summary");
          const focus = Array.from(summary?.querySelectorAll<HTMLButtonElement>("button") ?? []).find(item =>
            item.dataset["resultTarget"] === origin.destination && item.dataset["resultCall"] === origin.callID);
          if (origin.callID) {
            const details = summary?.querySelector<HTMLDetailsElement>("details");
            if (details) details.open = true;
          }
          focus?.focus();
        });
        controls.hidden = false; controls.append(back); back.focus();
      },
    });
  }

  /**
   * What came back, for a run that only replied and above the evidence of one that did more.
   *
   * The question heads it when there is no case bar to carry the question, and the closing line says
   * why nothing else is offered, so an empty workbench reads as finished rather than as broken.
   */
  function replyCard(alone:boolean):HTMLElement {
    const card=element("section","rw-reply");
    const hasEvidence = reply?.evidenceBrief !== undefined || reply?.evidenceReview !== undefined;
    const question=options.objective||problem?.objective.trim()||"";
    const keepDisclosure = (details: HTMLDetailsElement, key: string): void => {
      details.open = expandedDetails.has(key);
      details.addEventListener("toggle", () => { if (details.open) expandedDetails.add(key); else expandedDetails.delete(key); });
    };
    if (hasEvidence) {
      card.classList.add("rw-reply-with-evidence");
      card.append(element("h3", "rw-reply-question", say("resultSummary")));
      if (alone && question) {
        const objective = element("details", "rw-objective-details");
        objective.append(element("summary", "", `${say("objective")} · ${question}`), element("p", "rw-objective", question));
        keepDisclosure(objective, "research-objective"); card.append(objective);
      }
      const review = element("section", "rw-evidence-review");
      review.setAttribute("aria-label", say("claimReview"));
      review.append(element("strong", "", `${say("claimReview")} · ${say("unchecked")}`));
      const record = reply?.evidenceReview;
      if (record) {
        if (record.checks[0]) review.append(element("p", "rw-evidence-review-lead", record.checks[0]));
        const detail = element("details", "rw-evidence-review-details");
        detail.append(element("summary", "", `${say("inspectReview")}${record.checks.length ? ` · ${record.checks.length}` : ""}`),
          element("p", "", record.summary), element("p", "rw-muted", record.scope));
        keepDisclosure(detail, "research-review"); review.append(detail);
      } else review.append(element("p", "rw-muted", say("separateAssessmentMissing")));
      card.append(review);
      if (reply?.evidenceBrief) {
        const source = renderResearchEvidence(reply.evidenceBrief, options.request, options.artifactUrl);
        for (const details of source.querySelectorAll<HTMLDetailsElement>("details")) {
          if (details.dataset["disclosureKey"]) keepDisclosure(details, `research-evidence:${details.dataset["disclosureKey"]}`);
        }
        card.append(source);
      } else if (reply?.evidenceBrief === null) {
        card.append(element("p", "rw-evidence-unavailable", `${say("sourcesRead")} · ${say("notRecorded")}`));
      }
    }
    if(alone&&question&&!hasEvidence)card.append(...questionHeading(question));
    const said = reply?.text ?? (run?.answer.trim() || null);
    const incomplete = Boolean(reply?.ended || (reply?.outcome && reply.outcome !== "done"));
    const confirmed = !incomplete && reply?.outcome !== null && Boolean(said || reply?.picture);
    const workLabel = say(incomplete ? "partialWork" : "recordedWork");
    const model = options.recordedModel?.trim() || reply?.model;
    if (incomplete) {
      const label = say(reply?.outcome === "aborted" ? "stoppedWithoutAnswer" : "noAnswer");
      if (reply?.ended || reply?.because) {
        const details = element("details", "rw-reply-ended");
        details.append(element("summary", "", label));
        if (reply.ended) details.append(element("p", "", reply.ended));
        if (reply.because) details.append(element("p", "rw-muted", [model, reply.because].filter(Boolean).join(" — ")));
        keepDisclosure(details, "research-stop");
        card.append(details);
      } else card.append(element("p", "rw-reply-ended", label));
    }
    const response = hasEvidence ? element("details", "rw-reply-answer") : card;
    if (hasEvidence) {
      response.append(element("summary", "", confirmed ? say("answer") : workLabel));
      keepDisclosure(response as HTMLDetailsElement, "research-answer");
      card.append(response);
    }
    if (model || (!hasEvidence && !confirmed && said)) {
      const attribution = confirmed ? `${say(reply?.picture ? "madeBy" : "answeredBy")} ${model}`
        : [hasEvidence || !said ? "" : workLabel, model].filter(Boolean).join(" · ");
      response.append(element("p", "rw-reply-by", attribution + (!incomplete && reply?.because ? ` — ${reply.because}` : "")));
    }
    if(reply?.picture)response.append(artifactPicture(reply.picture.href,reply.picture.label));
    // The same inline rules as the chat: this card set the text verbatim, so a reply's bold, emphasis
    // and code came out as their markers here while the transcript beside it rendered them — and a
    // reply with no heading, list or table went through that setter whole. Seen on 2026-09-23.
    // Folded above the answer, as the chat has it: how the answer was reached, not the answer.
    if(said&&reply?.working){const notes=element("details","rw-reply-working");notes.append(element("summary","",say("workingNotes")),element("p","",reply.working));keepDisclosure(notes,"research-working");response.append(notes);}
    if(said){const body=element("div","rw-reply-text");renderScientificAnswer(body,said,renderInline);response.append(body);}
    else if(hasEvidence&&!incomplete)response.append(element("p","rw-muted",say("noAnswer")));
    if(reply&&options.judgeReply&&confirmed)card.append(verdictRow(reply,options.judgeReply));
    /*
     * What it was given, when no evidence brief says: the passages recall found and what it left out, as
     * the chat shows them beside the question. A stand-up answer read from a recalled transcript was
     * shown here as "No tool execution or evidence records" (2026-09-29).
     */
    if(!hasEvidence&&reply?.context){
      const given=element("details","rw-reply-context");
      const receipt=renderContextReceipt(reply.context);
      // Its button drafts a chat message, and this is not the chat.
      receipt.querySelector("[data-context-question]")?.remove();
      given.append(element("summary","",t("chat.contextSourcesAndGaps")),receipt);
      keepDisclosure(given,"research-context");card.append(given);
    }
    if(alone&&!hasEvidence&&!reply?.context)card.append(element("p","rw-muted rw-reply-note",say(reply?.picture?"nothingToInspectPicture":reply?.ended&&!said?"nothingRan":"nothingToInspect")));
    return card;
  }
  /**
   * The person's verdict on a reply, which outranks anything the runtime infers from their next message.
   *
   * The daemon reads a rephrased question as "did not land" and anything else as "moved on"; "I said
   * struggling" after a picture of nothing struggling read as moving on. Two buttons make the verdict a
   * label rather than a guess. The pressed state comes back from the run's own events, so what is shown
   * is what was recorded.
   *
   * Classed `rw-reply-verdict`, not `rw-verdict`: that name is the inspector's chip for the run's own
   * verdict, and this row wearing it inherited a bordered, clickable 10px chip it never asked for.
   */
  function verdictRow(reply: RunReply, judge: NonNullable<JourneyOptions["judgeReply"]>): HTMLElement {
    const row = element("div", "rw-reply-verdict");
    row.setAttribute("role", "group"); row.setAttribute("aria-label", say("verdictAsk"));
    const state = element("span", "rw-muted rw-reply-verdict-state",
      reply.verdict ? `${say(reply.verdict.delivered ? "verdictAnswered" : "verdictNotAnswered")} · ${say("verdictRecorded")}` : say("verdictAsk"));
    const buttons: HTMLButtonElement[] = [];
    const make = (delivered: boolean, key: string): HTMLButtonElement => {
      const control = button(say(key), () => {
        for (const other of buttons) other.disabled = true;
        state.textContent = say("verdictRecording");
        const reset = (): void => {
          for (const other of buttons) other.disabled = false;
          state.textContent = say("verdictAsk");
        };
        // A refusal resolves to false rather than throwing; either way the row asks again.
        void Promise.resolve(judge(reply.runId, delivered)).then((recorded) => { if (recorded === false) reset(); }, reset);
      }, "rw-button rw-reply-verdict-button");
      control.setAttribute("aria-pressed", String(reply.verdict?.delivered === delivered));
      buttons.push(control);
      return control;
    };
    row.append(state, make(true, "verdictAnswered"), make(false, "verdictNotAnswered"));
    return row;
  }
  function selectCall(callID:string, open=false):void {
    options.bus.publish({kind:"call",callID},"research-workspace");
    if (open) openView("calls");
  }
  function callLinks(target:HTMLElement, ids:readonly string[]):void {
    const links = element("div","rw-links");
    for(const id of ids) {const link=button(id,()=>selectCall(id),"rw-link");link.dataset["callId"]=id;links.append(link);}
    target.append(links);
  }
  function jsonDetails(target:HTMLElement, title:string, value:unknown):void {
    const detail=element("details","rw-json"); detail.append(element("summary","",title));
    const pre=element("pre");
    const key=`${describeSelection(options.bus.selection)}:${title}`;
    detail.open=expandedDetails.has(key);
    if(detail.open)pre.textContent=JSON.stringify(value,null,2) ?? t("research.undefined");
    // Serialize only when expanded; decoded waveforms can be large and should not block selection.
    detail.addEventListener("toggle",()=>{if(detail.open){expandedDetails.add(key);pre.textContent=JSON.stringify(value,null,2) ?? t("research.undefined");}else expandedDetails.delete(key);});
    detail.append(pre);target.append(detail);
  }
  function refreshContext():void {
    if(!inspector)return;
    const scroll=inspector.scrollTop;
    inspector.replaceChildren();
    const head=element("div","rw-inspector-head");head.append(element("strong","",say("context")));
    const close=button("×",()=>{
      contextOpen=false;root.classList.remove("rw-context-open");remember();
      const toggle=root.querySelector<HTMLButtonElement>(".rw-context-toggle");toggle?.setAttribute("aria-expanded","false");toggle?.focus();
    },"rw-context-close");close.setAttribute("aria-label",say("closeContext"));head.append(close);
    inspector.append(head);
    const record=element("div","rw-run-context");
    record.append(element("code","rw-run-id",run?.runID || say("noRun")));
    const model=options.recordedModel?.trim()||reply?.model;
    if(model)record.append(element("p","rw-muted",`${say("model")} · ${model}`));
    if(options.recordedReviewer)record.append(element("p","rw-muted",options.recordedReviewer));
    const verdict=button(say(facts.verdict),()=>navigate("review"),`rw-verdict rw-verdict-${facts.verdict}`);
    if(facts.verdict!=="unknown"||facts.claims)record.append(verdict);
    const stats=element("dl","rw-stats");
    for(const [key,n] of [["calls",facts.calls],["assets",facts.assets],["claims",facts.claims],["unsupported",facts.unsupported],["gaps",facts.gaps]] as const) {
      if(n>0)stats.append(element("dt","",say(key)),element("dd","",formatNumber(n)));
    }
    if(stats.children.length)record.append(stats);
    inspector.append(record);
    const current=options.bus.selection;
    const context=element("section","rw-selection");
    context.append(element("h3","rw-section-label",say("selection")));
    if(current===null) context.append(element("p","rw-muted",say("selectHint")));
    else {
      context.append(element("code","rw-selection-id",describeSelection(current)));
      if(current.kind==="call") {
        const call=run?.byCallID.get(current.callID);
        if(call) {
          context.append(element("h4","rw-selection-title",call.tool));
          const meta=[call.modality,call.ok?null:say("failure"),call.durationSeconds===null?null:`${formatNumber(call.durationSeconds)} s`].filter(Boolean).join(" · ");
          if(meta)context.append(element("p","rw-muted",meta));
          jsonDetails(context,say("inputs"),call.args);jsonDetails(context,say("output"),call.result);
          if (options.request) context.append(button(t("journey.draftToolFollowup"), () => options.request?.(toolFollowup(run?.runID ?? "", call)), "rw-tool rw-followup"));
          context.append(element("h4","rw-section-label",say("provenance")));
          if(call.derivedFromCallIDs===null)context.append(element("p","rw-muted",say("noProvenance")));
          else if(!call.derivedFromCallIDs.length)context.append(element("p","rw-muted",say("noDependencies")));
          else callLinks(context,call.derivedFromCallIDs);
          context.append(button(say("record"),()=>{if(stage!=="analysis")navigate("analysis");openView("calls");}));
        }
      } else if(current.kind==="kbItem") {
        const item=run?.knowledgeItems.find(item=>item.itemID===current.itemID);
        if(item){
          context.append(element("p","rw-muted",[item.schema,item.modality,...item.tags].filter(Boolean).join(" · ")));
          if(item.unchanged)context.append(element("p","rw-muted",say("unchanged")));
          if(item.ambiguousLink)context.append(element("p","rw-warning",say("ambiguousLink")));
          jsonDetails(context,say("payload"),item.payload);
          context.append(element("h4","rw-section-label",say("writtenBy")));callLinks(context,item.writeCallIDs);
          if(item.readByCallIDs.length){context.append(element("h4","rw-section-label",say("readBy")));callLinks(context,item.readByCallIDs);}
          for(const id of item.references)context.append(button(id.slice(0,16),()=>options.bus.publish({kind:"kbItem",itemID:id},"context"),"rw-link"));
        }
      } else if(current.kind==="claim") {
        const claim=run?.claims.find(item=>item.claimID===current.claimID);
        if(claim){context.append(element("p","",claim.text));if(claim.reason)context.append(element("p","rw-muted",claim.reason)); if(claim.supportingCallIDs===null)context.append(element("p","rw-muted",say("noLinks")));else if(!claim.supportingCallIDs.length)context.append(element("p","rw-muted",say("emptyLinks")));else callLinks(context,claim.supportingCallIDs);}
      } else jsonDetails(context,say("fullRecord"),current);
      if(!kept.some(item=>sameSelection(item,current)))context.append(button(say("pin"),()=>{kept.push(current);refreshContext();},"rw-link"));
      // A way out that can be seen. The bar holding "clear" is the panel view's and is hidden here, so in
      // the guided view only Escape cleared a selection, and nothing on screen said so.
      const clear=button(t("selection.clear"),()=>options.bus.publish(null,"context"),"rw-link rw-clear-selection");
      clear.setAttribute("aria-label",t("selection.clearLabel"));
      context.append(clear);
    }
    inspector.append(context);
    if(kept.length){
      const list=element("section","rw-kept");list.append(element("h3","rw-section-label",say("pinned")));
      for(const item of kept){const row=element("div","rw-kept-row");row.append(button(describeSelection(item),()=>options.bus.publish(item,"context"),"rw-link"),button("×",()=>{kept.splice(kept.indexOf(item),1);refreshContext();},"rw-remove"));row.querySelector(".rw-remove")?.setAttribute("aria-label",`${say("unpin")} ${describeSelection(item)}`);list.append(row);}
      inspector.append(list);
    }
    inspector.scrollTop=scroll;
  }
  function releaseCache():void {for(const item of cache.values()){item.observer?.disconnect();item.handle.destroy?.();}cache.clear();activeKey="";}
  function openView(type:View, requested?:Record<string,unknown>):void {
    lineage?.destroy();lineage=null;
    activeView=type;lastViews.set(stage,type);
    const calculationPicker=controls.querySelector<HTMLElement>(".rw-calculation-picker");
    if(calculationPicker)calculationPicker.hidden=type!=="computation";
    for(const choice of frame.querySelectorAll<HTMLButtonElement>("[data-panel]"))choice.setAttribute("aria-pressed",String(choice.dataset["panel"]===type));
    const definition=options.panels.find(item=>item.type===type);
    viewTitle.textContent=type==="answer"?say("answer"):type==="lineage"?say("lineage"):type==="claim-review"?say("claims"):definition?.name??say(panelNames[type]??"overview");
    if(stage==="overview")frame.querySelector('[data-stage="overview"]')?.setAttribute("aria-pressed","false");
    remember();
    viewer.replaceChildren();activeKey="";
    if(type==="lineage"){const body=element("div","rw-panel-body re-panel");viewer.append(body);lineage=mountEvidenceLineage(body,run,options.bus);return;}
    if(type==="claim-review"){renderClaims(viewer);return;}
    if(type==="answer"){
      const answer=element("article","rw-answer");
      answer.append(resultSummary());
      const content=element("div","rw-answer-content"); answer.append(content);
      if(run?.answer.trim())renderScientificAnswer(content,run.answer,(target,text)=>{target.textContent=text;});
      else answer.append(element("p","rw-muted",say("noAnswer")));
      viewer.append(answer);return;
    }
    if(requested)params.set(type,{...params.get(type),...requested});
    if(type==="computation"){
      const selected=options.bus.selection;
      const id=selected?.kind==="call" && facts.derivations.some(item=>item.callID===selected.callID)?selected.callID:params.get(type)?.["focusCallID"] ?? facts.derivations[0]?.callID;
      if(id)params.set(type,{...params.get(type),focusCallID:id});
    }
    const key=type==="computation"?`${type}:${String(params.get(type)?.["focusCallID"] ?? "")}`:type;
    activeKey=key;
    let held=cache.get(key);
    if(!held){
      const definition=options.panels.find(item=>item.type===type);if(!definition)return;
      const body=element("div","rw-panel-body");body.dataset["panelType"]=type;
      viewer.append(body);
      /*
       * The same two rules `Dock.mount` keeps, because this is the other place a panel is mounted.
       *
       * `params` is read when asked, not copied once: a snapshot meant a panel setting two parameters
       * in turn lost the first — in the cross-section, hang on "a marker", pick one, load updates, and
       * the hang reverted to sea level while the marker was kept. The dock had exactly this bug and was
       * fixed; this copy was not, which is the sibling that keeps being missed.
       *
       * And only the panel's own parameters are stored. `setParams({...params, x})` hands back the
       * merged bag, and storing it folded every shared parameter into this panel's.
       *
       * Built inline rather than from a helper: spreading an object that holds a getter calls the getter
       * once, which would reintroduce the snapshot this exists to remove.
       */
      const shared=():Record<string,unknown>=>options.sharedParams??{};
      // Contained, as the dock contains its panels: a throw from this panel stays in this panel's body
      // rather than escaping the stage click, the bus or the workbench's own teardown.
      const handle=mountContained(definition.name,body,()=>definition.mount(body,{
        instanceID:`workspace-${key}`,
        get params(){return {...shared(),...params.get(type)};},
        run,bus:options.bus,
        setParams:next=>params.set(type,Object.fromEntries(Object.entries(next).filter(([name])=>!(name in shared())))),
        reveal:(next,nextParams)=>{if(next==="calls"&&stage!=="analysis")navigate("analysis");openView(next,nextParams);},
      }));
      let observer:ResizeObserver|null=null;
      if(typeof ResizeObserver==="function"){
        observer=new ResizeObserver(entries=>{const rect=entries[0]?.contentRect;if(rect&&rect.width>0&&rect.height>0)handle.resize?.(rect.width,rect.height);});observer.observe(body);
      }
      held={body,handle,observer};cache.set(key,held);
    } else viewer.append(held.body);
    held.handle.react?.(options.bus.selection,"workspace");
  }
  function renderClaims(target:HTMLElement):void {
    const filters=element("div","rw-claim-filters");
    const filter=element("select");filter.setAttribute("aria-label",say("filter"));
    for(const key of ["all","supported","unsupported","unchecked"]){const option=element("option","",say(key));option.value=key;filter.append(option);}filter.value=claimFilter;
    const search=element("input");search.type="search";search.placeholder=say("search");search.setAttribute("aria-label",say("search"));search.value=claimQuery;
    const list=element("div","rw-claim-list");
    const paging=element("div","rw-paging");
    const paint=():void=>{
      list.replaceChildren();paging.replaceChildren();
      const claims=(run?.claims??[]).filter(item=>(claimFilter==="all"||(claimFilter==="unchecked"?item.verdict===null:item.verdict===claimFilter))&&item.text.toLowerCase().includes(claimQuery.toLowerCase()));
      claimPage=Math.min(claimPage,Math.max(0,Math.ceil(claims.length/12)-1));
      for(const claim of claims.slice(claimPage*12,(claimPage+1)*12)){
        const row=element("article","rw-claim");
        const head=element("div","rw-claim-head");head.append(button(claim.claimID,()=>options.bus.publish({kind:"claim",claimID:claim.claimID},"claims"),"rw-link"),element("span",`rw-claim-state rw-${claim.verdict??"unchecked"}`,say(claim.verdict??"unchecked")));
        row.append(head,element("p","",claim.text));
        if(claim.reason&&claim.verdict==="unsupported")row.append(element("p","rw-claim-reason",claim.reason));
        if(claim.supportingCallIDs===null)row.append(element("span","rw-muted",say("noLinks")));
        else if(!claim.supportingCallIDs.length)row.append(element("span","rw-muted",say("emptyLinks")));
        else callLinks(row,claim.supportingCallIDs);
        list.append(row);
      }
      if(!claims.length)list.append(element("p","rw-muted",say("noClaims")));
      const previous=button(say("previous"),()=>{claimPage--;paint();list.scrollTop=0;});previous.disabled=claimPage===0;
      const next=button(say("next"),()=>{claimPage++;paint();list.scrollTop=0;});next.disabled=(claimPage+1)*12>=claims.length;
      paging.append(previous,element("span","rw-muted",claims.length?`${claimPage*12+1}–${Math.min((claimPage+1)*12,claims.length)} / ${claims.length}`:"0"),next);
    };
    filter.addEventListener("change",()=>{claimFilter=filter.value;claimPage=0;paint();});search.addEventListener("input",()=>{claimQuery=search.value;claimPage=0;paint();});
    filters.append(filter,search);target.append(filters,list,paging);paint();
  }
  /*
   * Focus follows the stage the reader chose. `paintWorkspace` replaces the whole frame, including the tab
   * that was pressed, so activating a stage from the keyboard left focus on the page body and the next Tab
   * started again from the top of the document.
   */
  function navigate(next:JourneyStage):void {
    // Guarded as the dock's render guards it: an environment without `contains` has no focus to keep.
    const hadFocus=typeof document!=="undefined"&&document.activeElement!==null&&typeof frame.contains==="function"&&frame.contains(document.activeElement);
    if (narrow?.matches) navigationOpen = false;
    lineage?.destroy();lineage=null;stage=next;if(next!==requestedStage)requestedStage=null;paintWorkspace();remember();
    if (hadFocus && narrow?.matches) {
      viewTitle.tabIndex = -1;
      viewTitle.focus();
    } else if(hadFocus)frame.querySelector<HTMLElement>(`.rw-tab[data-stage="${next}"]`)?.focus();
  }
  function paintWorkspace():void {
    for(const sash of sashes)sash.destroy();sashes=[];
    frame.replaceChildren();activeKey="";
    shape=runShape(run,reply);root.dataset["shape"]=shape;
    const offered=shape==="research"?stagesWithContent(run):["overview" as JourneyStage];
    const stages=JOURNEY_STAGES.filter(item=>offered.includes(item)||item===requestedStage);
    if(!stages.includes(stage))stage="overview";
    const toolbar=element("div","rw-toolbar");
    root.classList.toggle("rw-navigation-closed",!navigationOpen);
    root.classList.toggle("rw-context-open",contextOpen);
    const navigator=element("aside","rw-navigation");navigator.id=`${contextID}-navigation`;
    navigator.setAttribute("aria-label",say("navigation"));
    const nav=element("nav","rw-tabs");nav.setAttribute("aria-label",say("navigation"));
    controls=element("div","rw-controls rw-nav-views");
    for(const item of stages){
      const tab=button(say(item),()=>{if(item==="overview")lastViews.delete("overview");navigate(item);},"rw-tab");
      tab.dataset["stage"]=item;tab.setAttribute("aria-pressed",String(stage===item&&(item!=="overview"||!lastViews.get("overview"))));
      nav.append(tab);if(stage===item)nav.append(controls);
    }
    navigator.append(element("div","rw-navigation-label",say("inThisRun")),nav);
    const quick=element("div","rw-workspace-links");
    for(const [type,api] of [["questions","questions"],["branches","branches"],["project","project"]] as const){
      const capability=options.sharedParams[api] as Record<string,unknown>|undefined;
      const definition=options.panels.find(item=>item.type===type);
      if(!definition||!capability||(type==="project"?!options.openProject:typeof capability["list"]!=="function"))continue;
      const link=button(definition.name,()=>{
        if(type==="project"){options.openProject?.();return;}
        lastViews.set("overview",type);navigate("overview");
      },"rw-workspace-link");
      link.dataset["panel"]=type;link.setAttribute("aria-pressed",String(stage==="overview"&&lastViews.get(stage)===type));quick.append(link);
    }
    if(quick.children.length)navigator.append(element("div","rw-navigation-label",say("workspace")),quick);
    /*
     * The navigator and the context are side panes: each has a toggle in the toolbar, drawn as the
     * icon an editor uses for its side bars, and a sash that sizes it. Both sizes are kept on this
     * device, like whether each pane is open.
     */
    const navToggle=iconButton("panelLeft",say("navigation"),()=>{
      if (narrow?.matches && contextOpen) toggle.click();
      navigationOpen=!navigationOpen;root.classList.toggle("rw-navigation-closed",!navigationOpen);
      navToggle.setAttribute("aria-expanded",String(navigationOpen));remember();
    },"rw-navigation-toggle");navToggle.setAttribute("aria-controls",navigator.id);navToggle.setAttribute("aria-expanded",String(navigationOpen));
    viewTitle=element("h3","rw-view-title",say(stage));
    const toggle=iconButton("panelRight",say("context"),()=>{
      if (narrow?.matches && navigationOpen) navToggle.click();
      contextOpen=!contextOpen;root.classList.toggle("rw-context-open",contextOpen);
      toggle.setAttribute("aria-expanded",String(contextOpen));remember();
    },"rw-context-toggle");
    toggle.setAttribute("aria-controls",contextID);
    toggle.setAttribute("aria-expanded",String(root.classList.contains("rw-context-open")));
    toolbar.append(navToggle,viewTitle,toggle);
    const workspace=element("div","rw-body");main=element("div","rw-main");inspector=element("aside","rw-inspector");
    inspector.id=contextID;
    inspector.setAttribute("aria-label",say("context"));workspace.append(navigator,main,inspector);
    if(options.toolbarHost)options.toolbarHost.replaceChildren(toolbar);else frame.append(toolbar);
    frame.append(workspace);
    // Widths go to the journey as variables, so the narrow layouts' own widths still win where they apply.
    const width=(property:string)=>(size:number)=>{root.style.setProperty?.(property,`${size}px`);};
    sashes=[
      createSash({pane:navigator,edge:"right",min:140,max:360,initial:184,label:say("resizeNavigation"),storageKey:"imbra.app:research-navigator-width",apply:width("--rw-navigation-width")}),
      createSash({pane:inspector,edge:"left",min:220,max:560,initial:280,label:say("resizeContext"),storageKey:"imbra.app:research-context-width",apply:width("--rw-context-width")}),
    ];
    viewer=element("div","rw-viewer");main.append(viewer);
    const views=stageViews[stage];
    controls.hidden=views.length===1;
    for(const type of views){const label=type==="claim-review"?"claims":type==="answer"?"answer":type==="lineage"?"lineage":panelNames[type]!;const title=type==="seismic"&&run?.volumes?.length?t("seismicVolume.tool"):say(label);const choice=button(title,()=>openView(type),"rw-tool");choice.dataset["panel"]=type;controls.append(choice);}
    if(stage==="analysis"&&facts.derivations.length){
      const select=element("select","rw-calculation-picker");select.setAttribute("aria-label",say("calculations"));
      for(const item of facts.derivations){const option=element("option","",`${item.callID} · ${item.tool} · ${item.resultValue===null?"—":formatNumber(item.resultValue)} ${item.resultUnit}${item.ok?"":" · !"}`);option.value=item.callID;select.append(option);}
      const current=options.bus.selection;const initial=current?.kind==="call"&&facts.derivations.some(item=>item.callID===current.callID)?current.callID:String(params.get("computation")?.["focusCallID"]??facts.derivations[0]!.callID);
      select.value=initial;
      // Chosen, not published. Publishing at mount made a selection nobody made: every panel that cannot
      // express a calculation dimmed, and the selection bar, subscribed after this ran, showed nothing —
      // so the reader saw panels greyed out for no reason they could find. The picker shows the choice.
      select.addEventListener("change",()=>{selectCall(select.value);openView("computation");});controls.append(select);
    }
    if(stage==="overview"){
      controls.hidden=true;
      const heldView=lastViews.get(stage);
      if(heldView&&options.panels.some(item=>item.type===heldView)){openView(heldView);refreshContext();return;}
      const overview=element("div","rw-overview");
      if(shape==="nothing"){
        const question=run?.runID ? options.objective||problem?.objective.trim() : null;
        if(question){overview.append(element("h3","rw-section-label",say("objective")),element("p","rw-objective",question),element("p","rw-muted",say("nothingRan")));}
        else{
          overview.append(element("p","rw-objective",say("nothingYet")));
          const start=button(say("start"),()=>options.request?.(`${say("objective")}: `));start.disabled=!options.request;overview.append(start);
        }
        viewer.append(overview);refreshContext();return;
      }
      if(shape==="reply"){overview.append(replyCard(true));viewer.append(overview);refreshContext();return;}
      overview.append(element("h3","rw-section-label",say("objective")),element("p","rw-objective",options.objective||problem?.objective.trim()||say("missingQuestion")));
      overview.append(resultSummary());
      if(reply?.text||reply?.picture||reply?.ended||reply?.outcome||reply?.evidenceBrief!==undefined||reply?.evidenceReview!==undefined)overview.append(replyCard(false));
      if(run?.plan.length){
        const plan=element("details","rw-recorded-plan");plan.open=planOpen;
        plan.append(element("summary","",`${say("plan")} · ${formatNumber(run.plan.length)}`));
        plan.addEventListener("toggle",()=>{planOpen=plan.open;});
        for(const step of run.plan){const row=element("div","rw-plan-step");row.append(element("span","rw-muted",String(step.ordinal)),element("p","",step.text),element("span","rw-muted",say(step.state==="ran"?"started":step.state==="not_run"?"notRun":"unlinked")));if(step.reason)row.append(element("p","rw-muted",step.reason));callLinks(row,step.callIDs);plan.append(row);}
        overview.append(plan);
      }
      viewer.append(overview);
    }else{
      if(stage==="review"){const draft=button(say("draft"),()=>options.request?.(`${say("draftText")}\n\n${say("run")}: ${run?.runID??""}\n${say("objective")}: ${problem?.objective??""}`),"rw-tool rw-followup");draft.disabled=!options.request;controls.append(draft);}
      openView(lastViews.get(stage)??(stage==="analysis"&&!facts.derivations.length?"calls":views[0]!));
    }
    refreshContext();
  }
  const unsubscribe=options.bus.subscribe((selection,origin)=>{
    if(origin!==`workspace-${activeKey}`)cache.get(activeKey)?.handle.react?.(selection,origin);
    if(selection?.kind==="call"){
      const picker=controls?.querySelector<HTMLSelectElement>(".rw-calculation-picker");
      const isDerivation=facts.derivations.some(item=>item.callID===selection.callID);
      if(picker&&isDerivation)picker.value=selection.callID;
      /*
       * And the view beside it. The picker followed the selection and the computation view did not, so
       * keeping call-40 in context, picking call-64, then clicking the kept call-40 left the bus, the
       * picker and the inspector all on call-40 over a viewer still drawing call-64.
       */
      if(isDerivation&&activeView==="computation"&&activeKey!==`computation:${selection.callID}`)openView("computation");
    }
    refreshContext();
  });
  function applyPending():void {
    if(!pending)return;
    run=pending.run;problem=pending.problem;reply=pending.reply;pending=null;facts=journeyFacts(run);
    releaseCache();updates.hidden=true;paintWorkspace();options.applied?.(run,problem);
  }
  function showUpdates():void {updates.replaceChildren(element("span","",say("updated")),button(say("refresh"),applyPending));}
  const resize = () => {
    navigationOpen = narrow?.matches ? compactNavigation : wideNavigation;
    contextOpen = !narrow?.matches && wideContext;
    root.classList.toggle("rw-navigation-closed", !navigationOpen);
    root.classList.toggle("rw-context-open", contextOpen);
    const toolbar = options.toolbarHost ?? frame;
    toolbar.querySelector(".rw-navigation-toggle")?.setAttribute("aria-expanded", String(navigationOpen));
    toolbar.querySelector(".rw-context-toggle")?.setAttribute("aria-expanded", String(contextOpen));
  };
  narrow?.addEventListener?.("change", resize);
  const onLocale=():void=>{releaseCache();paintWorkspace();if(pending)showUpdates();};
  if(typeof window!=="undefined")window.addEventListener(LOCALE_CHANGED,onLocale);
  paintWorkspace();
  return {
    update(next,nextProblem,nextReply=reply){
      const nextRevision=journeyRevision(next,nextProblem?.objective??"",nextReply);
      if(nextRevision===revision)return pending!==null;
      revision=nextRevision;
      // Nothing a reader built is at stake until the run has evidence to arrange, so a reply shows as it arrives.
      const endedOnOverview = nextReply?.outcome && nextReply.outcome !== reply?.outcome &&
        stage === "overview" && !lastViews.has("overview");
      if(shape!=="research" || endedOnOverview){pending={run:next,problem:nextProblem,reply:nextReply};applyPending();return false;}
      pending={run:next,problem:nextProblem,reply:nextReply};updates.hidden=false;showUpdates();return true;
    },
    applyPending,
    showPanel(type, callID, requested) {
      if (!options.panels.some(panel => panel.type === type)) return;
      requestedStage = JOURNEY_STAGES.find(item=>stageViews[item].includes(type)) ?? "overview";
      lastViews.set(requestedStage,type);
      navigate(requestedStage);
      if (callID) options.bus.publish({ kind: "call", callID }, "record-playback");
      if (requested && Object.entries(requested).some(([key, value]) => params.get(type)?.[key] !== value)) {
        const held = cache.get(type); held?.observer?.disconnect(); held?.handle.destroy?.(); held?.body.remove(); cache.delete(type);
      }
      openView(type, { ...requested, ...(callID ? { focusCallID: callID } : {}) });
    },
    destroy(){narrow?.removeEventListener?.("change", resize);for(const sash of sashes)sash.destroy();sashes=[];options.toolbarHost?.replaceChildren();lineage?.destroy();unsubscribe();releaseCache();if(typeof window!=="undefined")window.removeEventListener(LOCALE_CHANGED,onLocale);root.replaceChildren();},
  };
}
