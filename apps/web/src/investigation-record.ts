/** Versioned, read-only producer projection. No filesystem or provider access. */
export interface InvestigationAsset { id:string; label:string; mimeType:string; dataURL:string; sha256:string; previousSHA256:string|null }
export interface InvestigationStep { id:string; at:string; kind:"model_update"|"tool_result"; title:string; publicText:string; callID:string|null; executionOK:boolean|null; artifactIDs:string[]; receipt:string; details:unknown }
export interface InvestigationRecord { version:1; readOnly:true; question:string; runID:string; status:string; steps:InvestigationStep[]; assets:Map<string,InvestigationAsset> }
const obj=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const text=(v:unknown):string=>typeof v==="string"?v:"";
export function readInvestigationRecord(raw:unknown):InvestigationRecord|null {
  if(raw===undefined||raw===null)return null;
  if(!obj(raw)||raw["version"]!==1||raw["read_only"]!==true)throw Error("Unsupported investigation record. Expected a version 1 read-only replay.");
  if(!Array.isArray(raw["steps"])||raw["steps"].length>2000)throw Error("Invalid investigation steps.");
  const assets=new Map<string,InvestigationAsset>();
  for(const item of Array.isArray(raw["assets"])?raw["assets"]:[]){
    if(!obj(item))throw Error("Invalid recorded artifact.");
    const id=text(item["id"]),mimeType=text(item["mime_type"]),dataURL=text(item["data_url"]),sha256=text(item["sha256"]);
    if(!id||assets.has(id)||!/^image\/(png|jpeg|webp)$/.test(mimeType)||!dataURL.startsWith(`data:${mimeType};base64,`)||dataURL.length>20*1024*1024||! /^[a-f0-9]{64}$/.test(sha256))throw Error("Invalid recorded image identity or encoding.");
    assets.set(id,{id,label:text(item["label"]),mimeType,dataURL,sha256,previousSHA256:typeof item["previous_sha256"]==="string"?item["previous_sha256"]:null});
  }
  const ids=new Set<string>();
  const steps=raw["steps"].map((item):InvestigationStep=>{
    if(!obj(item))throw Error("Invalid investigation step.");
    const id=text(item["id"]),kind=item["kind"];
    if(!id||ids.has(id)||(kind!=="model_update"&&kind!=="tool_result"))throw Error("Invalid or duplicated investigation step identity.");ids.add(id);
    const artifactIDs=Array.isArray(item["artifact_ids"])?item["artifact_ids"].filter((v):v is string=>typeof v==="string"):[];
    if(artifactIDs.some(id=>!assets.has(id)))throw Error("Investigation step names a missing image artifact.");
    return {id,kind,at:text(item["at"]),title:text(item["title"]),publicText:text(item["public_text"]),callID:typeof item["call_id"]==="string"?item["call_id"]:null,executionOK:typeof item["execution_ok"]==="boolean"?item["execution_ok"]:null,artifactIDs,receipt:text(item["receipt"]),details:item["details"]};
  });
  return {version:1,readOnly:true,runID:text(raw["run_id"]),question:text(raw["question"]),status:text(raw["status"]),steps,assets};
}
