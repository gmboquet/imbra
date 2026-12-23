/** Published seismic-array metadata. Reading it does not execute a model or admit a result. */
export interface VolumeArray { inlineBase64?:string; url:string; sha256:string; bytes:number; dtype:"float32"|"uint8" }
export interface SeismicVolume {
  volumeID:string; label:string; shape:[number,number,number];
  /**
   * What the record says, or null when it says nothing. The sentence for nothing is the panel's to write
   * in the reader's language: it was filled in here, in Chinese, for every reader of every volume.
   */
  source:string|null; axisNote:string|null;
  fromCallIDs:string[]; arrays:Partial<Record<"amplitude"|"fault"|"mask"|"classes",VolumeArray>>;
  notes:string[]; thresholds:Array<{threshold:number;percent:number;voxels:number;largest:number;boundary:boolean}>;
}
/**
 * The amplitude that reaches black or white: the 99th percentile of |amplitude| over finite values, or 1
 * for a volume with nothing but zeros.
 *
 * The panel painted grey = 128 + amplitude × 230, which is right only for amplitudes already within
 * about ±0.5. Measured seismic is not: the Penobscot model input holds AGC samples from −11,298 to
 * 7,477, and 99.97% of its voxels were painted pure black or pure white, so the strongest reflector in
 * the cube looked the same as the noise beside it. A percentile rather than the maximum, so one spike
 * does not flatten everything else to mid-grey. Every finite value is sorted, because the footer quotes
 * this number as the percentile; a subsample would make that sentence approximately true.
 */
export function amplitudeScale(values:ArrayLike<number>):number{
  const magnitudes=new Float64Array(values.length);let n=0;
  for(let i=0;i<values.length;i++){const v=Math.abs(values[i]!);if(Number.isFinite(v))magnitudes[n++]=v;}
  if(!n)return 1;
  const sorted=magnitudes.subarray(0,n).sort(),p99=sorted[Math.floor(.99*(n-1))]!;
  return p99>0?p99:(sorted[n-1]!>0?sorted[n-1]!:1);
}
/** Grey level 0–255 for one amplitude against the volume's scale; ±scale reaches black and white. */
export function amplitudeGrey(value:number,scale:number):number{
  return Math.round(127.5+127.5*Math.max(-1,Math.min(1,value/scale)));
}
const object=(v:unknown):v is Record<string,unknown>=>typeof v==="object"&&v!==null&&!Array.isArray(v);
export function readVolumes(raw:unknown):SeismicVolume[]{
  if(!object(raw)||!Array.isArray(raw["volumes"]))return [];
  return raw["volumes"].flatMap((v):SeismicVolume[]=>{
    if(!object(v)||typeof v["label"]!=="string"||!Array.isArray(v["shape"]))return [];
    const s=v["shape"];if(s.length!==3||!s.every(n=>Number.isInteger(n)&&n>1&&n<=2048)||s.reduce((a,b)=>a*b,1)>16777216)return [];
    const shape=s as [number,number,number],count=shape[0]*shape[1]*shape[2],arrays:SeismicVolume["arrays"]={};
    if(!object(v["arrays"]))return [];
    for(const key of ["amplitude","fault","mask","classes"] as const){
      const a=v["arrays"][key];if(a===undefined)continue;
      const dtype=key==="amplitude"||key==="fault"?"float32":"uint8";
      if(!object(a)||a["dtype"]!==dtype||typeof a["url"]!=="string"||!/^[a-f0-9]{64}$/.test(String(a["sha256"]))||a["bytes"]!==count*(dtype==="float32"?4:1))return [];
      // Arrays are served through the app/artifact host, never arbitrary external credentialed URLs.
      if(!a["url"].startsWith("./")||a["url"].includes("..")||a["url"].includes("\\"))return [];
      arrays[key]={url:a["url"],sha256:String(a["sha256"]),bytes:Number(a["bytes"]),dtype};
    }
    if(!arrays.amplitude)return [];
    const strings=(key:string)=>Array.isArray(v[key])?(v[key] as unknown[]).filter((x):x is string=>typeof x==="string"):[];
    const thresholds=Array.isArray(v["thresholds"])?v["thresholds"].flatMap(x=>object(x)&&["threshold","percent","voxels","largest"].every(k=>typeof x[k]==="number"&&Number.isFinite(x[k]))?[{threshold:Number(x["threshold"]),percent:Number(x["percent"]),voxels:Number(x["voxels"]),largest:Number(x["largest"]),boundary:x["boundary"]===true}]:[]):[];
    return [{volumeID:String(v["volumeID"]??v["label"]),label:v["label"],shape,arrays,source:typeof v["source"]==="string"?v["source"]:null,axisNote:typeof v["axisNote"]==="string"?v["axisNote"]:null,fromCallIDs:strings("fromCallIDs"),notes:strings("notes"),thresholds}];
  });
}
