import {
  chip,
  element,
  emptyState,
  formatNumber,
  label,
  type PanelDefinition,
} from "./panel-frame.js";
import { count } from "./presentation.js";
import { largestOf, peakOf } from "./extent.js";
import { context2d, fitCanvas,
  palette,
} from "./panel-render.js";
import { t } from "./i18n.js";
import { mountSeismicVolume } from "./panel-seismic-volume.js";

/**
 * Display the time or depth axis, any conversion model and the applied gain.
 * Mark interpreted horizons separately from the trace amplitudes.
 */

export type VerticalAxis = "twt" | "depth";

/** A depth section can lack information about its conversion to depth. */
export interface VelocityModel {
  name: string;
  /** Wells that constrained it. An empty list is pure extrapolation and reads as such. */
  controlWells: string[];
  note: string | null;
}

export interface Horizon {
  name: string;
  /** Two-way time or depth per trace, matching the section's own axis. `null` where unpicked. */
  values: Array<number | null>;
  pickedBy: string | null;
  /** Correlation of the synthetic to the well trace, when a tie was recorded. */
  correlation: number | null;
}

export interface SeismicSection {
  sectionID: string;
  label: string;
  /** Traces across, samples down. Amplitudes as stored, never normalised on the way in. */
  traces: Array<Array<number | null>>;
  axis: VerticalAxis;
  /** Sample interval, in milliseconds for time or metres for depth. */
  sampleInterval: number;
  start: number;
  velocity: VelocityModel | null;
  horizons: Horizon[];
  /** Wells whose track crosses this line, at the trace they cross. */
  wellTies: Array<{ well: string; trace: number }>;
  fromCallID: string | null;
  source: string;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function readSections(raw: unknown): SeismicSection[] {
  if (!isObject(raw)) return [];
  const list = Array.isArray(raw["sections"]) ? raw["sections"] : [];
  return list.flatMap((entry): SeismicSection[] => {
    if (!isObject(entry)) return [];
    const label_ = str(entry["label"]);
    const traces = Array.isArray(entry["traces"])
      ? entry["traces"].map((trace) => (Array.isArray(trace) ? trace.map(num) : []))
      : [];
    if (label_ === null || traces.length === 0) return [];
    const velocityRaw = entry["velocity"];
    return [
      {
        sectionID: str(entry["sectionID"]) ?? label_,
        label: label_,
        traces,
        // Time unless the record says depth. Defaulting the other way would put a section in depth
        // on the strength of nothing.
        axis: str(entry["axis"]) === "depth" ? "depth" : "twt",
        sampleInterval: num(entry["sampleInterval"]) ?? 1,
        start: num(entry["start"]) ?? 0,
        velocity: isObject(velocityRaw)
          ? {
              name: str(velocityRaw["name"]) ?? "unnamed",
              controlWells: Array.isArray(velocityRaw["controlWells"])
                ? velocityRaw["controlWells"].filter((w): w is string => typeof w === "string")
                : [],
              note: str(velocityRaw["note"]),
            }
          : null,
        horizons: (Array.isArray(entry["horizons"]) ? entry["horizons"] : []).flatMap((h): Horizon[] => {
          if (!isObject(h)) return [];
          const name = str(h["name"]);
          if (name === null) return [];
          return [
            {
              name,
              values: Array.isArray(h["values"]) ? h["values"].map(num) : [],
              pickedBy: str(h["pickedBy"]),
              correlation: num(h["correlation"]),
            },
          ];
        }),
        wellTies: (Array.isArray(entry["wellTies"]) ? entry["wellTies"] : []).flatMap((tie) => {
          if (!isObject(tie)) return [];
          const well = str(tie["well"]);
          const trace = num(tie["trace"]);
          return well === null || trace === null ? [] : [{ well, trace }];
        }),
        fromCallID: str(entry["fromCallID"]),
        source: str(entry["source"]) ?? "source not recorded",
      },
    ];
  });
}

/** Indicate whether a depth conversion has a known model and recorded well control. */
export function axisStanding(section: SeismicSection): { ok: boolean; line: string } {
  if (section.axis === "twt") {
    return { ok: true, line: "two-way time — no velocity model involved" };
  }
  if (section.velocity === null) {
    return {
      ok: false,
      line: "converted to depth, and the record does not say what velocity model did it",
    };
  }
  if (section.velocity.controlWells.length === 0) {
    return {
      ok: false,
      line: `${section.velocity.name} with no well control — this depth axis is pure extrapolation`,
    };
  }
  return {
    ok: true,
    line: `${section.velocity.name}, controlled by ${section.velocity.controlWells.join(", ")}`,
  };
}

export const seismicPanel: PanelDefinition = {
  type: "seismic",
  get name() {
    return t("panel.seismic");
  },
  minWidth: 260,
  minHeight: 200,
  expresses: ["call"],
  mount(body, context) {
    const volumes=context.run?.volumes??[];
    if(volumes.length){
      const toolbar=element("div","wb-toolbar"),picker=element("select","wb-select"),host=element("div","wb-volume-host");
      picker.setAttribute("aria-label",t("geoscience.whichVolume"));
      for(const [i,v]of volumes.entries()){const o=element("option","",v.label);o.value=String(i);picker.append(o);}
      toolbar.append(picker);body.append(toolbar,host);let selected=0,handle=mountSeismicVolume(host,volumes[0]!,context);
      picker.addEventListener("change",()=>{handle.destroy?.();host.replaceChildren();selected=Number(picker.value);handle=mountSeismicVolume(host,volumes[selected]!,context);});
      return {subtitle:()=>volumes[selected]!.label,destroy:()=>handle.destroy?.()};
    }
    const sections = context.run?.sections ?? [];
    const toolbar = element("div", "wb-toolbar");
    const stage = element("div", "wb-stage wb-seismic");
    body.append(toolbar, stage);

    if (sections.length === 0) {
      stage.append(
        emptyState(
          context.run?.absences["seismic"] ?? t("geoscience.noRunIsLoadedSo3"),
        ),
      );
      return { subtitle: () => "no sections" };
    }

    const picker = document.createElement("select");
    picker.className = "wb-select";
    picker.setAttribute("aria-label", t("geoscience.whichLine"));
    for (const [index, section] of sections.entries()) {
      const option = document.createElement("option");
      option.value = String(index);
      option.textContent = section.label;
      picker.append(option);
    }
    let showing = readIndex(context.params["section"], sections.length);
    picker.value = String(showing);

    const gainPick = document.createElement("input");
    gainPick.type = "range";
    gainPick.className = "wb-seismic-gain";
    gainPick.min = "0.5";
    gainPick.max = "4";
    gainPick.step = "0.1";
    gainPick.value = "1";
    gainPick.setAttribute("aria-label", t("geoscience.displayGain"));
    toolbar.append(label("line"), picker, label("gain"), gainPick);

    const canvasBox = element("div", "wb-seismic-stage");
    const canvas = document.createElement("canvas");
    canvas.className = "wb-seismic-canvas";
    canvasBox.append(canvas);
    const notes = element("div", "wb-seismic-notes");
    stage.append(canvasBox, notes);

    const paint = (): void => {
      const section = sections[showing]!;
      draw(canvas, canvasBox, section, Number(gainPick.value));
      paintNotes(notes, section, Number(gainPick.value), (callID) =>
        context.bus.publish({ kind: "call", callID }, context.instanceID),
      );
    };

    picker.addEventListener("change", () => {
      showing = readIndex(picker.value, sections.length);
      context.setParams({ ...context.params, section: showing });
      paint();
    });
    gainPick.addEventListener("input", paint);
    paint();

    return {
      subtitle: () => {
        const section = sections[showing]!;
        const standing = axisStanding(section);
        return (
          `${section.label} · ${count(section.traces.length, "trace")} · ` +
          (standing.ok ? section.axis.toUpperCase() : "DEPTH AXIS UNSUPPORTED")
        );
      },
      compact: () => {
        const section = sections[showing]!;
        return `${section.label}: ${count(section.traces.length, "trace")}. ${axisStanding(section).line}.`;
      },
      resize: () => paint(),
    };
  },
};

function readIndex(raw: unknown, length: number): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isInteger(n) && n >= 0 && n < length ? n : 0;
}

