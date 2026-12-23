import { canonicalJsonValue } from "./canonical.js";
import { ContractDecodeError } from "./decode.js";
import { validate } from "./schema-validation.js";
import { PROJECT_DATASET_SCHEMA } from "./project-dataset-schema.js";
import type { DatasetTypes } from "./project-dataset.js";

export function decodeProjectDataset<K extends keyof DatasetTypes>(value: unknown, definition: K): DatasetTypes[K] {
  if (!Object.hasOwn(PROJECT_DATASET_SCHEMA.$defs, definition)) throw new ContractDecodeError("Unsupported dataset definition");
  const normalized = canonicalJsonValue(value, "project dataset document");
  const errors = validate(normalized, {
    schemaFile: "project-dataset.schema.json", pointer: `#/$defs/${definition}`,
    store: { load(filename) {
      if (filename !== "project-dataset.schema.json") throw new ContractDecodeError("Unsupported dataset schema reference");
      return PROJECT_DATASET_SCHEMA;
    } },
  });
  if (errors.length) throw new ContractDecodeError(errors.slice(0, 10).join("; "));
  return normalized as unknown as DatasetTypes[K];
}
