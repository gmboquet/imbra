import { AUDIBLE, VIEWABLE, WATCHABLE } from "../agent/directory-index.js";
import { GRIDDED, POINTCLOUD, RASTER, SEISMIC, SONAR, WELLLOG } from "../agent/scientific-formats.js";
import { opticalEngine } from "../agent/optical-text.js";
import { TRANSCRIBER_ENV, nominatedTranscriber } from "../agent/transcribe.js";
import { canServeAdapters } from "../agent/serve-adapter.js";
import { findBrowser } from "../tools/web.js";
import { defaultHistorySources, renderHistory, summarizeHistory } from "../agent/harness-history.js";
import { configuratorRecord, MIN_SCORED_NOMINATIONS, scoreNominations } from "../agent/configurator.js";
import { episodesOf, evaluateToolPolicy, MIN_REPLAY_MATCHES } from "../agent/tool-policy.js";
import type { ToolCallExample } from "../agent/tool-trace.js";
import { localRuntimeBase, type ProviderConfig } from "../config.js";
import type { DelegationTrace } from "../agent/distillation.js";
import { corpusHealth } from "../agent/corpus-health.js";
import { nominate } from "../agent/curriculum.js";
import type { PairedDevice } from "../agent/pairing.js";
import { type FeedbackEntry, isSignal, summarizeFeedback } from "../agent/feedback.js";
import { standing, structuralPreferences, type StandingPreference } from "../agent/preferences.js";
import type { TrainingJob } from "../agent/training.js";
import type { Incumbent } from "../agent/training-jobs.js";
import { calibration, type Prediction } from "../agent/calibration.js";
import { auditorReadiness } from "../agent/auditor.js";

export const MASK_PREFIX_LENGTH = 5;

const BUILT_IN_VARIABLE: Record<string, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  mixle: "MIXLE_API_KEY",
  openai: "OPENAI_API_KEY",
};

export type CredentialExtension = {
  provider: string;

  default_model: string;
  variable: string;
  configured: boolean;
  masked_prefix: string | null;
  local: boolean;
};

export function credentialsExtension(providers: readonly ProviderConfig[]): CredentialExtension[] {
  return providers.map((provider) => {
    const variable = provider.apiKeyEnv ?? BUILT_IN_VARIABLE[provider.id];
    const value = (provider.apiKey ?? "").trim();
    const configured = value.length > 0 || provider.local === true;

    const hint =
      variable === undefined || value.length === 0
        ? null
        : value.length > MASK_PREFIX_LENGTH * 2
          ? `${value.slice(0, MASK_PREFIX_LENGTH)}…`
          : "…";
    return {
      provider: provider.id,
      default_model: provider.defaultModel,
      variable: variable ?? "(none)",
      configured,
      masked_prefix: hint,
      local: provider.local === true,
    };
  });
}

export type DeviceExtension = {
  device_id: string;
  label: string;
  paired_at: string;
  last_seen_at: string | null;
  revoked: boolean;
  effects: string[];
};

export function devicesExtension(devices: readonly PairedDevice[]): DeviceExtension[] {
  return devices.map((device) => ({
    device_id: device.deviceId,
    label: device.label,
    paired_at: device.pairedAt,
    last_seen_at: device.lastSeenAt ?? null,
    revoked: device.revokedAt !== undefined,
    effects: [...device.authority.allowed_effects],
  }));
}

export type CorpusExtension = {

  calls?: { total: number; succeeded: number; failed: number; tasks: number };
  total: number;
  verified: number;

  unverified: number;
  unlabelled: number;

  diagnosis: string;
};

export function corpusExtension(
  traces: readonly DelegationTrace[],

  calls: readonly { succeeded?: boolean; task?: string }[] = [],
): CorpusExtension {
  const health = corpusHealth(traces);
  const worked = calls.filter((c) => c.succeeded === true).length;
  const tasks = new Set(calls.map((c) => c.task ?? "")).size;
  return {
    total: traces.length,
    verified: health.verified,
    unverified: health.labelled - health.verified,

    unlabelled: traces.length - health.labelled,
    diagnosis: health.diagnosis,
    calls: {
      total: calls.length,
      succeeded: worked,
      failed: calls.length - worked,
      tasks,
    },
  };
}

export type LocalModelExtension = {
  name: string;
  size_bytes: number;

  capabilities: string[];

  can_answer: boolean;

  context_window?: number;

  narrates_calls?: { at: string; runs: number };
};

