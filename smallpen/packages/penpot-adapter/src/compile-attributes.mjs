import { fail } from "@smallpen/core";

import {
  canonicalNumber,
  COMPONENT_TOUCHED_GROUPS,
  isRecord,
  normalizeType,
  PENPOT_CORNER_ATTRIBUTES,
} from "./compile-common.mjs";
import { runtimeNodeId } from "./compile-descriptors.mjs";
import {
  compileFills,
  compileMediaReference,
  compileStrokes,
} from "./compile-paint.mjs";
import { compileTextContent } from "./compile-text.mjs";
import {
  compileAppliedTokenBindings,
  compileAppliedTokens,
} from "./compile-tokens.mjs";

// Penpot text attributes a type Token sets -> text style field names.
const TYPOGRAPHY_OVERRIDE_FIELDS = {
  "font-family": "fontFamily",
  "font-size": "fontSize",
  "font-weight": "fontWeight",
  "letter-spacing": "letterSpacing",
  "line-height": "lineHeight",
};

export function cornerRadii(value) {
  if (typeof value === "number") return [value, value, value, value];
  if (Array.isArray(value) && value.length === 4) return [...value];
  return [0, 0, 0, 0];
}

function compileAppliedTokensAttribute(operation, value, node, snapshot) {
  const applied = compileAppliedTokens(value);
  compileAppliedTokenBindings(operation, applied, node, snapshot);
  // Applied Tokens are bindings now; only an attribute the format cannot
  // bind stays a name. Older names give way to the bindings.
  if (Object.keys(applied).length > 0) operation.changes.appliedTokens = applied;
  else if (node.appliedTokens !== undefined) operation.changes.appliedTokens = null;
}

function clearAppliedTokens(operation, node, snapshot) {
  compileAppliedTokenBindings(operation, {}, node, snapshot);
  operation.changes.appliedTokens = null;
}

// A shape that cannot grow or hold media has nothing to clear.
function clearPresentField(operation, node, snapshot, { canonicalKey }) {
  if (Object.hasOwn(node, canonicalKey)) operation.changes[canonicalKey] = null;
}

function compileCorner(operation, value, node, snapshot, { penpotKey: attr }) {
  const cornerIndex = PENPOT_CORNER_ATTRIBUTES.get(attr);
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    fail(
      "invalid_corner_radius",
      `Penpot ${attr} must be a finite non-negative number`,
      { attr, value },
    );
  }
  const radii = cornerRadii(
    operation.changes.cornerRadius ?? node.cornerRadius,
  );
  radii[cornerIndex] = canonicalNumber(value);
  operation.changes.cornerRadius = radii.every((radius) => radius === 0)
    ? null
    : radii;
}

function compileFillsAttribute(operation, value, node, snapshot) {
  operation.changes.fills = compileFills(value, snapshot, node.fills);
}

function compileStrokesAttribute(operation, value, node, snapshot) {
  operation.changes.strokes = compileStrokes(value, snapshot);
}

function compileInteractions(operation, value) {
  if (
    !Array.isArray(value) ||
    value.some((interaction) => !isRecord(interaction))
  ) {
    fail(
      "invalid_penpot_interactions",
      "Penpot interactions must be an array of objects",
    );
  }
  operation.changes.interactions = structuredClone(value);
}

function compileEffect(operation, value, node, snapshot, { canonicalKey: field, penpotKey: attr }) {
  if (!(
    (Array.isArray(value) && value.every((entry) => isRecord(entry))) ||
    isRecord(value)
  )) {
    fail(
      "invalid_penpot_effect",
      `Penpot ${attr} must be an object or array of objects`,
      { attr, value },
    );
  }
  operation.changes[field] = structuredClone(value);
}

function compileGridTracks(operation, value, node, snapshot, { penpotKey: attr }) {
  if (value === null || value === undefined) {
    operation.changes[attr] = null;
    return;
  }
  if (!Array.isArray(value) || value.some((track) => !isRecord(track))) {
    fail("invalid_penpot_layout", `Penpot ${attr} must be an array of tracks`, { attr, value });
  }
  operation.changes[attr] = value.map((track) => ({
    type: String(track.type),
    ...(track.value === undefined || track.value === null ? {} : { value: track.value }),
  }));
}

