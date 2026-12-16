import {
  fail,
  invertMatrix,
  relativeNodeMatrix,
  relativePlacement,
  ROOT_PLACEMENT,
  SMALLPEN_FORMAT_CAPABILITIES,
} from "@smallpen/core";

import { compileAttribute } from "./compile-attributes.mjs";
import {
  COMPONENT_TOUCHED_GROUPS,
  isRecord,
  normalizeType,
  PENPOT_WRITE,
} from "./compile-common.mjs";
import {
  canonicalNodeType,
  nodeDescriptor,
  referencedComponentDescriptor,
  referencedSourceNodeDescriptor,
} from "./compile-descriptors.mjs";
import {
  compilePathContent,
  finiteRect,
  penpotPlacement,
  penpotRelativeFlips,
} from "./compile-geometry.mjs";
import {
  compileFills,
  compileMediaReference,
  compileStrokes,
  sameFills,
} from "./compile-paint.mjs";
import {
  compilePlainTextContent,
  DEFAULT_TEXT_FILLS,
} from "./compile-text.mjs";
import {
  compileAppliedTokenBindings,
  compileAppliedTokens,
} from "./compile-tokens.mjs";

function compileTouched(value) {
  if (value === undefined || value === null) return undefined;
  const items = value instanceof Set ? [...value] : value;
  if (!Array.isArray(items)) {
    fail("invalid_component_touched", "Penpot touched must be an array or set");
  }
  const groups = items.map(normalizeType);
  if (
    new Set(groups).size !== groups.length ||
    groups.some((group) => !COMPONENT_TOUCHED_GROUPS.has(group))
  ) {
    fail(
      "unsupported_component_touched_group",
      "Penpot touched contains an unsupported or duplicate group",
    );
  }
  return groups;
}

// Supported attributes canonicalAddedNode does not place itself.
const PENPOT_ADDED_ATTRIBUTES = PENPOT_WRITE.attributes.filter(
  (attr) =>
    ![
      "applied-tokens",
      "content",
      "fills",
      "flip-x",
      "flip-y",
      "grow-type",
      "height",
      "hidden",
      "interactions",
      "metadata",
      "name",
      "opacity",
      "pathData",
      "r1",
      "r2",
      "r3",
      "r4",
      "rotation",
      "strokes",
      "type",
      "touched",
      "width",
      "x",
      "y",
    ].includes(attr),
);