const capabilities = new Map<string, { capabilities: string[]; contextWindow?: number }>();

export function forgetLocalModel(name: string): void {
  capabilities.delete(name);
}

export function contextWindowFrom(shown: { parameters?: unknown; model_info?: unknown }): number | undefined {
  const parameters = typeof shown.parameters === "string" ? shown.parameters : "";
  const declared = /(?:^|\n)\s*num_ctx\s+(\d+)/.exec(parameters);
  if (declared) {
    const value = Number(declared[1]);
    if (Number.isFinite(value) && value > 0) return value;
  }
  const info = shown.model_info && typeof shown.model_info === "object" ? (shown.model_info as Record<string, unknown>) : {};
  for (const [key, value] of Object.entries(info)) {
    if (/\.context_length$/.test(key) && typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  }
  return undefined;
}

async function capabilitiesOf(name: string, baseUrl: string, fetchFn: typeof fetch): Promise<{ capabilities: string[]; contextWindow?: number }> {
  const held = capabilities.get(name);
  if (held !== undefined) return held;
  try {
    const response = await fetchFn(`${baseUrl.replace(/\/$/, "")}/api/show`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: name }),
      signal: AbortSignal.timeout(1_500),
    });
    if (!response.ok) return { capabilities: [] };
    const body = (await response.json()) as { capabilities?: unknown; parameters?: unknown; model_info?: unknown };
    const listed = Array.isArray(body.capabilities) ? body.capabilities.map(String) : [];
    const contextWindow = contextWindowFrom(body);
    const known = { capabilities: listed, ...(contextWindow !== undefined ? { contextWindow } : {}) };
    capabilities.set(name, known);
    return known;
  } catch {

    return { capabilities: [] };
  }
}

export async function localModelsExtension(
  baseUrl = localRuntimeBase(),
  fetchFn: typeof fetch = fetch,
): Promise<LocalModelExtension[]> {
  try {

    const response = await fetchFn(`${baseUrl.replace(/\/$/, "")}/api/tags`, {
      signal: AbortSignal.timeout(1_500),
    });
    if (!response.ok) return [];
    const body = (await response.json()) as { models?: Array<{ name?: unknown; size?: unknown }> };
    const models = (body.models ?? []).flatMap((m) =>
      typeof m.name === "string" && typeof m.size === "number"
        ? [{ name: m.name, size_bytes: m.size }]
        : [],
    );

    return await Promise.all(
      models.map(async (m) => {
        const shown = await capabilitiesOf(m.name, baseUrl, fetchFn);
        const capable = shown.capabilities;
        return {
          ...m,
          capabilities: capable,

          can_answer: capable.length === 0 || capable.includes("tools"),
          ...(shown.contextWindow !== undefined ? { context_window: shown.contextWindow } : {}),
        };
      }),
    );
  } catch {

    return [];
  }
}

export type NominationExtension = {
  persona: string;
  model_class: string;
  labelled: number;
  verified_rate: number;
  because: string;
  corpus_digest: string;
};

export function nominationsExtension(traces: readonly DelegationTrace[]): NominationExtension[] {
  return nominate([...traces]).nominations.map((n) => ({
    persona: n.cohort.persona,
    model_class: n.cohort.modelClass,
    labelled: n.evidence.labelled,
    verified_rate: Number((n.evidence.verifiedRate ?? 0).toFixed(3)),
    because: n.because,
    corpus_digest: n.corpusDigest,
  }));
}

export type LearningExtension = {

  observed: {
    total: number;
    approval_denials: number;
    interruptions: number;
    reasks: number;
    contested_tools: Array<{ tool: string; denials: number }>;
  };

  preferences: Array<{
    key: string;
    subject_kind: StandingPreference["subject"]["kind"];
    subject_name: string;
    stance: StandingPreference["stance"];
    statement: string;
    confidence: StandingPreference["confidence"];
    source_kind: string;
    occurrences: number;
    last_at: string;
  }>;

  withdrawn: number;
};

