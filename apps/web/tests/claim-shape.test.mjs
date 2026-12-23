import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDOM } from "./dom-fixture.mjs";

installFakeDOM();
const { claimExtras, readClaim, readTable, readableLine, renderClaimTable, shapeOf, tableOf } = await import("../dist/src/claim-shape.js");

/*
 * What a stored statement is, when it is not a sentence.
 *
 * Info › Facts titled its first row with 1,972 characters of a Surfer grid ("DSAA 60 40 -60.2 …"), a CSV
 * read as "well,depth_m,porosity L-30,2100,0.18 B-41,…", and the graph's card showed slices of JSON,
 * code and a recogniser's letters as facts. The statements below have the shapes the store holds.
 */

const every = (n) => [n, ...(n.children ?? []).flatMap(every)];
const words = (n) => every(n).map((x) => x.textContent ?? "").join(" ");

const GRID = "DSAA\n60 40\n-60.2 -59.9\n44.1 44.3\n-129.589 -70.008\n-80.000 -78.576 -77.182 -75.845 -74.593 -73.451 -72.443 -71.589 -70.908 -70.413\n-70.116 -70.022 -70.135";
const MIDDLE = "-95.171 -94.334 -93.234 -91.900\n-90.368 -88.677 -86.872 -84.997 -83.098 -81.217 -79.395 -77.669 -76.071 -74.628\n-73.364 -72.298 -126.769";
const CSV = "well,depth_m,porosity\nL-30,2100,0.18\nB-41,1980,0.21\nL-30,2250,0.12";
const TOPS = "Well\tHorizon\tDepth (m)\tTWT (ms)\tPicked by\nL-30\tBase Tertiary\t780\t620\tGB\nL-30\tTop Abenaki\t1650\t1180\tGB\nL-30\tTop Mississauga\t2100\t1440\tCZ\nB-41\tBase Tert";

test("a grid of numbers is said as its size", () => {
  assert.equal(readClaim(GRID).line, "A 60×40 grid of numbers");
  // An Esri grid says the same thing in other words.
  assert.equal(readClaim("ncols 12\nnrows 8\nxllcorner 0\nyllcorner 0\ncellsize 30\n1 2 3").line, "A 12×8 grid of numbers");
});

test("the middle of a grid, cut out of its file, is said as how many numbers and their range", () => {
  assert.equal(readClaim(MIDDLE).line, "17 numbers, from -126.8 to -72.3");
  // A node's line is cut short, so how many there are and their range would be the cut's, and are not said.
  assert.equal(readClaim("-95.171 -94.334 -93.234 -91.900 -90.368 -88.677 -86.872 -84.997 -83.098…").line, "A run of numbers");
});

test("delimited rows under a header are a table, by commas, tabs or pipes", () => {
  const csv = shapeOf(CSV);
  assert.equal(csv.kind, "table");
  assert.deepEqual(csv.table.header, ["well", "depth_m", "porosity"]);
  assert.deepEqual(csv.table.rows, [["L-30", "2100", "0.18"], ["B-41", "1980", "0.21"], ["L-30", "2250", "0.12"]]);
  assert.equal(readClaim(CSV).line, "3 rows: well, depth_m, porosity");

  // A passage can end in the middle of a row; the row is kept, and what it lacks is left empty.
  const tops = tableOf(TOPS);
  assert.equal(tops.header.length, 5);
  assert.deepEqual(tops.rows.at(-1), ["B-41", "Base Tert", "", "", ""]);
  assert.equal(readClaim(TOPS).line, "4 rows: Well, Horizon, Depth (m), TWT (ms), Picked by");

  assert.deepEqual(tableOf("| well | depth |\n|---|---|\n| L-30 | 2100 |"), { header: ["well", "depth"], rows: [["L-30", "2100"]] });

  // A workbook's sheets one after another: two tables, each under its own header, the last cut short.
  const sheets = "Well\tHorizon\tDepth (m)\nL-30\tBase Tertiary\t780\nB-41\tTop Abenaki\t1590\n\nWell\tPorosity\tNote\nL-30\t0.18\tcore plug\nMean";
  const both = shapeOf(sheets);
  assert.deepEqual(both.tables.map((table) => table.header), [["Well", "Horizon", "Depth (m)"], ["Well", "Porosity", "Note"]]);
  assert.deepEqual(both.tables[1].rows, [["L-30", "0.18", "core plug"], ["Mean", "", ""]]);
  assert.equal(readClaim(sheets).line, "2 tables, 4 rows: Well, Horizon, Depth (m)");
  assert.equal(claimExtras(sheets, readClaim(sheets)).filter((n) => n.className === "claim-table-wrap").length, 2);
  // A blank line inside one table does not split it into a table and a headless block.
  assert.equal(readClaim("well,depth_m,porosity\nL-30,2100,0.18\n\nB-41,1980,0.21").line, "2 rows: well, depth_m, porosity");
  // A writer's quoting keeps a comma inside a cell.
  assert.deepEqual(tableOf('name,note,depth\n"Smith, J.",first,12').rows, [["Smith, J.", "first", "12"]]);
});