function compileGridCells(operation, value, node, snapshot, { penpotKey: attr }) {
  if (value === null || value === undefined) {
    operation.changes[attr] = null;
    return;
  }
  if (!isRecord(value)) fail("invalid_penpot_layout", "Penpot layout-grid-cells must be an object of cells", { attr });
  // Cells name their children by App id; the package names them by node id.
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
    for (const field of ["id", "row", "column", "row-span", "column-span", "position", "align-self", "justify-self", "area-name"]) {
      if (cell[field] !== undefined && cell[field] !== null) out[field] = typeof cell[field] === "number" ? cell[field] : String(cell[field]);
    }
    out.shapes = (cell.shapes ?? []).map(nodeIdOf);
    return [String(id), out];
  }));
}

// Layout, constraint, export and path attributes Penpot names the way the
// canonical node stores them.
function compileLayoutValue(operation, value, node, snapshot, { penpotKey: attr }) {
  if (value === null || value === undefined) {
    operation.changes[attr] = null;
    return;
  }
  if (
    [
      "layout-gap",
      "layout-padding",
      "layout-item-margin",
      "constraints-h",
      "constraints-v",
      "exports",
      "pathData",
      "points",
    ].includes(attr)
  ) {
    if (!isRecord(value)) {
      if (attr === "pathData" && typeof value !== "string") {
        fail("invalid_penpot_path", `Penpot ${attr} must be a string`, {
          attr,
          value,
        });
      }
      if (attr === "points" && !Array.isArray(value)) {
        fail("invalid_penpot_path", "Penpot points must be an array", {
          attr,
          value,
        });
      }
      if (
        attr !== "exports" &&
        !["pathData", "points"].includes(attr) &&
        !(
          attr === "constraints-h" ||
          (attr === "constraints-v" && typeof value === "string")
        )
      ) {
        fail("invalid_penpot_layout", `Penpot ${attr} must be an object`, {
          attr,
          value,
        });
      }
    }
    if (attr === "exports" && !Array.isArray(value)) {
      fail("invalid_penpot_export", "Penpot exports must be an array", {
        attr,
        value,
      });
    }
  } else if (["layout-item-absolute", "fixed-scroll"].includes(attr)) {
    if (typeof value !== "boolean") {
      fail("invalid_penpot_layout", `Penpot ${attr} must be boolean`, {
        attr,
        value,
      });
    }
  } else if (
    [
      "layout-item-max-h",
      "layout-item-min-h",
      "layout-item-max-w",
      "layout-item-min-w",
      "layout-item-z-index",
    ].includes(attr)
  ) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      fail(
        "invalid_penpot_layout",
        `Penpot ${attr} must be a finite number`,
        { attr, value },
      );
    }
  } else if (typeof value !== "string") {
    fail("invalid_penpot_layout", `Penpot ${attr} must be a string`, {
      attr,
      value,
    });
  }
  operation.changes[attr] = structuredClone(value);
}

function compileMetadata(operation, value, node, snapshot) {
  if (node.type !== "IMAGE") {
    fail(
      "unexpected_media_attribute",
      "Only a Penpot image can change metadata",
    );
  }
  operation.changes.mediaRef = compileMediaReference(snapshot, value);
}

// The fields of a type Token this text sets itself, in the App's names.
function compileTypographyOverrides(operation, value, node) {
  if (!Array.isArray(value)) {
    fail("invalid_typography_overrides", "Penpot typography-overrides must be an array of text attributes");
  }
  const fields = [...new Set(value.map(normalizeType).map((name) => TYPOGRAPHY_OVERRIDE_FIELDS[name]).filter(Boolean))].sort();
  if (fields.length) operation.changes["typography-overrides"] = fields;
  else if (Object.hasOwn(node, "typography-overrides")) operation.changes["typography-overrides"] = null;
}

function compileTouchedAttribute(operation, value) {
  if (!Array.isArray(value)) {
    fail("invalid_component_touched", "Penpot touched must be an array");
  }
  const groups = value.map(normalizeType);
  if (
    new Set(groups).size !== groups.length ||
    groups.some((group) => !COMPONENT_TOUCHED_GROUPS.has(group))
  ) {
    fail(
      "unsupported_component_touched_group",
      "Penpot touched contains an unsupported or duplicate group",
    );
  }
  operation.changes.touched = groups;
}

function compileRotation(operation, value, node) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    fail("invalid_node_rotation", "Penpot rotation must be finite");
  }
  const rotation = ((value % 360) + 360) % 360;
  if (rotation === 0) {
    if (Object.hasOwn(node, "rotation")) operation.changes.rotation = null;
  } else {
    operation.changes.rotation = rotation;
  }
}

function compileFlip(operation, value, node, snapshot, { canonicalKey: field, penpotKey: attr }) {
  if (typeof value !== "boolean") {
    fail("invalid_node_flip", `Penpot ${attr} must be boolean`);
  }
  if (value) {
    operation.changes[field] = true;
  } else if (Object.hasOwn(node, field)) {
    operation.changes[field] = null;
  }
}

