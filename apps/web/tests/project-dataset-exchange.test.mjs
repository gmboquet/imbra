import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createProjectDatasetExchangeTransport, ProjectDatasetExchange, exchangeRequestDigest } from "../dist/src/project-dataset-exchange.js";
import { validate } from "../../client-contracts/typescript/dist/schema-validation.js";

// Synthetic protocol fixtures exercise UI recovery; production transport always
// receives the separately pinned decoder, never this test request helper.
const ref = { artifact_id: "native", schema_id: "fixture.csv", schema_version: "1.0.0", content_sha256: "b".repeat(64), size_bytes: 12, media_type: "text/csv" };
const detail = () => ({ schema_version: "1.0.0", project: "project", collection: "collection", revision: 1, plan_revision: 1, plan_digest: "a".repeat(64), task: "gather", spec_digest: "c".repeat(64), current_plan: true, stale_reason: null, can_contribute: true, can_review: true, counts: {}, spec: { title: "Research", purpose: "Gather evidence", requirements: [{ id: "temperature", statement: "Temperature coverage", acceptance: "State units", expected_fidelity: "native" }], downstream_tasks: [], sources: [ref] } });
const context = () => ({ endpoint: "https://synthetic.invalid/", project: "project", dirty: false, policy: { principal: "owner", account: { account: "account", resources: {} }, can_manage: true, can_dispatch: true, extensions: { "imbra.workspace:capabilities": ["project-dataset-exchange-v1"] } }, plan: { revision: 1, digest: "a".repeat(64), plan: { tasks: [{ id: "gather", title: "Gather" }] } } });
const destination = { id: "collaborator", label: "Synthetic lab", integration: "synthetic-a2a", remote_principal: "lab", mode: "synthetic", can_send: true, can_reconcile: true, limitation: "Synthetic adapter fixture." };
const memory = () => { const data = new Map(); return { data, getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) }; };
const later = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
function request(value) {
  if (!value || value.schema_version !== "1.0.0" || !["prepare", "send", "reconcile"].includes(value.action) || typeof value.request !== "string" || !Number.isSafeInteger(value.body?.expected_revision)) throw new Error("Invalid typed request");
  if (value.action === "prepare" && (!value.body.requirement_ids?.length || !value.body.instruction)) throw new Error("Invalid prepare fields");
  return structuredClone(value);
}
function setup(storage = memory(), ctx = context()) {
  let id = 0, changed = 0;
  const calls = [], receipts = new Map(), live = { detail: detail(), readback: null, lost: false, reject: false, sendUncertain: false };
  const transport = {
    prepareDatasetExchangeRequest: request,
    datasetExchangeDestinations: async project => ({ schema_version: "1.0.0", project, destinations: [structuredClone(destination)] }),
    datasetExchangeRead: async () => { if (!live.readback) throw new Error("Missing preparation"); return structuredClone(live.readback); },
    datasetExchangeStatus: async (project, value) => {
      calls.push({ method: "status", value: structuredClone(value) });
      const receipt = receipts.get(value.request) ?? null;
      return { schema_version: "1.0.0", account: "account", project, collection: value.collection, action: value.action, request: value.request, request_body: value.body, request_digest: await exchangeRequestDigest("account", project, value), state: receipt?.outcome ?? "missing", receipt: structuredClone(receipt) };
    },
    datasetExchangeSubmit: async (project, value) => {
      calls.push({ method: "submit", value: structuredClone(value) });
      if (!receipts.has(value.request)) {
        let accepted = null;
        const digest = await exchangeRequestDigest("account", project, value);
        if (!live.reject) {
          live.detail.revision++;
          if (value.action === "prepare") {
            const body = value.body;
            const document = { schema: "urn:imbra:dataset-request:1", operation: body.operation, binding: { project, collection: value.collection, plan_revision: 1, plan_digest: "a".repeat(64), task: "gather", content_revision: body.expected_revision }, instruction: body.instruction, requirement_ids: body.requirement_ids, native_refs: body.native_refs };
            const delivery = { project, collection: value.collection, id: `delivery:${body.operation}`, operation: body.operation, integration: destination.integration, remote_principal: destination.remote_principal, plan_revision: 1, plan_digest: "a".repeat(64), task: "gather", digest: "d".repeat(64), artifact: ref, state: "prepared", message: null, remote_task: null, conversation: null, error: null };
            live.readback = { schema_version: "1.0.0", collection: structuredClone(live.detail), delivery, destination, request_document: document };
            accepted = { schema_version: "1.0.0", project, collection: value.collection, revision: live.detail.revision, request: "prepare:internal", action: "delivery", record: delivery, event_sequence: 1 };
          } else {
            live.readback.delivery.state = live.sendUncertain ? "uncertain" : "sent";
            live.readback.collection = structuredClone(live.detail);
            accepted = { schema_version: "1.0.0", collection: structuredClone(live.detail), delivery: live.readback.delivery, request_document: live.readback.request_document, action: value.action, request: value.request, request_body: value.body, request_digest: digest, observation: { outcome: live.sendUncertain ? "uncertain" : value.action === "send" ? "sent" : "observed", remote_state: null, contributions_admitted: value.action === "reconcile" ? 2 : 0, error: null } };
          }
        }
        receipts.set(value.request, { schema_version: "1.0.0", account: "account", project, collection: value.collection, action: value.action, request: value.request, request_body: value.body, request_digest: digest, outcome: live.reject ? "rejected" : "accepted", accepted, rejection: live.reject ? { code: "stale_revision", detail: "Reload the current collection.", current_revision: live.detail.revision } : null });
      }
      if (live.lost) { live.lost = false; throw new Error("Synthetic lost acknowledgement"); }
      return structuredClone(receipts.get(value.request));
    },
  };
  const model = new ProjectDatasetExchange(transport, ctx, detail(), () => {}, () => changed++, storage, () => String(++id));
  model.draft = { destination: destination.id, instruction: "Provide original temperature data and coverage.", requirement_ids: ["temperature"], native_refs: [ref] };
  return { model, transport, storage, calls, receipts, live, changed: () => changed };
}
async function prepared() { const fixture = setup(); await fixture.model.load(); assert.equal(await fixture.model.prepare(), true); return fixture; }

