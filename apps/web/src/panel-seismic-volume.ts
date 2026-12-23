/* The integrity check covers the array bytes. The source notes describe their provenance. */

import {element as el, type PanelContext, type PanelHandle} from "./panel-frame.js";
import { format, formatNumberIn, t as translate } from "./i18n.js";
import {amplitudeGrey, amplitudeScale, type SeismicVolume} from "./seismic-volume-data.js";

/** Native seismic panel; all navigation and source inspection use the existing research workspace. */
export function mountSeismicVolume(body:HTMLElement,v:SeismicVolume,context:PanelContext):PanelHandle{
  const root=el("div","wb-volume"),message=el("p","wb-volume-note",translate("seismicVolume.checking"));body.append(root);root.append(message);
  let disposed=false,release=()=>{};
  async function load(){
    const arrays:Record<string,Float32Array|Uint8Array>={};
    for(const [key,a]of Object.entries(v.arrays)){
      let b:ArrayBuffer;
      if(a.inlineBase64){const decoded=atob(a.inlineBase64);b=Uint8Array.from(decoded,c=>c.charCodeAt(0)).buffer;}
      else{const r=await fetch(a.url);if(!r.ok)throw Error(`${key}: HTTP ${r.status}`);b=await r.arrayBuffer();}if(b.byteLength!==a.bytes)throw Error(format("seismicVolume.sizeMismatch",{key}));
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",b)),n=>n.toString(16).padStart(2,"0")).join("");if(hash!==a.sha256)throw Error(format("seismicVolume.hashMismatch",{key}));
      const values=a.dtype==="float32"?new Float32Array(b):new Uint8Array(b);if(!values.every(Number.isFinite))throw Error(format("seismicVolume.nonFinite",{key}));arrays[key]=values;
    }
    // @ts-ignore Pinned r170 browser module, vendored alongside other browser dependencies.
    const THREE=await import("../vendor/three/three.module.js");if(disposed)return;
    root.replaceChildren();root.dataset["ready"]="true";
    const toolbar=el("div","wb-toolbar"),note=el("p","wb-volume-note",format("seismicVolume.header",{label:v.label,shape:v.shape.join(" × ")})),stage=el("div","wb-volume-stage"),slices=el("div","wb-volume-slices"),footer=el("div","wb-volume-footer");
    root.append(toolbar,note,stage,slices,footer);
    const btn=(label:string,fn:()=>void)=>{const b=el("button","wb-volume-button",label);b.type="button";b.addEventListener("click",fn);return b;};
    const select=el("select","wb-select");select.setAttribute("aria-label",translate("seismicVolume.layer"));
    for(const [key,label]of [["amplitude",translate("seismicVolume.amplitude")],["fault",translate("seismicVolume.faultOverlay")],["classes",translate("seismicVolume.sequenceClass")]]){if(!arrays[key!])continue;const o=el("option","",label);o.value=key!;select.append(o);}toolbar.append(select);
    let mode=String(context.params["volumeMode"]??"amplitude"),pointMode=false,threshold=.5;
    if(!arrays[mode])mode="amplitude";select.value=mode;
    const shape=v.shape,idx=(i:number,j:number,k:number)=>(i*shape[1]+j)*shape[2]+k;
    let indices=shape.map(n=>Math.floor(n/2)),timer:ReturnType<typeof setInterval>|null=null;
    const scene=new THREE.Scene();scene.background=new THREE.Color("#0c222b");const camera=new THREE.PerspectiveCamera(35,1,.01,100);camera.position.set(1.5,1.05,1.7);camera.lookAt(0,0,0);
    const renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});renderer.setPixelRatio(Math.min(devicePixelRatio,2));renderer.outputColorSpace=THREE.SRGBColorSpace;stage.append(renderer.domElement);renderer.domElement.setAttribute("aria-label",translate("seismicVolume.canvas"));
    const cube=new THREE.Group();scene.add(cube);const box=new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1,1,1)),new THREE.LineBasicMaterial({color:0x849da2}));cube.add(box);
    const meshes:any[]=[],textures:any[]=[];for(let axis=0;axis<3;axis++){const m=new THREE.Mesh(new THREE.PlaneGeometry(1,1),new THREE.MeshBasicMaterial({side:THREE.DoubleSide}));if(axis===1)m.rotation.y=-Math.PI/2;if(axis===2)m.rotation.x=-Math.PI/2;cube.add(m);meshes.push(m);}
    let points:any=null;
    const pointButton=btn(translate("seismicVolume.faultVoxels"),()=>{pointMode=!pointMode;pointButton.setAttribute("aria-pressed",String(pointMode));if(points){cube.remove(points);points.geometry.dispose();points.material.dispose();points=null;}if(pointMode){const pos:number[]=[],mask=arrays["mask"]!;for(let i=0;i<shape[0];i++)for(let j=0;j<shape[1];j++)for(let k=0;k<shape[2];k++){const index=idx(i,j,k);if(mask[index]&&index%4===0)pos.push(j/(shape[1]-1)-.5,.5-k/(shape[2]-1),i/(shape[0]-1)-.5);}const g=new THREE.BufferGeometry();g.setAttribute("position",new THREE.Float32BufferAttribute(pos,3));points=new THREE.Points(g,new THREE.PointsMaterial({color:0xf4b06b,size:.006,transparent:true,opacity:.65,depthWrite:false}));cube.add(points);}renderer.render(scene,camera);});pointButton.disabled=!arrays["mask"];pointButton.setAttribute("aria-pressed","false");toolbar.append(pointButton);
    const play=btn(translate("seismicVolume.sweep"),()=>{if(timer){clearInterval(timer);timer=null;play.textContent=translate("seismicVolume.sweep");}else{play.textContent=translate("seismicVolume.pause");timer=setInterval(()=>{if(!root.isConnected)return;indices[0]=(indices[0]!+2)%shape[0];sliders[0]!.value=String(indices[0]);paint();},180);}});toolbar.append(play);
    const axisNames=():string[]=>[translate("seismicVolume.inline"),translate("seismicVolume.crossline"),translate("seismicVolume.time")];
    const sliders:HTMLInputElement[]=[];for(const [i,label]of axisNames().entries()){const l=el("label","",label),s=el("input");s.type="range";s.min="0";s.max=String(shape[i]!-1);s.value=String(indices[i]);s.setAttribute("aria-label",format("seismicVolume.slice",{axis:label}));s.addEventListener("input",()=>{indices[i]=Number(s.value);paint();});l.append(s);toolbar.append(l);sliders.push(s);}
    const palette=[[45,150,143],[186,164,101],[101,132,205],[218,137,95],[174,111,166],[66,155,169],[153,188,101],[160,160,160],[205,180,72],[109,92,164]];
    const sample=(axis:number,x:number,y:number)=>axis===0?idx(indices[0]!,x,y):axis===1?idx(x,indices[1]!,y):idx(y,x,indices[2]!);
    const info=el("p","wb-volume-values");const scale=amplitudeScale(arrays["amplitude"]!);footer.append(info,el("p","wb-volume-note",v.axisNote??translate("seismicVolume.axisNote")),el("p","wb-volume-note",format("seismicVolume.gainNote",{scale:formatNumberIn(scale)})));
    for(const text of v.notes)footer.append(el("p","wb-volume-note",text));
    const sources=el("div","rw-links");for(const id of v.fromCallIDs)sources.append(btn(id,()=>context.bus.publish({kind:"call",callID:id},context.instanceID)));footer.append(sources,el("p","wb-volume-note",v.source??translate("seismicVolume.sourceNotRecorded")));
    function paint(){
      slices.replaceChildren();for(let axis=0;axis<3;axis++){
        const w=axis===1?shape[0]:shape[1],h=axis===2?shape[0]:shape[2],canvas=el("canvas"),c=canvas.getContext("2d")!;canvas.width=w;canvas.height=h;const im=c.createImageData(w,h);
        for(let y=0;y<h;y++)for(let x=0;x<w;x++){const index=sample(axis,x,y),q=amplitudeGrey(arrays["amplitude"]![index]!,scale);let col=[q,q,q];if(mode==="fault"&&arrays["fault"]![index]!>=threshold)col=[236,119+arrays["fault"]![index]!*70,68];if(mode==="classes"){const p=palette[arrays["classes"]![index]!%palette.length]!;col=col.map((v,i)=>v*.25+p[i]!*.75);}const at=(y*w+x)*4;im.data[at]=col[0]!;im.data[at+1]=col[1]!;im.data[at+2]=col[2]!;im.data[at+3]=255;}c.putImageData(im,0,0);
        const s=el("div","wb-volume-slice"),read=el("output","",translate("seismicVolume.hover"));s.append(el("span","",`${axisNames()[axis]} ${indices[axis]}`),canvas,read);slices.append(s);
        canvas.addEventListener("mousemove",e=>{const b=canvas.getBoundingClientRect(),x=Math.min(w-1,Math.max(0,Math.floor((e.clientX-b.x)/b.width*w))),y=Math.min(h-1,Math.max(0,Math.floor((e.clientY-b.y)/b.height*h))),index=sample(axis,x,y);read.textContent=`A ${arrays["amplitude"]![index]!.toFixed(3)}${arrays["fault"]?` · P ${arrays["fault"]![index]!.toFixed(3)}`:""}${arrays["classes"]?` · ID ${arrays["classes"]![index]}`:""}`;});
        textures[axis]?.dispose();const t=new THREE.CanvasTexture(canvas);t.magFilter=THREE.NearestFilter;t.minFilter=THREE.NearestFilter;t.colorSpace=THREE.SRGBColorSpace;textures[axis]=t;meshes[axis].material.map=t;meshes[axis].material.needsUpdate=true;if(axis===0)meshes[axis].position.z=indices[0]!/(shape[0]-1)-.5;if(axis===1)meshes[axis].position.x=indices[1]!/(shape[1]-1)-.5;if(axis===2)meshes[axis].position.y=.5-indices[2]!/(shape[2]-1);
      }
      const [inline,crossline,time]=axisNames();info.textContent=`${select.selectedOptions[0]?.textContent} · ${inline} ${indices[0]} / ${crossline} ${indices[1]} / ${time} ${indices[2]}${mode==="fault"?format("seismicVolume.scoreThreshold",{threshold:threshold.toFixed(1)}):""}`;renderer.render(scene,camera);
    }
    select.addEventListener("change",()=>{mode=select.value;context.setParams({...context.params,volumeMode:mode});paint();});
    if(v.thresholds.length&&arrays["fault"]){const l=el("label","",translate("seismicVolume.faultThreshold")),s=el("input"),result=el("div","wb-volume-audit");s.type="range";s.min="0";s.max=String(v.thresholds.length-1);s.step="1";s.value=String(Math.max(0,v.thresholds.findIndex(x=>x.threshold===.5)));s.setAttribute("aria-label",translate("seismicVolume.faultThreshold"));l.append(s);toolbar.append(l);footer.prepend(result);const audit=()=>{const selected=v.thresholds[Number(s.value)]!;threshold=selected.threshold;result.replaceChildren();for(const row of v.thresholds){const line=el("div",row===selected?"selected":"",format("seismicVolume.thresholdRow",{threshold:row.threshold.toFixed(1),percent:row.percent.toFixed(3),largest:row.largest.toLocaleString()})+(row.boundary?translate("seismicVolume.touchesBoundary"):""));result.append(line);}paint();};s.addEventListener("input",audit);audit();}
    let dragging=false,px=0,py=0;renderer.domElement.addEventListener("pointerdown",(e:PointerEvent)=>{dragging=true;px=e.clientX;py=e.clientY;renderer.domElement.setPointerCapture(e.pointerId);});renderer.domElement.addEventListener("pointermove",(e:PointerEvent)=>{if(!dragging)return;cube.rotation.y+=(e.clientX-px)*.006;cube.rotation.x+=(e.clientY-py)*.004;px=e.clientX;py=e.clientY;renderer.render(scene,camera);});renderer.domElement.addEventListener("pointerup",()=>dragging=false);
    stage.append(el("span","wb-volume-axes",translate("seismicVolume.axes")));
    const resize=()=>{const r=stage.getBoundingClientRect();if(r.width<1||r.height<1)return;renderer.setSize(r.width,r.height);camera.aspect=r.width/r.height;camera.updateProjectionMatrix();renderer.render(scene,camera);};const observer=new ResizeObserver(resize);observer.observe(stage);paint();requestAnimationFrame(resize);
    release=()=>{observer.disconnect();if(timer)clearInterval(timer);renderer.dispose();box.geometry.dispose();box.material.dispose();for(const m of meshes){m.geometry.dispose();m.material.dispose();}for(const t of textures)t.dispose();if(points){points.geometry.dispose();points.material.dispose();}};
  }
  void load().catch(e=>{if(!disposed){root.replaceChildren(el("p","wb-state wb-state-error",translate("seismicVolume.loadFailed",{reason:String(e)})));root.dataset["ready"]="error";}});
  return {subtitle:()=>v.label,destroy(){disposed=true;release();}};
}
