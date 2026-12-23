#!/usr/bin/env node
/**
 * Generate deterministic, synthetic wire examples for the browser tests.
 * This module has no live gateway, data file or model dependencies.
 * Run with --check to compare the checked-in examples without writing.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const version = "1.0.0";
const at = (seconds) => new Date(Date.UTC(2030, 0, 1, 0, 0, seconds)).toISOString();
const native = {
  protocol: "imbra.execution/1", profile: "native", revision: hash("synthetic native profile"), approval: "manual",
};
const pictureModel = "synthetic-plotter";
const report = {
  path: "synthetic/reports/column-a.md",
  output: "     1\t# Synthetic column A\n     2\tTwo sand beds are separated by a 3 m clay interval.",
  name: "read",
};

function instrument(path, type, fields, limit) {
  const header = Object.entries(fields).map(([key, value]) => `  ${key}: ${value}`).join("\n");
  return {
    path: `synthetic/${path}`, name: "read_instrument",
    output: `synthetic/${path} — ${type}\n\nSynthetic header:\n${header}\n\n${limit}`,
  };
}

const line = instrument("survey-a.sgy", "SEG-Y (seismic)", {
  line: "SYN-A", samples_per_trace: 512, sample_interval_us: 500, record_length_ms: 256, sample_bytes: 4,
}, "Only the trace layout is defined.");
const raster = instrument("grid-a.tif", "GeoTIFF (raster)", {
  width: 32, height: 16, bands: 1, pixel_size_x: 3, pixel_size_y: 3,
  origin_x: 50, origin_y: 150, extent_x: 96, extent_y: 48, crs: "Synthetic local grid in metres",
}, "Only the raster footprint is defined.");
const sonar = instrument("channel-a.xtf", "XTF (sonar)", {
  sonar: "Synthetic sonar", sonar_channels: 4, bathymetry_channels: 0, navigation_units: "metres",
}, "No sonar samples are included.");
const radar = instrument("tile-a.nitf", "NITF 02.10 (raster)", {
  version: "NITF02.10", images: 1, rows: 32, columns: 64, category: "SAR", bits_per_pixel: 16,
  sensor: "Synthetic radar", bands: 2, band_meanings: "I, Q",
}, "No radar pixels are included.");
const forecast = instrument("forecast-a.grib2", "GRIB2 (gridded)", {
  edition: 2, discipline: "meteorological", centre: "Synthetic forecast lab",
  reference_time: at(0), data_kind: "forecast", parameter: "temperature", units: "K",
  rows: 8, columns: 16, spacing_degrees: 0.5,
}, "No forecast values are included.");

// Each group of tool calls is one model step. Two groups exercise a retry.
const cases = {
  "document-answer": {
    objective: "What separates the two sand beds in column A?", groups: [[report]],
    answer: "The synthetic report shows a 3 m clay interval.",
  },
  "evidence-required": {
    objective: "Summarise the column, with evidence?", evidence: true, groups: [[report]],
    answer: "Two sand beds enclose 3 m of clay (synthetic/reports/column-a.md, line 2).",
  },
  "failed-then-retried": {
    objective: "Read the synthetic survey.", groups: [
      [{ name: "read_instrument", path: "synthetic/missing.sgy", output: "ENOENT: synthetic/missing.sgy", failed: true }],
      [line],
    ],
    answer: "The initial path failed. The second file has 512 samples per trace.",
  },
  "seismic-survey": {
    objective: "How is the synthetic seismic line sampled?", groups: [[line]],
    answer: "The SEG-Y header specifies 512 samples at 500 µs intervals.",
  },
  "sonar-and-radar": {
    objective: "Compare the synthetic sonar and radar headers.", groups: [[sonar, radar]],
    answer: "The sonar header describes four channels. The radar tile has two bands.",
  },
  "raster-footprint": {
    objective: "What is the synthetic elevation raster footprint?", groups: [[raster]],
    answer: "The footprint spans 96 by 48 m on a local grid.",
  },
  "weather-grid": {
    objective: "What is the synthetic forecast grid?", groups: [[forecast]],
    answer: "The GRIB2 header specifies 8 rows and 16 columns at half-degree spacing.",
  },
  "no-evidence": {
    objective: "What is the pressure in the synthetic chamber?",
    answer: "No pressure readings are available for this chamber.",
  },
  "cheap-route": { route: "cheap", local: true, answer: "Summary from the lowest cost model." },
  "fast-route-untimed": { route: "fast", local: true, answer: "Summary from the fallback model." },
  "local-only-local-model": { localOnly: true, local: true, answer: "The local model summarised the note." },
  "local-only-refused": { localOnly: true, error: "No local model is available for this request." },
  "named-model": { model: "beta", answer: "Summary from the selected model." },
  "time-limit-stops-run": { seconds: 1, timeout: 'Time limit reached. Extend the request as in "within 10 minutes".' },
  "unknown-route": { route: "turbo", invalid: 'unknown routing mode "turbo"' },
  "invalid-time-limit": { seconds: 0, invalid: "wall_seconds must be a positive integer." },
  "picture-by-words": {
    picture: true, objective: "Generate a picture of an imaginary fold.", answer: "Generated a synthetic fold diagram.",
  },
  "picture-model": {
    picture: true, model: pictureModel, objective: "A synthetic cross section", answer: "Generated a cross section.",
  },
};

function buildScenario(scenario, spec) {
  const objective = spec.objective ?? "Summarise the synthetic note.";
  const tag = spec.route ?? spec.model;
  const client = spec.invalid ? (spec.route ? null : undefined) : {
    message: tag ? `@${tag} ${objective}` : objective,
    ...(spec.localOnly && { chosen: "local-only" }),
    ...(spec.seconds && { parameters: { wallSeconds: spec.seconds } }),
  };
  const payload = {
    objective,
    ...(spec.route && { route: spec.route }),
    ...(spec.model && { model: spec.model }),
    ...(spec.model && spec.picture && { model_operation: "image_generation" }),
    ...(spec.localOnly && { must_stay_local: true }),
    ...(spec.seconds !== undefined && { wall_seconds: spec.seconds }),
    acceptance: { confidence_target: 0.9, requires_evidence: spec.evidence ?? false },
    execution_environment: native,
  };
  const model = spec.picture ? pictureModel : spec.local ? "local-small" : spec.model ?? "alpha";
  const provider = spec.picture ? "local" : spec.local ? "local-provider" : `${model}-provider`;
  const execution = spec.invalid ? "idle" : spec.error ? "error" : spec.timeout ? "budget_exhausted" : "done";
  const status = spec.invalid ? "insufficient" : spec.error ? "failed" : spec.timeout ? "budget_exhausted" : "satisfied";
  const reason = spec.error ?? spec.timeout;
  const limitations = spec.invalid ? ["No problem submitted"] : reason ? [reason] : [];
  const runID = spec.invalid ? "run-none" : `run-${scenario}`;
  const problemID = spec.invalid ? "problem-none" : `problem-${scenario}`;
  const events = [];
  const emit = (event_type, payload, artifacts = []) => {
    const sequence = events.length;
    events.push({
      schema_version: version, event_id: `event-${scenario}-${sequence}`, stream_id: "daemon", sequence, event_type,
      subject_id: runID, subject_revision: sequence + 1, occurred_at: at(sequence), payload, artifacts,
      causation_id: `command-${scenario}`, correlation_id: null, extensions: {},
    });
  };
  const usage = () => emit("usage", { type: "usage", usage: {} });
  let output = null;
  if (!spec.invalid) {
    emit("problem.submitted", {
      execution_environment: { ...native, kind: "native", label: "Native sandbox" },
      idempotency_key: `problem.submit:${scenario}`, objective, persona: null, problem_id: problemID,
    });
    if (spec.error) {
      emit("error", { message: spec.error, name: "LocalityRefused", type: "error" });
    } else {
      if (spec.route === "fast") emit("routing.declined", { because: "No timings available. Using cost.", route: "fast" });
      if (!spec.picture) {
        const tokens = Math.ceil(objective.length / 4);
        const item = { kind: "instruction", label: "your message", tokens, transformation: "passed whole" };
        emit("context_manifest", {
          budget_tokens: 8192, compiled_at: at(events.length), conversation_run_ids: [], excluded: [],
          included: [{ ...item, content_hash: hash(objective) }], over_budget_by: 0, preamble_basis: "default",
          preamble_tokens_estimate: 1024, receiving_model: model, reserve_tokens: 1024,
          retrieval_scope: { mode: "workspace" }, total_tokens: tokens, window_basis: "class", window_tokens: 10240,
        });
        emit("context_change", {
          entered: [{ ...item, contentHash: hash(objective) }], left: [], retreated: [],
          tokens_after: tokens, tokens_before: 0, unchanged_count: 0,
        });
      }
      const because = spec.model ? "selected by name" : spec.local ? "available locally at no cost"
        : spec.picture ? "the request asks for a picture" : "the configured default";
      emit("model_selected", { because, model, provider, ...(spec.local && { estimated_cost: 0 }) });
      if (spec.picture) {
        emit("image.progress", { summary: "Preparing a synthetic diagram." });
      } else {
        let step = 1;
        for (const calls of spec.groups ?? []) {
          emit("step", { step, type: "step" });
          usage();
          for (const [index, call] of calls.entries()) {
            const id = `${model}-call-${step}-${index + 1}`;
            emit("tool_call", { id, input: { path: call.path }, name: call.name, type: "tool_call" });
            emit("tool_result", { id, name: call.name, output: call.output, type: "tool_result",
              ...(call.failed && { isError: true }) });
          }
          step++;
        }
        emit("step", { step, type: "step" });
        if (spec.answer) emit("assistant_text", { text: spec.answer, type: "assistant_text" });
        usage();
        if (spec.answer) emit("done", { reason: "end", type: "done" });
      }
      if (spec.answer) {
        // The picture tests exercise artifact references. They never load a file.
        const bytes = spec.picture ? `synthetic image reference ${scenario}` : spec.answer;
        const digest = hash(bytes);
        output = {
          artifact_id: digest, schema_id: spec.picture ? "mixle-agent://image/generated/1" : "mixle-agent://result/text/1",
          schema_version: version, content_sha256: digest, media_type: spec.picture ? "image/png" : "text/plain",
          revision: 1, size_bytes: Buffer.byteLength(bytes),
        };
        emit("assistant.completed", {
          artifact_labels: { [digest]: spec.picture ? "synthetic.png" : "response.txt" }, text: spec.answer,
        }, [output]);
      }
    }
    emit("run.finished", { ...(!spec.picture && { limitations }), ...(reason && { message: reason }), status, terminal: execution });
  }

  const scopes = [`workspace:synthetic-${scenario}`];
  const authority = {
    principals: ["user:person"], readable_scopes: scopes, writable_scopes: scopes,
    allowed_effects: ["pure", "read", "write", "external"], approvals: [],
  };
  const credentials = (provider, default_model, local = false) =>
    ({ provider, default_model, variable: "(none)", configured: true, masked_prefix: null, local });
  const workbench = {
    schema_version: version,
    session: {
      schema_version: version, session_id: `session-${scenario}`, principal_id: "user:person", created_at: at(0),
      expires_at: at(3600), authority, event_cursor: `daemon:${events.length - 1}`,
      extensions: {
        "imbra.app:credentials": [credentials("alpha-provider", "alpha"),
          spec.local ? credentials("local-provider", "local-small", true) : credentials("beta-provider", "beta")],
        "imbra.app:default_binding": { provider: "alpha-provider", model: "alpha", usable: true, because: null },
        "imbra.app:execution_environments": {
          automatic_host_approval: true, default_profile: "native", live_approval: true,
          profiles: [{ available: true, id: "native", kind: "native", label: "Native sandbox",
            reason: "Synthetic test profile.", revision: native.revision }],
          protocol: native.protocol, working_directory: true,
        },
      },
    },
    problem: {
      schema_version: version, problem_id: problemID, objective: spec.invalid ? "(no problem submitted)" : objective,
      output_schema: "mixle-agent://result/text/1", acceptance: { terminal: "done" }, evidence: [], inputs: [],
      authority: spec.invalid ? authority : { ...authority, readable_scopes: [], writable_scopes: [], allowed_effects: ["pure"] },
      budget: { wall_seconds: spec.seconds ?? 0, cpu_seconds: 0, accelerator_seconds: 0, memory_bytes: 0,
        storage_bytes: 0, network_bytes: 0, tokens: 0, cost: 0, child_depth: 2 },
      parent_problem_id: null, extensions: {},
    },
    program: {
      schema_version: version, program_id: spec.invalid ? "program-none" : `program-${runID}`, problem_id: problemID,
      nodes: [{ node_id: "respond", operation: "respond", capability: null, dependencies: [], input_refs: [],
        child_problem: null, terminal: true }],
      architecture_epoch: "synthetic", revision: 1, parent_program_sha256: null,
    },
    execution: { run_id: runID, revision: spec.picture ? 2 : 0, status: execution,
      work: spec.picture ? [{ work_id: `work-${runID}`, node_id: "picture", status: "unchecked", progress: 1, worker: model }] : [] },
    result: { schema_version: version, problem_id: problemID, status, output, evidence: [], limitations,
      unresolved: [], run_id: runID },
    approvals: [],
  };
  return {
    scenario, describes: `Synthetic gateway scenario for ${scenario}.`, client,
    command: { command_type: "problem.submit", payload },
    outcome: {
      refused: spec.invalid ? { status: 422, code: "invalid_problem", message: spec.invalid } : null,
      ran_on: spec.invalid || spec.error || spec.picture ? [] : [[provider, model]], execution, result: status,
    },
    signature: events.map(({ event_type, payload }) =>
      event_type + (event_type.startsWith("tool_") ? `(${payload.name})` : "") + ":" + Object.keys(payload).sort().join(",")),
    events, workbench,
  };
}

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== "--check")) {
  throw new Error("Usage: node tools/research-scenarios.mjs [--check]");
}
const folder = fileURLToPath(new URL("../apps/web/tests/fixtures/research-scenarios/", import.meta.url));
const checking = args[0] === "--check";
if (!checking) mkdirSync(folder, { recursive: true });
const extra = readdirSync(folder).filter((file) => file.endsWith(".json") && !Object.hasOwn(cases, file.slice(0, -5)));
if (extra.length) throw new Error(`Unexpected scenario files: ${extra.join(", ")}`);
for (const [name, spec] of Object.entries(cases)) {
  const file = join(folder, name + ".json");
  const expected = JSON.stringify(buildScenario(name, spec), null, 2) + "\n";
  if (!checking) writeFileSync(file, expected);
  else if (readFileSync(file, "utf8") !== expected) throw new Error(`Rebuild the synthetic scenario: ${name}`);
}
console.log(`${checking ? "Checked" : "Generated"} ${Object.keys(cases).length} synthetic scenarios.`);
