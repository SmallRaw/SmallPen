import { SMALLPEN_FORMAT_CAPABILITIES } from "./capabilities.mjs";
import { fail } from "./errors.mjs";
import { isRecord } from "./internal.mjs";
import { OPERATION_SCHEMAS } from "./operation-schema.mjs";

const OPERATION_TYPES = SMALLPEN_FORMAT_CAPABILITIES.canonicalWrite.operationTypes;

// Optimal string alignment distance, bounded: small typos only.
function editDistance(left, right) {
  const a = left.toLowerCase();
  const b = right.toLowerCase();
  const rows = Array.from({ length: a.length + 1 }, (_, index) => [index]);
  for (let column = 1; column <= b.length; column += 1) rows[0][column] = column;
  for (let row = 1; row <= a.length; row += 1) {
    for (let column = 1; column <= b.length; column += 1) {
      const cost = a[row - 1] === b[column - 1] ? 0 : 1;
      rows[row][column] = Math.min(
        rows[row - 1][column] + 1,
        rows[row][column - 1] + 1,
        rows[row - 1][column - 1] + cost,
      );
      if (
        row > 1 &&
        column > 1 &&
        a[row - 1] === b[column - 2] &&
        a[row - 2] === b[column - 1]
      ) {
        rows[row][column] = Math.min(rows[row][column], rows[row - 2][column - 2] + 1);
      }
    }
  }
  return rows[a.length][b.length];
}

// The closest allowed name for a misspelled or misplaced field, or undefined.
// `corrections` gives a useful target for a misplaced field.
export function suggestField(name, allowed, corrections = {}) {
  if (typeof name !== "string") return undefined;
  if (Object.hasOwn(corrections, name)) return corrections[name];
  let best;
  let bestDistance = Infinity;
  for (const candidate of allowed) {
    const distance = editDistance(name, candidate);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  const limit = Math.max(1, Math.min(3, Math.floor(name.length / 3)));
  return bestDistance <= limit ? best : undefined;
}

function matchesType(value, type) {
  return type.split("|").some((candidate) => {
    switch (candidate) {
      case "any":
        return value !== undefined;
      case "array":
        return Array.isArray(value);
      case "boolean":
        return typeof value === "boolean";
      case "integer":
        return Number.isInteger(value);
      case "null":
        return value === null;
      case "number":
        return typeof value === "number" && Number.isFinite(value);
      case "object":
        return isRecord(value);
      case "string":
        return typeof value === "string" && value.length > 0;
      default:
        return false;
    }
  });
}

// One-line shape of an operation for error messages.
function operationShape(type) {
  const schema = OPERATION_SCHEMAS[type];
  return Object.entries(schema.fields)
    .map(([name, spec]) => `${name}${spec.required ? "" : "?"}: ${spec.type}`)
    .join(", ");
}

// Checks the operation's type, required fields, field types, and unknown
// fields. Throws a typed error naming the field and the expected shape.
export function checkOperationShape(operation, operationIndex = 0) {
  if (!isRecord(operation)) fail("invalid_operation", "Canonical operation must contain an object", { operationIndex });
  const type = operation.type;
  if (typeof type !== "string" || !Object.hasOwn(OPERATION_SCHEMAS, type)) {
    const suggestion = suggestField(type, OPERATION_TYPES);
    fail(
      "unsupported_operation",
      `Unsupported operation type: ${typeof type === "string" ? type : "(missing type)"}.` +
        `${suggestion ? ` Did you mean ${suggestion}?` : ""} Valid types: ` +
        `${OPERATION_TYPES.join(", ")}. Run: smallpen schema operations`,
      {
        operationIndex,
        ...(suggestion ? { suggestion } : {}),
        type: type ?? null,
        validTypes: [...OPERATION_TYPES],
      },
    );
  }
  const schema = OPERATION_SCHEMAS[type];
  const details = (fieldName, extra = {}) => ({
    expected: operationShape(type),
    received: typeof operation[fieldName] === "string"
      ? operation[fieldName].slice(0, 256)
      : (Array.isArray(operation[fieldName]) ? { type: "array", length: operation[fieldName].length }
        : isRecord(operation[fieldName]) ? { type: "object" } : operation[fieldName] ?? null),
    field: fieldName,
    path: `operations[${operationIndex}].${fieldName}`,
    operationIndex,
    operationType: type,
    schemaCommand: `smallpen schema operation ${type}`,
    ...extra,
  });
  // Unknown fields first: a misnamed field also looks like a missing one,
  // and the suggestion names the right one.
  const allowed = ["type", ...Object.keys(schema.fields)];
  for (const name of Object.keys(operation)) {
    if (allowed.includes(name)) continue;
    const suggestion = suggestField(name, allowed);
    fail(
      "unknown_operation_field",
      `${type} does not accept field ${name}.` +
        `${suggestion ? ` Did you mean ${suggestion}?` : ""} Allowed fields: ${allowed.join(", ")}`,
      details(name, { allowedFields: allowed, ...(suggestion ? { suggestion } : {}) }),
    );
  }
  for (const [name, spec] of Object.entries(schema.fields)) {
    const value = operation[name];
    if (value === undefined) {
      if (spec.required) {
        fail(
          "missing_operation_field",
          `${type} requires ${name} (${spec.type}): ${spec.description}. ` +
            `Shape: {type, ${operationShape(type)}}`,
          details(name, { expectedType: spec.type, received: null }),
        );
      }
      continue;
    }
    if (!spec.required && value === null) continue;
    if (!matchesType(value, spec.type)) {
      fail(
        "invalid_operation_field",
        `${type}.${name} must be ${spec.type}: ${spec.description}`,
        details(name, { expectedType: spec.type }),
      );
    }
    if (spec.values && !spec.values.includes(value)) {
      fail(
        "invalid_operation_field",
        `${type}.${name} must be one of: ${spec.values.join(", ")}`,
        details(name, { allowedValues: [...spec.values] }),
      );
    }
  }
  for (const group of schema.oneOf ?? []) {
    if (group.every((name) => operation[name] === undefined || operation[name] === "")) {
      fail(
        "missing_operation_field",
        `${type} requires one of: ${group.join(", ")}`,
        details(group[0], { oneOf: [...group] }),
      );
    }
  }
}