/**
 * What the axis rests on, who picked each horizon, and what the gain is.
 *
 * All three above the section rather than beside it. A seismic display is believed before its caption
 * is read, and the axis is the part most able to be wrong while looking right.
 */
function paintNotes(
  box: HTMLElement,
  section: SeismicSection,
  gain: number,
  select: (callID: string) => void,
): void {
  box.replaceChildren();
  const standing = axisStanding(section);
  const axis = element("div", "wb-seismic-line");
  axis.append(label("vertical axis"));
  axis.append(standing.ok ? chip(section.axis.toUpperCase(), "good") : chip("UNSUPPORTED", "bad"));
  axis.append(element("span", "", standing.line));
  box.append(axis);
  if (section.velocity?.note !== null && section.velocity !== null) {
    box.append(element("span", "wb-dim wb-seismic-note", section.velocity.note ?? ""));
  }

  for (const horizon of section.horizons) {
    const row = element("div", "wb-seismic-line");
    row.append(element("span", "wb-seismic-name", horizon.name));
    // A horizon is an interpretation. Who picked it, and how well it tied, or the fact that nobody
    // recorded either.
    row.append(
      horizon.pickedBy === null
        ? chip("PICKER NOT RECORDED", "warn")
        : element("span", "wb-dim", t("geoscience.pickedBy", { pickedBy: horizon.pickedBy })),
    );
    if (horizon.correlation === null) {
      row.append(chip("NO TIE RECORDED", "warn"));
    } else {
      // Highlight weak correlations below the display threshold.
      row.append(
        horizon.correlation < 0.6
          ? chip(`TIE ${formatNumber(horizon.correlation)}`, "bad")
          : element("span", "wb-num", t("geoscience.tie", { formatNumber: formatNumber(horizon.correlation) })),
      );
    }
    box.append(row);
  }

  const display = element("div", "wb-seismic-line");
  display.append(label("display"));
  // Gain is a display choice and it changes what a reflector looks like, so it is on the page.
  display.append(element("span", "", t("geoscience.gain", { formatNumber: formatNumber(gain) })));
  /*
   * What the drawing actually does, which is not what this line used to say.
   *
   * It read "amplitudes as stored; gain scales the drawing only". `draw` divides every sample by the
   * strongest sample in *that section* before applying gain, so a weak line and a strong one are
   * rendered identically and the caption denied it. Per-section scaling is the right default —
   * amplitudes differ by orders of magnitude between surveys and a shared scale would leave most
   * sections blank — so the behaviour stays and the sentence changes, with the divisor printed
   * beside it. That number is the only thing here that lets two sections be compared at all.
   */
  // Folded, not spread: a 240-trace section at 4 ms is 180,000 samples and a spread of that many
  // arguments throws before the panel ever draws. See `extent.ts`.
  const strongest = peakOf(section.traces.flat().filter((v): v is number => v !== null)) ?? 0;
  display.append(element("span", "wb-dim wb-seismic-note",
    strongest > 0
      ? t("geoscience.eachSectionScaledToIts", { formatNumber: formatNumber(strongest) }) +
        t("geoscience.twoSectionsAreNotOn")
      : t("geoscience.noAmplitudesToScale")));
  box.append(display);

  const from = element("div", "wb-seismic-line");
  from.append(element("span", "wb-dim wb-seismic-note", section.source));
  if (section.fromCallID !== null) {
    const link = element("button", "wb-link", section.fromCallID);
    (link as HTMLButtonElement).type = "button";
    link.addEventListener("click", () => select(section.fromCallID!));
    from.append(link);
  } else {
    from.append(chip("NO CALL", "warn"));
  }
  box.append(from);
}