test("prose with commas, and the daemon's own summaries, are not tables", () => {
  assert.equal(shapeOf("Survey notes: Line 01, Penobscot area\nThis note records the acquisition, and first-look processing.").kind, "prose");
  assert.equal(shapeOf("stacking-velocities.txt: a table of numbers, 7093 rows of 6 columns.\nHeader: Statics Horizon: / Is Velocity: Yes / !").kind, "prose");
  assert.equal(shapeOf("The pump pressure re-edged 40 bar at noon, and the valve on line 7 was closed by Dana.").kind, "prose");
  assert.equal(readClaim("0.351\nDistrict of Columbia 1.000\nMaryland 0.897\nNew York 0.128").line, null);
});

test("JSON is said by its keys, whole or as the slice a passage usually is", () => {
  assert.equal(readClaim('{"integrated_combined_melt_m3": 36197230.7, "weighted_member_melt_m3": 36197230.8, "absolute_difference_m3": 0.1}').line,
    "A JSON object: integrated_combined_melt_m3, weighted_member_melt_m3, absolute_difference_m3");
  assert.equal(readClaim("[1, 2, 3]").line, "A JSON list of 3 items");
  const slice = '{\n  "status": "completed_once_reserved_2022_2025_test",\n  "frozen_utc": "2026-09-10T15:40:01",\n  "scored_utc": "2026-09-10T15:40:19",\n  "windows": {\n    "intervals": 9,\n    "years": 1';
  assert.equal(readClaim(slice).line, "Part of a JSON document: status, frozen_utc, scored_utc, windows");
  // A slice that starts in the middle is read by its shallowest keys, which are the slice's own.
  const middle = '8,\n      "2023": 9,\n      "2024": 9\n    },\n    "joined_pairs_per_candidate": {\n      "0": 146,\n      "1": 146';
  assert.equal(readClaim(middle).line, "Part of a JSON document: joined_pairs_per_candidate");
  // And a node's line, folded onto one.
  assert.equal(readClaim('{ "status": "rejected_numerical_or_physical_checks", "scope": "Nepal historical-geometry…').line,
    "Part of a JSON document: status, scope");
});

test("code is said as code, by the file's extension or by how its lines read", () => {
  const python = '"""Immutable local artifact copies."""\nimport argparse,ctypes,datetime\nroot = Path(args.store)\nprint(root)';
  assert.equal(readClaim(python, { source: "store.py" }).line, "4 lines of Python code");
  const typescript = 'import type { RasterGrid } from "./research-run.js";\n\nexport function scale(grid) {\n  return grid.width;\n}';
  assert.equal(readClaim(typescript).line, "4 lines of code");
  // A file whose extension says code is code before its commas can be read as a table.
  assert.equal(shapeOf("a,b,c\n1,2,3", { source: "rows.py" }).kind, "code");
});

