import type {InvestigationRecord} from "./investigation-record.js";
import {answerBlocks,inlineRuns,type Span} from "./answer-blocks.js";
import {t} from "./i18n.js";
const el=<K extends keyof HTMLElementTagNameMap>(tag:K,content=""):HTMLElementTagNameMap[K]=>{const n=document.createElement(tag);n.textContent=content;return n;};
function appendProse(host:HTMLElement,text:string):void{
 const inline=(node:HTMLElement,span:Span)=>{for(const run of inlineRuns(text,span,[])){const tag=run.kind==="strong"?"strong":run.kind==="emphasis"?"em":run.kind==="code"?"code":"span";node.append(el(tag,text.slice(run.start,run.end)));}};
 for(const block of answerBlocks(text)){
  if(block.kind==="rule"){host.append(el("hr"));continue;}
  if(block.kind==="code"){const details=el("details"),pre=el("pre",text.slice(block.start,block.end));pre.style.overflow="auto";details.append(el("summary",t("investigation.recordedSource")),pre);host.append(details);continue;}
  if(block.kind==="list"){const list=el(block.ordered?"ol":"ul");for(const item of block.items){const li=el("li");inline(li,item);list.append(li);}host.append(list);continue;}
  if(block.kind==="table"){const table=el("table"),head=el("tr");for(const span of block.header){const cell=el("th");inline(cell,span);head.append(cell);}const thead=el("thead");thead.append(head);table.append(thead);const body=el("tbody");for(const row of block.rows){const tr=el("tr");for(const span of row){const cell=el("td");inline(cell,span);tr.append(cell);}body.append(tr);}table.append(body);host.append(table);continue;}
  const node=el(block.kind==="heading"?(block.level===1?"h3":block.level===2?"h4":"h5"):"p");inline(node,block);host.append(node);
 }
}
/** Native read-only record view. All scientific prose and image bytes come from the producer. */
export function mountInvestigationView(host:HTMLElement,record:InvestigationRecord):{destroy():void}{
 const root=el("section");root.className="investigation-view";root.setAttribute("aria-label",t("investigation.label"));
 const badge=el("p",t("investigation.badge"));badge.className="iv-eyebrow";
 const question=el("h2",record.question),status=el("p",record.status),header=el("header");header.className="iv-header";status.className="iv-status";header.append(badge,question,status);
 if(record.question.length>320){const cut=record.question.lastIndexOf(" ",220);question.textContent=record.question.slice(0,cut>80?cut:220)+"…";const full=el("details");full.className="iv-full-question";full.append(el("summary",t("investigation.fullQuestion")),el("p",record.question));header.append(full);}
 root.append(header);
 const navigation=el("nav"),previous=el("button",t("investigation.previousStep")),next=el("button",t("investigation.nextStep")),position=el("span"),select=el("select");
 previous.type=next.type="button";select.setAttribute("aria-label",t("investigation.stepPicker"));
 select.className="iv-step-picker";position.className="iv-position";
 record.steps.forEach((step,i)=>{const option=el("option",`${i+1}. ${step.title}`);option.value=String(i);select.append(option);});
 const play=el("button",t("investigation.play")),pace=el("select");play.type="button";play.setAttribute("aria-pressed","false");pace.setAttribute("aria-label",t("investigation.pace"));for(const [value,label] of [[6,t("investigation.paceBrief")],[15,t("investigation.paceReading")],[30,t("investigation.paceDetailed")]] as const){const option=el("option",label);option.value=String(value);pace.append(option);}pace.value="15";
 navigation.append(previous,position,next,play,pace,select);navigation.className="iv-navigation";navigation.setAttribute("aria-label",t("investigation.navigation"));const progress=el("progress");progress.max=Math.max(1,record.steps.length);progress.setAttribute("aria-label",t("investigation.progress"));progress.className="iv-progress";
 const content=el("article");content.className="iv-step";root.append(navigation,progress,content);host.append(root);let index=0,playing=false,frame=0,stepStarted=0;
 const pause=()=>{playing=false;if(typeof cancelAnimationFrame==="function")cancelAnimationFrame(frame);play.textContent=t("investigation.play");play.setAttribute("aria-pressed","false");};
 const paint=()=>{
  content.replaceChildren();host.scrollTop=0;progress.value=index+1;const step=record.steps[index];previous.disabled=index<=0;next.disabled=index>=record.steps.length-1;
  position.textContent=record.steps.length?`${index+1} / ${record.steps.length}`:t("investigation.noSteps");select.value=String(index);if(!step)return;
  const heading=el("h3",step.title),time=el("p",step.at),stepHeader=el("header"),number=el("span",String(index+1).padStart(2,"0")),titles=el("div"),kind=el("p",step.kind==="model_update"?t("investigation.kindModel"):t("investigation.kindOperation"));stepHeader.className="iv-step-header";number.className="iv-step-number";time.className="iv-time";kind.className="iv-kind";titles.append(kind,heading,time);stepHeader.append(number,titles);content.append(stepHeader);
  if(step.kind==="tool_result"){const result=el("p",step.executionOK===false?t("investigation.operationFailed"):step.executionOK===true?t("investigation.operationSucceeded"):t("investigation.operationUnreported"));result.setAttribute("role","status");result.className=step.executionOK===false?"iv-operation-status iv-operation-failed":"iv-operation-status";content.append(result);}
  const prose:string[]=[],code:string[]=[];for(const line of step.publicText.split("\n")){const match=/^PY(\d*)\|(.*)$/.exec(line);if(match&&Number(match[1])<=256)code.push(" ".repeat(Number(match[1]))+match[2]);else prose.push(line);}
  const explanation=el("div");explanation.className="iv-explanation";appendProse(explanation,prose.join("\n"));content.append(explanation);
  if(code.length){const disclosure=el("details"),summary=el("summary",t("investigation.recordedCode")),pre=el("pre",code.join("\n"));pre.style.overflow="auto";disclosure.append(summary,pre);content.append(disclosure);}
  for(const id of step.artifactIDs){const asset=record.assets.get(id)!;const figure=el("figure"),img=el("img");figure.className="iv-figure";img.src=asset.dataURL;img.alt=asset.label;figure.append(img,el("figcaption",asset.label));if(asset.previousSHA256)figure.append(el("p",t("investigation.previousVersion")));content.append(figure);}
  const source=el("details"),sourceTitle=el("summary",t("investigation.receipt")),data=el("pre",JSON.stringify(step.details,null,2));data.style.cssText="overflow:auto;max-height:40vh";source.className="iv-source";source.append(sourceTitle,el("p",step.receipt),data);content.append(source);
 };
 previous.addEventListener("click",()=>{pause();index=Math.max(0,index-1);paint();});next.addEventListener("click",()=>{pause();index=Math.min(record.steps.length-1,index+1);paint();});select.addEventListener("change",()=>{pause();index=Number(select.value);paint();});paint();
 const tick=(now:number)=>{
  if(!playing)return;
  if(!root.isConnected){pause();return;}
  if(!stepStarted)stepStarted=now;
  const travel=Math.max(0,host.scrollHeight-host.clientHeight),base=Number(pace.value)*1000;
  const duration=Math.max(base,travel/95*1000+6000),elapsed=now-stepStarted;
  // Read the top first, then reveal the literal recorded content, then hold the end.
  host.scrollTop=travel*Math.min(1,Math.max(0,(elapsed-3000)/(duration-6000||1)));
  if(elapsed>=duration){if(index>=record.steps.length-1){pause();return;}index++;paint();stepStarted=now;}
  frame=requestAnimationFrame(tick);
 };
 play.addEventListener("click",()=>{if(playing){pause();return;}if(!record.steps.length)return;playing=true;stepStarted=0;host.scrollTop=0;play.textContent=t("investigation.pause");play.setAttribute("aria-pressed","true");frame=requestAnimationFrame(tick);});
 pace.addEventListener("change",()=>{stepStarted=0;host.scrollTop=0;});
 return {destroy(){pause();root.remove();}};
}
