import assert from "node:assert/strict";
import test from "node:test";

import {
  DATA_KINDS, DataKindError, dataKind, kindDescription, rangeOf, readNpy, sliceOf,
} from "../dist/src/data-kinds.js";

/*
 * Deciding what a thing is, and reading the ones that are arrays.
 *
 * A wrong answer here does not fail loudly — it renders. A spreadsheet read as a signal draws a
 * waveform, and a volume with a guessed shape draws a plausible picture of nothing, so most of these
 * are about refusing to guess.
 */

/* --------------------------------------------------------------------------------- what it is */

test("every kind the contracts name has a description", () => {
  // The dispatcher has to answer for all fourteen. Twelve viewers and two silent gaps is how a
  // format becomes unreadable without anyone noticing.
  assert.equal(DATA_KINDS.length, 14);
  for (const kind of DATA_KINDS) assert.ok(kindDescription(kind).length > 0, kind);
});

test("the recorded modality beats the media type", () => {
  /*
   * The modality was written by whatever actually read the bytes; the media type is often the
   * browser's guess. A .npy volume routinely arrives as application/octet-stream, which says nothing.
   */
  assert.equal(dataKind("application/octet-stream", "volume"), "volume");
  assert.equal(dataKind("text/plain", "timeseries"), "timeseries");
});

test("an unknown thing is unknown, not text", () => {
  // Defaulting to text renders a seismic volume as mojibake and calls it a successful read.
  assert.equal(dataKind("application/octet-stream", null), null);
  assert.equal(dataKind(null, null), null);
  assert.equal(dataKind(null, "nonsense-modality"), null);
});

test("the extension is consulted only when nothing better is known", () => {
  assert.equal(dataKind("application/octet-stream", null, "/data/volume.npy"), "tensor");
  assert.equal(dataKind("image/png", null, "/data/thing.npy"), "image", "a real media type wins");
  // `structured` means "read into fields", which is a table — but not when the name says otherwise.
  assert.equal(dataKind(null, "structured", null), "table");
  assert.equal(dataKind(null, "structured", "/x/array.npy"), "tensor");
});

test("source code is text, and a .ts file is not a video", () => {
  // The macOS drop and the Python static server both call a TypeScript file `video/mp2t`, which is a
  // real media type for a different thing; the stored modality or the name has to win over it. With
  // nothing but a name, a script is text: the one thing anybody wants of it is to read it.
  assert.equal(dataKind(null, null, "/tools/store.py"), "text");
  assert.equal(dataKind("application/octet-stream", null, "/src/raster-scale.ts"), "text");
  assert.equal(dataKind("video/mp2t", "text", "/src/raster-scale.ts"), "text");
  // A real recording keeps its own kind.
  assert.equal(dataKind("video/mp4", null, "/clips/flight.mp4"), "video");
});

/* ------------------------------------------------------------------------------- numpy arrays */

/** Build a .npy the way numpy does, so the reader is tested against the real layout. */
function npy(dtype, shape, values, { fortran = false, version = 1 } = {}) {
  const header = `{'descr': '${dtype}', 'fortran_order': ${fortran ? "True" : "False"}, 'shape': (${shape.join(", ")}${shape.length === 1 ? "," : ""}), }`;
  const widths = { "<f8": 8, "<f4": 4, "<i2": 2, "<i4": 4, "<u1": 1, "<f2": 2 };
  const width = widths[dtype];
  const prefix = version === 1 ? 10 : 12;
  const padded = header + " ".repeat((64 - ((prefix + header.length + 1) % 64)) % 64) + "\n";
  const body = new ArrayBuffer(values.length * width);
  const view = new DataView(body);
  values.forEach((v, i) => {
    if (dtype === "<f8") view.setFloat64(i * 8, v, true);
    else if (dtype === "<f4") view.setFloat32(i * 4, v, true);
    else if (dtype === "<i2") view.setInt16(i * 2, v, true);
    else if (dtype === "<i4") view.setInt32(i * 4, v, true);
    else if (dtype === "<u1") view.setUint8(i, v);
  });
  const out = new Uint8Array(prefix + padded.length + body.byteLength);
  out.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, version, 0], 0);
  if (version === 1) new DataView(out.buffer).setUint16(8, padded.length, true);
  else new DataView(out.buffer).setUint32(8, padded.length, true);
  out.set(new TextEncoder().encode(padded), prefix);
  out.set(new Uint8Array(body), prefix + padded.length);
  return out;
}

