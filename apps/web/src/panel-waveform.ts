import { chip, element, errorState, label, type PanelContext, type PanelDefinition } from "./panel-frame.js";
import { t } from "./i18n.js";

/**
 * What a recording's amplitude does over time, and what frequencies are in a stretch of it.
 *
 * V05's standing note was "nothing listens today", and that conflated two absences: nothing here
 * *transcribes*, which is a model question, and nothing here read a recording's samples at all, which
 * is a reader question. This is the surface for the second. It does not transcribe, identify a
 * speaker, or say what a recording is about, and it says so on screen — because audio appearing in a
 * research tool invites the assumption that something understood it.
 *
 * **Nothing is normalised, and the drawing must not undo that.** The reader deliberately returns
 * unscaled amplitudes so a quiet recording reads as quiet. A waveform scaled to fit its own box
 * throws that away and makes every recording look alike, destroying the one comparison anybody wants
 * between two of them. So the vertical axis is fixed at full scale, from 0 dBFS at the edges down to
 * the floor at the centre line, and it carries those numbers beside the picture — this sentence
 * claimed a labelled axis for some time while the only ticks drawn were the time ones.
 *
 * **Peak and RMS are both drawn.** They answer different questions and either alone misleads: peak
 * finds a single click that RMS hides, and RMS shows the sustained level that peak overstates. Drawn
 * as two bands, not two lines, because the gap between them *is* the information — a wide gap is
 * impulsive, a narrow one is sustained.
 *
 * **A spectrum states its resolution.** "Strongest at 441 Hz" from 3.9 Hz bins and from 0.1 Hz bins
 * are different claims, and a peak frequency quoted without its bin width reads as far more precise
 * than it is.
 */

export interface Envelope {
  buckets: { peak: number; rms: number }[];
  secondsPerBucket: number;
  duration: number;
  sampleRate: number;
  peak: number;
  says: string;
}

export interface Spectrum {
  magnitudes: number[];
  hertzPerBin: number;
  dominant: { hertz: number; magnitude: number };
  window: number;
  says: string;
}

export interface WaveformOptions {
  envelopeOf?(path: string, options: { buckets: number }): Promise<Envelope | { code: string; message: string }>;
  spectrumOf?(path: string, options: { from: number; to: number }): Promise<Spectrum | { code: string; message: string }>;
}

/**
 * The colours, resolved at draw time.
 *
 * A canvas ignores an unparseable `fillStyle` and keeps the previous one, and a fresh context's
 * previous one is black — so `var(--x)` here paints a black box while every swatch beside it, set
 * through `style.background`, renders correctly.
 */
const VARIABLE: Record<string, string> = {
  peak: "--wave-peak",
  rms: "--wave-rms",
  // `--line-2` is defined nowhere in this stylesheet; `--line` is the name it actually uses, and
  // the difference is a centre line that never followed the theme.
  axis: "--line",
  span: "--wave-span",
};

const FALLBACK: Record<string, string> = {
  peak: "#9db8c9",
  rms: "#2f6f8f",
  axis: "rgba(0, 0, 0, 0.18)",
  span: "rgba(47, 111, 143, 0.22)",
};

function palette(host: HTMLElement): Record<string, string> {
  const style = getComputedStyle(host);
  return Object.fromEntries(Object.entries(VARIABLE).map(([name, variable]) => {
    const value = style.getPropertyValue(variable).trim();
    return [name, value === "" ? FALLBACK[name]! : value];
  }));
}

const dbfs = (amplitude: number): number => 20 * Math.log10(Math.max(amplitude, 1e-6));

/** Where a full-scale-referenced level sits in a box whose top is 0 dBFS and bottom is `floor`. */
function heightAt(amplitude: number, floor: number): number {
  const db = dbfs(amplitude);
  return Math.max(0, Math.min(1, (db - floor) / -floor));
}

interface Selection { from: number; to: number }

