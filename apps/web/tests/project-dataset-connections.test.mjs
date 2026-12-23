import assert from "node:assert/strict";
import test from "node:test";
import { ProjectDatasetConnections } from "../dist/src/project-dataset-connections.js";
const config = { label: "Research team", protocol: "slack", enabled: true, options: { team: "T1", app: "A1", channel: "C1", bot: "B1", users: ["U1"] } };
const context = { endpoint: "http://127.0.0.1:8733/", project: "project-a", policy: { principal: "owner", account: { account: "account-a" }, can_manage: true, can_dispatch: true, extensions: { "imbra.workspace:capabilities": ["project-dataset-connections-v1"] } }, plan: {}, dirty: false };
const row = (revision = 1, value = config) => ({ id: "collaborator-fixed", revision, config: structuredClone(value), local_principal: "owner", credential_status: "stored", last_test: null, mode: "synthetic" });
const mutation = (id, body, removed = false) => ({ schema_version: "1.0.0", project: "project-a", request: body.request, connection: { ...row(body.expected_revision + 1, body.config ?? config), id }, removed });
async function setup(overrides = {}, values = new Map(), ctx = context) {
  const calls = [], transport = { prepareDatasetConnectionSave: value => structuredClone(value), datasetConnections: async () => ({ schema_version: "1.0.0", project: ctx.project, connections: [], can_manage: true }),
    saveDatasetConnection: async (project, id, body) => { calls.push({ project, id, body }); return mutation(id, body); }, removeDatasetConnection: async (project, id, body) => mutation(id, body, true),
    testDatasetConnection: async () => { throw new Error("not configured"); }, datasetConnectionStatus: async () => { throw new Error("not configured"); }, ...overrides };
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
  const controller = new ProjectDatasetConnections(transport, ctx, () => {}, () => {}, storage, () => "fixed"); await controller.load(); return { controller, transport, values, storage, calls };
}
function enter(controller) { controller.edit(); Object.assign(controller.draft, { label: config.label, options: { team: "T1", app: "A1", channel: "C1", bot: "B1", users: "U1" }, token: "synthetic-private-token", signingSecret: "synthetic-private-signing" }); }
test("uncertain save retains exact identity and private in-memory body but never stores credentials", async () => {
  const attempts = []; let fail = true;
  const s = await setup({ saveDatasetConnection: async (project, id, body) => { attempts.push(structuredClone(body)); if (fail) throw new Error("lost response synthetic-private-token"); return mutation(id, body); } });
  enter(s.controller); await s.controller.save(); assert.ok(s.controller.pending); assert.equal(s.controller.canEdit, false); assert.doesNotMatch([...s.values.values()].join(""), /synthetic-private|"credentials"/); assert.doesNotMatch(s.controller.error, /synthetic-private-token/);
  fail = false; await s.controller.submitPending(); assert.deepEqual(attempts[0], attempts[1]); assert.equal(s.controller.pending, null); assert.equal(s.values.size, 0);
});
test("a restarted editor recovers the exact saved receipt without credentials or another mutation", async () => {
  let accepted;
  const first = await setup({ saveDatasetConnection: async (project, id, body) => { accepted = mutation(id, body); throw new Error("response lost"); } }); enter(first.controller); await first.controller.save();
  const second = await setup({ saveDatasetConnection: async () => assert.fail("Recovery must not resave"), datasetConnectionStatus: async (project, id, request) => ({ schema_version: "1.0.0", project, connection_id: id, request, state: "saved", receipt: accepted }) }, first.values, { ...context, policy: { ...context.policy, can_manage: false } });
  assert.ok(second.controller.pending); await second.controller.recover(); assert.equal(second.controller.pending, null); assert.equal(second.values.size, 0);
});
test("missing receipt after reload requires original credential re-entry and reuses public request identity", async () => {
  const first = await setup({ saveDatasetConnection: async () => { throw new Error("not reached"); } }); enter(first.controller); await first.controller.save(); const original = structuredClone(first.controller.pending);
  const second = await setup({ datasetConnectionStatus: async (project, id, request) => ({ schema_version: "1.0.0", project, connection_id: id, request, state: "missing", receipt: null }) }, first.values);
  await second.controller.recover(); assert.equal(second.controller.needsReentry, true); assert.equal(second.calls.length, 0);
  second.controller.recoveryToken = "synthetic-private-token"; second.controller.recoverySigningSecret = "synthetic-private-signing"; await second.controller.retryWithCredentials();
  assert.equal(second.calls[0].body.request, original.body.request); assert.deepEqual(second.calls[0].body.config, original.body.config); assert.equal(second.controller.pending, null);
});
test("wrong connection/request/config/revision receipts preserve uncertain identity", async () => {
  for (const alter of [r => r.project = "another", r => r.request = "another", r => r.connection.id = "another", r => r.connection.revision = 9, r => r.connection.config.label = "Changed"]) {
    const s = await setup({ saveDatasetConnection: async (project, id, body) => { const result = mutation(id, body); alter(result); return result; } }); enter(s.controller); await s.controller.save(); assert.ok(s.controller.pending); assert.match(s.controller.error, /not confirmed/);
  }
});
test("definitive failure retains fields and private entry, while changed destinations cannot reuse saved credentials", async () => {
  const s = await setup({ datasetConnections: async () => ({ project: "project-a", connections: [row()], can_manage: true }), saveDatasetConnection: async () => { throw Object.assign(new Error("validation failed"), { status: 400 }); } });
  s.controller.edit(row()); s.controller.draft.label = "Keep label"; await s.controller.save(); assert.equal(s.controller.pending, null); assert.equal(s.controller.draft.label, "Keep label");
  s.controller.draft.options.channel = "C2"; await s.controller.save(); assert.match(s.controller.error, /requires entering its credentials again/);
});
test("credential text cannot be copied into persisted public configuration", async () => {
  const s = await setup(); enter(s.controller); s.controller.draft.label = s.controller.draft.token; await s.controller.save(); assert.equal(s.calls.length, 0); assert.equal(s.values.size, 0); assert.match(s.controller.error, /private credential fields/);
});
test("a disposed account scope cannot apply a late save receipt to a new editor", async () => {
  let reply; const s = await setup({ saveDatasetConnection: (project, id, body) => new Promise(resolve => { reply = () => resolve(mutation(id, body)); }) }); enter(s.controller); const pending = s.controller.save(); s.controller.dispose(); reply(); await pending; assert.equal(s.values.size, 1); assert.equal(s.controller.active, false);
});
test("failed or stale tests never become a generic connected state", async () => {
  const failed = { ...row(), last_test: { revision: 1, checked_at: 10, status: "failed", summary: "Synthetic test failed; no request sent" } };
  const s = await setup({ datasetConnections: async () => ({ project: "project-a", connections: [failed], can_manage: true }), testDatasetConnection: async () => ({ project: "project-a", connection: failed }) });
  await s.controller.test(row()); assert.match(s.controller.notice, /test failed/); s.transport.testDatasetConnection = async () => ({ project: "project-a", connection: { ...failed, revision: 2 } }); await s.controller.test(row()); assert.match(s.controller.error, /tested connection revision/);
});

