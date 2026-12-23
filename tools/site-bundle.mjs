#!/usr/bin/env node
/** Stage only the static reference demo in site/. */
import { fileURLToPath } from "node:url";
import { stageWebAssets } from "./web-assets.mjs";

const check = process.argv.includes("--check");
const count = stageWebAssets(fileURLToPath(new URL("../", import.meta.url)), "demo", check);
console.log((check ? "Checked" : "Wrote") + " static demo site/index.html (" + count + " files)");