test("preparation is separate from explicit Send, with exact immutable recipient and source readback", async () => {
  const f = await prepared();
  assert.equal(f.calls.filter(call => call.method === "submit").length, 1);
  assert.equal(f.model.selected.delivery.state, "prepared");
  assert.deepEqual(f.model.selected.request_document.native_refs, [ref]);
  assert.equal(f.model.canSend, true);
  assert.equal(await f.model.send(), true);
  assert.equal(f.calls.at(-1).value.action, "send");
  assert.equal(f.model.canSend, false);
  assert.equal(await f.model.reconcile(), true);
  assert.equal(f.model.observation.contributions_admitted, 2);
});
test("lost preparation acknowledgement recovers status after reload without creating another operation", async () => {
  const f = setup(); await f.model.load(); f.live.lost = true;
  assert.equal(await f.model.prepare(), false);
  const original = structuredClone(f.model.pending);
  const reloaded = new ProjectDatasetExchange(f.transport, context(), detail(), () => {}, () => {}, f.storage, () => assert.fail("recovery must not create an ID"));
  assert.deepEqual(reloaded.pending, original);
  assert.equal(await reloaded.recover(), true);
  assert.equal(f.calls.filter(call => call.method === "submit").length, 1);
  assert.deepEqual(f.calls.at(-1).value, original);
  assert.equal(reloaded.selected.request_document.operation, original.body.operation);
});
test("pending status resumes only the exact original send identity and an uncertain send offers Check response", async () => {
  const f = await prepared(); f.live.sendUncertain = true;
  const mutate = f.transport.datasetExchangeSubmit;
  let lost = true;
  f.transport.datasetExchangeSubmit = async (...args) => { if (lost) { lost = false; throw Error("Disconnected before confirmation"); } return mutate(...args); };
  assert.equal(await f.model.send(), false);
  const original = structuredClone(f.model.pending);
  assert.equal(await f.model.recover(), true);
  assert.deepEqual(f.calls.at(-1).value, original);
  assert.equal(f.model.canSend, false); assert.equal(f.model.canReconcile, true);
  assert.equal(await f.model.send(), false);
});
test("typed definitive rejection retains an editable draft and explicit retry uses a fresh request", async () => {
  const f = setup(); await f.model.load(); f.live.reject = true;
  const draft = structuredClone(f.model.draft);
  assert.equal(await f.model.prepare(), false); assert.equal(f.model.pending, null); assert.deepEqual(f.model.draft, draft);
  assert.match(f.model.notice, /ready to edit/);
  const first = f.calls.at(-1).value.request;
  f.live.reject = false; assert.equal(await f.model.prepare(), true);
  assert.notEqual(f.calls.at(-1).value.request, first);
});
test("HTTP errors and wrong account, request body or digest never clear pending intent", async () => {
  for (const change of [value => ({ ...value, account: "other" }), value => ({ ...value, request_digest: "0".repeat(64) }), value => ({ ...value, request_body: { ...value.request_body, instruction: "changed" } }), () => { throw Error("HTTP 400 response validation after commit"); }]) {
    const f = setup(); await f.model.load(); const mutate = f.transport.datasetExchangeSubmit;
    f.transport.datasetExchangeSubmit = async (...args) => change(await mutate(...args));
    assert.equal(await f.model.prepare(), false); assert.ok(f.model.pending); assert.match(f.model.error, /not confirmed/);
  }
});
test("storage and pinned request refusal happen before any transport mutation", async () => {
  for (const broken of [f => { f.storage.setItem = () => { throw Error("Full storage"); }; }, f => { f.transport.prepareDatasetExchangeRequest = () => { throw Error("Pinned decoder rejected"); }; }]) {
    const f = setup(); await f.model.load(); broken(f);
    assert.equal(await f.model.prepare(), false); assert.equal(f.calls.length, 0); assert.equal(f.model.pending, null); assert.match(f.model.error, /Nothing was sent/);
  }
});
test("capability, current saved plan and configured permissions gate new effects", async () => {
  for (const change of [f => { f.model.context.policy.extensions = {}; }, f => { f.model.context.dirty = true; }, f => { f.model.detail.current_plan = false; }, f => { f.model.context.policy.can_manage = false; }, f => { f.model.destinations[0].can_send = false; }]) {
    const f = setup(); await f.model.load(); change(f);
    assert.equal(await f.model.prepare(), false); assert.equal(f.calls.length, 0);
  }
});
test("mismatched immutable request readback disables sending while retaining prepared identity", async () => {
  for (const change of [value => { value.request_document.instruction = "Different request"; }, value => { value.destination.remote_principal = "other"; }, value => { value.request_document.native_refs = []; }]) {
    const f = setup(); await f.model.load(); const read = f.transport.datasetExchangeRead;
    f.transport.datasetExchangeRead = async (...args) => { const value = await read(...args); change(value); return value; };
    assert.equal(await f.model.prepare(), true); assert.equal(f.model.canSend, false); assert.ok(f.model.selectedDelivery); assert.equal(f.model.pending, null);
    assert.equal(await f.model.send(), false);
  }
});
test("pending storage is isolated by endpoint, account, principal, project and collection", async () => {
  const f = setup(); await f.model.load(); f.live.lost = true; await f.model.prepare();
  for (const mutate of [c => { c.endpoint = "https://other.invalid/"; }, c => { c.policy.account.account = "other"; }, c => { c.policy.principal = "other"; }, c => { c.project = "other"; }]) {
    const ctx = context(); mutate(ctx); const record = { ...detail(), project: ctx.project };
    const model = new ProjectDatasetExchange(f.transport, ctx, record, () => {}, () => {}, f.storage);
    assert.equal(model.pending, null);
  }
  const model = new ProjectDatasetExchange(f.transport, context(), { ...detail(), collection: "other" }, () => {}, () => {}, f.storage);
  assert.equal(model.pending, null);
});
test("duplicate clicks and disposal cannot launch or apply a second action", async () => {
  const f = setup(); await f.model.load();
  const [first, second] = await Promise.all([f.model.prepare(), f.model.prepare()]);
  assert.equal(first, true); assert.equal(second, false); assert.equal(f.calls.length, 1);
  const delayed = later(), mutate = f.transport.datasetExchangeSubmit;
  f.transport.datasetExchangeSubmit = async (...args) => { const receipt = await mutate(...args); await delayed.promise; return receipt; };
  const sending = f.model.send();
  while (!f.model.pending) await new Promise(resolve => setTimeout(resolve, 0));
  f.model.dispose(); delayed.resolve(); await sending;
  assert.ok(f.model.pending); assert.equal(f.changed(), 1);
});
test("transport binds named pinned definitions and scoped routes at every boundary", async () => {
  const calls = [], definitions = [];
  const gateway = { serviceRequest: async (path, decode, body) => { calls.push({ path, body }); return decode({ synthetic: true }); } };
  const transport = createProjectDatasetExchangeTransport(gateway, (value, definition) => { definitions.push(definition); return value; });
  const submission = { schema_version: "1.0.0", extensions: {}, collection: "collection", action: "send", request: "id", body: { expected_revision: 2, delivery: "delivery" } };
  transport.prepareDatasetExchangeRequest(submission);
  await transport.datasetExchangeDestinations("project / one"); await transport.datasetExchangeRead("project / one", "collection", "delivery"); await transport.datasetExchangeSubmit("project / one", submission); await transport.datasetExchangeStatus("project / one", submission);
  assert.ok(calls.every(call => call.path.startsWith("v1/projects/project%20%2F%20one/datasets/exchange/")));
  assert.deepEqual(definitions, ["dataset_exchange_submission_request", "dataset_exchange_destinations", "dataset_exchange_read_request", "dataset_exchange_read_result", "dataset_exchange_submission_request", "dataset_exchange_submission_receipt", "dataset_exchange_status_request", "dataset_exchange_status_result"]);
});
test("actual canonical prepare, send, reconcile and rejection receipts recover through the pinned decoder", async () => {
  const schema = JSON.parse(readFileSync(new URL("fixtures/project-dataset/schema.json", import.meta.url)));
  const cases = JSON.parse(readFileSync(new URL("fixtures/project-dataset/roundtrip.json", import.meta.url))).cases;
  const fixture = (name, definition) => structuredClone(cases.find(item => item.name === name && item.definition === definition).value);
  const decode = (value, definition) => {
    const errors = validate(value, { schemaFile: "project-dataset.schema.json", pointer: `#/$defs/${definition}`, store: { load: () => schema } });
    assert.deepEqual(errors, [], definition); return structuredClone(value);
  };
  for (const name of ["exchange-prepare", "exchange-send", "exchange-reconcile", "exchange-stale"]) {
    const submission = decode(fixture(name, "dataset_exchange_submission_request"), "dataset_exchange_submission_request");
    const receipt = decode(fixture(name, "dataset_exchange_submission_receipt"), "dataset_exchange_submission_receipt");
    const base = fixture("exchange-read", "dataset_exchange_read_result");
    const ctx = context(); ctx.plan.digest = base.collection.plan_digest;
    const storage = memory();
    let model;
    const gateway = { serviceRequest: async (path, decoder, body) => {
      if (path.endsWith("/status")) { assert.deepEqual(body, submission); return decoder(fixture(`${name}-${receipt.outcome}`, "dataset_exchange_status_result")); }
      if (path.endsWith("/destinations")) return decoder(fixture("exchange-destinations", "dataset_exchange_destinations"));
      if (path.endsWith("/read")) return decoder(base);
      assert.fail("Terminal receipt recovery must not submit another action");
    } };
    const transport = createProjectDatasetExchangeTransport(gateway, decode);
    model = new ProjectDatasetExchange(transport, ctx, base.collection, () => {}, () => {}, storage, () => assert.fail("No new identity on recovery"));
    model.pending = submission;
    if (submission.action !== "prepare") { model.selected = base; model.selectedDelivery = base.delivery.id; }
    model.saveDraft();
    const restored = new ProjectDatasetExchange(transport, ctx, base.collection, () => {}, () => {}, storage);
    assert.equal(await exchangeRequestDigest(receipt.account, receipt.project, submission), receipt.request_digest);
    assert.equal(await restored.recover(), receipt.outcome === "accepted");
    assert.equal(restored.pending, null);
    if (name === "exchange-prepare") assert.deepEqual(restored.selected.request_document, base.request_document);
    if (name === "exchange-stale") assert.match(restored.notice, /ready to edit/);
  }
});
test("older readback cannot reopen Send after a confirmed send result", async () => {
  const f = await prepared(), stale = structuredClone(f.live.readback);
  f.transport.datasetExchangeRead = async () => stale;
  assert.equal(await f.model.send(), true);
  assert.equal(f.model.selected.delivery.state, "sent");
  assert.equal(f.model.canSend, false); assert.equal(f.model.canReconcile, false);
  assert.match(f.model.error, /older collection revision/);
});
test("terminal rejection awaits collection refresh and preserves the editable draft", async () => {
  const f = setup(), refresh = later(); await f.model.load(); f.live.reject = true;
  f.model.update(context(), detail(), () => refresh.promise);
  const work = f.model.prepare();
  while (!f.model.notice) await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(f.model.busy, true); assert.equal(f.model.canPrepare, false); assert.equal(f.model.pending, null);
  f.model.update(context(), { ...detail(), revision: 2 }, () => {});
  refresh.resolve(); await work;
  assert.equal(f.model.canPrepare, true); assert.equal(f.model.detail.revision, 2);
  assert.equal(f.model.draft.instruction, "Provide original temperature data and coverage.");
});
test("prepared wire instruction includes selected scientific criteria without adding unrelated requirements", async () => {
  const f = setup(); await f.model.load();
  f.model.detail.spec.requirements.push({ id: "unrelated", statement: "Unrequested sensor channel", acceptance: "Other acceptance", expected_fidelity: "lossless" });
  const draft = f.model.draft.instruction;
  assert.equal(await f.model.prepare(), true);
  const sent = f.calls.find(call => call.method === "submit").value.body.instruction;
  assert.ok(sent.startsWith(draft));
  assert.match(sent, /Requirement temperature: Temperature coverage/);
  assert.match(sent, /Acceptance: State units/);
  assert.match(sent, /Expected fidelity: native/);
  assert.doesNotMatch(sent, /Unrequested sensor channel/);
  assert.equal(f.model.selected.request_document.instruction, sent);
  assert.equal(f.model.draft.instruction, draft);
});
test("oversized requirement context is refused before pending identity or transport and preserves all draft text", async () => {
  const f = setup(); await f.model.load();
  f.model.draft.instruction = "Research instruction ".repeat(170);
  f.model.detail.spec.requirements[0].acceptance = "Exact acceptance detail ".repeat(100);
  const original = structuredClone(f.model.draft);
  assert.equal(await f.model.prepare(), false);
  assert.equal(f.model.pending, null); assert.equal(f.calls.length, 0);
  assert.deepEqual(f.model.draft, original); assert.match(f.model.error, /4,000 characters/);
});

test("storage exhaustion preserves the exact send for status-first recovery",async()=>{
  const f=await prepared(); const submit=f.transport.datasetExchangeSubmit;
  f.transport.datasetExchangeSubmit=async()=>{throw Object.assign(new Error("insufficient storage_bytes in project:project"),{code:"resource_exhausted"});};
  assert.equal(await f.model.send(),false); const pending=structuredClone(f.model.pending);
  assert.match(f.model.error,/insufficient storage allowance/); assert.match(f.model.error,/Recover the saved request/); assert.doesNotMatch(f.model.error,/storage_bytes/);
  f.transport.datasetExchangeSubmit=submit; assert.equal(await f.model.recover(),true);
  const last=f.calls.slice(-2); assert.equal(last[0].method,"status"); assert.equal(last[1].method,"submit"); assert.deepEqual(last[0].value,pending); assert.deepEqual(last[1].value,pending);
});
