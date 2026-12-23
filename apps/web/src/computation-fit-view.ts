import type { Derivation } from "./derivation.js";
import { largestOf, peakOf } from "./extent.js";
import { element, formatNumber } from "./panel-frame.js";
import { context2d, fitCanvas } from "./panel-render.js";
import { t } from "./i18n.js";

export function velocityFitPoints(item: Derivation): Array<{distance:number;time:number;residual:number}> | null {
  if(item.tool!=="apparent_velocity" || !item.ok || item.check.recomputed===null || item.check.recomputed<=0)return null;
  const distance=item.operands.find(value=>value.label==="d")?.values;
  const time=item.operands.find(value=>value.label==="t")?.values;
  if(!distance||!time||distance.length!==time.length||distance.length<3)return null;
  return distance.map((value,index)=>({distance:value,time:time[index]!,residual:time[index]!-value/item.check.recomputed!}));
}

/** Recorded arguments and an independently recomputed line; no observations are added. */
export function velocityFitView(item:Derivation):{node:HTMLElement;draw:()=>void}|null {
  const points=velocityFitPoints(item);if(!points)return null;
  const node=element("section","wb-fit-view");
  node.append(element("div","wb-fit-title",t("panels.recordedInputsLocalDiagnosticFit")));
  node.dataset["computationScope"] = "local-diagnostic";
  node.append(element("p", "wb-note", t("panels.independentDisplayFitFromRecorded")));
  const canvas=element("canvas","wb-fit-canvas");
  canvas.setAttribute("role","img");canvas.setAttribute("aria-label",t("panels.localDiagnosticDistanceVersusArrival"));
  const table=element("details","wb-fit-table");table.append(element("summary","",t("panels.inputValuesAndResiduals")));
  const rows=element("table");const head=element("tr");for(const text of ["Distance (km)","Arrival time (s)","Residual (s)"])head.append(element("th","",text));rows.append(head);
  for(const point of points){const row=element("tr");for(const value of [point.distance,point.time,point.residual])row.append(element("td","",formatNumber(value)));rows.append(row);}table.append(rows);
  node.append(canvas,table);
  function draw():void {
    const style=typeof getComputedStyle==="function"?getComputedStyle(node):null;
    const width=Math.max(240,(node.clientWidth||600)-(parseFloat(style?.paddingLeft||"0")||0)-(parseFloat(style?.paddingRight||"0")||0));
    const height=Math.max(260,Math.min(380,width*.42));
    const size=fitCanvas(canvas,width,height);const ctx=context2d(canvas);if(!ctx||!size)return;
    const ink=style?.getPropertyValue("--text-2").trim()||"#596c68";
    const line=style?.getPropertyValue("--border").trim()||"#d8e0dd";
    const accent=style?.getPropertyValue("--accent").trim()||"#137f69";
    ctx.clearRect(0,0,width,height);ctx.font="11px -apple-system, sans-serif";
    const x0=60,x1=width-22,y0=25,y1=height-112,res0=height-74,res1=height-34;
    const maxD=(largestOf(points!.map(p=>p.distance))??0)*1.08;
    const maxT=Math.max(largestOf(points!.map(p=>p.time))??0,maxD/item.check.recomputed!)*1.05;
    const x=(value:number)=>x0+value/maxD*(x1-x0);const y=(value:number)=>y1-value/maxT*(y1-y0);
    ctx.lineWidth=1;ctx.strokeStyle=line;ctx.fillStyle=ink;
    for(let i=0;i<=4;i++){
      const d=maxD*i/4,tm=maxT*i/4;
      ctx.beginPath();ctx.moveTo(x(d),y0);ctx.lineTo(x(d),res1);ctx.stroke();
      ctx.beginPath();ctx.moveTo(x0,y(tm));ctx.lineTo(x1,y(tm));ctx.stroke();
      ctx.textAlign="right";ctx.fillText(formatNumber(Number(tm.toPrecision(3))),x0-8,y(tm)+4);
      ctx.textAlign="center";ctx.fillText(formatNumber(Number(d.toPrecision(3))),x(d),height-18);
    }
    ctx.textAlign="left";ctx.fillText("Arrival time (s)",x0,y0-12);ctx.fillText("Residual (s)",x0,res0-14);
    ctx.textAlign="right";ctx.fillText("Distance (km)",x1,height-3);
    ctx.strokeStyle=accent;ctx.lineWidth=1.8;ctx.beginPath();ctx.moveTo(x(0),y(0));ctx.lineTo(x(maxD),y(maxD/item.check.recomputed!));ctx.stroke();
    const maxResidual=Math.max(peakOf(points!.map(p=>p.residual))??0,.01)*1.15;
    const mid=(res0+res1)/2;ctx.strokeStyle=line;ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(x0,mid);ctx.lineTo(x1,mid);ctx.stroke();
    for(const point of points!){
      ctx.fillStyle=accent;ctx.beginPath();ctx.arc(x(point.distance),y(point.time),4,0,Math.PI*2);ctx.fill();
      const yr=mid-point.residual/maxResidual*(res1-res0)/2;
      ctx.beginPath();ctx.arc(x(point.distance),yr,3,0,Math.PI*2);ctx.fill();
    }
    ctx.fillStyle=ink;ctx.textAlign="right";
    /*
     * `formatNumber`, like the two axes beside it. `toFixed(1)` printed the residual scale as
     * "+0.0 / 0 / −0.0" — top, middle and bottom all zero — for a well-picked fit whose residuals are
     * hundredths of a second, in the one view whose job is to show whether the recomputation matches.
     */
    ctx.fillText(`+${formatNumber(maxResidual)}`,x0-8,res0+4);
    ctx.fillText("0",x0-8,mid+4);
    ctx.fillText(`−${formatNumber(maxResidual)}`,x0-8,res1+4);
  }
  return {node,draw};
}
