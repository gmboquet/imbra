import assert from "node:assert/strict";
import test from "node:test";
import { workspaceIntent } from "../dist/src/workspace-intent.js";

test("workspace commands enter the local action handler before ordinary model settings", () => {
  for (const line of [
    "/list", "/write file.txt a\nb", "/sft", "/agent", "/call {\"input\":\"count words\"}", "/computer", "/desktop",
    "/add_model", "/register-tool", "Read field.txt", "Please write hello to notes.txt", "Edit notes.txt to correct spelling",
    "Append to notes.txt more text", "List files in Results", "Summarize notes.txt into report.md",
    "Start an RSI study", "Run our RSI experiments", "Could you run saved RSI?", "Run RSI on choices.jsonl",
    "Train a model on pairs.jsonl", "Do SFT on x.jsonl with Compact2-135M", "Fine-tune SmolLM2-360M-Instruct on pairs.jsonl",
    "Predict with m.json: Good morning", "Export training traces from run to data.jsonl",
    "Create a durable agent named Scout to run saved RSI", "Add model compact2:latest", "Show installed models",
    "Wrap the current model for tool calling", "Wrap compact2:latest for tool calling",
    "Add notes.txt to the knowledge store", "Search my knowledge store for Blue Ridge", "Update the knowledge graph",
    "Create a tool named counter to count words", "Register tool counter", "Use tool counter on notes.txt",
    "List registered tools", "Choose a registered tool to count words", "Control task.html to click Next",
    "Use Agent S to click Start on task.html", "Control my desktop to type \"OK\"", "Control my desktop in Calculator to click 1",
  ]) assert.equal(workspaceIntent(line), true, line);
});

test("ordinary messages, security choices and vague desktop requests stay out of task routing", () => {
  for (const line of [
    "What does /rsi do?", "How can I write a file?", "Do not run RSI", "Explain the knowledge graph",
    "Could you explain how to train a model?", "Write a poem", "Read my mind", "Write code to train a model",
    "Use Agent S", "Control my desktop", "Help me control my desktop to click", "Control this computer",
    "Use a tool to write a report", "Please use the local model to read notes.txt", "/readme.md", "/security auto",
    "/model", "/sandbox", "/folder", "Choose a working folder", "Stop asking me for permission every time",
    "Switch to Compact2", "Use only local models", "Read files\n/desktop click",
  ]) assert.equal(workspaceIntent(line), false, line);
});
