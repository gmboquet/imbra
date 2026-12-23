// Browser-safe validation core; the file-backed conformance adapter is jsonSchemaSubset.ts.
export interface SchemaReader { load(filename: string): unknown; }

export function validate(
  instance: unknown,
  options: { schemaFile: string; pointer: string; store: SchemaReader },
): string[] {
  const errors: string[] = [];
  const schema = resolvePointer(options.store.load(options.schemaFile), options.pointer);
  check(instance, schema, { store: options.store, base: options.schemaFile, path: "$", errors });
  return errors;
}

function resolvePointer(document: unknown, pointer: string): unknown {
  if (pointer === "" || pointer === "#") {
    return document;
  }
  let p = pointer;
  if (p.startsWith("#")) {
    p = p.slice(1);
  }
  if (!p.startsWith("/")) {
    throw new Error(`unsupported JSON pointer: ${pointer}`);
  }
  let current: unknown = document;
  for (const raw of p.split("/").slice(1)) {
    const segment = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (current !== null && typeof current === "object" && !Array.isArray(current)) {
      current = (current as Record<string, unknown>)[segment];
    } else if (Array.isArray(current)) {
      current = current[Number.parseInt(segment, 10)];
    } else {
      throw new Error(`cannot descend through ${typeof current}`);
    }
  }
  return current;
}

function resolveRef(
  reference: string,
  options: { store: SchemaReader; base: string },
): [unknown, string] {
  const hashIndex = reference.indexOf("#");
  const filePart = hashIndex === -1 ? reference : reference.slice(0, hashIndex);
  const pointer = hashIndex === -1 ? "" : reference.slice(hashIndex + 1);
  const targetFile = filePart || options.base;
  return [resolvePointer(options.store.load(targetFile), pointer), targetFile];
}

const TYPE_CHECKS: Record<string, (value: unknown) => boolean> = {
  null: (v) => v === null,
  boolean: (v) => typeof v === "boolean",
  integer: (v) => typeof v === "number" && Number.isInteger(v),
  number: (v) => typeof v === "number" && Number.isFinite(v),
  string: (v) => typeof v === "string",
  array: (v) => Array.isArray(v),
  object: (v) => v !== null && typeof v === "object" && !Array.isArray(v),
};

function same(left: unknown, right: unknown): boolean {
  if (typeof left === "boolean" || typeof right === "boolean") {
    return typeof left === typeof right && left === right;
  }
  if (typeof left === "number" && typeof right === "number") {
    return left === right;
  }
  if (typeof left !== typeof right) {
    return false;
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => same(item, right[index]));
  }
  if (
    left !== null &&
    right !== null &&
    typeof left === "object" &&
    typeof right === "object" &&
    !Array.isArray(left) &&
    !Array.isArray(right)
  ) {
    const leftObj = left as Record<string, unknown>;
    const rightObj = right as Record<string, unknown>;
    const leftKeys = Object.keys(leftObj);
    const rightKeys = Object.keys(rightObj);
    if (leftKeys.length !== rightKeys.length) {
      return false;
    }
    return leftKeys.every((key) => key in rightObj && same(leftObj[key], rightObj[key]));
  }
  return left === right;
}

function validHere(instance: unknown, schema: unknown, options: { store: SchemaReader; base: string }): boolean {
  const errors: string[] = [];
  check(instance, schema, { store: options.store, base: options.base, path: "$", errors });
  return errors.length === 0;
}

interface CheckContext {
  store: SchemaReader;
  base: string;
  path: string;
  errors: string[];
}