function compileGrowType(operation, value, node) {
  if (node.type !== "TEXT") {
    fail("unexpected_text_attribute", "Only a Penpot text shape can grow");
  }
  const growType = normalizeType(value);
  if (!new Set(["auto-height", "auto-width", "fixed"]).has(growType)) {
    fail(
      "invalid_text_grow_type",
      `Unsupported Penpot grow-type: ${String(value)}`,
    );
  }
  if (growType === "fixed") {
    if (Object.hasOwn(node, "growType")) operation.changes.growType = null;
  } else {
    operation.changes.growType = growType;
  }
}

function compileGeometryNumber(operation, value, node, snapshot, { penpotKey: attr }) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    fail("invalid_node_number", `Penpot ${attr} must be a finite number`, {
      attr,
      value,
    });
  }
  operation.changes[attr] = canonicalNumber(value);
}

function compileHidden(operation, value) {
  if (typeof value !== "boolean") {
    fail("invalid_node_visibility", "Penpot hidden must be a boolean", {
      value,
    });
  }
  operation.changes.visible = !value;
}

function compileLock(operation, value, node, snapshot, { canonicalKey: field, penpotKey: attr }) {
  if (typeof value !== "boolean") {
    fail("invalid_node_boolean", `Penpot ${attr} must be a boolean`, {
      value,
    });
  }
  if (value) {
    operation.changes[field] = true;
  } else if (Object.hasOwn(node, field)) {
    operation.changes[field] = null;
  }
}

// Penpot clears these by removing them (unmask drops :masked-group).
function compileBooleanAttribute(operation, value, node, snapshot, { penpotKey: attr }) {
  if (value === null || value === undefined) {
    if (Object.hasOwn(node, attr)) operation.changes[attr] = null;
    return;
  }
  if (typeof value !== "boolean") {
    fail("invalid_node_boolean", `Penpot ${attr} must be a boolean`, {
      attr,
      value,
    });
  }
  operation.changes[attr] = value;
}

function compileBlendMode(operation, value, node, snapshot, { penpotKey: attr }) {
  const blendMode = normalizeType(value);
  if (typeof blendMode !== "string" || blendMode.length === 0) {
    fail("invalid_blend_mode", "Penpot blend-mode must be a non-empty name");
  }
  operation.changes[attr] = blendMode;
}

function compileGrids(operation, value) {
  if (!Array.isArray(value) || value.some((grid) => !isRecord(grid))) {
    fail("invalid_grids", "Penpot grids must be an array of objects");
  }
  operation.changes.grids = structuredClone(value);
}

function compileName(operation, value) {
  if (typeof value !== "string") {
    fail("invalid_node_name", "Penpot name must be a string", { value });
  }
  operation.changes.name = value;
}

function compileOpacity(operation, value) {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 1
  ) {
    fail(
      "invalid_opacity",
      "Penpot opacity must be a finite number between 0 and 1",
    );
  }
  operation.changes.opacity = value;
}

const LAYOUT_VALUE_ATTRIBUTES = [
  "layout",
  "layout-flex-dir",
  "layout-grid-dir",
  "layout-justify-items",
  "layout-gap-type",
  "layout-gap",
  "layout-align-items",
  "layout-justify-content",
  "layout-align-content",
  "layout-wrap-type",
  "layout-padding-type",
  "layout-padding",
  "layout-item-margin",
  "layout-item-margin-type",
  "layout-item-h-sizing",
  "layout-item-v-sizing",
  "layout-item-max-h",
  "layout-item-min-h",
  "layout-item-max-w",
  "layout-item-min-w",
  "layout-item-align-self",
  "layout-item-absolute",
  "layout-item-z-index",
  "constraints-h",
  "constraints-v",
  "fixed-scroll",
  "exports",
  "pathData",
  "points",
];

