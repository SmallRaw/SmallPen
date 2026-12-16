import { fail, SMALLPEN_FORMAT_CAPABILITIES } from "@smallpen/core";

export const PENPOT_WRITE = SMALLPEN_FORMAT_CAPABILITIES.penpotWrite;
export const PENPOT_ATTRIBUTES = new Set(PENPOT_WRITE.attributes);

export const PENPOT_DERIVED_ATTRIBUTES = new Set(PENPOT_WRITE.derivedAttributes);
export const PENPOT_GEOMETRY_ATTRIBUTES = new Set(["height", "width", "x", "y"]);

export const COMPONENT_TOUCHED_GROUPS = new Set(
  SMALLPEN_FORMAT_CAPABILITIES.webProjection.touchedGroups,
);

export const TOKEN_NAME_PATTERN = /^[a-zA-Z0-9_-][a-zA-Z0-9$_-]*(\.[a-zA-Z0-9$_-]+)*$/;
export const PENPOT_CORNER_ATTRIBUTES = new Map([
  ["r1", 0],
  ["r2", 1],
  ["r3", 2],
  ["r4", 3],
]);

export function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function normalizeType(value) {
  return typeof value === "string" ? value.replace(/^:/, "") : value;
}

export function canonicalNumber(value) {
  const rounded = Number(value.toFixed(9));
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function referencedLibrary(snapshot, refFile) {
  if (String(refFile) === String(snapshot.runtime.file)) return snapshot;
  const library = snapshot.libraries?.find(
    (candidate) => String(candidate.runtime.file) === String(refFile),
  );
  if (!library) {
    fail(
      "unknown_external_library",
      `Penpot references an unavailable Library file: ${String(refFile)}`,
      { fileId: String(refFile) },
    );
  }
  return library;
}

export function stableIdFromRuntime(runtimeId, prefix, code) {
  const value = String(runtimeId).toLowerCase();
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      value,
    )
  ) {
    fail(code, `Penpot runtime ID is not a UUID: ${value}`);
  }
  return `${prefix}${value.replaceAll("-", "")}`;
}

export function stableRuntimeReference(map, runtimeId, prefix, code) {
  const key = String(runtimeId);
  let stableId = map.get(key);
  if (!stableId) {
    stableId = stableIdFromRuntime(runtimeId, prefix, code);
    map.set(key, stableId);
  }
  return stableId;
}

export function sameJsonValue(left, right) {
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => sameJsonValue(item, right[index]))
    );
  }
  if (isRecord(left) || isRecord(right)) {
    if (!isRecord(left) || !isRecord(right)) return false;
    const keys = Object.keys(left).filter((key) => left[key] !== undefined);
    return (
      keys.length ===
        Object.keys(right).filter((key) => right[key] !== undefined).length &&
      keys.every((key) => sameJsonValue(left[key], right[key]))
    );
  }
  return left === right;
}

export function compileTokenValues(operation, item, node) {
  if (!isRecord(item.values)) fail("invalid_token_values", "Expected a map of values");
  const source = Object.hasOwn(operation.changes, "token-values") ? operation.changes : node;
  const values = new Map(Object.entries(source["token-values"] ?? {}));
  for (const [key, value] of Object.entries(item.values)) {
    if (value == null) values.delete(key);
    else values.set(key, value);
  }
  if (values.size) operation.changes["token-values"] = Object.fromEntries(values);
  else if (node["token-values"]) operation.changes["token-values"] = null;
  else delete operation.changes["token-values"];
}
