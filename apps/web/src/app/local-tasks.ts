import { element } from "../panel-frame.js";
import { t } from "../i18n.js";
import { jobEndpoint } from "../rsi.js";
import { addLocalModel } from "../local-session.js";
import { workspaceIntent } from "../workspace-intent.js";
import { install, type WorkbenchApp } from "./core.js";

interface Task {
  id:string; name:string; status:string; detail:string; model:string;
  index:number; count:number; result:Record<string, unknown>;
}
interface Receipt {
  id?:string; folder?:string; grant?:string; tasks?:Task[];
  message?:string; action?:string; model?:string;
  consent?:string; application?:string; limit?:number; task?:string;
  models?:{id:string;enabled:boolean;vision:boolean}[];
}

declare module "./core.js" {
  interface WorkbenchApp {
    bindLocalTasks():void;
    openTasks?: (input?:HTMLTextAreaElement)=>void;
  }
}

export function taskRequest(text:string) {
  return /^\/workspace(?:\s|$)/i.test(text.trim()) || workspaceIntent(text);
}

function button(id:string, text:string, click:()=>void, primary=false) {
  const b = element("button", primary ? "primary" : "secondary", text);
  b.type = "button";
  if (id) b.id = id;
  b.onclick = click;
  return b;
}

const samples = [
  "/rsi", "/rsi saved", "/list", "/read notes.txt", "/write notes.txt hello",
  "/edit notes.txt Fix spelling", "/train pairs.jsonl", "/sft pairs.jsonl SmolLM2-135M tuned.json",
  "/predict tuned.json What color?", "/export run traces.jsonl", "/ingest notes.txt",
  "/search sensor", "/graph", "/agent scout /rsi && /list runs",
  "/create_tool counter word_count", "/register_tool counter", "/use_tool counter @notes.txt",
  "/wrap", "/call Count these words", "/computer form.html Check Ready",
  "/computer --agent-s form.html Check Ready", "/desktop TextEdit Type hello",
];

function taskStatus(status:string) {
  switch (status) {
    case "completed": return t("settings.workCompleted");
    case "running": return t("settings.workRunning");
    case "queued": return t("settings.workQueued");
    case "failed": return t("settings.workFailed");
    case "stopped": return t("settings.workStopped");
    default: return t("settings.workInterrupted");
  }
}

export type LocalTaskHost = Pick<WorkbenchApp, "root" | "activeConversation" | "localChoice" | "openTasks"> &
  Partial<Pick<WorkbenchApp, "saveConversationSelection" | "refreshChatDefaults" | "showSecurity">> & {
    sidebar?: HTMLElement;
    settings?: HTMLElement;
    openResearch?: (text:string) => boolean;
  };