function check(instance: unknown, schema: unknown, ctx: CheckContext): void {
  if (typeof schema === "boolean") {
    if (!schema) {
      ctx.errors.push(`${ctx.path}: false schema`);
    }
    return;
  }
  if (schema === null || typeof schema !== "object" || Array.isArray(schema)) {
    throw new TypeError(`schema at ${ctx.path} must be an object or boolean`);
  }
  const schemaObj = schema as Record<string, unknown>;

  if (typeof schemaObj["$ref"] === "string") {
    const [target, targetBase] = resolveRef(schemaObj["$ref"], { store: ctx.store, base: ctx.base });
    check(instance, target, { store: ctx.store, base: targetBase, path: ctx.path, errors: ctx.errors });
    return;
  }

  if ("const" in schemaObj && !same(instance, schemaObj["const"])) {
    ctx.errors.push(`${ctx.path}: const mismatch`);
  }
  if ("enum" in schemaObj) {
    const options = schemaObj["enum"] as unknown[];
    if (!options.some((item) => same(instance, item))) {
      ctx.errors.push(`${ctx.path}: enum mismatch`);
    }
  }

  const expected = schemaObj["type"];
  if (expected !== undefined) {
    const expectedTypes = Array.isArray(expected) ? (expected as string[]) : [expected as string];
    const matches = expectedTypes.some((item) => TYPE_CHECKS[item]?.(instance) ?? false);
    if (!matches) {
      ctx.errors.push(`${ctx.path}: expected type ${JSON.stringify(expected)}`);
      return;
    }
  }

  if (typeof instance === "string") {
    checkString(instance, schemaObj, ctx);
  } else if (typeof instance === "boolean") {
    // no further checks
  } else if (typeof instance === "number") {
    checkNumber(instance, schemaObj, ctx);
  } else if (Array.isArray(instance)) {
    checkArray(instance, schemaObj, ctx);
  } else if (instance !== null && typeof instance === "object") {
    checkObject(instance as Record<string, unknown>, schemaObj, ctx);
  }

  const allOf = schemaObj["allOf"] as unknown[] | undefined;
  if (Array.isArray(allOf)) {
    for (const branch of allOf) {
      check(instance, branch, ctx);
    }
  }
  const anyOf = schemaObj["anyOf"] as unknown[] | undefined;
  if (anyOf !== undefined) {
    const matched = anyOf.some((branch) => validHere(instance, branch, { store: ctx.store, base: ctx.base }));
    if (!matched) {
      ctx.errors.push(`${ctx.path}: matched no anyOf branch`);
    }
  }
  const oneOf = schemaObj["oneOf"] as unknown[] | undefined;
  if (oneOf !== undefined) {
    const matches = oneOf.filter((branch) => validHere(instance, branch, { store: ctx.store, base: ctx.base })).length;
    if (matches !== 1) {
      ctx.errors.push(`${ctx.path}: matched ${matches} oneOf branches`);
    }
  }
  if ("not" in schemaObj && validHere(instance, schemaObj["not"], { store: ctx.store, base: ctx.base })) {
    ctx.errors.push(`${ctx.path}: matched prohibited schema`);
  }
  if ("if" in schemaObj) {
    if (validHere(instance, schemaObj["if"], { store: ctx.store, base: ctx.base })) {
      if ("then" in schemaObj) {
        check(instance, schemaObj["then"], ctx);
      }
    } else if ("else" in schemaObj) {
      check(instance, schemaObj["else"], ctx);
    }
  }
}

function checkString(instance: string, schema: Record<string, unknown>, ctx: CheckContext): void {
  const minLength = (schema["minLength"] as number | undefined) ?? 0;
  if (instance.length < minLength) {
    ctx.errors.push(`${ctx.path}: below minLength`);
  }
  const maxLength = schema["maxLength"] as number | undefined;
  if (maxLength !== undefined && instance.length > maxLength) {
    ctx.errors.push(`${ctx.path}: above maxLength`);
  }
  const pattern = schema["pattern"] as string | undefined;
  if (pattern !== undefined && new RegExp(pattern, "u").exec(instance) === null) {
    ctx.errors.push(`${ctx.path}: pattern mismatch`);
  }
}

