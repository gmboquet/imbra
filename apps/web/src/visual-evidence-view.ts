import {element as el} from './panel-frame.js';
import {mountSeismicVolume} from './panel-seismic-volume.js';
import {SelectionBus} from './selection.js';
import {t} from './i18n.js';
import type {VisualEvidence,EvidenceImage} from './visual-evidence.js';

/** Visual exploration of retained inputs and outputs; no inference or scientific admission. */
export function mountVisualEvidence(host:HTMLElement,data:VisualEvidence):{destroy():void}{
 const root=el('section','ve-root');root.setAttribute('aria-label',t('investigation.visualLabel'));host.append(root);
 const focus=el('button','ve-focus',t('investigation.expandFigure'));focus.type='button';focus.setAttribute('aria-pressed','false');focus.addEventListener('click',()=>{const on=root.classList.toggle('ve-focused');focus.textContent=on?t('investigation.showDetails'):t('investigation.expandFigure');focus.setAttribute('aria-pressed',String(on));});root.append(focus);
 const title=el('h2','',data.title),question=el('p','ve-question',data.question),status=el('p','ve-status',data.status);root.append(title,question,status);
 const roster=el('div','ve-roster'),nav=el('nav','ve-tabs'),body=el('div','ve-body'),stage=el('div','ve-stage'),aside=el('aside','ve-aside');body.append(stage,aside);root.append(roster,nav,body);
 let release=()=>{},scene='map';const buttons=new Map<string,HTMLButtonElement>();
 const btn=(text:string,fn:()=>void,cls='')=>{const b=el('button',cls,text);b.type='button';b.addEventListener('click',fn);return b;};
 const text=(heading:string,copy:string)=>{aside.append(el('h3','',heading),el('p','',copy));};
 const receipt=(source:string)=>{const d=el('details','ve-source');d.append(el('summary','',t('investigation.sourceProvenance')),el('p','',source));aside.append(d);};
 const showImage=(im:EvidenceImage,alt:string)=>{const img=el('img','ve-image');img.src=im.data_url;img.alt=alt;stage.append(img);};
 const showModelText=(label:string,text:string,source:string)=>{const d=el('details','ve-recorded-text');d.append(el('summary','',label),el('pre','',text),el('p','',source));aside.append(d);};
 const mount=(name:string)=>{
  release();release=()=>{};scene=name;stage.replaceChildren();aside.replaceChildren();stage.className='ve-stage';for(const[k,b]of buttons)b.setAttribute('aria-pressed',String(k===scene));
  if(name==='map'){
   showImage(data.map.image,t('investigation.mapAlt'));text(t('investigation.mapHeading'),t('investigation.mapCopy'));
   for(const w of data.map.wells)aside.append(el('p','ve-coordinate',`${w.name} · ${w.lat.toFixed(5)}° N / ${Math.abs(w.lon).toFixed(5)}° W`));
   receipt(data.map.source);showModelText(t('investigation.openingProposal'),data.language.text,data.language.receipt);
  }else if(name==='volume'){
   stage.classList.add('ve-volume');const handle=mountSeismicVolume(stage,data.volume,{instanceID:'visual-evidence-volume',params:{},run:null,bus:new SelectionBus(),setParams(){},reveal(){}});release=()=>handle.destroy?.();
   text(t('investigation.volumeHeading'),t('investigation.volumeCopy'));
   text(t('investigation.samplingHeading'),t('investigation.samplingCopy'));text(t('investigation.coordinatesHeading'),data.volume.axisNote??t('investigation.indexSpace'));text(t('investigation.classLabelsHeading'),t('investigation.classLabelsCopy'));receipt(data.volume.source??t('investigation.recordedArrays'));
  }else if(name==='logs'){
   const choose=el('select','ve-selector');choose.setAttribute('aria-label',t('investigation.logPicker'));for(const w of data.logs){const o=el('option','',w.name);o.value=w.name;choose.append(o);}stage.append(choose);const display=el('div','ve-image-holder');stage.append(display);
   const draw=()=>{const w=data.logs.find(x=>x.name===choose.value)!;display.replaceChildren();const img=el('img','ve-image');img.src=w.image.data_url;img.alt=t('investigation.logsAlt',{well:w.name});display.append(img);aside.replaceChildren();text(t('investigation.logsHeading'),t('investigation.logsCopy',{well:w.name,samples:w.samples}));text(t('investigation.logModelHeading'),data.models.find(m=>m.scene==='logs')?.state??t('investigation.noModelResult'));text(t('investigation.axesHeading'),t('investigation.axesCopy'));receipt(w.source);};choose.addEventListener('change',draw);draw();
  }else if(name==='fossils'){
   const choose=el('select','ve-selector');choose.setAttribute('aria-label',t('investigation.genusPicker'));for(const p of data.plates){const o=el('option','',p.genus);o.value=p.genus;choose.append(o);}stage.append(choose);const display=el('div','ve-plate-holder');stage.append(display);
   const draw=()=>{const p=data.plates.find(x=>x.genus===choose.value)!;display.replaceChildren();const img=el('img','ve-plate');img.src=p.image.data_url;img.alt=t('investigation.plateAlt',{genus:p.genus});display.append(img);aside.replaceChildren();text(t('investigation.plateHeading'),p.genus);text(t('investigation.wellRecordHeading'),p.relation);text(t('investigation.captionHeading'),p.caption);receipt(p.source);text(t('investigation.imageAnalysisHeading'),data.models.find(m=>m.scene==='fossils')?.state??t('investigation.noPlateReview'));};choose.addEventListener('change',draw);draw();
  }else{
   const summary=el('div','ve-review');summary.append(el('h3','',t('investigation.reviewHeading')));
   for(const [h,said]of [[t('investigation.recordStatus'),data.status],...data.models.map(m=>[m.name,m.state])]){const card=el('div','ve-review-card');card.append(el('h4','',h),el('p','',said));summary.append(card);}stage.append(summary);text(t('investigation.historyHeading'),t('investigation.historyCopy'));showModelText(t('investigation.visionText'),data.vision.text,data.vision.receipt);
  }
  for(const note of data.notes??[]){if(note.scene===name)showModelText(note.heading,note.text,note.receipt);}
 };
 for(const m of data.models){const b=btn('',()=>mount(m.scene),'ve-model');b.append(el('strong','',m.name),el('span','',m.state));roster.append(b);}
 for(const[k,l]of [['map',t('investigation.tabMap')],['volume',t('investigation.tabVolume')],['logs',t('investigation.tabLogs')],['fossils',t('investigation.tabFossils')],['review',t('investigation.tabReview')]]){const b=btn(l!,()=>mount(k!));buttons.set(k!,b);nav.append(b);}
 mount('map');return{destroy(){release();root.remove();}};
}
