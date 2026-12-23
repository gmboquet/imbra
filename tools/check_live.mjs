/** Exercise an installed Imbra build through Chromium and save a fresh, private RSI study. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const [release, destination] = process.argv.slice(2);
const { IMBRA_WRITER_MODEL: writer, IMBRA_PLAYWRIGHT_MODULE: modulePath,
        IMBRA_BROWSER_EXECUTABLE: executablePath, IMBRA_MODEL_DIR: snapshot } = process.env;
if (!release || !destination || !writer || !snapshot) {
  throw Error("Set IMBRA_WRITER_MODEL and IMBRA_MODEL_DIR, then pass the installed package directory and a new output directory.");
}
const { chromium } = await import(modulePath ? pathToFileURL(resolve(modulePath)).href : "playwright");
process.umask(0o077);
const root = resolve(destination);
const workspace = join(root, "workspace");
const data = join(root, "data");
mkdirSync(root);
mkdirSync(workspace);
writeFileSync(join(workspace, "notes.txt"), "The wind speed was 18 m/s at Birch station on Tuesday.\n");
const host = spawn(join(resolve(release), "Open in Browser.command"), [
  "--no-browser", "--seed", "47200", "--workspace", workspace,
  "--model-dir", resolve(snapshot), "--writer-model", writer,
], {
  cwd: root, stdio: ["ignore", "pipe", "inherit"],
  env: { HOME: process.env.HOME, PATH: "/usr/bin:/bin", TMPDIR: process.env.TMPDIR,
         IMBRA_LEAN: process.env.IMBRA_LEAN, IMBRA_HOME: data, HF_HUB_OFFLINE: "1" },
});
let startup = "";
host.stdout.on("data", chunk => { startup += chunk; });
let browser;
try {
  for (let i = 0; i < 900 && !startup.includes("\n") && host.exitCode === null; i++) await sleep(100);
  const origin = startup.match(/^IMBRA_READY (http:\/\/127\.0\.0\.1:\d+)\/$/m)?.[1];
  assert.ok(origin, "Launcher did not start");
  browser = await chromium.launch({ headless: true, executablePath });
  const page = await browser.newPage({ viewport: { width: 1260, height: 834 }, acceptDownloads: true });
  const errors = [];
  await page.route("**/*", route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    errors.push("Unexpected external browser request");
    return route.abort();
  });
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(30000);
  const chat = selector => page.frameLocator("#verified-chat").locator(selector);
  const ready = () => chat('#composer[aria-busy="false"]').waitFor({ timeout: 240000 });
  async function send(text) {
    await ready();
    await chat("#message").fill(text);
    await chat("#send").click();
  }
  async function verified(text) {
    const count = await chat(".exchange").count();
    await send(text);
    await chat(".exchange").nth(count).waitFor({ timeout: 300000 });
    await chat('.evidence[data-state="verified"]').last().waitFor({ timeout: 300000 });
    await ready();
    assert.equal(await chat(".exchange").nth(count).locator(".evidence").getAttribute("data-state"), "verified");
    console.log("Verified", text);
  }
  async function download(button, name) {
    const transfer = page.waitForEvent("download");
    await chat(button).last().click();
    await (await transfer).saveAs(join(root, name));
  }

  await page.goto(origin + "/");
  await ready();
  assert.equal((await page.request.get(origin + "/__imbra/local")).status(), 403);
  await send("Run our RSI experiments");
  await page.locator(".rsi-controls .rsi-primary:visible").first().click();
  await page.locator(".rsi-prompt .rsi-primary").click();
  console.log("Started fresh RSI collection, training and held-out evaluation");
  await page.locator("#tab-admin").click();
  const model = page.locator("#local-model");
  assert.equal(await model.inputValue(), writer);
  for (const choice of ["SmolLM2-135M", writer]) {
    await model.selectOption(choice);
    await page.locator("#local-model:enabled").waitFor();
    assert.equal(await chat("#model").textContent(), choice);
  }
  await page.locator("#tab-messenger").click();
  await chat("#new-chat").click();
  await verified("Is 36 km/h equal to 10 m/s?");
  await verified("Write a proof of theorem flip (p q : Prop) : p ∧ q → q ∧ p");
  await download(".download-proof", "Checked.lean");

  await send("Write a summary of notes.txt to findings.md");
  await page.locator("#task-allow").click();
  const done = page.locator('.task-row[data-status="completed"]');
  await done.first().waitFor({ timeout: 180000 });
  assert.match(readFileSync(join(workspace, "findings.md"), "utf8"), /18/);
  await page.locator("#task-close").click();
  await send("Add notes.txt to my knowledge store");
  await done.nth(1).waitFor();
  assert.match(readFileSync(join(workspace, "knowledge/store.json"), "utf8"), /notes\.txt/);
  await page.locator("#task-remove").click();
  await page.locator("#task-close").click();
  console.log("Completed writing and indexing under one approval. Disconnected the folder.");

  const deadline = Date.now() + 3600000;
  let job;
  do {
    const response = await page.request.get(origin + "/__imbra/rsi/jobs", { headers: { "X-Imbra-Client": "rsi" } });
    assert.equal(response.status(), 200);
    [job] = (await response.json()).jobs;
    if (job.status !== "running") break;
    await sleep(5000);
  } while (Date.now() < deadline);
  assert.equal(job.status, "completed");
  const runs = join(data, "runs");
  const ids = readdirSync(runs);
  assert.equal(ids.length, 1);
  const dir = join(runs, ids[0]);
  const receipt = JSON.parse(readFileSync(join(dir, "verified-receipt.json")));
  assert.equal(receipt.mode, "enforce");
  assert.equal(receipt.eligible, true);
  assert.equal(receipt.verified_rows, 80);
  assert.equal(receipt.digest, createHash("sha256").update(readFileSync(join(dir, "results/manifest.json"))).digest("hex"));
  console.log("Verified", receipt.verified_rows, "rows", receipt.digest);
  await chat("#new-chat").click();
  await verified("Construct a V&V certificate for my latest RSI experiment");
  await download(".download-certificate", "Certificate.zip");
  await page.screenshot({ path: join(root, "Verified.png") });
  assert.deepEqual(errors, []);
  console.log("Live workbench passed. Evidence saved in", root);
} finally {
  await browser?.close();
  if (host.exitCode === null && !host.signalCode) {
    const exited = once(host, "exit");
    host.kill("SIGINT");
    await exited;
  }
}
