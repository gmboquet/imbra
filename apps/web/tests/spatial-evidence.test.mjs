import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const { readResearchRun, researchRunFromCalls } = await import("../dist/src/research-run.js");
const { toolCalls } = await import("../dist/src/tool-call.js");
const {
  readSmartGisAcceptedConnection,
  readSmartGisAnalysisReceipt,
  readSmartGisStatus,
  readSmartGisVerificationRequestReceipt,
} = await import("../dist/src/smartgis.js");
const { filterSpatialEvidence, spatialEvidenceOf } = await import("../dist/src/spatial-evidence.js");

const run = readResearchRun({
  chain: [
    { call_id: "call-map", tool: "smartgis.search", ok: true },
    { call_id: "call-text", tool: "review", ok: true },
  ],
  map_layers: [
    {
      layerID: "smartgis-result",
      kind: "vector",
      label: "SmartGIS result",
      callID: "call-map",
      derivationID: "smartgis-analysis",
      crs: "EPSG:4326",
      bounds: [30, 100, 31, 101],
      geometry: [[100, 30], [101, 31]],
    },
    {
      layerID: "unplaced-result",
      kind: "points",
      label: "Coordinates without a CRS",
      callID: null,
      bounds: [0, 0, 1, 1],
      geometry: [[0, 0]],
    },
  ],
  reasoning: {
    claims: [
      { claim_id: "mapped", text: "The mapped feature is present", supported: true, supporting_call_ids: ["call-map"] },
      { claim_id: "unlinked", text: "A prose-only conclusion", supported: false, supporting_call_ids: ["call-text"] },
    ],
  },
});

test("spatial evidence keeps placement, validation and provenance gaps visible", () => {
  const items = spatialEvidenceOf(run);
  const mapped = items.find((item) => item.id === "smartgis-result");
  assert.equal(mapped.type, "layer");
  assert.equal(mapped.placement, "placed");
  assert.equal(mapped.validation, "unvalidated");
  assert.equal(mapped.callID, "call-map");

  const unplaced = items.find((item) => item.id === "unplaced-result");
  assert.equal(unplaced.type, "layer");
  assert.equal(unplaced.placement, "unplaced");
  assert.equal(unplaced.attention, true);
});

test("claims link only through recorded supporting calls", () => {
  const items = spatialEvidenceOf(run);
  const mapped = items.find((item) => item.id === "mapped");
  const unlinked = items.find((item) => item.id === "unlinked");
  assert.deepEqual(mapped.layerIDs, ["smartgis-result"]);
  assert.deepEqual(unlinked.layerIDs, []);
  assert.equal(unlinked.attention, true);
});

test("search and attention filters operate on the recorded index", () => {
  const items = spatialEvidenceOf(run);
  assert.deepEqual(
    filterSpatialEvidence(items, "layers", "smartgis").map((item) => item.id),
    ["smartgis-result"],
  );
  assert.ok(filterSpatialEvidence(items, "attention", "").some((item) => item.id === "unlinked"));
});

test("map layers returned by a model tool inherit that recorded call as provenance", () => {
  const fromTool = readResearchRun({
    chain: [{
      call_id: "smartgis-call",
      tool: "smartgis__run_analysis",
      result: {
        map_layers: [{
          layerID: "inline-geojson",
          label: "Inline result",
          kind: "points",
          callID: null,
          derivationID: "smartgis:viz",
          crs: "EPSG:4326",
          bounds: [30, 100, 30, 100],
          geometry: [[100, 30]],
        }],
      },
    }],
  });
  assert.equal(fromTool.map_layers.length, 1);
  assert.equal(fromTool.map_layers[0].callID, "smartgis-call");
});

test("a daemon SmartGIS event reaches the run and map without flattening its result to text", () => {
  const result = {
    session_id: "session-1", answer: "Mapped.", status: "success", progress: [],
    map_layers: [{
      layerID: "smartgis-live", label: "Live result", kind: "points", callID: null,
      derivationID: "smartgis:viz", crs: "EPSG:4326", bounds: [30, 104, 30, 104], geometry: [[104, 30]],
    }],
  };
  const events = [{
    schema_version: "1.0.0", event_id: "event-1", stream_id: "daemon", sequence: 4,
    event_type: "tool_result", subject_id: "run-smartgis", subject_revision: 2,
    occurred_at: "2026-09-23T00:00:00Z", payload: {}, artifacts: [], causation_id: null, correlation_id: null,
    extensions: { "imbra.app:tool_call": {
      call_id: "smartgis:request-1", tool: "smartgis.run_analysis", args: { instruction: "Map it" },
      result, ok: true, modality: "geospatial", duration_s: 1.25,
    } },
  }];
  const calls = toolCalls(events, "run-smartgis");
  const projected = researchRunFromCalls(calls, "run-smartgis");
  assert.equal(calls[0].result, result);
  assert.equal(projected.map_layers[0].layerID, "smartgis-live");
  assert.equal(projected.map_layers[0].callID, "smartgis:request-1");
});

test("the SmartGIS receipt reader rejects incomplete transport objects", () => {
  assert.equal(readSmartGisAnalysisReceipt({ schema_version: "1.0.0", call_id: "c", result: {
    session_id: "s", answer: "done", status: "success", progress: [], map_layers: [],
  } }).call_id, "c");
  assert.throws(() => readSmartGisAnalysisReceipt({ schema_version: "1.0.0", call_id: "c", result: {
    session_id: "s", answer: "done", status: "success", progress: [], map_layers: {},
  } }), /malformed SmartGIS map layers/);
});

test("SmartGIS readiness remains distinct from authenticated acceptance", () => {
  const status = readSmartGisStatus({
    schema_version: "1.0.0",
    configured: true,
    credential_present: true,
    identity_present: true,
    identity_source: "jwt_sub",
    authenticated: null,
    authentication_state: "untested",
    credential_contract: "zero2x_login_session_bearer",
    capabilities: ["catalog", "analysis"],
  });
  assert.equal(status.authenticated, null);
  assert.equal(status.authentication_state, "untested");
  assert.throws(
    () => readSmartGisStatus({ schema_version: "1.0.0", configured: true }),
    /incomplete SmartGIS connection state/,
  );
});

test("SmartGIS interactive login receipts require explicit acceptance", () => {
  assert.equal(readSmartGisVerificationRequestReceipt({ schema_version: "1.0.0", accepted: true }).accepted, true);
  const accepted = readSmartGisAcceptedConnection({
    schema_version: "1.0.0",
    configured: true,
    credential_present: true,
    identity_present: true,
    identity_source: "jwt_sub",
    authenticated: true,
    authentication_state: "accepted",
    credential_contract: "zero2x_login_session_bearer",
    capabilities: ["services", "models"],
    checked_at: "2026-09-23T07:00:00.000Z",
  });
  assert.equal(accepted.authenticated, true);
  assert.throws(() => readSmartGisAcceptedConnection({ authenticated: true }), /did not confirm/);
});

test("the retained SmartGIS workspace can be hidden when returning to Imbra evidence", () => {
  const css = readFileSync(new URL("../workspace-layout.css", import.meta.url), "utf8");
  assert.match(css, /\.wb-smartgis-browser\[hidden\]\s*\{\s*display:\s*none;\s*\}/);
});
