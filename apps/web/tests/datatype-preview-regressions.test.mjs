import assert from "node:assert/strict";
import test from "node:test";
import { DataKindError, readNpy, sliceOf } from "../dist/src/data-kinds.js";
import { DataViewError, mountDataView, parseDelimitedRows, splitRow } from "../dist/src/data-view.js";
import { installFakeDOM } from "./dom-fixture.mjs";

// Preview regressions use synthetic bytes and record canvas commands. They do not claim browser
// pixels, native accessibility, scientific decoding/admission, or live gateway acceptance.
function npy(shape, values, { fortran = false, dtype = "<f8", version = 1, header: supplied } = {}) {
  const header = supplied ?? `{'descr': '${dtype}', 'fortran_order': ${fortran ? "True" : "False"}, 'shape': (${shape.join(", ")}${shape.length === 1 ? "," : ""}), }`;
  const prefix = version === 1 ? 10 : 12;
  const padded = header + " ".repeat((64 - ((prefix + header.length + 1) % 64)) % 64) + "\n";
  const width = dtype === "<f2" ? 2 : 8;
  const bytes = new Uint8Array(prefix + padded.length + width * values.length);
  bytes.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, version, 0]);
  const view = new DataView(bytes.buffer);
  if (version === 1) view.setUint16(8, padded.length, true);
  else view.setUint32(8, padded.length, true);
  bytes.set(new TextEncoder().encode(padded), prefix);
  values.forEach((v, i) => {
    if (width === 2) view.setUint16(prefix + padded.length + i * width, v, true);
    else view.setFloat64(prefix + padded.length + i * width, v, true);
  });
  return bytes;
}

test("Fortran planes keep row/column coordinates and source storage unchanged", () => {
  const matrix = readNpy(npy([2, 3], [1, 4, 2, 5, 3, 6], { fortran: true }));
  assert.deepEqual([...sliceOf(matrix).values], [1, 2, 3, 4, 5, 6]);
  assert.deepEqual([...matrix.values], [1, 4, 2, 5, 3, 6]);
  const volume = readNpy(npy([2, 3, 2], [0, 100, 10, 110, 20, 120, 1, 101, 11, 111, 21, 121], { fortran: true }));
  assert.deepEqual([...sliceOf(volume, 0).values], [0, 1, 10, 11, 20, 21]);
  const last = sliceOf(volume, 1);
  assert.deepEqual([...last.values], [100, 101, 110, 111, 120, 121]);
  assert.deepEqual([last.at, last.of, last.width, last.height], [1, 2, 2, 3]);
});

test("unsupported and empty dimensions cannot produce a misleading plane", () => {
  assert.throws(() => sliceOf(readNpy(npy([2, 2, 2, 2], Array(16).fill(1)))), /Unsupported.*4 dimensions/);
  assert.throws(() => sliceOf(readNpy(npy([2, 0, 3], []))), /Empty array/);
  assert.throws(() => sliceOf(readNpy(npy([], [2]))), /scalar/);
  assert.throws(() => sliceOf(readNpy(npy([2, 2, 2], Array(8).fill(1))), NaN), /finite/);
});

test("NPY malformed order, dimensions, version and truncated payload fail by name", () => {
  assert.throws(() => readNpy(npy([1], [1], { header: "{'descr': '<f8', 'shape': (1,), }" })), /unreadable NumPy header/);
  assert.throws(() => readNpy(npy([1], [1], { header: "{'descr': '<f8', 'fortran_order': False, 'shape': (1.5,), }" })), /bad dimension/);
  assert.throws(() => readNpy(npy([1], [1], { version: 4 })), /unsupported NumPy version/);
  assert.throws(() => readNpy(npy([1], [1], { version: 2 }).subarray(0, 10)), /truncated NumPy header length/);
  assert.throws(() => readNpy(npy([1], [1]).subarray(0, 16)), /truncated NumPy header/);
  assert.throws(() => readNpy(npy([2], [0x3c00], { dtype: "<f2" })), /array is short/);
  assert.equal(readNpy(npy([1], [0x3c00], { dtype: "<f2" })).values[0], 1);
  assert.throws(() => readNpy(new Uint8Array(10)), DataKindError);
});

