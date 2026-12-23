// Dependency-free validator for the JSON Schema subset used by protocol v1.
//
// This is a direct, faithful port of imbra's src/imbra/language/_jsonschema_subset.py.
// It exists so a TypeScript conformance runner can check the released fixture kit without
// adding a JSON Schema library dependency, matching the Python reference bit-for-bit in
// control flow. Keep it in sync with that file: if the Python module changes, this must too.

import { readFileSync } from "node:fs";
import { join } from "node:path";

export type JsonSchemaValue = unknown;

export class SchemaStore {
  private readonly directory: string;
  private readonly cache = new Map<string, unknown>();

  constructor(directory: string) {
    this.directory = directory;
  }

  load(filename: string): unknown {
    let cached = this.cache.get(filename);
    if (cached === undefined) {
      const path = join(this.directory, filename);
      cached = JSON.parse(readFileSync(path, "utf-8"));
      this.cache.set(filename, cached);
    }
    return cached;
  }
}

export { validate } from "./schema-validation.js";