function checkNumber(instance: number, schema: Record<string, unknown>, ctx: CheckContext): void {
  const minimum = schema["minimum"] as number | undefined;
  if (minimum !== undefined && instance < minimum) {
    ctx.errors.push(`${ctx.path}: below minimum`);
  }
  const maximum = schema["maximum"] as number | undefined;
  if (maximum !== undefined && instance > maximum) {
    ctx.errors.push(`${ctx.path}: above maximum`);
  }
  const exclusiveMinimum = schema["exclusiveMinimum"] as number | undefined;
  if (exclusiveMinimum !== undefined && instance <= exclusiveMinimum) {
    ctx.errors.push(`${ctx.path}: below exclusiveMinimum`);
  }
  const exclusiveMaximum = schema["exclusiveMaximum"] as number | undefined;
  if (exclusiveMaximum !== undefined && instance >= exclusiveMaximum) {
    ctx.errors.push(`${ctx.path}: above exclusiveMaximum`);
  }
}

function checkArray(instance: unknown[], schema: Record<string, unknown>, ctx: CheckContext): void {
  const minItems = (schema["minItems"] as number | undefined) ?? 0;
  if (instance.length < minItems) {
    ctx.errors.push(`${ctx.path}: below minItems`);
  }
  const maxItems = schema["maxItems"] as number | undefined;
  if (maxItems !== undefined && instance.length > maxItems) {
    ctx.errors.push(`${ctx.path}: above maxItems`);
  }
  if (schema["uniqueItems"] === true) {
    for (let index = 0; index < instance.length; index += 1) {
      const item = instance[index];
      if (instance.slice(0, index).some((previous) => same(item, previous))) {
        ctx.errors.push(`${ctx.path}: duplicate item`);
        break;
      }
    }
  }
  const itemSchema = schema["items"];
  if (itemSchema !== undefined) {
    instance.forEach((item, index) => {
      check(item, itemSchema, { store: ctx.store, base: ctx.base, path: `${ctx.path}[${index}]`, errors: ctx.errors });
    });
  }
  const contains = schema["contains"];
  if (contains !== undefined) {
    const found = instance.some((item) => validHere(item, contains, { store: ctx.store, base: ctx.base }));
    if (!found) {
      ctx.errors.push(`${ctx.path}: contains mismatch`);
    }
  }
}

function checkObject(instance: Record<string, unknown>, schema: Record<string, unknown>, ctx: CheckContext): void {
  const keys = Object.keys(instance);
  const minProperties = (schema["minProperties"] as number | undefined) ?? 0;
  if (keys.length < minProperties) {
    ctx.errors.push(`${ctx.path}: below minProperties`);
  }
  const maxProperties = schema["maxProperties"] as number | undefined;
  if (maxProperties !== undefined && keys.length > maxProperties) {
    ctx.errors.push(`${ctx.path}: above maxProperties`);
  }
  const required = (schema["required"] as string[] | undefined) ?? [];
  const missing = required.filter((key) => !(key in instance));
  if (missing.length > 0) {
    ctx.errors.push(`${ctx.path}: missing required ${JSON.stringify(missing)}`);
  }
  const properties = (schema["properties"] as Record<string, unknown> | undefined) ?? {};
  const propertyNames = schema["propertyNames"];
  if (propertyNames !== undefined) {
    for (const key of keys) {
      check(key, propertyNames, { store: ctx.store, base: ctx.base, path: `${ctx.path}.<key>`, errors: ctx.errors });
    }
  }
  const additional = schema["additionalProperties"] ?? true;
  if (additional === false) {
    const extras = keys.filter((key) => !(key in properties)).sort();
    if (extras.length > 0) {
      ctx.errors.push(`${ctx.path}: unexpected properties ${JSON.stringify(extras)}`);
    }
  }
  for (const [key, value] of Object.entries(instance)) {
    let child = properties[key];
    if (child === undefined && additional !== null && typeof additional === "object" && !Array.isArray(additional)) {
      child = additional;
    }
    if (child !== undefined) {
      check(value, child, { store: ctx.store, base: ctx.base, path: `${ctx.path}.${key}`, errors: ctx.errors });
    }
  }
}
