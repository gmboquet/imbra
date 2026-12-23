import { installExecutionFixture } from "./execution-fixture.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { installFakeDOM } from "./dom-fixture.mjs";
import { readTeamSkills, skillChoices } from "../dist/src/team-skills.js";
import { mountTeamSkills } from "../dist/src/team-skills-view.js";
import { WorkbenchApp } from "../dist/src/app.js";
import { EMPTY } from "../dist/src/completion-view.js";

function dom() {
  const fixture = installFakeDOM();
  const prototype = fixture.FakeElement.prototype;
  if (!prototype.teamSkillsQueryAll) {
    prototype.teamSkillsQueryAll = prototype.querySelectorAll;
    prototype.querySelectorAll = function (selector) { return selector.includes(",") ? [...new Set(selector.split(",").flatMap(s => this.teamSkillsQueryAll(s.trim())))] : this.teamSkillsQueryAll(selector); };
  }
  return fixture;
}
const now = "2026-09-13T00:00:00Z";
const skill = { skill_id: "review", name: "review", description: "Review evidence", instructions: "Describe evidence and uncertainty.", enabled: true, revision: 2, created_at: now, updated_at: now };
const agent = { agent_id: "reviewer", display_name: "Research reviewer", description: "Review supplied research", instructions: "Review the question carefully.", enabled: true, revision: 3, permissions: { allowed_tools: [], read_roots: [] }, created_at: now, updated_at: now };
const catalog = () => ({ version: 1, skills: [{ ...skill }], agents: [structuredClone(agent)], capabilities: { allowed_tools: ["read", "ls"], scope: "workspace_relative_directories", automatic_context: false, attachments: false, network: false, writes: false, shell: false, delegation: false } });
const every = n => [n, ...(n.children ?? []).flatMap(every)];
const textOf = n => every(n).map(e => e.textContent).join(" ");
const press = (root, label) => { const b = every(root).find(e => e.tagName === "button" && e.textContent === label); assert.ok(b, label); b.dispatch("click"); return b; };
const flush = () => new Promise(resolve => setImmediate(resolve));
function composer() {
  const { FakeElement } = dom(), root = new FakeElement("main"), form = new FakeElement("form"); form.id = "messenger-composer";
  const input = new FakeElement("textarea"); input.id = "messenger-input"; input.maxLength = 4000;
  const make = (id, tag = "div") => { const n = new FakeElement(tag); n.id = id; root.append(n); return n; };
  const mentions = make("completion-box"), skills = make("skill-completion-box"), chips = make("composer-skills", "ul"); make("messenger-hint", "p"); form.append(input); root.append(form);
  const lookup = root.querySelector.bind(root);
  root.querySelector = selector => selector === "#messenger-composer button[type=submit]" ? null : lookup(selector);
  const authority = { writable_scopes: ["workspace:test"], readable_scopes: ["workspace:test"], allowed_effects: ["read"] };
  const app = Object.create(WorkbenchApp.prototype), submitted = [], notices = [];
  Object.assign(app, { root, teamSkills: catalog(), teamSkillsIssue: "", completion: EMPTY, attachments: [], pendingImports: 0, experienceMode: "simple", connected: true,
    state: { session: { authority }, problem: { problem_id: "previous" }, program: { revision: 4 } }, stored: { conversations: [{ id: "chat-a", commandIds: [] }] }, archive: {}, activeConversation: "chat-a",
    parameters: { wallSeconds: 30, confidenceTarget: .9, requiresEvidence: false, costLimit: 0 },
    addressable: [{ id: "reviewer", displayName: "Research reviewer", mention: "reviewer", kind: "agent", source: "agent", detail: "Review", agentRevision: 3 }],
    roster: () => [], openProject: () => null, handlePlanLine: () => false, showRoute() {}, announce: s => notices.push(s), busy() {}, renderMessenger() {}, renderAttachments() {}, persistConversations() {}, noteSent: () => "chat-a", awaitAnswer: async () => {}, refresh: async () => {},
    gateway: { submitProblem: async command => { submitted.push(command); return { command_id: command.command_id, idempotency_key: command.idempotency_key, state: "accepted", revision: 5 }; } } });
  form.dispatchEvent = e => { form.dispatch(e.type, e); return true; };
  installExecutionFixture(app);
  app.bindComposer();
  const type = (text, caret = text.length) => { input.value = text; input.setSelectionRange(caret, caret); input.dispatch("input"); };
  const key = (key, extra = {}) => input.dispatch("keydown", { key, preventDefault() {}, ...extra });
  return { app, root, input, form, mentions, skills, chips, submitted, notices, type, key, authority };
}

