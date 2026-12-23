import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MeetingGateway } from "../dist/src/meeting-gateway.js";
const fixtures = JSON.parse(readFileSync(new URL("../../../contracts/upstream/imbra/v1/fixtures/meeting/roundtrip.json", import.meta.url), "utf8"));
const CHUNK = 1024 * 1024;
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const envelope = values => ({ schema_version: "1.0.0", ...values, extensions: {} });
const options = { request: "draft:1", title: "Synthetic meeting", startedAt: "2026-09-08T00:00:00Z", durationMs: 3000 };

function harness(size = CHUNK + 13) {
  const data = new Uint8Array(size).fill(33), file = new File([data], "synthetic.webm", { type: "audio/webm" });
  const state = { meeting: null, calls: [], chunks: [], loseAcknowledgement: false, corruptReceipt: false, otherIdentity: false };
  const service = {
    async serviceRequest(path, decode, body, signal) {
      if (signal?.aborted) throw new DOMException("Paused", "AbortError");
      state.calls.push({ path, body });
      let result;
      if (path === "v1/meetings/policy") result = fixtures.meeting_policy;
      else if (path === "v1/meetings") {
        if (!state.meeting) state.meeting = { ...structuredClone(fixtures.meeting_result.meeting), id: "meeting:upload", title: body.title,
          started_at: body.started_at, duration_ms: body.duration_ms, state: "uploading", revision: 1,
          audio: { sha256: body.sha256, size_bytes: body.size_bytes, received_bytes: 0, media_type: body.media_type }, chunk_receipts: [] };
        result = envelope({ meeting: structuredClone(state.meeting) });
      } else if (path === "v1/meetings/chunks") {
        const bytes = Buffer.from(body.content, "base64");
        assert.ok(bytes.length <= CHUNK); assert.equal(body.offset, state.meeting.audio.received_bytes); assert.equal(body.sha256, sha(bytes));
        state.chunks.push(bytes); state.meeting.chunk_receipts.push({ offset: body.offset, sha256: body.sha256, size_bytes: bytes.length });
        state.meeting.audio.received_bytes += bytes.length; state.meeting.revision++;
        if (state.loseAcknowledgement) { state.loseAcknowledgement = false; throw new Error("lost acknowledgement"); }
        result = envelope({ meeting: state.meeting.id, received_bytes: state.meeting.audio.received_bytes + (state.corruptReceipt ? 1 : 0), revision: state.meeting.revision });
      } else if (path === "v1/meetings/seal") {
        assert.equal(sha(Buffer.concat(state.chunks)), state.meeting.audio.sha256);
        state.meeting.state = "saved"; state.meeting.revision++;
        result = envelope({ meeting: structuredClone(state.meeting) });
      } else if (path === "v1/meetings/transcribe") {
        assert.equal(body.expected_revision, state.meeting.revision); state.meeting.state = "processing"; state.meeting.revision++;
        result = envelope({ meeting: structuredClone(state.meeting) });
      } else if (path === "v1/meetings/people/read") {
        result = structuredClone(fixtures.meeting_person_result);
        result.person.id = body.person;
        if (state.otherIdentity) result.snapshot = "snapshot:changed";
      } else if (path === "v1/meetings/cancel") {
        assert.equal(body.expected_revision, state.meeting.revision);
        state.meeting.state = "saved"; state.meeting.revision++;
        result = envelope({ meeting: structuredClone(state.meeting) });
      } else if (path === "v1/meetings/read" || path === "v1/meetings/speakers/confirm" || path === "v1/meetings/activities/confirm") {
        result = envelope({ meeting: { ...structuredClone(state.meeting), ...(state.otherIdentity ? { id: "meeting:other" } : {}) } });
      } else if (path === "v1/meetings/audio") {
        const bytes = state.chunks[body.offset / CHUNK];
        result = envelope({ meeting: state.meeting.id, offset: body.offset, sha256: sha(bytes), content: bytes.toString("base64") });
      } else throw new Error(`unexpected path ${path}`);
      return decode(result);
    },
  };
  return { gateway: new MeetingGateway(service), state, file, data, service };
}

test("audio uploads in checked 1 MiB chunks and returns saved state before asynchronous transcription", async () => {
  const { gateway, file, state } = harness(); const phases = [];
  const meeting = await gateway.saveFile(file, { ...options, progress: value => phases.push(value.phase) });
  assert.equal(meeting.state, "saved"); assert.deepEqual(state.chunks.map(bytes => bytes.length), [CHUNK, 13]);
  assert.deepEqual(phases, ["checking", "uploading", "uploading", "saved"]);
  const queued = await gateway.transcribe(meeting.id, { request: "transcribe:1", expectedRevision: meeting.revision });
  assert.equal(queued.state, "processing"); assert.equal(queued.revision, meeting.revision + 1);
});