test("a confirmed in-flight save cannot be resent until recovery reports it missing", async () => {
  let calls = 0, state = "pending";
  const s = await setup({ saveDatasetConnection: async () => { calls++; throw new Error("lost response"); }, datasetConnectionStatus: async (project,id,request) => ({schema_version:"1.0.0",project,connection_id:id,request,state,receipt:null}) });
  enter(s.controller); await s.controller.save(); await s.controller.recover(); assert.equal(s.controller.canRetry, false); await s.controller.submitPending(); assert.equal(calls,1);
  state="missing"; await s.controller.recover(); assert.equal(s.controller.canRetry,true); await s.controller.submitPending(); assert.equal(calls,2);
  s.controller.recoveryToken="private-reentry";s.controller.recoverySigningSecret="private-signing";s.controller.dispose();assert.equal(s.controller.recoveryToken,"");assert.equal(s.controller.recoverySigningSecret,"");assert.equal(s.controller.draft.token,"");
});

test("switching collaborators keeps a changed private draft until explicit save or cancel",async()=>{
 const s=await setup();enter(s.controller);const original=s.controller.draft;s.controller.edit({...row(),id:"other-collaborator"});assert.equal(s.controller.draft,original);assert.equal(s.controller.draft.token,"synthetic-private-token");assert.match(s.controller.notice,/current changes are kept/);s.controller.cancel();s.controller.edit({...row(),id:"other-collaborator"});assert.equal(s.controller.draft.id,"other-collaborator");assert.equal(s.controller.draft.token,"");
});