test("directory rejects malformed revisions and unsupported access rather than guessing permissions", () => {
  assert.equal(readTeamSkills(undefined), null); assert.deepEqual(skillChoices(readTeamSkills(catalog())).map(s => [s.id,s.revision]), [["review",2]]);
  for (const mutate of [c => c.version = 2, c => c.capabilities.network = true, c => c.capabilities.allowed_tools.push("shell"), c => c.agents[0].permissions.allowed_tools.push("write"), c => c.skills[0].revision = 0, c => c.skills.push(c.skills[0])]) {
    const value = catalog(); mutate(value); assert.throws(() => readTeamSkills(value));
  }
});

test("actual composer skill selection does not send, and actual command carries immutable skill and agent references", async () => {
  const f = composer(); f.type("/rev"); f.key("Enter"); assert.equal(f.submitted.length, 0); assert.equal(f.input.value, "");
  f.type("@reviewer Explain these observations"); f.form.dispatch("submit"); await flush();
  assert.equal(f.submitted.length, 1); const command = f.submitted[0];
  assert.deepEqual(command.payload.skills, [{ skill_id: "review", revision: 2 }]);
  assert.equal(command.payload.agent_id, "reviewer"); assert.equal(command.payload.agent_revision, 3); assert.equal(command.payload.persona, undefined);
  assert.equal(command.payload.objective, "Explain these observations"); assert.equal(command.authority, f.authority); assert.equal(command.scope, "workspace:test");
  assert.deepEqual(f.app.skillComposer.selection(), []); assert.ok(!("selectionKey" in command.payload.skills[0]));
});

test("a chosen skill is a chip with a cross that names it, and the cross takes it off", () => {
  // Found on 2026-10-01: the chip's remove was a green "Remove review" button as wide as the chip.
  const f = composer(); f.type("/rev"); f.key("Enter");
  const every = (n) => [n, ...(n.children ?? []).flatMap(every)];
  const remove = every(f.chips).find((n) => n.className === "secondary skill-remove");
  assert.equal(remove.textContent, "×");
  assert.equal(remove.getAttribute("aria-label"), "Remove review");
  remove.dispatch("click");
  assert.deepEqual(f.app.skillComposer.selection(), []);
});

test("slash and @ keyboard handlers coexist and IME Enter does not choose or submit", () => {
  const f = composer(); f.type("/rev"); f.key("Enter", { isComposing: true }); assert.equal(f.input.value, "/rev"); assert.equal(f.submitted.length,0);
  f.key("Escape"); f.type("@review"); assert.equal(f.mentions.hidden,false); assert.equal(f.skills.hidden,true); f.key("Enter"); assert.equal(f.input.value,"@reviewer "); assert.equal(f.submitted.length,0);
  f.type("@reviewer /rev trailing", "@reviewer /rev".length); f.key("Tab"); assert.equal(f.input.value,"@reviewer  trailing"); assert.equal(f.submitted.length,0);
});

test("disabled skill or unsupported durable chat keeps text and selected skills without making any command", () => {
  for (const mode of ["disabled", "durable"]) {
    const f = composer(); f.type("/rev"); f.key("Enter");
    if (mode === "disabled") f.app.teamSkills.skills[0].enabled = false; else f.app.durableChat = { enabled: () => true, send: () => assert.fail("unsupported skills must never reach durable send") };
    f.type("Explain this"); f.form.dispatch("submit"); assert.equal(f.input.value,"Explain this"); assert.equal(f.submitted.length,0); assert.equal(f.app.skillComposer.selection().length,1); assert.match(f.notices.at(-1), /no longer enabled|does not support/);
  }
});

test("a transport refusal keeps the original skill binding and draft", async () => {
  const f = composer(); f.type("/rev"); f.key("Enter"); f.app.gateway.submitProblem = async () => { throw new Error("Connection refused"); };
  f.type("Keep this exact question"); f.form.dispatch("submit"); await flush();
  assert.equal(f.input.value,"Keep this exact question"); assert.deepEqual(f.app.skillComposer.selection().map(s => [s.id,s.revision]), [["review",2]]);
});

