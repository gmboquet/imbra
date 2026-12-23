import type {SeismicVolume} from './seismic-volume-data.js';
export interface EvidenceImage {data_url:string;sha256:string}
export interface VisualEvidence {
 version:1;title:string;question:string;status:string;
 map:{image:EvidenceImage;source:string;wells:Array<{name:string;lat:number;lon:number}>};
 volume:SeismicVolume;
 logs:Array<{name:string;image:EvidenceImage;source:string;samples:number}>;
 plates:Array<{genus:string;image:EvidenceImage;caption:string;source:string;relation:string}>;
 language:{text:string;receipt:string};vision:{text:string;receipt:string};
 notes?:Array<{scene:string;heading:string;text:string;receipt:string}>;
 models:Array<{name:string;state:string;scene:string}>;
}
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
function picture(v:unknown):void {if(!object(v)||typeof v['data_url']!=='string'||!/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(v['data_url'])||v['data_url'].length>12*1024*1024||! /^[a-f0-9]{64}$/.test(String(v['sha256'])))throw Error('Invalid visual evidence image.');}
/** Local producer projection. Parsing does not execute models or admit scientific findings. */
export function readVisualEvidence(raw:unknown):VisualEvidence|null {
 if(raw===undefined)return null;
 if(!object(raw)||raw['version']!==1)throw Error('Unsupported visual evidence version.');
 for(const key of ['title','question','status'])if(typeof raw[key]!=='string')throw Error('Missing visual evidence title or scope.');
 const map=raw['map'];
 if(!object(map)||typeof map['source']!=='string')throw Error('Missing visual evidence source.');
 picture(map['image']);
 for(const key of ['logs','plates']){const rows=raw[key];if(!Array.isArray(rows)||rows.length<1||rows.length>12)throw Error('Invalid visual evidence collection.');for(const v of rows){if(!object(v)||typeof v['source']!=='string')throw Error('Missing visual source.');picture(v['image']);}}
 for(const key of ['language','vision']){const v=raw[key];if(!object(v)||typeof v['text']!=='string'||typeof v['receipt']!=='string')throw Error('Missing recorded model response.');}
 const volume=raw['volume'];if(!object(volume)||!Array.isArray(volume['shape'])||volume['shape'].length!==3||!volume['shape'].every(n=>Number.isInteger(n)&&n>1&&n<=2048))throw Error('Invalid visual volume shape.');
 const count=(volume['shape'] as number[]).reduce((a,b)=>a*b,1);if(count>16777216||!object(volume['arrays']))throw Error('Visual volume exceeds bound.');
 for(const key of ['amplitude','classes']){const a=volume['arrays'][key];const dtype=key==='amplitude'?'float32':'uint8';if(!object(a)||a['dtype']!==dtype||a['bytes']!==count*(dtype==='float32'?4:1)||typeof a['inlineBase64']!=='string'||a['inlineBase64'].length>32*1024*1024||!/^[A-Za-z0-9+/]+=*$/.test(a['inlineBase64'])||! /^[a-f0-9]{64}$/.test(String(a['sha256'])))throw Error('Invalid inline visual array.');}
 if(!Array.isArray(raw['models'])||raw['models'].length>12||!raw['models'].every(v=>object(v)&&['name','state','scene'].every(k=>typeof v[k]==='string')))throw Error('Invalid visual model states.');
 if(raw['notes']!==undefined&&(!Array.isArray(raw['notes'])||raw['notes'].length>40||!raw['notes'].every(n=>object(n)&&['scene','heading','text','receipt'].every(k=>typeof n[k]==='string'&&(n[k] as string).length<=100000))))throw Error('Invalid recorded visual notes.');
 // Older records can include additional panels. Only project data for scenes this viewer supports.
 const supported=({scene}:{scene:string})=>['map','volume','logs','fossils','review'].includes(scene);
 const record=raw as unknown as VisualEvidence;
 const {version,title,question,status,volume:seismic,logs,plates,language,vision,models,notes}=record;
 return {version,title,question,status,map:record.map,volume:seismic,logs,plates,language,vision,
  models:models.filter(supported),...(notes ? {notes:notes.filter(supported)} : {})};
}