function drawEnvelope(
  canvas: HTMLCanvasElement,
  envelope: Envelope,
  selection: Selection | null,
  floor: number,
): void {
  const context = canvas.getContext("2d");
  if (context === null) return;
  const colours = palette(canvas);
  const box = canvas.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(box.width * scale));
  canvas.height = Math.max(1, Math.round(box.height * scale));
  context.clearRect(0, 0, canvas.width, canvas.height);

  const mid = canvas.height / 2;
  const half = mid - 1;
  const columns = envelope.buckets.length;
  const wide = canvas.width / Math.max(1, columns);

  /*
   * A decibel axis, not a linear one.
   *
   * Speech sits around -20 dBFS and a linear waveform draws it as a thin line near the centre with
   * nothing visible in it. The dB scale is what makes the quiet parts of a real recording legible
   * without scaling the recording — which is the thing that must not happen.
   */
  for (const [n, bucket] of envelope.buckets.entries()) {
    const x = n * wide;
    const w = Math.max(1, wide);
    context.fillStyle = colours["peak"]!;
    const p = heightAt(bucket.peak, floor) * half;
    context.fillRect(x, mid - p, w, p * 2);
    context.fillStyle = colours["rms"]!;
    const r = heightAt(bucket.rms, floor) * half;
    context.fillRect(x, mid - r, w, r * 2);
  }

  // The centre line, so a silent stretch reads as silence rather than as a gap in the drawing.
  context.fillStyle = colours["axis"]!;
  context.fillRect(0, mid - 0.5 * scale, canvas.width, Math.max(1, scale));

  if (selection !== null) {
    const x0 = (selection.from / envelope.duration) * canvas.width;
    const x1 = (selection.to / envelope.duration) * canvas.width;
    context.fillStyle = colours["span"]!;
    context.fillRect(Math.min(x0, x1), 0, Math.max(2, Math.abs(x1 - x0)), canvas.height);
  }
}

function drawSpectrum(canvas: HTMLCanvasElement, spectrum: Spectrum): void {
  const context = canvas.getContext("2d");
  if (context === null) return;
  const colours = palette(canvas);
  const box = canvas.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(box.width * scale));
  canvas.height = Math.max(1, Math.round(box.height * scale));
  context.clearRect(0, 0, canvas.width, canvas.height);

  const bins = spectrum.magnitudes.length;
  const wide = canvas.width / Math.max(1, bins);
  const floor = -90;
  context.fillStyle = colours["rms"]!;
  for (const [n, magnitude] of spectrum.magnitudes.entries()) {
    const h = heightAt(magnitude, floor) * canvas.height;
    context.fillRect(n * wide, canvas.height - h, Math.max(1, wide), h);
  }
}

