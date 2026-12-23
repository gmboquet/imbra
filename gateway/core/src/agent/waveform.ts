import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Citation } from "./locator.js";

const run = promisify(execFile);

export class WaveformError extends Error {}

const MAX_SECONDS = 3600;
const SAMPLE_RATE = 16_000;

export interface Envelope {

  buckets: { peak: number; rms: number }[];

  secondsPerBucket: number;
  duration: number;
  sampleRate: number;

  peak: number;
  says: string;
}

async function decodePcm(path: string, from: number, to: number): Promise<Int16Array> {
  const span = to - from;
  if (!(span > 0)) throw new WaveformError(`${path}: a span of ${span} seconds holds no audio.`);
  if (span > MAX_SECONDS) {
    throw new WaveformError(
      `${path}: ${span.toFixed(0)} seconds is more than the ${MAX_SECONDS} this decodes at once. ` +
      "Ask for a span.",
    );
  }
  let stdout: Buffer;
  try {
    ({ stdout } = await run("ffmpeg", [
      "-v", "error",
      "-ss", String(from),
      "-t", String(span),
      "-i", path,

      "-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "s16le", "-acodec", "pcm_s16le", "-",
    ], { encoding: "buffer", maxBuffer: MAX_SECONDS * SAMPLE_RATE * 2 + 1024 }));
  } catch (error) {
    const said = error instanceof Error && "stderr" in error
      ? String((error as { stderr: Buffer | string }).stderr).trim().split("\n").at(-1) ?? ""
      : error instanceof Error ? error.message : "";
    throw new WaveformError(`${path} could not be decoded: ${said || "ffmpeg refused it"}.`);
  }
  if (stdout.length < 2) throw new WaveformError(`${path}: nothing decoded from ${from}s to ${to}s.`);

  const usable = stdout.length - (stdout.length % 2);
  return new Int16Array(stdout.buffer, stdout.byteOffset, usable / 2);
}

export async function envelopeOf(
  path: string,
  options: { buckets?: number; from?: number; to?: number } = {},
): Promise<Envelope> {
  const from = options.from ?? 0;
  const to = options.to ?? MAX_SECONDS;
  const samples = await decodePcm(path, from, to);
  const buckets = Math.max(1, Math.min(options.buckets ?? 800, samples.length));
  const per = samples.length / buckets;

  const out: { peak: number; rms: number }[] = [];
  let loudest = 0;
  for (let b = 0; b < buckets; b += 1) {
    const start = Math.floor(b * per);
    const end = Math.max(start + 1, Math.floor((b + 1) * per));
    let peak = 0;
    let sum = 0;
    for (let i = start; i < end && i < samples.length; i += 1) {

      const v = Math.abs(samples[i]!) / 32768;
      if (v > peak) peak = v;
      sum += v * v;
    }
    if (peak > loudest) loudest = peak;
    out.push({ peak, rms: Math.sqrt(sum / Math.max(1, end - start)) });
  }

  const duration = samples.length / SAMPLE_RATE;
  return {
    buckets: out,
    secondsPerBucket: duration / buckets,
    duration,
    sampleRate: SAMPLE_RATE,
    peak: loudest,
    says:
      `${duration.toFixed(1)} s decoded to ${buckets} buckets of ${(duration / buckets * 1000).toFixed(0)} ms. ` +
      `Loudest sample ${(20 * Math.log10(Math.max(loudest, 1e-6))).toFixed(1)} dBFS. ` +
      "Peak and RMS are both given because a viewer showing one misleads about the other, and nothing " +
      "was normalised: a quiet recording reads as quiet.",
  };
}

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len;
    const wRe = Math.cos(angle);
    const wIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let curRe = 1;
      let curIm = 0;
      for (let k = 0; k < len / 2; k += 1) {
        const aRe = re[i + k]!;
        const aIm = im[i + k]!;
        const bRe = re[i + k + len / 2]! * curRe - im[i + k + len / 2]! * curIm;
        const bIm = re[i + k + len / 2]! * curIm + im[i + k + len / 2]! * curRe;
        re[i + k] = aRe + bRe;
        im[i + k] = aIm + bIm;
        re[i + k + len / 2] = aRe - bRe;
        im[i + k + len / 2] = aIm - bIm;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }
}

export interface Spectrum {

  magnitudes: number[];

  hertzPerBin: number;

  dominant: { hertz: number; magnitude: number };
  window: number;
  says: string;
}

export async function spectrumOf(
  path: string,
  options: { from?: number; to?: number; window?: number } = {},
): Promise<Spectrum> {
  const from = options.from ?? 0;
  const to = options.to ?? Math.min(from + 5, MAX_SECONDS);
  const samples = await decodePcm(path, from, to);

  const wanted = options.window ?? 4096;
  let window = 1;
  while (window * 2 <= Math.min(wanted, samples.length)) window *= 2;
  if (window < 2) throw new WaveformError(`${path}: ${samples.length} samples is too few for a spectrum.`);

  const re = new Float64Array(window);
  const im = new Float64Array(window);
  for (let i = 0; i < window; i += 1) {
    const hann = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (window - 1)));
    re[i] = (samples[i]! / 32768) * hann;
  }
  fft(re, im);

  const half = window / 2;
  const magnitudes: number[] = [];
  let bestBin = 0;
  let best = -1;
  for (let bin = 0; bin < half; bin += 1) {
    const magnitude = Math.hypot(re[bin]!, im[bin]!) / half;
    magnitudes.push(magnitude);

    if (bin > 0 && magnitude > best) { best = magnitude; bestBin = bin; }
  }
  const hertzPerBin = SAMPLE_RATE / window;
  return {
    magnitudes,
    hertzPerBin,
    dominant: { hertz: bestBin * hertzPerBin, magnitude: best },
    window,
    says:
      `${window} samples from ${from.toFixed(2)} s, Hann-windowed, giving ${half} bins of ` +
      `${hertzPerBin.toFixed(1)} Hz up to ${(SAMPLE_RATE / 2).toLocaleString("en")} Hz. ` +
      `Strongest at ${(bestBin * hertzPerBin).toFixed(1)} Hz. ` +
      "Windowed because a rectangular window smears a pure tone across every bin, which reads as " +
      "broadband content that is not there.",
  };
}

export function citeSpan(path: string, fromSeconds: number, toSeconds: number): Citation | null {
  if (!(toSeconds > fromSeconds) || fromSeconds < 0) return null;
  return {
    source: path,
    locator: { kind: "time_span", fromMs: Math.round(fromSeconds * 1000), toMs: Math.round(toSeconds * 1000) },
    through: [],
  };
}