test("Team editor defaults to no file access and failed saves preserve controls across directory refresh", async () => {
  const { FakeElement } = dom(), root = new FakeElement("main"), host = new FakeElement("section"); host.id = "team-agent-directory"; root.append(host);
  const saves = []; const view = mountTeamSkills(root, { saveAgent: async value => { saves.push(value); throw new Error("stale_agent_revision"); }, saveSkill: async () => {}, message() {}, useSkill() {}, refresh() {} });
  view.setDirectory(catalog()); press(host,"Add agent"); const form = host.querySelector("form"); assert.ok(form);
  const fields = every(form).filter(n => ["input","textarea"].includes(n.tagName)); fields[0].value = "Research helper"; fields[0].dispatch("input"); fields[2].value = "Summarize supplied text.";
  const handler = form.listeners.get("submit")[0]; await handler({ preventDefault() {} });
  assert.equal(saves.length,1); assert.deepEqual(saves[0].permissions,{ allowed_tools: [], read_roots: [] }); assert.equal(saves[0].expected_revision,0);
  view.setDirectory(catalog()); assert.equal(host.querySelector("form"),form); assert.equal(fields[2].value,"Summarize supplied text."); assert.match(textOf(host), /stale_agent_revision.*draft is kept/);
});

test("Skill editor persists instructions through its save callback and editing carries saved revision", async () => {
  const { FakeElement } = dom(), root = new FakeElement("main"), host = new FakeElement("section"); host.id = "library-skills"; root.append(host); const saves=[];
  const view = mountTeamSkills(root,{ saveAgent: async () => {}, saveSkill: async v => saves.push(v), message() {}, useSkill() {}, refresh() {} });
  view.setDirectory(catalog()); press(host,"Edit"); const form=host.querySelector("form"), fields=every(form).filter(n=>["input","textarea"].includes(n.tagName)); fields[2].value="Updated evidence instructions.";
  await form.listeners.get("submit")[0]({preventDefault(){}}); assert.equal(saves[0].expected_revision,2); assert.equal(saves[0].skill_id,"review"); assert.equal(saves[0].instructions,"Updated evidence instructions."); assert.equal(host.querySelector("form"),null);
});

test("spellchecking is explicit without imposing a document language", () => {
  const f = composer(); assert.equal(f.input.spellcheck,true); assert.equal(f.input.getAttribute("lang"),null);
  const source = readFileSync(new URL("../index.html",import.meta.url),"utf8"); assert.match(source, /id="messenger-input"[\s\S]*?spellcheck="true"/);
});

test("chat configuration receipts keep historical revisions after directory edits and archive refresh", async () => {
  const { configurationReceipt, renderConfigurationReceipt } = await import("../dist/src/team-skills.js");
  const { merge, writeArchive, readArchive } = await import("../dist/src/transcript-archive.js");
  dom(); const snapshot = { version: 1, agent: structuredClone(agent), skills: [{ ...skill }] };
  const receipt = configurationReceipt(snapshot,"run-original"); snapshot.skills[0].revision = 99; snapshot.agent.permissions.read_roots.push("new-scope");
  assert.equal(receipt.skills[0].revision,2); assert.deepEqual(receipt.agent.roots,[]);
  const post = { postId: "message-one", summary: "Question", occurredAt: now, author: "you", eventType: "problem.submitted", configurationReceipt: receipt };
  const archive = merge(merge({},"chat",[post]),"chat",[{ ...post, configurationReceipt: undefined }]);
  writeArchive(localStorage,archive); const saved=readArchive(localStorage).chat[0].configurationReceipt;
  assert.equal(saved.runId,"run-original"); assert.equal(saved.agent.revision,3);
  const text = textOf(renderConfigurationReceipt(saved)); assert.match(text,/review.*revision 2/); assert.doesNotMatch(text,/revision 99|new-scope/);
});

test("Team save relays session authority and checks both command receipt and persisted version", async () => {
  const f = composer(); const payload={ agent_id: "reviewer", display_name: agent.display_name, description: agent.description, instructions: agent.instructions, enabled: true, permissions: agent.permissions, expected_revision: 3 };
  let sent; f.app.render=()=>{ f.app.teamSkills=catalog(); f.app.teamSkills.agents[0].revision=4; };
  f.app.gateway.getWorkbench=async()=>f.app.state;
  f.app.gateway.submitCommand=async c=>{ sent=c; return { command_id:c.command_id, idempotency_key:c.idempotency_key, state:"accepted", revision:4 }; };
  await f.app.saveTeamSkill("team.agent.save",payload);
  assert.equal(sent.authority,f.authority); assert.equal(sent.expected_revision,4); assert.equal(sent.payload.expected_revision,3);
  f.app.gateway.submitCommand=async c=>({command_id:"unrelated",idempotency_key:c.idempotency_key,state:"accepted",revision:4});
  await assert.rejects(f.app.saveTeamSkill("team.agent.save",payload),/not confirmed/);
});