// One entry per Penpot shape attribute: the canonical node field it writes
// (null when the compiler writes several), how a cleared (nil) value reads,
// and the compiler. `nullDefault` is the value a nil flag, corner or turn
// means; `required` attributes are never cleared, so a nil one reaches the
// compiler and fails there; `clear` replaces the plain null of
// `canonicalKey ?? penpotKey`.
const PENPOT_ATTRIBUTE_CODECS = new Map(
  [
    {
      penpotKey: "applied-tokens",
      canonicalKey: "appliedTokens",
      clear: clearAppliedTokens,
      compile: compileAppliedTokensAttribute,
    },
    ...["r1", "r2", "r3", "r4"].map((penpotKey) => ({
      penpotKey,
      canonicalKey: "cornerRadius",
      nullDefault: 0,
      compile: compileCorner,
    })),
    { penpotKey: "fills", canonicalKey: "fills", compile: compileFillsAttribute },
    // PATH content is normalized to local pathData in compileNodeUpdate
    // (where the shape's absolute origin is known); everything else is text.
    { penpotKey: "content", canonicalKey: null, compile: compileTextContent },
    { penpotKey: "strokes", canonicalKey: "strokes", compile: compileStrokesAttribute },
    { penpotKey: "interactions", canonicalKey: "interactions", compile: compileInteractions },
    { penpotKey: "shadow", canonicalKey: "shadow", compile: compileEffect },
    { penpotKey: "blur", canonicalKey: "blur", compile: compileEffect },
    { penpotKey: "background-blur", canonicalKey: "backgroundBlur", compile: compileEffect },
    { penpotKey: "layout-grid-rows", canonicalKey: "layout-grid-rows", compile: compileGridTracks },
    { penpotKey: "layout-grid-columns", canonicalKey: "layout-grid-columns", compile: compileGridTracks },
    { penpotKey: "layout-grid-cells", canonicalKey: "layout-grid-cells", compile: compileGridCells },
    ...LAYOUT_VALUE_ATTRIBUTES.map((penpotKey) => ({
      penpotKey,
      canonicalKey: penpotKey,
      compile: compileLayoutValue,
    })),
    {
      penpotKey: "metadata",
      canonicalKey: "mediaRef",
      clear: clearPresentField,
      compile: compileMetadata,
    },
    {
      penpotKey: "typography-overrides",
      canonicalKey: "typography-overrides",
      compile: compileTypographyOverrides,
    },
    { penpotKey: "touched", canonicalKey: "touched", compile: compileTouchedAttribute },
    { penpotKey: "rotation", canonicalKey: "rotation", nullDefault: 0, compile: compileRotation },
    { penpotKey: "flip-x", canonicalKey: "flipX", nullDefault: false, compile: compileFlip },
    { penpotKey: "flip-y", canonicalKey: "flipY", nullDefault: false, compile: compileFlip },
    {
      penpotKey: "grow-type",
      canonicalKey: "growType",
      clear: clearPresentField,
      compile: compileGrowType,
    },
    { penpotKey: "x", canonicalKey: "x", compile: compileGeometryNumber },
    { penpotKey: "y", canonicalKey: "y", compile: compileGeometryNumber },
    { penpotKey: "width", canonicalKey: "width", required: true, compile: compileGeometryNumber },
    { penpotKey: "height", canonicalKey: "height", required: true, compile: compileGeometryNumber },
    { penpotKey: "hidden", canonicalKey: "visible", nullDefault: false, compile: compileHidden },
    { penpotKey: "blocked", canonicalKey: "locked", nullDefault: false, compile: compileLock },
    {
      penpotKey: "proportion-lock",
      canonicalKey: "proportionLock",
      nullDefault: false,
      compile: compileLock,
    },
    ...["hide-fill-on-export", "hide-in-viewer", "masked-group", "show-content"].map(
      (penpotKey) => ({
        penpotKey,
        canonicalKey: penpotKey,
        compile: compileBooleanAttribute,
      }),
    ),
    { penpotKey: "blend-mode", canonicalKey: "blend-mode", compile: compileBlendMode },
    { penpotKey: "grids", canonicalKey: "grids", compile: compileGrids },
    { penpotKey: "name", canonicalKey: "name", required: true, compile: compileName },
    { penpotKey: "opacity", canonicalKey: "opacity", compile: compileOpacity },
  ].map((entry) => [entry.penpotKey, entry]),
);

export function compileAttribute(operation, attr, value, node, snapshot) {
  const entry = PENPOT_ATTRIBUTE_CODECS.get(attr);
  if (value === null && entry?.required !== true) {
    // Penpot inverse/undo edits clear attributes with an explicit null
    // (changes_builder `update-shapes` sets an attr the shape lacked back to
    // nil, and Penpot dissocs it). Flags and corners fall back to their
    // Penpot default; any other attr removes its canonical field, which the
    // update-presentation-node contract spells as null.
    if (entry?.nullDefault !== undefined) {
      compileAttribute(operation, attr, entry.nullDefault, node, snapshot);
    } else if (entry?.clear) {
      entry.clear(operation, node, snapshot, entry);
    } else {
      operation.changes[entry?.canonicalKey ?? attr] = null;
    }
    return;
  }
  // Any other attribute the commit gate let through is read as opacity.
  if (entry) entry.compile(operation, value, node, snapshot, entry);
  else compileOpacity(operation, value);
}
