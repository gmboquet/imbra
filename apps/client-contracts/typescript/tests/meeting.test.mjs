import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { decodeMeeting } from "../dist/meeting-decode.js";
import { parseCanonicalJson } from "../dist/canonical.js";

const fixtures = JSON.parse(readFileSync(new URL("../../../../contracts/upstream/imbra/v1/fixtures/meeting/roundtrip.json", import.meta.url), "utf8"));

test("meeting requests, asynchronous state, provisional identities and activity receipts decode", () => {
  for (const [definition, value] of Object.entries(fixtures)) assert.deepEqual(decodeMeeting(value, definition), value, definition);
  const extension = structuredClone(fixtures.meeting_policy);
  extension.extensions["meeting:display"] = { name: "研究", visible: true };
  assert.deepEqual(decodeMeeting(extension, "meeting_policy"), extension);
  const result = decodeMeeting(fixtures.meeting_result, "meeting_result");
  assert.ok(result.meeting.segments.length);
  assert.equal(result.meeting.activities[0].status, "proposed");
});

test("meeting boundary rejects authority, unsupported versions, guessed identities and invalid audio chunks", () => {
  for (const [definition, patch] of [
    ["meeting_create", value => { value.owner = "admin"; }],
    ["meeting_create", value => { value.schema_version = "2.0.0"; }],
    ["meeting_create", value => { value.size_bytes = 62914561; }],
    ["meeting_chunk", value => { value.offset = true; }],
    ["meeting_chunk", value => { value.sha256 = "unchecked"; }],
    ["meeting_chunk", value => { value.content = "x".repeat(1398105); }],
    ["meeting_result", value => { value.meeting.audio.path = "/private/raw-meeting.wav"; }],
    ["meeting_result", value => { value.meeting.speakers[0].match_state = "biometrically-certain"; }],
    ["meeting_result", value => { value.meeting.activities[0].status = "automatically-confirmed"; }],
    ["meeting_transcribe", value => { value.expected_revision = 2 ** 53; }],
  ]) {
    const value = structuredClone(fixtures[definition]); patch(value);
    assert.throws(() => decodeMeeting(value, definition), undefined, definition);
  }
  assert.throws(() => parseCanonicalJson('{"schema_version":"1.0.0","schema_version":"2.0.0"}'));
});