export function learningExtension(entries: readonly FeedbackEntry[]): LearningExtension {
  const signals = entries.filter(isSignal);
  const withdrawn = entries.flatMap((e) => (e.kind === "withdrawn" ? [e.preference] : []));
  const summary = summarizeFeedback(signals);
  return {
    observed: {
      total: summary.total,
      approval_denials: summary.approvalDenials,
      interruptions: summary.interruptions,
      reasks: summary.reasks,
      contested_tools: summary.contestedTools,
    },
    preferences: standing(structuralPreferences(signals), withdrawn).map((p) => ({
      key: p.key,
      subject_kind: p.subject.kind,
      subject_name: p.subject.name,
      stance: p.stance,
      statement: p.statement,
      confidence: p.confidence,
      source_kind: p.source.kind,
      occurrences: p.occurrences,
      last_at: p.lastAt,
    })),
    withdrawn: new Set(withdrawn).size,
  };
}

export type TrainingJobRow = {
  job_id: string;
  recipe_id: string;
  status: TrainingJob["status"];
  target: TrainingJob["target"];
  estimated_cost: number | null;
  metric: number | null;
  metric_name: string | null;

  held_out: number | null;
  incumbent_metric: number | null;

  promoted: boolean | null;
  decision_reason: string | null;
  started_at: string | null;
  ended_at: string | null;
  error: string | null;
};

export function trainingJobsExtension(
  jobs: readonly TrainingJob[],
  incumbents: readonly Incumbent[],
): TrainingJobRow[] {
  void incumbents;
  return [...jobs]

    .sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""))
    .map((job) => ({
      job_id: job.id,
      recipe_id: job.recipe.id,
      status: job.status,
      target: job.target,
      estimated_cost: job.costEstimate?.amount ?? null,
      metric: job.evaluation?.value ?? null,
      metric_name: job.evaluation?.metric ?? null,
      held_out: job.evaluation?.n ?? null,

      incumbent_metric: job.decision?.comparedTo?.value ?? null,
      promoted: job.decision?.promote ?? null,
      decision_reason: job.decision?.reason ?? null,
      started_at: job.startedAt ?? null,
      ended_at: job.endedAt ?? null,
      error: job.error ?? null,
    }));
}

export type ServingRow = {
  specialist: string;
  adapter: string | null;
  base: string;
  metric: number;
  metric_name: string;
  held_out: number;
  promoted_at: string;
  recipe_id: string;

  can_roll_back: boolean;

  answering: boolean;
};

const CONSULTED = new Set(["tool-call-formatter", "tool-call-reasoner"]);

export function servingExtension(
  incumbents: readonly Incumbent[],
  canServe = canServeAdapters(),
): ServingRow[] {
  return incumbents.map((row) => ({
    specialist: row.specialist,
    adapter: row.adapter,
    base: row.base,
    metric: row.evaluation.value,
    metric_name: row.evaluation.metric,
    held_out: row.evaluation.n,
    promoted_at: row.promotedAt,
    recipe_id: row.recipeId,

    can_roll_back: true,

    answering: row.adapter !== null && canServe && CONSULTED.has(row.specialist),
  }));
}

export type CalibrationExtension = {
  n: number;
  ece: number | null;
  brier: number | null;
  verdict: string;
  bins: Array<{ from: number; to: number; n: number; predicted: number; observed: number }>;
};

export function calibrationExtension(
  traces: readonly DelegationTrace[],
  judgements: readonly Prediction[] = [],
): CalibrationExtension {
  const measured = calibration(traces, judgements);
  return {
    n: measured.n,
    ece: measured.ece,
    brier: measured.brier,
    verdict: measured.verdict,
    bins: measured.bins.map((b) => ({ from: b.from, to: b.to, n: b.n, predicted: b.predicted, observed: b.observed })),
  };
}

export type AuditorExtension = {
  cases: number;
  agreement: number | null;
  failure_recall: number | null;
  ready: boolean;
  verdict: string;
};

export async function auditorExtension(traces: readonly DelegationTrace[]): Promise<AuditorExtension> {
  const readiness = await auditorReadiness(traces);
  return {
    cases: readiness.cases,
    agreement: readiness.baseline.agreement,
    failure_recall: readiness.baseline.failureRecall,
    ready: readiness.acceptance.accept,
    verdict: readiness.verdict,
  };
}