export function mountLocalTasks(app:LocalTaskHost, url:string) {
  const root = app.root;
  const endpoint = url.replace(/\/jobs$/, "/workspace");
  let session = "", grant = "", folder = "", timer = 0, busy = false, watching = "";
  let revision = 0;
  const headers = {"X-Imbra-Client":"rsi"};
  const init = {cache:"no-store",credentials:"omit",redirect:"error"} as const;
  const grantKey = "imbra.local.taskGrant";
  const link = button("local-tasks",t("settings.workTitle"),()=>app.openTasks?.());
  const admin = button("security-tasks", t("settings.workTitle"),()=>app.openTasks?.());
  if (app.settings) app.settings.append(admin);
  else root.querySelector("#security-folder")?.after(admin);
  const ribbon = element("div","task-ribbon");
  const live = element("span","muted");
  live.setAttribute("role","status");
  ribbon.append(link,live);
  if (app.sidebar) app.sidebar.append(ribbon);
  else root.querySelector(".composer-toolbar")?.before(ribbon);

  const dialog = element("dialog","security-review task-dialog");
  dialog.id="task-dialog";
  const title = element("h2","",t("settings.workTitle"));
  title.id="task-heading";
  dialog.setAttribute("aria-labelledby", title.id);
  const header = element("div","task-heading");
  const close = button("task-close",t("settings.workClose"),()=>dialog.close());
  header.append(title,close);
  const notice = element("p","security-status");
  notice.id="task-note";
  notice.setAttribute("role","status");
  const source = element("strong");
  const help = element("p","muted");
  const field = element("label");
  const label = element("span");
  const input = element("textarea");
  input.id="task-request";
  input.rows=2;
  input.maxLength=32000;
  input.placeholder=t("settings.workPlaceholder");
  field.append(label,input);
  const samplesBox = element("select");
  samplesBox.setAttribute("aria-label", t("settings.workExamples"));
  for (const name of ["", ...samples]) {
    if (app.openResearch && name.includes("/rsi")) continue;
    const item = element("option","",name || t("settings.workExamples"));
    item.value=name;
    samplesBox.append(item);
  }
  samplesBox.onchange=()=>{
    if (samplesBox.value) input.value=samplesBox.value;
    samplesBox.value="";
    input.focus();
  };
  const access = element("div","security-actions");
  const selectFolder = button("task-allow", t("settings.workAllow"),()=>void go(connect),true);
  const disconnect = button("task-remove",t("settings.workRemove"),()=>void go(revoke));
  const run = button("task-run", t("settings.workRun"),()=>void go(submit), true);
  const models = button("task-models",t("settings.workAdd"),()=>void go(()=>catalog()));
  access.append(models,disconnect,selectFolder,run);
  const special = element("div","task-special");
  const results = element("div","task-results");
  dialog.append(header,source,help,samplesBox,field,access,notice,special,results);
  root.append(dialog);
  let origin:HTMLTextAreaElement|undefined, draft = "", chat:string|null = null;
  let pending = false;
  function render() {
    source.textContent = grant ? t("settings.workActive",{name:folder}) : t("settings.workLink");
    help.textContent = t(grant ? "settings.workGranted" : "settings.workScope");
    link.textContent = grant ? t("settings.workActive",{name:folder}) : t("settings.workTitle");
    label.textContent=t("settings.workPrompt",{model:app.localChoice()?.label ?? "—"});
    run.hidden=disconnect.hidden=!grant;
    selectFolder.hidden=!!grant;
    for (const el of [input,run,disconnect,models,samplesBox,selectFolder]) el.disabled=busy || pending;
    close.disabled=busy;
  }
  function clear() {
    revision++;
    clearTimeout(timer);
    grant=folder=watching=live.textContent="";
    try {sessionStorage.removeItem(grantKey);} catch { /* In-memory only. */ }
    results.replaceChildren();
    render();
  }
  async function request(data:Record<string,unknown>):Promise<Receipt> {
    if (!session) {
      const res=await fetch(url,{...init,headers});
      if (res.ok) session=(await res.json()).session;
      if (!session) throw Error(t("settings.workError"));
    }
    const res=await fetch(endpoint,{...init,method:"POST",body:JSON.stringify(data),
      headers:{...headers,"X-Imbra-Session":session,"Content-Type":"application/json"}});
    if (res.status===403) {session="";clear();throw Error(t("settings.workError"));}
    const value:Receipt=await res.json().catch(()=>({}));
    if (!res.ok) throw Error(value.message || t("settings.workError"));
    return value;
  }
  function fail(error:unknown) {
    notice.textContent=error instanceof Error ? error.message : t("settings.workError");
    notice.classList.add("error");
  }
  async function go(action:()=>Promise<void>) {
    if (busy) return;
    busy=true;
    render();
    notice.classList.remove("error");
    notice.textContent=t("settings.workBusy");
    try {
      await action();
      if (notice.textContent===t("settings.workBusy")) notice.textContent="";
    } catch (error) {fail(error);}
    finally {busy=false;render();}
  }
  function accepted() {
    if (origin && origin.value===draft && chat===app.activeConversation) {
      origin.value="";
      origin.dispatchEvent(new Event("input",{bubbles:true}));
      app.saveConversationSelection?.();
    }
    origin=undefined;
    input.value="";
  }
  async function refresh() {
    if (!grant) return;
    const epoch=++revision;
    clearTimeout(timer);
    const rows=(await request({op:"status",grant})).tasks ?? [];
    if (epoch!==revision) return;
    const active=rows.some(r=>["queued","running"].includes(r.status));
    const row=rows.find(r=>r.id===watching) ?? rows[0];
    live.textContent=row ? [row.name || row.detail,taskStatus(row.status)].join(" · ") : "";
    const sorted=row ? [row,...rows.filter(r=>r!==row)] : rows;
    const nodes=sorted.map(job=>{
      const box=element("section","task-row");
      box.dataset["task"]=job.id;
      box.dataset["status"]=job.status;
      const title=element("strong","",[job.name || job.detail,taskStatus(job.status)].join(" · "));
      box.append(title,element("small","muted",[job.model,job.count>1 ? job.index+"/"+job.count : "",
          job.name ? job.detail : ""].filter(Boolean).join(" · ")));
      const message=job.result["message"];
      if (message) box.append(element("pre","task-message",String(message)));
      if (Object.keys(job.result).length>1) {
        const detail=element("details");
        detail.append(element("summary","",t("settings.workOutput")),element("pre","",JSON.stringify(job.result,null,2)));
        box.append(detail);
      }
      const running=["running","queued"].includes(job.status);
      if (running || (job.name && job.status!=="completed")) {
        box.append(button("",t(running ? "settings.workCancel":"settings.workResume"),()=>void go(async()=>{
          await request({op:running ? "stop":"resume",grant,id:job.id});
          watching=job.id;
          await refresh();
        })));
      }
      const prev=Array.from(results.children).find(n=>n.getAttribute("data-task")===job.id);
      return prev && prev.textContent===box.textContent ? prev : box;
    });
    results.replaceChildren(...nodes);
    if (active) timer=window.setTimeout(()=>void refresh().catch(fail),800);
  }
  async function connect() {
    const value=await request({op:"grant"});
    if (!value.grant || !value.folder) throw Error(t("settings.workError"));
    grant=value.grant;folder=value.folder;
    try {sessionStorage.setItem(grantKey,JSON.stringify({grant,folder,session}));} catch { /* In-memory only. */ }
    if (input.value.trim()) await submit();
    else {accepted(); await refresh();}
  }
  async function revoke() {
    await request({op:"revoke",grant});
    clear();
  }
  async function catalog(id?:string) {
    special.replaceChildren();
    const entries=(await request(id ? {op:"add",model:id} : {op:"models"})).models ?? [];
    special.append(element("strong","",t("settings.workModels")));
    for (const m of entries) {
      const row=element("div","task-model");
      row.append(element("span","",m.id + (m.vision ? " ◉" : "")));
      if (m.enabled) {
        addLocalModel(root,m.id);
        row.append(element("small","muted",t("settings.workAdded")));
      } else row.append(button("",t("settings.workAdd"),()=>void go(()=>catalog(m.id))));
      special.append(row);
    }
    app.refreshChatDefaults?.();
    app.showSecurity?.();
    if (id && /model/i.test(input.value)) accepted();
  }
  function review(r:Receipt) {
    pending=true;
    const yes=button("task-desktop-allow",t("settings.workDesktopOnce"),()=>void go(async()=>{
      const approval=r.consent;
      pending=false;
      special.replaceChildren();
      const res=await request({op:"allow-desktop",grant,consent:approval});
      watching=res.id ?? "";
      accepted();
      await refresh();
    }),true);
    const no=button("task-desktop-cancel",t("actions.cancel"),cancel);
    const actions=element("div","security-actions");
    actions.append(no,yes);
    special.replaceChildren(element("strong","",t("settings.workDesktop",
      {app:r.application!,model:r.model!,count:r.limit!})),element("p","",r.task),actions);
    no.focus();
  }
  function cancel() {
    if (pending) void request({op:"cancel-desktop",grant}).catch(fail);
    pending=false;
    special.replaceChildren();
    render();
  }
  async function submit() {
    const text=input.value.trim();
    if (!text) {input.focus();return;}
    if (app.openResearch?.(text)) {accepted();dialog.close();return;}
    special.replaceChildren();
    if (/model/i.test(text) || !grant) {
      const {action,model}=await request({op:"parse",text});
      if (action==="models" || action==="add_model") {
        await catalog(model);
        accepted();
        return;
      }
    }
    if (!grant) {render();return;}
    const model=app.localChoice()?.id;
    if (!model) throw Error(t("settings.workError"));
    const value=await request({op:"run",text,grant,model});
    if (value.consent) return review(value);
    watching=value.id ?? "";
    accepted();
    await refresh();
  }
  dialog.oncancel=e=>{if (busy) e.preventDefault();};
  dialog.onclose=()=>{cancel();origin?.focus();};
  app.openTasks=field=>{
    if (dialog.open) return;
    origin=field;draft=field?.value ?? "";chat=app.activeConversation;
    input.value=draft.trim().replace(/^\/workspace(?:\s+|$)/i,"");
    notice.textContent="";
    render();
    dialog.showModal();
    if (input.value) void go(submit);
    else if (grant) {accepted();void refresh().catch(fail);}
  };
  try {
    const previous=JSON.parse(sessionStorage.getItem(grantKey) || "null");
    if (previous?.grant && previous.session && previous.folder) {
      grant=previous.grant;folder=previous.folder;session=previous.session;
      render();
      void refresh().catch(()=>{session="";clear();});
    }
  } catch {clear();}
}

install({
  bindLocalTasks() {
    if (!this.root.dataset?.["operations"]) return;
    const url=jobEndpoint(window.location);
    if (url) mountLocalTasks(this,url);
  },
});
