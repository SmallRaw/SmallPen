import { SMALLPEN_FORMAT_CAPABILITIES } from "../capabilities.mjs";
import { isRecord } from "../internal.mjs";

export const TOKEN_TYPES = new Set([
  ...SMALLPEN_FORMAT_CAPABILITIES.canonicalPackage.tokenTypes,
  "dimension",
]);

// The $value each Token type accepts, as tokenValueMatchesType checks it.
// Errors and `smallpen schema token-types` print these; a test checks every
// example against tokenValueMatchesType.
export const TOKEN_VALUE_SHAPES = Object.freeze({
  boolean: { example: true, shape: "boolean" },
  "border-radius": { example: 8, shape: "number (px)" },
  color: {
    example: "#6750a4",
    shape: '"#rrggbb" or "#rrggbbaa", or {colorSpace:"srgb", components:[r,g,b] in 0..1, alpha?}',
  },
  dimensions: { example: 16, shape: "number (px)" },
  "font-family": {
    example: "Source Sans Pro",
    shape: "string; only Source Sans Pro is bundled; other families need a file in assets/fonts/ and an @font-face rule",
  },
  "font-size": { example: 16, shape: "number (px), not a string" },
  "font-weight": { example: 700, shape: "number or string" },
  "letter-spacing": { example: 0.5, shape: "number" },
  number: { example: 1.5, shape: "number" },
  opacity: { example: 0.6, shape: "number from 0 to 1" },
  other: { example: "any text", shape: "string" },
  rotation: { example: 45, shape: "number (degrees)" },
  shadow: {
    example: { blur: 8, color: "#00000033", offsetX: 0, offsetY: 2, spread: 0 },
    shape:
      "object {offsetX, offsetY, blur, spread, color} (px numbers; blur is the CSS blur radius) or an array of them",
  },
  sizing: { example: 48, shape: "number (px)" },
  spacing: { example: 16, shape: "number (px)" },
  string: { example: "Label", shape: "string" },
  "stroke-width": { example: 1, shape: "number (px)" },
  "text-case": { example: "uppercase", shape: "string" },
  "text-decoration": { example: "underline", shape: "string" },
  typography: {
    example: { fontFamily: "Source Sans Pro", fontSize: 24, fontWeight: 700, lineHeight: 1.3 },
    shape:
      "{fontFamily: string, fontSize: number (px), fontWeight: number, lineHeight?: multiplier of fontSize (1.3 = 130%, not px), letterSpacing?: number (px)}",
  },
});

export function expectedValue(type) {
  const shape = TOKEN_VALUE_SHAPES[type];
  return shape
    ? { expected: shape.shape, example: structuredClone(shape.example) }
    : {};
}

export function expectedValueText(type) {
  const shape = TOKEN_VALUE_SHAPES[type];
  return shape
    ? `; ${type} expects ${shape.shape}, for example ${JSON.stringify(shape.example)}`
    : "";
}

export function tokenAliasPath(value) {
  if (typeof value !== "string") return null;
  return /^\{([^{}]+)\}$/.exec(value)?.[1] ?? null;
}

export function tokenValueMatchesType(value, type) {
  if (type === "color") {
    return (
      (typeof value === "string" && /^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value)) ||
      (isRecord(value) &&
        String(value.colorSpace).toLowerCase() === "srgb" &&
        Array.isArray(value.components) &&
        value.components.length === 3 &&
        value.components.every(
          (component) =>
            typeof component === "number" &&
            Number.isFinite(component) &&
            component >= 0 &&
            component <= 1,
        ) &&
        (value.alpha === undefined ||
          (typeof value.alpha === "number" &&
            Number.isFinite(value.alpha) &&
            value.alpha >= 0 &&
            value.alpha <= 1)))
    );
  }
  if (
    new Set([
      "border-radius",
      "dimension",
      "dimensions",
      "font-size",
      "letter-spacing",
      "number",
      "rotation",
      "sizing",
      "spacing",
      "stroke-width",
    ]).has(type)
  ) {
    return typeof value === "number" && Number.isFinite(value);
  }
  if (type === "opacity") {
    return (
      typeof value === "number" &&
      Number.isFinite(value) &&
      value >= 0 &&
      value <= 1
    );
  }
  if (type === "boolean") return typeof value === "boolean";
  if (
    new Set([
      "font-family",
      "font-weight",
      "other",
      "string",
      "text-case",
      "text-decoration",
    ]).has(type)
  ) {
    return typeof value === "string" ||
      (type === "font-weight" && typeof value === "number");
  }
  if (type === "typography") {
    return (
      isRecord(value) &&
      typeof value.fontFamily === "string" &&
      typeof value.fontSize === "number" &&
      Number.isFinite(value.fontSize) &&
      typeof value.fontWeight === "number" &&
      Number.isFinite(value.fontWeight)
    );
  }
  if (type === "shadow") return isRecord(value) || Array.isArray(value);
  return value !== undefined;
}

