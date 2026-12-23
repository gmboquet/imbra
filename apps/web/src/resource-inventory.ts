import type { StoredResource } from "./gateway.js";
import { t } from "./i18n.js";
import { iconButton } from "./icons.js";
export const RESOURCE_KINDS = ["computer", "server", "data_source", "budget", "licence", "facility", "role"] as const;
export const RESOURCE_STATES = ["available", "committed", "requested", "unavailable"] as const;
export interface ResourceSave { expectedUpdatedAt?: string; resourceId: string; label: string; kind: typeof RESOURCE_KINDS[number]; state: typeof RESOURCE_STATES[number]; capacity: number | null; unit: string | null; deviceId: string | null; notes: string | null; }
export function resourceSave(input: ResourceSave): ResourceSave {
  if (!input.resourceId.trim() || input.resourceId.startsWith("device:")) throw new Error("Manage paired computers from device settings.");
  if(input.expectedUpdatedAt !== undefined && (!input.expectedUpdatedAt || !Number.isFinite(Date.parse(input.expectedUpdatedAt)))) throw new Error("Use the saved resource update time from the workspace.");
  if (!input.label.trim()) throw new Error("Enter a resource name.");
  if (!RESOURCE_KINDS.includes(input.kind) || !RESOURCE_STATES.includes(input.state)) throw new Error("Choose a supported resource type and availability.");
  if (input.capacity !== null && (!Number.isFinite(input.capacity) || input.capacity < 0)) throw new Error("Capacity must be zero or greater, or left blank.");
  if (input.capacity !== null && !input.unit?.trim()) throw new Error("Enter a unit for this capacity.");
  return { ...input, label: input.label.trim(), unit: input.unit?.trim() || null, notes: input.notes?.trim() || null, deviceId: input.deviceId?.trim() || null };
}
export function readResource(value: unknown): StoredResource {
  const r = value as StoredResource | null;
  if (!r || typeof r !== "object" || typeof r.resourceId !== "string" || !r.resourceId || typeof r.label !== "string" || !r.label || !RESOURCE_KINDS.includes(r.kind as never) || !RESOURCE_STATES.includes(r.state as never)
    || (r.capacity !== null && (typeof r.capacity !== "number" || !Number.isFinite(r.capacity) || r.capacity < 0))
    || (r.updatedAt !== undefined && (typeof r.updatedAt !== "string" || !Number.isFinite(Date.parse(r.updatedAt))))
    || [r.unit,r.notes,r.deviceId].some(v=>v !== null && typeof v !== "string") || (r.capacity !== null && !r.unit?.trim())) throw new Error("The workspace returned an unreadable resource inventory entry.");
  return r;
}
export interface ResourceInventoryTransport { resources(): Promise<{resources: StoredResource[]}>; saveResource(input: ResourceSave): Promise<StoredResource>; removeResource(id: string, expectedUpdatedAt?: string): Promise<void>; }
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => { const e=document.createElement(tag);e.textContent=text;e.className=cls;return e; };
export function mountResourceInventory(host: HTMLElement, transport: ResourceInventoryTransport, changed: (rows: StoredResource[])=>void, devices: ()=>void) {
  const heading=el("div","","dataset-heading"),list=el("div"),editor=el("div"),status=el("p","","dataset-status");status.setAttribute("role","status");
  let removeVersion: string | undefined; let editorBaseline=""; const editorSignature=()=>JSON.stringify([...editor.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input, select")].map(i=>[i.type,i.value,"checked" in i?i.checked:null]));
  let rows: StoredResource[]=[], busy=false, loading=false, active=true, draft: ResourceSave|null=null, removeId:string|null=null;
  const button=(label:string,fn:()=>void)=>{const b=el("button",label,"secondary");b.type="button";b.addEventListener("click",fn);return b;};
  const add=button(t("team.addResource"),()=>edit()),refresh=iconButton("refresh",t("team.refreshInventory"),()=>void load());heading.append(el("h3",t("team.resourceInventory")),add,refresh);
  host.append(heading,el("p",t("team.recordResourcesAndTheirAvailability"),"muted"),status,list,editor);
  function lock(){add.disabled=busy||loading;refresh.disabled=busy||loading;for(const field of editor.querySelectorAll("fieldset"))field.disabled=busy;for(const b of list.querySelectorAll("button"))b.disabled=busy;}
  function renderList(){list.replaceChildren();for(const row of rows){const card=el("article","","workspace-person-row"),copy=el("div");copy.append(el("strong",row.label),el("p",`${row.kind.replaceAll("_"," ")} · ${row.state}${row.capacity===null?t("team.capacityNotRecorded"):` · ${row.capacity} ${row.unit}`}`,"muted"));if(row.notes)copy.append(el("p",row.notes,"muted"));card.append(copy);
    if(row.resourceId.startsWith("device:"))card.append(button(t("team.managePairedDevice"),devices));
    else {card.append(button(t("team.editResource"),()=>edit(row)));if(removeId===row.resourceId)card.append(el("span",t("team.removeFromInventory", { label: row.label })),button(t("team.removeResource"),()=>void remove(row)),button(t("team.keepResource"),()=>{removeId=null;renderList();}));else card.append(button(t("team.remove"),()=>{removeId=row.resourceId;removeVersion=row.updatedAt;renderList();}));}list.append(card);
  }if(!rows.length)list.append(el("p",t("team.noResourcesRecordedYet"),"muted"));lock();}
  async function load(){if(!active||loading||busy)return;loading=true;lock();try{const result=await transport.resources();if(!active)return;rows=result.resources.map(readResource);renderList();changed(rows);}catch(e){if(active)status.textContent=e instanceof Error?e.message:t("team.inventoryCouldNotBeRefreshed");}finally{loading=false;if(active)lock();}}
  function edit(row?:StoredResource){if(!active||busy||loading||row?.resourceId.startsWith("device:"))return;if(row&&!row.updatedAt){status.textContent=t("team.refreshInventoryFromAnUpdated");return;}if(draft&&editorSignature()!==editorBaseline){status.textContent=t("team.yourCurrentChangesAreKept");editor.scrollIntoView({block:"nearest"});editor.querySelector<HTMLInputElement>("input")?.focus({preventScroll:true});return;}draft=row?{...row,...(row.updatedAt?{expectedUpdatedAt:row.updatedAt}:{}),kind:row.kind as ResourceSave["kind"],state:row.state as ResourceSave["state"]}:{resourceId:`resource-${crypto.randomUUID()}`,label:"",kind:"server",state:"available",capacity:null,unit:null,deviceId:null,notes:null};removeId=null;status.textContent="";renderList();editor.replaceChildren();const d=draft,form=el("form","","connection-form"),fields=el("fieldset","","entity-fields");fields.append(el("legend",row?t("team.editResource"):t("team.addResource")));
    const input=(key:string,label:string,value:string,type="text")=>{const wrap=el("label",label),i=el("input");i.type=type;i.value=value;i.setAttribute("aria-label",label);i.name=key;wrap.append(i);fields.append(wrap);return i;};
    const name=input("label",t("team.resourceName"),d.label);name.required=true;
    const select=(label:string,values:readonly string[],value:string)=>{const wrap=el("label",label),s=el("select");s.setAttribute("aria-label",label);for(const v of values){const o=el("option",v.replaceAll("_"," "));o.value=v;s.append(o);}s.value=value;wrap.append(s);fields.append(wrap);return s;};
    const kind=select(t("team.resourceType"),RESOURCE_KINDS,d.kind),state=select(t("team.availability"),RESOURCE_STATES,d.state),capacity=input("capacity",t("team.capacityOptional"),d.capacity===null?"":String(d.capacity),"number"),unit=input("unit",t("team.capacityUnit"),d.unit??""),notes=input("notes",t("team.resourceNotes"),d.notes??"");capacity.min="0";capacity.step="any";
    const advanced=el("details");advanced.append(el("summary",t("team.deviceAssociation")));const wrap=el("label",t("team.pairedDeviceIdOptional")),device=el("input");device.value=d.deviceId??"";device.setAttribute("aria-label",t("team.pairedDeviceIdOptional"));wrap.append(device);advanced.append(wrap);fields.append(advanced);
    const save=el("button",t("team.saveResource"));save.type="submit";const actions=el("div","","entity-actions");actions.append(save,button(t("team.cancelEdit"),()=>{if(!busy){draft=null;editor.replaceChildren();status.textContent="";}}));fields.append(actions);form.append(fields);editor.append(form);editorBaseline=editorSignature();form.scrollIntoView({block:"nearest"});name.focus({preventScroll:true});
    form.addEventListener("submit",event=>{event.preventDefault();if(busy)return;try{Object.assign(d,{label:name.value,kind:kind.value,state:state.value,capacity:capacity.value.trim()===""?null:Number(capacity.value),unit:unit.value,notes:notes.value,deviceId:device.value});void saveDraft(resourceSave(d));}catch(e){status.textContent=e instanceof Error?e.message:t("team.checkTheResourceFields");}});
  }
  async function saveDraft(input:ResourceSave){busy=true;lock();status.textContent=t("team.savingResource");try{const saved=readResource(await transport.saveResource(input));if(!active)return;if(saved.resourceId!==input.resourceId)throw new Error("The returned resource identity does not match this edit.");rows=[...rows.filter(r=>r.resourceId!==saved.resourceId),saved];draft=null;editor.replaceChildren();status.textContent=t("team.resourceInventorySaved");renderList();changed(rows);}catch(e){if(active)status.textContent=t("team.yourFieldsAreKeptIf", { value: e instanceof Error?e.message:t("team.theSaveCouldNotBe") });}finally{busy=false;if(active)lock();}}
  async function remove(row:StoredResource){if(busy||row.resourceId.startsWith("device:"))return;busy=true;lock();try{if(!removeVersion)throw new Error("Refresh inventory from an updated workspace before removing this resource.");await transport.removeResource(row.resourceId,removeVersion);if(!active)return;rows=rows.filter(r=>r.resourceId!==row.resourceId);removeId=null;renderList();changed(rows);status.textContent=t("team.resourceRemovedFromInventory");}catch(e){if(active)status.textContent=e instanceof Error?e.message:t("team.removalCouldNotBeConfirmed");}finally{busy=false;if(active)lock();}}
  void load();return{refresh:load,destroy(){active=false;host.replaceChildren();}};
}
