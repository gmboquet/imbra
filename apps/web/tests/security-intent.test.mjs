import assert from "node:assert/strict";
import test from "node:test";
import { approvalHint, environmentHint, optionHint, settingIntent } from "../dist/src/security-intent.js";

test("only an entire approval directive opens the review, with a separate default scope", () => {
  assert.deepEqual(settingIntent(" /permissions auto "), {
    setting: "approval", request: "auto", defaults: false, explicit: true,
  });
  for (const line of ["Please auto approve for all chats", "Set manual approvals by default", "Enable confirmation for new conversations"]) {
    assert.equal(settingIntent(line)?.defaults, true, line);
  }
  for (const line of ["Please stop asking me for approvals", "Ask first for this chat", "Change my security settings"]) {
    assert.equal(settingIntent(line)?.defaults, false, line);
  }
  for (const line of ["/permissions.json", "/model/README.md", "/permissionless", "How can I change permissions?",
    "Explain /permissions", "Don't change approvals", "Approve this once", "Only approve this action just once",
    "Use the model to analyze X", "Use local data from the sensor", "Show the model output", "Use local data to predict outcomes",
    "Use the local model for an analysis", "Use the sandbox to calculate a total", "Set permissions in this app",
    "Please use the model to create a report", "请使用模型分析数据", "請使用這個模型解釋結果",
    "/permissions auto\nRun the task", "/model " + "x".repeat(501)]) {
    assert.equal(settingIntent(line), null, line);
  }
});

test("approval wording distinguishes turning off automatic approvals from turning off prompts", () => {
  const manual = [
    "Turn auto approve off", "Please switch auto approvals off", "Set automatic approvals to off",
    "Turn auto approval back off", "Do not auto approve changes", "Stop auto-approving file access",
    "Please stop approving automatically", "Never approve automatically", "Do not stop asking me for approval",
    "Ask for permission to run commands", "Always ask for permission", "Do not run commands without my approval", "Ask me for approval every time", "Enable approval prompts",
    "Please turn approval prompts on", "Require confirmation", "请关闭自动审批", "不要自動核准",
  ];
  const auto = [
    "Turn auto approvals on", "Please stop asking me for approvals in this chat",
    "Disable approval prompts", "Turn off confirmation prompts", "No more approval prompts",
    "Stop asking me for permission to read files", "Stop asking for approval", "Never ask for approval", "Automatically approve each step",
    "Please auto-approve file changes", "请自动批准", "不要再詢問我",
  ];
  for (const [mode, lines] of [["manual", manual], ["auto", auto]]) {
    for (const line of lines) {
      assert.equal(settingIntent(line)?.setting, "approval", line);
      assert.equal(approvalHint(line), mode, line);
    }
  }
  for (const line of ["auto or manual", "Enable auto approve but ask first", "Change permissions", ""]) {
    assert.equal(approvalHint(line), "", line);
  }
});

test("model selection matches a unique installed model or a local-only route", () => {
  const models = [
    { value: "small-1", label: "Small 1.5B" }, { value: "larger-2", label: "Larger 3B" },
    { value: "local-only", label: "Only models on this machine" },
  ];
  for (const [text, name] of [
    ["Use only local models", "local-only"], ["Use only local models for all new chats", "local-only"], ["Please use a local model", "local-only"],
    ["Only use models on this machine", "local-only"], ["/model local-only", "local-only"],
    ["Switch to the 3B model", "larger-2"], ["Change my default model to Small 1.5B", "small-1"],
    ["请切换到 3B 模型", "larger-2"], ["僅使用本機模型", "local-only"],
  ]) {
    const intent = settingIntent(text);
    assert.equal(intent?.setting, "model", text);
    assert.equal(optionHint(intent.request, models), name, text);
  }
  assert.equal(optionHint("Use the 3B model", [...models, {value:"other",label:"Other 3B"}]), "");
  assert.equal(optionHint("Choose 13B", models), "");
  assert.equal(optionHint("Do not use Larger 3B", models), "");
  assert.equal(optionHint("Small 1.5B or Larger 3B", models), "");
});

test("environment and folder requests remain subject to a separate review", () => {
  for (const text of ["/sandbox native", "Change the sandbox", "Switch to computer access", "使用沙盒", "切換到沙箱"]) {
    assert.equal(settingIntent(text)?.setting, "environment", text);
  }
  for (const text of ["/folder", "Switch my working directory", "Choose a folder", "Remove folder access"]) {
    assert.equal(settingIntent(text)?.setting, "folder", text);
  }
  const profiles = [{value:"host",label:"Computer access"}, {value:"native",label:"Native sandbox"}];
  assert.equal(optionHint("Switch to computer access", profiles), "host");
  assert.equal(optionHint("native", profiles), "native");
  assert.equal(optionHint("hostname", profiles), "");
  assert.equal(optionHint("disable computer access", profiles), "");
});

test("short model names resolve only within the advertised choices", () => {
  const models = [
    { value: "qwen2.5-coder:1.5b", label: "Qwen 2.5 Coder 1.5B" },
    { value: "smollm2:latest", label: "SmolLM2 1.7B" },
  ];
  for (const [line, value] of [
    ["Switch to SmolLM2", "smollm2:latest"], ["switch to Qwen", "qwen2.5-coder:1.5b"],
    ["/model qwen", "qwen2.5-coder:1.5b"], ["Use the 1.7B model", "smollm2:latest"],
    ["Use Qwen 1.7B", ""], ["Use SmolLM2 1.5B", ""], ["Switch to the 3B model", ""],
  ]) {
    const intent = settingIntent(line);
    assert.equal(intent?.setting, "model", line);
    assert.equal(optionHint(intent.request, models), value, line);
  }
  const multiple = [...models, { value: "qwen-local:3b", label: "Qwen 3B" }];
  assert.equal(optionHint("Switch to Qwen", multiple), "");
  assert.equal(optionHint("Switch to Qwen 3B", multiple), "qwen-local:3b");
});

test("negated computer access never suggests the host and named sandboxes win", () => {
  const profiles = [
    { id: "native", label: "Native sandbox", kind: "native" },
    { id: "vm", label: "Test sandbox", kind: "vm" },
    { id: "host", label: "Computer access", kind: "host" },
  ];
  for (const phrase of ["turn off computer access", "disable host", "turn computer access off"])
    assert.equal(environmentHint(phrase, profiles), "native");
  for (const phrase of ["disable sandbox", "scan the hostname", "use host or sandbox", "do not enable computer access"])
    assert.equal(environmentHint(phrase, profiles), "");
  assert.equal(environmentHint("use Test sandbox", profiles), "vm");
  assert.equal(environmentHint("enable computer access", profiles), "host");
});