export function toolPolicyExtension(calls: readonly ToolCallExample[]): ToolPolicyExtension | null {
  const episodes = episodesOf(calls);
  if (episodes.length === 0) return null;
  const evaluation = evaluateToolPolicy(episodes);
  return {
    episodes: episodes.length,
    trained: evaluation.trained,
    held_out: evaluation.heldOut,
    matched: evaluation.estimate.matched,
    matches_needed: MIN_REPLAY_MATCHES,
    coverage: Number(evaluation.estimate.coverage.toFixed(3)),

    value: evaluation.estimate.value,
    logged: evaluation.estimate.logged,

    replay_verdict: evaluation.estimate.verdict,

    weighted: {
      value: evaluation.weighted.value,
      logged: evaluation.weighted.logged,
      agreement: evaluation.weighted.agreement,
      episodes: evaluation.weighted.n,
      verdict: evaluation.weighted.verdict,
    },

    headroom: {
      failures: evaluation.headroom.failures,
      repeated: evaluation.headroom.repeated,
      diverged: evaluation.headroom.diverged,
      available: evaluation.headroom.available,
      verdict: evaluation.headroom.verdict,
    },
    may_route: evaluation.verdict.ok,
    verdict: evaluation.verdict.because,

    ...(evaluation.estimate.verdict !== evaluation.verdict.because
      ? { caveat: evaluation.estimate.verdict }
      : {}),
  };
}

export type ToolPolicyExtension = {
  episodes: number;
  trained: number;
  held_out: number;
  matched: number;
  matches_needed: number;

  replay_verdict: string;
  coverage: number;
  value: number | null;
  logged: number | null;
  weighted: {
    value: number | null;
    logged: number | null;
    agreement: number;
    episodes: number;
    verdict: string;
  };
  may_route: boolean;

  headroom: {
    failures: number;
    repeated: number;
    diverged: number;
    available: number;
    verdict: string;
  };
  verdict: string;

  caveat?: string;
};

export function configuratorExtension(
  traces: readonly DelegationTrace[],
  jobs: readonly TrainingJob[],
): ConfiguratorExtension | null {
  const nominations = nominate([...traces]).nominations;
  if (nominations.length === 0) return null;
  const scored = scoreNominations(nominations, jobs);
  const record = configuratorRecord(scored);
  return {
    proposed: nominations.length,
    acted: record.acted,
    promoted: record.promoted,
    pending: record.pending,

    accuracy: record.accuracy,
    needed: MIN_SCORED_NOMINATIONS,
    verdict: record.verdict,
    outcomes: scored
      .filter((s) => s.outcome)
      .map((s) => ({
        persona: s.persona,
        model_class: s.modelClass,
        promoted: s.outcome?.promoted ?? false,
        reason: s.outcome?.reason ?? "",
      })),
  };
}

export type ConfiguratorExtension = {

  proposed: number;

  acted: number;
  promoted: number;

  pending: number;

  accuracy: number | null;
  needed: number;
  verdict: string;
  outcomes: Array<{ persona: string; model_class: string; promoted: boolean; reason: string }>;
};

export async function historyExtension(
  taken?: { exchanges: number; reasoning: number },
): Promise<HistoryExtension[]> {
  const out: HistoryExtension[] = [];
  for (const source of defaultHistorySources()) {
    const summary = await summarizeHistory(source).catch(() => null);
    if (!summary || summary.sessions === 0) continue;
    out.push({
      harness: source.harness,
      root: source.root,
      sessions: summary.sessions,
      bytes: summary.bytes,
      largest_bytes: summary.largestBytes,
      newest: summary.newest,
      oldest: summary.oldest,
      ...(taken ? { imported: taken.exchanges, reasoning: taken.reasoning } : {}),
      summary: renderHistory(summary, source) + importedLine(taken),
    });
  }
  return out;
}

export function importedLine(taken?: { exchanges: number; reasoning: number }): string {
  if (!taken || taken.exchanges === 0) {
    return " Nothing has been read into the store from it yet.";
  }
  const reasoning = taken.reasoning === 0
    ? " No reasoning among them, which is what a transcript from a model that does not think aloud looks like."
    : ` ${taken.reasoning.toLocaleString("en")} of those are what was worked out before answering, kept apart from the answers.`;
  return ` ${taken.exchanges.toLocaleString("en")} passage(s) read into the store.${reasoning}`;
}

export type HistoryExtension = {
  harness: string;
  root: string;
  sessions: number;
  bytes: number;
  largest_bytes: number;
  newest: string | null;
  oldest: string | null;

  imported?: number;

  reasoning?: number;
  summary: string;
};

export type ModalityExtension = {

  modality: string;

  execution_verified?: false;
  format_support?: Array<{ format: string; variant: string | null;
    levels: Array<"recognized" | "metadata_only" | "decoded" | "ocr" | "described">;
    available: boolean; limitation: string | null }>;

  reading: string;

  formats: string[];

  by: string;

  available: boolean;

  missing: string | null;

  nominateWith?: string;

  missing_from?: "machine" | "workspace";
};

