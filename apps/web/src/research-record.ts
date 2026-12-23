import {readVisualEvidence,type VisualEvidence} from "./visual-evidence.js";
import { readInvestigationRecord, type InvestigationRecord } from "./investigation-record.js";
import { readResearchRun, type ResearchRun } from "./research-run.js";

export interface OpenedResearchRecord { run:ResearchRun; objective:string; model:string; reviewer:string; investigation:InvestigationRecord|null; visualEvidence:VisualEvidence|null }

/** An imported run is a read-only record. It never becomes the live session's admitted Problem. */
export function parseResearchRecord(text:string, filename:string):OpenedResearchRecord {
  if(text.length>50*1024*1024)throw new Error("Run record exceeds 50 MB.");
  const raw:unknown=JSON.parse(text);
  if(typeof raw!=="object"||raw===null||Array.isArray(raw))throw new Error("Expected a research run object.");
  const record=raw as Record<string,unknown>;
  if(!Array.isArray(record["chain"])||record["chain"].length===0||record["chain"].length>20000)throw new Error("Expected 1–20,000 recorded tool calls in chain.");
  const runID=typeof record["run_id"]==="string"?record["run_id"]:typeof record["fixture_id"]==="string"?record["fixture_id"]:filename;
  const run=readResearchRun(record,runID);
  if(run.calls.length!==record["chain"].length)throw new Error("A call is missing its tool name.");
  if(new Set(run.calls.map(item=>item.callID)).size!==run.calls.length)throw new Error("Duplicate call IDs would make evidence links ambiguous.");
  return {run,objective:typeof record["objective"]==="string"?record["objective"]:"",model:typeof record["model"]==="string"?record["model"]:"",reviewer:typeof record["reviewer"]==="string"?record["reviewer"]:"",investigation:readInvestigationRecord(record["investigation"]),visualEvidence:readVisualEvidence(record["visual_evidence"])};
}