test("CSV records retain quoted newlines, escaped quotes, CRLF and trailing empty cells", () => {
  assert.deepEqual(parseDelimitedRows('name,value,notes\r\n"station\r\nalpha",7,"said ""yes"""\r\nbeta,8,\r\n'), [
    ["name", "value", "notes"], ["station\r\nalpha", "7", 'said "yes"'], ["beta", "8", ""],
  ]);
  assert.deepEqual(parseDelimitedRows('\uFEFF"label, with, commas"\tvalue\nalpha\t2'), [
    ["label, with, commas", "value"], ["alpha", "2"],
  ]);
  assert.deepEqual(parseDelimitedRows("value\n1\n\n3\n"), [["value"], ["1"], [""], ["3"]]);
  assert.deepEqual(splitRow('"one\ntwo",3', ","), ["one\ntwo", "3"]);
});

test("malformed quoted CSV fails rather than moving values under the wrong columns", () => {
  for (const text of ['name,value\n"unfinished,2', 'name,value\n"name"extra,2', 'name,value\nna"me,2']) {
    assert.throws(() => parseDelimitedRows(text), DataViewError);
  }
  assert.throws(() => splitRow("one\ntwo", ","), /one delimited record/);
});

const { FakeElement } = installFakeDOM();
FakeElement.prototype.clientWidth = 480;
FakeElement.prototype.getContext = function () {
  this.context ??= {
    path: [], strokes: [], draws: [], image: null, fillRects: [],
    setTransform() {}, clearRect() {}, fillRect(...rectangle) { this.fillRects.push(rectangle); },
    beginPath() { this.path = []; }, moveTo(...v) { this.path.push(["moveTo", ...v]); },
    lineTo(...v) { this.path.push(["lineTo", ...v]); }, stroke() { this.strokes.push([...this.path]); },
    createImageData(w, h) { return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }; },
    putImageData(image) { this.image = image; }, drawImage(...v) { this.draws.push(v); },
  };
  return this.context;
};
const textOf = (node) => [node.textContent ?? "", ...(node.children ?? []).map(textOf)].join(" ");
async function preview(kind, body, mediaType = "text/csv") {
  const oldFetch = globalThis.fetch;
  const href = "https://fixture.invalid/preview";
  // A preview may fetch this artifact only. Command/admission/knowledge writes are forbidden.
  globalThis.fetch = async (url, options) => {
    assert.equal(url, href);
    assert.equal(options?.method ?? "GET", "GET");
    return new Response(body);
  };
  const host = document.createElement("section");
  const handle = mountDataView(host, { kind, href, mediaType, label: "Synthetic preview", sizeBytes: null });
  try {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
    return host;
  } finally { handle.destroy(); globalThis.fetch = oldFetch; }
}

test("table preview renders multiline records and keeps raw text safe", async () => {
  const host = await preview("table", 'name,value\n"station\n<script>",7');
  assert.equal(host.querySelectorAll("tr").length, 2);
  assert.equal(host.querySelectorAll("td")[0].textContent, "station\n<script>");
  assert.equal(host.querySelector("script"), null);
  assert.match(textOf(host), /Local preview; column types and units have not been interpreted/);
});

test("empty and header-only tables expose their empty state", async () => {
  for (const value of ["", " \n\n", "\uFEFF"]) {
    const host = await preview("table", value);
    assert.match(textOf(host), /no rows/);
    assert.equal(host.querySelector("table"), null);
    assert.doesNotMatch(textOf(host), /Reading/);
  }
  assert.match(textOf(await preview("table", "[]", "application/json")), /no rows/);
  assert.match(textOf(await preview("table", "name,value\n")), /0 rows, 2 columns/);
});

test("blank cells, blank records and missing columns preserve trace positions", async () => {
  for (const body of ["value\n1\n \n3", "value\n1\n\n3", 'value\n1\n""\n3', "value\n1\ninvalid\n3"]) {
    const host = await preview("signal", body);
    assert.deepEqual(host.querySelector("canvas").context.strokes.at(-1).map((v) => v[0]), ["moveTo", "moveTo"]);
    assert.match(textOf(host), /3 samples/);
  }
  const host = await preview("timeseries", "left,right\n1,10\n\n3\n4,40");
  const bands = host.querySelector("canvas").context.strokes.slice(-2);
  assert.deepEqual(bands[0].map((v) => v[0]), ["moveTo", "moveTo", "lineTo"]);
  assert.deepEqual(bands[1].map((v) => v[0]), ["moveTo", "moveTo"]);
  assert.match(textOf(host), /4 samples.*Local preview in sample order/);
});