// The Token types each tokenBindings field accepts.
export const TOKEN_BINDING_FIELD_TYPES = new Map([
  ["backgroundBlur", ["other", "number"]],
  ["blur", ["other", "number"]],
  ["columnGap", ["dimension", "dimensions", "number", "spacing"]],
  ["cornerRadius", ["border-radius", "dimension", "dimensions", "number"]],
  ["fill", ["color"]],
  ["fills.N", ["color"]],
  ["fontFamily", ["font-family", "string"]],
  ["fontSize", ["dimension", "dimensions", "font-size", "number"]],
  ["fontWeight", ["font-weight", "number"]],
  ["height", ["dimension", "dimensions", "number", "sizing"]],
  ["itemSpacing", ["dimension", "dimensions", "number", "spacing"]],
  ["opacity", ["number", "opacity"]],
  ["paddingBottom", ["dimension", "dimensions", "number", "spacing"]],
  ["paddingLeft", ["dimension", "dimensions", "number", "spacing"]],
  ["paddingRight", ["dimension", "dimensions", "number", "spacing"]],
  ["paddingTop", ["dimension", "dimensions", "number", "spacing"]],
  ["rowGap", ["dimension", "dimensions", "number", "spacing"]],
  ["shadow", ["shadow"]],
  ["stroke", ["color"]],
  ["strokes.N", ["color"]],
  ["strokeWidth", ["stroke-width", "dimension", "dimensions", "number"]],
  ["strokeWidthTop", ["stroke-width", "dimension", "dimensions", "number"]],
  ["strokeWidthRight", ["stroke-width", "dimension", "dimensions", "number"]],
  ["strokeWidthBottom", ["stroke-width", "dimension", "dimensions", "number"]],
  ["strokeWidthLeft", ["stroke-width", "dimension", "dimensions", "number"]],
  ["text", ["string"]],
  ["typography", ["typography"]],
  ["visible", ["boolean"]],
  ["radiusTopLeft", ["border-radius", "dimension", "dimensions", "number"]],
  ["radiusTopRight", ["border-radius", "dimension", "dimensions", "number"]],
  ["radiusBottomRight", ["border-radius", "dimension", "dimensions", "number"]],
  ["radiusBottomLeft", ["border-radius", "dimension", "dimensions", "number"]],
  ["minWidth", ["sizing", "dimension", "dimensions", "number"]],
  ["maxWidth", ["sizing", "dimension", "dimensions", "number"]],
  ["minHeight", ["sizing", "dimension", "dimensions", "number"]],
  ["maxHeight", ["sizing", "dimension", "dimensions", "number"]],
  ["marginTop", ["spacing", "dimension", "dimensions", "number"]],
  ["marginRight", ["spacing", "dimension", "dimensions", "number"]],
  ["marginBottom", ["spacing", "dimension", "dimensions", "number"]],
  ["marginLeft", ["spacing", "dimension", "dimensions", "number"]],
  ["letterSpacing", ["letter-spacing", "dimension", "dimensions", "number"]],
  ["lineHeight", ["number", "dimension", "dimensions"]],
  ["textTransform", ["text-case"]],
  ["textDecoration", ["text-decoration"]],
  ["rotation", ["rotation", "number"]],
  ["x", ["dimension", "dimensions", "number"]],
  ["y", ["dimension", "dimensions", "number"]],
  ["width", ["dimension", "dimensions", "number", "sizing"]],
]);