const sorted = (formats: Iterable<string>): string[] => [...formats].sort();

const PROBE_LIFE = 60_000;
let probed: { at: number; engine: { engine: string; languages: string[] } | null; ffmpeg: boolean } | null = null;

async function installedTools(
  askOptical: () => Promise<{ engine: string; languages: string[] } | null>,
  askFfmpeg: () => Promise<boolean>,
): Promise<{ engine: { engine: string; languages: string[] } | null; ffmpeg: boolean }> {
  if (probed && Date.now() - probed.at < PROBE_LIFE) return { engine: probed.engine, ffmpeg: probed.ffmpeg };
  const engine = await askOptical().catch(() => null);
  const ffmpeg = await askFfmpeg().catch(() => false);
  probed = { at: Date.now(), engine, ffmpeg };
  return { engine, ffmpeg };
}

export function forgetInstalledTools(): void {
  probed = null;
}

function browserName(path: string): string {
  if (/Google Chrome for Testing/.test(path)) return "a bundled Chromium (Chrome for Testing)";
  if (/Google Chrome/.test(path)) return "Google Chrome";
  if (/Chromium/i.test(path)) return "Chromium";
  if (/Edge/i.test(path)) return "Microsoft Edge";
  if (/Brave/i.test(path)) return "Brave";
  return path;
}

