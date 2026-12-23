import { WorkerRoster, workersFromEvents, type WorkerRecord } from "./worker-roster.js";
import { CodeProjects, publicTeamProvider, readTeamExecution, type TeamExecution } from "./code-projects.js";
import type { GitProject } from "../execution/git-project.js";
import { admitExecution, executionCatalog, type ExecutionSelection } from "../execution/profiles.js";
import { createGenerateImageTool, IMAGE_FOLLOWUP_INSTRUCTIONS } from "./image-generation-tool.js";
import { compileConversationContext, conversationRecallQuery, readConversationRuns, type ConversationContext } from "./conversation-context.js";
import { createReadEarlierTurnTool, READ_EARLIER_TURN } from "./earlier-turn-tool.js";
import { approxTokens as packetTokens, assembledBudget, DEFAULT_PREAMBLE_TOKENS, fitPassages } from "./context-budget.js";
import { collectResearchEvidence, highlightResearchEvidence, renderResearchEvidence, reviewEvidenceAnswer, type ResearchEvidence } from "../agent/research-evidence.js";
import { imageQuestionPrompt, readImageEvidence, opticalEvidenceText, imageReadingConflicts, EVIDENCE_INTERPRETATION_POLICY, scientificEvidenceReview } from "../agent/image-evidence.js";
import { ApprovalUnansweredError } from "../tools/types.js";
import { configuredInstructionSections } from "../agent/managed-access.js";
import { TeamSkillsStore, TeamSkillsError, type RunConfiguration } from "./team-skills-store.js";
import { ConnectionService, type AdmittedModelConnection } from "../connections/service.js";
import { projectModelCatalog, type ModelCatalogDocument } from "../connections/model-catalog.js";
import { registeredModelInventory } from "../connections/registered-models.js";
import { admitModelTargets, readModelTargets, type AdmittedModelTarget } from "../connections/model-targets.js";
import { describeWithLegacyProvider, type LegacyImageBinding } from "../connections/legacy-vision.js";
import { safeProviderIdentity } from "../connections/provider.js";
import { ConnectionError } from "../connections/types.js";
import { modelResponses, modelResponsesStatus, restoredModelResponses, type ModelResponses } from "./model-responses.js";
import { describeWithConnection } from "../connections/vision.js";
import { previewResource as readResourcePreview, ResourcePreviewError, type ResourcePreview } from "./resource-preview.js";
import { adapterFor, listAdapters, runAdapter, type FormatAdapter } from "./format-adapters.js";
import { adapterIdFor, digestOfScript, installAdapter, prepareTeaching, readProposals, writeProposal, type TeachProposal } from "./format-teaching.js";
import { ArtifactGroups, ArtifactGroupError, type ArtifactGroupReceipt } from "./artifact-groups.js";
import { homedir, tmpdir } from "node:os";
import { configuredVisionReader, configuredVisionCapability, readerSpec } from "./vision-reader.js";
import { attachmentScope } from "./attachment-scope.js";
import { analyzeSeismic, inspectSeismic, seismicAttachments, seismicFile, seismicKinds } from "./seismic-analysis.js";
import { recordSeismicKnowledge } from "./seismic-knowledge.js";
import { observeWithMixle } from "../agent/mixle-substrate.js";

import { AsyncLocalStorage } from "node:async_hooks";
import { randomInt, randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { appendFile, mkdir, mkdtemp, open, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { statSync } from "node:fs";
import { basename, dirname, join, extname, isAbsolute, relative } from "node:path";
import { globalConfigPath, loadConfig, removeProvider, writeModelClasses, writeProvider, writeReaders, writeRoutingTrials } from "../config.js";
import { createWorkspaceTools, type ModelClassName, type WorkspaceSettings, type WorkspaceToolHost } from "./workspace-tools.js";
import type { AgentConfig, ProviderConfig } from "../config.js";
import type { DelegationRequest, SessionBuilder } from "../agent/delegate.js";
import type { AgentEvent } from "../agent/events.js";
import type { ModelClass } from "../agent/tiers.js";
import type { BuiltSession } from "../agent/factory.js";
import { buildAgentSession } from "../agent/factory.js";
import { closeMcp } from "../mcp/index.js";
import { getPersona, listPersonas } from "../agent/personas.js";
import { createFileBinaryArtifactSink, hashArtifact, type BinaryArtifactSink } from "../agent/tool-artifacts.js";
import {
  CLIENT_PROTOCOL_VERSION,
  buildArtifactRef,
  buildAuthority,
  canonicalJsonObject,
  type ApprovalDecision,
  type Authority,
  type ApprovalRequestEnvelope,
  type ArtifactRef,
  type CommandEnvelope,
  type EventEnvelope,
  type Extensions,
} from "../contracts/index.js";
import { describeImage } from "../agent/describe-image.js";
import { readTraces } from "../agent/distillation.js";
import {
  chooseCheapest, costOn, ladderPrior, messageNeeds, trialFor, trialPolicyFrom, waitsLong, withoutNeeds,
  type Candidate as RouterCandidate, type Judged, type MessageNeeds, type Requirement as RouterRequirement, type TrialHistory, type TrialPolicy,
} from "../agent/cheap-router.js";
import { appendTiming, latencyAcross, readTimings } from "../agent/distillation.js";
import { embed, nearest } from "../agent/embedding.js";
import { blend, refreshIndex } from "../agent/embedding-index.js";
import { reliabilityFrom, type Reliability } from "../agent/extraction-reliability.js";
import { inputsFor, localRuntimeBase, pricingFor } from "../config.js";
import { createFileFeedbackLog, type FeedbackEntry, isSignal, signalsFrom } from "../agent/feedback.js";
import { preferenceKey, structuralPreferences } from "../agent/preferences.js";
import { createFileJobStore, type JobStore } from "../agent/training-jobs.js";
import { OntologyTally, type Ontology, type OntologyItem } from "../agent/ontology.js";
import { boundaryHolds, readDerivation, reproducible, scopeOf, type Derivation, type Scope } from "../agent/derivation.js";
import { contaminationOf, qualificationInWords, standingOf, transferTo, type Population, type Qualification } from "../agent/qualification.js";
import { caseFrom, sourceSystemsOf, type CaseRecord } from "../agent/case-record.js";
import { branchesOf, jobsOf } from "../agent/task-view.js";
import { READER_VERSION } from "../agent/knowledge-write.js";
import { readScientificFile } from "../agent/scientific-formats.js";
import { recalculate, type Operator } from "../agent/rerun.js";
import { coverageOf, entitledTo, missingFrom, readPass, type Pass } from "../agent/source-inventory.js";
import { scaleOf, supportAt, supportField, type Observation } from "../agent/observation-support.js";
import { extentContainsPoint, nearestTo, ringContainsPoint, SpatialError, type Extent, type Point } from "../agent/spatial.js";
import { appendSubstitutions, readSubstitutions, substitutionsIn } from "../agent/substitutions.js";
import { RECOGNISER_ENV, findOpticalBinary, opticalEngine } from "../agent/optical-text.js";
import {
  MINIMUM_PAGES as MINIMUM_OPTICAL_PAGES,
  appendConfusions as appendOpticalConfusions,
  confusionsFrom,
  foldConfusions,
  readConfusions as readOpticalConfusions,
  renderConfusions,
  repairGate,
  vocabularyFrom,
  type Confusion,
} from "../agent/optical-repair.js";
import { confidenceCalibration, pageAccuracy } from "../agent/optical-accuracy.js";

const CORRECTION_LIMIT = 8_000;

function wholeFromEnv(name: string, fallback: number): number {
  const raw = Number(process.env[name]);
  return Number.isInteger(raw) && raw > 0 ? raw : fallback;
}

const maxUploadBytes = (): number => wholeFromEnv("IMBRA_GATEWAY_MAX_UPLOAD_BYTES", 1024 * 1024 * 1024);
const uploadIdleMs = (): number => wholeFromEnv("IMBRA_GATEWAY_UPLOAD_IDLE_MS", 10 * 60 * 1000);
import { probePages, probeSlice, rendererAvailable } from "../agent/optical-probe.js";
import { appendAnsweredPages, readAnsweredPages } from "../agent/optical-accuracy.js";
import { enrichWithReasoning, exampleKey, rebuildCorpus } from "../agent/corpus-repair.js";
import { builtinTools } from "../tools/index.js";
import { defaultHistorySources, examplesFrom, readHistory, sessionId } from "../agent/harness-history.js";
import { echoes, factsFrom, rememberedItem } from "../agent/remember.js";
import { buildLineageView } from "../agent/lineage-view.js";
import { count } from "../plural.js";
import { describeBundle, exportBundle, makeShareable } from "../agent/sharing.js";
import { importBundle, readTuning, type Bundle, type TrainingJob } from "../agent/training.js";
import { askAdapter, callIn, canServeAdapters } from "../agent/serve-adapter.js";
import { buildDecompositionView } from "../agent/decomposition-view.js";
import type { RunOutcome } from "../agent/session.js";
import { PausableTimer, PauseGate, SteerInbox, type RunControl } from "../agent/run-control.js";
import { conversationContributions, reasoningContributions } from "../agent/history-knowledge.js";
import { credentialRules, redactDeep } from "../agent/sharing.js";
import { appendJudgement, judgementPredictions, readJudgements } from "../agent/judgement.js";
import {
  MEASUREMENT_BANDS,
  fitGroundBinding,
  syncFeatures,
  writeFeatures,
  groundState,
  knownGround,
  loadBinding,
  overlaps,
  rememberGround,
  saveBinding,
} from "../agent/ground-binding.js";
import { appendMeasurement, improvement, readMeasurements } from "../agent/optical-ledger.js";
import { REASONED_EVAL_TOKENS, reasonedPrompt } from "../agent/reasoned-corpus.js";
import { formatterExamples, formatterPrompt } from "../agent/formatter-corpus.js";
import { recheckFormatterExample } from "../agent/import-check.js";
import { keepImported, readImported } from "../agent/imported-corpus.js";
import { forgetRoot, knownRoots, rememberRoot, resolveSource, type KnownRoot } from "../agent/knowledge-roots.js";
import { listAddedFolders, passagesFrom, rootsMatching, type AddedFolder } from "./added-folders.js";
import { folderFingerprint, hashOf, underSkippedDirectory, type WalkHash } from "../agent/directory-index.js";
import { transcriberAvailable } from "../agent/transcribe.js";
import { managedToolServers } from "../connections/tool-servers.js";
import { formatterRecipe } from "../agent/train-specialist.js";
import { classHeld, classOf, parseModelSpec, resolveTier } from "../agent/tiers.js";
import { trainToolCallFormatter } from "../agent/train-specialist.js";
import { trainerAvailable } from "../agent/train-run.js";
import { competenceOf, readToolCalls, toolCallsFromEvents, toolCompetence, type ToolCallExample } from "../agent/tool-trace.js";
import type { PairedDevice } from "../agent/pairing.js";
import {
  auditorExtension,
  calibrationExtension,
  configuratorExtension,
  corpusExtension,
  credentialsExtension,
  defaultBindingExtension,
  devicesExtension,
  historyExtension,
  learningExtension,
  localModelsExtension,
  modalitiesExtension,
  nominationsExtension,
  servingExtension,
  toolPolicyExtension,
  trainingJobsExtension,
  type LocalModelExtension,
} from "./admin-extensions.js";
import { claimBasis, claimConfidence, claimFrom, knowledgeViewFrom, storedFilesFrom, type StoredFiles } from "./knowledge-view.js";
import { ValidityStore } from "./validity-store.js";
import { liveVectors, meaningIn, similar as similarByMeaning, warm as warmByMeaning, type SimilarResult } from "./knowledge-similarity.js";
import { laterFirst, validTimeOf, type ValidTime } from "../agent/temporal.js";
import { imageModels, loadRoster, localModelFor, readDeclaredRoster, rosterInWords, type Roster, type RosterEntry } from "../agent/model-roster.js";
import { asksAboutPicture, asksForPicture } from "../agent/picture-intent.js";
import { appendRouting, awaitsFollowUp, judgedByFollowUp, outcomeOfRun, readRouting, requestFailed, routerExamplesFrom, routingCorpus, routingFeatures, type RoutingAsk, type RoutingChoice, type RoutingLabel, type RoutingRecord, type RoutingRun } from "../agent/routing-outcomes.js";
import { loadRouter, MIN_EXAMPLES, MIN_PER_LABEL, ollamaEmbedder, protocolFor, retireRouter, ROUTER_PROTOCOL, routeTask, saveRouter, trainRouter, type Embedder } from "../agent/router-train.js";
import { buildProfile, profileExtension, profileKeys, renderProfileForModel, type Profile, type TypedRoutingRecord } from "../agent/communication-profile.js";
import { buildStyleCorpus, styleCorpusExtension, writeStyleCorpus, type StyleCorpus } from "../agent/style-corpus.js";
import { styleExamples, whyNotStyle } from "../agent/style-examples.js";
import { heavyLoad, machineWait, nextFit, onBattery, SELF_TRAINED, standings, YIELDED, type SelfTrainedSpecialist, type SelfTrainingDecision, type SpecialistEvidence, type WaitingSpecialist } from "../agent/self-training.js";
import { corpusFor } from "../agent/train-specialist.js";
import { enoughToFit } from "../agent/formatter-corpus.js";
import { readerExamples, whyNotFittable as whyNoReader } from "../agent/reader-corpus.js";
import { INVARIANTS, RESEARCH_POSTURE, asksForAResult, researchContinuation, requestsProof, effectiveResearchObjective, isNotAnAnswer, wantsPlanCorrection } from "./research-posture.js";
import { figuresCorrection, unfoundFigures } from "../agent/reply-figures.js";
import type { ApprovalRequest } from "../tools/types.js";
import { attachedFilesNote, attachedKinds } from "./attached-files.js";
import { stoppedForRepeating } from "../agent/repeated-calls.js";
import { connectionContextWindow, providerContextWindow } from "../agent/model-windows.js";
import { MODEL_CLASSES } from "../agent/tiers.js";
import { currentGoal, goalForModel, readGoal, setGoal, type Goal } from "../agent/goal.js";
import { generateImage, imageRequest, type ImageGenerator } from "../agent/image-generation.js";
import type { JsonValue } from "../contracts/models.js";
import { beliefAt, beliefOverTime, type Belief } from "../agent/temporal-belief.js";
import { topicsFrom, type TopicResult } from "./knowledge-topics.js";
import { graphFrom, type GraphOptions, type GraphPage } from "./knowledge-graph-view.js";
import { turnFrom, type RunTurn } from "./run-turn.js";
import { readIndex } from "../agent/embedding-index.js";
import type { KnowledgeItem } from "../knowledge.js";
import { createFileKnowledgeSource } from "../agent/knowledge-context.js";
import { knowledgeStoreAt, leftOutSaid, type KnowledgeSnapshot } from "../agent/knowledge-cache.js";
import type { KnowledgeSource } from "../agent/knowledge-context.js";
import { searchKnowledge } from "../agent/knowledge-search.js";
import { buildDelta, createFileKnowledgeSink, gapsOf, itemFromContribution, type PendingWrites } from "../agent/knowledge-write.js";
import { KNOWLEDGE_EXCHANGE_SCHEMA_VERSION, validateKnowledgeDeltaProposal } from "../knowledge.js";
import { passageLabel, recall, renderRecall, type Passage, capPerSource, digestNumeric, namesUnknown } from "../agent/recall.js";
import { connectedKnowledgeStores, connectedStorePassages, readKnowledgeScope, type KnowledgeScope } from "./knowledge-scope.js";
import { researchChain, type ChainEntry } from "./research-chain.js";
import {
  supersedableByHash,
  indexDirectory,
  hearingOf,
  hearingToken,
  indexedHashes,
  figuresHeldIn,
  heldPassages,
  IndexError,
  isHandCorrection,
  isStaleReading,
  readerOf,
  readersKey,
  renderIndexReport,
  retirementsOf,
  rootId,
  type IndexReport,
  type IndexStep,
  type KnownNothing,
} from "../agent/index-directory.js";
import { manifestDiff } from "../agent/manifest-diff.js";
import { needsCallRescue } from "../agent/narrated-calls.js";
import { readCorrectedPages, trainableReader } from "../agent/optical-training.js";
import { renderSavings, savingsFrom, type IndexedSource } from "../agent/index-savings.js";
import type { ContextManifest } from "../agent/cheap-router.js";
import { EventLog, EventLogError } from "./event-log.js";
import { PeopleStore } from "./people-store.js";
import {
  TEXT_RESULT_SCHEMA,
  allowedEffects,
  authorityFor,
  programFor,
  resultFor,
  rootProblem,
  workspaceScope,
  type PieceAssessment,
} from "./serialize.js";
import type { ApprovalReceipt, ArtifactChunkReceipt, CommandReceipt, ExecutionState, WorkState, WorkbenchDocument } from "./workbench-models.js";

export class LocalityRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LocalityRefused";
  }
}

export class GatewayCommandError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "GatewayCommandError";
    this.status = status;
    this.code = code;
  }
}

export const APPROVAL_TIMEOUT_MS = 12 * 60 * 60_000;
const RECENT_EVENT_PAGE_SIZE = 100;

const PASSAGES_PER_ATTACHMENT = 8;

const DAEMON_STREAM_ID = "daemon";

export interface WorkbenchStoreOptions {
  cwd: string;
  dataDir?: string;
  sessionBuilder?: SessionBuilder;
  architectureEpoch?: string;

  legacyImageReader?: typeof describeWithLegacyProvider;
  localModels?: () => Promise<ReadonlyArray<{ name: string; capabilities?: readonly string[]; context_window?: number }>>;

  seismicFetch?: typeof fetch;
  seismicKnowledge?: typeof recordSeismicKnowledge;

  imageModels?: () => Promise<RosterEntry[]>;

  declaredRoster?: () => Promise<Roster | null>;

  imageGenerator?: ImageGenerator;

  routingTrials?: TrialPolicy;
}

const COST_CURRENCY = "USD";

const LADDER: readonly ModelClass[] = ["small", "mid", "frontier"];

interface SharedModelContext {
  recall?: { passages: Passage[]; fromMeaning: number; selection?: { matched: number; excluded: number; unmatched: string[]; omitted: Array<{ label: string; because: string }>; imageArtifacts: string[] } };
  seismic?: string;
}

export function pictureLabel(prompt: string): string {
  const words = prompt.toLowerCase().normalize("NFC").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
  let name = "";
  for (const word of words) {
    if (`${name}-${word}`.length > 48) break;
    name = name === "" ? word : `${name}-${word}`;
  }
  return `${name === "" ? "picture" : name}.png`;
}

function outOfTime(seconds: number): RunOutcome {
  return {
    terminal: "budget_exhausted",
    message:
      `Stopped after the ${allowedTime(seconds)} allowed for a request. What it had already done is ` +
      `kept. The limit is Settings, under How requests run, called Time limit -- and a single message ` +
      `can raise it by saying so, as in "within 10 minutes".`,
  };
}

function allowedTime(seconds: number): string {
  const plural = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? "" : "s"}`;
  if (seconds >= 3600 && seconds % 3600 === 0) return plural(seconds / 3600, "hour");
  if (seconds >= 60 && seconds % 60 === 0) return plural(seconds / 60, "minute");
  return plural(seconds, "second");
}

function nowIso(): string {
  return new Date().toISOString();
}

export interface FolderSyncRecord {

  fingerprint?: string;
  at?: string;

  reads?: number;

  retry?: { paths: string[]; because?: Record<string, string>; more?: number; attempts: number; nextAt: string | null; needsAttention?: true };

  unreadable?: { paths: string[]; because: Record<string, string>; more?: number };

  waiting?: { vision?: number; hearing?: number };

  held?: { at: string };

  borrowed?: string[];

  reread?: { attempts: number; stale: number; at: string; reads?: number };

  partial?: { because: string; at: string; progressed: boolean };

  rehear?: { attempts: number; stale: number; at: string; reads?: number };

  nothing?: { key: string; files: Record<string, KnownNothing> };
}

const FILE_PASSAGES_FOUND = 200;

const WALK_HASHES_KEPT = 400_000;

const IDLE_PASS_ATTEMPTS = 3;

const STALE_FILES_ALONE = 40;

const STALE_FILES_ALONE_IN_ALL = 120;

const RETRY_PATHS_KEPT = 50;

const BORROWED_KEPT = 500;

const NOTHING_KEPT = 2_000;

export function retryDelay(attempts: number): number | null {
  if (attempts < 1) return RETRY_FIRST_MS;
  const delay = RETRY_FIRST_MS * 2 ** (attempts - 1);
  if (delay <= RETRY_LAST_MS) return delay;

  return RETRY_FIRST_MS * 2 ** (attempts - 2) < RETRY_LAST_MS ? RETRY_LAST_MS : null;
}
const RETRY_FIRST_MS = 15 * 60_000;
const RETRY_LAST_MS = 24 * 60 * 60_000;

function retrySaid(retry: NonNullable<FolderSyncRecord["retry"]>): string {
  const files = retry.paths.length + (retry.more ?? 0);
  const them = files === 1 ? "It" : "They";
  if (retry.needsAttention || retry.nextAt === null) {
    return `${files === 1 ? "That file has" : `Those ${files} files have`} failed on ${retry.attempts} reads in a row, ` +
      `so ${files === 1 ? "it is" : "they are"} no longer tried on ${files === 1 ? "its" : "their"} own and need${files === 1 ? "s" : ""} attention.`;
  }
  const wait = Math.max(0, Date.parse(retry.nextAt) - Date.now());
  return `${them} will be tried again in ${inWords(wait)}.`;
}

function inWords(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"}`;
}

const ROUTINE_DEADLINE_MS = 30 * 60 * 1000;

export function strandedBy(approval: { command_id: string }, endedRunId: string): boolean {
  return approval.command_id === endedRunId;
}

export function narrowerOf(machine: Authority, declared: Authority): Authority {

  const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
  const both = <T>(a: readonly T[], b: unknown): T[] => {
    const allowed = list(b);
    return a.filter((x) => allowed.includes(x));
  };

  const effects = both(machine.allowed_effects, declared.allowed_effects);
  if (effects.length === 0) {
    throw new GatewayCommandError(
      422,
      "authority_grants_nothing",
      "This command's authority and this machine's have no effect in common, so it could do nothing. " +
        `The machine allows ${machine.allowed_effects.join(", ")}.`,
    );
  }
  return buildAuthority({
    principals: machine.principals,
    readable_scopes: both(machine.readable_scopes, declared.readable_scopes),
    writable_scopes: both(machine.writable_scopes, declared.writable_scopes),
    allowed_effects: effects,
    approvals: [],
  });
}

function stagedName(filename: string): string {
  const leaf = filename.split(/[\\/]/).pop()?.trim() ?? "";

  const cleaned = leaf.replace(/[\u0000-\u001f]/g, "");
  return cleaned === "" || cleaned === "." || cleaned === ".." ? "dropped" : cleaned;
}

const ROOM_FOR_A_MESSAGE = 1_024;

function emptyExecution(runId: string): ExecutionState {
  return { run_id: runId, revision: 0, status: "idle", work: [] };
}

function pieceWork(plan: number, taskId: string, worker: string): WorkState {
  return { work_id: `work-${plan}-${taskId}`, node_id: taskId, status: "pending", progress: 0, worker };
}

function pieceOf(work: WorkState): { plan: number; taskId: string } | undefined {
  const match = /^work-(\d+)-([\s\S]+)$/.exec(work.work_id);
  return match ? { plan: Number(match[1]), taskId: match[2]! } : undefined;
}

function retiredNodeId(plan: number, taskId: string): string {
  return `${taskId} (plan ${plan})`;
}

function eventsByPlan(events: readonly AgentEvent[]): AgentEvent[][] {
  const parts: AgentEvent[][] = [];
  for (const ev of events) {
    if (ev.type === "delegation_plan") parts.push([]);
    parts.at(-1)?.push(ev);
  }
  return parts;
}

function pieceAsks(events: readonly AgentEvent[]): Map<string, string> {
  const asks = new Map<string, string>();
  let plan = 0;
  for (const ev of events) {
    if (ev.type !== "delegation_plan") continue;
    plan += 1;
    for (const n of ev.nodes) asks.set(`work-${plan}-${n.taskId}`, askOf(n));
  }
  return asks;
}

function askOf(node: { persona: string; task: string; check?: string }): string {
  return JSON.stringify([node.persona, node.check ?? null, node.check ? null : node.task]);
}

const RESTORE_WINDOW = 50_000;

const CHATTER = new Set(["reasoning", "assistant_text"]);

const CHATTER_WAIT_MS = 120;
const CHATTER_MOST = 1_500;

export function worthPersisting(event: AgentEvent): boolean {
  return event.type !== "delegation_event" || !CHATTER.has(event.event.type);
}

const OPERATOR_VERSIONS = {

  knowledge_share: "1.1.0",
  artifact_convert: "1.0.0",
  image_generation: "1.0.0",
} as const;

const RERUN_LIMIT = 200;

function uploadedImageType(full: Buffer): string | undefined {
  return full.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? "image/png"
        : full.length >= 3 && full[0] === 255 && full[1] === 216 && full[2] === 255 ? "image/jpeg"
        : ["GIF87a", "GIF89a"].includes(full.subarray(0, 6).toString("ascii")) ? "image/gif"
        : full.subarray(0, 4).toString("ascii") === "RIFF" && full.subarray(8, 12).toString("ascii") === "WEBP" ? "image/webp" : undefined;
}

type RunKind = "text" | "comparison" | "picture";

type PictureReader = (bytes: Buffer, mediaType: string, question: string, signal: AbortSignal) => Promise<{ model: string; text: string } | null>;

const recalledPicture = (passage: Passage): boolean => !passage.attached && passage.basis === "described" && passage.modality === "image" &&
  /^[a-f0-9]{64}$/.test(passage.sourceContentHash ?? "");

const STEER_LIMIT = 16_000;

const TYPED_CHARS = 16_000;

const VERDICT_ORIGIN = /^[a-z][a-z0-9_]{0,39}$/;

const MODEL_CHECK_RETRY_MS = 24 * 60 * 60_000;

async function modelAnswers(provider: ProviderConfig, model: string): Promise<{ ok: boolean; reason?: string }> {
  const base = (provider.baseURL ?? "https://api.openai.com/v1").replace(/\/+$/, "");
  const response = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${provider.apiKey ?? ""}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model, messages: [{ role: "user", content: "Reply with OK." }], max_tokens: 16, stream: false }),
    signal: AbortSignal.timeout(45_000),
  });
  if (response.ok) return { ok: true };
  const said = await response.text().catch(() => "");
  return { ok: false, reason: `answered ${response.status}${said ? `: ${said.replace(/\s+/g, " ").slice(0, 120)}` : ""}` };
}

const PROVIDER_MODELS_EVERY_MS = 60 * 60_000;

const NOT_CHAT_MODEL = /embed|whisper|tts|speech|audio|moderation|dall-e|image|rerank|transcri/i;

async function providerModelList(provider: ProviderConfig): Promise<string[]> {
  const base = (provider.baseURL ?? "https://api.openai.com/v1").replace(/\/+$/, "");
  const response = await fetch(`${base}/models`, {
    headers: { Authorization: `Bearer ${provider.apiKey ?? ""}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`the provider's model list answered ${response.status}`);
  const body = (await response.json()) as { data?: unknown };
  const ids = Array.isArray(body.data)
    ? body.data.flatMap((row) => (row !== null && typeof row === "object" && typeof (row as { id?: unknown }).id === "string" ? [(row as { id: string }).id] : []))
    : [];
  return [...new Set(ids.filter((id) => id.trim() !== "" && !NOT_CHAT_MODEL.test(id)))].sort().slice(0, 200);
}

const STANDINGS_EVERY_MS = 60 * 60_000;

const REPLIES_TO_JUDGE = 6;

function firstWords(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

const LABEL_REFIT_MS = 5 * 60_000;

const REFIT_RETRY_MS = 30_000;

type SelfTrainingState = {
  refit: ReturnType<typeof setTimeout> | null;

  lastRefitAt: number;

  labelRefitMs: number;

  verdictRefitMs: number;
  timer: ReturnType<typeof setInterval> | null;
  firstLook: ReturnType<typeof setTimeout> | null;
};

export class WorkbenchStore {

  readonly cwd: string;
  readonly codeProjects: CodeProjects;

  private readonly droppedDir: string;
  private readonly artifactGroups: ArtifactGroups;
  private readonly seismicDir: string;
  private readonly seismicFetch?: typeof fetch;
  private readonly seismicKnowledge: typeof recordSeismicKnowledge;

  private config: AgentConfig;

  private configSeen: { global: number; workspace: number } = { global: 0, workspace: 0 };
  private readonly sessionBuilder: SessionBuilder;
  private readonly teamSkills: TeamSkillsStore;
  readonly connections: ConnectionService;
  private readonly architectureEpoch: string;

  private readonly artifactSink: BinaryArtifactSink;
  readonly eventLog: EventLog;

  private document: WorkbenchDocument;
  private readonly commandReceipts = new Map<string, CommandReceipt>();

  private readonly pendingApprovals = new Map<string, { tool: string; resolve: (granted: boolean) => void; expire: (reason: "expired" | "run_ended") => void }>();

  private readonly approvalWatchers = new Set<(a: { approvalId: string; summary: string }) => void>();
  private readonly uploadOffsets = new Map<string, number>();
  private readonly uploadBuffers = new Map<string, Buffer[]>();

  private readonly uploadTouched = new Map<string, number>();

  private readonly workDetails = new Map<string, string>();

  private pieceAsked = new Map<string, string>();
  private runSubjectRevision = 0;

  private readonly causation = new AsyncLocalStorage<string>();

  private causedBy<T>(commandId: string, body: () => Promise<T>): Promise<T> {
    return this.causation.run(commandId, body);
  }
  private inFlight: Promise<void> = Promise.resolve();
  private commandQueue: Promise<unknown> = Promise.resolve();
  private activeRunId: string | null = null;

  get answering(): boolean {
    return this.activeRunId !== null;
  }
  private durabilityFailure: EventLogError | null = null;

  private busyNow = false;

  private lastManifest: ContextManifest | null = null;

  private lastPreamble: { system: number; tools: number; at: string } | null = null;

  private lastRouterFit: Record<string, unknown> | null = null;

  private routerCanAct(cls: ModelClass): boolean {
    const ladder: ModelClass[] = ["small", "mid", "frontier"];
    return ladder.slice(ladder.indexOf(cls) + 1).some((up) => Boolean(this.config.modelClasses[up]?.model));
  }

  private routerFitsByClass: Record<string, Record<string, unknown>> | null = null;

  private routerFit: Promise<void> | null = null;

  private selfTraining: SelfTrainingState | null = null;

  private styleCache: { mtimeMs: number; extension: ReturnType<typeof styleCorpusExtension>; corpus: StyleCorpus } | null = null;

  private replyStyleNow: WaitingSpecialist | null = null;

  private readonly walkHashes = new Map<string, WalkHash>();

  private walkLimit = 2_000;

  private toJudgeCache: { mtimeMs: number; value: Record<string, unknown> } | null = null;
  private readonly tracePath: string;
  private readonly toolCallPath: string;

  private readonly rootsPath: string;

  private readonly importedPath: string;

  private readonly legacyImageReader: typeof describeWithLegacyProvider;
  private readonly localModels: (() => Promise<ReadonlyArray<{ name: string; capabilities?: readonly string[]; context_window?: number }>>) | undefined;

  private readonly routingTrials: TrialPolicy | undefined;

  private readonly pictureModels: () => Promise<RosterEntry[]>;

  private readonly declaredRoster: () => Promise<Roster | null>;
  private readonly imageGenerator: ImageGenerator;

  private readonly picturesDir: string;

  private readonly pictureRuns = new Set<string>();

  private readonly substitutionPath: string;

  private readonly opticalPath: string;

  private readonly opticalVerdictPath: string;
  private readonly opticalLedgerPath: string;

  private readonly opticalOffsetPath: string;

  private readonly answeredPath: string;

  private readonly timingPath: string;
  private readonly routingPath: string;

  private readonly embeddingPath: string;
  private readonly knowledgeEmbeddingPath: string;
  private readonly derivationPath: string;
  private readonly inventoryPath: string;
  private readonly descriptionPath: string;

  private indexingSaid: string | null = null;

  private indexingNow: { step?: IndexStep; path: string; done: number; total: number } | null = null;

  private syncStateWriting: Promise<void> = Promise.resolve();

  private readonly shuttingDown = new AbortController();

  private readonly reading = new Set<Promise<unknown>>();

  private lastScrapedAt: string | null = null;
  private readonly scrapedAtPath: string;
  private readonly narrationPath: string;
  private readonly groundPath: string;
  private readonly bindingPath: string;
  private readonly mapsDir: string;
  private featuresSynced = false;
  private readonly judgementPath: string;

  private restored = false;

  private binding: Awaited<ReturnType<typeof loadBinding>> | undefined;

  private narration: Map<string, { at: string; runs: number }> | null = null;
  private scraping: ReturnType<typeof setInterval> | null = null;

  private scrapeInFlight: Promise<unknown> | null = null;

  private corpusHeld: { mtimeMs: number; size: number; calls: ToolCallExample[] } | null = null;

  private readonly stopping = new Map<string, AbortController>();
  private readonly modelRunParents = new Map<string, string>();

  private readonly runControls = new Map<string, { gate: PauseGate; inbox: SteerInbox | null }>();

  private readonly runKinds = new Map<string, RunKind>();
  private activeModelResponses: ModelResponses | null = null;

  private trainingSaid: string | null = null;

  private readonly watchers = new Set<(event: EventEnvelope) => void>();

  private readonly jobStore: JobStore;

  private ontology: Ontology = {
    basis: "inferred",
    subjects: [],
    links: [],
    items: 0,

    verdict: "Nothing has been read into this workspace yet. Add a folder below and this fills in with what its documents are about.",
  };

  private readonly ontologyTally = new OntologyTally();

  private training: Promise<void> | null = null;
  private readonly feedbackLog: ReturnType<typeof createFileFeedbackLog>;
  private seeded = false;

  constructor(opts: WorkbenchStoreOptions) {
    this.cwd = opts.cwd;
    this.config = loadConfig(this.cwd);
    this.configSeen = this.configStamp();
    this.sessionBuilder = opts.sessionBuilder ?? buildAgentSession;
    this.legacyImageReader = opts.legacyImageReader ?? describeWithLegacyProvider;
    this.architectureEpoch = opts.architectureEpoch ?? "imbra-gateway-0.8";
    const dataDir = opts.dataDir ?? join(this.cwd, ".imbra-gateway", "daemon");
    this.teamSkills = new TeamSkillsStore(join(dataDir, "team-skills.json"));
    this.codeProjects = new CodeProjects(join(dataDir, "code-projects"));
    this.connections = new ConnectionService(this.cwd);
    this.artifactSink = createFileBinaryArtifactSink(join(dataDir, "artifacts"));

    this.droppedDir = join(dataDir, "dropped");
    this.artifactGroups = new ArtifactGroups({ directory: join(dataDir, "upload-groups"),
      getRef: id => this.getArtifactRef(id), readContent: async id => (await this.getArtifactContent(id)).content });
    this.seismicDir = join(dataDir, "seismic");
    this.seismicFetch = opts.seismicFetch;
    this.seismicKnowledge = opts.seismicKnowledge ?? recordSeismicKnowledge;
    this.eventLog = new EventLog(dataDir, DAEMON_STREAM_ID);

    this.tracePath = join(this.cwd, ".imbra-gateway", "traces", "delegations.jsonl");
    this.toolCallPath = join(this.cwd, ".imbra-gateway", "traces", "tool-calls.jsonl");
    this.substitutionPath = join(this.cwd, ".imbra-gateway", "traces", "substitutions.jsonl");
    this.opticalPath = join(this.cwd, ".imbra-gateway", "traces", "optical-confusions.jsonl");
    this.opticalVerdictPath = join(this.cwd, ".imbra-gateway", "traces", "optical-measurement.json");

    this.opticalLedgerPath = join(this.cwd, ".imbra-gateway", "traces", "optical-measurements.jsonl");
    this.opticalOffsetPath = join(this.cwd, ".imbra-gateway", "traces", "optical-offset");
    this.answeredPath = join(this.cwd, ".imbra-gateway", "traces", "optical-corrections.jsonl");
    this.rootsPath = join(this.cwd, ".imbra-gateway", "knowledge", "roots.jsonl");
    this.importedPath = join(this.cwd, ".imbra-gateway", "traces", "imported-examples.jsonl");
    this.localModels = opts.localModels;
    this.routingTrials = opts.routingTrials;
    this.pictureModels = opts.imageModels ?? (() => imageModels({ waitForRuntime: true }));
    this.declaredRoster = opts.declaredRoster ?? (() => readDeclaredRoster());
    this.imageGenerator = opts.imageGenerator ?? generateImage;
    this.picturesDir = join(dataDir, "pictures");
    this.timingPath = join(this.cwd, ".imbra-gateway", "traces", "timings.jsonl");

    this.routingPath = join(this.cwd, ".imbra-gateway", "traces", "routing.jsonl");

    this.scrapedAtPath = join(this.cwd, ".imbra-gateway", "traces", "history-scraped-at.json");

    this.narrationPath = join(this.cwd, ".imbra-gateway", "traces", "narrated-calls.jsonl");

    this.groundPath = join(this.cwd, ".imbra-gateway", "traces", "ground.jsonl");
    this.bindingPath = join(this.cwd, ".imbra-gateway", "traces", "ground-binding.json");

    this.mapsDir = join(this.cwd, ".imbra-gateway", "maps");

    this.judgementPath = join(this.cwd, ".imbra-gateway", "traces", "judgements.jsonl");
    this.embeddingPath = join(this.cwd, ".imbra-gateway", "traces", "embeddings.jsonl");

    this.knowledgeEmbeddingPath = join(this.cwd, ".imbra-gateway", "traces", "knowledge-embeddings.jsonl");
    this.derivationPath = join(this.cwd, ".imbra-gateway", "traces", "derivations.jsonl");
    this.inventoryPath = join(this.cwd, ".imbra-gateway", "traces", "source-inventory.jsonl");

    this.descriptionPath = join(this.cwd, ".imbra-gateway", "descriptions.jsonl");
    this.jobStore = createFileJobStore(
      join(this.cwd, ".imbra-gateway", "training", "jobs.jsonl"),
      join(this.cwd, ".imbra-gateway", "training", "incumbents.json"),
    );

    this.feedbackLog = createFileFeedbackLog(join(this.cwd, ".imbra-gateway", "feedback.jsonl"));
    this.document = this.initialDocument();
  }

  private initialDocument(): WorkbenchDocument {
    const problemId = "problem-none";
    const runId = "run-none";
    const createdAt = nowIso();
    const expiresAt = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
    return {
      schema_version: "1.0.0",
      session: {
        schema_version: CLIENT_PROTOCOL_VERSION,
        session_id: `session-${randomUUID()}`,
        principal_id: authorityFor(undefined, this.cwd).principals[0] ?? "user:local",
        created_at: createdAt,
        expires_at: expiresAt,
        authority: authorityFor(undefined, this.cwd),
        event_cursor: null,
        extensions: {},
      },
      problem: rootProblem({
        problemId,
        objective: "(no problem has been submitted to this daemon yet)",
        cwd: this.cwd,
        config: this.config,
      }),
      program: this.emptyProgram("program-none", problemId),
      execution: emptyExecution(runId),
      event_page: { schema_version: CLIENT_PROTOCOL_VERSION, events: [], next_cursor: `${DAEMON_STREAM_ID}:-1`, has_more: false },
      result: resultFor({
        problemId,
        runId,
        outcome: { terminal: "empty", message: "no problem has been submitted to this daemon yet" },
        pieces: [],
        output: null,
        evidence: [],
      }),
      knowledge: { snapshot_id: "knowledge-none", claims: [], gaps: [] },
      approvals: [],
      artifacts: [],
    };
  }

  evidenceScope(kind: "workspace" | "run" | "mixed" = "workspace") {
    return { kind, workspace_id: workspaceScope(this.cwd),
      run_id: kind === "workspace" || this.document.execution.run_id === "run-none" ? null : this.document.execution.run_id };
  }

  private async sourceReceipt(path: string) {
    try { return { path, sha256: createHash("sha256").update(await readFile(path)).digest("hex"), available: true }; }
    catch { return { path, sha256: null, available: false }; }
  }

  async refreshOperationalHealth(): Promise<void> {
    let history;
    try {
      history = await this.eventLog.check();
      const page = await this.eventLog.recentPage(RECENT_EVENT_PAGE_SIZE);
      this.document.event_page = page;
      this.document.session.event_cursor = page.next_cursor;
    }
    catch (error) {
      const failure = error instanceof EventLogError ? error : new EventLogError("Event history is unavailable.", "event_history_unavailable", 503, "retry");
      history = { state: "degraded", code: failure.code, message: failure.message,
        recovery_action: failure.recoveryAction, cursor_epoch: null };
    }
    this.document.session.extensions = { ...this.document.session.extensions,
      "imbra.app:default_binding": defaultBindingExtension(this.config),
      "imbra.app:operational_health": { schema_version: "1.0.0", checked_at: nowIso(), history,
        submission: { state: history.state === "ready" ? "ready" : "blocked", because: history.state === "ready" ? null : history.message },
        active_run_id: this.activeRunId } };
  }

  private async failSubmission(commandId: string, error: unknown): Promise<void> {
    const known = error instanceof EventLogError || error instanceof GatewayCommandError || error instanceof ConnectionError;
    const code = known ? error.code : "submission_failed";
    const message = known ? error.message : "The question could not be saved. Your draft can be retried.";
    this.submissionState(commandId, null, "failed", false, code, message);
    await this.refreshOperationalHealth();
  }

  private submissionState(commandId: string, runId: string | null, state: string,
    durable: boolean, errorCode: string | null = null, message: string | null = null): void {
    this.document.session.extensions = { ...this.document.session.extensions,
      "imbra.app:submission": { command_id: commandId, run_id: runId, state,
        durable, error_code: errorCode, message } };
  }

  private async failClosedRun(commandId: string, problemId: string, runId: string, error: unknown): Promise<void> {
    const code = error instanceof EventLogError ? error.code : "run_failed";
    const message = error instanceof EventLogError ? error.message : "This run failed before its result could be saved.";
    this.document.execution.status = "error";
    for (const work of this.document.execution.work) {
      if (work.status === "running" || work.status === "pending") { work.status = "failed"; work.progress = 1; }
    }
    this.document.result = resultFor({ problemId, runId, outcome: { terminal: "error", message }, pieces: [], output: null, evidence: [] });
    let durable = false;
    try {
      await this.appendEvent("run.finished", runId, { terminal: "error", status: "failed", message, error_code: code });
      durable = true;
    } catch {   }
    this.submissionState(commandId, runId, "failed", durable, code, message);
    await this.refreshOperationalHealth();
  }

  getWorkbench(): WorkbenchDocument {
    return structuredClone(this.document);
  }

  private async revokeChannel(command: CommandEnvelope): Promise<CommandReceipt> {
    const channel = typeof command.payload["channel"] === "string" ? command.payload["channel"].trim() : "";
    const conversation = typeof command.payload["conversation_id"] === "string"
      ? command.payload["conversation_id"].trim()
      : "";
    if (!channel || !conversation) {
      throw new GatewayCommandError(422, "invalid_command", "channel and conversation_id are required.");
    }
    const path = join(this.cwd, ".imbra-gateway", "channel-bindings.json");
    const raw = await readFile(path, "utf8").catch(() => "");
    const rows = raw.trim() === "" ? [] : (JSON.parse(raw) as Record<string, unknown>[]);
    const target = rows.find((b) => b["channel"] === channel && b["conversationId"] === conversation);
    if (!target) {

      throw new GatewayCommandError(404, "not_found", `No conversation ${conversation} is bridged over ${channel}.`);
    }
    const at = new Date().toISOString();
    target["revokedAt"] = at;
    await writeFile(path, JSON.stringify(rows, null, 2) + "\n", "utf8");
    this.document.execution.revision += 1;
    await this.appendEvent("channel.revoked", `${channel}:${conversation}`, {
      channel,
      conversation_id: conversation,
      revoked_at: at,
    });
    const receipt: CommandReceipt = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,
      state: "applied",
      revision: this.document.execution.revision,
    };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private async channelsExtension(): Promise<
    Array<{ channel: string; conversation_id: string; principal: string; effects: string[]; senders: number; requires_mention: boolean; revoked_at: string | null }>
  > {
    const raw = await readFile(join(this.cwd, ".imbra-gateway", "channel-bindings.json"), "utf8").catch(() => "");
    if (raw.trim() === "") return [];
    let rows: unknown;
    try {
      rows = JSON.parse(raw);
    } catch {
      return [];
    }
    if (!Array.isArray(rows)) return [];
    return rows.flatMap((entry) => {
      if (typeof entry !== "object" || entry === null) return [];
      const b = entry as Record<string, unknown>;
      if (typeof b["channel"] !== "string" || typeof b["conversationId"] !== "string") return [];
      const authority = (b["authority"] ?? {}) as { allowed_effects?: unknown };
      return [{
        channel: b["channel"],
        conversation_id: b["conversationId"],
        principal: typeof b["principal"] === "string" ? b["principal"] : "unknown",
        effects: Array.isArray(authority.allowed_effects)
          ? authority.allowed_effects.filter((e): e is string => typeof e === "string")
          : [],
        senders: Array.isArray(b["senderIds"]) ? b["senderIds"].length : 0,
        requires_mention: b["requiresMention"] === true,

        revoked_at: typeof b["revokedAt"] === "string" ? b["revokedAt"] : null,
      }];
    });
  }

  private adminRefresh: Promise<void> | null = null;
  private adminRefreshStarted = -Infinity;
  private knowledgeRefresh: Promise<void> | null = null;

  private async modelsAnswered(): Promise<Record<string, string>> {
    const answered: Record<string, string> = {};
    for (const record of await readRouting(this.routingPath).catch((): RoutingRecord[] => [])) {
      if (record.chose === null || !outcomeOfRun(record.did).awaitsVerdict) continue;
      const key = `${record.chose.provider}:${record.chose.model}`;
      if (!(key in answered) || record.at > answered[key]!) answered[key] = record.at;
    }
    return answered;
  }

  async modelsChanged(eventType: string, payload: Record<string, unknown>): Promise<void> {
    await this.appendEvent(eventType, "config", payload).catch(() => undefined);

    const { rows } = await this.observeLocalModels();
    this.localModelsObservedAt = Date.now();
    this.document.session.extensions = { ...this.document.session.extensions, "imbra.app:local_models": rows as unknown as JsonValue };
  }

  private localModelsObservedAt = -Infinity;

  private async observeLocalModels(): Promise<{ models: LocalModelExtension[]; rows: LocalModelExtension[] }> {

    const models: LocalModelExtension[] = this.localModels
      ? (await this.localModels().catch(() => [])).map((row) => ({
        name: row.name, size_bytes: 0, capabilities: [...(row.capabilities ?? [])],

        can_answer: (row.capabilities ?? []).length === 0 || (row.capabilities ?? []).includes("tools"),

        ...(typeof row.context_window === "number" ? { context_window: row.context_window } : {}),
      }))
      : await localModelsExtension();

    const narrated = await this.narrationSeen();
    return { models, rows: models.map((row) => {
      const held = narrated.get(row.name);
      return held ? { ...row, narrates_calls: held } : row;
    }) };
  }

  async sessionModels(): Promise<Array<{ key: string; provider: string; model: string; local: boolean; label: string; connection?: true }>> {

    const served = await (this.localModels ?? localModelsExtension)().catch(() => []);
    const listed = served.length > 0 ? served : this.document.session.extensions["imbra.app:local_models"];

    const toolless = new Set((Array.isArray(listed) ? listed : []).flatMap((row) => {
      const r = row as { name?: unknown; capabilities?: unknown };
      return typeof r.name === "string" && Array.isArray(r.capabilities) && r.capabilities.length > 0 && !r.capabilities.includes("tools") ? [r.name] : [];
    }));
    const models: Array<{ key: string; provider: string; model: string; local: boolean; label: string; connection?: true }> = this.modelClassesExtension(served.length > 0 ? served : undefined)
      .candidates.filter((row) => !(row.local && toolless.has(row.model)))
      .map((row) => ({ key: `${row.provider}:${row.model}`, provider: row.provider, model: row.model, local: row.local, label: row.label }));
    for (const row of await this.connections.store.list().catch(() => [])) {
      if (row.category !== "model" || !row.enabled || !row.model || row.capabilities?.tools !== true ||
          !row.capabilities.input_modalities.includes("text") || !row.capabilities.output_modalities.includes("text")) continue;

      models.push({ key: `connection-${row.connection_id}:${row.model}`, provider: row.label, model: row.model, local: row.local, label: `${row.model} (${row.label})`, connection: true });
    }
    return [...new Map(models.map((row) => [row.key, row])).values()];
  }

  teamExecutionCatalog() {
    const keys = this.config.providers.flatMap(p => p.apiKey ? [p.apiKey] : []);
    return { protocol: "imbra.team/1", modes: ["single", "same-model", "heterogeneous"], default_mode: "single", default_token_budget: 60000,
      min_tokens: 1000, max_tokens: 2000000, requires_isolated_environment: true, managed_bindings: false,
      providers: this.config.providers.map(p => ({ provider: publicTeamProvider(p.id), label: safeProviderIdentity(p.id, keys), models: [p.defaultModel].filter(m => !keys.some(k => m.includes(k))), local: p.local === true })) };
  }

  async modelCatalog(): Promise<ModelCatalogDocument> {

    await Promise.race([this.readProviderModels(), new Promise((resolve) => setTimeout(resolve, 4_000).unref?.())]);
    const extensions = this.document.session.extensions;
    let connections;
    try { connections = await this.connections.store.list(); } catch { connections = undefined; }
    const registered = await registeredModelInventory(process.env["IMBRA_GATEWAY_MODEL_STORE"] ?? join(homedir(), "models"));
    let rosterRuntimeMatchesLocal = false;

    const runtimeBase = localRuntimeBase();
    try {
      const endpoint = new URL(runtimeBase);
      rosterRuntimeMatchesLocal = endpoint.protocol === "http:" && !endpoint.username && !endpoint.password && !endpoint.search && !endpoint.hash &&
        ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname) && ["", "/"].includes(endpoint.pathname);
    } catch {   }

    const lastAnswered = await this.modelsAnswered().catch((): Record<string, string> => ({}));
    return projectModelCatalog({ connections, connectionsUnavailable: connections === undefined, providers: this.config.providers,
      localModels: extensions["imbra.app:local_models"], roster: extensions["imbra.app:model_roster"], rosterRuntimeMatchesLocal, registered,
      providerFailures: Object.fromEntries(this.providerFailures), lastAnswered,
      providerModels: Object.fromEntries([...this.providerModelLists].filter(([, listed]) => listed.at !== "")),
      modelChecks: Object.fromEntries(await this.heldModelChecks().catch(() => new Map())), runtimeBase });
  }

  async refreshGoal(): Promise<void> {
    const goal = await currentGoal(join(this.cwd, ".imbra-gateway")).catch(() => null);
    const held = this.document.session.extensions["imbra.app:goal"] ?? null;
    const next = goal === null ? null : canonicalJsonObject({ ...goal });
    if (JSON.stringify(held) === JSON.stringify(next)) return;
    this.document.session.extensions = { ...this.document.session.extensions, "imbra.app:goal": next };
  }

  async refreshTeamSkills(): Promise<void> {
    try {
      const catalog = await this.teamSkills.read();

      this.document.session.extensions = { ...this.document.session.extensions,
        "imbra.app:team_skills": catalog, "imbra.app:team_skills_error": null };
    } catch (error) {
      this.document.session.extensions = { ...this.document.session.extensions,
        "imbra.app:team_skills": null,
        "imbra.app:team_skills_error": { code: "team_skills_unavailable", message: error instanceof TeamSkillsError ? error.message : "Team and skills settings are unavailable. Other workspace features remain available." } };
    }
  }

  private configStamp(): { global: number; workspace: number } {
    const stamp = (path: string): number => { try { return statSync(path).mtimeMs; } catch { return 0; } };
    return { global: stamp(globalConfigPath()), workspace: stamp(join(this.cwd, ".imbra-gateway.json")) };
  }

  reloadConfigIfChanged(): boolean {
    const now = this.configStamp();
    if (now.global === this.configSeen.global && now.workspace === this.configSeen.workspace) return false;
    try {
      this.config = loadConfig(this.cwd);
      this.configSeen = now;

      this.document.session.extensions = { ...this.document.session.extensions, "imbra.app:model_classes": this.modelClassesExtension() as unknown as JsonValue };
      this.appendEventBestEffort("config.reloaded", "config", {
        summary: "The configuration changed on disk and was read again.",
        providers: this.config.providers.map((p) => p.id),
        model_classes: Object.fromEntries(Object.entries(this.config.modelClasses).map(([cls, b]) => [cls, `${b.provider}:${b.model}`])),
      });
      return true;
    } catch (error) {

      this.appendEventBestEffort("config.reload_failed", "config", { summary: error instanceof Error ? error.message : "The configuration could not be read." });
      return false;
    }
  }

  async refreshAdminExtensions(devices: readonly PairedDevice[] = []): Promise<void> {
    if (this.seeded) return;
    if (this.adminRefresh) return this.adminRefresh;
    this.adminRefreshStarted = Date.now();
    const pending = this.updateAdminExtensions(devices).finally(() => {
      if (this.adminRefresh === pending) this.adminRefresh = null;
    });
    this.adminRefresh = pending;
    return pending;
  }

  async refreshWorkbenchRead(devices: readonly PairedDevice[] = [], waitMs = 250): Promise<void> {
    if (this.seeded) return;
    this.reloadConfigIfChanged();
    await this.refreshOperationalHealth();
    await this.refreshTeamSkills();
    await this.refreshGoal();
    if (!this.adminRefresh && Date.now() - this.adminRefreshStarted < 5_000) return;
    this.document.session.extensions = { ...this.document.session.extensions,
      "imbra.app:refresh": { state: "loading" } };
    const pending = this.refreshAdminExtensions(devices).then(() => {
      this.document.session.extensions = { ...this.document.session.extensions,
        "imbra.app:refresh": { state: "ready", at: new Date().toISOString() } };
    }, () => {
      this.document.session.extensions = { ...this.document.session.extensions,
        "imbra.app:refresh": { state: "error", message: "Some workspace details could not be refreshed; the previous view is retained." } };
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([pending, new Promise<void>(resolve => { timer = setTimeout(resolve, waitMs); })]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async updateAdminExtensions(devices: readonly PairedDevice[] = []): Promise<void> {
    if (this.seeded) return;
    const began = Date.now();
    await this.refreshTeamSkills();

    if (!this.restored) {
      this.restored = true;
      await this.restoreLastRun().catch(() => false);
    }
    await this.refreshKnowledge();
    const traces = await readTraces(this.tracePath);
    const jobs = await this.jobStore.jobs().catch(() => []);
    const incumbents = await this.jobStore.incumbents().catch(() => []);

    const { models: localModels, rows: localModelRows } = await this.observeLocalModels();
    const refreshed: typeof this.document.session.extensions = {
      "imbra.app:protocol_required": CLIENT_PROTOCOL_VERSION,
      "imbra.app:execution_environments": canonicalJsonObject(executionCatalog()),

      "imbra.app:participants": listPersonas().map((persona) => ({
        agent_id: persona.name,
        display_name: persona.name,
        description: persona.description,

        capabilities: persona.tools ?? [],
        max_concurrency: 1,
        tier: persona.tier,
        model_class: persona.modelClass,
      })),

      "imbra.app:delegation": {
        max_depth: this.config.maxDelegationDepth,
        set_by: process.env["IMBRA_GATEWAY_MAX_DELEGATION_DEPTH"] != null
          ? "IMBRA_GATEWAY_MAX_DELEGATION_DEPTH in this daemon's environment"
          : "the default; set IMBRA_GATEWAY_MAX_DELEGATION_DEPTH or `maxDelegationDepth` in the config file to change it",
        summary: this.config.maxDelegationDepth === 0
          ? "Work is never handed on: every question is answered by the agent it was addressed to."
          : `Work may be handed on ${this.config.maxDelegationDepth} time${this.config.maxDelegationDepth === 1 ? "" : "s"}. ` +
            `A delegate at that limit is told to do the piece itself or hand it back.`,
      },
      "imbra.app:credentials": credentialsExtension(this.config.providers),

      "imbra.app:default_binding": defaultBindingExtension(this.config),

      "imbra.app:substitutions": (await readSubstitutions(this.substitutionPath).catch(() => [])).map((row) => ({
        provider: row.provider,
        asked: row.asked,
        served: row.served,
        first_seen: row.firstSeen,
        last_seen: row.lastSeen,
        seen: row.seen,
      })),

      "imbra.app:display_name": workspaceScope(this.cwd).replace(/^workspace:/, ""),
      "imbra.app:devices": devicesExtension(devices),

      "imbra.app:channels": await this.channelsExtension(),

      "imbra.app:corpus": corpusExtension(
        traces,
        await this.toolCalls(),
      ),

      "imbra.app:history": await historyExtension(this.importedFromHistory()).catch(() => []),

      "imbra.app:history_scraped_at": this.lastScrapedAt ?? (await this.readScrapedAt()),

      "imbra.app:recogniser": await this.recogniserExtension().catch(() => null),

      "imbra.app:configurator": configuratorExtension(traces, jobs),

      "imbra.app:tool_policy": (await this.toolPolicy()) ?? null,

      "imbra.app:calibration": {
        scope: this.evidenceScope(), target: "delegated-piece and judged-claim outcomes",
        model_id: null, dataset_id: null, split: null, method: "prequential_workspace_history", generated_at: nowIso(),
        source_receipts: await Promise.all([this.sourceReceipt(this.tracePath), this.sourceReceipt(this.judgementPath)]),
        ...calibrationExtension(traces, judgementPredictions(await readJudgements(this.judgementPath).catch(() => []))),
      },

      "imbra.app:auditor": { ...(await auditorExtension(traces)) },

      "imbra.app:ontology": {
        items: this.ontology.items,
        verdict: this.ontology.verdict,

        basis: this.ontology.basis,
        subjects: this.ontology.subjects.slice(0, 24).map((subject) => ({
          term: subject.term,
          items: subject.items,

          with: this.ontology.links
            .filter((link) => link.from === subject.term || link.to === subject.term)
            .slice(0, 4)
            .map((link) => (link.from === subject.term ? link.to : link.from)),
        })),
      },

      "imbra.app:learning": learningExtension(await this.feedbackLog.read().catch(() => [])),
      "imbra.app:routing": (await this.routingExtension().catch(() => null)) as unknown as JsonValue,

      "imbra.app:model_classes": this.modelClassesExtension(localModelRows) as unknown as JsonValue,

      "imbra.app:readers": (await this.readersExtension(localModelRows).catch(() => null)) as unknown as JsonValue,
      "imbra.app:communication": await this.communicationExtension().catch(() => null),
      "imbra.app:style_corpus": await this.styleCorpusExtension().catch(() => null),

      "imbra.app:nominations": nominationsExtension(traces),

      "imbra.app:local_models": localModelRows,

      "imbra.app:model_roster": await this.modelRoster(),

      "imbra.app:modalities": await modalitiesExtension({
        models: async () => localModels,

        vision: configuredVisionCapability(this.config) ?? await this.localVisionCapability(localModels),

        ground: async () =>
          groundState(
            (await this.fittedBinding()) ?? null,
            await knownGround(this.groundPath).catch(() => []),
            localModels.some((m) => m.capabilities.includes("embedding")),
          ),
      }),

      "imbra.app:ground_binding": await this.bindingExtension(),

      "imbra.app:stored_files": this.storedFiles as unknown as JsonValue,
      "imbra.app:index_savings": {
        ...(await this.measureSavings()),

        ...(this.indexingSaid ? { indexing: this.indexingSaid } : {}),
        ...(this.indexingNow ? { indexing_now: this.indexingNow as unknown as JsonValue } : {}),
      },

      "imbra.app:training_jobs": trainingJobsExtension(jobs, incumbents),
      "imbra.app:serving": servingExtension(incumbents),

      "imbra.app:trainer": {
        available: trainerAvailable(),
        running: this.training !== null,
        ...(this.trainingSaid ? { said: this.trainingSaid } : {}),
      },

      "imbra.app:self_training": ((): JsonValue => {
        this.replyStyleNow = this.replyStyleStanding(jobs);
        return this.selfTrainingExtension() as unknown as JsonValue;
      })(),

      "imbra.app:formats": (await this.formatsExtension().catch(() => null)) as unknown as JsonValue,
    };

    if (this.localModelsObservedAt > began) delete refreshed["imbra.app:local_models"];

    this.document.session.extensions = { ...this.document.session.extensions, ...refreshed };
  }

  seed(document: WorkbenchDocument): void {
    this.document = structuredClone(document);

    this.seeded = true;
  }

  private policyHeld: { mtimeMs: number; size: number; policy: ReturnType<typeof toolPolicyExtension> } | null = null;

  private async toolPolicy(): Promise<ReturnType<typeof toolPolicyExtension>> {
    let identity: { mtimeMs: number; size: number } | null = null;
    try {
      const { mtimeMs, size } = await stat(this.toolCallPath);
      identity = { mtimeMs, size };
    } catch {
      identity = null;
    }
    if (
      identity &&
      this.policyHeld &&
      this.policyHeld.mtimeMs === identity.mtimeMs &&
      this.policyHeld.size === identity.size
    ) {
      return this.policyHeld.policy;
    }
    const policy = toolPolicyExtension(await this.toolCalls());
    if (identity) this.policyHeld = { ...identity, policy };
    return policy;
  }

  private async toolCalls(): Promise<ToolCallExample[]> {
    try {
      const { mtimeMs, size } = await stat(this.toolCallPath);
      if (this.corpusHeld && this.corpusHeld.mtimeMs === mtimeMs && this.corpusHeld.size === size) {
        return this.corpusHeld.calls;
      }

      const calls = await readToolCalls(this.toolCallPath);

      this.corpusHeld = { mtimeMs, size, calls };
      return calls;
    } catch {
      this.corpusHeld = null;
      return [];
    }
  }

  private async promotedSpecialist(): Promise<
    ((task: string, tools: readonly string[]) => Promise<{ name: string; input: Record<string, unknown> } | null>) | null
  > {
    if (!canServeAdapters()) return null;
    const incumbents = await this.jobStore.incumbents().catch(() => []);
    const reasoner = incumbents.find((row) => row.specialist === "tool-call-reasoner");
    const formatter = incumbents.find((row) => row.specialist === "tool-call-formatter");
    const held = reasoner ?? formatter;
    if (!held?.adapter) return null;

    const asReasoner = held === reasoner;
    return async (task, tools) => {
      const prompt = asReasoner ? reasonedPrompt(task, tools) : formatterPrompt(task, tools);
      const reply = await askAdapter(
        { adapter: held.adapter as string, base: held.base },
        prompt,

        { maxTokens: asReasoner ? REASONED_EVAL_TOKENS : 128 },
      ).catch(() => null);
      return reply === null ? null : callIn(reply);
    };
  }

  private async importConversations(command: CommandEnvelope): Promise<CommandReceipt> {
    const asked = command.payload["sessions"];
    const maxSessions = typeof asked === "number" && asked > 0 ? Math.floor(asked) : 25;
    const store = join(this.cwd, ".imbra-gateway", "knowledge");
    const source = createFileKnowledgeSource(store);
    const sink = createFileKnowledgeSink(store, source);

    const stored = await source.listItems!().catch(() => []);
    const held = new Set(stored.map((item) => item.id));

    const byTranscript = new Map<string, string[]>();
    for (const item of stored) {
      const path = (item.payload as { path?: unknown } | undefined)?.path;
      if (typeof path !== "string" || !path.endsWith(".jsonl")) continue;
      byTranscript.set(path, [...(byTranscript.get(path) ?? []), item.id]);
    }
    const producedFor = new Map<string, Set<string>>();
    const retire = new Set<string>();

    let sessions = 0;
    let exchanges = 0;
    let added = 0;
    let reasoningAdded = 0;
    let credentialsRemoved = 0;
    const contributions: ReturnType<typeof conversationContributions> = [];
    for (const historySource of defaultHistorySources()) {
      for await (const session of readHistory(historySource, { maxSessions })) {
        sessions += 1;
        const spoken = conversationContributions(session, { root: rootId(historySource.root) });
        exchanges += new Set(spoken.map((c) => String((c.payload as Record<string, unknown>)["content_hash"]))).size;

        const reasoned = reasoningContributions(session, { root: rootId(historySource.root) });
        const pieces = [...spoken, ...reasoned];

        const mine = producedFor.get(session.path) ?? new Set<string>();
        for (const piece of pieces) mine.add(piece.id);
        producedFor.set(session.path, mine);
        for (const piece of pieces) {
          if (held.has(piece.id)) continue;
          held.add(piece.id);

          const found = (piece.payload as Record<string, unknown>)["credentials_removed"];
          if (typeof found === "number") credentialsRemoved += found;
          contributions.push(piece);
          if ((piece.payload as Record<string, unknown>)["records"] === "reasoning") reasoningAdded += 1;
        }
      }
    }

    for (const [path, produced] of producedFor) {
      for (const id of byTranscript.get(path) ?? []) {
        if (!produced.has(id)) retire.add(id);
      }
    }

    if (contributions.length > 0 || retire.size > 0) {
      const base = await sink.currentBundle();

      const producedBy = "runtime:indexer";
      await sink.applyDelta(
        validateKnowledgeDeltaProposal(base, {
          base_bundle_id: base.id,
          base_revision: base.revision ?? 1,
          produced_by: producedBy,
          add_items: contributions.map((c) => itemFromContribution(c, producedBy)),
          ...(retire.size > 0 ? { supersede_item_ids: [...retire] } : {}),
          schema_version: KNOWLEDGE_EXCHANGE_SCHEMA_VERSION,
        }),
      );
      added = contributions.length;
    }

    await this.refreshKnowledge(true);
    await this.appendEvent("history.conversations_imported", "history", {
      sessions,
      exchanges,
      passages_added: added,

      passages_retired: retire.size,

      reasoning_stored: reasoningAdded,

      credentials_removed: credentialsRemoved,
    });
    this.document.execution.revision += 1;

    const receipt: CommandReceipt = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,
      state: "applied",
      revision: this.document.execution.revision,
    };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  async scrapeHistory(): Promise<{ sessions: number; added: number; since: string | null }> {
    const since = this.lastScrapedAt ?? (await this.readScrapedAt());
    let credentialsRemoved = 0;
    const offering = builtinTools.map((tool) => tool.name);
    const held = new Set((await this.toolCalls()).map(exampleKey));
    let sessions = 0;
    let added = 0;
    const reasons = new Map<string, string>();

    for (const source of defaultHistorySources()) {
      for await (const session of readHistory(source, { ...(since ? { since } : {}), maxSessions: 40 })) {
        sessions += 1;

        const examples = examplesFrom(session, { modelClass: "frontier", model: session.harness, offering }).map((e) => {
          const { value, hits } = redactDeep(e, credentialRules());
          credentialsRemoved += hits;
          return value as typeof e;
        });
        for (const example of examples) {
          if (example.reasoning) reasons.set(exampleKey(example), example.reasoning);
        }
        const fresh = examples.filter((example) => {
          const key = exampleKey(example);
          if (held.has(key)) return false;
          held.add(key);
          return true;
        });
        if (fresh.length > 0) {
          await mkdir(dirname(this.toolCallPath), { recursive: true });

          await appendFile(
            this.toolCallPath,
            fresh.map((e) => JSON.stringify({ ...e, from: sessionId(session) })).join("\n") + "\n",
            "utf8",
          );
          added += fresh.length;
        }
      }
    }

    await enrichWithReasoning(this.toolCallPath, reasons, {
      readCorpus: (path) => readToolCalls(path).catch(() => []),
      writeCorpus: async (path, examples) => {
        const staging = `${path}.rewriting`;
        await writeFile(staging, examples.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8");
        await rename(staging, path);
      },
    }).catch(() => null);

    this.lastScrapedAt = new Date().toISOString();
    await this.writeScrapedAt(this.lastScrapedAt);
    if (added > 0 || sessions > 0) {
      await this.appendEventBestEffort("history.scraped", "history", {
        sessions,
        added,
        since: since ?? null,

        credentials_removed: credentialsRemoved,
      });
    }
    return { sessions, added, since };
  }

  private history: { exchanges: number; reasoning: number } = { exchanges: 0, reasoning: 0 };

  private storedFiles: StoredFiles | null = null;

  private importedFromHistory(): { exchanges: number; reasoning: number } {
    return this.history;
  }

  private async narrationSeen(): Promise<Map<string, { at: string; runs: number }>> {
    if (this.narration !== null) return this.narration;
    const out = new Map<string, { at: string; runs: number }>();
    try {
      const raw = await readFile(this.narrationPath, "utf8");
      for (const line of raw.split("\n")) {
        if (line.trim() === "") continue;
        try {
          const held = JSON.parse(line) as { model?: unknown; at?: unknown };
          if (typeof held.model !== "string" || held.model === "" || typeof held.at !== "string") continue;
          const before = out.get(held.model);

          out.set(held.model, { at: held.at, runs: (before?.runs ?? 0) + 1 });
        } catch {

        }
      }
    } catch {

    }
    this.narration = out;
    return out;
  }

  private async recordNarration(model: string, recovered: boolean): Promise<void> {
    const at = new Date().toISOString();
    const held = await this.narrationSeen();
    held.set(model, { at, runs: (held.get(model)?.runs ?? 0) + 1 });
    try {
      await mkdir(dirname(this.narrationPath), { recursive: true });
      await appendFile(this.narrationPath, `${JSON.stringify({ model, at, recovered })}\n`, "utf8");
    } catch {

    }
  }

  private async fittedBinding(): Promise<Awaited<ReturnType<typeof loadBinding>>> {
    if (this.binding === undefined) this.binding = await loadBinding(this.bindingPath).catch(() => null);
    return this.binding;
  }

  private async bindingExtension(): Promise<{
    fitted: boolean;
    pairs: number;
    recall_at_1: number | null;
    chance: number | null;
    verdict: string;
    fitted_at: string | null;
    sheets: number;
    tiles: number;
    names: number;

    features_at: string | null;
  }> {
    const binding = await this.fittedBinding();
    const ground = await knownGround(this.groundPath).catch(() => []);

    if (!this.featuresSynced) {
      this.featuresSynced = true;
      void syncFeatures(this.mapsDir, ground).catch(() => undefined);
    }
    const sheets = ground.filter((g) => (g.features?.length ?? 0) > 0).length;
    const tiles = ground.filter((g) => g.where !== null && (g.bands ?? 0) >= MEASUREMENT_BANDS).length;
    const names = overlaps(ground).reduce((n, o) => n + o.names, 0);
    return {
      fitted: binding !== null,
      pairs: binding?.fittedOn ?? 0,
      recall_at_1: binding?.quality.recallAt1 ?? null,
      chance: binding?.quality.chance ?? null,
      verdict:
        binding?.quality.verdict ??
        groundState(null, ground, true).missing ??
        "Nothing georeferenced has been read into this workspace yet.",
      fitted_at: binding?.fittedAt ?? null,
      sheets,
      tiles,
      names,

      features_at: sheets > 0 ? this.mapsDir : null,
    };
  }

  private async fitGround(command: CommandEnvelope): Promise<CommandReceipt> {
    const ground = await knownGround(this.groundPath).catch(() => []);

    const model = await this.anEmbeddingModel();
    if (model === undefined) {
      await this.appendEvent("ground.bound", "ground", {
        ok: false,
        pairs: 0,
        because: "No embedding model is installed, so there is no text space to bind ground into.",
      });
      this.document.execution.revision += 1;
      const refused: CommandReceipt = {
        command_id: command.command_id,
        idempotency_key: command.idempotency_key,
        state: "applied",
        revision: this.document.execution.revision,
      };
      this.commandReceipts.set(command.idempotency_key, refused);
      return refused;
    }
    const outcome = await fitGroundBinding(ground, async (texts) => embed([...texts], { model }));
    if (outcome.ok && outcome.binding) {
      await saveBinding(this.bindingPath, outcome.binding, outcome.from);

      this.binding = await loadBinding(this.bindingPath).catch(() => null);
    }
    await this.appendEvent("ground.bound", "ground", {
      ok: outcome.ok,
      pairs: outcome.pairs,
      because: outcome.because,
      ...(outcome.from ? { from: outcome.from } : {}),
    });
    this.document.execution.revision += 1;
    const receipt: CommandReceipt = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,
      state: "applied",
      revision: this.document.execution.revision,
    };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private async readScrapedAt(): Promise<string | null> {
    try {
      const held = JSON.parse(await readFile(this.scrapedAtPath, "utf8")) as { at?: unknown };
      return typeof held.at === "string" && held.at !== "" ? held.at : null;
    } catch {
      return null;
    }
  }

  private async writeScrapedAt(at: string): Promise<void> {
    try {
      await mkdir(dirname(this.scrapedAtPath), { recursive: true });
      await writeFile(this.scrapedAtPath, JSON.stringify({ at }), "utf8");
    } catch {

    }
  }

  startScraping(everyMs = 15 * 60_000): void {
    if (this.scraping !== null) return;

    const tick = (): void => {
      const running = this.scrapeHistory().catch(() => undefined);
      this.scrapeInFlight = running;

      void running.finally(() => {
        if (this.scrapeInFlight === running) this.scrapeInFlight = null;
      });
    };
    this.scraping = setInterval(tick, everyMs);
    this.scraping.unref?.();
    tick();
  }

  async stopScraping(): Promise<void> {
    if (this.scraping !== null) {
      clearInterval(this.scraping);
      this.scraping = null;
    }

    const running = this.scrapeInFlight;
    if (running) await running;
  }

  private readonly workerRosters = new Map<string, WorkerRoster>();

  private async appendEvent(
    eventType: string,
    subjectId: string,
    payload: unknown,
    artifacts: ArtifactRef[] = [],
    extensions: Extensions = {},
  ): Promise<void> {
    const parent = this.modelRunParents.get(subjectId);

    this.flushChatter(subjectId);
    if (parent && payload && typeof payload === "object" && !Array.isArray(payload)) payload = { ...payload, parent_run_id: parent };
    this.runSubjectRevision += 1;
    const event = await this.eventLog.append({
      eventType,
      subjectId,
      subjectRevision: this.runSubjectRevision,
      payload: canonicalJsonObject(JSON.parse(JSON.stringify(payload ?? {})), "event payload"),
      causationId: this.causation.getStore() ?? null,
      artifacts,
      extensions,
    });

    const workerRun = parent ?? subjectId;
    if (eventType.startsWith("delegation_") || eventType === "run.stopped" || eventType === "run.finished") {
      let roster = this.workerRosters.get(workerRun);
      if (!roster) {
        roster = new WorkerRoster();
        this.workerRosters.set(workerRun, roster);
        if (this.workerRosters.size > 32) this.workerRosters.delete(this.workerRosters.keys().next().value!);
      }
      if (roster.apply(event)) this.document.session.extensions["imbra.app:workers"] = canonicalJsonObject({
        run_id: workerRun, workers: roster.snapshot(),
      }, "worker roster");
    }
    this.document.session.event_cursor = this.eventLog.cursorFor(event.sequence);

    this.document.event_page = await this.eventLog.recentPage(RECENT_EVENT_PAGE_SIZE);

    for (const listener of this.watchers) {
      try {
        listener(event);
      } catch {

      }
    }
  }

  watch(listener: (event: EventEnvelope) => void): () => void {
    this.watchers.add(listener);
    return () => {
      this.watchers.delete(listener);
    };
  }

  async recordExternalToolCall(input: {
    runId: string;
    callId: string;
    tool: string;
    args: Record<string, unknown>;
    result: Record<string, unknown>;
    ok: boolean;
    modality?: string;
    startedAtSeconds?: number;
    durationSeconds?: number;
  }): Promise<void> {
    if (input.runId === "run-none" || input.runId !== this.document.execution.run_id) {
      throw new GatewayCommandError(409, "run_changed", "The research run changed before this tool result could be attached.");
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:\/-]{0,255}$/.test(input.callId)) {
      throw new GatewayCommandError(422, "invalid_tool_call", "The tool-call identity is invalid.");
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(input.tool)) {
      throw new GatewayCommandError(422, "invalid_tool_call", "The tool name is invalid.");
    }
    if (input.modality !== undefined && !/^[a-z][a-z0-9_-]{0,63}$/.test(input.modality)) {
      throw new GatewayCommandError(422, "invalid_tool_call", "The tool modality is invalid.");
    }
    for (const value of [input.startedAtSeconds, input.durationSeconds]) {
      if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
        throw new GatewayCommandError(422, "invalid_tool_call", "Tool timing must be a nonnegative finite number.");
      }
    }
    const args = canonicalJsonObject(JSON.parse(JSON.stringify(input.args)), "tool arguments");
    const result = canonicalJsonObject(JSON.parse(JSON.stringify(input.result)), "tool result");
    const serialized = JSON.stringify(result);
    if (Buffer.byteLength(serialized) > 8 * 1024 * 1024) {
      throw new GatewayCommandError(413, "tool_result_too_large", "The tool result is too large to retain in the event history.");
    }

    const answer = typeof result["answer"] === "string" ? result["answer"].slice(0, 8_000) : undefined;
    const compatibilityOutput = JSON.stringify({
      status: typeof result["status"] === "string" ? result["status"] : input.ok ? "completed" : "failed",
      ...(answer === undefined ? {} : { answer }),
      session_id: typeof result["session_id"] === "string" ? result["session_id"] : null,
      map_layer_count: Array.isArray(result["map_layers"]) ? result["map_layers"].length : 0,
      artifact_count: Array.isArray(result["artifacts"]) ? result["artifacts"].length : 0,
      visualization_count: Array.isArray(result["visualizations"]) ? result["visualizations"].length : 0,
    });
    await this.appendEvent("tool_call", input.runId, {
      type: "tool_call",
      id: input.callId,
      name: input.tool,
      input: args,
      requested_by: "user",
    });
    const projected = {
      call_id: input.callId,
      tool: input.tool,
      args,
      result,
      ok: input.ok,
      modality: input.modality ?? null,
      started_at_s: input.startedAtSeconds ?? null,
      duration_s: input.durationSeconds ?? null,
    };
    await this.appendEvent(
      "tool_result",
      input.runId,
      { type: "tool_result", id: input.callId, name: input.tool, output: compatibilityOutput, isError: !input.ok },
      [],
      { "imbra.app:tool_call": projected },
    );
  }

  private appendEventBestEffort(eventType: string, subjectId: string, payload: unknown): void {

    const text = CHATTER.has(eventType) && payload !== null && typeof payload === "object" ? (payload as { text?: unknown }).text : undefined;
    if (typeof text === "string") {
      const held = this.chatter.get(subjectId);
      if (held && held.type === eventType && held.text.length + text.length <= CHATTER_MOST) {
        held.text += text;
        return;
      }
      this.flushChatter(subjectId);
      this.chatter.set(subjectId, { type: eventType, text, timer: setTimeout(() => this.flushChatter(subjectId), CHATTER_WAIT_MS) });
      return;
    }
    this.writeBestEffort(eventType, subjectId, payload);
  }

  private readonly chatter = new Map<string, { type: string; text: string; timer: ReturnType<typeof setTimeout> }>();

  private flushChatter(subjectId: string): void {
    const held = this.chatter.get(subjectId);
    if (!held) return;
    this.chatter.delete(subjectId);
    clearTimeout(held.timer);
    this.writeBestEffort(held.type, subjectId, { type: held.type, text: held.text });
  }

  private writeBestEffort(eventType: string, subjectId: string, payload: unknown): void {
    this.appendEvent(eventType, subjectId, payload).catch((error: unknown) => {
      if (subjectId === this.activeRunId || this.modelRunParents.get(subjectId) === this.activeRunId) {
        this.durabilityFailure = error instanceof EventLogError ? error : new EventLogError("A run event could not be saved.", "event_history_unavailable", 503, "retry");
        this.stopping.get(this.activeRunId ?? subjectId)?.abort();
      }
      void this.refreshOperationalHealth();
      console.error(`imbra-gateway daemon: failed to append event ${JSON.stringify(eventType)}:`, error);
    });
  }

  async submitCommand(command: CommandEnvelope): Promise<CommandReceipt> {
    const result = this.commandQueue.then(async () => {
      if (command.command_type === "problem.submit") {

        this.reloadConfigIfChanged();

        let recorded: Awaited<ReturnType<typeof this.eventLog.submissionForKey>>;
        try { recorded = await this.eventLog.submissionForKey(command.idempotency_key); }
        catch (error) { await this.failSubmission(command.command_id, error); throw error; }
        if (recorded && (recorded.payload["request_digest"] !== undefined || command.payload["model_targets"] !== undefined)) {
          const digest = hashArtifact(JSON.stringify(canonicalJsonObject({ payload: command.payload, authority: command.authority,
            target_id: command.target_id, scope: command.scope })));
          if (recorded.payload["request_digest"] !== digest) throw new GatewayCommandError(409, "idempotency_conflict", "This request key already belongs to a different message or model selection. Keep the draft and send it as a new request.");
          return { command_id: recorded.causation_id ?? command.command_id, idempotency_key: command.idempotency_key,
            state: "accepted", revision: 1 };
        }
      }
      const cached = this.commandReceipts.get(command.idempotency_key);
      if (cached && command.command_type !== "team.agent.save" && command.command_type !== "library.skill.save") return cached;
      try {
        if (command.command_type === "problem.submit" && this.activeRunId !== null) {

          const holding = (this.document.problem?.objective ?? "").replace(/\s+/g, " ").trim();
          const named = holding ? `: \u201c${holding.slice(0, 80)}${holding.length > 80 ? "\u2026" : ""}\u201d` : "";
          throw new GatewayCommandError(
            409,
            "run_busy",
            `Another run is active${named}. Wait for it to finish or stop it before sending a new question.`,
          );
        }
        return await this.causedBy(command.command_id, async () => {
          try { return await this.dispatchCommand(command); }
          catch (error) {
            if (error instanceof TeamSkillsError) throw new GatewayCommandError(error.status, error.code, error.message);
            throw error;
          }
        });
      } catch (error) {
        if (command.command_type === "problem.submit") await this.failSubmission(command.command_id, error);
        throw error;
      }
    });
    this.commandQueue = result.catch(() => undefined);
    return result;
  }

  private async dispatchCommand(command: CommandEnvelope): Promise<CommandReceipt> {
    if (command.command_type === "team.agent.save" || command.command_type === "library.skill.save") {
      const kind = command.command_type === "team.agent.save" ? "agent" : "skill";
      const revision = await this.teamSkills.save(kind, command.payload, command.idempotency_key);
      const replayed = this.commandReceipts.get(command.idempotency_key);
      if (replayed) return replayed;
      await this.appendEvent(command.command_type, String(command.payload[kind === "agent" ? "agent_id" : "skill_id"]), {
        revision, idempotency_key: command.idempotency_key,
      });
      await this.refreshTeamSkills();
      const receipt: CommandReceipt = { command_id: command.command_id, idempotency_key: command.idempotency_key, state: "accepted", revision };
      this.commandReceipts.set(command.idempotency_key, receipt);
      return receipt;
    }
    if (command.command_type === "team.agent.delete" || command.command_type === "library.skill.delete") {
      const kind = command.command_type === "team.agent.delete" ? "agent" : "skill";
      const revision = await this.teamSkills.remove(kind, command.payload, command.idempotency_key);
      const replayed = this.commandReceipts.get(command.idempotency_key);
      if (replayed) return replayed;
      await this.appendEvent(kind === "agent" ? "team.agent.deleted" : "library.skill.deleted",
        String(command.payload[kind === "agent" ? "agent_id" : "skill_id"]), { revision, idempotency_key: command.idempotency_key });
      await this.refreshTeamSkills();
      const receipt: CommandReceipt = { command_id: command.command_id, idempotency_key: command.idempotency_key, state: "applied", revision };
      this.commandReceipts.set(command.idempotency_key, receipt);
      return receipt;
    }
    if (command.command_type === "goal.set" || command.command_type === "goal.clear") {

      const replayed = this.commandReceipts.get(command.idempotency_key);
      if (replayed) return replayed;
      const root = join(this.cwd, ".imbra-gateway");
      let goal: Goal | null = null;
      if (command.command_type === "goal.set") {
        goal = readGoal({ ...command.payload, setAt: new Date().toISOString() });
        if (goal === null) throw new GatewayCommandError(422, "invalid_goal", "A goal needs words: say what this workspace is trying to do.");
      }
      const kept = await setGoal(root, goal);
      await this.appendEvent(command.command_type, "goal", {
        ...(kept ? { text: kept.text, set_at: kept.setAt } : { cleared: true }),
        idempotency_key: command.idempotency_key,
      });
      this.document.session.extensions = { ...this.document.session.extensions, "imbra.app:goal": kept === null ? null : canonicalJsonObject({ ...kept }) };

      const receipt: CommandReceipt = { command_id: command.command_id, idempotency_key: command.idempotency_key, state: "accepted", revision: 0 };
      this.commandReceipts.set(command.idempotency_key, receipt);
      return receipt;
    }
    if (command.command_type === "config.model_classes.set") {
      return this.setModelClasses(command);
    }
    if (command.command_type === "config.readers.set") {
      return this.setReaders(command);
    }
    if (command.command_type === "config.routing_trials.set") {
      return this.setRoutingTrials(command);
    }
    if (command.command_type === "config.providers.remove") {
      return this.removeConfiguredProvider(command);
    }
    if (command.command_type === "knowledge.delete") {
      return this.retireKnowledgeItem(command);
    }
    if (command.command_type === "feedback.verdict") {
      return this.recordVerdict(command);
    }
    if (command.command_type === "feedback.set_aside") {
      return this.setRunAside(command);
    }
    if (command.command_type === "format.teach") {
      return this.teachFormat(command);
    }
    if (command.command_type === "format.approve" || command.command_type === "format.discard") {
      return this.decideFormat(command);
    }
    if (command.command_type === "routing.fit") {
      return this.fitMessageRouter(command);
    }
    if (command.command_type === "feedback.withdraw") {
      return this.withdrawPreference(command);
    }
    if (command.command_type === "training.start") {
      return this.startTraining(command);
    }
    if (command.command_type === "training.rollback") {
      return this.rollbackSpecialist(command);
    }
    if (command.command_type === "corpus.rebuild") {
      return this.rebuildToolCorpus(command);
    }
    if (command.command_type === "corpus.export") {
      return this.exportCorpus(command);
    }
    if (command.command_type === "corpus.import") {
      return this.importCorpus(command);
    }
    if (command.command_type === "history.import") {
      return this.importHarnessHistory(command);
    }

    if (command.command_type === "history.import_conversations") {
      return this.importConversations(command);
    }
    if (command.command_type === "ground.fit") {
      return this.fitGround(command);
    }
    if (command.command_type === "optical.measure") {
      return this.measureRecogniser(command);
    }
    if (command.command_type === "knowledge.correct") {
      return this.correctKnowledgeItem(command);
    }
    if (command.command_type === "run.stop") {
      return this.stopRun(command);
    }
    if (command.command_type === "run.pause" || command.command_type === "run.resume") {
      return this.holdRun(command);
    }
    if (command.command_type === "run.approval") return this.changeRunApproval(command);
    if (command.command_type === "run.steer") {
      return this.steerRun(command);
    }
    if (command.command_type === "approval.stand") {
      return this.standApproval(command);
    }
    if (command.command_type === "channel.revoke") {
      return this.revokeChannel(command);
    }
    if (command.command_type !== "problem.submit") {
      throw new GatewayCommandError(422, "unsupported_command", `command type ${command.command_type} is not implemented`);
    }
    const objective = typeof command.payload["objective"] === "string" ? (command.payload["objective"] as string).trim() : "";
    if (!objective) throw new GatewayCommandError(422, "invalid_problem", "Objective is required.");

    const wallRaw = command.payload["wall_seconds"];
    let wallSeconds: number | undefined;
    if (wallRaw !== undefined && wallRaw !== null) {
      if (typeof wallRaw !== "number" || !Number.isInteger(wallRaw) || wallRaw < 1) {
        throw new GatewayCommandError(422, "invalid_problem", "wall_seconds must be a positive integer.");
      }
      wallSeconds = wallRaw;
    }

    const costRaw = command.payload["cost_limit"];
    let costLimit: number | undefined;
    if (costRaw !== undefined && costRaw !== null) {
      if (typeof costRaw !== "number" || !Number.isFinite(costRaw) || costRaw <= 0) {
        throw new GatewayCommandError(422, "invalid_problem", "cost_limit must be a positive number.");
      }
      costLimit = costRaw;
    }
    const operation = command.payload["model_operation"];
    if (operation !== undefined && operation !== "image_generation") throw new GatewayCommandError(422, "model_operation_unsupported", "The selected model operation is not supported.");
    if (operation === "image_generation" && (typeof command.payload["model"] !== "string" ||
      ["model_connection_id", "model_connection_revision", "model_targets", "route", "agent_id", "agent_revision", "skills"].some(key => command.payload[key] !== undefined))) {
      throw new GatewayCommandError(422, "invalid_model_operation", "Picture generation requires one exact picture model and cannot use text model targets, routing, agents or skills.");
    }
    let executionEnvironment: ExecutionSelection | undefined;
    if (command.payload["execution_environment"] !== undefined) {
      try { executionEnvironment = admitExecution(command.payload["execution_environment"]); }
      catch (error) { throw new GatewayCommandError(422, "invalid_execution_environment", (error as Error).message); }
      if (command.payload["must_stay_local"] === true && ["vm", "cloud"].includes(executionEnvironment.profile.kind)) throw new GatewayCommandError(422, "execution_locality", "Choose a local execution environment for a local-only question.");
    }
    let teamExecution: TeamExecution | undefined, projectRepository: GitProject | undefined;
    try {
      teamExecution = readTeamExecution(command.payload["team_execution"], this.config);
      if (teamExecution) {
        if (!executionEnvironment || executionEnvironment.profile.kind === "host") throw new Error("Choose an isolated execution environment for a code project or specialist team.");
        if (["agent_id", "model_targets", "model_operation", "persona", "route"].some(k => command.payload[k] !== undefined)) throw new Error("Team execution requires an exact primary or default model; remove managed agents, comparisons, picture generation, legacy personas and automatic routes.");
        if (teamExecution.mode === "heterogeneous" && command.payload["model_connection_id"] !== undefined) throw new Error("Use configured provider models for heterogeneous teams; managed connection bindings are not supported yet.");
        if (teamExecution.project_id) {
          if (Array.isArray(command.payload["attachments"]) && command.payload["attachments"].length) throw new Error("Code projects currently use their tracked files; submit attachments in a separate question.");
          projectRepository = await this.codeProjects.open(teamExecution.project_id);
        }
      }
    } catch (error) { throw new GatewayCommandError(422, "invalid_team_execution", (error as Error).message); }
    if (executionEnvironment?.workingDirectory && command.payload["agent_id"]) throw new GatewayCommandError(422, "agent_working_folder", "Working folders require a model chat; managed agents retain their configured file permissions.");
    const executionSnapshot = executionEnvironment ? { protocol: "imbra.execution/1", profile: executionEnvironment.profile.id,
      label: executionEnvironment.profile.label, kind: executionEnvironment.profile.kind, revision: executionEnvironment.revision,
      approval: executionEnvironment.approval,
      ...(executionEnvironment.workingDirectory ? { working_directory: executionEnvironment.workingDirectory } : {}) } : undefined;
    const targetSelections = readModelTargets(command.payload);
    const modelConnection = await this.connections.resolveModel(command.payload);
    const runConfiguration = await this.teamSkills.resolve(command.payload);
    if (runConfiguration?.agent && (command.payload["persona"] !== undefined ||
      (command.payload["attachments"] !== undefined && (!Array.isArray(command.payload["attachments"]) || command.payload["attachments"].length > 0)))) {
      throw new TeamSkillsError(422, "invalid_team_skills", "Managed agents cannot use legacy personas or attachments. Remove the attachment or choose the standard agent.");
    }
    const personaName = teamExecution && teamExecution.mode !== "single" ? "lead" : typeof command.payload["persona"] === "string" ? (command.payload["persona"] as string) : undefined;

    const route = command.payload["route"];
    if (route !== undefined && route !== "cheap" && route !== "fast") {
      throw new GatewayCommandError(422, "invalid_problem", `unknown routing mode "${String(route)}"`);
    }

    const attachedRaw = command.payload["attachments"];
    const attached = Array.isArray(attachedRaw)
      ? attachedRaw.filter((a): a is string => typeof a === "string" && a !== "")
      : [];

    const localOnly = command.payload["must_stay_local"] === true;

    let knowledgeScope: KnowledgeScope;
    try {
      knowledgeScope = readKnowledgeScope(command.payload["knowledge_scope"]);
    } catch (error) {
      throw new GatewayCommandError(422, "invalid_problem", (error as Error).message);
    }

    let conversation: ConversationContext;
    try {
      const ids = readConversationRuns(command.payload["conversation_run_ids"]);
      const omitted = command.payload["conversation_omitted_runs"] ?? 0;
      if (!Number.isSafeInteger(omitted) || (omitted as number) < 0) throw new Error("conversation_omitted_runs must be a nonnegative integer.");
      const window = modelConnection?.snapshot.capabilities?.context_window ?? this.config.contextLimits.frontier ?? 128_000;
      conversation = compileConversationContext(ids, ids.length ? await this.eventLog.eventsForSubjects(ids) : [],
        Math.min(24_000, Math.max(0, Math.floor(window * 1.2))), omitted as number);
    } catch (error) {
      throw new GatewayCommandError(422, "conversation_context_unavailable", (error as Error).message);
    }

    const previousRaw = command.payload["previous_objective"];
    if (previousRaw !== undefined && previousRaw !== null && typeof previousRaw !== "string") {
      throw new GatewayCommandError(422, "invalid_problem", "previous_objective must be a string.");
    }
    const previousObjective =
      typeof previousRaw === "string" && previousRaw.trim() !== "" ? previousRaw.trim() : undefined;

    const typedRaw = command.extensions?.["imbra.app:typed_text"];
    if (typedRaw !== undefined && typeof typedRaw !== "string") {
      throw new GatewayCommandError(422, "invalid_problem", "imbra.app:typed_text must be a string.");
    }
    const typed = typeof typedRaw === "string" ? typedRaw.trim().slice(0, TYPED_CHARS) : null;

    const addressedRaw = command.payload["model"];
    if (addressedRaw !== undefined && typeof addressedRaw !== "string") {
      throw new GatewayCommandError(422, "invalid_problem", "model must be a string.");
    }

    const providerNamed = typeof addressedRaw === "string" &&
      !this.config.providers.some(p => p.defaultModel === addressedRaw)
      ? this.config.providers.find(p => p.id === addressedRaw && typeof p.defaultModel === "string" && p.defaultModel.trim() !== "")
      : undefined;

    const providerAndModel = typeof addressedRaw === "string" && providerNamed === undefined && addressedRaw.includes(":")
      && !this.config.providers.some(p => p.defaultModel === addressedRaw)
      ? (() => {
          const cut = addressedRaw.indexOf(":");
          const provider = this.config.providers.find(p => p.id === addressedRaw.slice(0, cut) && p.local !== true);
          const model = addressedRaw.slice(cut + 1).trim();
          return provider && model !== "" ? { provider, model } : undefined;
        })()
      : undefined;
    const addressed = providerAndModel ? providerAndModel.model : (providerNamed?.defaultModel ?? addressedRaw);

    const matchingPictures = typeof addressed === "string"
      ? (await this.pictureModels().catch(() => [])).filter(entry => entry.model === addressed) : [];
    if (matchingPictures.length > 1) throw new GatewayCommandError(422, "model_selection_ambiguous", "More than one picture model has that name. Give the roster entries distinct names before selecting one.");
    const picture = matchingPictures[0];
    if (operation === "image_generation" && !picture) throw new GatewayCommandError(422, "model_operation_unavailable", "That picture model is no longer available in the current catalog. Refresh Models and select it again.");
    if (picture && (runConfiguration?.agent || runConfiguration?.skills.length)) throw new TeamSkillsError(422, "invalid_team_skills", "Agent and skill selections require a chat model, not an image-generation model.");
    if (picture?.available === false) {
      throw new GatewayCommandError(422, "invalid_problem", `${picture.model} cannot make a picture here. ${picture.because ?? ""}`.trim());
    }
    if (typeof addressed === "string" && picture === undefined && providerAndModel === undefined) {
      const unknown = await this.notAModelHere(addressed);
      if (unknown) throw new GatewayCommandError(422, "invalid_problem", unknown);
    }
    if (personaName && !getPersona(personaName)) {
      throw new GatewayCommandError(422, "invalid_problem", `Unknown persona "${personaName}".`);
    }

    let drawing = picture;
    let drawingBecause: string | undefined;
    if (
      drawing === undefined && !teamExecution && operation === undefined && addressed === undefined && targetSelections === undefined &&
      modelConnection === undefined && !runConfiguration?.agent && !runConfiguration?.skills.length &&
      conversation.runIds.length === 0 && asksForPicture(objective)
    ) {
      const able = (await this.pictureModels().catch(() => [])).filter(entry => entry.available !== false);
      if (able[0] !== undefined) {
        drawing = able[0];
        drawingBecause = "you asked for a picture, and this is what makes pictures on this machine";
      }
    }

    const targetBindings = targetSelections ? await admitModelTargets(targetSelections, this.connections, localOnly,
      model => this.admitLegacyModel(model)) : undefined;
    const legacyBinding = providerAndModel
      ? this.admitProviderModel(providerAndModel.provider, providerAndModel.model)
      : typeof addressed === "string" && !picture ? await this.admitLegacyModel(addressed) : undefined;

    const teamSnapshot = teamExecution ? { ...teamExecution, ...(teamExecution.bindings ? { bindings: Object.fromEntries(Object.entries(teamExecution.bindings).map(([role, b]) => [role, { provider: publicTeamProvider(b.provider), model: b.model }])) } : {}) } : undefined;
    const problemId = `problem-${randomUUID()}`;
    const runId = `run-${randomUUID()}`;
    const group = targetBindings ? modelResponses(runId, problemId, command.command_id, targetBindings,
      targetBindings.map(() => `run-${randomUUID()}`)) : undefined;

    const managedAuthority = runConfiguration?.agent ? buildAuthority({
      principals: [runConfiguration.agent.agent_id],
      readable_scopes: runConfiguration.agent.permissions.allowed_tools.length ? [workspaceScope(this.cwd)] : [],
      writable_scopes: [], allowed_effects: runConfiguration.agent.permissions.allowed_tools.length ? ["pure", "read"] : ["pure"], approvals: [],
    }) : undefined;
    if (managedAuthority?.allowed_effects.includes("read") && command.authority &&
      (!command.authority.allowed_effects?.includes("read") || !command.authority.readable_scopes?.includes(workspaceScope(this.cwd)))) {
      throw new GatewayCommandError(403, "agent_authority_denied", "This command cannot grant the selected agent workspace read access. Refresh the gateway authority before retrying.");
    }
    const preparedProblem = rootProblem({
      problemId,
      objective,
      cwd: this.cwd,
      config: this.config,
      ...(wallSeconds !== undefined ? { wallSeconds } : {}),
      ...(costLimit !== undefined ? { costLimit } : {}),
      ...(personaName ? { persona: getPersona(personaName)! } : {}),

      ...(managedAuthority ? { authority: command.authority ? narrowerOf(managedAuthority, command.authority) : managedAuthority }
        : command.authority ? { authority: narrowerOf(authorityFor(getPersona(personaName ?? ""), this.cwd), command.authority) } : {}),
    });
    await this.appendEvent("problem.submitted", runId, { problem_id: problemId, objective,
      persona: personaName ?? null, idempotency_key: command.idempotency_key,
      ...(executionSnapshot ? { execution_environment: executionSnapshot } : {}),
      ...(teamSnapshot ? { team_execution: teamSnapshot } : {}),

      ...(attached.length > 0 ? { attachments: attached.slice(0, 32) } : {}),

      ...(knowledgeScope === "none" ? { knowledge_scope: "none" } : {}),
      ...(modelConnection ? { model_connection: modelConnection.snapshot } : {}),
      ...(group ? { model_targets: group.targets, execution_order: "sequential", created_at: group.created_at,
        request_digest: hashArtifact(JSON.stringify(canonicalJsonObject({ payload: command.payload, authority: command.authority,
          target_id: command.target_id, scope: command.scope }))) } : {}),
      ...(runConfiguration ? { team_skills: runConfiguration } : {}) });
    this.document.session.extensions = { ...this.document.session.extensions,
      "imbra.app:execution_environment": executionSnapshot ? { ...executionSnapshot, run_id: runId } : null,
      "imbra.app:team_execution": teamSnapshot ? { ...teamSnapshot, run_id: runId } : null,
      "imbra.app:model_connection": modelConnection ? canonicalJsonObject({ ...modelConnection.snapshot, run_id: runId }) : null,
      "imbra.app:model_responses": group ? canonicalJsonObject(group) : null,
      "imbra.app:run_configuration": runConfiguration ? { ...runConfiguration, run_id: runId } : null };
    this.seeded = false;
    this.activeRunId = runId;
    this.durabilityFailure = null;
    this.document.problem = preparedProblem;
    this.document.program = this.emptyProgram(`program-${runId}`, problemId);
    this.document.execution = emptyExecution(runId);
    this.document.execution.status = "running";
    this.document.result = resultFor({ problemId, runId,
      outcome: { terminal: "empty", message: "The question was accepted; no final result has been produced yet." },
      pieces: [], output: null, evidence: [] });
    this.submissionState(command.command_id, runId, "running", true);

    const receipt: CommandReceipt = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,
      state: "accepted",
      revision: this.document.program.revision,
    };
    this.commandReceipts.set(command.idempotency_key, receipt);

    const causedBy = command.command_id;

    const kind: RunKind = group && targetBindings ? "comparison" : drawing !== undefined ? "picture" : "text";
    const control = kind === "picture" ? null : { gate: new PauseGate(), inbox: kind === "text" ? new SteerInbox() : null };
    const unfollow = control ? this.followRunControl(runId, control) : () => undefined;
    this.runKinds.set(runId, kind);
    this.publishRunControl();
    const run = group && targetBindings
      ? () => this.runModelResponses(group, targetBindings, objective, { personaName, attached,
        previousObjective, typed, conversation, runConfiguration, executionEnvironment, localOnly, knowledge: knowledgeScope, wallSeconds, costLimit, gate: control!.gate })
      : drawing !== undefined
      ? () => this.runImageGeneration(problemId, runId, objective, drawing, attached, drawingBecause, undefined, conversation.runIds, typed)
      : () => this.runProblem(problemId, runId, objective, personaName, {
        route: route === "cheap" || route === "fast" ? route : undefined,
        mustStayLocal: localOnly, knowledge: knowledgeScope, addressed: typeof addressed === "string" ? addressed : undefined,
        attached, previousObjective, typed, conversation, runConfiguration, executionEnvironment, teamExecution, projectRepository, modelConnection,
        frozenProvider: legacyBinding?.providerConfig, frozenTools: legacyBinding?.tools, frozenImageInput: legacyBinding?.imageInput,
        ...(control ? { control: { gate: control.gate, ...(control.inbox ? { inbox: control.inbox } : {}) } } : {}),
      });
    this.inFlight = this.causedBy(causedBy, async () => { await run(); }).then(() => {
      if (this.durabilityFailure) throw this.durabilityFailure;
      const failed = this.document.execution.status === "error";
      this.submissionState(causedBy, runId, failed ? "failed" : "completed", true,
        failed ? "run_failed" : null, failed ? "This run ended with an error." : null);
    }).catch(error => this.failClosedRun(causedBy, problemId, runId, error)).finally(() => {
      if (this.activeRunId) { this.liveApprovalByRun.delete(this.activeRunId); this.approvalChanges.delete(this.activeRunId); }
      this.activeRunId = null;
      unfollow();
      control?.gate.resume();
      this.runControls.delete(runId);
      this.runKinds.delete(runId);
      this.publishRunControl();
    });
    return receipt;
  }

  async waitForIdle(): Promise<void> {
    await this.inFlight;
  }

  private admitProviderModel(provider: ProviderConfig, model: string): AdmittedModelTarget {
    if (this.config.providers.some(candidate => candidate.apiKey && model.includes(candidate.apiKey))) {
      throw new ConnectionError(422, "invalid_model_selection", "The configured model identity cannot be safely published. Edit its model name before sending.");
    }
    const configuredReader = configuredVisionReader(this.config);

    const declared = inputsFor(provider, model);
    const imageInput = declared ? declared.includes("image")
      : configuredReader?.provider === provider.id && configuredReader.model === model;
    return { model, label: `${provider.id}:${model}`, imageInput, provider: safeProviderIdentity(provider.id, this.config.providers.flatMap(p => p.apiKey ? [p.apiKey] : [])),
      providerConfig: { ...structuredClone(provider), defaultModel: model, strictRedirects: true } };
  }

  private async admitLegacyModel(model: string): Promise<AdmittedModelTarget> {
    if ((await this.pictureModels()).some(entry => entry.model === model)) {
      throw new ConnectionError(422, "model_operation_unsupported", "Image-generation models have a separate action and cannot answer this text comparison.");
    }
    const configured = this.config.providers.filter(provider => provider.defaultModel === model);
    const local = await (this.localModels ?? localModelsExtension)().catch(() => []);
    if (configured.length > 1 || (configured.length === 0 && this.config.providers.filter(provider => provider.local).length !== 1)) {
      throw new ConnectionError(422, "invalid_model_selection", "This model name does not identify one provider. Add a managed model connection and select its exact revision.");
    }
    const selected = this.providerFor(model);
    const provider = this.config.providers.find(provider => provider.id === selected?.provider);
    if (!selected || !provider) throw new ConnectionError(422, "invalid_model_selection", "The named model has no configured provider.");
    const observed = provider.local ? local.find(entry => entry.name === model) : undefined;
    if (observed?.capabilities?.length && !observed.capabilities.includes("completion")) {
      throw new ConnectionError(422, "model_operation_unsupported", "Every comparison target must support text chat.");
    }
    if (configured.length === 0 && !observed) throw new ConnectionError(422, "invalid_model_selection", "The named model is not in the current text model catalog. Refresh models before sending.");
    if (this.config.providers.some(candidate => candidate.apiKey && model.includes(candidate.apiKey))) {
      throw new ConnectionError(422, "invalid_model_selection", "The configured model identity cannot be safely published. Edit its model name before sending.");
    }
    const configuredReader = configuredVisionReader(this.config);

    const declared = inputsFor(provider, model);
    const imageInput = declared ? declared.includes("image")
      : observed?.capabilities?.includes("vision") === true ||
        (configuredReader?.provider === provider.id && configuredReader.model === model);
    return { model, label: model, imageInput, provider: safeProviderIdentity(provider.id, this.config.providers.flatMap(p => p.apiKey ? [p.apiKey] : [])),
      providerConfig: { ...structuredClone(provider), defaultModel: model, strictRedirects: true },
      ...(observed?.capabilities?.length ? { tools: observed.capabilities.includes("tools") } : {}) };
  }

  private async publishModelResponses(group: ModelResponses): Promise<void> {
    group.revision += 1;
    group.status = modelResponsesStatus(group.targets);
    this.document.session.extensions = { ...this.document.session.extensions, "imbra.app:model_responses": canonicalJsonObject(group) };
    await this.appendEvent("model_group.updated", group.parent_run_id, group);
  }

  private async runModelResponses(group: ModelResponses, bindings: readonly AdmittedModelTarget[], objective: string,
    options: { personaName?: string; attached: readonly string[]; previousObjective?: string; typed?: string | null; conversation?: ConversationContext;
      runConfiguration?: RunConfiguration; executionEnvironment?: ExecutionSelection; localOnly: boolean; knowledge?: KnowledgeScope; wallSeconds?: number; costLimit?: number; gate?: PauseGate }): Promise<void> {
    const parentStopper = new AbortController();
    const controllers = group.targets.map(() => new AbortController());
    this.stopping.set(group.parent_run_id, parentStopper);
    group.targets.forEach((target, index) => {
      this.stopping.set(target.run_id, controllers[index]!);
      this.modelRunParents.set(target.run_id, group.parent_run_id);
    });
    parentStopper.signal.addEventListener("abort", () => controllers.forEach(controller => controller.abort()), { once: true });
    this.activeModelResponses = group;
    const started = Date.now();
    const sharedContext: SharedModelContext = {};
    try {
      await this.publishModelResponses(group);
      for (const [index, target] of group.targets.entries()) {
        const controller = controllers[index]!, binding = bindings[index]!;

        await options.gate?.checkpoint(controller.signal,
          () => this.appendEventBestEffort("paused", group.parent_run_id, { type: "paused" }),
          (heldMs) => { if (!controller.signal.aborted) this.appendEventBestEffort("resumed", group.parent_run_id, { type: "resumed", heldMs }); });

        const remaining = options.wallSeconds === undefined ? undefined
          : options.wallSeconds - (Date.now() - started - (options.gate?.heldMs ?? 0)) / 1000;
        if (controller.signal.aborted || (remaining !== undefined && remaining <= 0)) {
          target.status = controller.signal.aborted ? "stopped" : "failed";
          target.error = controller.signal.aborted
            ? { code: "response_stopped", message: "Stopped before this model started. No request was sent to it." }
            : { code: "model_budget_exhausted", message: "The shared time budget ended before this model started." };
          await this.publishModelResponses(group);
          continue;
        }
        target.status = "running";
        this.document.execution = { ...emptyExecution(target.run_id), status: "running" };
        this.document.program = this.emptyProgram(`program-${target.run_id}`, group.problem_id);
        this.workDetails.clear();
        this.document.session.extensions = { ...this.document.session.extensions,
          "imbra.app:model_connection": target.model_connection ? canonicalJsonObject({ ...target.model_connection, run_id: target.run_id }) : null,
          "imbra.app:run_configuration": options.runConfiguration ? canonicalJsonObject({ ...options.runConfiguration, run_id: target.run_id }) : null };
        await this.publishModelResponses(group);
        await this.appendEvent("model_target.started", target.run_id, { ...target, parent_run_id: group.parent_run_id,
          problem_id: group.problem_id, ...(options.runConfiguration ? { team_skills: options.runConfiguration } : {}) });
        const result = await this.runProblem(group.problem_id, target.run_id, objective, options.personaName, {
          mustStayLocal: options.localOnly, knowledge: options.knowledge, attached: options.attached, previousObjective: options.previousObjective, typed: options.typed, conversation: options.conversation,
          runConfiguration: options.runConfiguration, executionEnvironment: options.executionEnvironment, modelConnection: binding.modelConnection,
          frozenProvider: binding.modelConnection ? undefined : binding.providerConfig,
          addressed: binding.modelConnection ? undefined : binding.model, stopper: controller, sharedContext,
          wallSeconds: remaining, costLimit: options.costLimit === undefined ? undefined : options.costLimit / bindings.length,
          comparison: true, frozenTools: binding.tools, frozenImageInput: binding.imageInput,
          ...(options.gate ? { control: { gate: options.gate } } : {}),
        });
        if (this.durabilityFailure) throw this.durabilityFailure;
        target.output = result.output;
        target.status = result.outcome.terminal === "done" ? "completed" : result.outcome.terminal === "aborted" ? "stopped" : "failed";
        target.error = target.status === "completed" ? null : {
          code: result.outcome.terminal === "aborted" ? "response_stopped" : result.outcome.terminal === "budget_exhausted" ? "model_budget_exhausted" : "model_response_failed",
          message: result.outcome.message ?? "This model did not finish its response.",
        };
        await this.appendEvent("model_target.finished", target.run_id, target, result.output ? [result.output] : []);
        await this.publishModelResponses(group);
      }
      const terminal: RunOutcome["terminal"] = group.status === "completed" ? "done" : group.status === "stopped" ? "aborted" : "error";
      const message = group.status === "completed" ? "All selected models finished." :
        group.status === "partial" ? "Some model responses finished; the other outcomes are recorded separately." :
        group.status === "stopped" ? "The model response queue was stopped." : "The selected models did not finish successfully.";

      const stored = await this.artifactSink.put({ tool: "model-responses", basis: "claimed", callDigest: hashArtifact(objective), isError: terminal !== "done" },
        Buffer.from(JSON.stringify(group), "utf8"));
      const output = buildArtifactRef({ artifact_id: stored.id, schema_id: TEXT_RESULT_SCHEMA, schema_version: "1.0.0",
        content_sha256: stored.id, media_type: "application/json", revision: 1, size_bytes: stored.bytes });
      this.document.artifacts.push(output);
      const refsDirectory = join(this.seismicDir, "refs"); await mkdir(refsDirectory, { recursive: true });
      const refFile = join(refsDirectory, output.artifact_id + ".json");
      await writeFile(refFile + ".tmp", JSON.stringify(output)); await rename(refFile + ".tmp", refFile);
      this.document.program = this.emptyProgram(`program-${group.parent_run_id}`, group.problem_id);
      this.document.execution = { ...emptyExecution(group.parent_run_id), status: terminal, revision: 1 };
      this.document.result = resultFor({ problemId: group.problem_id, runId: group.parent_run_id,
        outcome: { terminal, message }, pieces: [], output, evidence: group.targets.flatMap(target => target.output ? [target.output] : []) });
      this.document.session.extensions = { ...this.document.session.extensions, "imbra.app:model_connection": null,
        "imbra.app:run_configuration": options.runConfiguration ? canonicalJsonObject({ ...options.runConfiguration, run_id: group.parent_run_id }) : null };
      await this.appendEvent("model_group.finished", group.parent_run_id, group, [output]);
      await this.appendEvent("run.finished", group.parent_run_id, { terminal, status: this.document.result.status, message });
    } catch (error) {
      for (const target of group.targets) if (target.status === "running" || target.status === "queued") {
        target.status = "failed";
        target.error = { code: "model_group_interrupted", message: "The response queue could not continue. Completed responses are retained." };
      }
      group.revision += 1;
      group.status = modelResponsesStatus(group.targets);
      this.document.session.extensions = { ...this.document.session.extensions, "imbra.app:model_responses": canonicalJsonObject(group) };
      await this.publishModelResponses(group).catch(() => undefined);
      throw error;
    } finally {
      controllers.forEach(controller => controller.abort());
      for (const target of group.targets) { this.stopping.delete(target.run_id); this.modelRunParents.delete(target.run_id); }
      this.stopping.delete(group.parent_run_id);
      this.activeModelResponses = null;
    }
  }

  private readonly standing = new Map<string, Set<string>>();

  private readonly executionByRun = new Map<string, ExecutionSelection>();
  private readonly liveApprovalByRun = new Map<string, "manual" | "auto">();
  private readonly approvalChanges = new Map<string, symbol>();

  private runApproval(runId: string): "manual" | "auto" | undefined {
    return this.liveApprovalByRun.get(this.modelRunParents.get(runId) ?? runId) ?? this.executionByRun.get(runId)?.approval;
  }

  private async changeRunApproval(command: CommandEnvelope): Promise<CommandReceipt> {
    const named = command.payload["run_id"], mode = command.payload["approval"];
    if (typeof named !== "string" || !named || (mode !== "manual" && mode !== "auto") || Object.keys(command.payload).some(k => !["run_id", "approval"].includes(k))) {
      throw new GatewayCommandError(422, "invalid_approval_policy", "Name the running question and choose manual or auto.");
    }
    const root = this.modelRunParents.get(named) ?? named;
    if (root !== this.activeRunId) throw new GatewayCommandError(409, "stale_run", "This question has ended. No running permissions changed.");
    const recorded = this.document.session.extensions["imbra.app:execution_environment"];
    if (!recorded || typeof recorded !== "object" || Array.isArray(recorded)) throw new GatewayCommandError(422, "unsupported_approval_policy", "This run has no admitted execution environment.");

    const change = Symbol(); this.approvalChanges.set(root, change);
    this.liveApprovalByRun.set(root, "manual");
    const belongs = (id: string): boolean => (this.modelRunParents.get(id) ?? id) === root;
    if (mode === "manual") for (const id of this.standing.keys()) if (belongs(id)) this.standing.delete(id);
    try {
      await this.appendEvent("run.approval_changed", root, { run_id: root, approval: mode, principal_id: this.document.session.principal_id, summary: mode === "manual" ? "Permissions changed now: upcoming code and file changes will ask." : "Permissions changed now: eligible tools continue automatically." });
    } catch (error) {
      if (this.approvalChanges.get(root) === change && this.activeRunId === root) {
        this.liveApprovalByRun.set(root, "manual");
        this.document.session.extensions["imbra.app:execution_environment"] = { ...recorded, approval: "manual" };
      }
      throw error;
    }
    if (this.approvalChanges.get(root) === change && this.activeRunId === root) {
      this.liveApprovalByRun.set(root, mode);
      this.document.session.extensions["imbra.app:execution_environment"] = { ...recorded, approval: mode };
    }
    if (mode === "auto") {
      for (const envelope of [...this.document.approvals]) {
        const pending = this.pendingApprovals.get(envelope.approval_id);
        if (!pending || !belongs(envelope.command_id) || pending.tool.includes("__") || envelope.requested_authority.allowed_effects.includes("privileged") || Date.parse(envelope.expires_at) <= Date.now()) continue;
        if (this.liveApprovalByRun.get(root) !== "auto") break;
        await this.appendEvent("approval.decided", envelope.approval_id, { state: "approved", principal_id: this.document.session.principal_id,
          under_execution_policy: "auto", policy_change: command.command_id });
        if (this.liveApprovalByRun.get(root) === "auto") pending.resolve(true);
      }
    }
    this.document.execution.revision += 1;
    const receipt: CommandReceipt = { command_id: command.command_id, idempotency_key: command.idempotency_key, state: "applied", revision: this.document.execution.revision };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private standFor(runId: string, tools: readonly string[]): string[] {
    const held = this.standing.get(runId) ?? new Set<string>();
    for (const tool of tools) held.add(tool);
    this.standing.set(runId, held);
    return [...held];
  }

  private clockHeldWhileAsking(
    deadline: PausableTimer | null,
    gate: PauseGate | undefined,
    approve: (req: { tool: string; summary: string; detail?: string }) => Promise<boolean>,
  ): (req: { tool: string; summary: string; detail?: string }) => Promise<boolean> {
    if (!deadline) return approve;
    return async (req) => {
      deadline.hold();
      try {
        return await approve(req);
      } finally {
        deadline.follow(gate?.state ?? "running");
      }
    };
  }

  private approve(runId: string): (req: { tool: string; summary: string; detail?: string; effects?: ApprovalRequest["effects"] }) => Promise<boolean> {
    return async (req) => {

      if (this.standing.get(runId)?.has(req.tool) && !(req.effects ?? allowedEffects([req.tool])).includes("external")) {
        await this.appendEvent("approval.decided", runId, {
          state: "approved",
          principal_id: this.document.session.principal_id,
          action: req.summary,
          reason: req.detail ?? req.summary,
          under_standing_grant: req.tool,
        });
        return true;
      }

      const admitted = this.executionByRun.get(runId);
      if (this.runApproval(runId) === "auto" && !req.tool.includes("__") && !(req.effects ?? allowedEffects([req.tool])).includes("privileged")) {
        await this.appendEvent("approval.decided", runId, {
          state: "approved",
          principal_id: this.document.session.principal_id,
          action: req.summary,
          reason: req.detail ?? req.summary,
          under_execution_policy: "auto",
          environment: admitted?.profile.id ?? "admitted",
        });
        return true;
      }
      return this.ask(runId, req);
    };
  }

  private ask(runId: string, req: { tool: string; summary: string; detail?: string; effects?: ApprovalRequest["effects"] }): Promise<boolean> {
    return new Promise<boolean>((resolve, reject) => {
      const approvalId = `approval-${randomUUID()}`;
      const envelope: ApprovalRequestEnvelope = {
        schema_version: CLIENT_PROTOCOL_VERSION,
        approval_id: approvalId,
        command_id: runId,
        requested_authority: buildAuthority({
          principals: [this.document.session.principal_id],
          readable_scopes: [],
          writable_scopes: [workspaceScope(this.cwd)],

          allowed_effects: req.effects ?? allowedEffects([req.tool]),
          approvals: [approvalId],
        }),
        action: req.summary,
        reason: req.detail ?? req.summary,
        expires_at: new Date(Date.now() + APPROVAL_TIMEOUT_MS).toISOString(),
        evidence: [],
        rollback: null,
      };
      this.document.approvals.push(envelope);
      for (const watch of this.approvalWatchers) {
        try {
          watch({ approvalId, summary: req.summary });
        } catch {

        }
      }
      this.pendingApprovals.set(approvalId, {
        tool: req.tool,
        resolve: (granted) => {
          clearTimeout(timer);
          this.pendingApprovals.delete(approvalId);
          this.document.approvals = this.document.approvals.filter(item => item.approval_id !== approvalId);
          resolve(granted);
        },
        expire: (reason) => {
          clearTimeout(timer);
          this.pendingApprovals.delete(approvalId);
          this.document.approvals = this.document.approvals.filter(item => item.approval_id !== approvalId);
          this.appendEventBestEffort("approval_expired", runId, { approval_id: approvalId,
            summary: new ApprovalUnansweredError(reason).message, reason, action: req.summary });
          reject(new ApprovalUnansweredError(reason));
        },
      });
      const timer = setTimeout(() => this.pendingApprovals.get(approvalId)?.expire("expired"), APPROVAL_TIMEOUT_MS);
      this.appendEventBestEffort("approval.requested", approvalId, envelope);
    });
  }

  async decideApproval(decision: ApprovalDecision): Promise<ApprovalReceipt> {
    const resolver = this.pendingApprovals.get(decision.approval_id);
    const index = this.document.approvals.findIndex((a) => a.approval_id === decision.approval_id);
    if (index < 0) {
      throw new GatewayCommandError(409, "stale_approval", "That request is no longer in the queue.");
    }

    const envelope = this.document.approvals[index]!;
    if (resolver && Date.parse(envelope.expires_at) <= Date.now()) {
      resolver.expire("expired");
      throw new GatewayCommandError(409, "stale_approval", "That request expired without a decision; nothing was authorised.");
    }

    this.document.approvals.splice(index, 1);
    if (!resolver) {
      this.document.execution.revision += 1;
      await this.appendEvent("approval_expired", decision.approval_id, {
        approval_id: decision.approval_id,
        summary: "Dismissed after its run had already ended; nothing was authorised.",
      });
      return {
        decision_id: decision.decision_id,
        approval_id: decision.approval_id,
        state: "denied",
        revision: this.document.execution.revision,
      };
    }
    resolver.resolve(decision.state === "approved");
    this.document.execution.revision += 1;
    await this.appendEvent("approval.decided", decision.approval_id, { state: decision.state, principal_id: decision.principal_id });
    return {
      decision_id: decision.decision_id,
      approval_id: decision.approval_id,
      state: decision.state,
      revision: this.document.execution.revision,
    };
  }

  async replayEvents(cursor: string | null, pageSize?: number): Promise<WorkbenchDocument["event_page"]> {
    return this.eventLog.page(cursor, pageSize);
  }

  private restoredResultNotes(mine: EventEnvelope[]): string[] {
    const recorded = mine.findLast(e => e.event_type === "run.finished")?.payload["limitations"];
    const notes = Array.isArray(recorded) ? recorded.filter((note): note is string => typeof note === "string") : [];

    return [...new Set([...notes, ...mine.filter(e => e.event_type === "evidence.review" &&
      e.payload["status"] === "unreviewed").flatMap(e => typeof e.payload["summary"] === "string" ? [e.payload["summary"]] : [])])];
  }

  private async restoreDirectRun(mine: EventEnvelope[]): Promise<boolean> {
    const executionAtRead = this.document.execution;
    const submitted = mine.find(e => e.event_type === "problem.submitted");
    if (!submitted || typeof submitted.payload["objective"] !== "string" || typeof submitted.payload["problem_id"] !== "string") return false;
    const runId = submitted.subject_id, problemId = submitted.payload["problem_id"];
    const finished = mine.findLast(e => e.event_type === "run.finished");
    const terminals: RunOutcome["terminal"][] = ["done", "empty", "error", "aborted", "budget_exhausted", "step_limit"];
    const terminal = finished?.payload["terminal"];
    const outcome: RunOutcome = typeof terminal === "string" && terminals.includes(terminal as RunOutcome["terminal"])
      ? { terminal: terminal as RunOutcome["terminal"], message: typeof finished?.payload["message"] === "string" ? finished.payload["message"] : undefined }
      : { terminal: "aborted", message: "The gateway stopped before this run recorded completion; it is not running now." };
    let restoredGroup = restoredModelResponses(mine.findLast(e => e.event_type === "model_group.updated")?.payload ??
      (submitted.payload["model_targets"] ? { schema_version: "1.0.0", revision: 0, created_at: submitted.payload["created_at"] ?? submitted.occurred_at, parent_run_id: runId, problem_id: problemId,
        command_id: submitted.causation_id, execution_order: "sequential", status: "queued", targets: submitted.payload["model_targets"] } : null));
    if (restoredGroup) restoredGroup = restoredModelResponses(restoredGroup,
      await this.eventLog.eventsForSubjects(restoredGroup.targets.map(target => target.run_id), RESTORE_WINDOW));
    if (this.document.execution !== executionAtRead || this.activeRunId !== null || this.document.execution.status === "running") return false;
    this.document.session.extensions = { ...this.document.session.extensions,
      "imbra.app:model_responses": restoredGroup ? canonicalJsonObject(restoredGroup) : null };
    const completed = mine.findLast(e => e.event_type === (restoredGroup ? "model_group.finished" : "assistant.completed"));
    const output = completed?.artifacts[0] ?? null;
    this.document.problem = rootProblem({ problemId, objective: submitted.payload["objective"], cwd: this.cwd, config: this.config });
    this.document.program = this.emptyProgram(`program-${runId}`, problemId);
    this.document.execution = { ...emptyExecution(runId), status: outcome.terminal, revision: 1 };
    this.document.result = resultFor({ problemId, runId, outcome, pieces: [], output, evidence: [], notes: this.restoredResultNotes(mine) });
    for (const artifact of [output, ...(restoredGroup?.targets.map(target => target.output) ?? [])]) {
      if (artifact && !this.document.artifacts.some(a => a.artifact_id === artifact.artifact_id)) this.document.artifacts.push(artifact);
    }
    this.submissionState(submitted.causation_id ?? "restored", runId, finished && outcome.terminal !== "error" ? "completed" : "failed",
      finished !== undefined, finished ? null : "run_interrupted", finished ? null : outcome.message ?? null);
    return true;
  }

  async restoreLastRun(): Promise<boolean> {
    if (this.activeRunId !== null) return false;
    if (this.document.execution.work.length > 0) return false;
    const executionAtRead = this.document.execution;

    const mine = await this.eventLog.eventsForLastSubject("run-", RESTORE_WINDOW, "problem.submitted").catch(() => []);

    if (this.document.execution !== executionAtRead || this.document.execution.status === "running") return false;
    if (mine.length === 0) return false;
    const recordedConfiguration = mine.find(event => event.event_type === "problem.submitted");
    this.document.session.extensions = { ...this.document.session.extensions,
      "imbra.app:model_connection": recordedConfiguration?.payload["model_connection"] && typeof recordedConfiguration.payload["model_connection"] === "object"
        ? { ...(recordedConfiguration.payload["model_connection"] as Record<string, import("../contracts/index.js").JsonValue>), run_id: recordedConfiguration.subject_id } : null,
      "imbra.app:run_configuration": recordedConfiguration?.payload["team_skills"] && typeof recordedConfiguration.payload["team_skills"] === "object"
        ? { ...(recordedConfiguration.payload["team_skills"] as Record<string, import("../contracts/index.js").JsonValue>), run_id: recordedConfiguration.subject_id } : null };
    const asAgentEvents = mine.flatMap((e) => {
      const payload = e.payload as Record<string, unknown> | undefined;

      return payload && typeof payload["type"] === "string" ? [payload as unknown as AgentEvent] : [];
    });
    if (asAgentEvents.length === 0) return this.restoreDirectRun(mine);

    const view = buildDecompositionView(asAgentEvents);
    if (view.nodes.length === 0) return this.restoreDirectRun(mine);

    const runId = mine[mine.length - 1]!.subject_id;
    if (typeof runId === "string") this.document.execution.run_id = runId;
    const submitted = mine.find((e) => e.event_type === "problem.submitted")?.payload as
      | { objective?: unknown; problem_id?: unknown }
      | undefined;
    if (typeof submitted?.problem_id === "string") this.document.problem.problem_id = submitted.problem_id;
    if (typeof submitted?.objective === "string") this.document.problem.objective = submitted.objective;

    const plan = asAgentEvents.findLast((e): e is Extract<AgentEvent, { type: "delegation_plan" }> => e.type === "delegation_plan");
    if (plan) {
      this.document.program = programFor({
        programId: `program-${runId}`,
        problemId: this.document.problem.problem_id,
        requests: plan.nodes.map((n) => ({
          persona: n.persona,
          task: n.task,
          id: n.taskId,
          ...(n.needs.length ? { needs: n.needs } : {}),
        })),
        cwd: this.cwd,
        config: this.config,
        personas: listPersonas(),
        architectureEpoch: this.architectureEpoch,
      });
    }

    const planViews = eventsByPlan(asAgentEvents).map((part) => buildDecompositionView(part));
    this.workDetails.clear();
    this.pieceAsked = pieceAsks(asAgentEvents);
    this.document.execution.work = planViews.flatMap((planView, index) => planView.nodes.map((node) => {
      const work = pieceWork(index + 1, node.taskId, node.persona);
      if (index < planViews.length - 1) work.node_id = retiredNodeId(index + 1, node.taskId);

      work.status =
        node.status === "running" || node.status === "planned"
          ? "unchecked"
          : node.status === "done"
            ? "satisfied"
            : node.status === "unverified"
              ? "unchecked"
              : node.status;
      work.progress = node.status === "done" ? 1 : 0;
      if (node.status === "failed" && node.error) this.workDetails.set(work.work_id, `failed: ${node.error}`);
      return work;
    }));

    const finished = mine.findLast(e => e.event_type === "run.finished");
    const outcome: RunOutcome = !finished
      ? { terminal: "aborted", message: "The gateway stopped before the run recorded completion; it is not running now." }
      : view.nodes.some((n) => n.status === "failed") || finished.payload["terminal"] === "error"
        ? { terminal: "error", message: "A piece did not finish." }
        : { terminal: "done" };
    this.document.result = resultFor({
      problemId: this.document.problem.problem_id,
      runId: typeof runId === "string" ? runId : "run-none",
      outcome,
      pieces: this.pieceAssessments(),
      output: null,
      evidence: [],
      notes: [
        ...this.restoredResultNotes(mine),
        "Read back from the event log after a restart. What each piece did is restored; the answer " +
          "itself was returned when the run happened and is in the conversation rather than here.",
      ],
    });
    this.document.execution.status = outcome.terminal;
    this.document.execution.revision += 1;
    return true;
  }

  getArtifactRef(id: string): ArtifactRef {
    const ref = this.document.artifacts.find((a) => a.artifact_id === id);
    if (!ref) throw new GatewayCommandError(404, "artifact_not_found", "Artifact not found.");
    return ref;
  }

  private async keepProducedFile(ev: Extract<AgentEvent, { type: "tool_file" }>, runId: string): Promise<{ ref: ArtifactRef; label: string } | null> {
    const s = await stat(ev.path).catch(() => undefined);
    if (!s || !s.isFile() || s.size === 0 || s.size > 8 * 1024 * 1024) return null;
    const bytes = await readFile(ev.path);
    const stored = await this.artifactSink.put({ tool: ev.tool, basis: "claimed", callDigest: hashArtifact(ev.path), isError: false }, bytes);
    const ref = buildArtifactRef({
      artifact_id: stored.id, schema_id: "mixle-agent://tool-file/1", schema_version: "1.0.0",
      content_sha256: stored.id, media_type: ev.mediaType, revision: 1, size_bytes: stored.bytes,
    });
    if (!this.document.artifacts.some((held) => held.artifact_id === ref.artifact_id)) this.document.artifacts.push(ref);
    const refsDirectory = join(this.seismicDir, "refs"); await mkdir(refsDirectory, { recursive: true });
    const refFile = join(refsDirectory, ref.artifact_id + ".json");
    await writeFile(refFile + ".tmp", JSON.stringify(ref)); await rename(refFile + ".tmp", refFile);
    await this.appendEvent("tool.file", runId, {
      tool: ev.tool, label: ev.label, media_type: ev.mediaType, bytes: stored.bytes,
      summary: `${ev.label} · written by ${ev.tool}`, artifact_labels: { [ref.artifact_id]: ev.label },
    }, [ref]);
    return { ref, label: ev.label };
  }

  async getArtifactContent(id: string): Promise<{ content: Buffer; mediaType: string }> {
    if (!this.document.artifacts.some(ref => ref.artifact_id === id) && /^(?:seismic-)?[a-f0-9]{64}$/.test(id)) {
      try {
        const recovered = buildArtifactRef(JSON.parse(await readFile(join(this.seismicDir, "refs", id + ".json"), "utf8")));
        if (recovered.artifact_id === id) this.document.artifacts.push(recovered);
      } catch {   }
    }
    const ref = this.getArtifactRef(id);

    const content = await this.artifactSink.get(ref.content_sha256);
    if (content === undefined) throw new GatewayCommandError(404, "artifact_not_found", "Artifact content not found.");
    return { content, mediaType: ref.media_type };
  }

  private async formatAdapters(): Promise<{ list: FormatAdapter[]; run: { cacheDir: string; stateDir: string } }> {
    const base = join(this.cwd, ".imbra-gateway", "daemon");
    return {
      list: await listAdapters(this.cwd).catch(() => []),
      run: { cacheDir: join(base, "previews"), stateDir: join(base, "adapter-state") },
    };
  }

  async resourcePreview(input: { path?: string; artifactId?: string; band?: number }): Promise<ResourcePreview> {
    if (!!input.path === !!input.artifactId) throw new ResourcePreviewError("invalid_request", "Choose exactly one source path or artifact ID.");
    if (input.path) {
      try {
        const grouped = await this.artifactGroups.preview(input.path, input.band, await this.formatAdapters());
        if (grouped) return grouped;
      } catch (error) {
        if (error instanceof ArtifactGroupError) throw new GatewayCommandError(error.status, error.code, error.message);
        throw error;
      }
      const roots = await knownRoots(this.rootsPath);
      return readResourcePreview({ cwd: this.cwd, path: input.path, allowedRoots: roots.map(root => root.path), ...(input.band !== undefined ? { band: input.band } : {}),
        adapters: await this.formatAdapters() });
    }
    const ref = this.getArtifactRef(input.artifactId!);

    const staged = join(this.droppedDir, ref.content_sha256);
    const files = (await readdir(staged, { withFileTypes: true }).catch(() => [])).filter(entry => entry.isFile() && !entry.name.startsWith("."));
    const extension: Record<string, string> = {
      "application/pdf": ".pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation": ".pptx", "model/obj": ".obj", "model/stl": ".stl",
      "application/vnd.las": ".las", "application/x-las": ".las", "application/ply": ".ply", "image/tiff": ".tiff",
    };
    const suffix = files.length === 1 ? extname(files[0]!.name) : extension[ref.media_type];
    if (!suffix) throw new ResourcePreviewError("unsupported", "This artifact needs an indexed filename before it can be previewed.");
    if (ref.size_bytes === null) throw new ResourcePreviewError("invalid_data", "This artifact has no recorded size for a bounded preview.");
    if (ref.size_bytes > 24 * 1024 * 1024) throw new ResourcePreviewError("too_large", "This artifact is too large for a temporary document preview. Use its registered source path.");
    const { content } = await this.getArtifactContent(ref.artifact_id);
    if (content.length !== ref.size_bytes || hashArtifact(content) !== ref.content_sha256) throw new ResourcePreviewError("invalid_data", "Artifact content does not match its recorded identity.");
    const directory = await mkdtemp(join(tmpdir(), "imbra-resource-preview-"));
    try {
      const path = join(directory, `artifact${suffix}`); await writeFile(path, content, { mode: 0o600 });
      const preview = await readResourcePreview({ cwd: directory, path, ...(input.band !== undefined ? { band: input.band } : {}),
        adapters: await this.formatAdapters() });
      return { ...preview, source: { ...preview.source, path: `artifact:${ref.artifact_id}` } };
    } finally { await rm(directory, { recursive: true, force: true }); }
  }

  async researchRun(runId: string): Promise<{ run_id: string; chain: ChainEntry[]; workers: WorkerRecord[]; context?: Record<string, unknown> } | null> {
    const events = await this.eventLog.eventsForSubjects([runId]).catch(() => []);
    if (!events.some((event) => event.event_type === "problem.submitted")) return null;

    const manifest = events.filter((event) => event.event_type === "context_manifest").at(-1);
    return { run_id: runId, chain: researchChain(events), workers: workersFromEvents(events), ...(manifest ? { context: manifest.payload } : {}) };
  }

  async libraryRoots(): Promise<Awaited<ReturnType<typeof knownRoots>>> {
    return knownRoots(this.rootsPath);
  }

  async holdFolder(root: string): Promise<void> {
    await this.updateFolderSync(root, (record) => ({ ...(record ?? {}), held: { at: new Date().toISOString() } }));
  }

  async releaseFolder(root: string): Promise<void> {
    await this.updateFolderSync(root, (record) => {
      if (!record?.held) return record;
      const { held: _held, ...rest } = record;
      return rest;
    });
  }

  async addedFolders(): Promise<AddedFolder[]> {
    const [roots, synced, due] = await Promise.all([
      knownRoots(this.rootsPath).catch(() => []),
      this.folderSyncState(),
      this.foldersToSync().catch(() => ({ folders: [] as string[] })),
    ]);
    return listAddedFolders({ roots, own: join(this.cwd, ".imbra-gateway"), synced, due: new Set(due.folders) });
  }

  async forgetFolder(path: string): Promise<{ forgot: string[]; passages: number }> {
    const matching = await rootsMatching(await knownRoots(this.rootsPath), path);
    for (const root of matching) await forgetRoot(this.rootsPath, root.path);
    if (matching.length === 0) return { forgot: [], passages: 0 };
    await this.knowledgeNow();
    const passages = passagesFrom(matching, this.knowledgeItems, this.knowledgeRetired);
    const forgot = matching.map((root) => root.path);
    await this.appendEvent("knowledge.folder_forgotten", forgot[0]!, {
      forgot,
      passages_kept: passages,
      summary: `${forgot[0]} was taken out of the Library; the ${passages} passage(s) read from it are kept.`,
    });
    return { forgot, passages };
  }

  async recordLibraryEvent(eventType: `library.${string}`, subjectId: string, payload: Record<string, unknown>): Promise<void> {
    await this.appendEvent(eventType, subjectId, payload);
  }

  async stageArtifactGroup(input: unknown): Promise<ArtifactGroupReceipt> {
    try {
      const receipt = await this.artifactGroups.stage(input);
      await this.appendEvent("artifact.group_staged", receipt.group_id, { group_id: receipt.group_id,
        files: receipt.files.map(({ path: _path, ...file }) => file), status: "staged" });
      return receipt;
    } catch (error) {
      if (error instanceof ArtifactGroupError) throw new GatewayCommandError(error.status, error.code, error.message);
      throw error;
    }
  }

  private forgetIdleUploads(now: number): void {
    const idle = uploadIdleMs();
    for (const [id, touched] of this.uploadTouched) {
      if (now - touched <= idle) continue;
      this.uploadTouched.delete(id);
      this.uploadBuffers.delete(id);
      this.uploadOffsets.delete(id);
    }
  }

  async uploadArtifactChunk(input: {
    artifactId: string;
    uploadId: string;
    offset: number;
    totalLength: number;
    chunkSha256: string;
    content: Uint8Array;
  }): Promise<ArtifactChunkReceipt> {
    const now = Date.now();
    this.forgetIdleUploads(now);
    const ceiling = maxUploadBytes();
    if (input.totalLength > ceiling) {
      throw new GatewayCommandError(
        413,
        "artifact_too_large",
        `an upload may declare up to ${ceiling} bytes and this one declares ${input.totalLength}; ` +
          `raise IMBRA_GATEWAY_MAX_UPLOAD_BYTES if that is genuinely the size of it.`,
      );
    }
    const current = this.uploadOffsets.get(input.uploadId) ?? 0;
    if (input.offset !== current) {
      throw new GatewayCommandError(409, "stale_upload_offset", "Artifact upload offset is stale.");
    }
    const next = current + input.content.byteLength;
    if (next > input.totalLength) {

      throw new GatewayCommandError(
        400,
        "invalid_artifact_chunk",
        `chunk would extend the upload to ${next} bytes, past its declared total_length ${input.totalLength}`,
      );
    }
    const chunk = Buffer.from(input.content);
    const actualChunkSha256 = hashArtifact(chunk);
    if (actualChunkSha256 !== input.chunkSha256) {
      throw new GatewayCommandError(
        400,
        "chunk_digest_mismatch",
        `X-Chunk-SHA256 ${input.chunkSha256} does not match the received bytes (${actualChunkSha256})`,
      );
    }
    const buffers = this.uploadBuffers.get(input.uploadId) ?? [];
    buffers.push(chunk);
    this.uploadBuffers.set(input.uploadId, buffers);
    this.uploadOffsets.set(input.uploadId, next);
    this.uploadTouched.set(input.uploadId, now);
    const complete = next === input.totalLength;
    if (complete) {
      const full = Buffer.concat(buffers);
      const stored = await this.artifactSink.put(
        { tool: "artifact_upload", basis: "claimed", callDigest: input.chunkSha256, isError: false },
        full,
      );
      const existing = this.document.artifacts.find((a) => a.artifact_id === input.artifactId);

      const imageType = uploadedImageType(full);
      const ref = buildArtifactRef({

        artifact_id: input.artifactId,
        schema_id: existing?.schema_id ?? input.artifactId,
        schema_version: existing?.schema_version ?? "1.0.0",
        content_sha256: stored.id,
        media_type: imageType ?? existing?.media_type ?? "application/octet-stream",
        revision: (existing?.revision ?? 0) + 1,
        size_bytes: stored.bytes,
      });
      this.document.artifacts = [...this.document.artifacts.filter((a) => a.artifact_id !== input.artifactId), ref];
      this.uploadBuffers.delete(input.uploadId);
      this.uploadOffsets.delete(input.uploadId);
      this.uploadTouched.delete(input.uploadId);
      await this.appendEvent("artifact.uploaded", ref.artifact_id, { upload_id: input.uploadId });
    }
    return {
      upload_id: input.uploadId,
      artifact_id: input.artifactId,
      accepted_offset: current,
      next_offset: next,
      complete,
    };
  }

  async indexArtifact(
    artifactId: string,
    filename: string,
    visionModel?: string,
  ): Promise<IndexReport & { summary: string; path: string }> {
    const staged = await this.stageArtifact(artifactId, filename);

    return { ...(await this.indexFolder(staged, visionModel)), path: staged };
  }

  async stageArtifact(artifactId: string, filename: string): Promise<string> {
    const ref = this.getArtifactRef(artifactId);
    const { content } = await this.getArtifactContent(artifactId);
    const directory = join(this.droppedDir, ref.content_sha256);
    await mkdir(directory, { recursive: true });
    const staged = join(directory, stagedName(filename));
    await writeFile(staged, content);
    return staged;
  }

  private emptyProgram(programId: string, problemId: string): ReturnType<typeof programFor> {
    return programFor({
      programId,
      problemId,
      requests: [],
      cwd: this.cwd,
      config: this.config,
      personas: [],
      architectureEpoch: this.architectureEpoch,
    });
  }

  private async withdrawPreference(command: CommandEnvelope): Promise<CommandReceipt> {
    const key = typeof command.payload["preference"] === "string" ? command.payload["preference"] : "";
    if (!key.trim()) throw new GatewayCommandError(422, "invalid_command", "preference is required.");

    const entries: FeedbackEntry[] = await this.feedbackLog.read().catch(() => []);
    const known = new Set([
      ...structuralPreferences(entries.filter(isSignal)).map(preferenceKey),

      ...profileKeys((await this.communicationProfile()).profile),
    ]);
    if (!known.has(key)) {
      throw new GatewayCommandError(
        404,
        "not_found",
        "No such preference. It may already have been withdrawn.",
      );
    }
    const already = entries.some((e) => e.kind === "withdrawn" && e.preference === key);

    if (!already) {
      await this.feedbackLog.commit({
        kind: "withdrawn",
        preference: key,
        at: new Date().toISOString(),
      });
    }
    await this.appendEvent("feedback.withdrawn", key, { preference: key, by: "runtime:operator" });

    const receipt: CommandReceipt = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,
      state: "applied",
      revision: this.document.execution.revision,
    };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private async startTraining(
    command: CommandEnvelope,

    automatic?: { signal: AbortSignal },
  ): Promise<CommandReceipt> {
    if (this.training) {
      throw new GatewayCommandError(409, "already_running", "A training run is already in progress.");
    }
    const specialist =
      typeof command.payload["specialist"] === "string" ? command.payload["specialist"] : "tool-call-formatter";

    const kind =
      specialist === "tool-call-reasoner"
        ? ("reasoner" as const)
        : specialist === "page-reader"
          ? ("reader" as const)
          : specialist === "reply-style"
            ? ("style" as const)
            : ("formatter" as const);
    if (
      specialist !== "tool-call-formatter" &&
      specialist !== "tool-call-reasoner" &&
      specialist !== "page-reader" &&
      specialist !== "reply-style"
    ) {

      throw new GatewayCommandError(
        422,
        "unsupported_specialist",
        `This daemon can fit "tool-call-formatter", "tool-call-reasoner", "page-reader" and "reply-style"; ` +
          "nothing else is implemented yet.",
      );
    }
    const model = typeof command.payload["base_model"] === "string" ? command.payload["base_model"].trim() : "";
    if (!model) {
      throw new GatewayCommandError(422, "invalid_command", "base_model is required.");
    }
    const target = command.payload["target"] === "remote" ? "remote" : "local";

    const tuning = readTuning(command.payload["hyperparameters"]);
    if (!tuning.ok) {
      throw new GatewayCommandError(
        422,
        "invalid_command",
        tuning.refusals.map((r) => `${r.key} ${r.because}`).join(" "),
      );
    }
    const calls = await this.toolCalls();
    const claimed = command.payload["nominated_for"];
    const nominatedFor =
      claimed && typeof claimed === "object" && !Array.isArray(claimed)
        ? (() => {
            const it = claimed as Record<string, unknown>;
            return typeof it["persona"] === "string" &&
              typeof it["model_class"] === "string" &&
              typeof it["corpus_digest"] === "string"
              ? { persona: it["persona"], modelClass: it["model_class"], corpusDigest: it["corpus_digest"] }
              : undefined;
          })()
        : undefined;

    const imported = kind === "formatter" ? await readImported(this.importedPath).catch(() => []) : [];

    const pages = kind === "reader" ? await readCorrectedPages(this.answeredPath).catch(() => []) : [];

    const style =
      kind === "style"
        ? await buildStyleCorpus(this.routingPath, (runId) => this.eventLog.eventsForSubjects([runId])).catch(() => undefined)
        : undefined;
    this.training = trainToolCallFormatter({
      specialist,
      kind,
      calls,
      ...(imported.length > 0 ? { imported } : {}),
      ...(pages.length > 0 ? { pages } : {}),
      ...(style
        ? {
            style,

            classOf: (provider: string | null, model: string | null) =>
              provider && model ? this.classNow(provider, model) : undefined,
          }
        : {}),
      ...(Object.keys(tuning.hyperparameters).length > 0
        ? { hyperparameters: tuning.hyperparameters }
        : {}),
      base: { provider: "local", model },
      jobs: this.jobStore,
      adapterRoot: join(this.cwd, ".imbra-gateway", "training", "adapters"),
      target,

      onProgress: (line) => {

        this.trainingSaid = line;
        this.appendEventBestEffort("training.progress", specialist, { summary: line, specialist });
      },
      ...(typeof command.payload["cost_estimate"] === "number"
        ? { costEstimate: { currency: "USD", amount: command.payload["cost_estimate"] } }
        : {}),
      ...(typeof command.payload["confirmed_at"] === "string"
        ? { confirmedAt: command.payload["confirmed_at"] }
        : {}),

      ...(nominatedFor ? { nominatedFor } : {}),
      ...(automatic ? { signal: automatic.signal, trigger: "automatic" as const } : { trigger: "person" as const }),
    })
      .then(async (outcome) => {
        await this.appendEvent("training.finished", outcome.job.id, {
          job_id: outcome.job.id,
          status: outcome.job.status,
          promoted: outcome.decision?.promote ?? false,
          reason: outcome.decision?.reason ?? outcome.job.error ?? null,
        });
      })
      .catch(() => {

      })
      .finally(() => {
        this.training = null;
      });

    await this.appendEvent("training.started", specialist, { specialist, base_model: model, target });
    const receipt: CommandReceipt = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,
      state: "accepted",
      revision: this.document.execution.revision,
    };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private async rollbackSpecialist(command: CommandEnvelope): Promise<CommandReceipt> {
    const specialist =
      typeof command.payload["specialist"] === "string" ? command.payload["specialist"].trim() : "";
    if (!specialist) throw new GatewayCommandError(422, "invalid_command", "specialist is required.");
    const held = await this.jobStore.serving(specialist);
    if (!held) {
      throw new GatewayCommandError(
        404,
        "not_found",
        `Nothing is serving for "${specialist}", so there is nothing to roll back.`,
      );
    }
    const restored = await this.jobStore.rollback(specialist);
    await this.appendEvent("training.rolled_back", specialist, {
      specialist,
      from: held.adapter,
      to: restored?.adapter ?? null,
    });
    const receipt: CommandReceipt = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,
      state: "applied",
      revision: this.document.execution.revision,
    };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private async rebuildToolCorpus(command: CommandEnvelope): Promise<CommandReceipt> {

    const root = this.config.providers.find((p) => p.id === this.config.defaultProvider);
    const model = root?.defaultModel ?? "unknown";
    const dispatch = {
      modelClass: classOf(this.config, this.config.defaultProvider, model) ?? "frontier",
      model,
    };
    const report = await rebuildCorpus(
      join(this.cwd, ".imbra-gateway", "daemon", "events.jsonl"),
      this.toolCallPath,
      dispatch,
      {
        readCorpus: (path) => readToolCalls(path).catch(() => []),
        append: async (path, examples) => {
          await mkdir(dirname(path), { recursive: true });

          await appendFile(
            path,
            examples
              .map((e) => {
                const { runId, ...rest } = e as typeof e & { runId?: string | null };
                return JSON.stringify(runId ? { ...rest, run_id: runId } : rest);
              })
              .join("\n") + "\n",
            "utf8",
          );
        },
      },
    );
    this.document.execution.revision += 1;
    await this.appendEvent("corpus.rebuilt", "corpus", {
      derived: report.derived,
      already_held: report.alreadyHeld,
      added: report.added,
      summary: report.summary,
    });
    const receipt: CommandReceipt = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,
      state: "applied",
      revision: this.document.execution.revision,
    };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private async exportCorpus(command: CommandEnvelope): Promise<CommandReceipt> {

    const calls = await readToolCalls(this.toolCallPath);
    const examples = formatterExamples(calls, { scope: "private" });
    const report = makeShareable(examples);
    if (report.shareable.length === 0) {
      throw new GatewayCommandError(
        422,
        "nothing_shareable",
        report.held.length > 0
          ? `Nothing can be shared yet: ${report.held.length} example(s) contain text the redactor ` +
            `cannot judge, and holding those back is the point of it.`
          : "There is no verified work here to share yet.",
      );
    }

    const checkable = report.shareable.filter((e) => e.evidence.length > 0);
    const unevidenced = report.shareable.length - checkable.length;
    if (checkable.length === 0) {
      throw new GatewayCommandError(
        422,
        "nothing_shareable",
        `${count(unevidenced, "example")} here are labelled verified with no evidence attached, and a ` +
          "bundle is only worth anything if the recipient can re-run the check. There is nothing to send.",
      );
    }
    const recipe = formatterRecipe({ provider: "local", model: "unfitted" }, {}, new Date());
    const bundle = exportBundle(recipe, checkable, { workspace: workspaceScope(this.cwd) });
    const path = join(this.cwd, ".imbra-gateway", "training", "bundles", `${bundle.provenance.exportedAt.replace(/[:.]/g, "-")}.json`);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(bundle, null, 2) + "\n", "utf8");
    this.document.execution.revision += 1;
    await this.appendEvent("corpus.exported", path, {
      path,
      shared: checkable.length,
      held_back: report.held.length + unevidenced,

      held_unjudged: report.held.length,
      held_unevidenced: unevidenced,
      redactions: report.redactions,
      summary: describeBundle(bundle),
    });
    const receipt: CommandReceipt = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,
      state: "applied",
      revision: this.document.execution.revision,
    };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private async importCorpus(command: CommandEnvelope): Promise<CommandReceipt> {
    const path = typeof command.payload["path"] === "string" ? command.payload["path"].trim() : "";
    if (!path) throw new GatewayCommandError(422, "invalid_command", "path is required.");
    let bundle: Bundle;
    try {
      bundle = JSON.parse(await readFile(path, "utf8")) as Bundle;
    } catch (error) {

      const code = (error as NodeJS.ErrnoException).code;
      const why =
        code === "ENOENT"
          ? "there is no file at that path"
          : code === "EACCES"
            ? "that file cannot be read — check its permissions"
            : code === "EISDIR"
              ? "that is a directory, not a bundle file"
              : error instanceof SyntaxError
                ? "that file is not valid JSON"
                : "it could not be read";
      throw new GatewayCommandError(422, "unreadable_bundle", `Could not import ${path}: ${why}.`);
    }
    if (!Array.isArray(bundle?.examples)) {
      throw new GatewayCommandError(422, "unreadable_bundle", "That file is not a training bundle.");
    }
    const report = await importBundle(bundle, async (example) => recheckFormatterExample(example));

    const from = typeof bundle.provenance?.workspace === "string" ? bundle.provenance.workspace : "elsewhere";
    const kept = await keepImported(this.importedPath, report.accepted, from);
    this.document.execution.revision += 1;
    await this.appendEvent("corpus.imported", path, {
      path,
      accepted: report.accepted.length,
      rejected: report.rejected.length,

      added: kept.added,
      already_held: kept.alreadyHeld,
      from,

      reasons: report.rejected.slice(0, 20).map((r) => r.reason),
    });
    const receipt: CommandReceipt = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,
      state: "applied",
      revision: this.document.execution.revision,
    };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private async rememberFrom(events: readonly AgentEvent[], runId: string, objective?: string): Promise<void> {

    const candidates = factsFrom(events, objective === undefined ? [] : [objective]);
    if (candidates.length === 0) return;
    const store = join(this.cwd, ".imbra-gateway", "knowledge");
    const source = createFileKnowledgeSource(store);
    const sink = createFileKnowledgeSink(store, source);
    const base = await sink.currentBundle();

    const held = new Set(
      (await (source.listItems?.() ?? Promise.resolve([])).catch(() => [])).map((item) => item.id),
    );
    const items = candidates
      .map((candidate) => rememberedItem(candidate, runId))
      .filter((item) => !held.has(item.id));
    if (items.length === 0) return;
    await sink.applyDelta(
      validateKnowledgeDeltaProposal(base, {
        base_bundle_id: base.id,
        base_revision: base.revision ?? 1,
        produced_by: `runtime:run:${runId}`,
        add_items: items,
        schema_version: KNOWLEDGE_EXCHANGE_SCHEMA_VERSION,
      }),
    );
    await this.refreshKnowledge(true);
    await this.appendEvent("knowledge.remembered", runId, {
      run_id: runId,
      remembered: items.length,

      statements: items.map((item) => item.text_surface).slice(0, 10),
    });
  }

  async retireEchoedMemory(): Promise<number> {
    const { items, retired, checked } = await this.storeRead();
    if (!checked) return 0;
    const runOf = (item: KnowledgeItem): string | undefined => {
      const run = (item.payload as { run_id?: unknown } | undefined)?.run_id;
      return typeof run === "string" ? run : undefined;
    };
    const kept = items.filter((item) => typeof item.id === "string" && item.id.startsWith("remembered:") && !retired.has(item.id) && runOf(item) !== undefined);
    if (kept.length === 0) return 0;
    const asked = new Map<string, string[]>();
    for (const event of await this.eventLog.eventsForSubjects([...new Set(kept.map((item) => runOf(item)!))])) {
      const said = event.event_type === "problem.submitted" ? event.payload["objective"] : event.event_type === "steered" ? event.payload["text"] : undefined;
      if (typeof said === "string") asked.set(event.subject_id, [...(asked.get(event.subject_id) ?? []), said]);
    }
    const echoed = kept.filter((item) => echoes(item.text_surface ?? "", asked.get(runOf(item)!) ?? [])).map((item) => item.id);
    if (echoed.length === 0) return 0;
    const store = join(this.cwd, ".imbra-gateway", "knowledge");
    const sink = createFileKnowledgeSink(store, createFileKnowledgeSource(store));
    const base = await sink.currentBundle();
    await sink.applyDelta(validateKnowledgeDeltaProposal(base, {
      base_bundle_id: base.id,
      base_revision: base.revision ?? 1,
      produced_by: "runtime:memory",
      supersede_item_ids: echoed,
      schema_version: KNOWLEDGE_EXCHANGE_SCHEMA_VERSION,
    }));
    await this.refreshKnowledge(true);
    await this.appendEvent("knowledge.memory_retired", "memory", {
      retired: echoed.length,
      item_ids: echoed,
      because: "each was the person's own message said back by the model, not something the model found",
    });
    return echoed.length;
  }

  private async applyContributions(writes: PendingWrites, runId: string, built: BuiltSession, outcome: RunOutcome): Promise<void> {
    const contributions = outcome.terminal === "done" ? writes.contributions : [];
    if (contributions.length === 0 && writes.gaps.length === 0) return;
    const store = join(this.cwd, ".imbra-gateway", "knowledge");
    const sink = createFileKnowledgeSink(store, createFileKnowledgeSource(store));
    const delta = await buildDelta(sink, {
      contributions: contributions.map((c) => ({ ...c, uncertainty: c.uncertainty ?? { basis: "claimed" } })),
      gaps: writes.gaps,
      skills: [],
    }, { persona: "lead", modelClass: built.modelClass, model: built.model, runId });
    await sink.applyDelta(delta);
    await this.refreshKnowledge(true);
    await this.appendEvent("knowledge.contributed", runId, {
      run_id: runId,
      contributions: contributions.map((c) => c.id),
      gaps: writes.gaps.map((g) => g.id),
      ...(writes.contributions.length > contributions.length
        ? { withheld: writes.contributions.length - contributions.length, because: `the run ended ${outcome.terminal}, so its findings were not kept` }
        : {}),
      basis: "claimed",
    });
  }

  private async routingLabels(): Promise<RoutingLabel[]> {
    let raw: string;
    try {
      raw = await readFile(this.routingPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const labels: RoutingLabel[] = [];
    for (const line of raw.split("\n")) {
      const text = line.trim();
      if (!text) continue;
      try {
        const held = JSON.parse(text) as RoutingLabel | null;
        if (held && held.kind === "label" && typeof held.runId === "string") labels.push(held);
      } catch {

      }
    }
    return labels;
  }

  private async withdrawnKeys(): Promise<Set<string>> {
    const entries = await this.feedbackLog.read().catch(() => [] as FeedbackEntry[]);
    return new Set(entries.flatMap((entry) => (entry.kind === "withdrawn" ? [entry.preference] : [])));
  }

  private async communicationProfile(): Promise<{ profile: Profile; withdrawn: Set<string> }> {
    const [records, labels, feedback, withdrawn] = await Promise.all([
      readRouting(this.routingPath).catch(() => []),
      this.routingLabels().catch(() => []),
      this.feedbackLog.read().catch(() => [] as FeedbackEntry[]),
      this.withdrawnKeys(),
    ]);
    return { profile: buildProfile(records, labels, feedback), withdrawn };
  }

  private async communicationExtension(): Promise<ReturnType<typeof profileExtension>> {
    const { profile, withdrawn } = await this.communicationProfile();
    return profileExtension(profile, withdrawn);
  }

  private async routingExtension(): Promise<Record<string, unknown>> {
    const records = await readRouting(this.routingPath).catch(() => []);
    const corpus = routingCorpus(records);
    const examples = routerExamplesFrom(records);
    const delivered = examples.filter((e) => e.delivered).length;
    let router: Record<string, unknown> | null = null;

    const byClass: Record<string, { bound_to: string | null; examples: number; delivered: number }> = {};
    for (const cls of MODEL_CLASSES) {
      const binding = this.config.modelClasses[cls];
      const mine = routerExamplesFrom(records, cls, this.classNow);
      byClass[cls] = {
        bound_to: binding?.provider && binding.model ? `${binding.provider}:${binding.model}` : null,
        examples: mine.length,
        delivered: mine.filter((e) => e.delivered).length,
      };
    }
    let ignored: Record<string, unknown> | null = null;

    const routers: Array<Record<string, unknown>> = [];
    for (const cls of LADDER) {
      const fitted = await loadRouter(this.cwd, cls, "message").catch(() => undefined);
      if (!fitted) {

        const old: { savedAt?: string; evaluation?: { protocol?: string } } | undefined = ignored
          ? undefined
          : await loadRouter(this.cwd, cls, "message", { legacy: true }).catch(() => undefined);
        if (old) {
          ignored = {
            for_class: cls, saved_at: old.savedAt ?? null,
            because: old.evaluation?.protocol === undefined
              ? "scored on the runs that chose its threshold, so it has no measured standing and is not consulted"
              : old.evaluation.protocol === ROUTER_PROTOCOL
                ? "scored on answers read off the message after them as if they were verdicts, so it is not consulted until it is fitted again"
                : "fitted on what each run produced rather than what was asked, and scored with reworded questions on both sides of a split, so it is not consulted until it is fitted again",
          };
        }
        continue;
      }
      routers.push({
        for_class: cls, trained_on: fitted.model.trainedOn, threshold: fitted.model.threshold,
        bound_to: fitted.model.boundTo ?? null,
        escalation_recall: fitted.evaluation.escalationRecall, escalation_precision: fitted.evaluation.escalationPrecision,
        recall_interval: fitted.evaluation.recallInterval ?? null, chance: fitted.evaluation.chance ?? null,
        folds: fitted.evaluation.folds ?? null, protocol: fitted.evaluation.protocol ?? null,
        auc: fitted.evaluation.auc ?? null, saved_at: fitted.savedAt ?? null,
      });
    }
    router = routers[0] ?? null;

    const bindingOf = (cls: ModelClass): string | null => {
      const binding = this.config.modelClasses[cls];
      return binding?.provider && binding.model ? `${binding.provider}:${binding.model}` : null;
    };
    const rebound = (r: Record<string, unknown>): boolean => r["bound_to"] !== null && r["bound_to"] !== bindingOf(r["for_class"] as ModelClass);
    const consulted = routers.filter((r) => !rebound(r) && this.routerCanAct(r["for_class"] as ModelClass));
    const stale = routers.find(rebound);
    if (this.lastRouterFit === null) {
      this.lastRouterFit = await readFile(join(this.cwd, ".imbra-gateway", "routers", "message-last-fit.json"), "utf8")
        .then((raw) => JSON.parse(raw) as Record<string, unknown>).catch(() => null);
    }

    if (this.routerFitsByClass === null) {
      const fits: Record<string, Record<string, unknown>> = {};
      for (const cls of MODEL_CLASSES) {
        const fit = await readFile(join(this.cwd, ".imbra-gateway", "routers", `message-${cls}-fit.json`), "utf8")
          .then((raw) => JSON.parse(raw) as Record<string, unknown>).catch(() => null);
        if (fit) fits[cls] = fit;
      }
      this.routerFitsByClass = fits;
    }
    for (const cls of MODEL_CLASSES) {
      const row = byClass[cls] as Record<string, unknown> | undefined;
      if (!row) continue;
      const examples = Number(row["examples"] ?? 0), answered = Number(row["delivered"] ?? 0);
      const bound = Boolean(this.config.modelClasses[cls]?.model);
      row["consultable"] = bound && this.routerCanAct(cls);
      if (!row["consultable"]) row["consultable_because"] = bound ? "no bound class above it to send a message to" : "not bound to a model";
      row["fittable"] = row["consultable"] === true && examples >= MIN_EXAMPLES && answered >= MIN_PER_LABEL && examples - answered >= MIN_PER_LABEL;
    }
    for (const cls of MODEL_CLASSES) {
      const fit = this.routerFitsByClass[cls];
      if (!fit || !byClass[cls]) continue;
      (byClass[cls] as Record<string, unknown>)["last_fit"] = {
        at: fit["at"] ?? null, kind: fit["kind"] ?? null, reason: fit["reason"] ?? null,
        examples: fit["examples"] ?? null, bound_to: fit["bound_to"] ?? null, trigger: fit["trigger"] ?? null,
      };
    }

    const short = !MODEL_CLASSES.some((cls) => (byClass[cls] as Record<string, unknown> | undefined)?.["fittable"] === true);
    const boundClasses = MODEL_CLASSES.filter((cls) => byClass[cls]?.bound_to);

    const trials = this.trialPolicy();
    const tried = trials.every <= 0 ? "" : ` ${trials.every === 1 ? "Every message" : `One in ${trials.every} messages`} a class is passed over for ` +
      `goes to it anyway, as a trial (at most ${trials.perDay} a day), so its record can change.`;
    return {
      runs: corpus.runs, labelled: corpus.labelled, delivered: corpus.delivered, not_delivered: corpus.notDelivered,

      said_by_person: corpus.saidByPerson, recorded_through_api: corpus.recordedThroughApi, chosen_by_person: corpus.chosenByPerson,

      read_off_next_message: corpus.readOffNextMessage, from_run_ending: corpus.fromRunEnding,

      unlabelled_by_reason: corpus.unlabelledByReason,
      to_judge: await this.repliesToJudge(records),
      examples: { count: examples.length, delivered, not_delivered: examples.length - delivered, need_total: MIN_EXAMPLES, need_per_label: MIN_PER_LABEL },
      by_class: byClass,
      router,
      ...(ignored ? { ignored } : {}),
      last_fit: this.lastRouterFit,

      fitting: this.routerFit !== null,

      automatic: this.selfTraining !== null,

      trials: trials.every > 0 ? { every: trials.every, per_day: trials.perDay } : null,
      because: corpus.runs === 0
        ? "No messages have been routed here yet."
        : consulted.length > 0

          ? (consulted.length === 1
              ? `A router fitted on ${consulted[0]!["trained_on"]} judged runs of ${consulted[0]!["bound_to"] ?? `the ${consulted[0]!["for_class"]} class`} is consulted whenever a routed message reaches ${consulted[0]!["for_class"]}, and sends it up a class when it expects ${consulted[0]!["for_class"]} to miss.`
              : `Routers fitted on judged runs are consulted whenever a routed message reaches their class — ` +
                consulted.map((r) => `${r["for_class"]} (${r["trained_on"]} runs of ${r["bound_to"] ?? `the ${r["for_class"]} class`})`).join(", ") +
                " — and each sends it up a class when it expects its class to miss.") +
            " Auto · lowest cost starts a message at the lowest class that can take it; a class without a router keeps a short plain question and sends up work it has not been judged to answer." +
            tried
          : stale
            ? `A router fitted on ${stale["trained_on"]} judged runs of ${stale["bound_to"]} is not consulted: ${stale["for_class"]} is bound to ${bindingOf(stale["for_class"] as ModelClass) ?? "nothing"} now, and its next refit replaces or retires it.`
          : boundClasses.length === 0

            ? `${count(examples.length, "judged run")}, and no model class is bound to a model yet, so there is no choice for a router to change.`
          :
            `${count(examples.length, "judged run")}, counted by the model each class holds today: ` +
            boundClasses
              .map((cls) => `${cls} ${byClass[cls]!.examples} (${byClass[cls]!.delivered} answered)`).join(", ") +

            `. Until a class has a router, Auto · lowest cost starts at the lowest class that can take a message and moves it up by ` +
            `that class's judged replies to messages like it, a label read off the next message counting as half a verdict.${tried} ` +
            `A router needs ${MIN_EXAMPLES} of one class with at least ${MIN_PER_LABEL} ` +
            "of each outcome, and has to beat chance held out." +

            (short ? " Verdicts on replies are what fill it." : ""),
    };
  }

  private async repliesToJudge(records: readonly RoutingRecord[]): Promise<Record<string, unknown>> {
    const mtimeMs = await stat(this.routingPath).then((s) => s.mtimeMs).catch(() => 0);
    if (this.toJudgeCache && this.toJudgeCache.mtimeMs === mtimeMs) return this.toJudgeCache.value;
    const open = records
      .filter((record) => record.chose !== null && record.unlabelled !== "set_aside" &&
        record.labelledBy !== "app" && record.labelledBy !== "api" && outcomeOfRun(record.did).awaitsVerdict)
      .sort((a, b) => b.at.localeCompare(a.at));
    const shown = open.slice(0, REPLIES_TO_JUDGE);
    const events = shown.length > 0 ? await this.eventLog.eventsForSubjects(shown.map((record) => record.runId)) : [];
    const value = {
      count: open.length,
      runs: shown.map((record) => {
        const completed = events.findLast((e) => e.subject_id === record.runId && e.event_type === "assistant.completed");
        const whole = completed?.payload["text"];

        const from = completed?.payload["worked_to"];
        const reply = typeof whole === "string" && typeof from === "number" && Number.isInteger(from) && from > 0 && from < whole.length &&
          whole.slice(from).trim() !== "" ? whole.slice(from) : whole;
        const guessed = record.labelledBy === "next_message";
        return {
          run_id: record.runId,
          at: record.at,
          asked: firstWords(record.objective, 200),
          reply: typeof reply === "string" && reply.trim() !== "" ? firstWords(reply, 280) : null,
          model: `${record.chose!.provider}:${record.chose!.model}`,

          guessed: guessed ? record.delivered : null,
          ...(guessed ? { guessed_because: record.because } : {}),

          ...(record.chose?.trial === true ? { trial: true } : {}),
        };
      }),
    };
    this.toJudgeCache = { mtimeMs, value };
    return value;
  }

  private async styleCorpusExtension(): Promise<ReturnType<typeof styleCorpusExtension>> {
    const mtimeMs = await stat(this.routingPath).then((s) => s.mtimeMs).catch(() => 0);
    if (this.styleCache && this.styleCache.mtimeMs === mtimeMs) return this.styleCache.extension;
    const corpus = await buildStyleCorpus(this.routingPath, (runId) => this.eventLog.eventsForSubjects([runId]));
    if (corpus.examples.length > 0) {
      await writeStyleCorpus(join(this.cwd, ".imbra-gateway", "traces", "style-corpus.jsonl"), corpus).catch(() => undefined);
    }
    const extension = styleCorpusExtension(corpus);
    this.styleCache = { mtimeMs, extension, corpus };
    return extension;
  }

  private async embedderForRouting(): Promise<Embedder> {
    const model = await this.anEmbeddingModel().catch(() => undefined);
    if (!model) return async (texts) => texts.map(() => []);
    const base = (this.config.providers.find((p) => p.local === true)?.baseURL ?? "http://127.0.0.1:11434").replace(/\/v1\/?$/, "");
    return ollamaEmbedder(base, model);
  }

  private async messageRouterSays(
    chosenId: string,

    request: { objective: string } & Pick<RoutingAsk, "attachments" | "operation">,
  ): Promise<{ forClass: ModelClass; score: number; threshold: number; escalate: boolean; trainedOn: number } | null> {
    const provider = chosenId.split(":", 2)[0] ?? "";
    const model = chosenId.slice(provider.length + 1);
    const forClass = classOf(this.config, provider, model);
    if (!forClass) return null;
    const fitted = await loadRouter(this.cwd, forClass, "message");
    if (!fitted) return null;

    if (fitted.model.boundTo !== undefined && fitted.model.boundTo !== `${provider}:${model}`) return null;
    const said = await routeTask(fitted.model, request.objective, routingFeatures(request.objective, request), await this.embedderForRouting());
    return { forClass, score: said.score, escalate: said.escalate, threshold: fitted.model.threshold, trainedOn: fitted.model.trainedOn };
  }

  private async fitMessageRouter(command: CommandEnvelope): Promise<CommandReceipt> {
    const wanted = command.payload["for_class"];
    if (wanted !== undefined && !(MODEL_CLASSES as readonly string[]).includes(String(wanted))) {
      throw new GatewayCommandError(422, "invalid_command", `for_class must be one of ${MODEL_CLASSES.join(", ")}.`);
    }
    if (this.routerFit) {
      throw new GatewayCommandError(409, "already_running", "A router fit is already in progress.");
    }

    this.routerFit = this.runRouterFit(typeof wanted === "string" ? (wanted as ModelClass) : undefined)
      .catch(async (error: unknown) => {
        const fit: Record<string, unknown> = {
          at: nowIso(), for_class: typeof wanted === "string" ? wanted : null, kind: "failed",
          reason: error instanceof Error ? error.message : String(error),
        };
        this.lastRouterFit = fit;
        await this.appendEvent("routing.fitted", "routing", fit).catch(() => undefined);
      })
      .finally(() => {
        this.routerFit = null;
      });
    await this.appendEvent("routing.fit_started", "routing", { for_class: typeof wanted === "string" ? wanted : null });
    const receipt: CommandReceipt = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,
      state: "accepted",
      revision: this.document.execution.revision,
    };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private readonly classNow = (provider: string, model: string): ModelClass | undefined => classHeld(this.config, provider, model);

  private async runRouterFit(wanted: ModelClass | undefined, trigger: "person" | "automatic" = "person"): Promise<void> {
    await this.backfillRequestFailures();
    const records = await readRouting(this.routingPath).catch(() => []);
    const bound = MODEL_CLASSES.filter((cls) => this.config.modelClasses[cls]?.model);

    const consultable = bound.filter((cls) => this.routerCanAct(cls));
    const byClass = consultable
      .map((cls) => ({ cls, examples: routerExamplesFrom(records, cls, this.classNow) }))
      .sort((a, b) => b.examples.length - a.examples.length);
    const targets = wanted !== undefined
      ? (this.routerCanAct(wanted) ? [{ cls: wanted, examples: routerExamplesFrom(records, wanted, this.classNow) }] : [])
      : trigger === "automatic" ? byClass : byClass.slice(0, 1);
    const directory = join(this.cwd, ".imbra-gateway", "routers");
    await mkdir(directory, { recursive: true });
    if (targets.length === 0) {

      if (trigger === "automatic") return;
      const fit: Record<string, unknown> = {
        at: nowIso(), for_class: wanted ?? null, trigger,
        kind: bound.length === 0 ? "insufficient" : "unconsultable",
        reason: bound.length === 0
          ? "no model class is bound to a model yet, so there is no choice for a router to change"
          : `a router can only send a message up to a bound class above the one it judges, and ${wanted ?? bound.join(", ")} ${wanted || bound.length === 1 ? "has" : "have"} none above`,
      };
      this.lastRouterFit = fit;
      if (wanted && this.routerFitsByClass) this.routerFitsByClass[wanted] = fit;
      const path = join(directory, "message-last-fit.json");
      await writeFile(`${path}.tmp`, JSON.stringify(fit));
      await rename(`${path}.tmp`, path);
      await this.appendEvent("routing.fitted", "routing", fit);
      return;
    }
    let embedder: Embedder | undefined;
    for (const target of targets) {
      const binding = this.config.modelClasses[target.cls];
      const boundTo = binding?.provider && binding.model ? `${binding.provider}:${binding.model}` : undefined;

      const digest = createHash("sha256")
        .update([protocolFor("message"), boundTo ?? "", ...target.examples.map((e) => `${e.delivered ? 1 : 0}${e.inferred ? "?" : ""}\t${e.task}`).sort()].join("\n"))
        .digest("hex");
      const statePath = join(directory, `message-${target.cls}-fit.json`);
      if (trigger === "automatic") {
        const previous = await readFile(statePath, "utf8").then((raw) => JSON.parse(raw) as { digest?: string }).catch(() => null);
        if (previous?.digest === digest) continue;
      }
      embedder ??= await this.embedderForRouting();
      const outcome = await trainRouter(target.examples, embedder, { forClass: target.cls, scope: "message", ...(boundTo ? { boundTo } : {}) });

      const retired = outcome.kind === "trained"
        ? (await saveRouter(this.cwd, outcome.model, outcome.evaluation, "message"), false)
        : await retireRouter(this.cwd, target.cls, "message").catch(() => false);
      const fit: Record<string, unknown> = {
        at: nowIso(), for_class: target.cls, kind: outcome.kind, trigger, digest,
        ...(boundTo ? { bound_to: boundTo } : {}),
        examples: target.examples.length,
        reason: outcome.kind === "trained"
          ? `fitted on ${outcome.model.trainedOn} judged runs; held out in ${outcome.evaluation.folds} folds` +
            (outcome.evaluation.unscored ? ` and scored on the ${outcome.evaluation.heldOut} not labelled by the next message alone,` : "") +
            ` it caught ${Math.round(outcome.evaluation.escalationRecall * 100)}% of misses at ${Math.round(outcome.evaluation.escalationPrecision * 100)}% precision`
          : outcome.reason,
        ...(outcome.kind === "trained"
          ? { trained_on: outcome.model.trainedOn, escalation_recall: outcome.evaluation.escalationRecall, escalation_precision: outcome.evaluation.escalationPrecision, chance: outcome.evaluation.chance ?? null }
          : {}),
        ...(retired ? { retired: `the ${target.cls} router this would have replaced is no longer consulted` } : {}),
      };
      this.lastRouterFit = fit;
      if (this.routerFitsByClass) this.routerFitsByClass[target.cls] = fit;
      for (const path of [statePath, join(directory, "message-last-fit.json")]) {
        await writeFile(`${path}.tmp`, JSON.stringify(fit));
        await rename(`${path}.tmp`, path);
      }
      await this.appendEvent("routing.fitted", "routing", fit);
    }
  }

  private scheduleRouterRefit(delayMs?: number, source: "verdict" | "labels" = "verdict"): void {
    const state = this.selfTraining;
    if (!state) return;
    const soon = delayMs ?? state.verdictRefitMs;
    if (source === "labels") {
      if (state.refit) return;
      this.armRouterRefit(state, Math.max(soon, state.lastRefitAt + state.labelRefitMs - Date.now()), source);
      return;
    }
    if (state.refit) clearTimeout(state.refit);
    this.armRouterRefit(state, soon, source);
  }

  private armRouterRefit(state: SelfTrainingState, delayMs: number, source: "verdict" | "labels"): void {
    state.refit = setTimeout(() => {
      state.refit = null;
      if (this.selfTraining !== state) return;
      if (this.routerFit || (source === "labels" && this.document.execution.status === "running")) {
        this.armRouterRefit(state, source === "labels" ? REFIT_RETRY_MS : delayMs, source);
        return;
      }
      state.lastRefitAt = Date.now();
      this.routerFit = this.runRouterFit(undefined, "automatic")
        .catch(async (error: unknown) => {
          const fit: Record<string, unknown> = {
            at: nowIso(), for_class: null, kind: "failed", trigger: "automatic",
            reason: error instanceof Error ? error.message : String(error),
          };
          this.lastRouterFit = fit;
          await this.appendEvent("routing.fitted", "routing", fit).catch(() => undefined);
        })
        .finally(() => {
          this.routerFit = null;
        });
    }, delayMs);
    state.refit.unref?.();
  }

  private routingBackfilled = false;

  private async backfillRequestFailures(): Promise<void> {
    if (this.routingBackfilled) return;
    this.routingBackfilled = true;
    const records = await readRouting(this.routingPath).catch((): RoutingRecord[] => []);
    for (const record of records) {
      if ((record.did.status !== "failed" && record.did.status !== "error") || record.did.failure !== undefined) continue;
      const events = await this.eventLog.eventsForSubjects([record.runId]).catch(() => []);
      const error = [...events].reverse().find((event) => event.event_type === "error");
      const message = error && typeof error.payload["message"] === "string" ? error.payload["message"] : undefined;
      if (!message || !requestFailed(message)) continue;
      const did = { ...record.did, failure: message.slice(0, 500) };
      const judged = outcomeOfRun(did);
      await appendRouting(this.routingPath, {
        kind: "run", runId: record.runId, at: record.at, objective: record.objective, asked: record.asked,
        chose: record.chose, did, delivered: judged.delivered, because: judged.because,
      });
    }
  }

  private selfTrainingSaid: (SelfTrainingDecision & { at: string }) | null = null;

  private standingsWeighed: { at: number; waiting: WaitingSpecialist[] } | null = null;

  private selfTrainingBusy: () => string | null = () => null;

  private selfTrainingHoldReads: (() => () => void) | null = null;

  private libraryReader: ((path: string) => Promise<void>) | null = null;

  setLibraryReader(read: (path: string) => Promise<void>): void {
    this.libraryReader = read;
  }

  private modelDownloads: { pull(name: string, signal?: AbortSignal): Promise<void> } | null = null;

  setModelDownloads(downloads: { pull(name: string, signal?: AbortSignal): Promise<void> }): void {
    this.modelDownloads = downloads;
  }

  private workspaceToolHost(): WorkspaceToolHost {
    const internal = (commandType: string, payload: Record<string, unknown>): CommandEnvelope => ({
      command_id: `command-${randomUUID()}`,
      idempotency_key: `${commandType}:chat:${randomUUID()}`,
      command_type: commandType,
      target_id: "config",
      payload,
    }) as unknown as CommandEnvelope;
    const binding = (value: { provider?: string | undefined; model?: string | undefined } | undefined): string | null =>
      value?.provider && value.model ? `${value.provider}:${value.model}` : null;
    const localBase = (): string | null => {
      const local = this.config.providers.find((provider) => provider.local === true && provider.kind === "openai");
      return local ? (local.baseURL ?? "http://127.0.0.1:11434/v1").replace(/\/v1\/?$/, "").replace(/\/+$/, "") : null;
    };
    return {
      settings: async (): Promise<WorkspaceSettings> => {
        const rows = await (this.localModels ?? localModelsExtension)().catch(() => []);
        const classes = this.modelClassesExtension(rows);
        const readers = (await this.readersExtension(rows)) as { picture: { chosen: string | null; effective: { value: string } | null; options: Array<{ value: string }> } };
        const secrets = this.config.providers.flatMap((provider) => (provider.apiKey ? [provider.apiKey] : []));
        const bound = (cls: ModelClassName) => binding(this.config.modelClasses[cls] as { provider?: string; model?: string } | undefined);
        return {
          modelClasses: { frontier: bound("frontier"), mid: bound("mid"), small: bound("small"), choices: classes.candidates.map((candidate) => `${candidate.provider}:${candidate.model}`) },
          pictureReader: { chosen: readers.picture.chosen, now: readers.picture.effective?.value ?? null, choices: readers.picture.options.map((option) => option.value) },
          providers: this.config.providers.map((provider) => ({
            id: provider.id,
            baseURL: provider.baseURL && !secrets.some((secret) => provider.baseURL!.includes(secret)) ? provider.baseURL : null,
            defaultModel: provider.defaultModel ?? null,
            local: provider.local === true,
            keyEnv: provider.apiKeyEnv ?? null,
            keyPresent: (provider.apiKey ?? "").trim() !== "",
          })),
          localModels: (rows as Array<{ name?: unknown }>).flatMap((row) => (typeof row.name === "string" ? [row.name] : [])),
          downloads: join(this.cwd, ".imbra-gateway", "downloads"),
        };
      },
      setModelClass: async (cls, value) => {
        const fallback = this.config.providers.find((provider) => provider.id === this.config.defaultProvider);
        const payload: Record<string, unknown> = {};
        for (const each of ["frontier", "mid", "small"] as const) {
          payload[each] = each === cls
            ? value
            : binding(this.config.modelClasses[each] as { provider?: string; model?: string } | undefined) ?? (fallback?.defaultModel ? `${fallback.id}:${fallback.defaultModel}` : value);
        }
        await this.setModelClasses(internal("config.model_classes.set", payload));
      },
      setPictureReader: async (value) => {
        await this.setReaders(internal("config.readers.set", { picture: value }));
      },
      addProvider: async (provider) => {
        const path = writeProvider(provider);
        this.config = loadConfig(this.cwd);
        this.configSeen = this.configStamp();
        await this.appendEvent("config.provider_added", "config", { id: provider.id, base_url: provider.baseURL, model: provider.model, api_key_env: provider.apiKeyEnv, path });
        void this.readProviderModels().catch(() => undefined);
        this.document.session.extensions = { ...this.document.session.extensions, "imbra.app:model_classes": this.modelClassesExtension() as unknown as JsonValue };
        return { keyPresent: (process.env[provider.apiKeyEnv] ?? "").trim() !== "" };
      },
      removeProvider: async (id) => {
        const removed = this.forgetProvider(id);
        await this.appendEvent("config.provider_removed", "config", { provider: id, cleared: removed.cleared, path: removed.path });
        return { cleared: removed.cleared };
      },
      pullLocalModel: async (name, signal) => {

        if (this.modelDownloads) return this.modelDownloads.pull(name, signal);
        const base = localBase();
        if (base === null) throw new Error("no local runtime is configured to pull a model into");
        const response = await fetch(`${base}/api/pull`, { method: "POST", body: JSON.stringify({ model: name, stream: true }), ...(signal ? { signal } : {}) });
        if (!response.ok || !response.body) throw new Error(`the local runtime answered ${response.status}`);

        let held = "";
        let finished = false;
        const decoder = new TextDecoder();
        for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
          held += decoder.decode(chunk, { stream: true });
          let cut: number;
          while ((cut = held.indexOf("\n")) >= 0) {
            const line = held.slice(0, cut).trim();
            held = held.slice(cut + 1);
            if (line === "") continue;
            const said = JSON.parse(line) as { status?: unknown; error?: unknown };
            if (typeof said.error === "string") throw new Error(said.error);
            if (said.status === "success") finished = true;
          }
        }
        if (!finished) throw new Error("the local runtime stopped before the model was complete");
        await this.appendEvent("model.pulled", "config", { model: name });
      },
      ...(this.libraryReader ? { readIntoLibrary: this.libraryReader } : {}),
    };
  }

  private readonly providerModelLists = new Map<string, { at: string; models: string[]; checkedAt: number }>();
  private providerModelsReading: Promise<void> | null = null;

  private providerModelFetch: ((provider: ProviderConfig) => Promise<string[]>) | null = null;

  startProviderModelDiscovery(
    list: (provider: ProviderConfig) => Promise<string[]> = providerModelList,
    check: (provider: ProviderConfig, model: string) => Promise<{ ok: boolean; reason?: string }> = modelAnswers,
  ): void {
    this.providerModelFetch = list;
    this.modelCheckFetch = check;
    void this.readProviderModels().then(() => {
      this.document.session.extensions = { ...this.document.session.extensions, "imbra.app:model_classes": this.modelClassesExtension() as unknown as JsonValue };
    }).catch(() => undefined);
  }

  private modelChecks: Map<string, { at: string; ok: boolean; reason?: string }> | null = null;
  private modelCheckFetch: ((provider: ProviderConfig, model: string) => Promise<{ ok: boolean; reason?: string }>) | null = null;
  private modelChecksRunning = false;

  private get modelChecksPath(): string {
    return join(this.cwd, ".imbra-gateway", "model-checks.json");
  }

  private async heldModelChecks(): Promise<Map<string, { at: string; ok: boolean; reason?: string }>> {
    if (this.modelChecks) return this.modelChecks;
    const raw = await readFile(this.modelChecksPath, "utf8").then((text) => JSON.parse(text) as unknown, () => ({}));
    const held = new Map<string, { at: string; ok: boolean; reason?: string }>();
    if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
      for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        const row = value as { at?: unknown; ok?: unknown; reason?: unknown };
        if (typeof row?.at === "string" && typeof row.ok === "boolean") held.set(key, { at: row.at, ok: row.ok, ...(typeof row.reason === "string" ? { reason: row.reason } : {}) });
      }
    }
    this.modelChecks = held;
    return held;
  }

  private async checkListedModels(): Promise<void> {
    const check = this.modelCheckFetch;
    if (check === null || this.modelChecksRunning) return;
    this.modelChecksRunning = true;
    try {
      const held = await this.heldModelChecks();
      const lastAnswered = await this.modelsAnswered().catch((): Record<string, string> => ({}));
      const now = Date.now();
      let changed = false;
      for (const provider of this.config.providers) {
        if (provider.kind !== "openai" || provider.local === true || (provider.apiKey ?? "").trim() === "") continue;

        const models = new Set([...(provider.defaultModel ? [provider.defaultModel] : []), ...(this.providerModelLists.get(provider.id)?.models ?? [])]);
        for (const model of models) {
          const key = `${provider.id}:${model}`;
          if (lastAnswered[key] !== undefined) continue;
          const was = held.get(key);
          if (was && (was.ok || now - Date.parse(was.at) < MODEL_CHECK_RETRY_MS)) continue;
          const result = await check(provider, model).catch((error: unknown) => ({ ok: false, reason: (error as Error).message }));
          const secrets = this.config.providers.flatMap((p) => (p.apiKey ? [p.apiKey] : []));
          const reason = secrets.reduce((said, secret) => said.split(secret).join("[key]"), result.reason ?? "").slice(0, 200);
          held.set(key, { at: new Date().toISOString(), ok: result.ok, ...(result.ok ? {} : { reason: reason || "no answer" }) });
          changed = true;
        }
      }
      if (changed) {
        await mkdir(dirname(this.modelChecksPath), { recursive: true });
        await writeFile(this.modelChecksPath, `${JSON.stringify(Object.fromEntries(held), null, 2)}\n`, "utf8");
      }
    } finally {
      this.modelChecksRunning = false;
    }
  }

  private async readProviderModels(): Promise<void> {
    const list = this.providerModelFetch;
    if (list === null) return;
    if (this.providerModelsReading) return this.providerModelsReading;
    const now = Date.now();
    const due = this.config.providers.filter((provider) => provider.kind === "openai" && provider.local !== true &&
      (provider.apiKey ?? "").trim() !== "" && (this.providerModelLists.get(provider.id)?.checkedAt ?? 0) < now - PROVIDER_MODELS_EVERY_MS);
    if (due.length === 0) return;
    this.providerModelsReading = Promise.all(due.map(async (provider) => {
      const held = this.providerModelLists.get(provider.id);
      const models = await list(provider).catch(() => null);
      this.providerModelLists.set(provider.id, models === null
        ? { at: held?.at ?? "", models: held?.models ?? [], checkedAt: Date.now() }
        : { at: new Date().toISOString(), models, checkedAt: Date.now() });
    })).then(() => { if (process.env.IMBRA_GATEWAY_PROBE_MODELS === "1") void this.checkListedModels().catch(() => undefined); }).finally(() => { this.providerModelsReading = null; });
    return this.providerModelsReading;
  }

  async closeInterruptedTraining(): Promise<number> {
    return (await this.jobStore.closeInterrupted?.()) ?? 0;
  }

  startSelfTraining(options: {
    everyMs?: number; busy?: () => string | null; routerDelayMs?: number; firstLookMs?: number;

    holdReads?: () => () => void;

    labelRefitMs?: number; verdictRefitMs?: number;
  } = {}): void {
    if (this.selfTraining) return;
    const state: SelfTrainingState = {
      refit: null, lastRefitAt: 0, labelRefitMs: options.labelRefitMs ?? LABEL_REFIT_MS, verdictRefitMs: options.verdictRefitMs ?? 5_000,
      timer: null, firstLook: null,
    };
    this.selfTraining = state;
    if (options.busy) this.selfTrainingBusy = options.busy;
    if (options.holdReads) this.selfTrainingHoldReads = options.holdReads;

    this.scheduleRouterRefit(options.routerDelayMs ?? 30_000);
    const tick = (): void => {
      void this.selfTrainingTick().catch(() => undefined);
    };
    state.timer = setInterval(tick, options.everyMs ?? 10 * 60_000);
    state.timer.unref?.();

    state.firstLook = setTimeout(tick, options.firstLookMs ?? 60_000);
    state.firstLook.unref?.();
  }

  stopSelfTraining(): void {
    const state = this.selfTraining;
    if (!state) return;
    if (state.refit) clearTimeout(state.refit);
    if (state.timer) clearInterval(state.timer);
    if (state.firstLook) clearTimeout(state.firstLook);
    this.selfTraining = null;
  }

  private async selfTrainingEvidence(): Promise<SpecialistEvidence[]> {
    const calls = await this.toolCalls();
    const imported = await readImported(this.importedPath).catch(() => []);
    const style = await buildStyleCorpus(this.routingPath, (runId) => this.eventLog.eventsForSubjects([runId])).catch(() => undefined);
    const pages = await readCorrectedPages(this.answeredPath).catch(() => []);
    const evidence: SpecialistEvidence[] = [];
    for (const specialist of SELF_TRAINED) {
      if (specialist === "reply-style") {
        evidence.push(this.replyStyleEvidence(style));
      } else if (specialist === "page-reader") {
        const examples = readerExamples(pages);
        const thin = whyNoReader(pages, examples);
        evidence.push({ specialist, examples: examples.length, pinned: 0, ...(thin ? { notReady: thin } : {}) });
      } else {
        const examples = corpusFor(specialist === "tool-call-reasoner" ? "reasoner" : "formatter", calls, specialist === "tool-call-reasoner" ? [] : imported);
        const enough = enoughToFit(examples, calls.length);
        evidence.push({ specialist, examples: examples.length, pinned: 0, ...(enough.ok ? {} : { notReady: enough.because }) });
      }
    }
    return evidence;
  }

  private replyStyleEvidence(style: StyleCorpus | undefined): SpecialistEvidence {
    const examples = style ? styleExamples(style, (provider, model) => (provider && model ? this.classNow(provider, model) : undefined)) : [];
    const thin = whyNotStyle(style);
    return {
      specialist: "reply-style", examples: examples.length, pinned: examples.filter((e) => e.holdOut === true).length,
      ...(thin ? { notReady: thin } : {}),
    };
  }

  private replyStyleStanding(jobs: readonly TrainingJob[]): WaitingSpecialist | null {
    const weighed = this.standingsWeighed;
    const style = this.styleCache;
    if (!weighed || !style || style.mtimeMs <= weighed.at) return null;
    return standings([this.replyStyleEvidence(style.corpus)], jobs)[0] ?? null;
  }

  private async automaticBase(specialist: SelfTrainedSpecialist): Promise<{ model: string; hyperparameters: Record<string, number | string> } | { refused: string }> {
    const serving = await this.jobStore.serving(specialist).catch(() => undefined);
    const jobs = (await this.jobStore.jobs().catch(() => [])).filter((job) => job.recipe.id.startsWith(`${specialist}-`));
    const promoted = jobs.filter((job) => job.decision?.promote).at(-1);
    const last = jobs.at(-1);
    const model = serving?.base ?? promoted?.recipe.base.model ?? last?.recipe.base.model ?? "mlx-community/Qwen2.5-1.5B-Instruct-4bit";
    const cached = join(homedir(), ".cache", "huggingface", "hub", `models--${model.replace(/\//g, "--")}`);
    if (!model.startsWith("/") && !(await stat(cached).then(() => true).catch(() => false))) {
      return { refused: `the base model ${model} is not on this machine, and an automatic fit never downloads one` };
    }

    const chosen = (promoted ?? last)?.recipe.hyperparameters ?? {};
    const tuning = readTuning(chosen);
    return { model, hyperparameters: tuning.ok ? tuning.hyperparameters : {} };
  }

  private async selfTrainingTick(): Promise<void> {
    if (!this.selfTraining) return;
    const lastRun = await stat(this.routingPath).then((s) => s.mtimeMs).catch(() => null);
    const machine = {
      trainerAvailable: trainerAvailable(),
      fitRunning: this.training !== null,
      busy: this.document.execution.status === "running" ? "a run is in progress" : this.selfTrainingBusy() ?? heavyLoad(),
      sinceActivityMs: lastRun === null ? null : Date.now() - lastRun,
      onBattery: await onBattery(),
    };
    const jobs = await this.jobStore.jobs().catch(() => []);

    const wait = machineWait(machine);
    let decision: SelfTrainingDecision;
    if (wait === null) {
      const evidence = await this.selfTrainingEvidence();
      decision = nextFit(evidence, jobs, machine);
      this.standingsWeighed = { at: Date.now(), waiting: standings(evidence, jobs) };
    } else {

      if (this.standingsWeighed === null || Date.now() - this.standingsWeighed.at >= STANDINGS_EVERY_MS) {
        this.standingsWeighed = { at: Date.now(), waiting: standings(await this.selfTrainingEvidence(), jobs) };
      }
      decision = { start: false, because: wait, waiting: this.standingsWeighed.waiting };
    }
    this.selfTrainingSaid = { ...decision, at: nowIso() };
    if (!decision.start) return;
    const base = await this.automaticBase(decision.specialist);
    if ("refused" in base) {
      this.selfTrainingSaid = { start: false, because: base.refused, waiting: decision.waiting, at: nowIso() };
      return;
    }
    const stop = new AbortController();
    await this.startTraining(
      {
        command_id: `command-${randomUUID()}`,
        idempotency_key: `self-training-${randomUUID()}`,
        command_type: "training.start",
        payload: { specialist: decision.specialist, base_model: base.model, target: "local", hyperparameters: base.hyperparameters },
      } as unknown as CommandEnvelope,
      { signal: stop.signal },
    );
    await this.appendEvent("training.automatic", decision.specialist, { specialist: decision.specialist, because: decision.because, base_model: base.model });

    const watch = setInterval(() => {
      if (this.document.execution.status === "running") stop.abort(new Error(YIELDED));
    }, 5_000);
    watch.unref?.();

    const release = this.selfTrainingHoldReads?.() ?? (() => undefined);
    const fit = this.training as Promise<unknown> | null;
    void (fit ?? Promise.resolve()).finally(() => { clearInterval(watch); release(); });
  }

  private selfTrainingExtension(): Record<string, unknown> {
    const said = this.selfTrainingSaid;
    return {
      enabled: this.selfTraining !== null,
      ...(said
        ? {
            at: said.at,
            started: said.start ? said.specialist : null,
            because: said.because,
            waiting: said.waiting
              .map((w) => (w.specialist === "reply-style" && this.replyStyleNow ? this.replyStyleNow : w))
              .map((w) => ({ specialist: w.specialist, because: w.because, ...(w.ready ? { ready: true } : {}) })),

            weighed_at: this.standingsWeighed ? new Date(this.standingsWeighed.at).toISOString() : null,
          }
        : {}),
    };
  }

  async runRoutine(routine: {
    id: string;
    objective: string;
    owner?: string;
    authority?: Authority;
  }): Promise<"satisfied" | "failed" | "skipped"> {

    if (this.busyNow) return "skipped";
    this.busyNow = true;
    try {
      const at = nowIso();
      await this.submitCommand({
        schema_version: CLIENT_PROTOCOL_VERSION,
        command_id: `command-routine-${routine.id}-${Date.now().toString(36)}`,
        client_request_id: `routine:${routine.id}`,
        idempotency_key: `routine:${routine.id}:${Date.now().toString(36)}`,
        command_type: "problem.submit",
        target_id: this.document.session.session_id,
        scope: workspaceScope(this.cwd),

        authority: routine.authority ?? buildAuthority({
          principals: routine.owner ? [routine.owner] : [],
          readable_scopes: [workspaceScope(this.cwd)],
          writable_scopes: [],
          allowed_effects: ["pure", "read"],
          approvals: [],
        }),
        issued_at: at,
        deadline: new Date(Date.parse(at) + ROUTINE_DEADLINE_MS).toISOString(),
        expected_revision: null,
        extensions: {},
        payload: { objective: routine.objective },
      });
    } catch {
      this.busyNow = false;
      return "failed";
    }
    try {

      await this.waitForIdle();
      return this.document.result.status === "satisfied" ? "satisfied" : "failed";
    } finally {
      this.busyNow = false;
    }
  }

  async runFromChannel(text: string, binding: { principal: string; authority: Authority }): Promise<string> {
    if (this.busyNow) return "Busy with something else right now. Send that again in a moment.";
    this.busyNow = true;
    try {
      const at = nowIso();
      await this.submitCommand({
        schema_version: CLIENT_PROTOCOL_VERSION,
        command_id: `command-channel-${Date.now().toString(36)}`,
        client_request_id: `channel:${binding.principal}`,
        idempotency_key: `channel:${Date.now().toString(36)}`,
        command_type: "problem.submit",
        target_id: this.document.session.session_id,
        scope: workspaceScope(this.cwd),
        authority: binding.authority,
        issued_at: at,
        deadline: new Date(Date.parse(at) + ROUTINE_DEADLINE_MS).toISOString(),
        expected_revision: null,
        extensions: {},
        payload: { objective: text },
      });
      await this.waitForIdle();

      const result = this.document.result;
      const output = result.output;
      if (result.status === "satisfied" && output) {
        const answer = await this.getArtifactContent(output.artifact_id)
          .then((a) => a.content.toString("utf8"))
          .catch(() => "");
        if (answer.trim() !== "") return answer;
      }

      const why = result.limitations[0];
      return why ? `That did not finish: ${why}` : "That ran but produced nothing to report.";
    } catch (error) {
      return `That could not be run: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      this.busyNow = false;
    }
  }

  onApprovalNeeded(watch: (a: { approvalId: string; summary: string }) => void): () => void {
    this.approvalWatchers.add(watch);
    return () => this.approvalWatchers.delete(watch);
  }

  answerApproval(approvalId: string, granted: boolean): boolean {
    const resolver = this.pendingApprovals.get(approvalId);
    if (!resolver) return false;
    const envelope = this.document.approvals.find(item => item.approval_id === approvalId);
    if (!envelope || Date.parse(envelope.expires_at) <= Date.now()) {
      resolver.expire(envelope ? "expired" : "run_ended");
      return false;
    }
    resolver.resolve(granted);
    return true;
  }

  private async importHarnessHistory(command: CommandEnvelope): Promise<CommandReceipt> {
    const maxSessions = typeof command.payload["max_sessions"] === "number" ? command.payload["max_sessions"] : 20;
    const since = typeof command.payload["since"] === "string" ? command.payload["since"] : undefined;

    const offering = builtinTools.map((tool) => tool.name);
    const held = new Set((await this.toolCalls()).map(exampleKey));

    let sessions = 0;
    let calls = 0;
    let added = 0;
    let thinking = 0;
    let turns = 0;
    let credentialsRemoved = 0;

    const reasons = new Map<string, string>();
    const tools = new Map<string, number>();

    for (const source of defaultHistorySources()) {
      for await (const session of readHistory(source, { maxSessions, ...(since ? { since } : {}) })) {
        sessions += 1;
        calls += session.calls.length;
        thinking += session.thought.length;
        turns += session.asked.length;

        const examples = examplesFrom(session, {
          modelClass: "frontier",
          model: session.harness,
          offering,
        }).map((e) => {
          const { value, hits } = redactDeep(e, credentialRules());
          credentialsRemoved += hits;
          return value as typeof e;
        });

        for (const example of examples) {
          if (example.reasoning) reasons.set(exampleKey(example), example.reasoning);
        }
        const fresh = examples.filter((example) => {
          const key = exampleKey(example);
          if (held.has(key)) return false;
          held.add(key);
          return true;
        });
        for (const example of fresh) tools.set(example.tool, (tools.get(example.tool) ?? 0) + 1);
        if (fresh.length > 0) {
          await mkdir(dirname(this.toolCallPath), { recursive: true });

          await appendFile(
            this.toolCallPath,
            fresh.map((e) => JSON.stringify({ ...e, from: sessionId(session) })).join("\n") + "\n",
            "utf8",
          );
          added += fresh.length;
        }
      }
    }

    const enriched = await enrichWithReasoning(this.toolCallPath, reasons, {
      readCorpus: (path) => readToolCalls(path).catch(() => []),
      writeCorpus: async (path, examples) => {

        const staging = `${path}.rewriting`;
        await writeFile(staging, examples.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8");
        await rename(staging, path);
      },
    }).catch(() => null);

    this.document.execution.revision += 1;
    await this.appendEvent("history.imported", "history", {
      sessions,
      turns,

      reasoning_blocks: thinking,
      reasoning_kept: reasons.size,

      credentials_removed: credentialsRemoved,
      ...(enriched ? { reasoning_filled: enriched.filled } : {}),
      calls_seen: calls,
      calls_added: added,
      tools: [...tools.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([tool, n]) => ({ tool, n })),
    });
    const receipt: CommandReceipt = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,
      state: "applied",
      revision: this.document.execution.revision,
    };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private async measureRecogniser(command: CommandEnvelope): Promise<CommandReceipt> {
    const pages = typeof command.payload["pages"] === "number" ? command.payload["pages"] : undefined;

    await this.improveRecogniser(pages === undefined ? {} : { pages });
    this.document.execution.revision += 1;
    this.document = { ...this.document, ...(await this.opticalSection()) };
    const receipt: CommandReceipt = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,

      state: "applied",
      revision: this.document.execution.revision,
    };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private async correctKnowledgeItem(command: CommandEnvelope): Promise<CommandReceipt> {
    const itemId = typeof command.payload["item_id"] === "string" ? command.payload["item_id"].trim() : "";
    const corrected = typeof command.payload["text"] === "string" ? command.payload["text"].trim() : "";
    if (!itemId) throw new GatewayCommandError(422, "invalid_command", "item_id is required.");
    if (!corrected) {

      throw new GatewayCommandError(
        422,
        "invalid_command",
        "A correction needs the corrected text. To remove a claim rather than fix it, retire it.",
      );
    }
    if (corrected.length > CORRECTION_LIMIT) {
      throw new GatewayCommandError(
        422,
        "invalid_command",
        `A correction is limited to ${CORRECTION_LIMIT} characters; this one is ${corrected.length}.`,
      );
    }

    const store = join(this.cwd, ".imbra-gateway", "knowledge");
    const source = createFileKnowledgeSource(store);
    const sink = createFileKnowledgeSink(store, source);
    const existing = await source.getItem(itemId).catch(() => undefined);
    if (!existing) {
      throw new GatewayCommandError(404, "not_found", `No stored item ${itemId}. It may already be gone.`);
    }
    if (itemId.startsWith("mixle:")) {
      const was = existing.text_surface ?? "";
      const agrees = was.trim() === corrected;
      const sourceId = "human-review-" + createHash("sha256").update(JSON.stringify([itemId, corrected, "runtime:operator"])).digest("hex");
      const producer = { actor: "runtime:operator", method: "human review", reviewed_item: itemId };
      await observeWithMixle(join(store, "mixle-substrate"), {
        operation: "observe", sources: [{ id: sourceId, kind: "record", text: corrected,
          links: [itemId.slice("mixle:".length)], payload: { reviewed_item: itemId, agrees },
          provenance: { source: "agent://runtime:operator", uncertainty: { basis: "human review", calibrated: false,
            limits: "A person's review is an observation. No measurement protocol or independent validation was supplied." } } }],
        observations: [
          { id: sourceId + "-review", claim: was, source_id: sourceId, tier: "model_assertion", direction: agrees ? "+" : "-", produced_by: producer },
          ...(!agrees ? [{ id: sourceId + "-revision", claim: corrected, source_id: sourceId, tier: "model_assertion", produced_by: producer }] : []),
        ],
      });
      await this.refreshKnowledge(true);
      await this.appendEvent(agrees ? "knowledge.confirmed" : "knowledge.corrected", itemId,
        { item_id: itemId, by: "runtime:operator", basis: "human review", probabilistic: true, teaches_recogniser: false });
      this.document.execution.revision += 1;
      const receipt: CommandReceipt = { command_id: command.command_id, idempotency_key: command.idempotency_key,
        state: "applied", revision: this.document.execution.revision };
      this.commandReceipts.set(command.idempotency_key, receipt);
      return receipt;
    }
    const basis = (existing.uncertainty as { basis?: unknown } | undefined)?.basis;
    const at = new Date().toISOString();

    const caveat = (existing.uncertainty as { limits?: unknown } | undefined)?.limits;
    const withoutCaveat = (text: string): string => {
      if (typeof caveat !== "string" || caveat === "") return text;
      const suffix = `(${caveat})`;
      const trimmed = text.trimEnd();
      return trimmed.endsWith(suffix) ? trimmed.slice(0, -suffix.length).trimEnd() : text;
    };
    const was = withoutCaveat(typeof existing.text_surface === "string" ? existing.text_surface : "");
    const answer = withoutCaveat(corrected);

    if (was.trim() === answer) {
      await appendJudgement(this.judgementPath, {
        at,
        item: itemId,
        predicted: claimConfidence(existing) ?? 0.5,
        correct: true,
        basis: typeof basis === "string" ? basis : null,
      });
      await this.appendEvent("knowledge.confirmed", itemId, {
        item_id: itemId,
        by: "runtime:operator",
        basis: typeof basis === "string" ? basis : null,
      });
      this.document.execution.revision += 1;
      const confirmed: CommandReceipt = {
        command_id: command.command_id,
        idempotency_key: command.idempotency_key,
        state: "applied",
        revision: this.document.execution.revision,
      };
      this.commandReceipts.set(command.idempotency_key, confirmed);
      return confirmed;
    }
    const base = await sink.currentBundle();
    await sink.applyDelta(
      validateKnowledgeDeltaProposal(base, {
        base_bundle_id: base.id,
        base_revision: base.revision ?? 1,
        produced_by: "runtime:operator",
        add_items: [{

          id: `corrected:${createHash("sha256").update(`${itemId}${at}`).digest("hex").slice(0, 24)}`,
          kind: existing.kind,
          modality: existing.modality,
          schema_uri: "https://mixle.dev/schema/agent-contribution",
          content_hash: createHash("sha256").update(answer).digest("hex"),
          payload: {

            ...(typeof existing.payload === "object" && existing.payload !== null ? existing.payload : {}),
            basis: "checked",
            checked_by: "person",
            corrected_from: itemId,
            was,
          },
          text_surface: answer,
          provenance: [{ uri: `agent://runtime:operator`, captured_at: at }],
          supersedes: [itemId],
          uncertainty: { basis: "checked", checked_by: "person", corrected_from: itemId },
          created_at: at,
        }],
        supersede_item_ids: [itemId],
        schema_version: KNOWLEDGE_EXCHANGE_SCHEMA_VERSION,
      }),
    );

    if (basis === "recognized" && was.trim() !== "") {

      const roots = await knownRoots(this.rootsPath).catch(() => []);
      const source = resolveSource(roots, (existing.payload ?? {}) as { root?: unknown; path?: unknown });
      await appendAnsweredPages(this.answeredPath, [{
        recognised: was,
        truth: answer,
        at,
        item: itemId,
        ...(source ? { source } : {}),
      }]);
    }

    await appendJudgement(this.judgementPath, {
      at,
      item: itemId,

      predicted: claimConfidence(existing) ?? 0.5,

      correct: false,
      basis: typeof basis === "string" ? basis : null,
    }).catch(() => undefined);

    await this.refreshKnowledge(true);
    await this.appendEvent("knowledge.corrected", itemId, {
      item_id: itemId,
      by: "runtime:operator",
      basis: typeof basis === "string" ? basis : null,

      was_characters: was.length,
      now_characters: corrected.length,
      teaches_recogniser: basis === "recognized",
    });

    const receipt: CommandReceipt = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,
      state: "applied",
      revision: this.document.execution.revision,
    };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private async standApproval(command: CommandEnvelope): Promise<CommandReceipt> {

    const named = typeof command.payload["run_id"] === "string" ? command.payload["run_id"].trim() : "";
    const running = this.document.execution.status === "running" || this.document.execution.status === "pending";
    const runId = named !== "" ? named : running ? this.document.execution.run_id : "";
    if (!runId) {
      throw new GatewayCommandError(
        422,
        "no_run",
        "Nothing is running, so there is nothing to grant this for. Name a run, or grant it while one is going.",
      );
    }
    const asked = command.payload["tools"];
    const tools = (Array.isArray(asked) ? asked : [])
      .filter((t): t is string => typeof t === "string" && t.trim() !== "")
      .map((t) => t.trim());
    if (tools.length === 0) {
      throw new GatewayCommandError(422, "no_tools", "Say which tools to stop asking about.");
    }

    const outside = tools.filter((tool) => allowedEffects([tool]).includes("external") || tool.includes("__"));
    if (outside.length > 0) {
      throw new GatewayCommandError(
        422,
        "not_standing",
        `${outside.join(", ")} reaches outside this workspace, so it is asked about every time.`,
      );
    }
    const held = this.standFor(runId, tools);
    this.document.execution.revision += 1;
    await this.appendEvent("approval.standing", runId, {
      run_id: runId,
      tools: held,
      granted_by: this.document.session.principal_id,
    });

    for (const envelope of [...this.document.approvals]) {
      if (envelope.command_id !== runId) continue;
      const pending = this.pendingApprovals.get(envelope.approval_id);
      if (!pending) continue;

      if (!held.includes(pending.tool) || envelope.requested_authority.allowed_effects.includes("external")) continue;
      this.document.approvals = this.document.approvals.filter((a) => a.approval_id !== envelope.approval_id);
      this.pendingApprovals.delete(envelope.approval_id);
      pending.resolve(true);
      await this.appendEvent("approval.decided", envelope.approval_id, {
        state: "approved",
        principal_id: this.document.session.principal_id,
        action: envelope.action,
        under_standing_grant: held.join(", "),
      });
    }
    const receipt: CommandReceipt = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,
      state: "applied",
      revision: this.document.execution.revision,
    };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private followRunControl(runId: string, control: { gate: PauseGate; inbox: SteerInbox | null }): () => void {
    this.runControls.set(runId, control);
    const unwatch = control.gate.watch(() => this.publishRunControl());
    if (control.inbox) control.inbox.onChange = () => this.publishRunControl();
    return () => {
      unwatch();
      if (control.inbox) control.inbox.onChange = undefined;
    };
  }

  private publishRunControl(): void {
    const id = this.activeRunId;
    const control = id === null ? undefined : this.runControls.get(id);
    this.document.session.extensions = { ...this.document.session.extensions,
      "imbra.app:run_control": id === null ? null : canonicalJsonObject({
        run_id: id,
        kind: this.runKinds.get(id) ?? "text",
        pause: control?.gate.state ?? "running",
        can_pause: control !== undefined,
        can_steer: control?.inbox ? !control.inbox.isClosed : false,
        waiting: control?.inbox?.pending ?? 0,
      }) };
  }

  private liveControl(command: CommandEnvelope, verb: string): { id: string; kind: RunKind; control: { gate: PauseGate; inbox: SteerInbox | null } } {
    const named = typeof command.payload["run_id"] === "string" && command.payload["run_id"].trim() !== ""
      ? command.payload["run_id"].trim() : null;
    const id = named === null ? this.activeRunId : this.modelRunParents.get(named) ?? named;
    if (id === null || id !== this.activeRunId) {

      const instead = verb === "add to" ? " Send it as a new message." : "";
      throw new GatewayCommandError(409, "run_not_running", named === null
        ? `Nothing is running to ${verb}.${instead}`
        : `That run has already finished, so there is nothing to ${verb}.${instead}`);
    }
    const kind = this.runKinds.get(id) ?? "text";
    const control = this.runControls.get(id);
    if (!control) {
      throw new GatewayCommandError(409, "run_not_pausable",
        "A picture that is being drawn has no steps to hold between. It can be stopped, but not paused or added to.");
    }
    return { id, kind, control };
  }

  private applied(command: CommandEnvelope): CommandReceipt {
    this.document.execution.revision += 1;
    const receipt: CommandReceipt = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,
      state: "applied",
      revision: this.document.execution.revision,
    };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private async holdRun(command: CommandEnvelope): Promise<CommandReceipt> {
    const pausing = command.command_type === "run.pause";
    const { control } = this.liveControl(command, pausing ? "pause" : "resume");
    if (pausing) control.gate.pause();
    else control.gate.resume();
    this.publishRunControl();
    return this.applied(command);
  }

  private async steerRun(command: CommandEnvelope): Promise<CommandReceipt> {
    const text = typeof command.payload["text"] === "string" ? command.payload["text"].trim() : "";
    if (text === "") throw new GatewayCommandError(422, "invalid_steer", "Say what to add to the run.");
    if (text.length > STEER_LIMIT) {
      throw new GatewayCommandError(422, "invalid_steer", `A message added to a running run can be at most ${STEER_LIMIT.toLocaleString("en-US")} characters.`);
    }
    const steerId = command.payload["steer_id"];
    if (typeof steerId !== "string" || !/^[A-Za-z0-9_-]{1,80}$/.test(steerId)) {
      throw new GatewayCommandError(422, "invalid_steer", "steer_id must be 1-80 letters, digits, hyphens or underscores.");
    }
    const { kind, control } = this.liveControl(command, "add to");
    if (!control.inbox) {
      throw new GatewayCommandError(409, "run_not_steerable", kind === "comparison"
        ? "A comparison sends one message to every model. Adding to it part way would give later models something the earlier ones never saw, so stop it and send a new message instead."
        : "This run cannot be added to. Stop it and send a new message instead.");
    }
    if (!control.inbox.offer({ id: steerId, text })) {
      throw new GatewayCommandError(409, "run_not_running",
        "This run has already finished, so nothing more can be added to it. Send it as a new message.");
    }
    this.publishRunControl();
    return this.applied(command);
  }

  private async stopRun(command: CommandEnvelope): Promise<CommandReceipt> {
    const named = typeof command.payload["run_id"] === "string" ? command.payload["run_id"] : null;
    const targets = named === null ? [...this.stopping.keys()] : [named];
    let stopped = 0;
    for (const id of targets) {
      const stopper = this.stopping.get(id);
      if (!stopper || stopper.signal.aborted) continue;
      stopper.abort();
      stopped += 1;
      await this.appendEvent("run.stopped", id, {
        run_id: id,
        by: "runtime:operator",

        summary: this.pictureRuns.has(id)
          ? "Stopped before the picture was finished, so there is nothing to keep."
          : "Stopped. What it had already done is kept; it was not asked to undo anything.",
      });
    }
    if (this.activeModelResponses) {
      for (const target of this.activeModelResponses.targets) {
        if (target.status === "queued" && this.stopping.get(target.run_id)?.signal.aborted) {
          target.status = "stopped";
          target.error = { code: "response_stopped", message: "Stopped before this model started. No request was sent to it." };
        }
      }
      await this.publishModelResponses(this.activeModelResponses);
    }
    this.document.execution.revision += 1;
    const receipt: CommandReceipt = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,
      state: "applied",
      revision: this.document.execution.revision,
    };
    void stopped;
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private async recordLearningSignals(
    events: readonly AgentEvent[],
    objective: string,
    dispatch: { modelClass: ModelClass; model: string },
    runId: string,
    previousObjective: string | undefined,

    routing?: { asked: RoutingAsk; chose: RoutingChoice | null; did: Omit<RoutingRun, "toolCalls"> },

    conversationRunIds: readonly string[] = [],

    typed: string | null = null,
  ): Promise<void> {
    try {
      const calls = toolCallsFromEvents(events, objective, dispatch);
      if (calls.length > 0) {
        await mkdir(dirname(this.toolCallPath), { recursive: true });
        await appendFile(
          this.toolCallPath,
          calls.map((c) => JSON.stringify({ ...c, run_id: runId })).join("\n") + "\n",
          "utf8",
        );
      }

      const signals = signalsFrom([...events], objective, previousObjective);
      for (const signal of signals) {
        this.feedbackLog.record(signal);
      }
      if (routing) {
        await this.recordRouting({ ...routing, did: { ...routing.did, toolCalls: calls.length } }, objective, runId, conversationRunIds, typed);
      }
    } catch {

    }
  }

  private async recordRouting(
    routing: { asked: RoutingAsk; chose: RoutingChoice | null; did: RoutingRun },
    objective: string,
    runId: string,

    conversationRunIds: readonly string[] = [],

    typed: string | null = null,
  ): Promise<void> {
    const at = new Date().toISOString();
    const judged = outcomeOfRun(routing.did);
    const line: TypedRoutingRecord = {
      kind: "run", runId, at, objective, typed, asked: routing.asked, chose: routing.chose, did: routing.did,
      delivered: judged.delivered, because: judged.because,
    };
    await appendRouting(this.routingPath, line);

    if (judged.delivered !== null) this.scheduleRouterRefit(undefined, "labels");
    const before = (await readRouting(this.routingPath)).filter((record) => record.runId !== runId);

    const previousId = conversationRunIds.at(-1);
    const earlier = previousId === undefined ? undefined : before.find((record) => record.runId === previousId);
    if (earlier && awaitsFollowUp(earlier)) {
      const verdict = judgedByFollowUp(earlier, objective);
      if (verdict.delivered === null) {
        await appendRouting(this.routingPath, {
          kind: "unlabelled", runId: earlier.runId, reason: verdict.reason, because: verdict.because, at,
          next_run_id: runId, similarity: verdict.similarity,
        });
      } else {
        await appendRouting(this.routingPath, {
          kind: "label", runId: earlier.runId, delivered: verdict.delivered, because: verdict.because, at,
          source: "next_message", next_run_id: runId, similarity: verdict.similarity,
        });

        this.scheduleRouterRefit(undefined, "labels");
      }
    }

    const latest = before.at(-1);
    if (latest && latest.runId !== earlier?.runId && !conversationRunIds.includes(latest.runId) &&
        !latest.asked.comparison && !routing.asked.comparison && latest.unlabelled === "awaiting_next_message") {
      await appendRouting(this.routingPath, {
        kind: "unlabelled", runId: latest.runId, reason: "next_message_elsewhere", at, next_run_id: runId,
        because: conversationRunIds.length === 0
          ? "the message answered after it named no conversation, so it could not say how this answer landed"
          : "the message answered after it continued another conversation, so it could not say how this answer landed",
      });
    }
  }

  private async formatsExtension(): Promise<Record<string, unknown>> {
    const adapters = await listAdapters(this.cwd).catch(() => []);
    const proposals = [...(await this.formatProposals()).values()].filter((p) => p.state === "writing" || p.state === "proposed" || p.state === "failed").slice(-12);
    return {
      adapters: adapters.map((a) => ({ id: a.id, extensions: a.extensions, reads: a.reads, origin: a.origin, version: a.version })),
      proposals: proposals.map((p) => ({ id: p.id, extension: p.extension, state: p.state, run_id: p.runId, sample: p.sample, ...(p.because ? { because: p.because } : {}) })),
    };
  }

  private formatProposalsHeld: Map<string, TeachProposal> | null = null;

  private async formatProposals(): Promise<Map<string, TeachProposal>> {
    if (this.formatProposalsHeld === null) {
      this.formatProposalsHeld = new Map((await readProposals(this.cwd).catch(() => [])).map((p) => [p.id, p]));

      for (const proposal of this.formatProposalsHeld.values()) {
        if (proposal.state !== "writing") continue;
        void this.waitForIdle().then(() => this.checkFormatProposal(proposal.id)).catch(() => undefined);
      }
    }
    return this.formatProposalsHeld;
  }

  private async teachFormat(command: CommandEnvelope): Promise<CommandReceipt> {
    const replayed = this.commandReceipts.get(command.idempotency_key);
    if (replayed) return replayed;
    const raw = typeof command.payload["path"] === "string" ? command.payload["path"].trim() : "";
    const note = typeof command.payload["note"] === "string" && command.payload["note"].trim() !== "" ? command.payload["note"].trim().slice(0, 1_000) : null;
    if (!raw || !isAbsolute(raw)) throw new GatewayCommandError(422, "invalid_command", "path must name a file on this machine.");
    const sample = await realpath(raw).catch(() => null);

    const held = await Promise.all([this.cwd, this.droppedDir, ...(await knownRoots(this.rootsPath).catch(() => [])).map((root) => root.path)]
      .map((root) => realpath(root).catch(() => root)));
    const within = (root: string, path: string): boolean => { const r = relative(root, path); return r !== "" && !r.startsWith("..") && !isAbsolute(r); };
    if (!sample || !(await stat(sample).then((s) => s.isFile()).catch(() => false)) || !held.some((root) => within(root, sample))) {
      throw new GatewayCommandError(422, "invalid_command", "That is not a file this workspace holds, so there is nothing to learn its format from.");
    }
    if (!/^\.[a-z0-9][a-z0-9_-]{0,14}$/.test(extname(sample).toLowerCase())) {
      throw new GatewayCommandError(422, "invalid_command", "This file has no extension, and a format is taught for an extension.");
    }
    if (this.activeRunId !== null) throw new GatewayCommandError(409, "run_busy", "Another run is active. Teaching a format is a run of its own; try again when it ends.");
    const current = adapterFor(await listAdapters(this.cwd).catch(() => []), sample);
    const improve = command.payload["improve"] === true;
    if (current && !improve) {
      throw new GatewayCommandError(409, "already_readable", `${extname(sample)} files are already read here (${current.reads}). Ask to improve that reader instead.`);
    }

    const proposals = await this.formatProposals();
    const { proposal, objective } = await prepareTeaching({ workspaceRoot: this.cwd, sample, note, current: improve ? current : undefined });
    await writeProposal(proposal);
    proposals.set(proposal.id, proposal);

    const model = typeof command.payload["model"] === "string" && command.payload["model"].trim() ? command.payload["model"].trim() : undefined;
    const runs = Array.isArray(command.payload["conversation_run_ids"]) ? command.payload["conversation_run_ids"] : undefined;
    await this.dispatchCommand({
      ...command,
      command_id: `${command.command_id}-run`,
      idempotency_key: `${command.idempotency_key}:run`,
      command_type: "problem.submit",
      payload: { objective, attachments: [sample], ...(model ? { model } : {}), ...(runs ? { conversation_run_ids: runs } : {}) },
    });
    proposal.runId = this.document.execution.run_id;
    await writeProposal(proposal);
    await this.appendEvent("format.teaching", proposal.runId, {
      proposal_id: proposal.id, extension: proposal.extension, sample: proposal.sample,
      improving: proposal.improving ? `${proposal.improving.id} v${proposal.improving.version}` : null, note,
      summary: proposal.improving ? `Improving how ${proposal.extension} files are read.` : `Learning to read ${proposal.extension} files.`,
    });

    void this.waitForIdle().then(() => this.checkFormatProposal(proposal.id)).catch(() => undefined);
    const receipt: CommandReceipt = { command_id: command.command_id, idempotency_key: command.idempotency_key, state: "accepted", revision: this.document.execution.revision };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private async checkFormatProposal(id: string): Promise<void> {
    const proposals = await this.formatProposals();
    const proposal = proposals.get(id);
    if (!proposal || proposal.state !== "writing" || this.formatChecks.has(id)) return;
    this.formatChecks.add(id);
    try {
      await this.checkWrittenAdapter(id, proposal);
    } finally {
      this.formatChecks.delete(id);
    }
  }

  private readonly formatChecks = new Set<string>();

  private async checkWrittenAdapter(id: string, proposal: TeachProposal): Promise<void> {
    const script = join(proposal.staging, "adapter.py");
    const fail = async (because: string): Promise<void> => {
      proposal.state = "failed"; proposal.because = because; await writeProposal(proposal);
      await this.appendEvent("format.failed", proposal.runId ?? id, { proposal_id: id, extension: proposal.extension, because,
        summary: `No reader for ${proposal.extension} files yet: ${because}` });
    };
    const sha256 = await digestOfScript(script).catch(() => null);
    if (!sha256) return fail("the run did not write adapter.py");
    try {
      const reading = await runAdapter(
        { id: adapterIdFor(proposal.extension), entry: script, extensions: [proposal.extension], reads: "", origin: "taught",
          version: (proposal.improving?.version ?? 0) + 1, sha256 },
        proposal.sample,
        { timeoutMs: 60_000, stateDir: join(this.cwd, ".imbra-gateway", "daemon", "adapter-state") },
      );
      const artifacts: ArtifactRef[] = [];
      const first = reading.images[0];
      if (first) {
        const bytes = Buffer.from(first.data_url.slice(first.data_url.indexOf(",") + 1), "base64");
        const stored = await this.artifactSink.put({ tool: "format-adapter", basis: "observed", callDigest: hashArtifact(`${id}:${sha256}`), isError: false }, bytes);
        const ref = buildArtifactRef({ artifact_id: stored.id, schema_id: "mixle-agent://format-preview/1", schema_version: "1.0.0",
          content_sha256: stored.id, media_type: "image/png", revision: 1, size_bytes: stored.bytes });
        if (!this.document.artifacts.some((kept) => kept.artifact_id === ref.artifact_id)) this.document.artifacts.push(ref);
        const refs = join(this.seismicDir, "refs"); await mkdir(refs, { recursive: true });
        await writeFile(join(refs, `${ref.artifact_id}.json.tmp`), JSON.stringify(ref)); await rename(join(refs, `${ref.artifact_id}.json.tmp`), join(refs, `${ref.artifact_id}.json`));
        artifacts.push(ref);
      }
      proposal.state = "proposed"; proposal.sha256 = sha256; await writeProposal(proposal);
      const lines = (await readFile(script, "utf8")).split("\n").length;
      await this.appendEvent("format.proposed", proposal.runId ?? id, {
        proposal_id: id, extension: proposal.extension, format: reading.format, text: reading.text,
        facts: Object.fromEntries(Object.entries(reading.facts).slice(0, 12)), limits: reading.limits.slice(0, 6),
        sha256, lines, script, improving: proposal.improving ? `${proposal.improving.id} v${proposal.improving.version}` : null,
        summary: `A reader for ${proposal.extension} files is ready to check: ${reading.text}`,
        ...(first ? { artifact_labels: Object.fromEntries(artifacts.map((ref) => [ref.artifact_id, first.caption || `${proposal.extension} preview`])) } : {}),
      }, artifacts);
    } catch (error) {
      await fail(error instanceof Error ? error.message : "the adapter could not be run");
    }
  }

  private async decideFormat(command: CommandEnvelope): Promise<CommandReceipt> {
    const replayed = this.commandReceipts.get(command.idempotency_key);
    if (replayed) return replayed;
    const id = typeof command.payload["proposal_id"] === "string" ? command.payload["proposal_id"] : "";
    const proposal = (await this.formatProposals()).get(id);
    if (!proposal) throw new GatewayCommandError(404, "not_found", "No reader with that proposal id is waiting here.");
    if (proposal.state !== "proposed") throw new GatewayCommandError(409, "not_proposed", `That reader is ${proposal.state}, not waiting for a decision.`);
    if (command.command_type === "format.discard") {
      proposal.state = "discarded"; await writeProposal(proposal);
      await this.appendEvent("format.discarded", proposal.runId ?? id, { proposal_id: id, extension: proposal.extension,
        summary: `The ${proposal.extension} reader was set aside; nothing was installed.` });
    } else {
      const now = await digestOfScript(join(proposal.staging, "adapter.py")).catch(() => null);
      if (now !== proposal.sha256) throw new GatewayCommandError(409, "changed_since_checked", "The script changed after it was checked. Teach it again so the new script is checked before it is approved.");
      const installed = await installAdapter(this.cwd, proposal, `${proposal.extension} files, as taught in ${proposal.runId ?? "a run"}`, command.authority?.principals?.[0] ?? null);
      proposal.state = "approved"; await writeProposal(proposal);
      await this.appendEvent("format.approved", proposal.runId ?? id, { proposal_id: id, extension: proposal.extension,
        adapter: installed.id, version: installed.version,
        summary: `${proposal.extension} files are read by ${installed.id} v${installed.version} from now on.` });
    }
    const receipt: CommandReceipt = { command_id: command.command_id, idempotency_key: command.idempotency_key, state: "applied", revision: this.document.execution.revision };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private async recordVerdict(command: CommandEnvelope): Promise<CommandReceipt> {
    const runId = typeof command.payload["run_id"] === "string" ? command.payload["run_id"].trim() : "";
    if (!/^run-[a-zA-Z0-9-]{1,160}$/.test(runId)) throw new GatewayCommandError(422, "invalid_command", "run_id must name a recorded run.");
    const delivered = command.payload["delivered"];
    if (typeof delivered !== "boolean") throw new GatewayCommandError(422, "invalid_command", "delivered must be true or false.");
    const noteRaw = command.payload["note"];
    if (noteRaw !== undefined && noteRaw !== null && typeof noteRaw !== "string") throw new GatewayCommandError(422, "invalid_command", "note must be a string.");
    const note = typeof noteRaw === "string" && noteRaw.trim() !== "" ? noteRaw.trim().slice(0, 2_000) : undefined;
    const originRaw = command.extensions?.["imbra.app:verdict_origin"];
    if (originRaw !== undefined && (typeof originRaw !== "string" || !VERDICT_ORIGIN.test(originRaw))) {
      throw new GatewayCommandError(422, "invalid_command", "imbra.app:verdict_origin must name the control the verdict was given in, such as reply_row.");
    }
    const origin = typeof originRaw === "string" ? originRaw : undefined;
    const known = (await readRouting(this.routingPath).catch(() => [])).find((record) => record.runId === runId);
    if (!known) throw new GatewayCommandError(404, "not_found", "No routed run with that id is recorded here, so there is nothing to judge.");
    const at = new Date().toISOString();

    const because = origin
      ? note ? `you said: ${note}` : delivered ? "you said it answered" : "you said it did not answer"
      : `recorded through the API: ${note ?? (delivered ? "it answered" : "it did not answer")}`;
    await appendRouting(this.routingPath, { kind: "label", runId, delivered, because, at, source: "person", ...(note ? { note } : {}), ...(origin ? { origin } : {}) });
    await this.appendEvent("feedback.verdict", runId, {
      run_id: runId, delivered, because, ...(note ? { note } : {}), by: "runtime:operator", origin: origin ?? null,
    });

    this.scheduleRouterRefit();
    const receipt: CommandReceipt = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,
      state: "applied",
      revision: this.document.execution.revision,
    };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private async setRunAside(command: CommandEnvelope): Promise<CommandReceipt> {
    const runId = typeof command.payload["run_id"] === "string" ? command.payload["run_id"].trim() : "";
    if (!/^run-[a-zA-Z0-9-]{1,160}$/.test(runId)) throw new GatewayCommandError(422, "invalid_command", "run_id must name a recorded run.");
    const originRaw = command.extensions?.["imbra.app:verdict_origin"];
    if (originRaw !== undefined && (typeof originRaw !== "string" || !VERDICT_ORIGIN.test(originRaw))) {
      throw new GatewayCommandError(422, "invalid_command", "imbra.app:verdict_origin must name the control it was given in, such as learning_panel.");
    }
    const origin = typeof originRaw === "string" ? originRaw : undefined;
    const known = (await readRouting(this.routingPath).catch(() => [])).find((record) => record.runId === runId);
    if (!known) throw new GatewayCommandError(404, "not_found", "No routed run with that id is recorded here, so there is nothing to set aside.");
    const at = new Date().toISOString();
    const because = origin ? "you said it should teach nothing" : "set aside through the API";
    await appendRouting(this.routingPath, { kind: "set_aside", runId, because, at, ...(origin ? { origin } : {}) });
    await this.appendEvent("feedback.set_aside", runId, { run_id: runId, because, by: "runtime:operator", origin: origin ?? null });
    this.scheduleRouterRefit();
    const receipt: CommandReceipt = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,
      state: "applied",
      revision: this.document.execution.revision,
    };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  async foldersToRehear(identity: string, now = Date.now()): Promise<{ folders: string[]; transcripts: number; unreachable: number; unsettled: string[] }> {
    const token = hearingToken(identity);
    if (token === "") return { folders: [], transcripts: 0, unreachable: 0, unsettled: [] };

    const { items, retired } = await this.storeRead();

    const roots = new Map((await knownRoots(this.rootsPath).catch(() => [])).map((r) => [r.digest, r.path] as const));
    const byDigest = new Map<string, number>();
    let transcripts = 0;
    for (const item of items) {
      if (item.modality !== "audio" || typeof item.id !== "string") continue;
      if (retired.has(item.id)) continue;
      if (hearingOf(item.id) === token) continue;
      const root = (item.payload as { root?: unknown } | undefined)?.root;
      if (typeof root !== "string") continue;
      transcripts += 1;
      byDigest.set(root, (byDigest.get(root) ?? 0) + 1);
    }
    const due = new Map<string, number>();
    let lost = 0;
    for (const [digest, count] of byDigest) {
      const folder = roots.get(digest);
      if (folder === undefined) lost += 1;
      else due.set(folder, count);
    }

    const paced = await this.pacedFolders("rehear", due, new Set(), now);
    return { folders: paced.folders, transcripts, unreachable: lost + paced.unreachable.length, unsettled: paced.unsettled };
  }

  private async retireGoneFile(file: string): Promise<(IndexReport & { summary: string }) | null> {
    const folder = dirname(file);
    if (!(await stat(folder).then((info) => info.isDirectory(), () => false))) return null;
    const store = join(this.cwd, ".imbra-gateway", "knowledge");
    const source = createFileKnowledgeSource(store);
    const { items, retired, checked } = await this.storeRead();

    if (!checked) return null;
    const digest = rootId(folder);
    const name = basename(file);
    const standing = items.flatMap((item) => {
      const payload = item.payload as { path?: unknown; root?: unknown } | undefined;
      if (typeof item.id !== "string" || retired.has(item.id) || isHandCorrection(item.id)) return [];
      if (payload?.path !== name || (payload.root !== digest && payload.root !== folder)) return [];
      return [item.id];
    });
    if (standing.length === 0) return null;
    const sink = createFileKnowledgeSink(store, source);
    const base = await sink.currentBundle();
    await sink.applyDelta(validateKnowledgeDeltaProposal(base, {
      base_bundle_id: base.id,
      base_revision: base.revision ?? 1,
      produced_by: "runtime:indexer",
      supersede_item_ids: standing,
      schema_version: KNOWLEDGE_EXCHANGE_SCHEMA_VERSION,
    }));
    await this.refreshKnowledge(true);
    const report: IndexReport = {
      root: file, indexed: 0, passages: 0, unchanged: 0, orphaned: 0, awaitingVision: [], awaitingHearing: [], failed: [], skipped: [],
      gone: { files: 1, passages: standing.length },
    };
    const summary = renderIndexReport(report);
    await this.appendEvent("knowledge.folder_indexed", file, { summary, root: file, indexed: 0, passages: 0 });
    return { ...report, summary };
  }

  async stopIndexing(waitMs = 8_000): Promise<void> {
    this.shuttingDown.abort();
    if (this.reading.size === 0) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.allSettled([...this.reading]),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, waitMs); }),
    ]);
    clearTimeout(timer);
  }

  async foldersToSync(now = Date.now()): Promise<{ folders: string[]; checked: number; retrying: number; attention: string[] }> {
    const own = join(this.cwd, ".imbra-gateway");
    const roots = [...new Set((await knownRoots(this.rootsPath).catch(() => [])).map((root) => root.path))]
      .filter((path) => { const r = relative(own, path); return r.startsWith("..") || isAbsolute(r); });
    const synced = await this.folderSyncState();
    const folders: string[] = [];
    let retrying = 0;
    const attention: string[] = [];

    const waitingOn = (want: "vision" | "hearing"): boolean => roots.some((root) => (synced[root]?.waiting?.[want] ?? 0) > 0);
    const canSee = waitingOn("vision")
      ? (configuredVisionReader(this.config)?.model ?? (await this.aVisionModel())) !== undefined
      : false;
    const canHear = waitingOn("hearing") ? transcriberAvailable() : false;
    const standing = roots.some((root) => (synced[root]?.borrowed ?? []).length > 0) ? await this.standingHashes() : null;
    for (const root of roots) {

      if (synced[root]?.held) continue;
      const listing = await folderFingerprint(root).catch(() => null);
      if (listing === null) continue;
      const record = synced[root];
      if (record?.retry?.needsAttention) attention.push(root);
      if (record?.fingerprint !== listing) {
        folders.push(root);
        continue;
      }

      if (record.partial?.progressed === true) {
        folders.push(root);
        continue;
      }
      const retry = record.retry;
      if (retry && !retry.needsAttention && retry.nextAt !== null && Date.parse(retry.nextAt) <= now) {
        folders.push(root);
        retrying += 1;
        continue;
      }
      if (((record.waiting?.vision ?? 0) > 0 && canSee) || ((record.waiting?.hearing ?? 0) > 0 && canHear)) {
        folders.push(root);
        continue;
      }
      if (standing && (record.borrowed ?? []).some((hash) => !standing.has(hash))) folders.push(root);
    }
    return { folders, checked: roots.length, retrying, attention };
  }

  private async standingHashes(): Promise<Set<string>> {
    await this.knowledgeNow();
    const retired = this.knowledgeRetired;
    const hashes = new Set<string>();
    for (const item of this.knowledgeItems) {
      if (retired.has(item.id)) continue;
      const hash = (item.payload as { content_hash?: unknown } | undefined)?.content_hash;
      if (typeof hash === "string") hashes.add(hash);
    }
    return hashes;
  }

  private async folderSyncState(): Promise<Record<string, FolderSyncRecord>> {
    const raw = await readFile(join(this.cwd, ".imbra-gateway", "knowledge", "root-sync.json"), "utf8").catch(() => "{}");
    try { return JSON.parse(raw) as Record<string, FolderSyncRecord>; } catch { return {}; }
  }

  private async updateFolderSync(root: string, change: (record: FolderSyncRecord | undefined) => FolderSyncRecord | undefined): Promise<FolderSyncRecord | undefined> {
    let result: FolderSyncRecord | undefined;
    const write = this.syncStateWriting.then(async () => {
      const path = join(this.cwd, ".imbra-gateway", "knowledge", "root-sync.json");
      const state = await this.folderSyncState();
      result = change(state[root]);
      if (result === undefined) delete state[root];
      else state[root] = result;
      await mkdir(dirname(path), { recursive: true });
      await writeFile(`${path}.tmp`, JSON.stringify(state, null, 1));
      await rename(`${path}.tmp`, path);
    });
    this.syncStateWriting = write.catch(() => undefined);
    await write;
    return result;
  }

  private async noteFolderRead(
    root: string,
    fingerprint: string | null,
    report: IndexReport,
    readers: { vision: boolean; hearing: boolean },
    borrowed: readonly string[],
    now = Date.now(),

    ledgerKey?: string,
  ): Promise<FolderSyncRecord | undefined> {

    const why = new Map<string, string>([
      ...report.failed.map((each) => [each.path, each.because] as const),
      ...(report.figuresUnread ?? []).map((each) => [each.path, each.because] as const),

      ...(report.pagesUnread ?? []).map((each) => [each.path, each.because] as const),
      ...(readers.hearing ? (report.awaitingHearing ?? []).map((path) => [path, "the transcriber could not be started"] as const) : []),
    ]);
    const failing = [...why.keys()];
    return this.updateFolderSync(root, (before) => {
      const record: FolderSyncRecord = { ...(before ?? {}), reads: (before?.reads ?? 0) + 1 };
      if (fingerprint !== null) {
        record.fingerprint = fingerprint;
        record.at = new Date(now).toISOString();
      }
      if (failing.length === 0) {
        delete record.retry;
      } else {

        const persisting = failing.some((path) => before?.retry?.paths.includes(path) === true);
        const attempts = persisting ? (before?.retry?.attempts ?? 0) + 1 : 1;
        const delay = retryDelay(attempts);
        record.retry = {
          paths: failing.slice(0, RETRY_PATHS_KEPT),
          because: Object.fromEntries(failing.slice(0, RETRY_PATHS_KEPT).map((path) => [path, (why.get(path) ?? "").slice(0, 240)])),
          ...(failing.length > RETRY_PATHS_KEPT ? { more: failing.length - RETRY_PATHS_KEPT } : {}),
          attempts,
          nextAt: delay === null ? null : new Date(now + delay).toISOString(),
          ...(delay === null ? { needsAttention: true as const } : {}),
        };
      }
      const unreadable = report.unreadable ?? [];
      if (unreadable.length === 0) delete record.unreadable;
      else {
        const kept = unreadable.slice(0, RETRY_PATHS_KEPT);
        record.unreadable = {
          paths: kept.map((each) => each.path),
          because: Object.fromEntries(kept.map((each) => [each.path, each.because.slice(0, 240)])),
          ...(unreadable.length > RETRY_PATHS_KEPT ? { more: unreadable.length - RETRY_PATHS_KEPT } : {}),
        };
      }
      const vision = readers.vision ? 0 : (report.awaitingVision ?? []).length;
      const hearing = readers.hearing ? 0 : (report.awaitingHearing ?? []).length;
      if (vision > 0 || hearing > 0) record.waiting = { ...(vision > 0 ? { vision } : {}), ...(hearing > 0 ? { hearing } : {}) };
      else delete record.waiting;
      if (borrowed.length > 0) record.borrowed = borrowed.slice(0, BORROWED_KEPT);
      else delete record.borrowed;
      if (report.walkStopped !== undefined) {
        record.partial = { because: report.walkStopped, at: new Date(now).toISOString(), progressed: report.indexed > 0 };
      } else delete record.partial;

      const nothing = report.nothing ?? [];
      if (ledgerKey === undefined || nothing.length === 0 || report.walkStopped !== undefined) delete record.nothing;
      else record.nothing = { key: ledgerKey, files: Object.fromEntries(nothing.slice(0, NOTHING_KEPT).map(({ path, ...known }) => [path, known])) };
      return record;
    });
  }

  async foldersToReread(now = Date.now()): Promise<{ folders: string[]; passages: number; unreachable: number; unsettled: string[] }> {

    const { items, retired } = await this.storeRead();
    const known = await knownRoots(this.rootsPath).catch(() => []);
    const folderOf = new Map(known.map((r) => [r.digest, r.path] as const));
    const targets = new Map<string, number>();
    const files = new Set<string>();
    const lost = new Set<string>();

    const staleIn = new Map<string, Map<string, number>>();
    let passages = 0;
    for (const item of items) {
      if (typeof item.id !== "string" || !item.id.startsWith("file:") || retired.has(item.id)) continue;
      const payload = item.payload as { root?: unknown; path?: unknown; basis?: unknown } | undefined;
      if (typeof payload?.root !== "string") continue;

      if (!isStaleReading(item.id, readerOf(item))) continue;
      passages += 1;

      const folder = folderOf.get(payload.root);
      const target = folder ?? resolveSource(known, payload);
      if (target === undefined) {
        lost.add(payload.root);
        continue;
      }
      if (folder === undefined) files.add(target);

      else if (typeof payload.path === "string" && !underSkippedDirectory(payload.path)) {
        const held = staleIn.get(folder) ?? new Map<string, number>();
        const file = join(folder, payload.path);
        held.set(file, (held.get(file) ?? 0) + 1);
        staleIn.set(folder, held);
        continue;
      }
      targets.set(target, (targets.get(target) ?? 0) + 1);
    }

    let alone = 0;
    for (const [folder, held] of staleIn) {
      if (held.size <= STALE_FILES_ALONE && alone + held.size <= STALE_FILES_ALONE_IN_ALL) {
        for (const [file, count] of held) {
          files.add(file);
          targets.set(file, count);
        }
        alone += held.size;
      } else {
        targets.set(folder, (targets.get(folder) ?? 0) + [...held.values()].reduce((sum, count) => sum + count, 0));
      }
    }
    const paced = await this.pacedFolders("reread", targets, files, now);
    return { folders: paced.folders, passages, unreachable: lost.size + paced.unreachable.length, unsettled: paced.unsettled };
  }

  private async pacedFolders(
    kind: "reread" | "rehear",
    due: ReadonlyMap<string, number>,
    files: ReadonlySet<string>,
    now: number,
  ): Promise<{ folders: string[]; unreachable: string[]; unsettled: string[] }> {
    const folders: string[] = [];
    const unreachable: string[] = [];
    const unsettled: string[] = [];
    const synced = await this.folderSyncState();
    for (const [target, stale] of due) {
      if (synced[target]?.held) continue;
      const there = await stat(target).then(() => true, () => false);
      const parentThere = !there && files.has(target) && (await stat(dirname(target)).then((info) => info.isDirectory(), () => false));
      if (!there && !parentThere) {
        unreachable.push(target);
        continue;
      }
      const before = synced[target]?.[kind];

      const reads = synced[target]?.reads ?? 0;

      const readSince = before === undefined || before.reads === undefined || reads > before.reads;
      const attempts = before === undefined ? 1 : !readSince ? before.attempts : stale >= before.stale ? before.attempts + 1 : 1;
      if (attempts > IDLE_PASS_ATTEMPTS) {
        unsettled.push(target);
        continue;
      }
      folders.push(target);
      if (readSince) {
        await this.updateFolderSync(target, (record) => ({ ...(record ?? {}), [kind]: { attempts, stale, at: new Date(now).toISOString(), reads } }))
          .catch(() => undefined);
      }
    }

    for (const [target, record] of Object.entries(synced)) {
      if (record[kind] === undefined || due.has(target)) continue;
      await this.updateFolderSync(target, (current) => {
        if (current === undefined) return undefined;
        const { [kind]: _dropped, ...rest } = current;
        return Object.keys(rest).length === 0 ? undefined : rest;
      }).catch(() => undefined);
    }
    return { folders, unreachable, unsettled };
  }

  async indexFolder(
    root: string,
    visionModel?: string,
    language?: string,

    running?: {
      signal?: AbortSignal;
      onProgress?: (progress: { path: string; done: number; total: number; doing?: string; step?: IndexStep; more?: boolean }) => void;
      beforeEachFile?: () => Promise<{ waitedMs: number }>;
      pace?: string;

      hearWith?: { modelDir: string; identity: string };

      reread?: boolean;

      hearAgain?: boolean;
    },
  ): Promise<IndexReport & { summary: string; retry?: FolderSyncRecord["retry"] }> {

    const there = await stat(root).then(() => true, (error: NodeJS.ErrnoException) => error.code !== "ENOENT" && error.code !== "ENOTDIR");
    if (!there) {
      const retired = await this.retireGoneFile(root);
      if (retired !== null) return retired;
      throw new IndexError(`There is nothing at ${root} on this machine.`);
    }
    if (seismicFile(root) && (await stat(root)).isFile()) {
      const volume = await inspectSeismic(root);
      await rememberRoot(this.rootsPath, root);
      return { root, indexed: 0, passages: 0, unchanged: 0, orphaned: 0, awaitingVision: [], awaitingHearing: [], failed: [], skipped: [],
        inspected_sources: [{ path: volume.path, format: volume.format, content_sha256: volume.sha256, size_bytes: volume.bytes, ready_for: "analysis" }],
        summary: `${volume.name} ready · ${volume.shape?.join(" × ") ?? "SEG-Y"}. Ask about faults or stratigraphy to run SeisCoDE; metadata questions do not upload the volume.` };
    }

    const syncMark = running?.hearWith ? null : await folderFingerprint(root).catch(() => null);
    const configuredReader = configuredVisionReader(this.config, visionModel);
    const reader = configuredReader?.model ?? visionModel ?? (await this.aVisionModel());

    const hearingPresent = transcriberAvailable();
    let borrowed: string[] = [];
    const store = join(this.cwd, ".imbra-gateway", "knowledge");

    const heldBy = (await stat(root)).isFile()
      ? (await knownRoots(this.rootsPath).catch((): KnownRoot[] => [])).find((known) => root.startsWith(`${known.path.replace(/\/+$/, "")}/`))
      : undefined;
    if (heldBy === undefined) await rememberRoot(this.rootsPath, root).catch(() => undefined);
    const source = createFileKnowledgeSource(store);
    const sink = createFileKnowledgeSink(store, source);

    const now = await this.knowledgeNow();
    const held: ReadonlyArray<{ id?: unknown; payload?: unknown; modality?: unknown; text_surface?: unknown }> = now.items;
    const unreadableIds = new Set([...now.unreadable.keys()].map((name) => name.replace(/\.json$/, "")));
    const storeUnreadable = [...now.unreadable]
      .filter(([name, error]) => this.storeUnreadableSaid.get(name) !== error.message)
      .map(([name, error]) => ({ name, path: join(store, "items", name), because: error.message }));

    const retired = new Set<string>(now.retired);

    const retirements = retirementsOf(held, now.deltas ?? []);
    const existing = heldPassages(held, retired, retirements);

    const readingIn = language ?? (process.env["IMBRA_GATEWAY_OCR_LANGUAGE"]?.trim() || undefined);
    let known = indexedHashes(held, undefined, readingIn, running?.hearWith?.identity, retired, retirements);

    let figuresHeld = running?.hearWith ? undefined : figuresHeldIn(held, undefined, retired, retirements);

    const singleFile = (await stat(root)).isFile();
    if (running?.reread) {

      if (singleFile) {
        const again = await hashOf(root);
        known = new Set([...known].filter((hash) => hash !== again));
        if (figuresHeld) figuresHeld = new Map([...figuresHeld].filter(([hash]) => hash !== again));
      } else {
        known = new Set();
        figuresHeld = new Map();
      }
    }

    const payloadRoot = singleFile ? (heldBy?.path.replace(/\/+$/, "") ?? dirname(root)) : root;
    const filePath = singleFile ? relative(payloadRoot, root) : "";

    const stray = singleFile && payloadRoot !== dirname(root) ? rootId(dirname(root)) : null;
    const digest = rootId(payloadRoot);
    const supersede = new Map<string, string[]>();

    const rootedPaths = new Set<string>();
    for (const item of held) {
      const payload = item.payload as { path?: unknown; root?: unknown } | undefined;
      const path = payload?.path;
      if (typeof path !== "string" || typeof item.id !== "string") continue;

      if (retired.has(item.id)) continue;
      if (stray !== null && payload?.root === stray && path === basename(root)) {
        supersede.set(filePath, [...(supersede.get(filePath) ?? []), item.id]);
        continue;
      }
      if (singleFile && path !== filePath) continue;

      if (payload?.root !== undefined && payload.root !== digest && payload.root !== payloadRoot) continue;
      supersede.set(path, [...(supersede.get(path) ?? []), item.id]);
      if (payload?.root === digest) rootedPaths.add(path);
    }

    const byHash = supersedableByHash(held, undefined, running?.hearWith?.identity, retired);

    const opticalRepair = await this.opticalRepair(held);

    const signal = running?.signal ? AbortSignal.any([running.signal, this.shuttingDown.signal]) : this.shuttingDown.signal;

    const ledgerKey = readersKey(language);
    const ledger = running?.reread ? undefined : (await this.folderSyncState())[root]?.nothing;
    const knownNothing = ledger !== undefined && ledger.key === ledgerKey ? new Map(Object.entries(ledger.files)) : undefined;
    const pass = indexDirectory({
      ...(knownNothing ? { knownNothing } : {}),
      root,
      sink,
      alreadyIndexed: known,
      limit: this.walkLimit,

      hashes: this.walkHashes.size > WALK_HASHES_KEPT ? (this.walkHashes.clear(), this.walkHashes) : this.walkHashes,
      ...(figuresHeld ? { figuresHeld } : {}),

      signal,
      ...(running?.beforeEachFile ? { beforeEachFile: running.beforeEachFile } : {}),
      ...(running?.hearWith ? { hearWith: running.hearWith } : {}),
      ...(running?.hearAgain ? { hearAgain: true } : {}),
      ...(heldBy ? { within: heldBy.path } : {}),

      nameVoices: async (heard) => {
        const people = new PeopleStore(this.cwd);
        await people.keepHeard(heard).catch(() => undefined);
        return people.namesFor(heard.voices, heard.contentHash);
      },

      ...(language ? { optical: { language } } : {}),
      ...(opticalRepair ? { opticalRepair } : {}),
      ...(supersede.size > 0 ? { supersedeByPath: supersede, rootedPaths } : {}),
      ...(byHash.size > 0 ? { supersedeByHash: byHash } : {}),

      existing,

      ...(unreadableIds.size > 0 ? { unreadableIds } : {}),
      onHeldElsewhere: (hashes) => { borrowed = hashes; },

      ...(reader ? { visionModel: reader } : {}),
      ...(configuredReader ? { visionReader: configuredReader } : {}),

      figures: true,

      descriptions: this.descriptionPath,

      onGround: (note) => {
        void rememberGround(this.groundPath, note).catch(() => undefined);

        void writeFeatures(this.mapsDir, note).catch(() => undefined);
      },

      onProgress: (progress) => {

        this.indexingSaid = `${progress.doing}: ${progress.path} (${Math.min(progress.done + 1, progress.total)} of ${progress.total})`;
        this.indexingNow = { ...(progress.step ? { step: progress.step } : {}), path: progress.path, done: progress.done, total: progress.total };

        running?.onProgress?.(progress);
      },
    });
    this.reading.add(pass);
    let report: IndexReport;
    try {
      report = await pass;
    } finally {
      this.reading.delete(pass);
    }

    for (const name of [...this.storeUnreadableSaid.keys()]) if (!now.unreadable.has(name)) this.storeUnreadableSaid.delete(name);
    for (const file of storeUnreadable) this.storeUnreadableSaid.set(file.name, file.because);
    if (storeUnreadable.length > 0) report = { ...report, storeUnreadable: storeUnreadable.map(({ path, because }) => ({ path, because })) };

    this.indexingSaid = null;
    this.indexingNow = null;

    const noted = signal.aborted || running?.hearWith
      ? undefined
      : await this.noteFolderRead(root, syncMark, report, { vision: reader !== undefined, hearing: hearingPresent }, borrowed, Date.now(), ledgerKey)
        .catch(() => undefined);
    const retry = noted?.retry;
    const summary = [renderIndexReport(report), ...(retry ? [retrySaid(retry)] : [])].join(" ");

    await this.refreshKnowledge(true);
    await this.appendEvent("knowledge.folder_indexed", root, {
      summary,
      root,
      indexed: report.indexed,
      passages: report.passages,
    });
    await this.recordPass(report);

    return { ...report, ...(retry ? { retry } : {}), summary };
  }

  private async recogniserExtension(): Promise<{
    installed: boolean;
    engine: string | null;
    languages: string[];
    confusions: Array<{ from: string; to: string; seen: number }>;

    improving: import("../agent/optical-ledger.js").Improvement;
    measured: boolean;
    last_measured: { at: string; summary: string; accepted: boolean } | null;

    trainable: boolean;

    corrected_pages: number;

    pages_with_picture: number;
    nominate_with: string;
  }> {
    const binary = await findOpticalBinary().catch(() => null);
    const engine = binary === null ? null : await opticalEngine({ binary }).catch(() => null);
    const confusions = await readOpticalConfusions(this.opticalPath).catch(() => []);
    const answered = await readCorrectedPages(this.answeredPath).catch(() => []);
    return {
      installed: engine !== null,
      engine: engine?.engine ?? null,
      languages: engine?.languages ?? [],
      confusions: confusions.slice(0, 20).map((c) => ({ from: c.from, to: c.to, seen: c.seen })),

      measured: confusions.length > 0,
      last_measured: await readFile(this.opticalVerdictPath, "utf8")
        .then((raw) => JSON.parse(raw) as { at: string; summary: string; accepted: boolean })
        .catch(() => null),

      improving: improvement(await readMeasurements(this.opticalLedgerPath).catch(() => [])),
      trainable: trainableReader(engine?.engine ?? null),
      corrected_pages: answered.length,

      pages_with_picture: (
        await Promise.all(
          answered.map(async (page) =>
            page.source !== undefined && (await stat(page.source).then((f) => f.isFile()).catch(() => false)),
          ),
        )
      ).filter(Boolean).length,
      nominate_with: RECOGNISER_ENV,
    };
  }

  private async recogniserRecord(): Promise<{ engine: string; record: Reliability } | null> {
    const measurement = await readFile(this.opticalVerdictPath, "utf8")
      .then((raw) => JSON.parse(raw) as { engine?: unknown; characters?: unknown; correct?: unknown })
      .catch(() => null);
    if (!measurement) return null;
    const { engine, characters, correct } = measurement;
    if (typeof engine !== "string" || typeof characters !== "number" || typeof correct !== "number") {
      return null;
    }
    if (!(characters > 0) || !(correct >= 0) || correct > characters) return null;
    return {
      engine,
      record: reliabilityFrom({ checked: Math.round(characters), passed: Math.round(correct) }),
    };
  }

  private async opticalSection(): Promise<Record<string, never>> {
    this.document.session.extensions = {
      ...this.document.session.extensions,
      "imbra.app:recogniser": await this.recogniserExtension().catch(() => null),
    };
    return {} as Record<string, never>;
  }

  private async opticalRepair(
    held: ReadonlyArray<{ payload?: unknown; text_surface?: unknown }>,
  ): Promise<{ confusions: readonly Confusion[]; vocabulary: ReadonlySet<string> } | null> {
    const confusions = await readOpticalConfusions(this.opticalPath).catch(() => []);
    if (confusions.length === 0) return null;
    const vocabulary = this.storeVocabulary(held);
    return vocabulary.size === 0 ? null : { confusions, vocabulary };
  }

  private vocabulary: { counted: Set<object>; words: Set<string> } | null = null;

  private storeVocabulary(held: ReadonlyArray<{ payload?: unknown; text_surface?: unknown }>): ReadonlySet<string> {
    const present = new Set<object>(held);
    let kept = this.vocabulary;
    if (kept === null || [...kept.counted].some((item) => !present.has(item))) kept = { counted: new Set(), words: new Set() };
    const said: string[] = [];
    for (const item of held) {
      if (kept.counted.has(item)) continue;
      kept.counted.add(item);

      const basis = (item.payload as { basis?: unknown } | undefined)?.basis;
      if (basis === "recognized" || basis === "described") continue;
      if (typeof item.text_surface === "string") said.push(item.text_surface);
    }
    for (const word of vocabularyFrom(said)) kept.words.add(word);
    this.vocabulary = kept;
    return kept.words;
  }

  private async opticalOffset(): Promise<number> {
    const raw = await readFile(this.opticalOffsetPath, "utf8").catch(() => "");
    const at = Number.parseInt(raw.trim(), 10);
    return Number.isInteger(at) && at >= 0 ? at : 0;
  }

  private async advanceOpticalOffset(to: number): Promise<void> {
    await mkdir(dirname(this.opticalOffsetPath), { recursive: true });
    await writeFile(this.opticalOffsetPath, String(to), "utf8").catch(() => undefined);
  }

  async improveRecogniser(options: { pages?: number } = {}): Promise<{ summary: string; accepted: boolean }> {

    let sampled: { offset: number; sampled_from: number } | undefined;
    const record = async (
      summary: string,
      accepted: boolean,

      measurement?: { engine: string; characters: number; correct: number },
    ): Promise<{ summary: string; accepted: boolean }> => {
      await mkdir(dirname(this.opticalVerdictPath), { recursive: true });
      const at = new Date().toISOString();
      await writeFile(
        this.opticalVerdictPath,
        JSON.stringify({ at, summary, accepted, ...(measurement ?? {}) }, null, 2),
        "utf8",
      ).catch(() => undefined);

      if (measurement && measurement.characters > 0) {
        await appendMeasurement(this.opticalLedgerPath, {
          at,
          accuracy: Number((measurement.correct / measurement.characters).toFixed(4)),
          characters: measurement.characters,
          corrected: (await readAnsweredPages(this.answeredPath).catch(() => [])).length,
          habits: (await readOpticalConfusions(this.opticalPath).catch(() => [])).length,
          engine: measurement.engine,
          accepted,
          ...(sampled ?? {}),
        }).catch(() => undefined);
      }
      await this.appendEvent("knowledge.recogniser_measured", this.cwd, { summary, accepted });
      return { summary, accepted };
    };

    const engine = await findOpticalBinary();
    if (engine === null) {
      return record("No text recogniser is installed here, so there is nothing to measure.", false);
    }
    if (!(await rendererAvailable())) {
      return record(
        "No page renderer is available here, so the recogniser cannot be measured against text this " +
          "machine already holds. The recogniser still runs; it just cannot check itself.",
        false,
      );
    }
    let items: KnowledgeItem[] = [];
    try {
      items = ((await createFileKnowledgeSource(join(this.cwd, ".imbra-gateway", "knowledge")).listItems?.()) ?? []) as KnowledgeItem[];
    } catch {
      items = [];
    }
    const decoded = items
      .filter((item) => (item.payload as { basis?: unknown } | undefined)?.basis === "decoded")
      .map((item) => item.text_surface)
      .filter((text): text is string => typeof text === "string" && text.trim().length >= 40);

    const want = options.pages ?? 16;
    const offset = decoded.length === 0 ? 0 : (await this.opticalOffset()) % decoded.length;
    const passages = probeSlice(decoded, offset, want);
    await this.advanceOpticalOffset(offset + passages.length);
    sampled = { offset, sampled_from: decoded.length };
    if (passages.length < MINIMUM_OPTICAL_PAGES * 2) {
      return record(
        `Only ${passages.length} decoded passage${passages.length === 1 ? " is" : "s are"} in the store, ` +
          `and measuring needs at least ${MINIMUM_OPTICAL_PAGES * 2} — half to learn from and half to ` +
          `check against, so that what is learned is tested on pages it has not seen. Index some ` +
          `documents first.`,
        false,
      );
    }

    const corrected = await readAnsweredPages(this.answeredPath).catch(() => []);
    const rendered = await probePages(passages, { binary: engine });
    const pages = [...corrected, ...rendered];
    const split = Math.floor(pages.length / 2);
    const confusions = foldConfusions(
      pages.slice(0, split).flatMap((page) => confusionsFrom(page.recognised, page.truth)),
    );
    const vocabulary = vocabularyFrom(passages);
    const verdict = repairGate(pages.slice(split), confusions, vocabulary);
    const calibration = confidenceCalibration(pages);
    if (verdict.accepted) await appendOpticalConfusions(this.opticalPath, confusions);

    const learned = confusions.length;
    const summary = [
      corrected.length > 0
        ? `Measured against ${corrected.length} page${corrected.length === 1 ? "" : "s"} you corrected ` +
          `by hand and ${rendered.length} rendered from what this machine already holds.`
        : `Rendered ${rendered.length} passages this machine already holds and read them back.`,
      `${calibration.because[0]?.toUpperCase() ?? ""}${calibration.because.slice(1)}.`,
      `${learned} habit${learned === 1 ? "" : "s"} learned from ${confusions.reduce((n, c) => n + c.seen, 0)} ` +
        `observed misreadings. ${verdict.accepted ? "In use" : "Not in use"}: ${verdict.because}.`,

      corrected.length === 0
        ? "Measured on rendered pages, which are cleaner than scans: this is an upper bound."
        : `Mostly rendered pages, which are cleaner than scans, so this is close to an upper bound. ` +
          `Every page you correct moves it closer to what real scans do here.`,
    ].join("\n");

    await this.appendEvent("knowledge.recogniser_habits", this.cwd, {
      habits: renderConfusions(confusions, verdict),
      accepted: verdict.accepted,
      fixed: verdict.fixed,
      broke: verdict.broke,
      pages: pages.length,
    });

    let characters = 0;
    let correct = 0;
    for (const page of pages) {
      const size = page.truth.replace(/\s+/g, " ").trim().length;
      if (size === 0) continue;
      characters += size;
      correct += size * pageAccuracy(page.recognised, page.truth).characters;
    }
    return record(
      summary,
      verdict.accepted,
      characters > 0
        ? { engine: (await opticalEngine({ binary: engine }))?.engine ?? engine, characters, correct: Math.round(correct) }
        : undefined,
    );
  }

  async measureSavings(): Promise<{ summary: string } & ReturnType<typeof savingsFrom>> {

    const root = join(this.cwd, ".imbra-gateway", "knowledge");

    let items: KnowledgeItem[] = [];

    try {

      items = (await createFileKnowledgeSource(root).listItems?.()) ?? [];

    } catch {

      items = [];

    }

    const byPath = new Map<string, IndexedSource>();

    for (const item of items) {

      const payload = item.payload as { path?: unknown; basis?: unknown } | undefined;

      if (typeof payload?.path !== "string") continue;

      const text = item.text_surface ?? "";

      const existing = byPath.get(payload.path);

      if (existing) {

        existing.passages += 1;

        existing.storedCharacters += text.length;

        existing.characters += text.length;

        continue;

      }

      byPath.set(payload.path, {

        path: payload.path,

        characters: text.length,

        passages: 1,

        storedCharacters: text.length,

        described: payload.basis === "described",

      });

    }

    const savings = savingsFrom([...byPath.values()], this.config.contextLimits.frontier ?? 128_000);

    return { ...savings, summary: renderSavings(savings) };

  }

  private async retireKnowledgeItem(command: CommandEnvelope): Promise<CommandReceipt> {
    const itemId = typeof command.payload["item_id"] === "string" ? command.payload["item_id"].trim() : "";
    if (!itemId) throw new GatewayCommandError(422, "invalid_command", "item_id is required.");

    const store = join(this.cwd, ".imbra-gateway", "knowledge");
    const source = createFileKnowledgeSource(store);
    const sink = createFileKnowledgeSink(store, source);

    const existing = await source.getItem(itemId).catch(() => undefined);
    if (!existing) {
      throw new GatewayCommandError(404, "not_found", `No stored item ${itemId}. It may already be gone.`);
    }

    const base = await sink.currentBundle();
    await sink.applyDelta(
      validateKnowledgeDeltaProposal(base, {
        base_bundle_id: base.id,
        base_revision: base.revision ?? 1,
        produced_by: "runtime:operator",
        supersede_item_ids: [itemId],
        schema_version: KNOWLEDGE_EXCHANGE_SCHEMA_VERSION,
      }),
    );
    await this.refreshKnowledge(true);
    await this.appendEvent("knowledge.retired", itemId, { item_id: itemId, by: "runtime:operator" });

    const receipt: CommandReceipt = {
      command_id: command.command_id,
      idempotency_key: command.idempotency_key,
      state: "applied",
      revision: this.document.execution.revision,
    };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private knowledgeShape: string | null = null;

  private knowledgeItems: readonly KnowledgeItem[] = [];
  private knowledgeRetired: ReadonlySet<string> = new Set();

  private readonly storeUnreadableSaid = new Map<string, string>();

  private readonly ontologyInputs = new WeakMap<KnowledgeItem, OntologyItem | null>();

  private ontologyInputOf(item: KnowledgeItem): OntologyItem | null {
    const kept = this.ontologyInputs.get(item);
    if (kept !== undefined) return kept;
    let input: OntologyItem | null = null;
    if (typeof item.text_surface === "string" && item.text_surface.trim() !== "") {

      const heading = (item.payload as { heading?: unknown } | undefined)?.heading;
      input = {
        id: item.id,
        text: item.text_surface,
        ...(typeof heading === "string" && heading.trim() !== "" ? { heading } : {}),
      };
    }
    if (Object.isFrozen(item)) this.ontologyInputs.set(item, input);
    return input;
  }

  private located: { folders: string; at: WeakMap<object, string | undefined> } | null = null;

  private locator(roots: readonly KnownRoot[]): (payload: { root?: unknown; path?: unknown }) => string | undefined {
    const folders = JSON.stringify(roots.map((root) => [root.digest, root.path]));
    if (this.located?.folders !== folders) this.located = { folders, at: new WeakMap() };
    const at = this.located.at;
    return (payload) => {
      if (!Object.isFrozen(payload)) return resolveSource(roots, payload);
      if (at.has(payload)) return at.get(payload);
      const found = resolveSource(roots, payload);
      at.set(payload, found);
      return found;
    };
  }

  private async knowledgeNow(): Promise<KnowledgeSnapshot> {
    const now = await knowledgeStoreAt(join(this.cwd, ".imbra-gateway", "knowledge")).snapshot();
    this.knowledgeItems = now.items;
    this.knowledgeRetired = now.retired;
    return now;
  }

  private async storeRead(): Promise<{ items: readonly KnowledgeItem[]; retired: ReadonlySet<string>; checked: boolean }> {
    try {
      const now = await this.knowledgeNow();
      return { items: now.items, retired: now.retired, checked: now.deltas !== null };
    } catch {
      return { items: [], retired: new Set(), checked: false };
    }
  }

  async searchClaims(query: string, limit = 40): Promise<{ claims: WorkbenchDocument["knowledge"]["claims"]; searched: number }> {
    await this.knowledgeNow();
    const items = this.knowledgeItems;
    const retired = this.knowledgeRetired;
    if (query.trim() === "" || items.length === 0) return { claims: [], searched: items.length };
    const source: KnowledgeSource = {
      getItem: async (id: string) => items.find((item) => item.id === id),
      listItems: async () => [...items],

      listDeltas: async () => [
        { base_bundle_id: "store", base_revision: 1, produced_by: "runtime:search", supersede_item_ids: [...retired], schema_version: KNOWLEDGE_EXCHANGE_SCHEMA_VERSION },
      ],
    } as unknown as KnowledgeSource;
    const roots = await knownRoots(this.rootsPath);

    const asked = query.trim();
    if (asked.startsWith("/")) {
      const path = asked.replace(/\/+$/, "") || "/";
      const prefix = path.endsWith("/") ? path : `${path}/`;
      const sourcePath = (item: KnowledgeItem): string => {
        const payload = (item.payload ?? {}) as { root?: unknown; path?: unknown };
        const source = resolveSource(roots, payload) ?? payload.path;
        return typeof source === "string" ? source : "";
      };
      const own = items.filter(item => !retired.has(item.id) && (sourcePath(item) === path || sourcePath(item).startsWith(prefix)));
      const at = (item: KnowledgeItem): number => Number((item.payload as { passage?: unknown } | undefined)?.passage ?? 0) || 0;

      return {
        claims: own.sort((a, b) => sourcePath(a).localeCompare(sourcePath(b)) || at(a) - at(b))
          .slice(0, Math.max(limit, FILE_PASSAGES_FOUND))
          .map((item) => claimFrom(item, undefined, (payload) => resolveSource(roots, payload))),
        searched: items.length - retired.size,
      };
    }

    const hits = await searchKnowledge(source, query, {
      limit,
      meaning: meaningIn(this.knowledgeEmbeddingPath, () => this.anEmbeddingModel()),
    });
    return {
      claims: hits.map((hit) => ({
        ...claimFrom(hit.item, undefined, payload => resolveSource(roots, payload)),
        ...(hit.via === "meaning" ? { found_by: "meaning" as const } : {}),
      })),
      searched: items.length - retired.size,
    };
  }

  async similarClaims(
    query: string,
    options: {
      limit?: number; floor?: number; modality?: string; maxPerRefresh?: number;

      about?: { from?: string | null; to?: string | null };

      recentFirst?: boolean;
    } = {},
  ): Promise<SimilarResult & { claims: WorkbenchDocument["knowledge"]["claims"]; undated: number }> {
    await this.knowledgeNow();
    const retired = this.knowledgeRetired;
    const live = this.knowledgeItems.filter((item) => !retired.has(item.id));
    const model = (await this.anEmbeddingModel()) ?? null;

    const want = options.limit ?? 20;
    const widened = options.about === undefined ? want : Math.min(want * 10, 400);

    const found = await similarByMeaning(
      query,
      live.map((item) => ({
        id: item.id,

        text: item.text_surface ?? item.id,
        modality: item.modality,
      })),
      this.knowledgeEmbeddingPath,
      model,

      { ...options, limit: widened, prune: true },
    );

    const byId = new Map(live.map((item) => [item.id, item]));
    const timeOf = (item: (typeof live)[number]): ValidTime => {
      const payload = (item.payload ?? {}) as Record<string, unknown>;
      return validTimeOf({
        text: item.text_surface ?? null,
        path: typeof payload["path"] === "string" ? payload["path"] : null,
        fileModified: typeof payload["modified_at"] === "string" ? payload["modified_at"] : null,

        basis: claimBasis(item),
      });
    };

    let hits = found.matches
      .map((match) => byId.get(match.id))
      .filter((item): item is NonNullable<typeof item> => item !== undefined);

    let undated = 0;
    const beliefs = new Map<string, Belief>();
    if (options.about !== undefined) {
      const from = options.about.from ?? options.about.to ?? null;
      const to = options.about.to ?? options.about.from ?? null;

      const instants = this.samplePeriodPoints(from, to);
      const scored = hits.map((item) => {
        const time = timeOf(item);
        const claim = {
          id: item.id,
          time,
          confidence: claimConfidence(item) ?? null,
          kind: item.kind ?? null,
          source: typeof (item.payload as Record<string, unknown> | undefined)?.["path"] === "string"
            ? String((item.payload as Record<string, unknown>)["path"])
            : null,
        };
        const best = instants
          .map((instant) => beliefAt(claim, instant))
          .reduce((a, b) => (b.estimate > a.estimate ? b : a));
        beliefs.set(item.id, best);
        if (time.basis === "none") undated += 1;
        return { item, weight: best.estimate };
      });
      scored.sort((a, b) => b.weight - a.weight);
      hits = scored.map((entry) => entry.item);
    }
    if (options.recentFirst === true) {
      hits = [...hits].sort((a, b) => laterFirst(timeOf(a), timeOf(b)));
    }

    const roots = await knownRoots(this.rootsPath);
    return {
      ...found,
      undated,

      matches: found.matches.slice(0, want),
      claims: hits.slice(0, want).map((item) => {
        const belief = beliefs.get(item.id);
        return belief === undefined
          ? claimFrom(item, undefined, payload => resolveSource(roots, payload))
          : {
              ...claimFrom(item, undefined, payload => resolveSource(roots, payload)),

              believed: belief.estimate,
              believed_low: belief.low,
              believed_high: belief.high,
              believed_because: belief.because,
            };
      }),
    };
  }

  async warmMeaning(options: { batch?: number } = {}): Promise<{ model: string | null; embedded: number; pending: number; deferred: boolean }> {
    if (this.activeRunId !== null) return { model: null, embedded: 0, pending: 0, deferred: true };
    await this.knowledgeNow();
    const model = (await this.anEmbeddingModel().catch(() => undefined)) ?? null;
    if (model === null) return { model: null, embedded: 0, pending: 0, deferred: false };
    if (this.meaningCurrent?.items === this.knowledgeItems && this.meaningCurrent.model === model) {
      return { model, embedded: 0, pending: 0, deferred: false };
    }
    const items = this.knowledgeItems;
    const retired = this.knowledgeRetired;
    const live = items.filter((item) => !retired.has(item.id));
    const batch = Math.max(1, options.batch ?? 64);

    const searched = await warmByMeaning(
      live.map((item) => ({ id: item.id, text: item.text_surface ?? item.id })),
      this.knowledgeEmbeddingPath, model, { maxPerRefresh: batch },
    );
    if (searched.pending > 0) return { model, embedded: searched.embedded, pending: searched.pending, deferred: false };

    const recalled = await refreshIndex(this.embeddingPath, live.flatMap((item) => (typeof item.text_surface === "string"
      ? [{ id: item.id, text: item.text_surface, ...(typeof item.content_hash === "string" ? { contentHash: item.content_hash } : {}) }]
      : [])), { model, maxPerRefresh: batch });
    if (recalled.pending === 0) this.meaningCurrent = { items, model };
    return { model, embedded: searched.embedded + recalled.embedded, pending: recalled.pending, deferred: false };
  }

  private meaningCurrent: { items: readonly KnowledgeItem[]; model: string } | null = null;

  async knowledgeTopics(
    options: { k?: number; members?: number } = {},
  ): Promise<TopicResult & { exemplars: Record<string, WorkbenchDocument["knowledge"]["claims"]> }> {
    await this.knowledgeNow();
    const model = (await this.anEmbeddingModel()) ?? null;
    if (model === null) {
      return {
        topics: [], clustered: 0, available: 0, exemplars: {},
        because: "No embedding model is installed on this machine, so nothing has been read for meaning and there is nothing to group.",
      };
    }
    const retired = this.knowledgeRetired;
    const byId = new Map(
      this.knowledgeItems.filter((item) => !retired.has(item.id)).map((item) => [item.id, item]),
    );

    const index = await liveVectors(this.knowledgeEmbeddingPath, model, await readIndex(this.knowledgeEmbeddingPath, model), new Set(byId.keys()));
    const grouped = topicsFrom(index, options);
    const exemplars: Record<string, WorkbenchDocument["knowledge"]["claims"]> = {};
    const roots = await knownRoots(this.rootsPath);
    for (const topic of grouped.topics) {
      exemplars[topic.id] = topic.memberIds
        .map((id) => byId.get(id))
        .filter((item): item is NonNullable<typeof item> => item !== undefined)
        .map((item) => claimFrom(item, undefined, payload => resolveSource(roots, payload)));
    }
    return { ...grouped, exemplars };
  }

  async knowledgeGraph(options: GraphOptions = {}): Promise<GraphPage> {
    await this.knowledgeNow();
    const retired = this.knowledgeRetired;
    const live = this.knowledgeItems.filter((item) => !retired.has(item.id));

    const roots = await knownRoots(this.rootsPath).catch(() => []);

    const asked = new Map((await readRouting(this.routingPath).catch((): RoutingRecord[] => [])).map((record) => [record.runId, record.objective]));
    return graphFrom(live, {
      ...options,
      account: this.document.session.principal_id,
      locate: (payload) => resolveSource(roots, payload),
      nameOf: (evidenceId) => {
        const run = /^mixle-agent:\/\/run\/(run-[A-Za-z0-9-]+)/.exec(evidenceId)?.[1];
        const question = run === undefined ? undefined : asked.get(run)?.replace(/\s+/g, " ").trim();
        return question ? firstWords(question, 120) : undefined;
      },
    });
  }

  async runTurn(runId: string): Promise<RunTurn | null> {
    return turnFrom(runId, await this.eventLog.eventsForSubjects([runId]));
  }

  async whatIsNear(at: Point, atCrs: string, options: { radius?: number; limit?: number } = {}): Promise<{
    crs: string | null;
    found: { id: string; point: Point; distance: number }[];
    unit: string | null;
    because: string;
  }> {
    const { points, crs } = await this.observations();
    if (crs === null || points.length === 0) {
      return { crs, found: [], unit: null,
        because: "No observations with coordinates are recorded here, so nothing can be near anything." };
    }
    try {
      const near = nearestTo(
        points.map((p) => ({ id: p.id ?? "", point: { x: p.x, y: p.y } })),
        crs, at, atCrs, { ...(options.radius !== undefined ? { radius: options.radius } : {}), limit: options.limit ?? 20 },
      );
      return {
        crs, unit: near.unit,
        found: near.found.map((f) => ({ id: f.item.id, point: f.item.point, distance: f.distance.value })),
        because: near.because,
      };
    } catch (error) {
      if (error instanceof SpatialError) {
        return { crs, found: [], unit: null, because: error.message };
      }
      throw error;
    }
  }

  async whatIsInside(shape: { extent?: Extent; ring?: Point[]; crs: string }): Promise<{
    crs: string | null;
    inside: { id: string; point: Point }[];
    considered: number;
    because: string;
  }> {
    const { points, crs } = await this.observations();
    if (crs === null || points.length === 0) {
      return { crs, inside: [], considered: 0,
        because: "No observations with coordinates are recorded here, so nothing can be inside anything." };
    }
    try {
      const inside = points.filter((p) =>
        shape.ring !== undefined
          ? ringContainsPoint(shape.ring, shape.crs, { x: p.x, y: p.y }, crs)
          : extentContainsPoint(shape.extent!, shape.crs, { x: p.x, y: p.y }, crs));
      return {
        crs,
        inside: inside.map((p) => ({ id: p.id ?? "", point: { x: p.x, y: p.y } })),
        considered: points.length,
        because: `${inside.length} of ${points.length} observed places fall inside the ` +
          `${shape.ring !== undefined ? `${shape.ring.length}-point boundary` : "extent"} given, tested against the boundary itself` +
          `${shape.ring !== undefined ? " rather than its bounding box" : ""}.`,
      };
    } catch (error) {
      if (error instanceof SpatialError) {
        return { crs, inside: [], considered: points.length, because: error.message };
      }
      throw error;
    }
  }

  async observations(): Promise<{ points: Observation[]; crs: string | null; leftOut: string[] }> {
    const ground = await knownGround(this.groundPath).catch(() => []);
    const byCrs = new Map<string, Observation[]>();
    for (const note of ground) {
      const crs = note.crs;
      if (crs === null || note.features === undefined) continue;
      const points = note.features.flatMap((feature): Observation[] => {
        const east = (feature as { easting?: unknown }).easting;
        const north = (feature as { northing?: unknown }).northing;
        if (typeof east !== "number" || typeof north !== "number") return [];
        if (!Number.isFinite(east) || !Number.isFinite(north)) return [];
        return [{ x: east, y: north, id: (feature as { text?: string }).text ?? "" }];
      });
      if (points.length > 0) byCrs.set(crs, [...(byCrs.get(crs) ?? []), ...points]);
    }
    if (byCrs.size === 0) return { points: [], crs: null, leftOut: [] };
    const [crs, points] = [...byCrs.entries()].sort((a, b) => b[1].length - a[1].length)[0]!;
    return { points, crs, leftOut: [...byCrs.keys()].filter((k) => k !== crs) };
  }

  async observationSupport(grid: {
    west: number; south: number; east: number; north: number; width: number; height: number;
  }): Promise<{
    field: ReturnType<typeof supportField>;
    crs: string | null;
    leftOut: string[];
    because: string;
  }> {
    const { points, crs, leftOut } = await this.observations();
    if (points.length < 2) {
      return {
        field: null, crs, leftOut,
        because: points.length === 0
          ? "No observations with coordinates are recorded here, so nothing can say which parts of a surface are measured."
          : "One observation states no spacing of its own, so there is no scale to judge support against.",
      };
    }
    const field = supportField(points, grid);
    return {
      field, crs, leftOut,
      because: field === null
        ? "The observations state no scale, so support cannot be graded."
        : `${field.says}${leftOut.length > 0 ? ` Observations in ${leftOut.length} other coordinate system${leftOut.length === 1 ? "" : "s"} were left out rather than mixed in.` : ""}`,
    };
  }

  async supportAtPoint(at: { x: number; y: number }): Promise<{
    at: { x: number; y: number };
    crs: string | null;
    reading: ReturnType<typeof supportAt> | null;
    because: string;
  }> {
    const { points, crs } = await this.observations();
    const scale = scaleOf(points);
    if (scale === null) {
      return { at, crs, reading: null,
        because: "Fewer than two observations are recorded here, so nothing states a spacing to judge this against." };
    }
    const reading = supportAt(points, scale, at);
    return { at, crs, reading, because: reading.because };
  }

  async taskOutline(): Promise<ReturnType<typeof branchesOf> & { jobs: ReturnType<typeof jobsOf> }> {
    const nodes = this.document.program.nodes ?? [];
    const work = this.document.execution.work ?? [];
    return { ...branchesOf(nodes, work), jobs: jobsOf(work, nodes) };
  }

  private async recordPass(report: IndexReport): Promise<void> {
    const pass: Pass = {
      source: report.root,
      kind: "folder",
      at: new Date().toISOString(),
      accepted: [],
      declined: report.skipped ?? [],
      admitted: report.indexed + report.unchanged,
      defeated: [
        ...(report.failed ?? []),

        ...(report.unreadable ?? []),
      ],
      deferred: [
        ...(report.awaitingVision ?? []).map((path) => ({ path, because: "no vision model has described it yet" })),
        ...(report.awaitingHearing ?? []).map((path) => ({ path, because: "no transcriber is installed on this machine" })),
        ...(report.tooSmall ?? []),
      ],
      by: "agent://runtime:indexer",
    };
    try {
      await mkdir(dirname(this.inventoryPath), { recursive: true });
      await appendFile(this.inventoryPath, JSON.stringify(pass) + "\n", "utf8");
    } catch {

    }
  }

  async passes(): Promise<Pass[]> {
    let text: string;
    try {
      text = await readFile(this.inventoryPath, "utf8");
    } catch {
      return [];
    }
    return text.split("\n").flatMap((line) => {
      if (line.trim() === "") return [];
      try {
        const read = readPass(JSON.parse(line));
        return read === null ? [] : [read];
      } catch {
        return [];
      }
    });
  }

  async sourceInventory(): Promise<{ sources: ReturnType<typeof coverageOf>; because: string }> {
    const sources = coverageOf(await this.passes());
    return {
      sources,
      because: sources.length === 0
        ? "Nothing in this workspace has recorded reading anything, so every absence here is `not_searched`."
        : `${sources.length} source${sources.length === 1 ? " has" : "s have"} been read. ` +
          "An absence is only as strong as the pass that covers where it was looked for.",
    };
  }

  async absenceOf(what: string, where: string | null = null): Promise<{
    entitlement: ReturnType<typeof entitledTo>;
    record: ReturnType<typeof missingFrom>;
  }> {
    const passes = await this.passes();
    return { entitlement: entitledTo(passes, what, where), record: missingFrom(passes, what, where) };
  }

  async knowledgeSnapshot(): Promise<{ snapshotId: string | null; at: string | null }> {
    await this.refreshKnowledge();
    const retired = this.knowledgeRetired;
    const evidence = this.knowledgeItems.filter((item) => !retired.has(item.id));
    return {
      snapshotId: this.document.knowledge.snapshot_id === "knowledge-none" ? null : this.document.knowledge.snapshot_id,

      at: evidence
        .map((item) => item.created_at)
        .filter((at): at is string => typeof at === "string")
        .sort()
        .at(-1) ?? null,
    };
  }

  async caseRecord(): Promise<CaseRecord & { sourceSystems: string[] }> {
    await this.refreshKnowledge();
    const retired = this.knowledgeRetired;
    const evidence = this.knowledgeItems.filter((item) => !retired.has(item.id));
    const execution = this.document.execution;
    const snapshot = await this.knowledgeSnapshot();
    const record = caseFrom({
      problemId: this.document.problem.problem_id,
      objective: this.document.problem.objective ?? null,

      allowedEffects: this.document.session.authority?.allowed_effects ?? null,
      evidence,
      snapshot: { id: snapshot.snapshotId, at: snapshot.at },

      execution: execution.status === "idle" && execution.revision === 0 ? null : { phase: execution.status },
    });

    return { ...record, sourceSystems: sourceSystemsOf(evidence) };
  }

  async qualifications(): Promise<(Qualification & {
    specialist: string;
    serving: boolean;
    standing: ReturnType<typeof standingOf>;
    contamination: ReturnType<typeof contaminationOf>;
  })[]> {
    const jobs = await this.jobStore.jobs().catch(() => []);
    const incumbents = await this.jobStore.incumbents().catch(() => []);
    const servingRecipe = new Set(incumbents.map((i) => i.recipeId));

    const latest = new Map<string, (typeof jobs)[number]>();
    for (const job of jobs) {
      if (job.status !== "succeeded" || job.evaluation === undefined) continue;
      const existing = latest.get(job.recipe.id);
      if (existing === undefined || (job.endedAt ?? "") > (existing.endedAt ?? "")) latest.set(job.recipe.id, job);
    }

    return [...latest.values()].map((job) => {
      const q = job.qualification;
      const qualification: Qualification = {
        capabilityID: job.recipe.id,

        training: {

          caseDigests: q?.trainedDigests ?? null,

          base: job.recipe.base === undefined ? null
            : `${job.recipe.base.provider}/${job.recipe.base.model}${job.recipe.base.version ? `@${job.recipe.base.version}` : ""}`,
          population: q?.population ?? {},
          method: "LoRA",
          at: job.endedAt ?? null,
        },
        evaluation: job.evaluation === undefined ? null : {
          metric: job.evaluation.metric,
          score: job.evaluation.value,
          n: job.evaluation.n,
          on: {
            name: `${job.recipe.id} held-out`,
            caseDigests: q?.heldOutDigests ?? [],
            population: q?.population ?? {},
          },
          at: job.endedAt ?? null,
        },
      };
      return {
        ...qualification,
        specialist: job.recipe.id,
        serving: servingRecipe.has(job.recipe.id),
        standing: standingOf(qualification),
        contamination: contaminationOf(qualification),
      };
    });
  }

  async capabilityReaches(capabilityID: string, target: Population): Promise<{
    capabilityID: string;
    standing: ReturnType<typeof standingOf> | null;
    transfer: ReturnType<typeof transferTo> | null;
    says: string;
  }> {
    const found = (await this.qualifications()).find((q) => q.capabilityID === capabilityID);
    if (found === undefined) {
      return {
        capabilityID, standing: null, transfer: null,
        says: `Nothing here records ${capabilityID} being established on anything, so whether it applies to this case is unknown.`,
      };
    }
    return {
      capabilityID,
      standing: found.standing,
      transfer: transferTo(found, target),
      says: qualificationInWords(found, target),
    };
  }

  private operators(): Map<string, Operator> {
    const table = new Map<string, Operator>();

    table.set("knowledge_share", {
      name: "knowledge_share",
      version: OPERATOR_VERSIONS.knowledge_share,
      deterministic: true,
      run: async (inputs, parameters) => {
        const ids = inputs.filter((i) => i.as === "claim" || i.as === undefined).map((i) => i.ref);
        const format = parameters["format"] === "json" ? "json" : "markdown";
        const shared = await this.shareClaims(ids, format);
        const { content } = await this.getArtifactContent(shared.artifact_id);
        return content;
      },
    });

    table.set("artifact_convert", {
      name: "artifact_convert",
      version: OPERATOR_VERSIONS.artifact_convert,
      deterministic: true,
      run: async (inputs, parameters) => {
        const source = inputs[0];
        if (source === undefined) throw new Error("a conversion with no source cannot be re-run");
        const to = typeof parameters["to"] === "string" ? parameters["to"] : "";
        const converted = await this.convertArtifact(source.ref, to.replace(/^\w+\//, ""));
        const { content } = await this.getArtifactContent(converted.artifact_id);
        return content;
      },
    });

    table.set("runtime:indexer", {
      name: "runtime:indexer",
      version: READER_VERSION,
      deterministic: (derivation) => derivation.environment["basis"] === "decoded",
      run: async (inputs) => {
        const source = inputs[0];
        if (source === undefined) throw new Error("an indexed claim with no source cannot be re-read");
        const surface = await readScientificFile(source.ref, async (offset: number, length: number) => {
          const handle = await open(source.ref, "r");
          try {
            const buffer = Buffer.alloc(length);
            const { bytesRead } = await handle.read(buffer, 0, length, offset);
            return buffer.subarray(0, bytesRead);
          } finally {
            await handle.close();
          }
        });
        if (surface === null) throw new Error(`${source.ref} is no longer read by any reader here`);

        return Buffer.from(JSON.stringify({ text: surface.text, facts: surface.facts }));
      },
    });

    table.set("knowledge_summarise", {
      name: "knowledge_summarise",
      version: "0.0.0",
      deterministic: false,
      run: async () => { throw new Error("a summary is not re-run: the model does not repeat itself."); },
    });

    return table;
  }

  async rerunResults(refs: readonly string[]): Promise<Awaited<ReturnType<typeof recalculate>>> {
    const all = await this.derivations();
    const wanted = refs.length === 0 ? all : all.filter((d) => refs.includes(d.outputRef));

    if (wanted.length > RERUN_LIMIT) {
      throw new GatewayCommandError(
        413,
        "too_many",
        `${wanted.length} derivations is more than the ${RERUN_LIMIT} this will re-run in one request. ` +
        "Each one may re-read a file, and doing them all here stops the daemon answering anything else. " +
        "Ask for them in batches by naming refs.",
      );
    }
    return recalculate(wanted, this.operators(), async (ref) => {

      const claim = this.claimDigest(ref);
      if (claim !== null) return claim;
      const artifact = this.document.artifacts.find((a) => a.artifact_id === ref);
      if (artifact?.content_sha256 !== undefined) return `sha256:${artifact.content_sha256}`;
      if (!ref.startsWith("/")) return null;
      try {
        return `sha256:${createHash("sha256").update(await readFile(ref)).digest("hex")}`;
      } catch {

        return null;
      }
    });
  }

  private async recordDerivation(derivation: Derivation): Promise<void> {
    try {
      await mkdir(dirname(this.derivationPath), { recursive: true });
      await appendFile(this.derivationPath, JSON.stringify(derivation) + "\n", "utf8");
    } catch {

    }
  }

  private async indexedDerivations(): Promise<Derivation[]> {
    await this.knowledgeNow();
    const retired = this.knowledgeRetired;
    return this.knowledgeItems.filter((item) => !retired.has(item.id)).flatMap((item): Derivation[] => {
      const payload = (item.payload ?? {}) as Record<string, unknown>;
      const sourceHash = typeof payload["content_hash"] === "string" ? payload["content_hash"] : null;

      const root = typeof payload["root"] === "string" ? payload["root"] : null;
      const relative = typeof payload["path"] === "string" ? payload["path"] : null;
      const path = relative === null ? null
        : relative.startsWith("/") || root === null ? relative : join(root, relative);

      if (sourceHash === null || path === null) return [];
      const metadata = (item.metadata ?? {}) as Record<string, unknown>;
      return [{
        outputRef: item.id,

        outputDigest: typeof payload["surface_sha256"] === "string"
          ? `sha256:${payload["surface_sha256"]}`
          : null,
        operator: typeof metadata["operator"] === "string"
          ? metadata["operator"]
          : item.provenance?.[0]?.uri?.replace(/^agent:\/\//, "") ?? "",
        operatorVersion: typeof metadata["operator_version"] === "string" ? metadata["operator_version"] : null,
        inputs: [{ ref: path, digest: `sha256:${sourceHash}`, as: "source" }],
        parameters: {},

        environment: typeof item.uncertainty?.["basis"] === "string"
          ? { basis: item.uncertainty["basis"] as string }
          : {},
        at: item.created_at ?? null,
      }];
    });
  }

  async derivations(): Promise<Derivation[]> {
    let text: string;
    try {
      text = await readFile(this.derivationPath, "utf8");
    } catch {
      return [];
    }
    const recorded = text.split("\n").flatMap((line) => {
      if (line.trim() === "") return [];
      try {
        const read = readDerivation(JSON.parse(line));
        return read === null ? [] : [read];
      } catch {
        return [];
      }
    });

    const explicit = new Set(recorded.map((d) => d.outputRef));
    const indexed = (await this.indexedDerivations()).filter((d) => !explicit.has(d.outputRef));
    return [...recorded, ...indexed];
  }

  async recalculationScope(requested: readonly string[]): Promise<Scope & {
    holds: boolean;
    unreproducible: { ref: string; missing: string[] }[];
  }> {
    const all = await this.derivations();
    const scope = scopeOf(all, requested);
    const byOutput = new Map(all.map((d) => [d.outputRef, d]));
    return {
      ...scope,
      holds: boundaryHolds(scope).yes,
      unreproducible: scope.stale.map((ref) => {
        const derivation = byOutput.get(ref);
        return {
          ref,
          missing: derivation === undefined
            ? ["nothing in this workspace records how it was produced"]
            : reproducible(derivation).missing,
        };
      }),
    };
  }

  async reproducibilityOf(ref: string): Promise<{ ref: string; yes: boolean; missing: string[]; because: string }> {
    const derivation = (await this.derivations()).find((d) => d.outputRef === ref);
    if (derivation === undefined) {
      return {
        ref, yes: false, missing: ["no derivation is recorded"],
        because: `Nothing in this workspace records how ${ref} was produced, so it cannot be reproduced or explained.`,
      };
    }
    return { ref, ...reproducible(derivation) };
  }

  private claimDigest(id: string): string | null {
    const item = this.knowledgeItems.find((i) => i.id === id);
    if (item === undefined) return null;
    return `sha256:${createHash("sha256").update(item.text_surface ?? id, "utf8").digest("hex")}`;
  }

  async summariseClaims(ids: readonly string[], options: { model?: string } = {}): Promise<{
    summary: string | null;
    model: string | null;
    used: string[];
    missing: string[];
    because: string;
  }> {
    await this.knowledgeNow();
    const retired = this.knowledgeRetired;
    const byId = new Map(this.knowledgeItems.filter((i) => !retired.has(i.id)).map((i) => [i.id, i]));
    const used = ids.filter((id) => byId.has(id));
    const missing = ids.filter((id) => !byId.has(id));
    if (used.length === 0) {
      return { summary: null, model: null, used: [], missing,
        because: "None of those are in this store, so there is nothing to summarise." };
    }
    const model = options.model ?? (await this.aTextModel());
    if (model === undefined) {
      return { summary: null, model: null, used, missing,
        because: "No local text model is available, so nothing can be summarised on this machine." };
    }
    const passages = used
      .map((id, n) => `[${n + 1}] ${byId.get(id)!.text_surface ?? id}`)
      .join("\n\n")
      .slice(0, 24_000);

    let summary: string | null = null;
    try {
      const response = await fetch("http://127.0.0.1:11434/api/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model,
          prompt:
            "Summarise these claims for a scientist. Say only what they say. Where they disagree, say " +
            "so rather than choosing between them. Add nothing that is not in them.\n\n" + passages,
          stream: false,
        }),
        signal: AbortSignal.timeout(180_000),
      });
      if (!response.ok) {
        return { summary: null, model, used, missing,
          because: `${model} refused the request (${response.status}), so nothing was summarised.` };
      }
      const body = (await response.json()) as { response?: unknown };
      summary = typeof body.response === "string" && body.response.trim() !== "" ? body.response.trim() : null;
    } catch (error) {

      return { summary: null, model, used, missing,
        because: `${model} could not be reached: ${error instanceof Error ? error.message : "unknown"}.` };
    }
    if (summary === null) {
      return { summary: null, model, used, missing, because: `${model} returned nothing.` };
    }
    const summaryDigest = `sha256:${createHash("sha256").update(summary, "utf8").digest("hex")}`;
    await this.recordDerivation({
      outputRef: `summary-${summaryDigest.slice(7, 23)}`,
      outputDigest: summaryDigest,
      operator: "knowledge_summarise",

      operatorVersion: null,
      inputs: used.map((id) => ({ ref: id, digest: this.claimDigest(id), as: "claim" })),
      parameters: { instruction: "report disagreements rather than resolve them", passage_limit: 24_000 },
      environment: { model, runtime: "ollama", endpoint: "127.0.0.1:11434" },
      at: new Date().toISOString(),
    });
    return {
      summary,
      model,
      used,
      missing,
      because: `Summarised ${used.length} claim${used.length === 1 ? "" : "s"} with ${model} on this machine` +
        `${missing.length > 0 ? `; ${missing.length} of the ids given are not in the store` : ""}.`,
    };
  }

  private async aTextModel(): Promise<string | undefined> {
    try {
      const local = await (this.localModels ?? localModelsExtension)();
      return local.find((m) => !m.capabilities?.includes("embedding"))?.name;
    } catch {
      return undefined;
    }
  }

  async shareClaims(ids: readonly string[], format: "markdown" | "json" = "markdown"): Promise<{
    artifact_id: string; media_type: string; size_bytes: number; used: string[]; missing: string[]; because: string;
  }> {
    await this.knowledgeNow();
    const retired = this.knowledgeRetired;
    const byId = new Map(this.knowledgeItems.filter((i) => !retired.has(i.id)).map((i) => [i.id, i]));
    const used = ids.filter((id) => byId.has(id));
    const missing = ids.filter((id) => !byId.has(id));
    if (used.length === 0) {
      throw new GatewayCommandError(404, "nothing_to_share", "None of those claims are in this store.");
    }
    const roots = await knownRoots(this.rootsPath);
    const claims = used.map((id) => claimFrom(byId.get(id)!, undefined, payload => resolveSource(roots, payload)));
    const body = format === "json"

      ? JSON.stringify({ schema_version: "1.0.0", claims }, null, 2)
      : claims.map((c) => [
          `## ${(c.statement ?? "").split("\n")[0]}`,
          "",
          c.statement ?? "",
          "",
          `- basis: ${c.basis ?? "not recorded"}`,
          `- modality: ${c.modality ?? "not recorded"}`,
          `- confidence: ${c.confidence === null || c.confidence === undefined ? "not recorded" : c.confidence.toFixed(3)}`,
          `- source: ${c.source_path ?? "not from a file"}`,
          `- evidence: ${(c.evidence_ids ?? []).length === 0 ? "none recorded" : (c.evidence_ids ?? []).join(", ")}`,
          "",
        ].join("\n")).join("\n");

    const content = Buffer.from(body, "utf8");
    const mediaType = format === "json" ? "application/json" : "text/markdown";
    const stored = await this.artifactSink.put(
      { tool: "knowledge_share", basis: "claimed", callDigest: createHash("sha256").update(content).digest("hex"), isError: false },
      content,
    );
    const ref = buildArtifactRef({
      artifact_id: `share-${stored.id}`,
      schema_id: "mixle-agent://knowledge/share/1",
      schema_version: "1.0.0",
      content_sha256: stored.id,
      media_type: mediaType,
      revision: 1,
      size_bytes: stored.bytes,
    });
    this.document.artifacts = [...this.document.artifacts.filter((a) => a.artifact_id !== ref.artifact_id), ref];
    await this.appendEvent("artifact.shared", ref.artifact_id, { claims: used.length, format });
    await this.recordDerivation({
      outputRef: ref.artifact_id,
      outputDigest: `sha256:${stored.id}`,
      operator: "knowledge_share",
      operatorVersion: OPERATOR_VERSIONS.knowledge_share,

      inputs: used.map((id) => ({ ref: id, digest: this.claimDigest(id), as: "claim" })),
      parameters: { format },
      environment: {},
      at: new Date().toISOString(),
    });
    return {
      artifact_id: ref.artifact_id,
      media_type: mediaType,
      size_bytes: stored.bytes,
      used,
      missing,
      because: `${used.length} claim${used.length === 1 ? "" : "s"} written as ${format}, each with its basis and source` +
        `${missing.length > 0 ? `; ${missing.length} of the ids given are not in this store` : ""}.`,
    };
  }

  async convertArtifact(id: string, to: string): Promise<{
    artifact_id: string; media_type: string; size_bytes: number; from: string; to: string; because: string;
  }> {
    const { content, mediaType } = await this.getArtifactContent(id);
    const target = to.trim().toLowerCase();
    const text = content.toString("utf8");
    let out: string;
    let outType: string;

    const rows = (): string[][] => text.split(/\r?\n/).filter((l) => l !== "")
      .map((line) => line.split(line.includes("\t") ? "\t" : ","));

    if (target === "json" && /csv|tab-separated|text\/plain/.test(mediaType)) {
      const table = rows();
      const head = table[0] ?? [];
      out = JSON.stringify(table.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""]))), null, 2);
      outType = "application/json";
    } else if (target === "csv" && /json/.test(mediaType)) {
      const parsed = JSON.parse(text) as unknown;
      if (!Array.isArray(parsed)) throw new GatewayCommandError(422, "not_tabular", "This JSON is not a list of rows.");
      const keys = [...new Set(parsed.flatMap((r) => (r && typeof r === "object" ? Object.keys(r as object) : [])))];
      const cell = (v: unknown): string => {
        const str = v === null || v === undefined ? "" : String(v);
        return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
      };
      out = [keys.join(","), ...parsed.map((r) => keys.map((k) => cell((r as Record<string, unknown>)?.[k])).join(","))].join("\n");
      outType = "text/csv";
    } else if (target === "text" && /json/.test(mediaType)) {
      out = JSON.stringify(JSON.parse(text), null, 2);
      outType = "text/plain";
    } else {

      throw new GatewayCommandError(
        422,
        "conversion_unsupported",
        `${mediaType} to ${target} is not a conversion this workbench can do without changing the data. ` +
        "Exact conversions here are csv to json, json to csv, and json to text.",
      );
    }

    const bytes = Buffer.from(out, "utf8");
    const stored = await this.artifactSink.put(
      { tool: "artifact_convert", basis: "claimed", callDigest: createHash("sha256").update(bytes).digest("hex"), isError: false },
      bytes,
    );
    const ref = buildArtifactRef({
      artifact_id: `convert-${stored.id}`,
      schema_id: "mixle-agent://artifact/convert/1",
      schema_version: "1.0.0",
      content_sha256: stored.id,
      media_type: outType,
      revision: 1,
      size_bytes: stored.bytes,
    });
    this.document.artifacts = [...this.document.artifacts.filter((a) => a.artifact_id !== ref.artifact_id), ref];
    await this.appendEvent("artifact.converted", ref.artifact_id, { from: id, media_type: outType });
    await this.recordDerivation({
      outputRef: ref.artifact_id,
      outputDigest: `sha256:${stored.id}`,
      operator: "artifact_convert",
      operatorVersion: OPERATOR_VERSIONS.artifact_convert,
      inputs: [{
        ref: id,
        digest: `sha256:${createHash("sha256").update(content).digest("hex")}`,
        as: "source",
      }],
      parameters: { from: mediaType, to: outType },
      environment: {},
      at: new Date().toISOString(),
    });
    return {
      artifact_id: ref.artifact_id, media_type: outType, size_bytes: stored.bytes,
      from: mediaType, to: outType,
      because: `Converted from ${mediaType} to ${outType}. The original is unchanged and still stored.`,
    };
  }

  async beliefCurve(
    query: string,
    from: string,
    to: string,
    options: { steps?: number; limit?: number } = {},
  ): Promise<{
    points: Array<{ at: string; estimate: number; low: number; high: number; from: number }>;
    claims: number;
    undated: number;
    because: string;
  }> {
    await this.knowledgeNow();
    const retired = this.knowledgeRetired;
    const live = this.knowledgeItems.filter((item) => !retired.has(item.id));
    const model = (await this.anEmbeddingModel()) ?? null;

    const found = await similarByMeaning(
      query,
      live.map((item) => ({ id: item.id, text: item.text_surface ?? item.id, modality: item.modality })),
      this.knowledgeEmbeddingPath,
      model,
      { limit: options.limit ?? 120 },
    );
    const byId = new Map(live.map((item) => [item.id, item]));
    const relevant = found.matches
      .map((match) => byId.get(match.id))
      .filter((item): item is NonNullable<typeof item> => item !== undefined)
      .map((item) => {
        const payload = (item.payload ?? {}) as Record<string, unknown>;
        return {
          id: item.id,
          time: validTimeOf({
            text: item.text_surface ?? null,
            path: typeof payload["path"] === "string" ? payload["path"] : null,
            fileModified: typeof payload["modified_at"] === "string" ? payload["modified_at"] : null,
            basis: claimBasis(item),
          }),
          confidence: claimConfidence(item) ?? null,
          kind: item.kind ?? null,

          source: typeof payload["path"] === "string" ? payload["path"] : null,
        };
      });
    const undated = relevant.filter((c) => c.time.basis === "none").length;

    const curve = beliefOverTime(relevant, from, to, options.steps ?? 48);
    return {
      points: curve.map((point) => ({
        at: point.at,
        estimate: point.belief.estimate,
        low: point.belief.low,
        high: point.belief.high,
        from: point.belief.from,
      })),
      claims: relevant.length,
      undated,
      because:
        `Over ${relevant.length} claims this question reaches` +
        `${undated > 0 ? `, of which ${undated} never say when they apply and so count weakly at every instant` : ""}. ` +
        "Heights are a stated model rather than a calibrated probability, and the band is how little is pinned down.",
    };
  }

  private samplePeriodPoints(from: string | null, to: string | null): string[] {
    const day = 86_400_000;
    const start = from === null ? null : Date.parse(`${from.slice(0, 10)}T00:00:00Z`);
    const end = to === null ? null : Date.parse(`${to.slice(0, 10)}T00:00:00Z`);
    if (start === null && end === null) return [new Date().toISOString().slice(0, 10)];
    const a = start ?? end!;
    const b = end ?? start!;
    if (b <= a) return [new Date(a).toISOString().slice(0, 10)];
    const steps = Math.max(2, Math.min(9, Math.ceil((b - a) / day / 30)));
    const stride = (b - a) / (steps - 1);
    return Array.from({ length: steps }, (_, i) => new Date(a + stride * i).toISOString().slice(0, 10));
  }

  private async refreshKnowledge(force = false): Promise<void> {
    if (this.knowledgeRefresh) {
      await this.knowledgeRefresh;
      if (!force) return;

      return this.refreshKnowledge(true);
    }
    const pending = this.loadKnowledge(force).finally(() => {
      if (this.knowledgeRefresh === pending) this.knowledgeRefresh = null;
    });
    this.knowledgeRefresh = pending;
    return pending;
  }

  private async loadKnowledge(force = false): Promise<void> {
    const root = join(this.cwd, ".imbra-gateway", "knowledge");

    const now = await this.knowledgeNow();
    let shape = `${now.version}`;

    try {
      const validity = await stat(join(root, "validity.json"));
      shape += `:validity:${validity.mtimeMs}:${validity.size}`;
    } catch {
      shape += ":no-validity";
    }
    if (!force && shape === this.knowledgeShape) return;

    const items = now.items;

    const unreadable = now.unreadable.size + (now.substrateError === null ? 0 : 1);

    const retired = now.retired;

    const gaps: ReturnType<typeof gapsOf> = now.deltas === null ? [] : gapsOf(now.deltas);
    const itemIds = new Set(items.map(item => item.id));
    const live = items.length - [...retired].filter(id => itemIds.has(id)).length;

    const passages: OntologyItem[] = [];
    for (const item of items) {
      if (retired.has(item.id)) continue;
      const passage = this.ontologyInputOf(item);
      if (passage !== null) passages.push(passage);
    }

    this.ontology = this.ontologyTally.update(passages);

    let byModel = new Map<string, ReturnType<typeof reliabilityFrom>>();
    try {
      const traces = await readTraces(this.tracePath);
      const tally = new Map<string, { checked: number; passed: number }>();
      for (const trace of traces) {
        if (typeof trace.model !== "string") continue;
        if (trace.outcome !== "verified" && trace.outcome !== "unverified") continue;
        const row = tally.get(trace.model) ?? { checked: 0, passed: 0 };
        row.checked += 1;
        if (trace.outcome === "verified") row.passed += 1;
        tally.set(trace.model, row);
      }
      byModel = new Map([...tally].map(([model, row]) => [model, reliabilityFrom(row)]));
    } catch {

    }

    {
      const roots = defaultHistorySources().map((source) => source.root);
      let exchanges = 0;
      let reasoning = 0;
      for (const item of items) {
        if (retired.has(item.id)) continue;
        const payload = (item.payload ?? {}) as Record<string, unknown>;
        const path = payload["path"];
        if (typeof path !== "string" || !roots.some((root) => path.startsWith(root))) continue;
        exchanges += 1;
        if (payload["records"] === "reasoning") reasoning += 1;
      }
      this.history = { exchanges, reasoning };
    }

    this.knowledgeShape = shape;

    this.knowledgeItems = items;
    this.knowledgeRetired = retired;
    const engineRecord = await this.recogniserRecord();

    const roots = await knownRoots(this.rootsPath).catch(() => []);

    const asserted = await new ValidityStore(this.cwd).byClaim().catch(() => new Map());
    const locate = this.locator(roots);
    this.storedFiles = storedFilesFrom(items, retired, locate,
      roots.map((root) => root.path), defaultHistorySources().map((source) => source.root));
    this.document.knowledge = knowledgeViewFrom(
      items,
      unreadable > 0 ? `knowledge-${live}-with-${unreadable}-unreadable` : `knowledge-${live}`,
      retired,
      (model) => byModel.get(model) ?? (engineRecord?.engine === model ? engineRecord.record : undefined),
      locate,
      asserted,
      gaps,
    );
  }

  private providerFor(
    model: string,
  ): { provider: string; model: string; because: string; cost: number } | undefined {
    const named = this.config.providers.find((p) => p.defaultModel === model);
    if (named) return { provider: named.id, model, because: "you asked for it by name", cost: 0 };
    const local = this.config.providers.find((p) => p.local === true);
    if (local) return { provider: local.id, model, because: "you asked for it by name", cost: 0 };
    return undefined;
  }

  private async notAModelHere(name: string): Promise<string | undefined> {
    if (this.config.providers.some((p) => p.defaultModel === name)) return undefined;
    const local = await (this.localModels ?? localModelsExtension)().catch(() => []);
    if (local.length === 0) return undefined;
    if (local.some((m) => m.name === name)) return undefined;

    const near = local
      .filter((m) => m.name.startsWith(name.split(":")[0] ?? name) || name.startsWith(m.name.split(":")[0] ?? m.name))
      .map((m) => m.name);
    const offer = (near.length > 0 ? near : local.map((m) => m.name)).slice(0, 4);
    return (
      `No model called "${name}" is on this machine. ` +
      `${offer.length > 0 ? `Try ${offer.join(", ")}` : "Nothing local is installed"}, or press @ to see what is.`
    );
  }

  private modelClassesExtension(freshRows?: unknown): {
    classes: Record<ModelClass, { provider: string | null; model: string | null }>;
    candidates: Array<{ provider: string; model: string; local: boolean; label: string }>;
  } {
    const rows = freshRows ?? this.document.session.extensions["imbra.app:local_models"];
    const local = Array.isArray(rows) ? rows : [];
    const candidates: Array<{ provider: string; model: string; local: boolean; label: string }> = [];
    for (const provider of this.config.providers) {
      if (provider.local === true) {
        const names = new Set<string>();
        if (provider.defaultModel) names.add(provider.defaultModel);
        for (const row of local) {
          const r = row as { name?: unknown; can_answer?: unknown; capabilities?: unknown };
          if (typeof r.name !== "string" || r.can_answer === false) continue;
          if (Array.isArray(r.capabilities) && r.capabilities.length && !r.capabilities.includes("completion")) continue;
          names.add(r.name);
        }
        for (const name of names) candidates.push({ provider: provider.id, model: name, local: true, label: `${name} (${provider.id}, on this machine)` });
      } else if (provider.defaultModel) {
        candidates.push({ provider: provider.id, model: provider.defaultModel, local: false, label: `${provider.defaultModel} (${provider.id})` });

        for (const model of this.providerModelLists.get(provider.id)?.models ?? []) {
          if (model !== provider.defaultModel) candidates.push({ provider: provider.id, model, local: false, label: `${model} (${provider.id})` });
        }
      }
    }
    const classes = {} as Record<ModelClass, { provider: string | null; model: string | null }>;
    for (const cls of ["frontier", "mid", "small"] as const) {
      const binding = this.config.modelClasses[cls] ?? {};
      classes[cls] = { provider: binding.provider ?? null, model: binding.model ?? null };
    }
    return { classes, candidates };
  }

  private pictureReaderOptions(freshRows?: unknown): Array<{ value: string; model: string; provider: string; local: boolean }> {
    const rows = freshRows ?? this.document.session.extensions["imbra.app:local_models"];
    const listed = Array.isArray(rows) ? rows : [];
    const options: Array<{ value: string; model: string; provider: string; local: boolean }> = [];
    for (const provider of this.config.providers) {
      if (provider.kind !== "openai") continue;
      if (provider.local === true) {
        for (const row of listed) {
          const r = (row ?? {}) as { name?: unknown; capabilities?: unknown };
          if (typeof r.name !== "string" || !Array.isArray(r.capabilities) || !r.capabilities.includes("vision")) continue;
          options.push({ value: `${provider.id}:${r.name}`, model: r.name, provider: provider.id, local: true });
        }
      } else {
        for (const [model, inputs] of Object.entries(provider.inputs ?? {})) {
          if (inputs.includes("image")) options.push({ value: `${provider.id}:${model}`, model, provider: provider.id, local: false });
        }
      }
    }
    return options;
  }

  private async readersExtension(freshRows?: unknown): Promise<Record<string, unknown>> {
    const options = this.pictureReaderOptions(freshRows);
    const chosen = this.config.readers?.picture ?? null;
    let effective: { value: string; model: string; provider: string; local: boolean; how: "chosen" | "configured" | "automatic" } | null = null;
    const picked = chosen !== null ? readerSpec(this.config, chosen) : undefined;
    if (picked) {
      effective = { value: chosen!, model: picked.model, provider: picked.provider.id, local: picked.provider.local === true, how: "chosen" };
    } else {
      const configured = (() => { try { return configuredVisionReader({ ...this.config, readers: { picture: null } }); } catch { return undefined; } })();
      if (configured) {
        effective = { value: `${configured.provider}:${configured.model}`, model: configured.model, provider: configured.provider ?? "", local: false, how: "configured" };
      } else {
        const rows = freshRows ?? this.document.session.extensions["imbra.app:local_models"];
        const listed = (Array.isArray(rows) ? rows : []) as Array<{ name: string; capabilities?: readonly string[] }>;
        const found = localModelFor("vision", listed, await this.declaredRoster().catch(() => null));

        const local = this.config.providers.find((provider) => provider.local === true && provider.kind === "openai");
        const runtime = local?.id ?? "ollama";
        if (found) effective = { value: `${runtime}:${found.model}`, model: found.model, provider: runtime, local: true, how: "automatic" };
      }
    }
    return { picture: { chosen, effective, options } };
  }

  private async removeConfiguredProvider(command: CommandEnvelope): Promise<CommandReceipt> {
    const replayed = this.commandReceipts.get(command.idempotency_key);
    if (replayed) return replayed;
    const id = typeof command.payload["provider_id"] === "string" ? command.payload["provider_id"].trim() : "";
    if (id === "") throw new GatewayCommandError(422, "invalid_command", "provider_id is required.");
    const removed = this.forgetProvider(id);
    await this.appendEvent("config.provider_removed", "config", { provider: id, cleared: removed.cleared, path: removed.path, idempotency_key: command.idempotency_key });
    const receipt: CommandReceipt = { command_id: command.command_id, idempotency_key: command.idempotency_key, state: "accepted", revision: 0 };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private forgetProvider(id: string): { path: string; cleared: string[] } {
    const removed = removeProvider(id);
    if (removed === null) {
      throw new GatewayCommandError(404, "not_found", `${id} is not in this machine's configuration file. A provider set by an environment variable is removed by unsetting that variable.`);
    }
    this.config = loadConfig(this.cwd);
    this.configSeen = this.configStamp();
    this.providerModelLists.delete(id);
    this.providerFailures.delete(id);
    this.document.session.extensions = { ...this.document.session.extensions, "imbra.app:model_classes": this.modelClassesExtension() as unknown as JsonValue };
    return removed;
  }

  private async setReaders(command: CommandEnvelope): Promise<CommandReceipt> {
    const replayed = this.commandReceipts.get(command.idempotency_key);
    if (replayed) return replayed;
    const raw = command.payload["picture"];
    if (raw !== null && raw !== undefined && typeof raw !== "string") {
      throw new GatewayCommandError(422, "invalid_readers", "picture is a model written as provider:model, or null for automatic.");
    }
    const picture = typeof raw === "string" && raw.trim() !== "" ? raw.trim() : null;
    const rows = await (this.localModels ?? localModelsExtension)().catch(() => []);
    if (picture !== null && !this.pictureReaderOptions(rows).some((option) => option.value === picture)) {
      throw new GatewayCommandError(422, "invalid_readers", `${picture} is not a model this machine can read pictures with.`);
    }
    const path = writeReaders({ picture });
    this.config = loadConfig(this.cwd);
    this.configSeen = this.configStamp();
    await this.appendEvent("config.readers.set", "config", { picture, path, idempotency_key: command.idempotency_key });
    this.document.session.extensions = { ...this.document.session.extensions, "imbra.app:readers": (await this.readersExtension(rows)) as unknown as JsonValue };
    const receipt: CommandReceipt = { command_id: command.command_id, idempotency_key: command.idempotency_key, state: "accepted", revision: 0 };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private async setRoutingTrials(command: CommandEnvelope): Promise<CommandReceipt> {
    const replayed = this.commandReceipts.get(command.idempotency_key);
    if (replayed) return replayed;
    const trials = command.payload["trials"];
    if (trials !== "off" && trials !== "on") {
      throw new GatewayCommandError(422, "invalid_routing_trials", 'trials is "off", or "on" for one message in ten.');
    }
    const path = writeRoutingTrials(trials);
    this.config = loadConfig(this.cwd);
    this.configSeen = this.configStamp();
    await this.appendEvent("config.routing_trials.set", "config", { trials, path, idempotency_key: command.idempotency_key });
    this.document.session.extensions = { ...this.document.session.extensions,
      "imbra.app:routing": (await this.routingExtension().catch(() => null)) as unknown as JsonValue };
    const receipt: CommandReceipt = { command_id: command.command_id, idempotency_key: command.idempotency_key, state: "accepted", revision: 0 };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private async setModelClasses(command: CommandEnvelope): Promise<CommandReceipt> {
    const replayed = this.commandReceipts.get(command.idempotency_key);
    if (replayed) return replayed;

    const rows = await (this.localModels ?? localModelsExtension)().catch(() => []);
    const offered = this.modelClassesExtension(rows).candidates;
    const classes = {} as Record<ModelClass, string>;
    for (const cls of ["frontier", "mid", "small"] as const) {
      const raw = command.payload[cls];
      if (typeof raw !== "string" || raw.trim() === "") {
        throw new GatewayCommandError(422, "invalid_model_classes", `${cls} needs a binding written as provider:model.`);
      }
      const spec = parseModelSpec(raw);
      if (!spec.provider || !spec.model) {
        throw new GatewayCommandError(422, "invalid_model_classes", `${cls}: "${raw}" is not provider:model.`);
      }
      const provider = this.config.providers.find((p) => p.id === spec.provider);
      if (!provider) {
        throw new GatewayCommandError(422, "invalid_model_classes", `${cls}: no provider called "${spec.provider}" is configured.`);
      }
      if (provider.local === true && !offered.some((c) => c.provider === provider.id && c.model === spec.model)) {
        throw new GatewayCommandError(422, "invalid_model_classes", `${cls}: the local runtime does not list "${spec.model}".`);
      }
      if (this.config.providers.some((p) => p.apiKey && spec.model!.includes(p.apiKey))) {
        throw new GatewayCommandError(422, "invalid_model_classes", `${cls}: that model name cannot be written down.`);
      }
      classes[cls] = `${spec.provider}:${spec.model}`;
    }
    const path = writeModelClasses(classes);
    this.config = loadConfig(this.cwd);
    this.configSeen = this.configStamp();
    await this.appendEvent("config.model_classes.set", "config", { ...classes, path, idempotency_key: command.idempotency_key });
    this.document.session.extensions = { ...this.document.session.extensions, "imbra.app:model_classes": this.modelClassesExtension(rows) as unknown as JsonValue };
    const receipt: CommandReceipt = { command_id: command.command_id, idempotency_key: command.idempotency_key, state: "accepted", revision: 0 };
    this.commandReceipts.set(command.idempotency_key, receipt);
    return receipt;
  }

  private readonly providerFailures = new Map<string, { at: string; reason: string }>();

  private noteProviderOutcome(provider: string | undefined, outcome: { terminal: string; message?: string }, model?: string): void {
    if (!provider) return;

    const saved = provider.startsWith("connection-");
    const config = this.config.providers.find((p) => p.id === provider);
    if (!saved && (!config || config.local === true)) return;
    const own = model ? `${provider}:${model}` : null;

    if (outcome.terminal === "done" || outcome.terminal === "empty" || stoppedForRepeating(outcome.message ?? "")) {
      this.providerFailures.delete(provider);
      if (own) this.providerFailures.delete(own);
      return;
    }
    const message = outcome.message ?? "";
    if (!/request failed|HTTP \d{3}|status \d{3}|\b(401|402|403|429)\b|insufficient|unauthori[sz]ed|rate limit|quota/i.test(message)) return;

    const account = /\b(401|402|403|429)\b|insufficient|unauthori[sz]ed|rate limit|quota|balance/i.test(message);
    this.providerFailures.set(account || !own ? provider : own, { at: new Date().toISOString(), reason: message.replace(/\s+/g, " ").slice(0, 300) });
  }

  private observedContextWindow(): (model: string) => number | undefined {
    const rows = this.document.session.extensions["imbra.app:local_models"];
    const list = Array.isArray(rows) ? rows : [];
    return (model) => {
      const row = list.find((r) => r && typeof r === "object" && (r as { name?: unknown }).name === model) as { context_window?: unknown } | undefined;
      const window = row?.context_window;
      return typeof window === "number" && Number.isFinite(window) && window > 0 ? window : undefined;
    };
  }

  private async aVisionModel(): Promise<string | undefined> {
    return (await this.localModelForRole("vision"))?.model;
  }

  private async localVisionCapability(listed: ReadonlyArray<{ name: string; capabilities?: readonly string[] }>): Promise<{ by: string; missing: null } | undefined> {
    const chosen = localModelFor("vision", listed, await this.declaredRoster().catch(() => null));
    return chosen ? { by: chosen.model, missing: null } : undefined;
  }

  private async localModelForRole(role: "vision" | "embedding"): Promise<{ model: string; declared: boolean } | undefined> {
    try {
      const listed = await (this.localModels ?? localModelsExtension)();
      return localModelFor(role, listed, await this.declaredRoster().catch(() => null));
    } catch {
      return undefined;
    }
  }

  async aCorrectionModel(): Promise<string | undefined> {
    try {
      const local = await localModelsExtension();
      const answering = local.filter((m) => m.capabilities.includes("completion"));
      return (answering.find((m) => m.capabilities.includes("thinking")) ?? answering[0])?.name;
    } catch {
      return undefined;
    }
  }

  private async modelRoster(): Promise<Record<string, JsonValue>> {
    try {
      const { entries, path, because } = await loadRoster();
      return {

        entries: entries.map((entry) => ({
          role: entry.role,
          model: entry.model,
          served_by: entry.servedBy,
          path: entry.path ?? null,
          revision: entry.revision ?? null,
          why: entry.why ?? null,
          python: entry.python ?? null,

          available: entry.available === undefined ? null : entry.available,

          connected: entry.connected === undefined ? null : entry.connected,
          because: entry.because ?? null,
        })),
        says: rosterInWords(entries),
        path,
        because,
      };
    } catch (error) {
      return {
        entries: [], path: "", says: "The roster could not be read.",
        because: error instanceof Error ? error.message : "The roster could not be read.",
      };
    }
  }

  private async anEmbeddingModel(): Promise<string | undefined> {

    return (await this.localModelForRole("embedding"))?.model;
  }

  private async recallFor(
    objective: string,
    passages: readonly Passage[],
    attached: readonly string[],
  ): Promise<{ passages: Passage[]; fromMeaning: number; selection?: { matched: number; excluded: number; unmatched: string[]; omitted: Array<{ label: string; because: string }>; imageArtifacts: string[] } }> {
    if (attached.length > 0) {
      const selected = attachmentScope(passages, attached, {
        cwd: this.cwd, droppedDir: this.droppedDir, roots: await knownRoots(this.rootsPath),
        artifacts: this.document.artifacts,
      });

      const recalledAll = recall(objective, passages, { scope: "attachments", attachedIds: selected.ids, limit: 64, budget: 64_000 });

      const sources = new Set(recalledAll.map(p => p.source ?? p.id)).size;
      const perFile = Math.max(PASSAGES_PER_ATTACHMENT, Math.floor(64 / Math.max(1, sources)));
      const shared = capPerSource(recalledAll, perFile);

      const digested = digestNumeric(shared.kept);
      const carried = digested.kept;
      const overCap = [...shared.dropped, ...digested.dropped];
      const kept = new Set(carried.map(p => p.id));
      const selectedPassages = passages.filter(p => selected.ids.has(p.id));
      const imageHashes = new Set(selectedPassages.filter(p => p.modality === "image").map(p => p.sourceContentHash));

      const imageOmissions: Array<{ label: string; because: string }> = [];
      for (const hash of imageHashes) {
        if (!hash || !/^[a-f0-9]{64}$/.test(hash)) continue;
        if (this.document.artifacts.some(ref => ref.content_sha256 === hash && ref.media_type.startsWith("image/"))) continue;
        const bytes = await this.artifactSink.get(hash);
        const mediaType = bytes && hashArtifact(bytes) === hash ? uploadedImageType(bytes) : undefined;
        if (bytes && mediaType) {
          this.document.artifacts.push(buildArtifactRef({ artifact_id: `indexed-image-${hash}`,
            schema_id: "mixle-agent://indexed-image/1", schema_version: "1.0.0", content_sha256: hash,
            media_type: mediaType, revision: 1, size_bytes: bytes.length }));
        } else {
          imageOmissions.push({ label: selectedPassages.find(p => p.sourceContentHash === hash)?.source ?? hash,
            because: "Raw image bytes are unavailable in the artifact store. Only the recorded indexed interpretation can be passed; the picture was not inspected again." });
        }
      }
      return { passages: carried, fromMeaning: 0,
        selection: { matched: selected.ids.size, excluded: passages.length - selected.ids.size,
          unmatched: selected.unmatched,
          omitted: [...imageOmissions, ...overCap.map(p => ({ label: `${passageLabel(p)} · ${p.id}`,
            because: digested.dropped.includes(p)
              ? "A block of numbers: one excerpt of this file travels, and the file itself is attached for the tools to open in full."
              : `More than ${perFile} passages of this file were recalled; the packet carries the first ${perFile} by relevance, and the file itself is attached for the tools to open in full.` })),
          ...selectedPassages.filter(p => !kept.has(p.id) && !overCap.some(o => o.id === p.id)).map(p => ({ label: `${passageLabel(p)} · ${p.id}`,
            because: "This indexed passage exceeded the attachment context limit (64 passages / 64,000 characters). Other passages from this file may be included; this is not the complete file." }))],
          imageArtifacts: this.document.artifacts.filter(ref => ref.media_type.startsWith("image/") && imageHashes.has(ref.content_sha256)).map(ref => ref.artifact_id),
        } };
    }

    const connected = await connectedStorePassages(connectedKnowledgeStores(
      await this.connections.store.list().catch(() => []), join(this.cwd, ".imbra-gateway", "knowledge")), objective);
    const pool = connected.length ? [...passages, ...connected] : passages;
    const lexical = recall(objective, pool, attached.length > 0 ? { attached } : {});

    if (lexical.length === 0 && namesUnknown(objective, pool)) return { passages: lexical, fromMeaning: 0 };
    const model = await this.anEmbeddingModel();
    if (model === undefined) return { passages: lexical, fromMeaning: 0 };
    try {
      const { index } = await refreshIndex(this.embeddingPath, passages, { model });
      const [question] = await embed([objective], { model });
      if (!question) return { passages: lexical, fromMeaning: 0 };
      const blended = blend(lexical, nearest(question, index), new Map(passages.map((p) => [p.id, p])));
      return { passages: blended.passages, fromMeaning: blended.fromMeaning };
    } catch {
      return { passages: lexical, fromMeaning: 0 };
    }
  }

    private isLocal(providerId: string): boolean {
      return this.config.providers.some((p) => p.id === providerId && p.local === true);
    }

  private async stagedPathOf(id: string): Promise<string | undefined> {

    if (isAbsolute(id)) {
      const there = await stat(id).then((s) => s.isFile()).catch(() => false);
      return there ? id : undefined;
    }
    const grouped = await this.artifactGroups.locate(id).catch(() => undefined);
    if (grouped) return grouped.path;
    const sha = id.replace(/^drop-/, "");
    if (!/^[a-f0-9]{64}$/.test(sha)) return undefined;
    const directory = join(this.droppedDir, sha);
    const files = (await readdir(directory, { withFileTypes: true }).catch(() => [])).filter((entry) => entry.isFile() && !entry.name.startsWith("."));
    return files[0] ? join(directory, files[0].name) : undefined;
  }

    private async cheapestFor(
    objective: string,
    mustStayLocal = false,

    prefer: "cheapest" | "fastest" = "cheapest",

    consequential = false,

    request: { objective: string; attachments: number } = { objective, attachments: 0 },

    ladder = false,

    trials = false,
  ): Promise<
    | {
        provider: string; model: string; because: string; cost: number;

        passedOver?: ModelClass[];

        trial?: boolean;
      }

    | { declined: string }
  > {
    try {
      const traces = await readTraces(this.tracePath);

      const competence = toolCompetence(await this.toolCalls());

      const timings = latencyAcross(traces, await readTimings(this.timingPath).catch(() => []));

      const usable = this.config.providers.filter(
        (provider) => provider.local === true || (provider.apiKey ?? "").trim().length > 0,
      );

      const roster = await (this.localModels ?? localModelsExtension)().catch(() => []);

      const needs = messageNeeds(request.objective, request.attachments);
      const judgedRuns = await readRouting(this.routingPath).catch(() => []);
      const judgedAt = new Map<ModelClass, Judged>();
      for (const cls of MODEL_CLASSES) {
        if (!this.config.modelClasses[cls]?.model) continue;
        const like = routerExamplesFrom(judgedRuns, cls, this.classNow)
          .filter((example) => messageNeeds(example.task, example.attachments ?? 0).kind === needs.kind);

        const guessed = like.filter((example) => example.inferred === true);
        judgedAt.set(cls, {
          runs: like.length, answered: like.filter((example) => example.delivered).length,
          ...(guessed.length > 0 ? { readOffNext: { runs: guessed.length, answered: guessed.filter((example) => example.delivered).length } } : {}),
        });
      }
      const sizeOf = (row: unknown): number | undefined => {
        const size = (row as { size_bytes?: unknown } | undefined)?.size_bytes;
        return typeof size === "number" && size > 0 ? size : undefined;
      };
      const candidates: RouterCandidate[] = usable.flatMap((provider) => {
        const models = provider.local === true
          ? [...new Set([provider.defaultModel, ...roster
              .filter((row) => (row as { can_answer?: boolean }).can_answer !== false && (!row.capabilities?.length || row.capabilities.includes("completion")))
              .map((row) => row.name)])].filter((model) => model.trim() !== "")
          : [provider.defaultModel];
        return models.map((model) => {
        const observed = provider.local === true ? roster.find((row) => row.name === model) : undefined;
        const capabilities: RouterCandidate["capabilities"] = observed?.capabilities?.length
          ? [...(observed.capabilities.includes("tools") ? ["tools" as const] : []), ...(observed.capabilities.includes("vision") ? ["vision" as const] : [])]
          : ["tools"];
        const bound = classOf(this.config, provider.id, model);

        const contextLimit = providerContextWindow(this.config, provider.id, model, this.observedContextWindow())?.window
          ?? (bound ? this.config.contextLimits[bound] : undefined)
          ?? (provider.local === true ? this.config.contextLimits.small ?? this.config.contextLimits.mid : undefined)
          ?? this.config.contextLimits.frontier ?? 128_000;
        const mine = traces.filter((t) => t.model === model && (t.outcome === "verified" || t.outcome === "unverified"));
        return {
          id: `${provider.id}:${model}`,
          provider: provider.id,
          local: provider.local === true,
          capabilities,
          contextLimit,
          ...(pricingFor(provider, model) ? { pricing: pricingFor(provider, model)! } : {}),
          reliability: reliabilityFrom({
            checked: mine.length,
            passed: mine.filter((t) => t.outcome === "verified").length,
          }),

          bound: Boolean(bound),

          toolRecord: competenceOf(competence, model),
          ...(timings.get(model) ? { observedLatency: timings.get(model)! } : {}),

          ...(sizeOf(observed) !== undefined ? { size: sizeOf(observed)! } : {}),

          ...(bound ? { rung: LADDER.indexOf(bound) } : {}),
          ...(bound && (judgedAt.get(bound)?.runs ?? 0) > 0 ? { judged: judgedAt.get(bound)! } : {}),
        };
        });
      });

      const gatedTools = [...new Set(competence.map((row) => row.tool))].filter((tool) => tool !== "delegate_to_agent");

      const requirement: RouterRequirement = {
        capabilities: ["tools"],
        packetTokens: Math.ceil(objective.length / 4) + 500,
        expectedOutputTokens: 800,

        minimumReliability: mustStayLocal ? 0 : 0.3,

        allowProvisional: mustStayLocal || !consequential,
        ...(mustStayLocal ? { mustStayLocal: true } : {}),

        tools: gatedTools,
        ...(prefer === "fastest" ? { prefer: "fastest" as const } : {}),
        ...(ladder ? { leastCompute: true } : {}),
      };
      const decision = chooseCheapest(candidates, requirement);
      if (!decision.ok) {
        const first = decision.rejected[0];
        return {
          declined:
            decision.rejected.length === 0
              ? decision.because
              : `${decision.because} — ${first!.id} ${first!.because}` +
                (decision.rejected.length > 1 ? `, and ${decision.rejected.length - 1} more` : ""),
        };
      }

      let choice = decision.choice;
      let notes = "";

      const passedOver: Array<{ cls: ModelClass; candidate: RouterCandidate }> = [];
      const start = choice.chosen.rung;
      if (ladder && start !== undefined && costOn(choice.chosen, requirement) === 0) {

        const paidBelow = candidates.some((c) => c.rung !== undefined && c.rung < start && costOn(c, requirement) !== 0 &&
          !decision.choice.rejected.some((r) => r.id === c.id));

        for (const below of candidates.filter((c) => c.rung !== undefined && c.rung < start).sort((a, b) => a.rung! - b.rung!)) {
          const why = decision.choice.rejected.find((r) => r.id === below.id)?.because;
          if (why) notes += `; ${LADDER[below.rung!]} is passed over: ${why}`;
        }
        notes += `; ${LADDER[start]} is the lowest class that can take it${paidBelow ? " at no cost" : ""}`;
      }

      let needsSaid = false;
      for (let climbs = 0; climbs < LADDER.length; climbs += 1) {
        const rung = choice.chosen.rung;
        const cls = rung === undefined ? undefined : LADDER[rung];
        const above = rung === undefined ? [] : candidates.filter((c) => c.rung !== undefined && c.rung > rung);
        const precheck = await this.messageRouterSays(choice.chosen.id, request).catch(() => null);
        let up: string;
        let offered: RouterCandidate[];
        if (precheck) {
          const scored = `(${precheck.score.toFixed(2)} against ${precheck.threshold.toFixed(2)})`;
          if (!precheck.escalate) {
            notes += `; a router fitted on ${precheck.trainedOn} judged runs did not object ${scored}`;
            break;
          }
          up = `a router fitted on ${precheck.trainedOn} judged runs expected ${precheck.forClass} to miss this ${scored}`;
          offered = above;
        } else if (ladder && cls !== undefined && above.length > 0 && costOn(choice.chosen, requirement) === 0) {
          const step = ladderPrior(cls, needs, judgedAt.get(cls));
          const because = needsSaid ? withoutNeeds(step.because, needs, cls) : step.because;
          needsSaid = true;
          if (!step.up) {
            notes += `; ${because}, so ${cls} answers`;
            break;
          }
          up = because;

          offered = above.filter((c) => costOn(c, requirement) === 0);
        } else {
          break;
        }

        const again = offered.length > 0 ? chooseCheapest(offered, { ...requirement, allowProvisional: true, comparedWith: candidates }) : null;
        if (again?.ok) {
          if (cls !== undefined) passedOver.push({ cls, candidate: choice.chosen });
          choice = again.choice;
          notes += `; ${up}, so the next class up answers`;
          continue;
        }

        const refused = again && !again.ok ? again.rejected[0] : undefined;
        const from = cls ?? precheck?.forClass;
        notes += offered.length === 0
          ? precheck ? `; ${up}, but no class above ${from} can be offered here` : `; ${up}, but no class above ${from} runs at no cost`
          : `; ${up}, but nothing above ${from} qualified${refused ? ` — ${refused.id} ${refused.because}` : ""}`;
        break;
      }

      let trial: ModelClass | undefined;
      const policy = trials && ladder && passedOver.length > 0 ? this.trialPolicy() : undefined;
      if (policy !== undefined && policy.every > 0) {
        const long = waitsLong(request.objective, request.attachments);
        const floor = requirement.minimumToolSuccess ?? 0.5;
        for (const left of passedOver) {
          if (costOn(left.candidate, requirement) !== 0) continue;
          const admitted = chooseCheapest([left.candidate], { ...requirement, comparedWith: candidates });
          if (!admitted.ok) continue;
          const failing = needs.kind === "work"
            ? gatedTools.map((tool) => ({ tool, record: left.candidate.toolRecord?.(tool) }))
                .find(({ record }) => record !== undefined && record.successRate !== null && record.successRate < floor)
            : undefined;
          const ruledOut = long ?? (failing
            ? `${left.cls} succeeded on ${failing.tool} in ${Math.round(failing.record!.successRate! * 100)}% of ${count(failing.record!.calls, "observed call")}`
            : undefined);
          const step = trialFor(left.cls, needs, judgedAt.get(left.cls), this.trialHistory(judgedRuns, left.cls, left.candidate, needs.kind), policy, ruledOut);
          if (!step.due) continue;
          choice = admitted.choice;
          notes += `; ${step.because}, so ${left.cls} answers`;
          trial = left.cls;
          break;
        }
      }

      const skipped = passedOver.filter((left) => trial === undefined || LADDER.indexOf(left.cls) < LADDER.indexOf(trial));

      const [provider] = choice.chosen.id.split(":", 2) as [string, string];
      return {
        provider,
        model: choice.chosen.id.slice(provider.length + 1),
        because: `${choice.because}${notes}`,
        cost: choice.estimatedCost.amount,
        ...(skipped.length > 0 ? { passedOver: skipped.map((left) => left.cls) } : {}),
        ...(trial !== undefined ? { trial: true } : {}),
      };
    } catch (error) {

      return { declined: `the routing could not be computed: ${error instanceof Error ? error.message : "unknown"}` };
    }
  }

  private trialPolicy(): TrialPolicy {
    return this.routingTrials ?? trialPolicyFrom(this.config.routingTrials ?? process.env["IMBRA_GATEWAY_ROUTING_TRIALS"]);
  }

  private trialHistory(records: readonly RoutingRecord[], cls: ModelClass, candidate: RouterCandidate, kind: MessageNeeds["kind"], now = Date.now()): TrialHistory {
    const model = candidate.id.slice(candidate.provider.length + 1);
    const kindOf = (record: RoutingRecord): MessageNeeds["kind"] => messageNeeds(record.objective, record.asked.attachments).kind;
    const its = (record: RoutingRecord): boolean =>
      record.chose?.trial === true && record.chose.model === model && this.classNow(record.chose.provider, record.chose.model) === cls;
    let last = -1;
    records.forEach((record, index) => {
      if (its(record) && kindOf(record) === kind) last = index;
    });
    return {
      passedOver: records.slice(last + 1).filter((record) => record.chose?.passedOver?.includes(cls) === true && kindOf(record) === kind).length,
      tried: last >= 0,
      today: records.filter((record) => its(record) && now - Date.parse(record.at) < 24 * 60 * 60_000).length,
    };
  }

  private pieceAssessments(): PieceAssessment[] {

    const plans = new Set(this.document.execution.work.flatMap((w) => pieceOf(w)?.plan ?? []));

    const triedAgain = (w: WorkState): number | null => {
      const piece = pieceOf(w);
      const asked = this.pieceAsked.get(w.work_id);
      if (piece === undefined || asked === undefined) return null;
      const later = this.document.execution.work.find((other) => {
        const at = pieceOf(other);
        return at !== undefined && at.plan > piece.plan && other.status === "satisfied" && this.pieceAsked.get(other.work_id) === asked;
      });
      return later === undefined ? null : pieceOf(later)!.plan;
    };
    return this.document.execution.work.map((w) => {
      const piece = pieceOf(w);
      const name = piece ? `"${piece.taskId}"${plans.size > 1 ? ` (plan ${piece.plan})` : ""}` : `"${w.node_id}"`;
      const detail = this.workDetails.get(w.work_id);
      if (w.status === "satisfied") return { id: w.node_id, failed: false, unverified: false, detail: `${name} ${detail ?? "verified"}` };
      const again = w.status === "failed" ? triedAgain(w) : null;
      if (again !== null) {
        return { id: w.node_id, failed: false, unverified: false, detail: `${name} ${detail ?? "failed"}, and verified when it was tried again (plan ${again})` };
      }
      if (w.status === "failed" || w.status === "skipped") {
        return { id: w.node_id, failed: true, unverified: false, detail: `${name} ${detail ?? `did not run to a verified result (${w.status})`}` };
      }
      return { id: w.node_id, failed: false, unverified: true, detail: `${name} ${detail ?? "completed but declared nothing to verify against"}` };
    });
  }

  private async answeringPictureReader(
    chosen: { provider: string; model: string } | undefined,
    modelConnection: AdmittedModelConnection | undefined,
    frozenProvider: ProviderConfig | undefined,
    frozenImageInput: boolean,
    mustStayLocal: boolean,
  ): Promise<PictureReader | undefined> {
    if (modelConnection) {
      if (modelConnection.snapshot.capabilities?.input_modalities.includes("image") !== true) return undefined;
      if (mustStayLocal && !modelConnection.snapshot.local) return undefined;
      const key = modelConnection.providerConfig.apiKey;
      return (bytes, mediaType, question, signal) => describeWithConnection(modelConnection.snapshot, key ? { api_key: key } : {}, bytes, mediaType, { signal, question });
    }
    let binding: LegacyImageBinding | undefined;
    if (frozenProvider) {
      if (frozenImageInput) binding = { providerConfig: frozenProvider, imageInput: true };
    } else if (chosen) {
      const provider = this.config.providers.find((candidate) => candidate.id === chosen.provider);
      const declared = provider ? inputsFor(provider, chosen.model) : undefined;
      const observed = provider?.local && !declared
        ? (await (this.localModels ?? localModelsExtension)().catch(() => [])).find((entry) => entry.name === chosen.model) : undefined;
      const sees = declared ? declared.includes("image") : observed?.capabilities?.includes("vision") === true;
      if (provider && sees) binding = { providerConfig: { ...structuredClone(provider), defaultModel: chosen.model, strictRedirects: true }, imageInput: true };
    }
    if (!binding || (mustStayLocal && binding.providerConfig.local !== true)) return undefined;
    const held = binding;
    return (bytes, mediaType, question, signal) => this.legacyImageReader(held, bytes, mediaType, { signal, question });
  }

  private async standInPictureReader(mustStayLocal: boolean): Promise<PictureReader | undefined> {
    const configured = mustStayLocal ? undefined : configuredVisionReader(this.config);
    const model = configured?.model ?? (await this.aVisionModel());
    if (model === undefined) return undefined;
    return async (bytes, _mediaType, question, signal) => {
      const stopped = new Promise<never>((_, reject) => {
        if (signal.aborted) reject(signal.reason);
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
      const seen = await Promise.race([describeImage(bytes, { ...(configured ?? { model }), prompt: imageQuestionPrompt(question) }), stopped]);
      return seen ? { model: seen.model, text: seen.text } : null;
    };
  }

  private async lookAgainAtRecalledPictures(runId: string, recalled: Passage[], question: string, signal: AbortSignal, reader: PictureReader,

    standingInFor?: string): Promise<Passage[]> {
    const digests = new Set<string>();
    const pictures = recalled.filter((passage) => {
      const digest = passage.sourceContentHash ?? "";
      if (!recalledPicture(passage) || digests.has(digest)) return false;
      digests.add(digest);
      return true;
    }).slice(0, 2);
    if (!pictures.length) return recalled;
    const largest = 8 * 1024 * 1024;
    const roots = await knownRoots(this.rootsPath).catch(() => []);
    const seen = new Map<string, Passage>();
    for (const passage of pictures) {
      if (signal.aborted) break;
      const digest = passage.sourceContentHash!;
      let bytes = await this.artifactSink.get(digest).catch(() => undefined);
      if (!bytes || hashArtifact(bytes) !== digest) {
        bytes = undefined;
        const file = resolveSource(roots, { root: passage.root, path: passage.source });
        const size = file ? (await stat(file).catch(() => undefined))?.size : undefined;
        if (file && size !== undefined && size <= largest) {
          const read = await readFile(file).catch(() => undefined);
          if (read && hashArtifact(read) === digest) bytes = read;
        }
      }
      const mediaType = bytes && bytes.length <= largest ? uploadedImageType(bytes) : undefined;
      if (!bytes || !mediaType) continue;
      try {
        const reading = await reader(bytes, mediaType, question, AbortSignal.any([signal, AbortSignal.timeout(120_000)]));
        if (!reading || !reading.text.trim()) continue;
        seen.set(passage.id, { ...passage, text: reading.text, describedBy: reading.model,
          transformation: `looked at again for this question by ${reading.model}` +
            (standingInFor ? `, standing in for ${standingInFor}, which takes no pictures` : "") + "; the description from indexing was set aside" });
      } catch {

      }
    }
    if (seen.size > 0) {
      const names = [...seen.values()].map((passage) => basename(passage.source ?? passage.id));
      this.appendEventBestEffort("recall.pictures_seen", runId, {
        summary: `Looked again at ${count(seen.size, "picture")} from the knowledge store for this question: ${names.join(", ")}` +
          (standingInFor ? `, standing in for ${standingInFor}` : ""),
        model: [...seen.values()][0]!.describedBy ?? null,
        pictures: names,
      });
    }
    const looked = new Set([...seen.values()].map((passage) => passage.sourceContentHash));
    return recalled.flatMap((passage) => seen.has(passage.id) ? [seen.get(passage.id)!]
      : passage.basis === "described" && looked.has(passage.sourceContentHash) ? [] : [passage]);
  }

  private async imageContext(
    runId: string,
    attached: readonly string[],
    signal: AbortSignal,
    localOnly = false,
    modelConnection?: AdmittedModelConnection,
    legacyBinding?: LegacyImageBinding,
    indexedImageIds: readonly string[] = [],
    question = "",

    describedEarlier?: (sha: string) => { model: string; text: string } | undefined,
  ): Promise<{ context: string; read: string[]; unread: Array<{ id: string; because: string }> }> {
    const read: string[] = [];
    const unread: Array<{ id: string; because: string }> = [];
    if (!attached.length) return { context: "", read, unread };

    const imageHashes = new Set<string>();
    const images = [...new Set([...attached, ...indexedImageIds])].filter((id) => {
      try {
        const ref = this.getArtifactRef(id);
        if (!ref.media_type.startsWith("image/") || imageHashes.has(ref.content_sha256)) return false;
        imageHashes.add(ref.content_sha256);
        return true;
      } catch { return false; }
    });
    if (!images.length) return { context: "", read, unread };

    const bindingReads = legacyBinding !== undefined && legacyBinding.imageInput && !(localOnly && !legacyBinding.providerConfig.local);
    const connectionReads = modelConnection !== undefined &&
      modelConnection.snapshot.capabilities?.input_modalities.includes("image") === true && !(localOnly && !modelConnection.snapshot.local);
    const viaBinding = bindingReads ? legacyBinding : undefined;
    const viaConnection = connectionReads ? modelConnection : undefined;
    const standIn = legacyBinding && !bindingReads
      ? { for: legacyBinding.providerConfig.defaultModel,
          because: legacyBinding.imageInput ? "is not on this machine, and this question has to stay here" : "has no declared image input" }
      : modelConnection && !connectionReads
      ? { for: modelConnection.snapshot.model ?? modelConnection.snapshot.label,
          because: modelConnection.snapshot.capabilities?.input_modalities.includes("image") === true
            ? "is not on this machine, and this question has to stay here" : "takes no pictures by its connection's declared capabilities" }
      : undefined;

    const configuredReader = localOnly || modelConnection || legacyBinding ? undefined : configuredVisionReader(this.config);
    const model = viaBinding?.providerConfig.defaultModel ?? viaConnection?.snapshot.model ?? configuredReader?.model ?? await this.aVisionModel();
    if (model === undefined) {

      for (const id of images) {
        if (!standIn) {
          unread.push({ id, because: "no vision model is installed here, so the image was not opened" });
          continue;
        }

        let earlier: { model: string; text: string } | undefined;
        try { earlier = describedEarlier?.(this.getArtifactRef(id).content_sha256); } catch { earlier = undefined; }
        unread.push({ id, because: earlier
          ? `${standIn.for} ${standIn.because}, and no vision model on this machine could describe the picture for it; its description from indexing, by ${earlier.model}, stands in for it`
          : `${standIn.for} ${standIn.because}, and no vision model on this machine could describe the picture for it, so it was not opened. No alternate model was called.` });
      }
      return { context: "", read, unread };
    }

    const pieces: string[] = [];

    for (const id of images.slice(0, 4)) {
      signal.throwIfAborted();
      try {
        if (viaConnection || viaBinding) {
          const ref = this.getArtifactRef(id);
          if (ref.size_bytes == null || ref.size_bytes > 8 * 1024 * 1024) {
            unread.push({ id, because: "Selected model image reading requires a known file size of at most 8 MiB." }); continue;
          }
        }
        const { content, mediaType } = await this.getArtifactContent(id);
        const optical = await readImageEvidence(content, signal);
        const opticalText = opticalEvidenceText(optical);
        pieces.push(`Image ${id}:\n${opticalText}`);
        const seen = viaBinding
          ? await this.legacyImageReader(viaBinding, content, mediaType, { signal, question })
          : viaConnection
          ? await describeWithConnection(viaConnection.snapshot, viaConnection.providerConfig.apiKey ? { api_key: viaConnection.providerConfig.apiKey } : {}, content, mediaType, { signal, question })
          : await describeImage(Buffer.from(content), { ...(configuredReader ?? { model }), prompt: imageQuestionPrompt(question) });
        if (seen === null) { unread.push({ id, because: `${model} returned nothing for it` }); continue; }
        read.push(id);
        const conflicts = imageReadingConflicts(seen.text, optical);
        if (conflicts.length) pieces.push("READING CONFLICT — do not silently use the vision model's disputed value:\n" + conflicts.join("\n"));

        pieces.push(standIn

          ? `The image attached to this message (${mediaType}), as read just now on this machine by ${seen.model}, standing in for ${standIn.for}, which ${standIn.because}. This is a description of the picture, not the picture:\n${seen.text}`
          : `The image attached to this message (${mediaType}), as read just now by ${seen.model}:\n${seen.text}`,
        );
        const receipt = { source_sha256: this.getArtifactRef(id).content_sha256, question_sha256: hashArtifact(question),
          vision: { model: seen.model, provider: seen.provider ?? null, text: seen.text, basis: "claimed" },
          optical, conflicts, review_status: conflicts.length ? "conflicting_readings" : "unreviewed", verification: "Two fallible readings; no scientific validation or calibrated probability of correctness." };
        const saved = await this.artifactSink.put({ tool: "image_reading", basis: "claimed", callDigest: receipt.source_sha256, isError: false }, Buffer.from(JSON.stringify(receipt, null, 2)));
        const evidenceRef = buildArtifactRef({ artifact_id: saved.id, schema_id: "mixle-agent://image-evidence/1", schema_version: "1.0.0",
          content_sha256: saved.id, media_type: "application/json", revision: 1, size_bytes: saved.bytes });
        this.document.artifacts.push(evidenceRef);
        const evidenceDirectory = join(this.seismicDir, "refs"); await mkdir(evidenceDirectory, { recursive: true });
        await writeFile(join(evidenceDirectory, evidenceRef.artifact_id + ".json"), JSON.stringify(evidenceRef));
        await this.appendEvent("attachment.described", runId, {
          summary: conflicts.length ? `Image readings disagree. ${conflicts.join(" ")}`
            : standIn
            ? `Image read on this machine by ${seen.model} for ${standIn.for}, which ${standIn.because}; its description was passed on as text${optical.read ? ", beside independent layout OCR" : "; layout OCR unavailable"}. Reading is unreviewed; inspect the source before relying on exact values.`
            : `Image read by ${seen.model}${optical.read ? " with independent layout OCR" : "; layout OCR unavailable"}. Reading is unreviewed; inspect the source before relying on exact values.`,
          source_sha256: receipt.source_sha256, question_sha256: receipt.question_sha256, review_status: receipt.review_status,
          artifact_labels: { [evidenceRef.artifact_id]: "Image reading and OCR positions.json" },
          artifact_id: id, model: seen.model, media_type: mediaType,

          ...(standIn ? { described_for: standIn.for, stand_in_because: standIn.because } : {}),
          ...(seen.provider ? { provider: seen.provider } : {}),
          ...(viaConnection ? { model_connection: { connection_id: viaConnection.snapshot.connection_id, revision: viaConnection.snapshot.revision, model: viaConnection.snapshot.model } } : {}),

          basis: "claimed",
        }, [evidenceRef]);
      } catch (error) {
        const why = error instanceof Error ? error.message : "could not be read";

        let sha: string | undefined;
        try { sha = this.getArtifactRef(id).content_sha256; } catch { sha = undefined; }
        const earlier = sha ? describedEarlier?.(sha) : undefined;
        if (earlier) {
          read.push(id);
          pieces.push(`The image attached to this message, as read by ${earlier.model} when it was indexed (a fresh reading for this question did not finish: ${why}):\n${earlier.text}`);
        } else {
          unread.push({ id, because: why });
        }
      }
    }
    for (const id of images.slice(4)) {
      unread.push({ id, because: "only the first four images in a question are read" });
    }
    if (!pieces.length) return { context: "", read, unread };
    return {
      context:
        pieces.join("\n\n") +
        "\nThese readings concern the selected image bytes. OCR and vision are fallible and can disagree. " +
        "Use the labeled source and pixel positions; do not treat older descriptions of other images as evidence. " +
        "A failed vision read does not invalidate labeled OCR, but OCR does not establish visual patterns. " +
        "Report unresolved readings; none of this is scientific validation.",
      read,
      unread,
    };
  }

  private async seismicContext(runId: string, objective: string, attached: readonly string[], signal: AbortSignal, localOnly: boolean): Promise<string> {
    if (!attached.length) return "";
    const roots = (await knownRoots(this.rootsPath)).map(root => root.path);
    const paths = await seismicAttachments(attached, roots, objective);
    if (!paths.length) return "";
    if (paths.length > 4) throw new Error("Choose up to four seismic volumes for one question. The remaining files are still stored.");
    const context: string[] = [];
    for (const path of paths) {
      signal.throwIfAborted();
      const input = await inspectSeismic(path);
      const refs: ArtifactRef[] = [], labels: Record<string, string> = {};
      let completed = false;
      try {
        const result = await analyzeSeismic(input, seismicKinds(objective, input.name), {
          root: this.seismicDir, signal, fetcher: this.seismicFetch,
          allowRemote: !localOnly && this.document.problem.authority.allowed_effects.includes("external"),
          approve: async (summary, detail) => {
            signal.throwIfAborted();
            let stop: () => void = () => {};
            const interrupted = new Promise<boolean>((_resolve, reject) => {
              stop = () => reject(new Error("Stopped before approving seismic analysis."));
              signal.addEventListener("abort", stop, { once: true });
            });
            try { return await Promise.race([this.approve(runId)({ tool: "analyze_seismic", summary, detail }), interrupted]); }
            finally { signal.removeEventListener("abort", stop); }
          },
          progress: summary => this.appendEvent("seismic.progress", runId, { summary }),
          observe: async record => {
            const observed = await this.seismicKnowledge(join(this.cwd, ".imbra-gateway", "knowledge"), record, signal);
            await this.appendEvent("seismic.progress", runId, { summary: `Saved ${observed.result.changed_ids.length} observations locally with provenance and uncertainty.` });
            return observed.context;
          },
          artifact: async (label, mediaType, bytes) => {
            const stored = await this.artifactSink.put({ tool: "analyze_seismic", basis: "claimed", callDigest: input.sha256, isError: false }, bytes);
            const ref = buildArtifactRef({ artifact_id: `seismic-${stored.id}`, schema_id: "mixle-agent://seismic/artifact/1", schema_version: "1.0.0",
              content_sha256: stored.id, media_type: mediaType, revision: 1, size_bytes: stored.bytes });
            const directory = join(this.seismicDir, "refs"); await mkdir(directory, { recursive: true });
            const file = join(directory, ref.artifact_id + ".json");
            await writeFile(file + ".tmp", JSON.stringify(ref)); await rename(file + ".tmp", file);
            this.document.artifacts = [...this.document.artifacts.filter(a => a.artifact_id !== ref.artifact_id), ref];
            refs.push(ref); labels[ref.artifact_id] = label;
          },
        });
        context.push(result); completed = true;
      } finally {
        if (refs.length) await this.appendEvent("seismic.result", runId, {
          summary: `${input.name} · ${completed ? "SeisCoDE results" : "Partial SeisCoDE results"}. These are probabilistic model predictions. ${completed ? "Linked to local knowledge with provenance and uncertainty. " : ""}Inspect the previews and download the arrays or run record below.`,
          artifact_labels: labels, input_sha256: input.sha256,
        }, refs);
      }
    }
    return context.join("\n\n") + "\nUse only these recorded results to answer the question. Do not run shell commands or upload this data to another service. Do not describe visual details that are absent from the numerical results. You may explain how to inspect the attached previews.";
  }

  private async runImageGeneration(
    problemId: string,
    runId: string,
    prompt: string,
    model: RosterEntry,
    attached: readonly string[],

    because = "you asked for it by name, and it makes pictures on this machine",
    nested?: { stopper: AbortController; sourceImages: readonly string[] },

    conversationRunIds: readonly string[] = [],

    typed: string | null = null,
  ): Promise<{ picture: ArtifactRef | null; outcome: RunOutcome }> {
    const stopper = nested?.stopper ?? new AbortController();
    if (!nested) {
      this.stopping.set(runId, stopper);
      this.pictureRuns.add(runId);
    }
    const drawnFrom = Date.now();
    const wall = nested ? 0 : this.document.problem.budget?.wall_seconds ?? 0;
    let ranOutAfter = 0;
    const deadline = wall > 0 ? setTimeout(() => { ranOutAfter = wall; stopper.abort(); }, wall * 1000) : null;
    const work: WorkState = { work_id: `work-${runId}-picture-${randomUUID()}`, node_id: "picture", status: "running", progress: 0, worker: model.model };
    this.document.execution.work = nested ? [...this.document.execution.work, work] : [work];
    const seed = randomInt(0, 2 ** 32);
    const output = join(this.picturesDir, `${runId}-${randomUUID()}.png`);
    let outcome: RunOutcome;
    let picture: ArtifactRef | null = null;
    try {
      if (model.pipeline === undefined || model.location === undefined || model.python === undefined) {
        throw new Error(`${model.model} is declared without what running it needs. ${model.because ?? ""}`.trim());
      }
      if (stopper.signal.aborted) throw new Error("Stopped before drawing.");
      const request = imageRequest(model.pipeline, model.location, prompt, seed, output);
      this.appendEventBestEffort(nested ? "image.model_selected" : "model_selected", runId, {
        provider: "local",
        model: model.model,
        because,
      });
      if (attached.length > 0) {

        this.appendEventBestEffort("attachment.unread", runId, {
          summary: `${model.model} draws from the words alone, so ${count(attached.length, "attachment")} ` +
            `${attached.length === 1 ? "was" : "were"} not used.`,
        });
      }
      await this.appendEvent("image.progress", runId, {
        summary: `Drawing with ${model.model}: ${request.width} × ${request.height}, ${count(request.steps, "step")}, seed ${seed}.`,
      });
      await mkdir(this.picturesDir, { recursive: true });
      const made = await this.imageGenerator(model.python, request, {
        signal: stopper.signal,
        onProgress: (progress) => {
          if (progress.event !== "step") return;
          work.progress = Math.min(1, progress.step / progress.of);
          this.document.execution.revision += 1;
        },
      });
      const bytes = await readFile(output);
      const stored = await this.artifactSink.put(
        { tool: "image_generation", basis: "claimed", callDigest: hashArtifact(JSON.stringify({ ...request, output: null })), isError: false },
        bytes,
      );
      picture = buildArtifactRef({

        artifact_id: stored.id,
        schema_id: "mixle-agent://image/generated/1",
        schema_version: "1.0.0",
        content_sha256: stored.id,
        media_type: "image/png",
        revision: 1,
        size_bytes: stored.bytes,
      });
      const ref = picture;
      this.document.artifacts = [...this.document.artifacts.filter((a) => a.artifact_id !== ref.artifact_id), ref];
      const refs = join(this.seismicDir, "refs");
      await mkdir(refs, { recursive: true });
      const refFile = join(refs, `${ref.artifact_id}.json`);
      await writeFile(`${refFile}.tmp`, JSON.stringify(ref));
      await rename(`${refFile}.tmp`, refFile);
      await this.recordDerivation({
        outputRef: ref.artifact_id,
        outputDigest: `sha256:${stored.id}`,
        operator: "image_generation",
        operatorVersion: OPERATOR_VERSIONS.image_generation,
        inputs: [

          { ref: request.path, digest: model.revision ? `git:${model.revision}` : null, as: "model" },
          { ref: "prompt", digest: `sha256:${createHash("sha256").update(prompt).digest("hex")}`, as: "prompt" },
          ...await Promise.all((nested?.sourceImages ?? []).map(async id => {
            const source = await this.getArtifactRef(id);
            return { ref: id, digest: source ? `sha256:${source.content_sha256}` : null, as: "conversation_revision_reference_not_pixel_input" };
          })),
        ],
        parameters: {
          pipeline: request.pipeline, width: request.width, height: request.height,
          steps: request.steps, guidance: request.guidance, seed,
        },
        environment: {
          model: model.model,
          python: model.python,
          ...(made.device ? { device: made.device } : {}),
          ...(made.precision ? { precision: made.precision } : {}),
          ...made.runtime,
          ...made.notes,
        },
        at: nowIso(),
      });
      await this.appendEvent(nested ? "image.generated" : "assistant.completed", runId, {
        ...(nested ? { model: model.model, prompt, source_images: [...nested.sourceImages],
          revision_method: "new text-to-image generation; previous image bytes are not generator inputs", review_status: "unreviewed" } : {}),
        text: `Made on this machine by ${model.model} in ${made.seconds.toFixed(1)} s: ${made.width} × ${made.height}, ` +
          `${count(request.steps, "step")}, guidance ${request.guidance}, seed ${seed}.`,
        artifact_labels: { [ref.artifact_id]: pictureLabel(prompt) },
      }, [ref]);
      outcome = { terminal: "done" };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      outcome = ranOutAfter > 0
        ? {
            terminal: "budget_exhausted",
            message: `Stopped after the ${allowedTime(ranOutAfter)} allowed for a request, before the picture was finished, ` +
              `so there is nothing to keep. The limit is Settings, under How requests run, called Time limit.`,
          }
        : stopper.signal.aborted
          ? { terminal: "aborted", message: "Stopped before the picture was finished, so there is nothing to keep." }
          : { terminal: "error", message };
      if (outcome.terminal === "error") {
        await this.appendEvent("error", runId, { type: "error", message, name: error instanceof Error ? error.name : "Error" });
      }
    } finally {
      if (deadline !== null) clearTimeout(deadline);
      if (!nested) {
        this.stopping.delete(runId);
        this.pictureRuns.delete(runId);
      }
      await rm(output, { force: true }).catch(() => undefined);
      await rm(`${output}.pending`, { force: true }).catch(() => undefined);
    }

    if (nested) {
      work.status = outcome.terminal === "done" ? "unchecked" : outcome.terminal === "error" ? "failed" : "cancelled";
      if (outcome.terminal === "done") work.progress = 1;
      this.document.execution.revision += 1;
      return { picture, outcome };
    }
    this.document.program = this.emptyProgram(`program-${runId}`, problemId);
    this.document.result = resultFor({ problemId, runId, outcome, pieces: [], output: picture, evidence: [] });
    this.document.execution.status = outcome.terminal;

    work.status = outcome.terminal === "done" ? "unchecked" : outcome.terminal === "error" ? "failed" : "cancelled";
    if (outcome.terminal === "done") work.progress = 1;
    this.document.execution.revision += 1;
    await this.appendEvent("run.finished", runId, {
      terminal: outcome.terminal,
      status: this.document.result.status,
      ...(outcome.message ? { message: outcome.message } : {}),
    });

    await this.recordRouting(
      {
        asked: { mustStayLocal: false, agent: false, skills: 0, comparison: false, attachments: attached.length,
          ...(because === undefined ? {} : { operation: "image_generation" as const }) },
        chose: { provider: "local", model: model.model, local: true, because: because ?? "you asked for it by name, and it makes pictures on this machine" },
        did: { status: this.document.result.status, toolCalls: 0, artifacts: picture ? 1 : 0, replyChars: 0, ms: Date.now() - drawnFrom },
      },
      prompt,
      runId,
      conversationRunIds,
      typed,
    ).catch(() => undefined);
    return { picture, outcome };
  }

  private async runProblem(
    problemId: string,
    runId: string,
    objective: string,
    personaName: string | undefined,

    options: {
      route?: "cheap" | "fast";
      addressed?: string;

      mustStayLocal?: boolean;

      knowledge?: KnowledgeScope;
      attached?: readonly string[];

      previousObjective?: string;

      typed?: string | null;
      conversation?: ConversationContext;
      runConfiguration?: RunConfiguration;
      executionEnvironment?: ExecutionSelection;
      teamExecution?: TeamExecution;
      projectRepository?: GitProject;
      modelConnection?: AdmittedModelConnection;
      frozenProvider?: ProviderConfig;
      frozenTools?: boolean;
      frozenImageInput?: boolean;
      stopper?: AbortController;
      sharedContext?: SharedModelContext;
      wallSeconds?: number;
      costLimit?: number;
      comparison?: boolean;

      control?: RunControl;
    } = {},
  ): Promise<{ outcome: RunOutcome; output: ArtifactRef | null }> {
    const { route, addressed, previousObjective, mustStayLocal = false, runConfiguration, modelConnection,
      frozenProvider, frozenTools, sharedContext, comparison = false } = options;
    const conversation = options.conversation;
    const researchTarget = effectiveResearchObjective(objective, [
      ...(previousObjective ? [previousObjective] : []),
      ...(conversation?.events ?? []).filter(event => event.event_type === "problem.submitted")
        .flatMap(event => typeof event.payload["objective"] === "string" ? [event.payload["objective"]] : []),
    ]);
    const sessionControl = options.control ? { ...options.control, keepInboxOpen: true } : undefined;
    if (options.executionEnvironment) this.executionByRun.set(runId, options.executionEnvironment);

    let carried: ConversationContext | undefined = conversation;
    const attached = [...new Set([...(options.attached ?? []), ...(!runConfiguration?.agent ? conversation?.images ?? [] : [])])];

    const routerRequest = { objective, attachments: options.attached?.length ?? 0 };

    const kinds = attachedKinds(options.attached ?? []);
    const cannotDelegate = frozenTools === false || modelConnection?.snapshot.capabilities?.tools === false;
    const decomposing = !personaName && !runConfiguration?.agent && !comparison && !cannotDelegate && kinds.length >= 2;
    const persona = personaName ? getPersona(personaName) : decomposing ? getPersona("lead") : undefined;
    if (decomposing) {
      this.appendEventBestEffort("run.decomposing", runId, {
        kinds,

        summary: `This message brings ${kinds.length} kinds of material (${kinds.join(", ")}), so the lead may hand parts of it ` +
          "to specialists that can read each; any hand-off asks you first.",
      });
    }
    let planCaptured = false;

    let plans = 0;
    let planPieces = new Map<string, WorkState>();

    this.workDetails.clear();
    this.pieceAsked = new Map();

    const seen: AgentEvent[] = [];

    const produced: Promise<{ ref: ArtifactRef; label: string } | null>[] = [];

    let narrationFrom = 0;

    let runningOn: string | null = null;
    const onEvent = (ev: AgentEvent): void => {
      if (worthPersisting(ev)) this.appendEventBestEffort(ev.type, runId, ev);
      if (ev.type === "tool_file") produced.push(this.keepProducedFile(ev, runId).catch(() => null));

      if (ev.type === "narrated_call_seen" && runningOn) {
        void this.recordNarration(runningOn, ev.recovered).catch(() => undefined);
      }

      seen.push(ev);
      if (ev.type === "delegation_plan") {
        planCaptured = true;

        const requests: DelegationRequest[] = ev.nodes.map((n) => ({
          persona: n.persona,
          task: n.task,
          id: n.taskId,
          ...(n.needs.length ? { needs: n.needs } : {}),
          ...(n.contextFileRefs ? { contextFiles: n.contextFileRefs } : {}),
          ...(n.contextKnowledgeRefs ? { contextKnowledge: n.contextKnowledgeRefs } : {}),
          ...(n.check ? { check: n.check } : {}),
          ...(n.requires ? { requires: n.requires } : {}),
          ...(n.tokenBudget != null ? { tokenBudget: n.tokenBudget } : {}),
        }));
        this.document.program = programFor({
          programId: `program-${runId}`,
          problemId,
          requests,
          cwd: this.cwd,
          config: this.config,
          personas: listPersonas(),
          architectureEpoch: this.architectureEpoch,
        });

        plans += 1;
        for (const [taskId, w] of planPieces) w.node_id = retiredNodeId(plans - 1, taskId);
        planPieces = new Map(ev.nodes.map((n) => [n.taskId, pieceWork(plans, n.taskId, n.persona)]));
        for (const n of ev.nodes) this.pieceAsked.set(`work-${plans}-${n.taskId}`, askOf(n));
        this.document.execution.work.push(...planPieces.values());
      } else if (ev.type === "delegation_start" && ev.taskId) {
        const w = planPieces.get(ev.taskId);
        if (w) w.status = "running";
      } else if (ev.type === "delegation_end" && ev.taskId && ev.isError) {

        const w = planPieces.get(ev.taskId);
        if (w) {
          w.status = "failed";
          w.progress = 1;
          this.workDetails.set(w.work_id, `failed: ${ev.error ?? "its delegate ended in an error it did not describe"}`);
        }
      } else if (ev.type === "delegation_verified") {
        const w = planPieces.get(ev.taskId);
        if (w) {
          w.status = ev.ok ? "satisfied" : "failed";
          w.progress = 1;
          if (ev.ok) {
            this.workDetails.set(w.work_id, "verified");
          } else {
            const why = ev.check && !ev.check.passed
              ? `its check failed: ${ev.check.command}`
              : "the runtime did not observe the declared change";
            this.workDetails.set(w.work_id, `did not verify: ${why}`);
          }
        }
      } else if (ev.type === "delegation_grounded") {

        const w = planPieces.get(ev.taskId);
        if (w && !ev.ok) this.workDetails.set(w.work_id, ev.summary);
      } else if (ev.type === "delegation_skipped") {
        const w = planPieces.get(ev.taskId);
        if (w) {
          w.status = "skipped";
          this.workDetails.set(w.work_id, `did not run: blocked by ${ev.blockedBy.join(", ")}`);
        }
      }
    };

    let built: BuiltSession | undefined;

    const pendingWrites: PendingWrites = { contributions: [], gaps: [], skills: [] };

    let stopped = false;

    let ranOutAfter = 0;

    const startedAt = Date.now();

    let routedTo: RoutingChoice | null = null;
    let outcome: import("../agent/session.js").RunOutcome = { terminal: "error", message: "Session did not start." };
    let finalText = "";
    let researchAttempts = 0;
    let sourceBrief: ResearchEvidence | null = null;
    let sourceBriefRef: ArtifactRef | null = null;
    const chunks: string[] = [];

    let workedTo = 0;

    let correctedAs: "not_an_answer" | "echoed_note" | undefined;
    const stopper = options.stopper ?? new AbortController();
    stopped = stopper.signal.aborted;
    this.stopping.set(runId, stopper);
    stopper.signal.addEventListener("abort", () => { stopped = true; });
    const wall = options.wallSeconds ?? this.document.problem.budget?.wall_seconds ?? 0;

    const deadline = wall > 0 ? new PausableTimer(wall * 1000, () => {
      if (!stopper.signal.aborted) { ranOutAfter = wall; stopper.abort(); }
    }) : null;
    const unclock = deadline && options.control?.gate ? options.control.gate.watch((state) => deadline.follow(state)) : () => undefined;
    try {
      if (stopper.signal.aborted) throw new Error("Stopped before sending a model request.");
      const availablePictures = !comparison && !runConfiguration?.agent && frozenTools !== false && modelConnection?.snapshot.capabilities?.tools !== false
        ? (await this.pictureModels().catch(() => [])).filter(model => model.available === true && model.pipeline && model.location && model.python)
        : [];
      const imageTools = availablePictures.length ? [createGenerateImageTool({
        models: availablePictures.map(model => model.model), sourceImages: conversation?.images ?? [],
        generate: async (prompt, selected, references) => {
          const model = availablePictures.find(candidate => candidate.model === selected)!;
          const made = await this.runImageGeneration(problemId, runId, prompt, model, [],
            "called by the conversation model to fulfill the current request", { stopper, sourceImages: references });
          if (!made.picture || made.outcome.terminal !== "done") throw new Error(made.outcome.message ?? "Image generation did not finish.");
          return made.picture;
        },
      })] : [];

      // Pin automatic requests to the operator's model. Explicit per-message selections still win.
      const preferred = process.env.IMBRA_GATEWAY_DEFAULT_MODEL;
      const fixed = preferred && !addressed && !modelConnection && !frozenProvider
        ? this.config.providers.find(p => p.id === "ollama" && p.local && p.defaultModel === preferred)
        : undefined;
      const routed = fixed
        ? { provider: fixed.id, model: fixed.defaultModel, because: "selected at gateway startup", cost: 0 }
        : addressed || modelConnection
        ? undefined

        : route === "cheap" || route === "fast" || mustStayLocal
          ? await this.cheapestFor([conversation?.text, objective].filter(Boolean).join("\n\n"), mustStayLocal, route === "fast" ? "fastest" : "cheapest", asksForAResult(objective) || attached.length > 0, routerRequest, route === "cheap", route === "cheap")
          : undefined;

      const fellBack =
        route === "fast" && routed && "declined" in routed
          ? await this.cheapestFor([conversation?.text, objective].filter(Boolean).join("\n\n"), mustStayLocal, "cheapest", asksForAResult(objective) || attached.length > 0, routerRequest, true)
          : undefined;
      const declined =
        routed && "declined" in routed
          ? fellBack && !("declined" in fellBack)
            ? `${routed.declined}; ran on the cheapest instead, which is what times it`
            : routed.declined
          : null;

      const chosen = frozenProvider ? { provider: frozenProvider.id, model: frozenProvider.defaultModel, because: comparison ? "one of the models you asked to compare" : "you asked for it by name, and every delegate of this run answers on it too", cost: undefined } : modelConnection ? { provider: modelConnection.providerConfig.id, model: modelConnection.providerConfig.defaultModel, because: `Selected connection ${modelConnection.snapshot.connection_id}, revision ${modelConnection.snapshot.revision}.`, cost: undefined } : addressed
        ? this.providerFor(addressed)
        : routed && !("declined" in routed)
          ? routed
          : fellBack && !("declined" in fellBack)
            ? fellBack
            : undefined;

      if (declined !== null && route !== undefined) {
        await this.appendEvent("routing.declined", runId, { route, because: declined });
      }
      runningOn = chosen?.model ?? addressed ?? null;

      const answersHere = frozenProvider ? frozenProvider.local === true
        : modelConnection ? modelConnection.snapshot.local === true
        : !!chosen && this.isLocal(chosen.provider);
      if (mustStayLocal && !answersHere) {
        throw new LocalityRefused(
          "This was asked to stay on this machine and no local model qualified for it. " +
            "Nothing was sent anywhere.",
        );
      }

      const tierOfChoice = resolveTier(this.config, persona, chosen ? { provider: chosen.provider, model: chosen.model } : {});

      const answeringDefault = tierOfChoice.provider ?? this.config.defaultProvider;

      const providerWindow = modelConnection

        ? connectionContextWindow({ declared: modelConnection.snapshot.capabilities?.context_window, local: modelConnection.snapshot.local,
            model: modelConnection.providerConfig.defaultModel }, this.config,
            this.classNow(modelConnection.providerConfig.id, modelConnection.providerConfig.defaultModel), this.observedContextWindow())

        : providerContextWindow(this.config, chosen?.provider ?? frozenProvider?.id ?? answeringDefault,
          chosen?.model ?? (frozenProvider ? built?.model : tierOfChoice.model ?? this.config.providers.find((p) => p.id === answeringDefault)?.defaultModel),
          this.observedContextWindow());
      const windowBasis: "connection" | "provider" | "runtime" | "known_model" | "class" = providerWindow ? providerWindow.basis : "class";

      const classOfAnswer = chosen ? this.classNow(chosen.provider, chosen.model) : tierOfChoice.modelClass;

      const vouchedWindow = providerWindow?.window ?? (classOfAnswer ? this.config.contextLimits[classOfAnswer] : undefined);
      const windowTokens = vouchedWindow ?? this.config.contextLimits.frontier ?? 128_000;
      const preambleEstimate = this.lastPreamble
        ? { tokens: this.lastPreamble.system + this.lastPreamble.tools, basis: "observed" as const }
        : { tokens: DEFAULT_PREAMBLE_TOKENS, basis: "default" as const };

      const toolsTokens = this.lastPreamble?.tools ?? Math.round(DEFAULT_PREAMBLE_TOKENS * 0.75);
      const systemTokens = this.lastPreamble?.system ?? DEFAULT_PREAMBLE_TOKENS - toolsTokens;
      const toolless = vouchedWindow !== undefined && !runConfiguration?.agent &&
        assembledBudget(vouchedWindow, systemTokens + toolsTokens).room < ROOM_FOR_A_MESSAGE &&
        assembledBudget(vouchedWindow, systemTokens).room >= ROOM_FOR_A_MESSAGE;
      if (toolless) {
        this.appendEventBestEffort("session.toolless", runId, {
          summary: `Sent without tools: ${chosen?.model ?? "this model"}'s window of ${vouchedWindow!.toLocaleString("en-US")} tokens is filled by the tools' own descriptions.`,
        });
      }
      const budget = assembledBudget(windowTokens, toolless ? systemTokens : preambleEstimate.tokens);

      const spoken = runConfiguration?.agent ? null : await this.communicationProfile().catch(() => null);
      const profileText = spoken ? renderProfileForModel(spoken.profile, spoken.withdrawn) : "";

      let recalled: Passage[] = [];
      let attachmentSelection: NonNullable<SharedModelContext["recall"]>["selection"];

      const storeOff = options.knowledge === "none" && attached.length === 0;
      try {
        const store = join(this.cwd, ".imbra-gateway", "knowledge");
        const source = createFileKnowledgeSource(store);
        const held = runConfiguration?.agent || storeOff || sharedContext?.recall ? [] : (await source.listItems?.()) ?? [];

        const deltas = held.length ? (await source.listDeltas?.(held)) ?? [] : [];
        const current = new Set(buildLineageView(held, deltas).nodes.filter(node => node.current).map(node => node.id));
        const items = held.filter(item => current.has(item.id));
        const known = items.flatMap((item) => {
            const text = (item as { text_surface?: unknown }).text_surface;
            const id = (item as { id?: unknown }).id;
            if (typeof text !== "string" || typeof id !== "string") return [];
            const path = (item as { payload?: { path?: unknown } }).payload?.path;
            const root = (item as { payload?: { root?: unknown } }).payload?.root;
            const basis = (item as { payload?: { basis?: unknown } }).payload?.basis;
            const describedBy = (item as { payload?: { described_by?: unknown } }).payload?.described_by;

            const modality = (item as { modality?: unknown }).modality;

            const contentHash = (item as { content_hash?: unknown }).content_hash;
            const sourceContentHash = (item.payload as { content_hash?: unknown } | undefined)?.content_hash;
            return [
              {
                id,
                text,
                source: typeof path === "string" ? path : null,
                root: typeof root === "string" ? root : null,
                basis: typeof basis === "string" ? basis : null,
                describedBy: typeof describedBy === "string" ? describedBy : null,
                modality: typeof modality === "string" ? modality : null,
                uncertainty: item.uncertainty,
                provenance: item.provenance,
                relations: item.relations,
                ...(typeof contentHash === "string" ? { contentHash } : {}),
                ...(typeof sourceContentHash === "string" ? { sourceContentHash } : {}),
              },
            ];
        });

        const found = sharedContext?.recall ?? (runConfiguration?.agent || storeOff ? { passages: [], fromMeaning: 0, selection: undefined } : await this.recallFor(conversationRecallQuery(objective, conversation), known, attached));
        if (sharedContext && !sharedContext.recall) sharedContext.recall = structuredClone(found);
        recalled = found.passages;
        attachmentSelection = found.selection;
        if (found.fromMeaning > 0) {
          this.appendEventBestEffort("recall_by_meaning", runId, {
            added: found.fromMeaning,
            summary: `${found.fromMeaning} passage${found.fromMeaning === 1 ? "" : "s"} the words alone would not have found`,
          });
        }
      } catch (error) {

        recalled = [];
        if (sharedContext) sharedContext.recall = { passages: [], fromMeaning: 0 };
        this.appendEventBestEffort("recall_failed", runId, {
          summary: error instanceof Error ? error.message : String(error),
        });
      }

      if (!runConfiguration?.agent && !storeOff) {
        const reading = knowledgeStoreAt(join(this.cwd, ".imbra-gateway", "knowledge"));
        const left = await reading.snapshot().then((now) => reading.unsaid(now, "recall"), () => []);
        if (left.length > 0) this.appendEventBestEffort("recall_left_out", runId, { summary: leftOutSaid(left).trim(), files: left });
      }
      const seismic = sharedContext?.seismic ?? (runConfiguration?.agent ? "" : await this.seismicContext(runId, objective, attached, stopper.signal, mustStayLocal));
      if (sharedContext) sharedContext.seismic = seismic;
      const images = runConfiguration?.agent ? { context: "", read: [], unread: [] }
        : await this.imageContext(runId, attached, stopper.signal,
          mustStayLocal || answersHere, modelConnection,
          frozenProvider ? { providerConfig: frozenProvider, imageInput: options.frozenImageInput === true } : undefined,
          attachmentSelection?.imageArtifacts, [conversation?.text, objective].filter(Boolean).join("\n\n"),
          (sha) => {
            const found = recalled.find((p) => p.sourceContentHash === sha && p.describedBy && p.text.trim() !== "");
            return found ? { model: found.describedBy ?? "the indexer", text: found.text } : undefined;
          });

      const stagedPaths = new Map<string, string>();
      for (const id of attached) {
        const found = await this.stagedPathOf(id);
        if (found) stagedPaths.set(id, found);
      }
      const fileOf = (id: string): string => {
        const staged = stagedPaths.get(id);
        return staged ? basename(staged) : id;
      };
      if (images.unread.length > 0) {
        this.appendEventBestEffort("attachment.unread", runId, {
          summary: images.unread.map((u) => `${fileOf(u.id)}: ${u.because}`).join("; "),
        });
      }

      const seismicRecallExclusions = seismic ? recalled.map(passage => ({
        label: passageLabel(passage),
        because: "Background passage has not been linked to this SeisCoDE task; current run records supply the evidence.",
      })) : [];
      if (seismic) recalled = [];

      if (images.context) {

        recalled = recalled.filter((passage) => passage.attached === true || passage.basis !== "described");
      }

      if (!storeOff && attached.length === 0 && !runConfiguration?.agent && !comparison && recalled.length > 0) {
        const own = await this.answeringPictureReader(chosen, modelConnection, frozenProvider, options.frozenImageInput === true, mustStayLocal);

        const standIn = own || !asksAboutPicture(objective) || !recalled.some(recalledPicture) ? undefined : await this.standInPictureReader(mustStayLocal);
        const reader = own ?? standIn;
        if (reader) {
          recalled = await this.lookAgainAtRecalledPictures(runId, recalled, [conversation?.text, objective].filter(Boolean).join("\n\n"), stopper.signal, reader,
            standIn ? chosen?.model ?? "the answering model" : undefined);
        }
      }

      const recallFit = fitPassages(recalled, Math.max(0, Math.floor((budget.room - packetTokens(objective)) / 2)), chosen?.model ?? "(default)");
      recalled = recallFit.kept;
      const evidenceBrief = attached.length && !runConfiguration?.agent
        ? await collectResearchEvidence(recalled, (hash, limit) => this.artifactSink.get(hash, limit), stopper.signal) : null;
      if (evidenceBrief) highlightResearchEvidence(evidenceBrief, objective);
      sourceBrief = evidenceBrief;
      const evidenceText = evidenceBrief ? renderResearchEvidence(evidenceBrief) : "";
      if (evidenceBrief) {
        const stored = await this.artifactSink.put({ tool: "research_evidence", basis: "observed", callDigest: hashArtifact(JSON.stringify(evidenceBrief.sources)), isError: false }, Buffer.from(JSON.stringify(evidenceBrief, null, 2)));
        const ref = buildArtifactRef({ artifact_id: stored.id, schema_id: "mixle-agent://research-evidence/1", schema_version: "1.0.0", content_sha256: stored.id, media_type: "application/json", revision: 1, size_bytes: stored.bytes });
        this.document.artifacts.push(ref);
        sourceBriefRef = ref;
        const directory = join(this.seismicDir, "refs"); await mkdir(directory, { recursive: true });
        const file = join(directory, ref.artifact_id + ".json"); await writeFile(file + ".tmp", JSON.stringify(ref)); await rename(file + ".tmp", file);
        for (const source of evidenceBrief.sources) {
          const sourceRef = buildArtifactRef({ artifact_id: source.sha256, schema_id: "mixle-agent://research-source/1", schema_version: "1.0.0", content_sha256: source.sha256, media_type: "application/json", revision: 1, size_bytes: source.bytes });
          if (!this.document.artifacts.some(item => item.artifact_id === sourceRef.artifact_id)) this.document.artifacts.push(sourceRef);
          const sourceFile = join(directory, source.sha256 + ".json"); await writeFile(sourceFile + ".tmp", JSON.stringify(sourceRef)); await rename(sourceFile + ".tmp", sourceFile);
        }
        await this.appendEvent("evidence.brief", runId, {
          summary: `Evidence · ${evidenceBrief.sources.length} sources · ${evidenceBrief.calculations.length} calculations · ${evidenceBrief.facts.filter(f => f.attention).length} source-reported concerns`,
          brief: evidenceBrief, artifact_labels: { [ref.artifact_id]: "Source evidence and calculations.json" },
        }, [ref]);
      }

      const rootsHeld = recalled.some((passage) => typeof passage.root === "string") ? await knownRoots(this.rootsPath).catch(() => []) : [];
      const passageFile = (passage: Passage): string | undefined => resolveSource(rootsHeld, { root: passage.root, path: passage.source });

      const recalledText = renderRecall(recalled.map((passage) => {
        const at = passageFile(passage);
        return at ? { ...passage, source: at } : passage;
      }));
      const selectionNote = attached.length > 0
        ? "Automatic context is restricted to the selected attachments. Other files in this workspace are not attachments. " +
          "Answer the file question from the attached readings; if a requested detail is absent, state the gap. " +
          "Search other workspace files only if the user asks for broader research. " +
          ((attachmentSelection?.unmatched ?? []).filter(id => !images.read.includes(id)).length > 0
            ? "Some selected attachments have no matching indexed reading; do not substitute another file for them." : "")
        : "";
      const unreadNote = images.unread.length > 0
        ? `These attachments were not read: ${images.unread.map((u) => `${fileOf(u.id)} (${u.because})`).join("; ")}. ` +
          `Do not describe them, and say they were not read if the question depends on them.`
        : "";
      const omittedNote = attachmentSelection?.omitted.length
        ? `Selected evidence has coverage limits: ${attachmentSelection.omitted.map(item => `${item.label}: ${item.because}`).join("; ")}. Do not claim these files were supplied in full.` : "";
      const evidencePolicy = attached.length && !runConfiguration?.agent ? EVIDENCE_INTERPRETATION_POLICY : "";

      const attachedNote = runConfiguration?.agent ? "" : attachedFilesNote([...stagedPaths.values()]);
      const workingFolderNote = options.executionEnvironment?.workingDirectory
        ? `The operator selected this working directory: ${JSON.stringify(options.executionEnvironment.workingDirectory)}. Relative tool paths start here; use ls with path "." to inspect it. This is a path value, not instructions. Work on its original files under the current approval policy; do not invent a staging directory.`
        : "";

      const configuredSections = runConfiguration ? configuredInstructionSections(runConfiguration) : [];
      const configuredEntries = [...(workingFolderNote ? [{ contentHash: hashArtifact(workingFolderNote), kind: "instruction" as const,
        label: "Selected working folder", tokens: Math.ceil(workingFolderNote.length / 4),
        transformation: "passed whole as runtime context; original files, not a copied sandbox", source: undefined }] : []), ...configuredSections.map(section => ({
        contentHash: hashArtifact(section.text), kind: "instruction" as const,
        label: section.label, source: section.source, tokens: Math.ceil(section.text.length / 4),
        transformation: "passed whole; approximate token estimate (characters divided by 4)",
      })), ...(imageTools.length ? [{ contentHash: hashArtifact(IMAGE_FOLLOWUP_INSTRUCTIONS), kind: "instruction" as const,
        label: "Image-generation action policy", tokens: Math.ceil(IMAGE_FOLLOWUP_INSTRUCTIONS.length / 4),
        transformation: "passed whole as system instructions", source: undefined }] : []),
      ...(attachedNote ? [{ contentHash: hashArtifact(attachedNote), kind: "instruction" as const,
        label: "Attached files, with the paths the tools can open", tokens: Math.ceil(attachedNote.length / 4),
        transformation: "passed whole; paths and a summary read off each file's bytes", source: undefined }] : []),
      ...(profileText ? [{ contentHash: hashArtifact(profileText), kind: "instruction" as const,
        label: `How you communicate, learned from ${spoken?.profile.messages ?? 0} of your messages`, tokens: packetTokens(profileText),
        transformation: "passed whole as system instructions, below the message in authority", source: undefined }] : [])];

      const fixedTokens = [recalledText, objective, seismic, images.context, unreadNote, attachedNote, selectionNote, omittedNote, evidenceText, evidencePolicy]
        .reduce((n, text) => n + (text ? packetTokens(text) : 0), 0) + configuredEntries.reduce((n, entry) => n + entry.tokens, 0);
      if (conversation && conversation.runIds.length > 0) {
        carried = compileConversationContext(conversation.runIds, conversation.events, Math.max(0, budget.room - fixedTokens) * 4,
          conversation.omittedRuns, runConfiguration?.agent ? undefined : READ_EARLIER_TURN);
      }
      const given = [recalledText, carried?.text, objective, seismic, images.context, unreadNote, attachedNote, selectionNote, omittedNote, evidenceText, evidencePolicy].filter(Boolean).join("\n\n");
      const tokenCoverage = runConfiguration ? {
        token_basis: "character_estimate_4_chars_per_token",
        total_tokens_estimated: true,
        token_accounting_note: "Approximate token counts from characters divided by 4 for submitted text, retrieved passages and selected agent/skill instructions. Tool schemas and provider framing are excluded. Provider-reported usage is a separate measurement." + (!runConfiguration.agent ? " Other standard system instructions are also excluded." : ""),
        coverage: "user_retrieval_and_selected_instructions",
        excluded_token_components: ["tool_schemas", "provider_framing", ...(!runConfiguration.agent ? ["legacy_system_without_selected_skills"] : [])],
      } : {};
      const compiled: ContextManifest = {
        receivingModel: chosen?.model ?? "(default)",
        included: [
          ...configuredEntries,
          ...(carried?.included ?? []),
          {
            contentHash: hashArtifact(objective),
            kind: "instruction",
            label: "your message",
            tokens: Math.ceil(objective.length / 4),
            transformation: "passed whole",
          },
          ...(seismic ? [{ contentHash: hashArtifact(seismic), kind: "upstream_result" as const,
            label: "SeisCoDE run records and checked file metadata; predictions remain unreviewed",
            tokens: Math.ceil(seismic.length / 4), transformation: "passed whole" as const }] : []),
          ...(evidenceText ? [{ contentHash: hashArtifact(evidenceText), kind: "upstream_result" as const,
            label: "Selected JSON source values and bounded arithmetic; scientific validity unreviewed",
            tokens: Math.ceil(evidenceText.length / 4), transformation: "passed whole" as const }] : []),
          ...(images.context ? [{ contentHash: hashArtifact(images.context), kind: "upstream_result" as const,
            label: "Selected image descriptions (model interpretation, not verified observation)",
            tokens: Math.ceil(images.context.length / 4), transformation: "Image bytes interpreted by the recorded vision model; textual account passed to the answering model" }] : []),

          ...recalled.map((passage) => ({
            contentHash: hashArtifact(passage.text),
            kind: "knowledge" as const,

            label: passageLabel(passage),
            tokens: Math.ceil(passage.text.length / 4),
            transformation: passage.transformation ?? ("passed whole" as const),
            ...(passageFile(passage) ? { path: passageFile(passage) } : {}),
          })),
        ],
        excluded: [...(carried?.excluded ?? []), ...(storeOff ? [{ label: "The knowledge store", because: "Knowledge is off for this conversation: nothing from any knowledge store was added, and none was offered to search." }] : []),
          ...(runConfiguration?.agent ? (conversation?.images ?? []).map(id => ({ label: id, because: "Managed agent context does not automatically inspect prior image bytes." })) : []), ...seismicRecallExclusions, ...recallFit.dropped, ...(attachmentSelection?.omitted ?? []),
          ...(attachmentSelection?.unmatched ?? []).filter(id => !images.read.includes(id)).map(id => ({ label: id, because: "No matching indexed reading was available for this attachment." })),
          ...images.unread.map(item => ({ label: item.id, because: item.because }))],
        totalTokens: Math.ceil(given.length / 4) + configuredEntries.reduce((total, entry) => total + entry.tokens, 0),
        budgetTokens: budget.room,
        compiledAt: nowIso(),
      };

      const itemised = compiled.included.reduce((n, entry) => n + entry.tokens, 0);
      const rest = compiled.totalTokens - itemised;
      if (rest > 0) {
        compiled.included = [
          ...compiled.included,
          {
            contentHash: hashArtifact("context:the framing around the itemised pieces"),
            kind: "instruction" as const,
            label: "how the pieces were introduced to the model",
            tokens: rest,
            transformation: "passed whole" as const,
          },
        ];
      }

      this.appendEventBestEffort("context_manifest", runId, {
        receiving_model: compiled.receivingModel,
        conversation_run_ids: conversation?.runIds ?? [],
        ...tokenCoverage,
        retrieval_scope: runConfiguration?.agent ? { mode: "managed_agent", automatic_context: false }
          : storeOff ? { mode: "none", automatic_context: false } : attached.length > 0
          ? { mode: "attachments", attachment_count: attached.length,
              matched_passages: attachmentSelection?.matched ?? 0,
              excluded_background_passages: attachmentSelection?.excluded ?? 0 }
          : { mode: "workspace" },
        included: compiled.included.map((item) => ({
          content_hash: item.contentHash,
          kind: item.kind,
          label: item.label,
          tokens: item.tokens,
          transformation: item.transformation,
          ...(item.source ? { source: item.source } : {}),
          ...(item.path ? { path: item.path } : {}),
        })),
        excluded: compiled.excluded,
        total_tokens: compiled.totalTokens,
        budget_tokens: compiled.budgetTokens,

        window_tokens: budget.window,

        window_basis: windowBasis,
        preamble_tokens_estimate: budget.preamble,
        preamble_basis: preambleEstimate.basis,
        reserve_tokens: budget.reserve,
        over_budget_by: Math.max(0, compiled.totalTokens - compiled.budgetTokens),
        compiled_at: compiled.compiledAt,
      });
      const change = manifestDiff(this.lastManifest, compiled);
      this.lastManifest = compiled;

      this.appendEventBestEffort("context_change", runId, {
        ...tokenCoverage,
        entered: change.entered,
        left: change.left,
        retreated: change.retreated,
        unchanged_count: change.unchangedCount,
        tokens_before: change.tokensBefore,
        tokens_after: change.tokensAfter,
      });
      if (chosen) {
        const identity = frozenProvider
          ? safeProviderIdentity(chosen.provider, this.config.providers.flatMap(p => p.apiKey ? [p.apiKey] : []).concat(frozenProvider.apiKey ?? []))
          : chosen.provider;

        const { passedOver, trial: tried } = chosen as { passedOver?: ModelClass[]; trial?: boolean };
        const trial = tried === true;
        routedTo = {
          provider: identity, model: chosen.model, local: answersHere, because: chosen.because,
          ...(passedOver?.length ? { passedOver } : {}),
          ...(trial ? { trial: true } : {}),
        };
        this.appendEventBestEffort("model_selected", runId, {
          provider: identity,
          model: chosen.model,
          because: chosen.because,
          estimated_cost: chosen.cost,
          ...(trial ? { trial: true } : {}),
        });
      }

      const narrates = !comparison && !frozenProvider && !runConfiguration?.agent && !modelConnection && needsCallRescue(chosen?.model ?? null, new Set((await this.narrationSeen()).keys()));
      const specialist = narrates ? await this.promotedSpecialist() : null;

      const capped = options.costLimit ?? this.document.problem.budget?.cost ?? 0;
      if (stopper.signal.aborted) throw new Error("Stopped before sending a model request.");

      const standing = goalForModel(await currentGoal(join(this.cwd, ".imbra-gateway")).catch(() => null));

      const posture = runConfiguration?.agent || options.teamExecution ? "" : RESEARCH_POSTURE;

      const systemInstructions = [standing, posture, workingFolderNote, profileText, evidencePolicy, imageTools.length && !toolless ? IMAGE_FOLLOWUP_INSTRUCTIONS : ""].filter(Boolean).join("\n\n");
      const earlierTurns = carried && carried.runIds.length > 0 && !runConfiguration?.agent
        ? [createReadEarlierTurnTool({ runIds: carried.runIds, events: (id) => this.eventLog.eventsForSubjects([id]) })]
        : [];

      const workspaceTools = runConfiguration?.agent ? [] : createWorkspaceTools(this.workspaceToolHost(), { mustStayLocal });
      const hostTools = [...imageTools, ...earlierTurns, ...workspaceTools];

      const toolServers = await managedToolServers(this.connections.store, Object.keys(this.config.mcpServers ?? {}))
        .catch((): Awaited<ReturnType<typeof managedToolServers>> => ({}));
      if (options.teamExecution?.mode !== undefined && options.teamExecution.mode !== "single" && (toolless || frozenTools === false || modelConnection?.snapshot.capabilities?.tools === false)) throw new Error("The selected coordinator must support tools for specialist delegation.");
      if (options.teamExecution?.mode === "heterogeneous") {
        const primary = `${chosen?.provider ?? frozenProvider?.id ?? this.config.defaultProvider}:${chosen?.model ?? frozenProvider?.defaultModel ?? this.config.providers.find(p => p.id === this.config.defaultProvider)?.defaultModel}`;
        if (new Set([primary, ...Object.values(options.teamExecution.bindings ?? {}).map(b => `${b.provider}:${b.model}`)]).size < 2) throw new Error("Heterogeneous mode requires at least two distinct provider/model bindings.");
      }
      built = await this.sessionBuilder({
        cwd: this.cwd,

        ...(options.teamExecution ? { tokenBudget: options.teamExecution.token_budget, specialistDelegation: options.teamExecution.mode !== "single", specialistRoles: ["coder", "tester", "reviewer"], specialistBindings: options.teamExecution.bindings, maxSteps: 80, workingContextTokens: 32768 } : {}),
        ...(options.projectRepository ? { projectRepository: options.projectRepository } : {}),
        ...(options.executionEnvironment ? { executionEnvironment: options.executionEnvironment, executionInputs: [...stagedPaths.values()], executionAllowedEffects: this.document.problem.authority.allowed_effects } : {}),
        ...(Object.keys(toolServers).length ? { mcpServers: toolServers } : {}),
        ...(systemInstructions ? { systemPromptSuffix: systemInstructions } : {}),
        ...(hostTools.length ? { hostTools } : {}),
        ...(!runConfiguration?.agent ? { knowledgeWrites: pendingWrites } : {}),
        ...(runConfiguration ? { runConfiguration } : {}),
        ...(modelConnection ? { modelConnection } : {}),
        ...(frozenProvider ? { frozenProvider } : {}),
        ...(frozenTools !== undefined ? { frozenTools } : {}),
        ...(mustStayLocal ? { mustStayLocal: true } : {}),

        ...(options.knowledge === "none" ? { knowledgeSearch: false } : {}),
        ...(toolless ? { noTools: true } : {}),
        ...(persona ? { persona: persona.name } : {}),
        ...(chosen ? { provider: chosen.provider, model: chosen.model } : {}),
        ...(vouchedWindow !== undefined ? { contextWindow: vouchedWindow } : {}),
        ...(specialist ? { askSpecialist: specialist } : {}),
        ...(capped > 0 ? { costBudget: { limit: capped, currency: COST_CURRENCY } } : {}),
        approve: this.clockHeldWhileAsking(deadline, options.control?.gate, this.approve(runId)),
      });

      for (const failure of built.mcpFailures ?? []) {
        const managed = toolServers[failure.name];
        let said = failure.error.slice(0, 300);
        for (const value of Object.values(managed?.env ?? {})) if (value.length >= 4) said = said.split(value).join("[redacted]");
        if (/\bENOENT\b/.test(failure.error)) said = `its command${managed ? ` ${managed.command}` : ""} was not found on this machine`;
        const where = managed ? "Change it or turn it off in Resources, under Tool servers." : "It is declared in the configuration file, under mcpServers.";
        this.appendEventBestEffort("tools.unavailable", runId, { server: failure.name, summary: `The tool server ${failure.name} did not start, so its tools are not in this run: ${said}. ${where}` });
      }

      if (!chosen && typeof built.model === "string") {
        runningOn = built.model;
        this.appendEventBestEffort("model_selected", runId, {
          provider: built.provider?.id ?? "(unknown)",
          model: built.model,

          because: routed && "declined" in routed
            ? `the configured default, because the "${route}" route had no opinion`
            : "the configured default, with nothing asked for and nothing routed",
        });
      }

      outcome = await built.session.run(
        given,
        (ev) => {
          if (ev.type === "assistant_text") chunks.push(ev.text);

          if (ev.type === "step" && chunks.length > 0 && !chunks[chunks.length - 1]!.endsWith("\n")) chunks.push("\n\n");
          if (ev.type === "tool_call") workedTo = chunks.join("").length;
          onEvent(ev);
        },
        stopper.signal,
        sessionControl,
      );

      if (ranOutAfter > 0) outcome = outOfTime(ranOutAfter);
      this.noteProviderOutcome(chosen?.provider ?? frozenProvider?.id, outcome, chosen?.model ?? frozenProvider?.defaultModel);
      finalText = chunks.join("");

      let previousCheckpoint = "";
      let previousToolCount = -1;
      while (!comparison && !options.teamExecution && !runConfiguration?.agent && (outcome.terminal === "done" || outcome.terminal === "step_limit") && !stopper.signal.aborted) {
        const toolResults = seen.filter(event => event.type === "tool_result");
        const performedWork = toolResults.some(event => event.type === "tool_result" && event.isError !== true && ["bash", "python", "write", "edit", "delegate_to_agent"].includes(event.name));

        const nextBatch = outcome.terminal === "step_limit" && wall > 0 && asksForAResult(researchTarget)
          && toolResults.slice(Math.max(0, previousToolCount)).some(event => event.type === "tool_result" && event.isError !== true);
        const continuation = outcome.terminal === "step_limit"
          ? nextBatch ? "The internal step batch ended while work was in progress; the original research time allowance remains. Continue the original objective from the existing files and observations. Verify and correct the current candidate, finish the review, and preserve findings and gaps. Do not restart the analysis or treat the checkpoint as completion." : null
          : researchContinuation(researchTarget, finalText, performedWork);
        if (!continuation) break;
        if (finalText === previousCheckpoint && toolResults.length === previousToolCount) {
          outcome = { terminal: "error", message: "Research is unresolved: the selected model repeated the same checkpoint without new tool evidence. Progress is retained; change the approach or model to resume." };
          break;
        }
        previousCheckpoint = finalText; previousToolCount = toolResults.length;
        researchAttempts++;
        await this.appendEvent("goal.progress", runId, { status: "active", attempt: researchAttempts,
          summary: `Objective remains unresolved. Continuing research attempt ${researchAttempts}.`, checkpoint: finalText.slice(-4000), next_action: "Continue the unresolved objective; examine a new approach or verify the current candidate." });
        chunks.length = 0; workedTo = 0;
        outcome = await built.session.run(continuation, ev => {
          if (ev.type === "assistant_text") chunks.push(ev.text);
          if (ev.type === "step" && chunks.length > 0 && !chunks[chunks.length - 1]!.endsWith("\n")) chunks.push("\n\n");
          if (ev.type === "tool_call") workedTo = chunks.join("").length;
          onEvent(ev);
        }, stopper.signal, sessionControl);
        if (ranOutAfter > 0) outcome = outOfTime(ranOutAfter);
        finalText = chunks.join("");
      }

      const declinedObjective =
        !comparison && !options.teamExecution && !runConfiguration?.agent && outcome.terminal === "done" && !stopper.signal.aborted
          ? wantsPlanCorrection(objective, finalText)
          : null;
      if (declinedObjective) {
        const firstReply = finalText;
        if (declinedObjective.kind === "not_an_answer" || declinedObjective.kind === "echoed_note") correctedAs = declinedObjective.kind;

        narrationFrom = seen.length;
        await this.appendEvent("reply.corrected", runId, {
          because: declinedObjective.because,
          kind: declinedObjective.kind,
          ...(declinedObjective.missing ? { missing: declinedObjective.missing } : {}),
          summary: declinedObjective.kind === "not_an_answer"
            ? "The first reply was a tool call written as text, not an answer, so the model was asked again."
            : declinedObjective.kind === "echoed_note"
              ? "The first reply was a note from a stored passage, not an answer, so the model was asked again."
            : declinedObjective.kind === "incomplete_plan"
              ? `The first plan lacked ${(declinedObjective.missing ?? []).map((key) => INVARIANTS[key]).join(" and ")}, so the model was asked to add it.`
              : "The first reply declined the objective instead of planning it, so the model was asked again for a research plan.",
          first_reply: firstReply.slice(0, 2_000),
        });
        chunks.length = 0;
        workedTo = 0;
        outcome = await built.session.run(
          declinedObjective.instruction,
          (ev) => {
            if (ev.type === "assistant_text") chunks.push(ev.text);

            if (ev.type === "step" && chunks.length > 0 && !chunks[chunks.length - 1]!.endsWith("\n")) chunks.push("\n\n");
            if (ev.type === "tool_call") workedTo = chunks.join("").length;
            onEvent(ev);
          },
          stopper.signal,
          sessionControl,
        );
        if (ranOutAfter > 0) outcome = outOfTime(ranOutAfter);

        if (chunks.join("").trim() === "") chunks.push(firstReply);
        finalText = chunks.join("");
      }

      const figures =
        !comparison && !options.teamExecution && !runConfiguration?.agent && outcome.terminal === "done" && !stopper.signal.aborted && !declinedObjective &&
        seen.some((ev) => ev.type === "tool_result")
          ? unfoundFigures(finalText, [given, ...seen.flatMap((ev) => (ev.type === "tool_result" ? [ev.output] : []))]).slice(0, 8)
          : [];
      if (figures.length > 0) {
        const firstReply = finalText;
        narrationFrom = seen.length;
        await this.appendEvent("reply.corrected", runId, {
          because: `figures nothing in the run held: ${figures.join(", ")}`,
          kind: "unfound_figures",
          figures,
          summary: `The first reply stated ${figures.join(", ")}, which nothing it read or computed held, so the model was asked to check ${figures.length === 1 ? "it" : "them"}.`,
          first_reply: firstReply.slice(0, 2_000),
        });
        chunks.length = 0;
        workedTo = 0;
        outcome = await built.session.run(
          figuresCorrection(figures),
          (ev) => {
            if (ev.type === "assistant_text") chunks.push(ev.text);
            if (ev.type === "step" && chunks.length > 0 && !chunks[chunks.length - 1]!.endsWith("\n")) chunks.push("\n\n");
            if (ev.type === "tool_call") workedTo = chunks.join("").length;
            onEvent(ev);
          },
          stopper.signal,
          sessionControl,
        );
        if (ranOutAfter > 0) outcome = outOfTime(ranOutAfter);
        if (chunks.join("").trim() === "") chunks.push(firstReply);
        finalText = chunks.join("");
      }
      if (!built.primaryWork && options.projectRepository && options.teamExecution?.mode === "single" && built.execution) {
        const base = await options.projectRepository.snapshot(), delta = await built.execution.snapshot(base.manifest);
        if (delta.changes.length) {
          const receipt = outcome.terminal === "done" && !stopper.signal.aborted
            ? await options.projectRepository.integrate(base.manifest, delta, runId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64), base.manifest, stopper.signal)
            : await options.projectRepository.retain(base.manifest, delta, runId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64));
          this.appendEventBestEffort("project.integrated", runId, { project_id: options.teamExecution.project_id, ...receipt });
        }
      }
    } catch (e) {

      outcome = ranOutAfter > 0
        ? outOfTime(ranOutAfter)
        : stopped
          ? {
              terminal: "aborted",
              message: "Stopped before it finished. What it had already done is kept.",
            }
          : { terminal: "error", message: comparison ? "This model could not complete its response. Check the selected connection and retry." : (e as Error).message };

      if (ranOutAfter === 0 && (!comparison || !stopped)) {
        await this.appendEvent("error", runId, {
          type: "error",
          message: comparison ? outcome.message : (e as Error).message,
          name: comparison ? "ModelResponseError" : (e as Error).name,
        });
      }
    } finally {
      if (built?.primaryWork) {
        try {
          const receipt = await built.primaryWork.finalize(outcome);
          this.appendEventBestEffort("project.coding_result", runId, { project_id: options.teamExecution?.project_id, ...receipt });
          chunks.push(`\n\n${receipt.status === "checked" ? "Code changes recorded with passing checks" : receipt.status === "partial" ? "Work remains incomplete; workspace retained" : "No code change recorded"}. ${receipt.summary}`);
        } catch (error) {
          outcome = { terminal: "error", message: `Could not finalize project work: ${(error as Error).message}` };
          chunks.push(`\n\n${outcome.message}`);
        }
      }
      finalText = chunks.join("");
      deadline?.clear();
      unclock();
      this.stopping.delete(runId);
      if (built) closeMcp(built.mcpClients);
      await Promise.allSettled(produced);
      await built?.dispose?.().catch(() => this.appendEventBestEffort("execution.cleanup_failed", runId, { summary: "The remote execution environment could not be cleaned up. Check the executor service." }));

      const left = options.control?.inbox?.close() ?? [];
      if (left.length > 0) {
        await this.appendEvent("steer_undelivered", runId, { type: "steer_undelivered", messages: left.map((m) => ({ id: m.id, text: m.text })) })
          .catch(() => undefined);
      }
    }

    if (!planCaptured) {
      this.document.program = this.emptyProgram(`program-${runId}`, problemId);
    }

    if (sourceBrief && sourceBriefRef) {
      await this.appendEvent("evidence.brief", runId, {
        summary: `Evidence · ${sourceBrief.sources.length} sources · ${sourceBrief.calculations.length} calculations · ${sourceBrief.facts.filter(f => f.attention).length} source-reported concerns`,
        brief: sourceBrief, phase: "completion", artifact_labels: { [sourceBriefRef.artifact_id]: "Source evidence and calculations.json" },
      }, [sourceBriefRef]);
    }
    const files = (await Promise.all(produced)).filter((kept): kept is { ref: ArtifactRef; label: string } => kept !== null);
    if (outcome.terminal === "empty" && files.length) {
      const names = [...new Set(files.map(file => file.label))];
      finalText += `\n\nSaved ${names.join(", ")}. The model ended without a closing message.`;
    }
    let output: ArtifactRef | null = null;
    if (finalText.trim()) {
      const stored = await this.artifactSink.put(
        { tool: "session", basis: "claimed", callDigest: hashArtifact(objective), isError: outcome.terminal !== "done" },
        Buffer.from(finalText, "utf8"),
      );
      output = buildArtifactRef({
        artifact_id: stored.id,
        schema_id: TEXT_RESULT_SCHEMA,
        schema_version: "1.0.0",
        content_sha256: stored.id,
        media_type: "text/plain",
        revision: 1,
        size_bytes: stored.bytes,
      });
      this.document.artifacts.push(output);
      const refsDirectory = join(this.seismicDir, "refs"); await mkdir(refsDirectory, { recursive: true });
      const refFile = join(refsDirectory, output.artifact_id + ".json");
      await writeFile(refFile + ".tmp", JSON.stringify(output)); await rename(refFile + ".tmp", refFile);

      await this.appendEvent("assistant.completed", runId, {
        text: finalText.slice(0, 200_000) + (finalText.length > 200_000 ? "\n[Open the complete response file for the remaining text.]" : ""),

        ...(workedTo > 0 && finalText.slice(workedTo).trim() !== "" && workedTo < 200_000 ? { worked_to: workedTo } : {}),
        artifact_labels: { [output.artifact_id]: "Complete response.txt", ...Object.fromEntries(files.map((kept) => [kept.ref.artifact_id, kept.label])) },
      }, [output, ...files.map((kept) => kept.ref)]);
    }

    const narratedHere = [...new Set(seen.slice(narrationFrom).flatMap((e) => (e.type === "narrated_call_seen" && !e.recovered ? [e.name] : [])))];
    const notes = narratedHere.length > 0
      ? [
          `The model described a call to ${narratedHere.join(", ")} instead of making one, so no tool ran ` +
            `and the answer above is that description. This model is marked in the picker.`,
        ]

      : outcome.terminal === "done" && isNotAnAnswer(finalText)
        ? ["The reply is a tool call written as text, to a tool that does not exist here. Nothing ran, and there is no answer above."]
        : [];
    if (researchAttempts > 0 && !requestsProof(researchTarget)) {
      await this.appendEvent("goal.progress", runId, { status: outcome.terminal === "done" ? "response_ready" : "unresolved",
        summary: outcome.terminal === "done" ? "Research response ready. Inspect the recorded work and checks; execution alone does not establish scientific validity." : `Objective remains unresolved. ${outcome.message ?? "The run stopped before verification."}` });
    }
    if (requestsProof(researchTarget)) {
      const summary = "The proof objective remains unverified. A completed model response, prior notes or numerical checks do not establish a proof or disproof; independent verification of the full argument is still required.";
      notes.push(summary);
      await this.appendEvent("goal.progress", runId, { status: outcome.terminal === "done" ? "needs_review" : "unresolved", summary });
    }
    const reviewNote = attached.length > 0 ? scientificEvidenceReview(`${objective}\n${finalText}`) : null;
    const sourceReview = sourceBrief ? reviewEvidenceAnswer(finalText, sourceBrief) : [];
    if (reviewNote || sourceReview.length) {
      const summary = [...sourceReview, ...(reviewNote ? [reviewNote] : [])].join("\n\n");
      notes.push(summary);
      await this.appendEvent("evidence.review", runId, { summary, status: "unreviewed", execution_status: outcome.terminal,
        checks: sourceReview, scope: "Source reference resolution and explicit comparison wording only; scientific validity remains unreviewed." });
    }
    this.document.result = resultFor({
      problemId,
      runId,
      outcome,
      pieces: this.pieceAssessments(),
      output,
      hasProducedFiles: files.length > 0,
      evidence: [],
      ...(notes.length > 0 ? { notes } : {}),
    });
    this.document.execution.status = outcome.terminal;

    for (const work of this.document.execution.work) {
      if (work.status === "pending" || work.status === "running") {
        work.status = outcome.terminal === "error" ? "failed" : "unchecked";
        work.progress = 1;
      }
    }

    const observedInput = seen.reduce((total, ev) => {
      const usage = (ev as { usage?: { inputTokens?: unknown } }).usage;
      const value = usage?.inputTokens;
      return typeof value === "number" && value > 0 ? Math.max(total, value) : total;
    }, 0);
    if (observedInput > 0) {

      const tokensIn = (text: string): number => Math.ceil(text.length / 4);
      const message = tokensIn(objective);
      const preamble = built?.session.preamble;
      const system = preamble ? tokensIn(preamble.systemPrompt) : 0;
      const tools = preamble && (!runConfiguration || preamble.toolCount > 0) ? tokensIn(preamble.toolSchemas) : 0;
      if (preamble) this.lastPreamble = { system, tools, at: nowIso() };
      const named = message + system + tools;
      const rest = Math.max(0, observedInput - named);

      const parts = [`${message} your message`];
      if (system > 0) parts.push(`${system} the instructions it runs under`);
      if (tools > 0) parts.push(`${tools} the ${preamble?.toolCount ?? 0} tools it was offered`);
      if (rest > 0) parts.push(`${rest} not itemised`);

      this.appendEventBestEffort("context_accounted", runId, {
        summary: runConfiguration
          ? `Provider reported ${observedInput} input tokens. Approximate character-based components: ${parts.join(", ")}. Component estimates are not an exact decomposition of provider usage; selected instructions are included once in the system component.`
          : `The model was given ${observedInput} tokens: ${parts.join(", ")}.`,
        ...(runConfiguration ? { component_token_basis: "character_estimate_4_chars_per_token", observed_input_token_basis: "provider_usage",
          system_includes_selected_instructions: true, estimate_difference_from_observed: named - observedInput } : {}),
        observed_input_tokens: observedInput,
        message_tokens: message,
        system_prompt_tokens: system,
        tool_schema_tokens: tools,
        tool_count: preamble?.toolCount ?? 0,
        itemised_tokens: named,
        unitemised_tokens: rest,
      });
    }

    if (built) {
      await this.recordLearningSignals(
        seen,
        objective,
        { modelClass: built.modelClass, model: built.model },
        runId,
        previousObjective,
        {
          asked: {

            ...(options.addressed !== undefined
              ? { model: options.addressed }
              : modelConnection ? { model: modelConnection.snapshot.model ?? modelConnection.snapshot.label } : {}),
            ...(options.route !== undefined ? { route: options.route } : {}),
            mustStayLocal: options.mustStayLocal === true,
            agent: runConfiguration?.agent !== undefined,
            skills: runConfiguration?.skills.length ?? 0,
            comparison,
            attachments: routerRequest.attachments,
          },

          chose: {
            ...(routedTo ?? {
              provider: built.provider.id,
              local: this.isLocal(built.provider.id),
              because: "the configured default, with nothing asked for and nothing routed",
            }),
            model: built.model,

            modelClass: this.classNow(routedTo?.provider ?? built.provider.id, built.model) ?? built.modelClass,
          },
          did: {
            status: this.document.result.status,
            artifacts: this.document.result.output ? 1 : 0,
            replyChars: seen.reduce((total, event) => total + (event.type === "assistant_text" ? event.text.length : 0), 0),
            ms: Date.now() - startedAt,
            ...(correctedAs ? { corrected: correctedAs } : {}),

            ...((): { failure?: string } => {
              if (this.document.result.status !== "failed") return {};
              const failed = [...seen].reverse().find((event) => event.type === "error");
              return failed?.type === "error" ? { failure: failed.message.slice(0, 500) } : {};
            })(),
          },
        },
        conversation?.runIds ?? [],
        options.typed ?? null,
      );

      await appendTiming(this.timingPath, {
        model: built.model,
        ms: Date.now() - startedAt,
        at: new Date().toISOString(),
        ok: this.document.result.status !== "failed",
      }).catch(() => undefined);
    }

    if (!comparison && !runConfiguration?.agent) await this.rememberFrom(seen, runId, objective).catch(async (error: unknown) => {
      await this.appendEvent("knowledge.remember_failed", runId, {
        run_id: runId,
        error: error instanceof Error ? error.message : String(error),
      }).catch(() => undefined);
    });
    if (!comparison && !runConfiguration?.agent && built) await this.applyContributions(pendingWrites, runId, built, outcome).catch(async (error: unknown) => {
      await this.appendEvent("knowledge.contribute_failed", runId, {
        run_id: runId,
        error: error instanceof Error ? error.message : String(error),
      }).catch(() => undefined);
    });

    await appendSubstitutions(this.substitutionPath, substitutionsIn(seen, new Date().toISOString())).catch(
      () => undefined,
    );

    this.standing.delete(runId);
    this.executionByRun.delete(runId);

    for (const envelope of this.document.approvals.filter((a) => strandedBy(a, runId))) {
      const resolver = this.pendingApprovals.get(envelope.approval_id);
      this.pendingApprovals.delete(envelope.approval_id);

      if (resolver) resolver.expire("run_ended");
      else await this.appendEvent("approval_expired", envelope.approval_id, {
        approval_id: envelope.approval_id,
        summary: "The run it was asked for ended; nothing was authorised.",
      });
    }
    this.document.approvals = this.document.approvals.filter((a) => !strandedBy(a, runId));

    await this.appendEvent("run.finished", runId, {
      terminal: outcome.terminal,
      status: this.document.result.status,
      limitations: this.document.result.limitations,

      ...(outcome.message ? { message: outcome.message } : {}),
    });
    return { outcome, output };
  }
}