test("a 3-D array reads back with its shape, dtype and values", () => {
  const values = Array.from({ length: 2 * 3 * 4 }, (_, i) => i);
  const array = readNpy(npy("<f8", [2, 3, 4], values));
  assert.deepEqual(array.shape, [2, 3, 4]);
  assert.equal(array.dtype, "<f8");
  assert.equal(array.values.length, 24);
  assert.equal(array.values[23], 23);
});

test("the integer and float widths the store actually holds all read", () => {
  // `<i2` and `<f2` are what SeisCoDE output arrives as; f2 has no DataView accessor at all.
  assert.equal(readNpy(npy("<i2", [3], [-5, 0, 300])).values[2], 300);
  assert.equal(readNpy(npy("<i4", [2], [-70000, 70000])).values[0], -70000);
  assert.equal(readNpy(npy("<u1", [2], [0, 255])).values[1], 255);
  assert.ok(Math.abs(readNpy(npy("<f4", [1], [1.5])).values[0] - 1.5) < 1e-6);
});

test("version 2 headers, which use four length bytes, read too", () => {
  const array = readNpy(npy("<f8", [4], [1, 2, 3, 4], { version: 2 }));
  assert.deepEqual(array.shape, [4]);
  assert.equal(array.values[3], 4);
});

test("column-major order is reported rather than silently misread", () => {
  // A Fortran-ordered array read as row-major renders a transposed picture that looks fine.
  assert.equal(readNpy(npy("<f8", [2, 2], [1, 2, 3, 4], { fortran: true })).fortranOrder, true);
  assert.equal(readNpy(npy("<f8", [2, 2], [1, 2, 3, 4])).fortranOrder, false);
});

test("a file that is not an array, or is truncated, throws rather than guessing", () => {
  /*
   * The whole reason this is strict. A guessed shape does not fail — it draws, and what it draws
   * looks like data.
   */
  assert.throws(() => readNpy(new Uint8Array([1, 2, 3])), DataKindError);
  assert.throws(() => readNpy(new TextEncoder().encode("this is a csv, actually")), DataKindError);
  const short = npy("<f8", [100], [1, 2, 3]);
  assert.throws(() => readNpy(short), /array is short/);
});

test("an unsupported dtype is named, not approximated", () => {
  assert.throws(() => readNpy(npy("<c16", [1], [0])), /unsupported NumPy dtype/);
});

/* ------------------------------------------------------------------------------------ slicing */

test("a volume opens on its middle slice, not its edge", () => {
  /*
   * The first slice of a volume is routinely padding or the outside of the box. Opening there shows
   * a blank square, and the viewer looks broken rather than the data looking empty.
   */
  const array = readNpy(npy("<f8", [5, 2, 2], Array.from({ length: 20 }, (_, i) => i)));
  const middle = sliceOf(array);
  assert.equal(middle.at, 2);
  assert.equal(middle.of, 5);
  assert.deepEqual([...middle.values], [8, 9, 10, 11]);
});

test("slicing is clamped rather than reading past the array", () => {
  const array = readNpy(npy("<f8", [3, 2, 2], Array.from({ length: 12 }, (_, i) => i)));
  assert.equal(sliceOf(array, 99).at, 2);
  assert.equal(sliceOf(array, -4).at, 0);
});

test("1-D and 2-D arrays are whole slices, not a middle of nothing", () => {
  assert.deepEqual(sliceOf(readNpy(npy("<f8", [4], [1, 2, 3, 4]))).width, 4);
  const flat = sliceOf(readNpy(npy("<f8", [2, 3], [1, 2, 3, 4, 5, 6])));
  assert.deepEqual([flat.width, flat.height, flat.of], [3, 2, 1]);
});

test("the range ignores non-finite values and counts how many were real", () => {
  // A NaN hole scaled into a colour ramp is a made-up measurement exactly where there was none.
  const found = rangeOf([1, NaN, 5, Infinity, -2]);
  assert.deepEqual([found.min, found.max, found.finite], [-2, 5, 3]);
  assert.deepEqual(rangeOf([NaN, NaN]), { min: 0, max: 0, finite: 0 });
});
