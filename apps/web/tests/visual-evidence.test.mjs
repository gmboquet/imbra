import test from "node:test";
import assert from "node:assert/strict";
import { readVisualEvidence } from "../dist/src/visual-evidence.js";

function visualRecord(scenes) {
  const sha256 = "0".repeat(64);
  const picture = { source: "Synthetic", image: { data_url: "data:image/png;base64,AA==", sha256 } };
  const array = (dtype, bytes) => ({ dtype, bytes, sha256, inlineBase64: Buffer.alloc(bytes).toString("base64") });
  const reply = { text: "Recorded response", receipt: "test" };
  return {
    version: 1, title: "Survey", question: "What was observed?", status: "Recorded",
    map: { ...picture, wells: [] },
    volume: { shape: [2, 2, 2], arrays: { amplitude: array("float32", 32), classes: array("uint8", 8) } },
    logs: [{ ...picture, name: "A", samples: 2 }],
    plates: [{ ...picture, genus: "Sample", caption: "Plate", relation: "Example" }],
    language: reply, vision: reply,
    models: scenes.map(scene => ({ scene, name: scene, state: "Recorded" })),
    notes: scenes.map(scene => ({ scene, heading: scene, ...reply })),
  };
}

test("visual records with different model counts retain all supported panels", () => {
  const panels = ["map", "volume", "logs", "fossils", "review"];
  for (let n = 0; n <= panels.length; n++) {
    const record = visualRecord(panels.slice(0, n));
    assert.deepEqual(readVisualEvidence(record), record);
  }
});

test("older records can include extra scenes without showing them in the roster or review", () => {
  const supported = ["map", "volume", "logs", "fossils"];
  const legacy = visualRecord([...supported, "retired"]);
  legacy.retired = { caption: "Additional panel" };
  assert.deepEqual(readVisualEvidence(legacy), visualRecord(supported));
});

test("model states must be bounded and well formed even for unsupported panels", () => {
  assert.throws(() => readVisualEvidence(visualRecord(Array(13).fill("map"))));
  const invalid = visualRecord(["retired"]);
  delete invalid.models[0].state;
  assert.throws(() => readVisualEvidence(invalid));
});