export function mountWaveform(
  body: HTMLElement,
  options: WaveformOptions,
  _context: PanelContext,
): { subtitle(): string; destroy(): void; resize?(): void } {
  const stage = element("div", "wb-stage wave");
  body.append(stage);
  let subtitle = "nothing read yet";

  /*
   * The canvas is a control, so it is named and reachable from a keyboard.
   *
   * Dragging it is the only way to choose a span, and it had no role, no accessible name, no tab stop
   * and no key handler — so the panel's one interaction was mouse-only and silent to a screen reader.
   * The arrow keys step the span and Enter transforms it, which is the same action the drag performs.
   */
  // A reader missing, not a recording that holds nothing — the body says so and the title bar must too.
  if (options.envelopeOf === undefined) {
    stage.append(element("p", "wave-why",
      t("geoscience.thisGatewayCannotReadA") +
      t("geoscience.thatIsAReaderMissing")));
    subtitle = "no reader here";
    return { subtitle: () => subtitle, destroy: () => stage.remove() };
  }

  const FLOOR = -60;
  /*
   * What the daemon will decode in one request. Past this it answers with the first hour.
   *
   * `waveform.ts` caps a decode at 3600 seconds and returns `duration` for the span it actually read,
   * so a ninety-five minute recording came back as sixty and was headlined "59.9 min" with an axis
   * running 0 to 60. Nothing said the tail had not been read, and a drag near the right-hand edge
   * asked for a span an hour before the end of the file.
   */
  const DECODE_LIMIT = 3600;
  const path = document.createElement("input");
  path.type = "text";
  path.className = "wave-path";
  path.placeholder = t("geoscience.aRecordingOnThisMachine");
  path.setAttribute("aria-label", t("geoscience.pathToARecordingOn"));
  const run = element("button", "wave-go", t("geoscience.readIt"));
  run.setAttribute("type", "submit");
  const form = element("form", "wave-form");
  const line = element("div", "wave-row");
  line.append(path, run);
  const validation = element("p", "wave-why");
  validation.id = `${_context.instanceID}-recording-path-error`;
  validation.setAttribute("role", "alert");
  path.setAttribute("aria-required", "true");
  path.setAttribute("aria-describedby", validation.id);
  path.addEventListener("input", () => {
    validation.textContent = "";
    path.removeAttribute("aria-invalid");
  });
  form.append(label("recording"), line, validation);

  const headline = element("div", "wave-headline");
  const canvasBox = element("div", "wave-stage");
  const canvas = document.createElement("canvas");
  canvas.className = "wave-canvas";
  canvasBox.append(canvas);
  /*
   * The amplitude axis, which the doc promised and nothing drew.
   *
   * Fixed, never derived from the recording: the whole point of refusing to normalise is that two
   * recordings can be compared, and an axis that moved with the content would undo that as surely as
   * scaling the waveform would. 0 dBFS at the top and bottom edges, the floor at the centre.
   */
  const levels = element("div", "wave-levels");
  const axis = element("div", "wave-axis");
  const spectrumBox = element("div", "wave-spectrum");
  const note = element("p", "wave-note",
    t("geoscience.amplitudeOnlyNothingHereTranscribes") +
    t("geoscience.aboutAndTheVerticalScale"));
  for (const mark of ["0 dBFS", `${FLOOR}`, "0 dBFS"]) levels.append(element("span", "wave-level", mark));
  canvasBox.append(levels);
  stage.append(form, headline, canvasBox, axis, spectrumBox, note);

  let envelope: Envelope | null = null;
  let selection: Selection | null = null;
  /*
   * The path the drawn envelope came from, not the one in the box.
   *
   * The spectrum took its seconds from the drawn recording and its path from the live input, so
   * editing the box without pressing "Read it" and then dragging asked for a span of one file at an
   * offset measured in another — drawn under the first one's waveform, with its highlight.
   */
  let drawnPath: string | null = null;
  /** The span the spectrum below actually describes, so a dropped drag can put the highlight back. */
  let measured: Selection | null = null;
  /** One request at a time, so a slow reply cannot land after a later one. */
  let reading = false;
  let transforming = false;

  const times = (duration: number): void => {
    axis.replaceChildren();
    for (let n = 0; n <= 4; n += 1) {
      const at = (duration * n) / 4;
      const minutes = Math.floor(at / 60);
      axis.append(element("span", "wave-tick",
        duration >= 120 ? `${minutes}:${String(Math.floor(at % 60)).padStart(2, "0")}` : `${at.toFixed(1)} s`));
    }
  };

  const redraw = (): void => {
    // A hidden pane measures 0x0, and sizing the canvas from that loses the drawing for good.
    const box = canvas.getBoundingClientRect();
    if (envelope !== null && box.width >= 1 && box.height >= 1) {
      drawEnvelope(canvas, envelope, selection, FLOOR);
    }
  };

  /*
   * A drag over the waveform picks the span the spectrum is computed from.
   *
   * The alternative is two number boxes, and a spectrum of "somewhere around the middle" is how a
   * transform ends up run over a stretch nobody looked at.
   */
  let anchor: number | null = null;
  const secondsAt = (event: MouseEvent): number => {
    const box = canvas.getBoundingClientRect();
    const share = Math.max(0, Math.min(1, (event.clientX - box.left) / Math.max(1, box.width)));
    return share * (envelope?.duration ?? 0);
  };
  canvas.setAttribute("role", "application");
  canvas.setAttribute("tabindex", "0");
  canvas.setAttribute("aria-label",
    t("geoscience.waveformDragOrUseThe"));
  /*
   * A keyboard path to the same span the drag chooses.
   *
   * The arrows move a cursor in tenths of the recording and Enter transforms from there — the same
   * "start here" the drag means, since one transform covers one window whatever was dragged.
   */
  let keyAt = 0;
  canvas.addEventListener("keydown", (event) => {
    if (envelope === null) return;
    const step = envelope.duration / 10;
    if (event.key === "ArrowRight") keyAt = Math.min(envelope.duration, keyAt + step);
    else if (event.key === "ArrowLeft") keyAt = Math.max(0, keyAt - step);
    else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const box = canvas.getBoundingClientRect();
      const x = box.left + (keyAt / Math.max(1e-9, envelope.duration)) * box.width;
      canvas.dispatchEvent(new MouseEvent("mousedown", { clientX: x, clientY: box.top + box.height / 2, bubbles: true }));
      window.dispatchEvent(new MouseEvent("mouseup", { clientX: x, clientY: box.top + box.height / 2, bubbles: true }));
      return;
    } else return;
    event.preventDefault();
    selection = { from: keyAt, to: keyAt };
    redraw();
  });
  canvas.addEventListener("mousedown", (event) => {
    if (envelope === null) return;
    anchor = secondsAt(event);
    selection = { from: anchor, to: anchor };
    redraw();
  });
  canvas.addEventListener("mousemove", (event) => {
    if (anchor === null || envelope === null) return;
    const here = secondsAt(event);
    selection = { from: Math.min(anchor, here), to: Math.max(anchor, here) };
    redraw();
  });
  const finish = (event: MouseEvent): void => {
    if (anchor === null || envelope === null || drawnPath === null || options.spectrumOf === undefined) {
      anchor = null;
      return;
    }
    if (transforming) {
      /*
       * The highlight goes back to what was actually measured, and the reader is told why.
       *
       * `mousemove` has already painted the new span, so returning here left the picture showing a
       * stretch nothing had been computed for, above numbers describing a different one — the exact
       * mismatch the snap below exists to prevent, reached by the door marked "too busy".
       */
      anchor = null;
      selection = measured;
      redraw();
      spectrumBox.append(element("p", "wave-why",
        t("geoscience.thatDragWasDroppedThe") +
        t("geoscience.theSpanTheNumbersBelow")));
      return;
    }
    const here = secondsAt(event);
    const from = Math.min(anchor, here);
    const to = Math.max(anchor, here);
    anchor = null;
    // A click rather than a drag: take a few seconds from where they clicked instead of refusing.
    const span = to - from < 0.05 ? { from, to: Math.min(from + 5, envelope.duration) } : { from, to };
    selection = span;
    redraw();
    spectrumBox.replaceChildren(element("p", "wave-why", t("geoscience.transforming")));
    transforming = true;
    /*
     * Bound to the recording itself, not to a counter read at drag time.
     *
     * The counter this replaced was bumped when a read was *submitted* and captured when the drag
     * *ended*, so a drag begun after a new read was submitted captured the new value and the guard
     * let the old recording's spectrum through. It was then divided by the new recording's sample rate and
     * captioned at an offset into a file that may be shorter than the offset. Holding the envelope
     * object cannot drift: it is the thing on screen or it is not.
     */
    const against = envelope;
    const rate = envelope.sampleRate;
    void options.spectrumOf(drawnPath, span)
      .then((reply) => {
        // A spectrum for a recording that is no longer on screen describes nothing a reader is
        // looking at, and its window would be divided by the wrong sample rate.
        if (against !== envelope) return;
        spectrumBox.replaceChildren();
        if ("code" in reply) {
          spectrumBox.append(chip("NO SPECTRUM", "warn"), element("p", "wave-why", reply.message));
          return;
        }
        /*
         * The highlight is moved to what was actually transformed, not what was dragged.
         *
         * One transform covers one window — 4096 samples is 0.26 s at 16 kHz — and a six-minute drag
         * got an answer about its first quarter-second while the highlight covered the whole six
         * minutes. Labelling that would not have been enough: the interaction itself promised a span
         * the answer does not describe. So the selection snaps to the analysed window, a drag means
         * "start here", and the picture and the number say the same thing.
         */
        // The rate of the recording this was asked for, captured with it.
        const covered = reply.window / rate;
        selection = { from: span.from, to: span.from + covered };
        measured = selection;
        redraw();

        const sCanvas = document.createElement("canvas");
        sCanvas.className = "wave-scanvas";
        spectrumBox.append(
          element("p", "wave-span",
            t("geoscience.sFromSStrongestAt", { toFixed: covered.toFixed(2), toFixed2: span.from.toFixed(2) }) +
            t("geoscience.hzToWithinTheHz", { toFixed: reply.dominant.hertz.toFixed(1), toFixed2: reply.hertzPerBin.toFixed(1) }) +
            t("geoscience.thisWindowCanResolve")),
          sCanvas);
        // After append, so the canvas has a box to size itself from.
        drawSpectrum(sCanvas, reply);
        // Said outright whenever the drag asked for more than one window covers, because "strongest
        // at 1726 Hz" over a quarter-second reads as a statement about the whole passage otherwise.
        if (span.to - span.from > covered * 1.5) {
          spectrumBox.append(element("p", "wave-why",
            t("geoscience.youSelectedSOneTransform", { toFixed: (span.to - span.from).toFixed(1) }) +
            t("geoscience.thisDescribesTheFirstS", { toFixed: covered.toFixed(2) }) +
            t("geoscience.theHighlightHasBeenMoved")));
        }
        spectrumBox.append(element("p", "wave-why", reply.says));
      })
      .catch(() => {
        if (against !== envelope) return;
        spectrumBox.replaceChildren(errorState(t("geoscience.theSpectrumCouldNotBe"), "GET v1/audio/spectrum" /* i18n-exempt: an identifier, the same in every language */));
      })
      .finally(() => { transforming = false; });
  };
  /*
   * Released anywhere, not only over the canvas.
   *
   * Dragging past the edge of the panel — the natural gesture for "to the end" — fired no mouseup at
   * all, so `anchor` stayed set and the highlight then followed the bare cursor on every later move.
   * The listener is on `window` and is removed in `destroy`.
   */
  const onUp = (event: MouseEvent): void => { if (anchor !== null) finish(event); };
  window.addEventListener("mouseup", onUp);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const target = path.value.trim();
    if (target === "") {
      validation.textContent = t("geoscience.enterThePathToA");
      path.setAttribute("aria-invalid", "true");
      path.focus();
      return;
    }
    validation.textContent = "";
    path.removeAttribute("aria-invalid");
    if (options.envelopeOf === undefined) return;
    if (reading) {
      // Said, rather than swallowed. An unmarked "too busy" door is why the same press twice looks
      // like a panel that has stopped responding.
      headline.replaceChildren(element("p", "wave-why",
        t("geoscience.stillDecodingTheLastOne")));
      return;
    }
    reading = true;
    headline.replaceChildren(element("p", "wave-why", t("geoscience.decoding")));
    spectrumBox.replaceChildren();
    void options.envelopeOf(target, { buckets: 800 })
      .then((reply) => {
        headline.replaceChildren();
        if ("code" in reply) {
          headline.append(chip("NOT READ", "bad"), element("p", "wave-why", reply.message));
          subtitle = "not read";
          return;
        }
        envelope = reply;
        // Bound to the reply, so the spectrum can never be asked for a different file than the one
        // whose waveform is on screen.
        drawnPath = target;
        selection = null;
        // The keyboard cursor is an offset into a recording, so it means nothing once the recording
        // changes: left at 1800 s on a ten-second file the arrows appeared dead and Enter
        // transformed the very end of a file the reader had never navigated to.
        keyAt = 0;
        measured = null;
        const level = dbfs(reply.peak);
        /*
         * The level is the headline, in dBFS, with a word for what it means.
         *
         * A peak within a decibel of full scale is very likely clipped somewhere, and a recording
         * 40 dB down is one somebody will call broken when it is merely quiet. Both are invisible in
         * a drawing that has been scaled to fit.
         */
        headline.append(chip(`PEAK ${level.toFixed(1)} dBFS`,
          level > -1 ? "warn" : level < -40 ? "warn" : "good"));
        // The daemon caps at exactly the limit, so only reaching it means the decode stopped. The
        // earlier `- 1` called a 3599-second recording truncated and asserted a longer file existed.
        const capped = reply.duration >= DECODE_LIMIT;
        if (capped) {
          headline.append(chip("FIRST HOUR ONLY", "warn"));
        }
        headline.append(element("p", "wave-why",
          (capped
            ? t("geoscience.theFirstMinutesWhichIs", { toFixed: (reply.duration / 60).toFixed(1) }) +
              t("geoscience.onceTheRecordingIsLonger") +
              t("geoscience.thePartThatWas")
            : "") +
          t("geoscience.minAtHz", { toFixed: (reply.duration / 60).toFixed(1), toLocaleString: reply.sampleRate.toLocaleString("en") }) +
          (level > -1
            ? t("geoscience.withinADecibelOfFull")
            : level < -40
              ? t("geoscience.moreThan40DbBelow")
              : t("geoscience.aNormalLevel")) +
          t("geoscience.drawnOnADecibelScale", { FLOOR }) +
          t("geoscience.andTheGapBetweenThem")));
        times(reply.duration);
        redraw();
        // The same qualifier the chip carries. It read "60.0 min" beside a body saying the recording
        // is longer and the rest was not read, and the dock puts both on screen.
        subtitle = `${(reply.duration / 60).toFixed(1)} min${capped ? " (first hour only)" : ""}, ` +
          `peak ${level.toFixed(1)} dBFS`;
      })
      .catch(() => {
        headline.replaceChildren(errorState(t("geoscience.theRecordingCouldNotBe"), "GET v1/audio/envelope" /* i18n-exempt: an identifier, the same in every language */));
        subtitle = "could not be read";
      })
      .finally(() => { reading = false; });
  });

  const onResize = (): void => redraw();
  window.addEventListener("resize", onResize);

  /*
   * `resize` is what the dock calls; the window event is not enough.
   *
   * Dragging a splitter resizes the pane without any window resize, so the old bitmap was stretched
   * over the new box. Worse, a pane that shrinks below `minHeight` is hidden by the dock — the window
   * handler still ran, measured 0x0, and reset the canvas to one pixel, and nothing redrew it on the
   * way back because this handle had no `resize` for the dock to call.
   */
  return {
    subtitle: () => subtitle,
    destroy: () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("mouseup", onUp);
      stage.remove();
    },
    resize: () => redraw(),
  };
}

export const waveformPanel: PanelDefinition = {
  type: "waveform",
  get name() {
    return "Recording";
  },
  minWidth: 320,
  minHeight: 280,
  expresses: [],
  mount(body, context) {
    const options = (context.params["waveform"] ?? {}) as WaveformOptions;
    return mountWaveform(body, options, context);
  },
};
