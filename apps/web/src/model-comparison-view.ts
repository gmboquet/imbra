import { comparisonCandidates, validateModelTargets, type ModelResponses } from "./model-comparison.js";
import { selectionKey, type ModelCatalog, type ModelSelection } from "./model-catalog.js";
import { t } from "./i18n.js";
import { externalLink } from "./external-link.js";
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text="",cls="")=>{const n=document.createElement(tag);n.textContent=text;n.className=cls;return n;};
const button=(label:string,action:()=>void)=>{const b=el("button",label,"secondary");b.type="button";b.addEventListener("click",action);return b;};
export function mountComparisonPicker(host:HTMLElement,options:{catalog():ModelCatalog|null;selected():readonly ModelSelection[];apply(targets:ModelSelection[]):void;close():void}) {
  const panel=el("section","","model-comparison-picker");panel.hidden=true;panel.setAttribute("aria-label",t("connections.askMultipleModels"));host.append(panel);
  function close(){panel.hidden=true;options.close();}
  function open(){
    panel.replaceChildren();panel.hidden=false;
    const candidates=comparisonCandidates(options.catalog()),chosen=new Map(options.selected().map(s=>[selectionKey(s),s]));
    panel.append(el("h3",t("connections.askMultipleModels")),el("p",t("connections.choose24TextModels"),"muted"));
    const list=el("fieldset");list.append(el("legend",t("connections.modelsInExecutionOrder")));
    const inputs:HTMLInputElement[]=[];
    for(const candidate of candidates){const label=el("label"),input=el("input");input.type="checkbox";input.value=selectionKey(candidate.selection);input.checked=chosen.has(input.value);input.setAttribute("aria-label",candidate.label);label.append(input,el("span",candidate.label),el("small",candidate.detail,"muted"));list.append(label);inputs.push(input);input.addEventListener("change",()=>{if(input.checked)chosen.set(input.value,candidate.selection);else chosen.delete(input.value);update();});}
    const status=el("p","","muted");status.setAttribute("role","status");
    const apply=button(t("connections.useSelectedModels"),()=>{try{options.apply(validateModelTargets([...chosen.values()],options.catalog()));close();}catch(error){status.textContent=error instanceof Error?error.message:t("connections.chooseCurrentTextModels");}});
    apply.className="";// the one primary action; Cancel stays secondary
    const actions=el("div","","model-comparison-actions");actions.append(apply,button(t("connections.cancel"),close));panel.append(list,status,actions);
    function update(){for(const input of inputs)input.disabled=!input.checked&&chosen.size>=4;apply.disabled=chosen.size<2||chosen.size>4;status.textContent=chosen.size?t("connections.selected", { size: chosen.size, join: [...chosen.keys()].map(key=>candidates.find(c=>selectionKey(c.selection)===key)?.label??"Unavailable model").join(" → ") }):t("connections.chooseAtLeastTwoText");}
    update();inputs[0]?.focus();
  }
  panel.addEventListener("keydown", event => {
    if (event.key === "Enter" && event.target instanceof HTMLInputElement && event.target.type === "checkbox") {
      // Space toggles a checkbox. Enter must not submit the surrounding chat form.
      event.preventDefault(); return;
    }
    if (event.key === "Escape") { event.preventDefault(); close(); }
  });
  return {open,close};
}
/**
 * `verdictRow` asks about one answer. Each is judged on its own: the answers were folded into this
 * card with nothing to press, so a comparison, which asks several models the same question, taught the
 * router nothing about any of them.
 */
export function renderModelResponses(group:ModelResponses,answers:Record<string,string[]>|undefined,renderText:(node:HTMLElement,text:string)=>void,artifactUrl:((id:string)=>string)|null,verdictRow?:(runId:string)=>HTMLElement,notes?:Record<string,string[]>):HTMLElement {
  const box=el("section","","model-responses");box.setAttribute("aria-label",t("connections.modelResponses2"));
  // A finished comparison is its answers: no status beside the heading or on each card, and the note on
  // how it runs was said in the picker where the models were chosen.
  const finished=group.status==="completed";
  const header=el("div","","model-responses-heading");header.append(el("strong",t("connections.modelResponses", { length: group.targets.length })));
  if(!finished)header.append(el("span",group.status,"muted"));
  if(group.status==="running"||group.status==="queued"){const stop=button(t("connections.stopAll"),()=>{});stop.dataset["stopModelRun"]=group.parent_run_id;header.append(stop);}
  box.append(header);
  for(const target of group.targets){
    const card=el("article","","model-response"),title=el("div","","model-response-heading");card.dataset["modelRun"]=target.run_id;
    title.append(el("strong",`${target.target_index+1}. ${target.label}`));
    if(!finished)title.append(el("span",target.status==="queued"?t("connections.queued"):target.status==="running"?t("connections.answering"):target.status.charAt(0).toUpperCase()+target.status.slice(1),"muted"));
    if(target.status==="running"||target.status==="queued"){const stop=button(target.status==="queued"?t("connections.skip"):t("connections.stop"),()=>{});stop.dataset["stopModelRun"]=target.run_id;title.append(stop);}
    card.append(title);
    for(const text of answers?.[target.run_id]??[]){const body=el("div","","model-response-text");renderText(body,text);card.append(body);}
    for(const note of notes?.[target.run_id]??[])card.append(el("p",note,"muted model-response-note"));
    if(target.error){const error=el("p",target.error.message,"model-response-error");error.setAttribute("role","status");card.append(error);}
    if(verdictRow&&target.status==="completed"&&(answers?.[target.run_id]?.length??0)>0)card.append(verdictRow(target.run_id));
    if(target.output&&artifactUrl)card.append(externalLink(artifactUrl(target.output.artifact_id),t("connections.openSavedResponse")));
    const details=el("details");details.append(el("summary",t("connections.modelAndRunDetails")),el("p",`${target.provider} · ${target.model}`,"muted"));
    if(target.model_connection)details.append(el("p",t("connections.savedConnectionRevision", { label: target.model_connection.label, revision: target.model_connection.revision }),"muted"));
    details.append(el("p",t("connections.run", { run_id: target.run_id }),"muted"));card.append(details);box.append(card);
  }
  return box;
}
