import { fail } from "@smallpen/core";
import { canonicalNumber, COMPONENT_TOUCHED_GROUPS, isRecord, normalizeType, PENPOT_CORNER_ATTRIBUTES } from "./compile-common.mjs";
import { runtimeNodeId } from "./compile-descriptors.mjs";
import { compileFills, compileMediaReference, compileStrokes } from "./compile-paint.mjs";
import { compileTextContent } from "./compile-text.mjs";
import { compileAppliedTokenBindings, compileAppliedTokens } from "./compile-tokens.mjs";

const TYPOGRAPHY_OVERRIDE_FIELDS = {
  "font-family": "fontFamily", "font-size": "fontSize", "font-weight": "fontWeight",
  "letter-spacing": "letterSpacing", "line-height": "lineHeight",
};
const LAYOUT_OBJECT_ATTRS = new Set(["layout-gap", "layout-padding", "layout-item-margin", "constraints-h", "constraints-v", "exports", "pathData", "points"]);
const LAYOUT_BOOL_ATTRS = new Set(["layout-item-absolute", "fixed-scroll"]);
const LAYOUT_NUM_ATTRS = new Set(["layout-item-max-h", "layout-item-min-h", "layout-item-max-w", "layout-item-min-w", "layout-item-z-index"]);
const GROW_TYPES = new Set(["auto-height", "auto-width", "fixed"]);
const GRID_CELL_FIELDS = ["id", "row", "column", "row-span", "column-span", "position", "align-self", "justify-self", "area-name"];
const LAYOUT_VALUE_ATTRIBUTES = [
  "layout", "layout-flex-dir", "layout-grid-dir", "layout-justify-items", "layout-gap-type",
  "layout-gap", "layout-align-items", "layout-justify-content", "layout-align-content",
  "layout-wrap-type", "layout-padding-type", "layout-padding", "layout-item-margin",
  "layout-item-margin-type", "layout-item-h-sizing", "layout-item-v-sizing",
  "layout-item-max-h", "layout-item-min-h", "layout-item-max-w", "layout-item-min-w",
  "layout-item-align-self", "layout-item-absolute", "layout-item-z-index",
  "constraints-h", "constraints-v", "fixed-scroll", "exports", "pathData", "points",
];

export function cornerRadii(value) {
  if (typeof value === "number") return [value, value, value, value];
  if (Array.isArray(value) && value.length === 4) return [...value];
  return [0, 0, 0, 0];
}

function compileAppliedTokensAttribute(operation, value, node, snapshot) {
  const applied = compileAppliedTokens(value);
  compileAppliedTokenBindings(operation, applied, node, snapshot);
  if (Object.keys(applied).length > 0) operation.changes.appliedTokens = applied;
  else if (node.appliedTokens !== undefined) operation.changes.appliedTokens = null;
}

function clearAppliedTokens(operation, node, snapshot) {
  compileAppliedTokenBindings(operation, {}, node, snapshot);
  operation.changes.appliedTokens = null;
}

const clearPresentField = (operation, node, _s, { canonicalKey }) => {
  if (Object.hasOwn(node, canonicalKey)) operation.changes[canonicalKey] = null;
};

function compileCorner(operation, value, node, _s, { penpotKey: attr }) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    fail("invalid_corner_radius", `Penpot ${attr} must be a finite non-negative number`, { attr, value });
  }
  const radii = cornerRadii(operation.changes.cornerRadius ?? node.cornerRadius);
  radii[PENPOT_CORNER_ATTRIBUTES.get(attr)] = canonicalNumber(value);
  operation.changes.cornerRadius = radii.every((r) => r === 0) ? null : radii;
}

function compileRecordList(operation, value, field, code, message) {
  if (!Array.isArray(value) || value.some((item) => !isRecord(item))) fail(code, message);
  operation.changes[field] = structuredClone(value);
}

function compileEffect(operation, value, _n, _s, { canonicalKey: field, penpotKey: attr }) {
  if (!((Array.isArray(value) && value.every(isRecord)) || isRecord(value))) {
    fail("invalid_penpot_effect", `Penpot ${attr} must be an object or array of objects`, { attr, value });
  }
  operation.changes[field] = structuredClone(value);
}