test("disabling a skill confirms unavailability and removes its Use action", async () => {
  const { FakeElement } = dom(), root = new FakeElement("main"), host = new FakeElement("section"); host.id = "library-skills"; root.append(host); const directory=catalog(); let view;
  view = mountTeamSkills(root,{ saveAgent: async()=>{}, saveSkill: async v=>{ assert.equal(v.enabled,false); directory.skills[0]={...directory.skills[0],enabled:false,revision:3}; view.setDirectory(directory); }, message(){}, useSkill(){}, refresh(){} });
  view.setDirectory(directory); press(host,"Edit"); const form=host.querySelector("form"); const enabled=every(form).find(n=>n.tagName==="input" && n.type==="checkbox"); enabled.checked=false;
  await form.listeners.get("submit")[0]({preventDefault(){}});
  assert.match(textOf(host),/Skill disabled for new messages/); assert.doesNotMatch(textOf(host),/Choose it with/);
  assert.ok(!every(host).some(n=>n.tagName==="button" && n.textContent==="Use in chat"));
});

test("context estimates retain instruction identity and declared accounting exclusions without claiming full window usage", async () => {
  const { renderContextReceipt } = await import("../dist/src/context-view.js"); dom();
  const note="Character estimate for recorded entries only; excludes base system instructions, tools and provider framing.";
  const receipt={type:"snapshot",payload:{included:[{kind:"agent_instructions",label:"reviewer revision 3",transformation:"Bound instructions; approximate token estimate."},{kind:"skill_instructions",label:"review revision 2",transformation:"Selected skill; approximate token estimate."}],total_tokens:123,budget_tokens:4096,total_tokens_estimated:true,token_accounting_note:note}};
  const view=renderContextReceipt(receipt), shown=textOf(view);
  assert.match(shown,/Estimated 123 tokens/); assert.ok(shown.includes(note)); assert.match(shown,/reviewer revision 3/); assert.match(shown,/review revision 2/); assert.equal(view.querySelector("meter"),null);
  const legacy=renderContextReceipt({type:"snapshot",payload:{included:[],total_tokens:10,budget_tokens:4096}});
  assert.doesNotMatch(textOf(legacy),/Estimated|excludes base system/); assert.ok(legacy.querySelector("meter"));
});

const comparisonCatalog = () => ({ schema_version: "1.0.0", models: ["Alpha", "Beta"].map(model => ({ label: model, local: true, available_actions: [{ operation: "chat", selection: { model } }] })), sources: [] });
test("actual composer sends one multi-model command and retains its draft until acceptance", async () => {
  const f = composer(); f.app.modelCatalog = comparisonCatalog(); f.app.stored.conversations[0].modelTargets = [{ model: "Alpha" }, { model: "Beta" }];
  let accept; f.app.gateway.submitProblem = command => { f.submitted.push(command); return new Promise(resolve => { accept = () => resolve({ command_id: command.command_id, idempotency_key: command.idempotency_key, state: "accepted" }); }); };
  f.type("Compare this evidence"); f.form.dispatch("submit"); assert.equal(f.submitted.length, 1); assert.equal(f.input.value, "Compare this evidence");
  assert.deepEqual(f.submitted[0].payload.model_targets, [{ model: "Alpha" }, { model: "Beta" }]); assert.equal("model" in f.submitted[0].payload, false); assert.equal("route" in f.submitted[0].payload, false);
  accept(); await flush(); assert.equal(f.input.value, "");
});
test("multi-model refusal, stale target, and conflicting @ recipient keep the complete draft", async () => {
  const f = composer(); f.app.modelCatalog = comparisonCatalog(); f.app.stored.conversations[0].modelTargets = [{ model: "Alpha" }, { model: "Beta" }];
  f.app.gateway.submitProblem = async () => { throw new Error("Synthetic refusal"); }; f.type("Keep this question"); f.form.dispatch("submit"); await flush(); assert.equal(f.input.value, "Keep this question");
  f.app.gateway.submitProblem = async () => assert.fail("no submission expected"); f.app.stored.conversations[0].modelTargets[1] = { model: "Gone" };
  f.type("Still my question"); f.form.dispatch("submit"); await flush(); assert.equal(f.input.value, "Still my question"); assert.match(f.notices.at(-1), /changed or is unavailable/);
  f.app.stored.conversations[0].modelTargets[1] = { model: "Beta" }; f.type("@reviewer Preserve this addressed draft"); f.form.dispatch("submit"); await flush(); assert.equal(f.input.value, "@reviewer Preserve this addressed draft"); assert.match(f.notices.at(-1), /one @ recipient/);
});