test("a recognised page leads with its most readable line, only where the caller asks", () => {
  const page = "mrs == 7] — & . = Wy s ra py =I\nSBS BR : HARE RB RNR > TECIUESME\nInline 1288 Inline 1329 Inline 1364\n1700 - = 1700 - : _—— - 1700 - .";
  assert.equal(readableLine(page), "Inline 1288 Inline 1329 Inline 1364");
  assert.equal(readClaim(page, { basis: "recognized" }).line, "Recognised off a picture, 4 lines: “Inline 1288 Inline 1329 Inline 1364”");
  assert.equal(readClaim("mrs == 7] —\nSBS BR : RNR", { basis: "recognized" }).line, "Recognised off a picture, 2 lines; none of it reads as words");
  // A node's line, cut short, says its readable part without a count.
  assert.equal(readClaim("Penobscot L-30 Synthetic Seismogram and tie…", { basis: "recognized" }).line,
    "Recognised off a picture: “Penobscot L-30 Synthetic Seismogram and tie…”");
  assert.equal(readClaim("mrs == 7] Inline 1288 Inline 1329 Inline 1364 1700…", { basis: "recognized" }).line,
    "Recognised off a picture; none of it reads as words");
  assert.equal(readClaim("import argparse, os…", { source: "7f6e97b0/store.py" }).line, "Python code");
  // The Facts list does not ask: a recognised page is shown as read, because that is what is corrected.
  assert.equal(readClaim("PACIFIC SURFACE ANALYSI\nISSUED\nTC 20 SEP 2026").line, null);
});

test("a table the daemon parsed is used before the text is", () => {
  const shaped = shapeOf("Porosity by well.", { payload: { table: { columns: ["well", "porosity"], rows: [["L-30", 0.18], ["B-41", null]] } } });
  assert.equal(shaped.kind, "table");
  assert.deepEqual(shaped.table, { header: ["well", "porosity"], rows: [["L-30", "0.18"], ["B-41", ""]] });
  assert.deepEqual(readTable([["a", "b"], [1, 2]]), { header: ["a", "b"], rows: [["1", "2"]] });
  assert.deepEqual(readTable([{ well: "L-30", depth: 2100 }, { well: "B-41" }]), { header: ["well", "depth"], rows: [["L-30", "2100"], ["B-41", ""]] });
  assert.equal(readTable({ rows: [] }), null);
  // A payload with nothing usable in it leaves the text to be read.
  assert.equal(shapeOf(CSV, { payload: { table: "no" } }).kind, "table");
});

test("a table is drawn small, with its header named as columns and the rest counted", () => {
  const rows = Array.from({ length: 11 }, (_, i) => [`W-${i}`, String(i)]);
  const drawn = renderClaimTable({ header: ["well", "depth"], rows });
  const headers = every(drawn).filter((n) => n.tagName === "th");
  assert.deepEqual(headers.map((h) => [h.textContent, h.getAttribute("scope")]), [["well", "col"], ["depth", "col"]]);
  assert.equal(every(drawn).filter((n) => n.tagName === "tr").length, 1 + 8);
  assert.match(words(drawn), /and 3 more rows/);
});

test("the stored text stays one press away under a summary, and prose gets nothing added", () => {
  assert.deepEqual(claimExtras("Recharge peaks in March.", readClaim("Recharge peaks in March.")), []);
  const [table, values] = claimExtras(CSV, readClaim(CSV));
  assert.equal(table.className, "claim-table-wrap");
  assert.equal(values.tagName, "details");
  assert.equal(values.children[0].textContent, "Show values");
  assert.equal(values.children[1].tagName, "pre");
  assert.equal(values.children[1].textContent, CSV);
  const [code] = claimExtras("def f():\n  return 1\nprint(f())", readClaim("def f():\n  return 1\nprint(f())", { source: "f.py" }));
  assert.equal(code.children[0].textContent, "Show the text");
});

/*
 * Found on 2026-09-29: the store's own summary of a table split at its commas into a grid headed
 * "new-stations.csv: a table" and "4 rows of 3 columns: station".
 */
test("a sentence describing a table is not read as the table", async () => {
  const { tableOf, shapeOf } = await import("../dist/src/claim-shape.js");
  const summary = "new-stations.csv: a table, 4 rows of 3 columns: station, flow_lps, conductivity_uScm.\nColumns — station: A-1, A-2, A-3, A-4; flow_lps: 0.9 to 1.5 (in 3 of 4 rows); conductivity_uScm: 305 to 351 (in 2 of 4 rows).\nEach row is stored on its own as well.";
  assert.equal(tableOf(summary), null);
  assert.equal(shapeOf(summary).kind, "prose");
  // A real table still is one.
  assert.equal(shapeOf("station,flow_lps,conductivity_uScm\nA-1,1.2,305\nA-3,0.9,351").kind, "table");
});
