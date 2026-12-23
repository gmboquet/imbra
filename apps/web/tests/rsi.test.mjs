import test from "node:test";
import assert from "node:assert/strict";
import { jobEndpoint, jobsPreview, MAX_RSI_BYTES, readRSI, rsiPreview } from "../dist/src/rsi.js";
import { installFakeDOM, observedCount } from "./dom-fixture.mjs";

const trial = () => ({
  schema:"imbra.rsi.report/v1", cards:[{
    id:"lab-01", kind:"experiment", status:"recorded", title:"Synthetic test",
    facts:[{label:"Split",value:"development"}],
    metrics:[{name:"Accuracy",value:0.25,unit:"fraction",group:"baseline"}],
    steps:[{step:1,action:"sample",status:"failed",repair_of:0},
           {step:2,action:"repeat",status:"completed",repair_of:1}],
    warnings:["Repeated sample"],
  }],
});

test("RSI retains recorded failures, repairs, units and comparison groups",()=>{
  const doc = trial();
  assert.deepEqual(readRSI(JSON.stringify(doc)), doc.cards);
});

test("RSI rejects duplicate records, nonfinite numbers, ambiguous keys and forward repairs",()=>{
  const text = JSON.stringify(trial());
  for(const broken of [text.replace('"id":','"id":"earlier","id":'), text.replace("0.25","1e600"),
    text.replace("report/v1","report/v2"),text.replace('"repair_of":1','"repair_of":2')]){
    assert.throws(()=>readRSI(broken), /RSI/);
  }
  for(const mutate of [x=>x.cards.push(x.cards[0]), x=>x.cards[0].metrics[0].unit="",
      x=>x.cards[0].steps[1].step=5,x=>x.cards[0].metrics=Array(501).fill(x.cards[0].metrics[0])]){
    const doc=trial(); mutate(doc);
    assert.throws(()=>readRSI(JSON.stringify(doc)), /RSI/);
  }
});

test("job controls have no network target on a public site or a file preview",()=>{
  for(const url of ["file:///demo.html","https://public.example","https://127.0.0.1","http://127.0.0.1.example"])
    assert.equal(jobEndpoint(new URL(url)),null);
  assert.equal(jobEndpoint(new URL("http://127.0.0.1:8812")), "/__imbra/rsi/jobs");
  assert.equal(jobEndpoint(new URL("tauri://localhost")), "http://127.0.0.1:8733/__imbra/rsi/jobs");
});

const content = node => [node.textContent, ...node.children.map(content)].join(" ").trim();
const byName = (root, name) => root.querySelectorAll("button").find(control => control.textContent === name);
const turn = () => new Promise(resolve => setImmediate(resolve));

test("reports enforce the size limit on UTF-8 bytes", () => {
  const text = JSON.stringify({...trial(), padding:"分".repeat(Math.ceil(MAX_RSI_BYTES / 3))});
  assert.ok(text.length < MAX_RSI_BYTES);
  assert.throws(() => readRSI(text), /RSI/);
});

test("RSI compares compatible measures, preserves unmatched values and filters steps independently", () => {
  installFakeDOM();
  const doc = trial();
  const a = doc.cards[0];
  const b = {...a, title:"Synthetic follow-up", id:"lab-02", status:"partial",
    metrics:[{...a.metrics[0], value:0.35, group:"test"}, {...a.metrics[0], value:35, unit:"percent"}],
    steps:[]};
  const report = rsiPreview([a,b]);
  const [, compare] = report.querySelectorAll("select");
  assert.equal(compare.children[1].disabled, true);
  compare.value = b.id;
  compare.dispatch("change");
  const rows = report.querySelector(".rsi-metrics").querySelector("tbody").children;
  assert.equal(rows.length, 2);
  assert.match(content(rows[0]), /Accuracy.*0.25.*fraction.*baseline.*0.35.*fraction.*test/);
  assert.match(content(rows[1]), /—.*35.*percent/);
  assert.match(content(report), /Incomplete record/);
  assert.equal(report.querySelector(".rsi-warnings").children.length, 1);
  const filter = report.querySelector(".rsi-filter-metrics");
  filter.value = "percent";
  filter.dispatch("input");
  byName(report, "Decisions and outcomes").dispatch("click");
  assert.equal(report.querySelector(".rsi-metrics").parentElement.hidden, true);
  assert.match(content(report.querySelector(".rsi-steps")), /failed.*repeat.*completed.*Repairs step 1/);
  byName(report, "Metrics").dispatch("click");
  assert.equal(report.querySelector(".rsi-metrics").querySelector("tbody").children.length, 1);
  assert.equal(filter.value, "percent");
});

test("large reports filter by facts without changing the selected experiment or losing later rows", () => {
  installFakeDOM();
  const [base] = trial().cards;
  const studies = Array.from({length:10}, (_, i) => ({
    ...base, id:"study-"+i, facts:[{label:"Sensor",value:"type-"+i}],
    metrics:Array.from({length:72}, (_, j) => ({...base.metrics[0], name:"Measured "+j})),
  }));
  const report = rsiPreview(studies);
  const search = report.querySelector("input");
  const primary = report.querySelector("select");
  search.value = "type-9";
  search.dispatch("input");
  assert.deepEqual(primary.children.map(option => option.value), ["study-0","study-9"]);
  assert.equal(primary.value,"study-0");
  const body = report.querySelector(".rsi-metrics").querySelector("tbody");
  assert.equal(body.children.length,40);
  byName(report, "Show more rows").dispatch("click");
  assert.equal(body.children.length,72);
});

