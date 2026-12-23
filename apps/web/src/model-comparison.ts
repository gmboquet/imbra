import { actionSelection, catalogRows, readModelSelection, selectionKey, type ModelCatalog, type ModelSelection } from "./model-catalog.js";
import { publicConnection, type PublicConnection } from "./connections.js";
import type { Stored } from "./conversation-store.js";
import type { Post } from "./space-model.js";
import type { EventEnvelope } from "@imbra/client-contracts";
export interface ModelResponse { run_id: string; target_index: number; model: string; label: string; provider: string; model_connection: PublicConnection | null; status: "queued" | "running" | "completed" | "failed" | "stopped"; error: { code: string; message: string } | null; output: { artifact_id: string; media_type: string } | null; }
export interface ModelResponses { revision?: number; created_at?: string; schema_version: "1.0.0"; parent_run_id: string; problem_id: string; command_id: string; execution_order: "sequential"; status: "queued" | "running" | "completed" | "partial" | "failed" | "stopped"; targets: ModelResponse[]; }
export function readModelTargets(raw: unknown): ModelSelection[] {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > 4) throw new Error("Choose two to four text models. Your draft is kept.");
  const targets = raw.map(readModelSelection);
  if (new Set(targets.map(selectionKey)).size !== targets.length) throw new Error("Choose different models for this message.");
  return targets;
}
/*
 * One entry a model, as Resources draws it (`catalogRows`): a connection saved for the local runtime and
 * the runtime's own listing of the same model were two entries, and the picker offered
 * "base2.5-coder:1.5b" twice. The saved connection's way to chat is the one offered.
 */
export function comparisonCandidates(catalog: ModelCatalog | null | undefined): { label: string; selection: ModelSelection; detail: string }[] {
  const candidates = new Map<string, { label: string; selection: ModelSelection; detail: string }>();
  for (const { model } of catalogRows(catalog?.models ?? [])) for (const action of model.available_actions) if (action.operation === "chat") {
    const selection = actionSelection(action); candidates.set(selectionKey(selection), { label: model.label, selection, detail: model.local === true ? "This computer" : model.local === false ? "Remote" : "Location not reported" });
  }
  return [...candidates.values()];
}
export function validateModelTargets(raw: unknown, catalog: ModelCatalog | null | undefined): ModelSelection[] {
  // Every way the catalog can chat, not only the one offered: targets chosen before the entries were
  // grouped name the runtime's listing, which is still there.
  const current = new Set((catalog?.models ?? []).flatMap(model => model.available_actions.filter(action => action.operation === "chat").map(action => selectionKey(actionSelection(action)))));
  const targets = readModelTargets(raw);
  if (targets.some(target => !current.has(selectionKey(target)))) throw new Error("A selected model changed or is unavailable. Refresh models and choose the current versions. Your draft is kept.");
  return targets;
}
export function readModelResponses(raw: unknown): ModelResponses | null {
  try {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const r = raw as ModelResponses;
    const text = (v: unknown): v is string => typeof v === "string" && v.length > 0;
    if (r.schema_version !== "1.0.0" || r.execution_order !== "sequential" || ![r.parent_run_id,r.problem_id,r.command_id].every(text) || !["queued","running","completed","partial","failed","stopped"].includes(r.status) || !Array.isArray(r.targets) || r.targets.length < 2 || r.targets.length > 4) return null;
    if (new Set(r.targets.map(t=>t?.run_id)).size !== r.targets.length) return null;
    const targets = r.targets.map((t,index) => {
      if (!t || t.target_index !== index || t.run_id === r.parent_run_id || ![t.run_id,t.model,t.label,t.provider].every(text) || !["queued","running","completed","failed","stopped"].includes(t.status)) throw new Error("Invalid model response.");
      if (t.error !== null && (!t.error || !text(t.error.code) || !text(t.error.message))) throw new Error("Invalid model response error.");
      if (t.output !== null && (!t.output || !text(t.output.artifact_id) || !text(t.output.media_type))) throw new Error("Invalid model response output.");
      return { run_id:t.run_id,target_index:t.target_index,model:t.model,label:t.label,provider:t.provider,model_connection:t.model_connection===null?null:publicConnection(t.model_connection),status:t.status,error:t.error?{code:t.error.code,message:t.error.message}:null,output:t.output?{artifact_id:t.output.artifact_id,media_type:t.output.media_type}:null };
    });
    if (r.revision !== undefined && (!Number.isSafeInteger(r.revision) || r.revision < 0)) return null;
    if (r.created_at !== undefined && (!text(r.created_at) || !Number.isFinite(Date.parse(r.created_at)))) return null;
    return {...(r.revision !== undefined ? {revision:r.revision} : {}), ...(r.created_at !== undefined ? {created_at:r.created_at} : {}),schema_version:"1.0.0",parent_run_id:r.parent_run_id,problem_id:r.problem_id,command_id:r.command_id,execution_order:"sequential",status:r.status,targets};
  } catch { return null; }
}

