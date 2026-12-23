type StorageAccess = Pick<Storage, "getItem" | "setItem">;
const views = ["messenger","projects","knowledge","info","research","team","resources","admin"];
export const navigationKey = (kind: string, scope: readonly string[]): string => `imbra:navigation:${kind}:${JSON.stringify(scope)}`;
export function readNavigation(storage: StorageAccess, key: string): {view?:string;project?:string;tab?:string;collection?:string} {
 try {const value:unknown=JSON.parse(storage.getItem(key)??"{}");if(!value||typeof value!=="object"||Array.isArray(value))return{};const v=value as Record<string,unknown>,out:Record<string,string>={};for(const key of ["view","project","tab","collection"]){const s=v[key];if(typeof s==="string"&&s.length>0&&s.length<=512&&!/[\u0000-\u001f]/.test(s))out[key]=s;}if(out["view"]&&!views.includes(out["view"]))delete out["view"];if(out["tab"]&&!["overview","plan","datasets","tasks","timeline","resources","history"].includes(out["tab"]))delete out["tab"];return out;}catch{return{};}
}
export function writeNavigation(storage: StorageAccess,key:string,value:{view?:string;project?:string;tab?:string;collection?:string}):void {try {const allowed=readNavigation({getItem:()=>JSON.stringify(value),setItem(){}},key);storage.setItem(key,JSON.stringify(allowed));}catch{/* Navigation recovery must never block work. */}}