test("an agent can be deleted, and only after the person confirms", async () => {
  const { FakeElement } = dom(), root = new FakeElement("main"), host = new FakeElement("section"); host.id = "team-agent-directory"; root.append(host);
  const deleted = [];
  const view = mountTeamSkills(root, { saveAgent: async () => {}, saveSkill: async () => {}, deleteAgent: async (agent) => { deleted.push(agent.agent_id); }, message() {}, useSkill() {}, refresh() {} });
  view.setDirectory(catalog());
  const before = every(host).filter((n) => n.tagName === "button" && n.textContent === "Delete");
  assert.ok(before.length >= 1, "each agent offers Delete");
  press(host, "Delete");
  assert.deepEqual(deleted, [], "asking is not deleting");
  assert.match(textOf(host), /Delete .*\?/, "it asks first");
  press(host, "Delete agent");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(deleted.length, 1, "confirmed, the agent goes at its shown revision");
  const quiet = new FakeElement("main"), quietHost = new FakeElement("section"); quietHost.id = "team-agent-directory"; quiet.append(quietHost);
  mountTeamSkills(quiet, { saveAgent: async () => {}, saveSkill: async () => {}, message() {}, useSkill() {}, refresh() {} }).setDirectory(catalog());
  assert.equal(every(quietHost).filter((n) => n.tagName === "button" && n.textContent === "Delete").length, 0, "no way to delete, no button");
});

/*
 * Found on 2026-09-29: "/one-line What is the latest flow at K-7?" typed whole and sent went to the model
 * as the words "/one-line", and the skill's instructions never came with it.
 */
test("a skill named in full at the start of a message is the skill chosen", async () => {
  const { leadingSkill } = await import("../dist/src/skill-completion.js");
  const oneLine = { id: "skill-1", revision: 2, name: "One line", slug: "one-line", description: "Answer in one line", enabled: true };
  const off = { id: "skill-2", revision: 1, name: "Off", slug: "off", description: "", enabled: false };
  assert.deepEqual(leadingSkill("/one-line What is the latest flow at K-7?", [oneLine, off]), { skill: oneLine, text: "What is the latest flow at K-7?" });
  assert.deepEqual(leadingSkill("  /One-Line", [oneLine]), { skill: oneLine, text: "" }, "case and leading space do not matter");
  assert.equal(leadingSkill("/off do this", [oneLine, off]), null, "a disabled skill is not chosen");
  assert.equal(leadingSkill("/usr/bin is where", [oneLine]), null, "a path is text");
  assert.equal(leadingSkill("Use /one-line here", [oneLine]), null, "only at the start");
  assert.equal(leadingSkill("/one-liner please", [oneLine]), null, "only the exact name");
});

/*
 * Found in the sandbox, 2026-09-30: "Allowed folders — relative to this workspace" named no folder, so nobody
 * could tell what to type for a folder they had added. The workspace is named, and a folder inside it may be
 * pasted whole.
 */
test("an agent's allowed folders name the workspace, and a folder inside it pasted whole is kept relative", async () => {
  const { FakeElement } = dom(), root = new FakeElement("main"), host = new FakeElement("section"); host.id = "team-agent-directory"; root.append(host);
  const saves = [];
  const view = mountTeamSkills(root, { saveAgent: async value => { saves.push(value); }, saveSkill: async () => {}, message() {}, useSkill() {}, refresh() {},
    workspaceRoot: async () => "/Users/me/" });
  view.setDirectory(catalog()); press(host, "Add agent"); await flush();
  const form = host.querySelector("form");
  assert.match(textOf(form), /Allowed folders inside \/Users\/me, one per line/);
  const fields = every(form).filter(n => ["input","textarea"].includes(n.tagName));
  fields[0].value = "Velocity checker"; fields[0].dispatch("input"); fields[2].value = "Read the table.";
  const read = every(form).find(n => n.tagName === "input" && n.getAttribute?.("aria-label") === "Read files"); read.checked = true; read.dispatch("change");
  const roots = every(form).find(n => n.tagName === "textarea" && /Allowed folders/.test(n.getAttribute?.("aria-label") ?? ""));
  roots.value = "/Users/me/tables/\ndatasets\n/Users/me";
  await form.listeners.get("submit")[0]({ preventDefault() {} });
  assert.deepEqual(saves[0]?.permissions, { allowed_tools: ["read"], read_roots: ["tables", "datasets", "."] });
});