export function preferComparisonPost(previous: Post | undefined, incoming: Post): Post {
  if (!previous?.modelResponses || !incoming.modelResponses) return incoming;
  const a=previous.modelResponses,b=incoming.modelResponses;
  if (a.parent_run_id!==b.parent_run_id || a.command_id!==b.command_id) return previous;
  const ar=a.revision??0,br=b.revision??0; if(br!==ar)return br>ar?incoming:previous;
  const oldEvent=previous.modelResponseEvent,newEvent=incoming.modelResponseEvent;
  if(oldEvent&&newEvent&&oldEvent.streamId===newEvent.streamId)return newEvent.sequence>oldEvent.sequence?incoming:previous;
  // Unversioned snapshots cannot replace an event or regress an archived terminal response.
  if(oldEvent)return previous;
  if(a.targets.some((target,index)=>!["running","queued"].includes(target.status)&&b.targets[index]?.status!==target.status))return previous;
  return incoming;
}
export function comparisonPosts(events: readonly EventEnvelope[], current?: unknown): Post[] {
  const byParent = new Map<string, Post>();
  /*
   * Placed after the question that asked for it. The group is created a millisecond before the daemon
   * records the question (created_at 21:57:11.401, problem.submitted 11.402), so the answers were drawn
   * above the question; the later of its creation and the time it is placed at wins.
   */
  const later=(a:string|undefined,b:string):string=>a!==undefined&&a>b?a:b;
  const postFor=(responses:ModelResponses,at:string):Post=>({postId:`model-responses:${responses.parent_run_id}`,commandId:responses.command_id,subjectId:responses.parent_run_id,author:"Imbra",kind:"result",eventType:"model_group.updated",summary:`${responses.targets.length} model responses · ${responses.status}`,occurredAt:later(responses.created_at,at),problemId:responses.parent_run_id,parentProblemId:null,addressedTo:null,status:responses.status,modelResponses:responses});
  for (const event of events) if (event.event_type === "model_group.updated" || event.event_type === "model_group.finished") {
    const responses = readModelResponses(event.payload); if (!responses || responses.command_id !== event.causation_id || responses.parent_run_id !== event.subject_id) continue;
    const previous=byParent.get(responses.parent_run_id),post={...postFor(responses,previous?.occurredAt??event.occurred_at),modelResponseEvent:{streamId:event.stream_id,sequence:event.sequence}};
    byParent.set(responses.parent_run_id,preferComparisonPost(previous,post));
  }
  const snapshot = readModelResponses(current);
  if (snapshot) {
    // Not before the question: when no group event is in the window, the question's own time places it.
    const asked=events.find(event=>event.causation_id===snapshot.command_id&&event.event_type==="problem.submitted")?.occurred_at;
    const justAfter=(iso:string):string=>{const ms=Date.parse(iso);return Number.isFinite(ms)?new Date(ms+1).toISOString():iso;};
    const previous=byParent.get(snapshot.parent_run_id),at=asked!==undefined?justAfter(asked):snapshot.created_at??events.find(event=>event.causation_id===snapshot.command_id)?.occurred_at;
    if(at)byParent.set(snapshot.parent_run_id,preferComparisonPost(previous,postFor(snapshot,previous?.occurredAt??at)));
  }
  return [...byParent.values()];
}
/** A response snapshot recovers runs only for the unique local owner of its command. */
export function bindComparisonPosts(stored:Stored,posts:readonly Post[]):Stored {
  let changed=false;
  const conversations=stored.conversations.map(conversation=>{
    const ids=new Set(conversation.problemIds??[]),before=ids.size;
    for(const post of posts){const group=post.modelResponses;if(!group||!(conversation.commandIds??[]).includes(group.command_id))continue;
      if(stored.conversations.filter(c=>(c.commandIds??[]).includes(group.command_id)).length!==1)continue;
      ids.add(group.parent_run_id);for(const target of group.targets)ids.add(target.run_id);
    }
    if(ids.size===before)return conversation;changed=true;return {...conversation,problemIds:[...ids]};
  });
  return changed?{...stored,conversations}:stored;
}
/**
 * Collapse only structured target events into their own response group.
 *
 * `all` is every post before the transcript's filters, for each run's notes: a run that ended satisfied
 * says nothing, and is filtered out with its `limitations`.
 */
export function groupModelResponses(posts: readonly Post[], all: readonly Post[] = posts): Post[] {
  const groups = posts.flatMap(p => p.modelResponses ? [p.modelResponses] : []), targets = new Set(groups.flatMap(g=>g.targets.map(t=>t.run_id)));
  const parents = new Set(groups.map(group => group.parent_run_id));
  /*
   * A failed answer's error is said on its card. Found on 2026-09-29: compact2:latest returned nothing
   * to a comparison, its card said "Failed · Model returned an empty response.", and the same words
   * followed the card as a reply of their own, reading as though the whole comparison had failed. Only
   * where the card holds the error: one it has not heard of still shows.
   */
  const failed = new Set(groups.flatMap(g=>g.targets.filter(t=>t.error!==null).map(t=>t.run_id)));
  return posts.flatMap(post => {
    if (post.modelResponses) {
      const answers = Object.fromEntries(post.modelResponses.targets.map(target=>[target.run_id,posts.filter(p=>p.subjectId===target.run_id && p.eventType==="assistant_text").map(p=>p.summary)]));
      /*
       * And what each run said besides its answer, on its own card. Found on 2026-10-01: one model's
       * "answer" was a tool call written out as JSON, and the daemon's line saying no tool ran and the
       * text is only that description reached nobody; another's "Sent without tools" followed both cards
       * as a message of its own.
       */
      const notes = Object.fromEntries(post.modelResponses.targets.map(target=>[target.run_id,[...new Set(all.filter(p=>p.subjectId===target.run_id).flatMap(p=>p.eventType==="session.toolless"?[p.summary]:p.limitations??[]))]]));
      return [{...post,modelAnswers:answers,modelNotes:notes}];
    }
    if (post.subjectId && parents.has(post.subjectId) && ["run.finished","run.stopped"].includes(post.eventType)) return [];
    if (post.subjectId && targets.has(post.subjectId) && ["assistant_text","model_selected","run.finished","run.stopped","model_target.started","model_target.finished","session.toolless"].includes(post.eventType)) return [];
    if (post.subjectId && failed.has(post.subjectId) && post.eventType === "error") return [];
    return [post];
  });
}
