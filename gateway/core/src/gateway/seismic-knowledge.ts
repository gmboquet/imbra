import { knowledgeEvidence } from "../knowledge-evidence.js";
import { join } from "node:path";
import { observeWithMixle, type MixleObservationResult } from "../agent/mixle-substrate.js";
import type { SeismicRecord } from "./seismic-analysis.js";

export function seismicObservations(record: SeismicRecord): Record<string, unknown> {
  const input = record.input, inputId = "seis-input-" + input.sha256;
  const sources: Record<string, unknown>[] = [{ id: inputId, kind: "record",
    text: `Seismic volume ${input.sha256}: ${input.shape?.join(" × ") ?? input.format}.`,
    payload: { sha256: input.sha256, bytes: input.bytes, format: input.format, shape: input.shape, dtype: input.dtype },
    provenance: { source: "sha256:" + input.sha256, uncertainty: { basis: "decoded", limits: "Array encoding was inspected. Axis meaning, units, sampling geometry and acquisition error are not established." } } }];
  const observations: Record<string, unknown>[] = [];
  if (input.shape) observations.push({ id: inputId + "-shape", source_id: inputId, tier: "executable",
    claim: `Volume ${input.sha256} has stored array dimensions ${input.shape.join(" × ")}, with physical axis meanings unspecified.`,
    produced_by: { tool: "NPY byte and dimension inspection", input_sha256: input.sha256 } });
  for (const [kind, task] of Object.entries(record.tasks)) {
    if (task.status !== "done" || !task.downloads) continue;
    const taskId = "seis-task-" + task.id;
    const outputIds: string[] = [];
    for (const file of task.downloads) {
      const id = "seis-output-" + file.sha256; outputIds.push(id);
      if (!sources.some(source => source.id === id)) sources.push({ id, kind: "artifact",
        text: `SeisCoDE output ${file.sha256} (${file.mediaType}, ${file.bytes} bytes).`,
        payload: { ref: "mixle-artifact://seismic-" + file.sha256, sha256: file.sha256, bytes: file.bytes, media_type: file.mediaType },
        provenance: { source: "sha256:" + file.sha256, uncertainty: { basis: "model_assertion", calibrated: false, limits: "Preserved model output. A matching content hash establishes byte identity, not geological accuracy." } } });
    }
    sources.push({ id: taskId, kind: "record", text: `SeisCoDE ${kind} inference ${task.id} for ${input.name}.`,
      links: [inputId, ...outputIds],
      payload: { task_id: task.id, model: "SeisCoDE", endpoint: record.endpoint, input_sha256: input.sha256,
        parameters: record.parameters, shape: task.shape, array_stats: task.arrayStats, class_shares: task.classShares },
      provenance: { source: "seiscode-task:" + task.id, uncertainty: { basis: "model_assertion", calibrated: false,
        limits: "Inference is an observation by a model. Checkpoint version, field calibration and independent labels are unavailable." } } });
    const produced_by = { model: "SeisCoDE", task_id: task.id, input_sha256: input.sha256 };
    observations.push({ id: taskId + "-interpretation", source_id: taskId, tier: "model_assertion", produced_by,
      claim: kind === "fault"
        ? `The positive regions in SeisCoDE fault mask from task ${task.id} represent faults in ${input.name} (volume ${input.sha256}).`
        : `The SeisCoDE stratigraphic labels from task ${task.id} describe the geological classes of ${input.name} (volume ${input.sha256}).` });
    observations.push({ id: taskId + "-arrays", source_id: taskId, tier: "executable",
      produced_by: { tool: "Downloaded NPY byte inspection", input_sha256: input.sha256 },
      claim: `Inspected ${kind} output arrays for SeisCoDE task ${task.id}: ${JSON.stringify(task.arrayStats ?? {})}. These are properties of the model output, not an accuracy measurement.` });
  }
  return { operation: "observe", sources, observations };
}

export async function recordSeismicKnowledge(knowledgeRoot: string, record: SeismicRecord, signal: AbortSignal): Promise<{ result: MixleObservationResult; context: string }> {
  const result = await observeWithMixle(join(knowledgeRoot, "mixle-substrate"), seismicObservations(record), signal);
  const selected = result.bundle.items?.filter(item => result.changed_ids.includes(item.id)) ?? [];
  return { result, context: "Local observations for these tasks. Interpretations remain probabilistic; repeated retrieval is not new evidence.\n"
    + selected.map(item => `[${item.id}] ${item.text_surface}${knowledgeEvidence(item)}`).join("\n\n") };
}