test("JSON null samples are gaps while measured zero remains a plotted reading", async () => {
  const withGap = await preview("signal", "[1,null,3]", "application/json");
  assert.deepEqual(withGap.querySelector("canvas").context.strokes.at(-1).map((v) => v[0]), ["moveTo", "moveTo"]);
  const withZero = await preview("signal", "value\n1\n0\n3");
  assert.deepEqual(withZero.querySelector("canvas").context.strokes.at(-1).map((v) => v[0]), ["moveTo", "lineTo", "lineTo"]);
});

test("invalid CSV and unsupported array dimensions show errors without misleading plots", async () => {
  const malformed = await preview("table", 'name,value\n"unclosed,7');
  assert.match(textOf(malformed), /quoted field was not closed/);
  assert.equal(malformed.querySelector("table"), null);
  for (const [shape, values, reason] of [[[2, 2, 2, 2], Array(16).fill(1), /4 dimensions/], [[2, 0, 3], [], /Empty array/]]) {
    const host = await preview("tensor", npy(shape, values), "application/octet-stream");
    assert.match(textOf(host), reason);
    assert.equal(host.querySelector("canvas"), null);
    assert.equal(host.querySelector("input"), null);
  }
});

test("array preview discloses file-axis display scope without publishing derived data", async () => {
  const host = await preview("tensor", npy([2, 3], [1, 4, 2, 5, 3, 6], { fortran: true }), "application/octet-stream");
  assert.ok(host.querySelector("canvas"));
  assert.match(textOf(host), /column-major.*slice 1 of 1/);
  assert.match(textOf(host), /Local preview in file axis order; scientific axes and units are not assigned/);
});


test("isolated finite samples draw markers and readable values without connecting missing gaps", async () => {
  const host = await preview("signal", "value\n1\n \n3");
  const ctx = host.querySelector("canvas").context;
  assert.deepEqual(ctx.strokes.at(-1).map((command) => command[0]), ["moveTo", "moveTo"]);
  assert.equal(ctx.fillRects.length, 2, "both isolated samples must paint visible marks, not moveTo-only paths");
  for (const rectangle of ctx.fillRects) {
    assert.ok(rectangle.every(Number.isFinite));
    assert.deepEqual(rectangle.slice(2), [4, 4]);
  }
  assert.ok(ctx.fillRects[0][0] < ctx.fillRects[1][0], "sample positions remain ordered across the missing sample");
  assert.ok(ctx.fillRects[0][1] > ctx.fillRects[1][1], "the larger reading is drawn higher, not converted to zero");
  const stated = textOf(host.querySelector(".dv-series-isolated"));
  assert.match(stated, /sample 1: 1; value, sample 3: 3/);
  assert.doesNotMatch(stated, /sample 2:/);
  assert.match(stated, /missing samples remain gaps/);
});

test("a single recorded sample, including zero, remains visible and all-missing input stays empty", async () => {
  for (const [body, mime] of [["value\n0", "text/csv"], ["[0]", "application/json"]]) {
    const host = await preview("signal", body, mime);
    const ctx = host.querySelector("canvas").context;
    assert.equal(ctx.fillRects.length, 1);
    assert.deepEqual(ctx.strokes.at(-1).map((command) => command[0]), ["moveTo"]);
    assert.match(textOf(host.querySelector(".dv-series-isolated")), /sample 1: 0/);
  }
  const missing = await preview("signal", "[null,null]", "application/json");
  assert.equal(missing.querySelector("canvas"), null);
  assert.match(textOf(missing), /no trace to draw/);
  const connected = await preview("signal", "value\n1\n2\n3");
  assert.equal(connected.querySelector("canvas").context.fillRects.length, 0);
  assert.deepEqual(connected.querySelector("canvas").context.strokes.at(-1).map((command) => command[0]), ["moveTo", "lineTo", "lineTo"]);
});

test("many isolated samples keep their marks while the visible value listing is bounded", async () => {
  const rows = Array.from({ length: 40 }, (_, i) => [String(i + 1), " "]).flat();
  const host = await preview("signal", "value\n" + rows.join("\n"));
  assert.equal(host.querySelector("canvas").context.fillRects.length, 40);
  const stated = textOf(host.querySelector(".dv-series-isolated"));
  assert.match(stated, /first 20 of 40 isolated samples/);
  assert.match(stated, /sample 39: 20/);
  assert.doesNotMatch(stated, /sample 41:/);
});