// Every attribute a Penpot Token applies to, and the Canonical tokenBindings
// field that stands for it. The App applies Tokens by these attributes and
// the CLI binds them by these fields; both read and write the same binding.
// The frontend projection keeps the same table (smallpen/projection.cljs).
// row-gap/column-gap (rowGap, columnGap or both as itemSpacing) and the four
// corners (each, or all four as cornerRadius) are grouped by the adapter.
export const PENPOT_TOKEN_BINDINGS = Object.freeze([
  ["fill", ["fill", "fills.0"]],
  ["stroke-color", ["stroke", "strokes.0"]],
  ["width", ["width"]],
  ["height", ["height"]],
  ["layout-item-min-w", ["minWidth"]],
  ["layout-item-max-w", ["maxWidth"]],
  ["layout-item-min-h", ["minHeight"]],
  ["layout-item-max-h", ["maxHeight"]],
  ["p1", ["paddingTop"]],
  ["p2", ["paddingRight"]],
  ["p3", ["paddingBottom"]],
  ["p4", ["paddingLeft"]],
  ["m1", ["marginTop"]],
  ["m2", ["marginRight"]],
  ["m3", ["marginBottom"]],
  ["m4", ["marginLeft"]],
  ["stroke-width", ["strokeWidth"]],
  ["stroke-width-top", ["strokeWidthTop"]],
  ["stroke-width-right", ["strokeWidthRight"]],
  ["stroke-width-bottom", ["strokeWidthBottom"]],
  ["stroke-width-left", ["strokeWidthLeft"]],
  ["font-family", ["fontFamily"]],
  ["font-size", ["fontSize"]],
  ["font-weight", ["fontWeight"]],
  ["letter-spacing", ["letterSpacing"]],
  ["line-height", ["lineHeight"]],
  ["text-case", ["textTransform"]],
  ["text-decoration", ["textDecoration"]],
  ["typography", ["typography"]],
  ["opacity", ["opacity"]],
  ["rotation", ["rotation"]],
  ["shadow", ["shadow"]],
  ["x", ["x"]],
  ["y", ["y"]],
]);

// Penpot r1..r4: top-left, top-right, bottom-right, bottom-left, the order of
// a Canonical cornerRadius array.
export const CORNER_BINDINGS = Object.freeze([
  ["r1", "radiusTopLeft"],
  ["r2", "radiusTopRight"],
  ["r3", "radiusBottomRight"],
  ["r4", "radiusBottomLeft"],
]);

// The binding fields an applied Token name stands for, for nodes written
// before the adapter stored bindings: {"fill": "color.brand"} binds fill.
export function appliedTokenFields(appliedTokens) {
  const fields = {};
  for (const [attribute, name] of Object.entries(appliedTokens ?? {})) {
    const corner = CORNER_BINDINGS.find(([key]) => key === attribute);
    if (corner) fields[corner[1]] = name;
    else if (attribute === "row-gap") fields.rowGap = name;
    else if (attribute === "column-gap") fields.columnGap = name;
    else {
      const entry = PENPOT_TOKEN_BINDINGS.find(([key]) => key === attribute);
      if (entry) fields[entry[1][0]] = name;
    }
  }
  return fields;
}

// The applied Tokens the App shows for a node: each binding to a Token in
// the package's own library, by the attributes it applies to, plus names an
// older App stored. The Background sends this with every node, so the App
// translates nothing itself. names: Map of Token id to name; packageId: the
// package whose library the App holds.
export function penpotAppliedTokens(node, names, packageId) {
  const bindings = node.tokenBindings ?? {};
  const name = (reference) =>
    reference && reference.packageId === packageId ? names.get(reference.assetId) : undefined;
  const applied = { ...(node.appliedTokens ?? {}) };
  const set = (attribute, reference) => {
    const token = name(reference);
    if (token) applied[attribute] = token;
  };
  // One Token on both gap axes, or per axis; one on four corners, or per corner.
  set("row-gap", bindings.rowGap ?? bindings.itemSpacing);
  set("column-gap", bindings.columnGap ?? bindings.itemSpacing);
  for (const [attribute, field] of CORNER_BINDINGS) set(attribute, bindings[field] ?? bindings.cornerRadius);
  for (const [attribute, fields] of PENPOT_TOKEN_BINDINGS) {
    const field = fields.find((candidate) => bindings[candidate]);
    if (field) set(attribute, bindings[field]);
  }
  return applied;
}

// Token names of a package's own library: its token sets and DTCG files.
export function ownTokenNames(snapshot) {
  const names = new Map();
  for (const entry of snapshot.manifest.entries.tokens ?? []) {
    const value = snapshot.entries[entry];
    for (const set of value?.sets ?? []) for (const token of set.tokens ?? []) names.set(token.id, token.name);
  }
  for (const token of snapshot.domain?.tokens?.values() ?? []) if (!names.has(token.id)) names.set(token.id, token.path);
  return names;
}

// Marks every node of a node map with the applied Tokens the App shows.
export function annotatePenpotAppliedTokens(nodes, snapshot, names = ownTokenNames(snapshot)) {
  const packageId = snapshot.manifest.packageId;
  for (const node of Object.values(nodes ?? {})) {
    const applied = penpotAppliedTokens(node, names, packageId);
    if (Object.keys(applied).length) node.penpotAppliedTokens = applied;
  }
  return nodes;
}