function compileGridTracks(operation, value, _n, _s, { penpotKey: attr }) {
  if (value === null || value === undefined) { operation.changes[attr] = null; return; }
  if (!Array.isArray(value) || value.some((t) => !isRecord(t))) {
    fail("invalid_penpot_layout", `Penpot ${attr} must be an array of tracks`, { attr, value });
  }
  operation.changes[attr] = value.map((t) => ({ type: String(t.type), ...(t.value == null ? {} : { value: t.value }) }));
}

function compileGridCells(operation, value, _n, snapshot, { penpotKey: attr }) {
  if (value === null || value === undefined) { operation.changes[attr] = null; return; }
  if (!isRecord(value)) fail("invalid_penpot_layout", "Penpot layout-grid-cells must be an object of cells", { attr });
  const nodeIdOf = (runtimeId) => {
    const key = String(runtimeId);
    return snapshot.runtime.reverseNodes?.[key]?.nodeId ??
      snapshot.runtime.reverseComponentNodes?.[key]?.nodeId ??
      snapshot.addedNodeIds?.get(key) ??
      runtimeNodeId(key);
  };
  operation.changes[attr] = Object.fromEntries(Object.entries(value).map(([id, cell]) => {
    if (!isRecord(cell)) fail("invalid_penpot_layout", "A Penpot grid cell must be an object", { attr, id });
    const out = {};
    for (const f of GRID_CELL_FIELDS) if (cell[f] != null) out[f] = typeof cell[f] === "number" ? cell[f] : String(cell[f]);
    out.shapes = (cell.shapes ?? []).map(nodeIdOf);
    return [String(id), out];
  }));
}

function compileLayoutValue(operation, value, _n, _s, { penpotKey: attr }) {
  if (value === null || value === undefined) { operation.changes[attr] = null; return; }
  if (LAYOUT_OBJECT_ATTRS.has(attr)) {
    if (!isRecord(value)) {
      if (attr === "pathData" && typeof value !== "string") fail("invalid_penpot_path", `Penpot ${attr} must be a string`, { attr, value });
      if (attr === "points" && !Array.isArray(value)) fail("invalid_penpot_path", "Penpot points must be an array", { attr, value });
      if (attr !== "exports" && attr !== "pathData" && attr !== "points" &&
          !(attr === "constraints-h" || (attr === "constraints-v" && typeof value === "string"))) {
        fail("invalid_penpot_layout", `Penpot ${attr} must be an object`, { attr, value });
      }
    }
    if (attr === "exports" && !Array.isArray(value)) fail("invalid_penpot_export", "Penpot exports must be an array", { attr, value });
  } else if (LAYOUT_BOOL_ATTRS.has(attr)) {
    if (typeof value !== "boolean") fail("invalid_penpot_layout", `Penpot ${attr} must be boolean`, { attr, value });
  } else if (LAYOUT_NUM_ATTRS.has(attr)) {
    if (typeof value !== "number" || !Number.isFinite(value)) fail("invalid_penpot_layout", `Penpot ${attr} must be a finite number`, { attr, value });
  } else if (typeof value !== "string") {
    fail("invalid_penpot_layout", `Penpot ${attr} must be a string`, { attr, value });
  }
  operation.changes[attr] = structuredClone(value);
}

function compileOptionalFlag(code) {
  return (operation, value, node, _s, { canonicalKey: field, penpotKey: attr }) => {
    if (typeof value !== "boolean") fail(code, `Penpot ${attr} must be ${code === "invalid_node_flip" ? "boolean" : "a boolean"}`, { value });
    if (value) operation.changes[field] = true;
    else if (Object.hasOwn(node, field)) operation.changes[field] = null;
  };
}

const compileFlip = compileOptionalFlag("invalid_node_flip");
const compileLock = compileOptionalFlag("invalid_node_boolean");

function compileBooleanAttribute(operation, value, node, _s, { penpotKey: attr }) {
  if (value === null || value === undefined) { if (Object.hasOwn(node, attr)) operation.changes[attr] = null; return; }
  if (typeof value !== "boolean") fail("invalid_node_boolean", `Penpot ${attr} must be a boolean`, { attr, value });
  operation.changes[attr] = value;
}