test("lost acknowledgement retries verify saved bytes and resume without duplicate chunks", async () => {
  const { gateway, file, state } = harness(); state.loseAcknowledgement = true;
  await assert.rejects(gateway.saveFile(file, options), /lost acknowledgement/);
  assert.equal(state.meeting.audio.received_bytes, CHUNK);
  const phases = [];
  const meeting = await gateway.saveFile(file, { ...options, progress: value => phases.push(value.phase) });
  assert.equal(meeting.state, "saved"); assert.equal(state.chunks.length, 2);
  assert.deepEqual(phases, ["checking", "checking", "uploading", "saved"]);
  await gateway.saveFile(file, options); assert.equal(state.chunks.length, 2);
});

test("changed files, missing acknowledged chunks and wrong byte receipts fail before sealing", async () => {
  const run = harness(); run.state.loseAcknowledgement = true;
  await assert.rejects(run.gateway.saveFile(run.file, options));
  await assert.rejects(run.gateway.saveFile(new File([new Uint8Array(run.file.size)], run.file.name, { type: run.file.type }), options), /does not match/);
  run.state.meeting.chunk_receipts = [];
  await assert.rejects(run.gateway.saveFile(run.file, options), /missing acknowledged/);
  assert.equal(run.state.calls.filter(call => call.path.endsWith("/seal")).length, 0);
  const second = harness(); second.state.corruptReceipt = true;
  await assert.rejects(second.gateway.saveFile(second.file, options), /exact audio chunk/);
});

test("pause retains acknowledged data and aborts before another audio chunk", async () => {
  const { gateway, file, state } = harness(); const controller = new AbortController();
  await assert.rejects(gateway.saveFile(file, { ...options, signal: controller.signal,
    progress: value => { if (value.phase === "uploading") controller.abort(); } }), error => error.name === "AbortError");
  assert.equal(state.chunks.length, 1); assert.equal(state.meeting.state, "uploading");
});

test("speaker and activity corrections carry explicit revision and reject substituted records", async () => {
  const { gateway, file, state } = harness(); const meeting = await gateway.saveFile(file, options);
  await gateway.confirmSpeaker(meeting.id, { request: "speaker:1", expectedRevision: meeting.revision, speaker: "speaker:1", personId: "person:1", name: null });
  const speaker = state.calls.at(-1).body;
  assert.equal(speaker.expected_revision, meeting.revision); assert.equal(speaker.person_id, "person:1"); assert.equal(speaker.name, null);
  const count = state.calls.length;
  await assert.rejects(gateway.confirmActivity(meeting.id, { request: "activity:1", expectedRevision: meeting.revision, activity: "activity:1", status: "auto-approved" }));
  assert.equal(state.calls.length, count);
  state.otherIdentity = true;
  await assert.rejects(gateway.read(meeting.id), /different recording/);
});

test("original audio downloads verify each chunk and the complete digest", async () => {
  const { gateway, file, state, data } = harness(); const meeting = await gateway.saveFile(file, options);
  const blob = await gateway.audio(meeting); assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), data);
  state.chunks[0] = Buffer.from(state.chunks[0]); state.chunks[0][0] = 0;
  await assert.rejects(gateway.audio(meeting), /does not match the saved original/);
});

test("empty and oversized audio fails before contacting the service", async () => {
  const { gateway, state } = harness();
  for (const file of [{ size: 0 }, { size: 60 * CHUNK + 1 }]) await assert.rejects(gateway.saveFile(file, options), /at most 60 MiB/);
  assert.equal(state.calls.length, 0);
});


test("person history keeps its snapshot boundary and cancellation preserves the saved recording", async () => {
  const { gateway, file, state } = harness();
  const page = await gateway.person("person:1");
  assert.equal(page.person.id, "person:1");
  await assert.rejects(gateway.person("person:1", "next-meeting"), /saved snapshot/);
  state.otherIdentity = true;
  await assert.rejects(gateway.person("person:1", "next-meeting", page.snapshot), /changed while reading/);
  state.otherIdentity = false;
  const saved = await gateway.saveFile(file, options);
  const processing = await gateway.transcribe(saved.id, { request: "transcribe:1", expectedRevision: saved.revision });
  const cancelled = await gateway.cancel(saved.id, { request: "cancel:1", expectedRevision: processing.revision });
  assert.equal(cancelled.state, "saved"); assert.equal(cancelled.audio.sha256, saved.audio.sha256);
  assert.equal(state.calls.at(-1).body.request, "cancel:1");
});
