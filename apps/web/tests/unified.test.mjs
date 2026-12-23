import test from "node:test";
import assert from "node:assert/strict";
import { localIntent } from "../dist/src/unified.js";

for (const [intent, requests] of Object.entries({
  chat: [
    "Check 12 * 8 = 95", "Write a proof of (x + y)^2 = x^2 + 2*x*y + y^2",
    "Construct a V&V certificate for my latest RSI experiment",
    "Repeat my RSI experiment from scratch and compare the results", "How did the latest RSI run do?",
    "Check the training records for my RSI experiment.", "Keep trying until you prove 2 + 2 = 4",
  ],
  research: ["Run our RSI experiments", "/rsi", "Start an RSI study", "Please run the RSI experiment"],
  task: [
    "Write a summary of notes.txt to findings.md", "Add notes.txt to my knowledge store",
    "Update the knowledge graph", "Use Agent S on browser.html to check Ready",
    "Add model compact2:135m", "/agent explorer /list && /list tools", "/sft pairs.jsonl Compact2-135M tuned.json",
  ],
})) {
  test("The integrated composer routes " + intent + " requests", () => {
    for (const input of requests) assert.equal(localIntent(input), intent, input);
  });
}