export function canonicalAddedNode(
  snapshot,
  value,
  page,
  runtimeId = value?.id,
  parentPlacement = ROOT_PLACEMENT,
  movedChildIds = null,
) {
  if (!isRecord(value)) {
    fail("invalid_penpot_node", "Penpot node must contain an object");
  }
  if (String(value.id) !== String(runtimeId)) {
    fail("penpot_node_id_mismatch", "Penpot node key and id differ");
  }
  const descriptor = nodeDescriptor(snapshot, runtimeId, page, true);
  const baseType = canonicalNodeType(value.type);
  const componentRuntimeId = value["component-id"];
  const shapeRef = value["shape-ref"];
  const mainInstance = value["main-instance"] === true;
  const instanceRoot = value["component-root"] === true;
  const type = mainInstance
    ? "COMPONENT"
    : instanceRoot && shapeRef !== undefined && shapeRef !== null
      ? "INSTANCE"
      : baseType;
  if (
    value.rotation !== undefined &&
    value.rotation !== null &&
    (typeof value.rotation !== "number" || !Number.isFinite(value.rotation))
  ) {
    fail("invalid_node_rotation", "Penpot rotation must be finite");
  }
  const path = type === "PATH" || normalizeType(value.type) === "bool";
  if (!(path && finiteRect(value.selrect))) {
    for (const axis of ["x", "y"]) {
      if (!Number.isFinite(value[axis])) {
        fail("invalid_node_number", `Penpot ${axis} must be a finite number`, {
          attr: axis,
          value: value[axis],
        });
      }
    }
  }
  const placement = penpotPlacement(value, ROOT_PLACEMENT, path);
  const relative = relativePlacement(parentPlacement, placement, [
    penpotRelativeFlips(parentPlacement, placement),
  ]);
  const node = {
    // Children a same-commit mov-objects re-parents must not ride on the
    // parent node: the move attaches them, and keeping the reference would
    // give them two parents in the Package.
    children: (value.shapes ?? [])
      .filter((childRuntimeId) => {
        return !(movedChildIds && movedChildIds.has(String(childRuntimeId)));
      })
      .map((childRuntimeId) => {
        return nodeDescriptor(snapshot, childRuntimeId, page, true).nodeId;
      }),
    height: path && finiteRect(value.selrect) ? placement.height : value.height,
    id: descriptor.nodeId,
    name: value.name,
    type,
    width: path && finiteRect(value.selrect) ? placement.width : value.width,
    x: relative.x,
    y: relative.y,
  };
  if (value["applied-tokens"] !== undefined && value["applied-tokens"] !== null) {
    const applied = compileAppliedTokens(value["applied-tokens"]);
    const bound = { changes: {} };
    compileAppliedTokenBindings(bound, applied, node, snapshot);
    node.appliedTokens = applied;
    if (bound.changes.tokenBindings) {
      node.tokenBindings = bound.changes.tokenBindings;
    }
  }
  if (value.interactions !== undefined && value.interactions !== null) {
    if (
      !Array.isArray(value.interactions) ||
      value.interactions.some((interaction) => !isRecord(interaction))
    ) {
      fail(
        "invalid_penpot_interactions",
        "Penpot interactions must be an array of objects",
      );
    }
    node.interactions = structuredClone(value.interactions);
  }
  if (componentRuntimeId !== undefined && componentRuntimeId !== null) {
    const { descriptor: component, owner } = referencedComponentDescriptor(
      snapshot,
      componentRuntimeId,
      value["component-file"],
    );
    node.componentId =
      owner === snapshot
        ? component.componentId
        : {
            assetId: component.componentId,
            packageId: owner.manifest.packageId,
          };
    if (component.variantId !== undefined) {
      node.componentVariantId = component.variantId;
    }
  }
  if (shapeRef !== undefined && shapeRef !== null) {
    node.sourceNodeId = referencedSourceNodeDescriptor(
      snapshot,
      shapeRef,
    ).descriptor.nodeId;
  }
  const touched = compileTouched(value.touched);
  if (touched !== undefined) node.touched = touched;
  if (type === "TEXT") {
    if (Array.isArray(value.fills) && value.fills.length > 0) {
      fail(
        "unsupported_penpot_text_shape_fills",
        "Penpot text color must be stored in its content spans",
      );
    }
    const content = compilePlainTextContent(value.content, {
      allowMissing: true,
      snapshot,
    });
    node.text = content.text;
    if (content.textBlocks !== undefined) {
      node.textBlocks = content.textBlocks;
    }
    if (Object.keys(content.textStyle).length > 0) {
      node.textStyle = content.textStyle;
    }
    if (!sameFills(content.fills, DEFAULT_TEXT_FILLS)) {
      node.fills = content.fills;
    }
    const growType = normalizeType(value["grow-type"] ?? "fixed");
    if (!new Set(["auto-height", "auto-width", "fixed"]).has(growType)) {
      fail(
        "invalid_text_grow_type",
        `Unsupported Penpot grow-type: ${String(growType)}`,
      );
    }
    if (growType !== "fixed") node.growType = growType;
  } else if (type === "IMAGE") {
    node.mediaRef = compileMediaReference(snapshot, value.metadata);
    if (Array.isArray(value.fills))
      node.fills = compileFills(value.fills, snapshot);
  } else if (Array.isArray(value.fills)) {
    node.fills = compileFills(value.fills, snapshot);
  }
  if (
    [value.r1, value.r2, value.r3, value.r4].some((item) => item !== undefined)
  ) {
    node.cornerRadius = [
      value.r1 ?? 0,
      value.r2 ?? 0,
      value.r3 ?? 0,
      value.r4 ?? 0,
    ];
  }
  if (value.opacity !== undefined && value.opacity !== null) {
    node.opacity = value.opacity;
  }
  // An undo restoring a deleted shape, a duplicate or a paste sends the whole
  // Penpot object: keep every other supported attribute it carries. Penpot
  // defaults stay implicit, as for a shape drawn from scratch.
  const carried = { changes: {} };
  for (const attr of PENPOT_ADDED_ATTRIBUTES) {
    const attrValue = value[attr];
    if (
      attrValue === undefined ||
      attrValue === null ||
      attrValue === false ||
      normalizeType(attrValue) === "normal" ||
      (Array.isArray(attrValue) && attrValue.length === 0)
    ) {
      continue;
    }
    compileAttribute(carried, attr, attrValue, node, snapshot);
  }
  for (const [field, fieldValue] of Object.entries(carried.changes)) {
    if (fieldValue !== null) node[field] = fieldValue;
  }
  if (relative.rotation !== 0) node.rotation = relative.rotation;
  if (relative.flipX) node.flipX = true;
  if (relative.flipY) node.flipY = true;
  if (Array.isArray(value.strokes) && value.strokes.length > 0) {
    node.strokes = compileStrokes(value.strokes, snapshot);
  }
  if (value.hidden !== undefined) node.visible = !value.hidden;
  if (type === "PATH") {
    // Penpot :points are the transformed box corners, derived from the box
    // and the transform; the canonical node keeps only its own geometry.
    if (value["path-data"] !== undefined) {
      node.pathData = structuredClone(value["path-data"]);
    }
    if (value["content"] !== undefined) {
      node.pathData = compilePathContent(
        value["content"],
        invertMatrix(
          relativeNodeMatrix(
            parentPlacement,
            relative,
            node.width,
            node.height,
          ),
        ),
      );
    }
  }
  return node;
}

// The fields a canonical node may hold. Penpot attributes are compiled to
// these names; a raw Penpot attribute reaching a node is a compiler bug.
const CANONICAL_NODE_FIELDS = new Set([
  ...SMALLPEN_FORMAT_CAPABILITIES.canonicalWrite.nodeFields,
  "children",
  "componentId",
  "componentVariantId",
  "id",
  "instance",
  "sourceNodeId",
  "type",
]);

export function requireCanonicalNodeFields(node) {
  const fields = Object.keys(node).filter(
    (field) => !CANONICAL_NODE_FIELDS.has(field),
  );
  if (fields.length > 0) {
    fail(
      "non_canonical_node_field",
      "Penpot node compiled to fields the Package does not define",
      { fields, nodeId: node.id },
    );
  }
  return node;
}