export async function modalitiesExtension(
  probe: {
    opticalEngine?: () => Promise<{ engine: string; languages: string[] } | null>;
    hasFfmpeg?: () => Promise<boolean>;

    models?: () => Promise<LocalModelExtension[]>;
    transcriber?: () => string | null;

    vision?: { by: string | null; missing: string | null };

    ground?: () => Promise<{ available: boolean; by: string; missing: string | null }>;

    fresh?: boolean;
  } = {},
): Promise<ModalityExtension[]> {
  if (probe.fresh) forgetInstalledTools();

  const browser = findBrowser();
  const { engine, ffmpeg: hasFfmpegNow } = await installedTools(
    probe.opticalEngine ?? (() => opticalEngine()),
    probe.hasFfmpeg ?? defaultFfmpeg,
  );
  const models = await (probe.models ?? (() => localModelsExtension()))().catch(() => [] as LocalModelExtension[]);
  const canSee = models.filter((m) => m.capabilities.length === 0 || m.capabilities.includes("vision"));
  const canEmbed = models.filter((m) => m.capabilities.includes("embedding"));
  const ffmpeg = hasFfmpegNow;
  const transcriber = (probe.transcriber ?? (() => nominatedTranscriber()))();

  const seeing = probe.vision ? probe.vision.by : canSee[0]?.name ?? null;

  const bound = probe.ground
    ? await probe.ground().catch(() => null)
    : null;
  const bindable = bound !== null ? bound.available : false;

  const rows: ModalityExtension[] = [
    {

      modality: "The web",
      reading:
        browser === null
          ? "Nothing here can open a page."
          : "Opened in a browser on this machine and read as text, with the URL and the moment it was fetched.",
      formats: ["https", "http"],
      by: browser === null ? "nothing on this machine" : browserName(browser),
      available: browser !== null,
      missing:
        browser === null
          ? "Install Google Chrome, Chromium, Edge or Brave to read pages from the web, or set IMBRA_GATEWAY_BROWSER to one."
          : null,
    },
    {
      modality: "Documents and code",
      reading: "Decoded to text and split into passages, exactly as written.",
      formats: [".docx", ".pptx", ".xlsx", ".pdf", ".md", ".rst", ".txt", "and source files"],
      by: "built in",
      available: true,
      missing: null,
    },
    {
      modality: "Pictures",
      reading: engine
        ? "The words in them are recognised; what is in them is described when a model can see."
        : "Described by a vision model. The words in them are not read.",
      formats: sorted(VIEWABLE),
      by: [engine?.engine, seeing].filter(Boolean).join(" and ") || "nothing on this machine",
      available: engine !== null || seeing !== null,
      missing:
        engine === null && seeing === null
          ? probe.vision?.missing ?? "Install tesseract to read the words, or pull a vision model to describe the picture."
          : engine === null
            ? "Install tesseract to read the words in them as well as describe them."
            : seeing === null
              ? probe.vision?.missing ?? "Pull a vision model to describe what is in them as well as read their words."
              : null,
    },
    {
      modality: "Recordings",
      reading: "Sampled and described frame by frame, with the time each moment happened.",
      formats: sorted(WATCHABLE),
      by: seeing && ffmpeg ? `ffmpeg and ${seeing}` : "nothing on this machine",
      available: Boolean(seeing && ffmpeg),
      missing: !ffmpeg
        ? "Install ffmpeg to sample frames out of a video."
        : !seeing
          ? probe.vision?.missing ?? "Pull a vision model to describe the frames."
          : null,
    },
    {
      modality: "Audio",

      reading: transcriber

        ? "Transcribed to words, and stored as described rather than decoded: a transcript is what a model believed it heard. "
          + "Where the transcriber says how sure it was, the words it was least sure of are marked."
        : "No transcriber is nominated, so nothing turns a recording into words and recordings are "
          + "recorded as unread rather than skipped. The samples are readable: amplitude over time and "
          + "the frequencies in a span, which need no model and reveal no speech.",
      formats: sorted(AUDIBLE),
      by: transcriber ?? "nothing on this machine",
      available: transcriber !== null,

      nominateWith: TRANSCRIBER_ENV,

      missing: transcriber
        ? null
        : `No transcriber is nominated. Set ${TRANSCRIBER_ENV} to an executable that takes an audio ` +
          `file and writes a transcript to stdout. There is one in this repository at ` +
          `tools/transcribe/transcribe.py, which uses whichever speech model is already installed — ` +
          `mlx-whisper, faster-whisper, openai-whisper or a whisper.cpp binary — and installs nothing ` +
          `itself. Any other program honouring that contract does as well. Until then recordings are ` +
          `listed as unheard, never as read.`,
    },
    {
      modality: "Seismic",
      reading: "The survey's own header: trace count, sample interval, record length, format.",
      formats: sorted(SEISMIC),
      by: "built in",
      available: true,
      missing: null,
    },

    {
      modality: "Sonar",
      reading:
        "The line's own header: which sonar recorded it, how many sonar and bathymetry channels, and " +
        "whether it navigated in degrees or metres. Sub-bottom profiler lines arrive as SEG-Y and are " +
        "read as seismic.",
      formats: sorted(SONAR),
      by: "built in",
      available: true,
      missing: null,
    },
    {
      modality: "Remote sensing and SAR",
      reading:
        "Extent, resolution, band count and coordinate system, converted to longitude and latitude. " +
        "A NITF scene is read for its image category, size, pixel type and ground corners, which is " +
        "what says a scene is SAR and whether it is complex-valued. Labels on a map sheet are " +
        "recognised and digitised. A satellite embedding tile can be read at a coordinate.",
      formats: sorted(RASTER),
      by: engine ? `built in, with ${engine.engine} for map labels` : "built in",
      available: true,
      missing: engine === null ? "Install tesseract to digitise the labels on a map sheet." : null,
    },
    {
      modality: "Weather and ocean grids",
      reading: "Which centre produced the run, when it started, and — for GRIB — the first message's " +

        "parameter, level and grid. NetCDF-4 is named from its signature; nothing inside it is read.",
      formats: sorted(GRIDDED),
      by: "built in",
      available: true,
      missing: null,
    },
    {

      modality: "Well logs",
      reading:
        "Curves against depth, with the file's own null read as \"not recorded here\" rather than as a " +
        "measurement. Nothing interprets them: no lithology, no picks, no corrections.",
      formats: sorted(WELLLOG),
      by: "built in",
      available: true,

      missing: "Wrapped logs (WRAP=YES) and LAS 3 are recognised and left unread rather than parsed under 2.0 rules.",
    },
    {
      modality: "Lidar point clouds",
      reading: "Point count, format and the extent the survey covers.",
      formats: sorted(POINTCLOUD),
      by: "built in",
      available: true,
      missing: null,
    },
    {

      modality: "Ground, bound to words without describing it",
      reading:
        "A map fitted between a measurement's own space and the text space, from pairs this workspace " +
        "observed — so a question in words can rank patches of earth, and a patch of earth can rank " +
        "passages, with neither encoder knowing the other exists. Refused unless it beats chance on " +
        "pairs it never saw.",
      formats: ["satellite embedding tiles, with a readable map sheet over the same ground"],
      by: bound
        ? bound.available
          ? `${canEmbed[0]?.name ?? "an embedding model"}, with ${bound.by}`
          : bound.by
        : canEmbed.length > 0
          ? "nothing fitted here yet"
          : "nothing on this machine",
      available: bindable,

      ...(bindable ? {} : { missing_from: canEmbed.length > 0 ? ("workspace" as const) : ("machine" as const) }),
      missing: bound
        ? bound.missing
        : canEmbed.length > 0
          ? "Nothing has been fitted here. Pairs come from a georeferenced sheet whose place names can " +
            "be read, over ground a measurement tile covers: one pair per name."
          : "Pull an embedding model. Pairs then come from a georeferenced sheet whose place names can " +
            "be read: one pair per name, and about forty before a map is worth fitting.",
    },
    {
      modality: "Meaning, across all of them",
      reading:
        "Every passage — decoded, recognised or described — is embedded in one space, so a question " +
        "finds a paragraph, a scan and a photograph together.",
      formats: ["every kind above"],
      by: canEmbed[0]?.name ?? "nothing on this machine",
      available: canEmbed.length > 0,
      missing:
        canEmbed.length === 0
          ? "Pull an embedding model to search by meaning as well as by word."
          : null,
    },
  ];
  return rows.map(row => ({ ...row, execution_verified: false as const,
    format_support: row.formats.flatMap(format => {
      const entry = (levels: NonNullable<ModalityExtension["format_support"]>[number]["levels"],
        variant: string | null = null, available = row.available, limitation = row.missing) =>
        ({ format, variant, levels, available, limitation });
      if (row.modality === "Weather and ocean grids") {
        return [".nc", ".nc4", ".cdf"].includes(format)
          ? [entry(["recognized", "metadata_only"], "NetCDF classic", true, "Header dimensions and variable metadata; array values are not decoded."),
             entry(["recognized"], "NetCDF-4 / HDF5", true, "Signature and limited header markers only; scientific arrays are not decoded.")]
          : [entry(["recognized", "metadata_only"], "GRIB", true, "First-message metadata only; coded grid values are not decoded.")];
      }
      if (row.modality === "Well logs") return [
        entry(["recognized", "decoded"], "Unwrapped LAS 2", true, "Depth/curve samples only; no geological interpretation."),
        entry(["recognized"], "Wrapped LAS or LAS 3", false, "Recognized and refused by the decoder.")];
      if (["Seismic", "Sonar", "Lidar point clouds", "Remote sensing and SAR"].includes(row.modality))
        return [entry(["recognized", "metadata_only"], null, row.available, "The file indexer reads headers/extent. This does not establish full sample, pixel or point decoding.")];
      if (row.modality === "Pictures") return [entry([
        "recognized", ...(engine ? ["ocr" as const] : []), ...(seeing ? ["described" as const] : []),
      ])];
      if (row.modality === "Recordings") return [entry(row.available ? ["recognized", "described"] : ["recognized"], "Sampled video frames")];
      if (row.modality === "Documents and code" || row.modality === "The web")
        return [entry(["recognized", "decoded"], format === ".pdf" ? "Available text layer" : null,
          row.available, format === ".pdf" ? "Image-only pages require a separate OCR reader." : row.missing)];

      return [entry(["recognized"], null, row.available, row.missing ?? row.reading)];
    }),
  }));
}

async function defaultFfmpeg(): Promise<boolean> {
  try {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    await promisify(execFile)("ffmpeg", ["-version"], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

export type DefaultBindingExtension = {
  provider: string;
  model: string;

  usable: boolean;

  because: string | null;
};

export function defaultBindingExtension(config: {
  defaultProvider: string;
  providers: readonly ProviderConfig[];
}): DefaultBindingExtension | null {
  const found = config.providers.find((p) => p.id === config.defaultProvider);
  if (!found) {
    return {
      provider: config.defaultProvider,
      model: "",
      usable: false,
      because:
        `"${config.defaultProvider}" is not configured. Configured: ` +
        `${config.providers.map((p) => p.id).join(", ") || "none"}.`,
    };
  }

  const missingKey = Boolean(found.apiKeyEnv) && !(found.apiKey ?? "").trim() && found.local !== true;
  return {
    provider: found.id,
    model: found.defaultModel ?? "",
    usable: !missingKey,
    because: missingKey
      ? `${found.id} takes its API key from ${found.apiKeyEnv}, which is unset or empty. Pick a local model, or export ${found.apiKeyEnv}.`
      : null,
  };
}