/** Variable-density, with the well ties and horizons drawn over it. */
function draw(
  canvas: HTMLCanvasElement,
  host: HTMLElement,
  section: SeismicSection,
  gain: number,
): void {
  const rect = host.getBoundingClientRect?.() ?? { width: 0, height: 0 };
  const size = fitCanvas(canvas, rect.width || host.clientWidth || 280, rect.height || host.clientHeight || 200);
  const ctx = context2d(canvas);
  const paint = palette(host);
  // No canvas is a test fixture. The axis verdict, the horizons and their ties are all in the notes.
  if (ctx === null || size === null) return;

  const samples = Math.max(largestOf(section.traces.map((trace) => trace.length)) ?? 1, 1);
  const traceWidth = size.w / section.traces.length;
  const sampleHeight = size.h / samples;
  const flat = section.traces.flat().filter((v): v is number => v !== null);
  const peak = Math.max(peakOf(flat) ?? 0, 1e-9);

  ctx.fillStyle = paint.surfaceDim;
  ctx.fillRect(0, 0, size.w, size.h);

  for (const [index, trace] of section.traces.entries()) {
    for (const [at, value] of trace.entries()) {
      if (value === null) {
        /*
         * A dead sample is drawn as a gap, not as a zero — and in a colour the scale cannot make.
         *
         * Zero amplitude is a real reading and looks like the middle of the colour scale, so a sample
         * nobody recorded must not be rendered as one. But the grey this used, the panel's own dim
         * surface, sits *inside* the ramp: the scale runs rgb(8) to rgb(248) in equal channels, and a
         * near-white grey reads as a strong trough rather than as nothing. The ramp is greyscale by
         * construction, so any hue at all is outside it; the accent at low opacity is quiet enough
         * not to shout over a section that is mostly gaps and unmistakable beside one that is not.
         */
        ctx.globalAlpha = 0.4;
        ctx.fillStyle = paint.accent;
        ctx.fillRect(index * traceWidth, at * sampleHeight, traceWidth + 0.5, sampleHeight + 0.5);
        ctx.globalAlpha = 1;
        continue;
      }
      const scaled = Math.max(-1, Math.min(1, (value / peak) * gain));
      const shade = Math.round(128 - scaled * 120);
      ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
      ctx.fillRect(index * traceWidth, at * sampleHeight, traceWidth + 0.5, sampleHeight + 0.5);
    }
  }

  for (const [index, horizon] of section.horizons.entries()) {
    ctx.strokeStyle = index === 0 ? paint.accent : paint.warning;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    let drawing = false;
    for (const [trace, value] of horizon.values.entries()) {
      if (value === null) {
        // An unpicked trace breaks the line rather than being bridged: a horizon drawn across a gap
        // asserts a pick nobody made.
        drawing = false;
        continue;
      }
      const y = ((value - section.start) / (section.sampleInterval * samples)) * size.h;
      const x = trace * traceWidth + traceWidth / 2;
      if (drawing) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
      drawing = true;
    }
    ctx.stroke();
  }

  for (const tie of section.wellTies) {
    const x = tie.trace * traceWidth + traceWidth / 2;
    ctx.strokeStyle = paint.danger;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 2]);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, size.h);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = paint.danger;
    ctx.font = "9px system-ui, sans-serif";
    ctx.fillText(tie.well, x + 2, 10);
  }
}