function jobView(t, handler) {
  const { FakeElement } = installFakeDOM();
  Object.defineProperty(FakeElement.prototype, "lastElementChild", {configurable:true, get() { return this.children.at(-1); }});
  FakeElement.prototype.contains = function (child) {
    for (let at = child; at; at = at.parentElement) if (at === this) return true;
    return false;
  };
  FakeElement.prototype.replaceWith = function (node) { this.before(node); this.remove(); };
  FakeElement.prototype.click = function () { this.dispatch("click"); };
  t.mock.method(globalThis, "fetch", handler);
  const host = document.createElement("div");
  const report = jobsPreview("/__imbra/rsi/jobs");
  host.append(report);
  t.after(async () => { host.replaceChildren(); await turn(); });
  return report;
}

const training = {
  id:"train", title:"Train estimator", kind:"train", status:"failed", attempt:1,
  exit_code:75, can_start:false, can_resume:true,
};

test("local jobs require confirmation, preserve focus on refresh and load the completed report", async t => {
  let accepted = false;
  const posts = [];
  const report = jobView(t, async (url, options) => {
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    if (options.method === "POST") {
      posts.push(JSON.parse(options.body));
      assert.equal(options.headers["X-Imbra-Session"], "example");
      accepted = true;
      return new Response("", {status:202});
    }
    assert.equal(options.headers["X-Imbra-Client"], "rsi");
    if (url.endsWith("/report")) return Response.json(trial());
    const evaluate = {id:"eval", title:"Score record", kind:"evaluate", attempt:0,
      status:"ready", can_start:false, can_resume:false, exit_code:null, blocked:training.id};
    return Response.json({session:"example", report:accepted, jobs:accepted
      ? [{...training, status:"completed", can_resume:false, exit_code:0, attempt:2}]
      : [training, evaluate]});
  });
  await turn();
  const initial = report.querySelector(".rsi-job");
  assert.match(content(report), /Paused at checkpoint.*Finish “Train estimator” first/);
  assert.equal(byName(report, "Start new attempt"), undefined);
  assert.equal(byName(report, "Start evaluation"), undefined);
  byName(initial, "Resume checkpoint").click();
  const cancel = document.activeElement;
  assert.equal(cancel.textContent, "Cancel");
  byName(report, "Refresh status").click();
  await turn();
  assert.equal(report.querySelector(".rsi-job"), initial);
  assert.equal(document.activeElement, cancel);
  initial.querySelector(".rsi-prompt").dispatch("keydown", {key:"Escape", stopPropagation() {}});
  assert.equal(document.activeElement, byName(initial, "Resume checkpoint"));
  assert.deepEqual(posts, []);
  byName(initial, "Resume checkpoint").click();
  const confirm = byName(initial.querySelector(".rsi-prompt"), "Resume checkpoint");
  confirm.focus();
  confirm.click();
  confirm.click();
  await turn();
  assert.deepEqual(posts, [{id:"train", attempt:1, resume:true}]);
  assert.equal(document.activeElement, report.querySelector(".rsi-job"));
  assert.equal(byName(report, "View results").hidden, false);
  byName(report, "View results").click();
  await turn();
  assert.match(content(report.querySelector(".rsi-study")), /Synthetic test/);
  byName(report, "Back to jobs").click();
  assert.equal(document.activeElement, byName(report, "View results"));
});

test("a stale local job snapshot cannot submit or retry an unconfirmed request", async t => {
  let posts = 0;
  const report = jobView(t, async (_, options) => {
    if (options.method === "POST") {
      posts++;
      return new Response("", {status:409});
    }
    return Response.json({session:"initial", jobs:[training]});
  });
  await turn();
  byName(report, "Resume checkpoint").click();
  const old = byName(report.querySelector(".rsi-prompt"), "Resume checkpoint");
  old.click();
  await turn();
  assert.equal(report.querySelector(".rsi-list").getAttribute("aria-disabled"), "true");
  assert.equal(old.disabled, true);
  assert.match(content(report), /last known status/);
  old.click();
  byName(report, "Refresh status").click();
  await turn();
  assert.equal(report.querySelector(".rsi-list").getAttribute("aria-disabled"), null);
  old.click();
  assert.equal(posts,1);
});

test("closing jobs aborts a pending fetch and releases the observer", async t => {
  const before = observedCount();
  let signal;
  const report = jobView(t, (_, options) => new Promise((_, reject) => {
    signal = options.signal;
    signal.addEventListener("abort", () => reject(new Error()));
  }));
  await turn();
  assert.equal(signal.aborted, false);
  report.remove();
  await turn();
  assert.equal(signal.aborted, true);
  assert.equal(observedCount(), before);
});