function compileOpacity(operation, value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
    fail("invalid_opacity", "Penpot opacity must be a finite number between 0 and 1");
  }
  operation.changes.opacity = value;
}

const PENPOT_ATTRIBUTE_CODECS = new Map([
  { penpotKey: "applied-tokens", canonicalKey: "appliedTokens", clear: clearAppliedTokens, compile: compileAppliedTokensAttribute },
  ...["r1", "r2", "r3", "r4"].map((penpotKey) => ({ penpotKey, canonicalKey: "cornerRadius", nullDefault: 0, compile: compileCorner })),
  { penpotKey: "fills", canonicalKey: "fills", compile: (op, v, n, s) => { op.changes.fills = compileFills(v, s, n.fills); } },
  { penpotKey: "content", canonicalKey: null, compile: compileTextContent },
  { penpotKey: "strokes", canonicalKey: "strokes", compile: (op, v, _n, s) => { op.changes.strokes = compileStrokes(v, s); } },
  { penpotKey: "interactions", canonicalKey: "interactions", compile: (op, v) => compileRecordList(op, v, "interactions", "invalid_penpot_interactions", "Penpot interactions must be an array of objects") },
  { penpotKey: "shadow", canonicalKey: "shadow", compile: compileEffect },
  { penpotKey: "blur", canonicalKey: "blur", compile: compileEffect },
  { penpotKey: "background-blur", canonicalKey: "backgroundBlur", compile: compileEffect },
  { penpotKey: "layout-grid-rows", canonicalKey: "layout-grid-rows", compile: compileGridTracks },
  { penpotKey: "layout-grid-columns", canonicalKey: "layout-grid-columns", compile: compileGridTracks },
  { penpotKey: "layout-grid-cells", canonicalKey: "layout-grid-cells", compile: compileGridCells },
  ...LAYOUT_VALUE_ATTRIBUTES.map((penpotKey) => ({ penpotKey, canonicalKey: penpotKey, compile: compileLayoutValue })),
  { penpotKey: "metadata", canonicalKey: "mediaRef", clear: clearPresentField, compile: (op, v, n, s) => { if (n.type !== "IMAGE") fail("unexpected_media_attribute", "Only a Penpot image can change metadata"); op.changes.mediaRef = compileMediaReference(s, v); } },
  { penpotKey: "typography-overrides", canonicalKey: "typography-overrides", compile: (op, v, n) => {
    if (!Array.isArray(v)) fail("invalid_typography_overrides", "Penpot typography-overrides must be an array of text attributes");
    const fields = [...new Set(v.map(normalizeType).map((name) => TYPOGRAPHY_OVERRIDE_FIELDS[name]).filter(Boolean))].sort();
    if (fields.length) op.changes["typography-overrides"] = fields;
    else if (Object.hasOwn(n, "typography-overrides")) op.changes["typography-overrides"] = null;
  } },
  { penpotKey: "touched", canonicalKey: "touched", compile: (op, v) => {
    if (!Array.isArray(v)) fail("invalid_component_touched", "Penpot touched must be an array");
    const groups = v.map(normalizeType);
    if (new Set(groups).size !== groups.length || groups.some((g) => !COMPONENT_TOUCHED_GROUPS.has(g))) {
      fail("unsupported_component_touched_group", "Penpot touched contains an unsupported or duplicate group");
    }
    op.changes.touched = groups;
  } },
  { penpotKey: "rotation", canonicalKey: "rotation", nullDefault: 0, compile: (op, v, n) => {
    if (typeof v !== "number" || !Number.isFinite(v)) fail("invalid_node_rotation", "Penpot rotation must be finite");
    const rot = ((v % 360) + 360) % 360;
    if (rot === 0) { if (Object.hasOwn(n, "rotation")) op.changes.rotation = null; }
    else op.changes.rotation = rot;
  } },
  { penpotKey: "flip-x", canonicalKey: "flipX", nullDefault: false, compile: compileFlip },
  { penpotKey: "flip-y", canonicalKey: "flipY", nullDefault: false, compile: compileFlip },
  { penpotKey: "grow-type", canonicalKey: "growType", clear: clearPresentField, compile: (op, v, n) => {
    if (n.type !== "TEXT") fail("unexpected_text_attribute", "Only a Penpot text shape can grow");
    const growType = normalizeType(v);
    if (!GROW_TYPES.has(growType)) fail("invalid_text_grow_type", `Unsupported Penpot grow-type: ${String(v)}`);
    if (growType === "fixed") { if (Object.hasOwn(n, "growType")) op.changes.growType = null; }
    else op.changes.growType = growType;
  } },
  ...["x", "y", "width", "height"].map((penpotKey) => ({
    penpotKey, canonicalKey: penpotKey, required: penpotKey === "width" || penpotKey === "height",
    compile: (op, v, _n, _s, { penpotKey: attr }) => {
      if (typeof v !== "number" || !Number.isFinite(v)) fail("invalid_node_number", `Penpot ${attr} must be a finite number`, { attr, value: v });
      op.changes[attr] = canonicalNumber(v);
    },
  })),
  { penpotKey: "hidden", canonicalKey: "visible", nullDefault: false, compile: (op, v) => {
    if (typeof v !== "boolean") fail("invalid_node_visibility", "Penpot hidden must be a boolean", { value: v });
    op.changes.visible = !v;
  } },
  { penpotKey: "blocked", canonicalKey: "locked", nullDefault: false, compile: compileLock },
  { penpotKey: "proportion-lock", canonicalKey: "proportionLock", nullDefault: false, compile: (op, value, node, snapshot, entry) => {
    // Penpot defaults images to locked, so an explicit unlock must survive.
    if (value === false && (node.type === "IMAGE" || node.fills?.some((fill) => fill.type === "image"))) {
      op.changes.proportionLock = false;
    } else compileLock(op, value, node, snapshot, entry);
  } },
  ...["hide-fill-on-export", "hide-in-viewer", "masked-group", "show-content"].map((penpotKey) => ({ penpotKey, canonicalKey: penpotKey, compile: compileBooleanAttribute })),
  { penpotKey: "blend-mode", canonicalKey: "blend-mode", compile: (op, v, _n, _s, { penpotKey: attr }) => {
    const mode = normalizeType(v);
    if (typeof mode !== "string" || !mode.length) fail("invalid_blend_mode", "Penpot blend-mode must be a non-empty name");
    op.changes[attr] = mode;
  } },
  { penpotKey: "svg-attrs", canonicalKey: "fillRule", compile: (op, value, node) => {
    if (!isRecord(value) || Object.keys(value).some((key) => key !== "fill-rule")) {
      fail("invalid_svg_attributes", "Expected the fill-rule attribute of an SVG path");
    }
    if (value["fill-rule"] !== undefined || node.fillRule !== undefined) op.changes.fillRule = value["fill-rule"] ?? null;
  } },
  { penpotKey: "bool-type", canonicalKey: "bool-type", compile: (op, v) => { op.changes["bool-type"] = normalizeType(v); } },
  { penpotKey: "grids", canonicalKey: "grids", compile: (op, v) => compileRecordList(op, v, "grids", "invalid_grids", "Penpot grids must be an array of objects") },
  { penpotKey: "name", canonicalKey: "name", required: true, compile: (op, v) => {
    if (typeof v !== "string") fail("invalid_node_name", "Penpot name must be a string", { value: v });
    op.changes.name = v;
  } },
  { penpotKey: "opacity", canonicalKey: "opacity", compile: compileOpacity },
].map((entry) => [entry.penpotKey, entry]));

export function compileAttribute(operation, attr, value, node, snapshot) {
  const entry = PENPOT_ATTRIBUTE_CODECS.get(attr);
  if (value === null && entry?.required !== true) {
    if (entry?.nullDefault !== undefined) compileAttribute(operation, attr, entry.nullDefault, node, snapshot);
    else if (entry?.clear) entry.clear(operation, node, snapshot, entry);
    else operation.changes[entry?.canonicalKey ?? attr] = null;
    return;
  }
  if (entry) entry.compile(operation, value, node, snapshot, entry);
  else compileOpacity(operation, value);
}
