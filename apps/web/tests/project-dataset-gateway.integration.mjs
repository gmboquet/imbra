// Opt-in: IMBRA_PLATFORM_CHECKOUT explicitly identifies test-only Python fixtures.
// Production imports only this application's pinned contracts and gateway.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { WorkspaceGateway } from "../dist/src/workspace-gateway.js";

test("production gateway reaches real dataset WSGI routes and recovers one synthetic send", {
  skip: !process.env.IMBRA_PLATFORM_CHECKOUT, timeout: 25_000,
}, async () => {
  const root = process.env.IMBRA_PLATFORM_CHECKOUT;
  const child = spawn(join(root, ".venv/bin/python"), ["tests/project_dataset_http_fixture.py"], {
    cwd: root, env: { ...process.env, PYTHONPATH: "src:tests" }, stdio: ["ignore", "pipe", "pipe"],
  });
  const lines = createInterface({ input: child.stdout });
  let errors = ""; child.stderr.on("data", chunk => { errors += chunk.toString(); });
  try {
    const startup = await Promise.race([
      once(lines, "line").then(([line]) => JSON.parse(line)),
      once(child, "exit").then(() => { throw new Error(`Fixture exited: ${errors}`); }),
    ]);
    let lose = false;
    const transport = async (...args) => {
      const response = await fetch(...args);
      if (lose) { lose = false; await response.arrayBuffer(); throw new Error("Synthetic lost acknowledgement"); }
      return response;
    };
    const gateway = new WorkspaceGateway(startup.url, () => "test-only-workspace-credential-00000001", transport);
    assert.ok((await gateway.policy()).extensions["imbra.workspace:capabilities"].includes("project-dataset-gathering-v1"));
    assert.equal((await gateway.datasetList("project")).items.length, 1);
    assert.equal((await gateway.datasetRead("project", "dataset")).revision, 1);
    assert.equal((await gateway.datasetRecords("project", "dataset", "versions")).items.length, 0);
    assert.ok((await gateway.datasetEvents("project", "dataset")).items.length);
    assert.equal((await gateway.datasetExchangeDestinations("project")).destinations[0].id, "fixture");
    const prepare = gateway.prepareDatasetExchangeRequest({ schema_version: "1.0.0", extensions: {}, collection: "dataset", request: "gateway-prepare", action: "prepare", body: startup.prepare_body });
    const prepared = await gateway.datasetExchangeSubmit("project", prepare);
    assert.equal(prepared.outcome, "accepted");
    const delivery = prepared.accepted.record.id;
    assert.equal((await gateway.datasetExchangeRead("project", "dataset", delivery)).delivery.id, delivery);
    const send = gateway.prepareDatasetExchangeRequest({ schema_version: "1.0.0", extensions: {}, collection: "dataset", request: "gateway-send", action: "send", body: { expected_revision: (await gateway.datasetRead("project", "dataset")).revision, delivery } });
    lose = true;
    await assert.rejects(gateway.datasetExchangeSubmit("project", send), /lost acknowledgement/);
    const recovered = await gateway.datasetExchangeStatus("project", send);
    assert.equal(recovered.state, "accepted");
    assert.deepEqual(await gateway.datasetExchangeSubmit("project", send), { ...recovered.receipt, extensions: {} });
    const read = await gateway.datasetExchangeRead("project", "dataset", delivery);
    assert.ok(["sent", "responded"].includes(read.delivery.state));
    assert.equal((await gateway.datasetList("project")).items.length, 1);
  } finally {
    lines.close();
    if (child.exitCode === null && child.signalCode === null) { child.kill("SIGTERM"); await once(child, "exit"); }
  }
});
