import {
  canonicalParentIndex,
  fail,
  invertMatrix,
  overrideTouchedGroups,
  relativeNodeMatrix,
  relativePlacement,
  ROOT_PLACEMENT,
} from "@smallpen/core";

import { compileMediaReference } from "./compile-paint.mjs";
import { compileAttribute } from "./compile-attributes.mjs";
import {
  canonicalNumber,
  compileTokenValues,
  isRecord,
  normalizeType,
  PENPOT_ATTRIBUTES,
  PENPOT_DERIVED_ATTRIBUTES,
  PENPOT_GEOMETRY_ATTRIBUTES,
  PENPOT_WRITE,
  sameJsonValue,
} from "./compile-common.mjs";
import {
  canonicalNodeType,
  nodeDescriptor,
  pageDescriptor,
  projectedNode,
  projectedPresentationNodes,
} from "./compile-descriptors.mjs";
import {
  compilePathContent,
  parentAbsolutePlacement,
  penpotRelativeFlips,
  PLACEMENT_ATTRIBUTES,
  projectedAbsolutePlacement,
  runtimeAbsolutePlacement,
} from "./compile-geometry.mjs";
import { DOMAIN_ROOT_OVERRIDE_FIELDS } from "./compile-instances.mjs";
import { detachEditedValueBindings } from "./compile-tokens.mjs";

export function compileNodeUpdate(
  snapshot,
  change,
  operations,
  operationsByNode,
  updateStatesByNode,
  projections,
  geometry,
  addedNodes = new Map(),
  rootTouched = new Map(),
) {
  const page =
    change.pageId !== undefined || change["page-id"] !== undefined
      ? pageDescriptor(snapshot, change)
      : null;
  const descriptor = nodeDescriptor(snapshot, change.id, page, Boolean(page));
  if (!Array.isArray(change.operations)) {
    fail(
      "invalid_penpot_change",
      "Penpot mod-obj change must contain operations",
    );
  }
  const key = `${descriptor.screenId}\0${descriptor.presentationId}\0${descriptor.nodeId}`;
  const screenEntry = snapshot.manifest.entries.screens.find(
    (entry) => snapshot.entries[entry].id === descriptor.screenId,
  );
  const presentation = snapshot.entries[screenEntry].presentations.find(
    (value) => value.id === descriptor.presentationId,
  );
  // A shape created earlier in this commit (Penpot sends add-obj, then the
  // typed text or other edits as a mod-obj in the same commit) is not in the
  // snapshot yet: edit the node its add-presentation-node creates.
  const canonicalNode =
    presentation.nodes[descriptor.nodeId] ?? addedNodes.get(key);
  const node =
    canonicalNode ?? projectedNode(snapshot, descriptor, projections) ?? {};
  const projectedOnly = canonicalNode === undefined && node.type !== undefined;
  const domainRoot = canonicalNode?.instance !== undefined;
  const coordinatePage = {
    presentationId: descriptor.presentationId,
    screenId: descriptor.screenId,
  };
  // Penpot geometry is page-absolute; canonical geometry is relative to the
  // parent's full transform. Re-express the shape's FINAL placement (every
  // geometry set in this commit applied) against its FINAL parent, so a
  // move, turn or reparent in the same commit is applied exactly once.
  // A projected-only node (a component instance child) sits in the
  // projected tree, not the canonical one.
  const projectedNodes = projectedOnly
    ? projectedPresentationNodes(snapshot, descriptor, projections)
    : null;
  const projectedParentId = projectedOnly
    ? canonicalParentIndex(projectedNodes).get(descriptor.nodeId)
    : undefined;
  const parentPlacement = projectedOnly
    ? projectedParentId === undefined
      ? ROOT_PLACEMENT
      : projectedAbsolutePlacement(
          snapshot,
          coordinatePage,
          projectedNodes,
          projectedParentId,
          geometry,
        )
    : parentAbsolutePlacement(snapshot, coordinatePage, change.id, geometry);
  const placement = projectedOnly
    ? projectedAbsolutePlacement(
        snapshot,
        coordinatePage,
        projectedNodes,
        descriptor.nodeId,
        geometry,
      )
    : runtimeAbsolutePlacement(snapshot, coordinatePage, change.id, geometry);
  const relative = relativePlacement(parentPlacement, placement, [
    penpotRelativeFlips(parentPlacement, placement),
    { flipX: node.flipX === true, flipY: node.flipY === true },
  ]);
  const relativeValues = {
    "flip-x": relative.flipX,
    "flip-y": relative.flipY,
    rotation: relative.rotation,
    x: relative.x,
    y: relative.y,
  };
  let placed = geometry.values.has(String(change.id));
  let operation = operationsByNode.get(key);
  if (!operation) {
    operation = {
      changes: {},
      nodeId: descriptor.nodeId,
      presentationId: descriptor.presentationId,
      screenId: descriptor.screenId,
      type: "update-presentation-node",
    };
    operationsByNode.set(key, operation);
    operations.push(operation);
  }
  let updateState = updateStatesByNode.get(key);
  if (!updateState) {
    updateState = {
      changesGeometry: false,
      changesProportionLock: false,
      changesText: false,
      changesTransform: false,
      derivedAttributes: [],
    };
    updateStatesByNode.set(key, updateState);
  }
  // A projected-only node is a component instance child: its edits become
  // Instance overrides once every change of the commit is known.
  if (projectedOnly) {
    updateState.instanceChild ??= {
      changes: {},
      descriptor,
      editedFields: new Set(),
      node,
      syncedFields: new Set(),
      touched: undefined,
    };
  }
  // Flatten and undo send the new type and its content in arbitrary order.
  const target = change.operations.findLast((item) =>
    normalizeType(item?.type) === "set" && normalizeType(item.attr) === "type");
  const targetType = target ? canonicalNodeType(target.val) : operation.changes.type ?? node.type;
  const previousType = operation.changes.type ?? node.type;
  if (target && targetType !== previousType) {
    if (targetType !== "PATH" && previousType !== "PATH") {
      fail("invalid_shape_conversion", "Only flattening a shape or restoring its source is supported");
    }
    if (targetType === node.type) delete operation.changes.type;
    else operation.changes.type = targetType;
    for (const field of ["pathData", "fillRule", "cornerRadius", "bool-type", "masked-group", "text", "textStyle", "textBlocks", "growType", "mediaRef"]) {
      if (targetType !== node.type && Object.hasOwn(node, field)) operation.changes[field] = null;
      else delete operation.changes[field];
    }
  }
  const instanceChild = updateState.instanceChild;
  for (const item of change.operations) {
    if (!isRecord(item)) {
      fail(
        "unsupported_penpot_operation",
        `Phase 0 cannot compile Penpot operation: ${String(item?.type)}`,
      );
    }
    const itemType = normalizeType(item.type);
    if (!PENPOT_WRITE.operationTypes.includes(itemType)) {
      fail(
        "unsupported_penpot_operation",
        `Phase 0 cannot compile Penpot operation: ${String(item?.type)}`,
      );
    }
    if (itemType === "set-token-values") {
      compileTokenValues(operation, item, node);
      continue;
    }
    if (itemType === "set-remote-synced") {
      // Penpot's mark for copies synced from a remote library. SmallPen
      // copies always project from their source, so it has nothing to keep.
      continue;
    }
    if (itemType === "set-touched" && instanceChild) {
      // The groups Penpot keeps touched from here on; a nil set is a reset.
      instanceChild.touched = Array.isArray(item.touched) ? item.touched : [];
      instanceChild.editedFields.clear();
      continue;
    }
    if (itemType === "set-touched" && domainRoot) {
      // A domain Instance stores no touched groups; the projection derives
      // them from the fields the Instance holds over its source.
      continue;
    }
    if (
      domainRoot &&
      itemType === "set" &&
      item["ignore-touched"] === true &&
      !PLACEMENT_ATTRIBUTES.has(normalizeType(item.attr)) &&
      !PENPOT_DERIVED_ATTRIBUTES.has(normalizeType(item.attr))
    ) {
      // Penpot writes copies with ignore-touched in two cases. A component
      // sync re-applies the source to an untouched copy: the Instance
      // projects its source already, so pinning the value would stop later
      // source edits from reaching it. An undo or Reset overrides also sets
      // the copy's touched groups in the same commit: a field whose group is
      // no longer touched goes back to its source.
      const touched = rootTouched.get(String(change.id));
      if (touched === undefined) continue;
      const field = DOMAIN_ROOT_OVERRIDE_FIELDS.get(normalizeType(item.attr));
      if (
        field !== undefined &&
        field !== "name" &&
        !overrideTouchedGroups(field, node.type).some((group) =>
          touched.has(group),
        )
      ) {
        if (Object.hasOwn(node, field)) operation.changes[field] = null;
        continue;
      }
    }
    if (itemType === "set-touched") {
      if (item.touched === null || item.touched === undefined) {
        if (Object.hasOwn(node, "touched")) operation.changes.touched = null;
      } else {
        compileAttribute(operation, "touched", item.touched, node, snapshot);
      }
      continue;
    }
    const attr = normalizeType(item.attr);
    if (PENPOT_DERIVED_ATTRIBUTES.has(attr)) {
      updateState.derivedAttributes.push(attr);
      continue;
    }
    if (attr === "fill-image" && target) {
      if (targetType === "PATH" && node.type === "IMAGE" && item.val) {
        operation.changes.fills = [{ type: "image", mediaRef: compileMediaReference(snapshot, item.val) }];
        continue;
      }
      if (targetType === "IMAGE" && item.val == null) {
        operation.changes.fills = null;
        continue;
      }
    }
    if (!PENPOT_ATTRIBUTES.has(attr)) {
      fail(
        "unsupported_penpot_attribute",
        `Phase 0 cannot compile Penpot attribute: ${String(attr)}`,
      );
    }
    updateState.changesGeometry ||= PENPOT_GEOMETRY_ATTRIBUTES.has(attr);
    updateState.changesProportionLock ||= attr === "proportion-lock";
    updateState.changesText ||= attr === "content";
    updateState.changesTransform ||=
      attr === "flip-x" || attr === "flip-y" || attr === "rotation";
    // Invalid values pass through so compileAttribute rejects them. A nil
    // flip or turn (an undo restoring an unset attr) is already folded into
    // the placement as false / 0, like Penpot's own dissoc.
    const itemValue =
      Object.hasOwn(relativeValues, attr) &&
      (item.val === null ||
        (attr.startsWith("flip-")
          ? typeof item.val === "boolean"
          : Number.isFinite(item.val)))
        ? relativeValues[attr]
        : item.val;
    if (attr === "type") continue;
    // A boolean's outline is derived from its operands on projection.
    if (attr === "content" && targetType === "GROUP" && (node["bool-type"] || target || operation.changes["bool-type"])) continue;
    if (attr === "content" && targetType !== "TEXT" && itemValue == null) continue;
    if (targetType === "PATH" || (targetType === "GROUP" && (target || node["bool-type"]))) {
      if (itemValue == null && ["x", "y", "width", "height", "r1", "r2", "r3", "r4", "grow-type"].includes(attr)) continue;
    }
    if (attr === "content" && targetType === "PATH") {
      // Penpot path content is page-absolute and already turned; canonical
      // pathData is local to the node box it is stored with.
      placed = true;
      operation.changes.pathData = compilePathContent(
        itemValue,
        invertMatrix(
          relativeNodeMatrix(
            parentPlacement,
            relative,
            placement.width,
            placement.height,
          ),
        ),
      );
      continue;
    }
    const before = instanceChild ? { ...operation.changes } : undefined;
    compileAttribute(
      operation,
      attr,
      itemValue,
      {
        // A domain Instance's root inherits the source's bindings and
        // layout. Applied Token edits act on what the editor actually shows.
        ...(attr === "applied-tokens" && domainRoot
          ? {
              ...projectedNode(snapshot, descriptor, projections),
              instance: node.instance,
            }
          : node),
        ...operation.changes,
      },
      snapshot,
    );
    if (instanceChild) {
      // A user edit touches what it changes; syncs, undos, resets and text
      // layout write with ignore-touched and leave touched to set-touched.
      const fields =
        item["ignore-touched"] === true
          ? instanceChild.syncedFields
          : instanceChild.editedFields;
      for (const field of Object.keys(operation.changes)) {
        if (!sameJsonValue(before[field], operation.changes[field])) {
          fields.add(field);
        }
      }
    }
  }
  if (!instanceChild) detachEditedValueBindings(operation, node);
  if (placed && canonicalNode !== undefined) {
    compileImpliedPlacement(operation, { ...canonicalNode, type: targetType }, relative, {
      height: placement.height,
      width: placement.width,
    });
  }
  if (projectedOnly) {
    // update-presentation-node cannot write a projected child; its changes
    // wait for compileInstanceOverrides.
    delete operation.changes.touched;
    Object.assign(instanceChild.changes, operation.changes);
    operation.changes = {};
  }
}

// A Penpot edit sends only the absolute attributes it touched, but inside a
// turned parent one absolute move changes both canonical x and y, and a
// path's new selrect moves and resizes its box: store every relative field
// that now differs and that the edit did not set itself.
export function compileImpliedPlacement(operation, node, relative, size) {
  const implied = [
    ["x", "x", relative.x, node.x ?? 0],
    ["y", "y", relative.y, node.y ?? 0],
    ["rotation", "rotation", relative.rotation, node.rotation ?? 0],
    ["flipX", "flip-x", relative.flipX, node.flipX === true],
    ["flipY", "flip-y", relative.flipY, node.flipY === true],
  ];
  if (node.type === "PATH" || node["bool-type"]) {
    implied.push(
      ["width", "width", size.width, node.width],
      ["height", "height", size.height, node.height],
    );
  }
  for (const [field, attr, value, current] of implied) {
    if (Object.hasOwn(operation.changes, field) || value === current) continue;
    compileAttribute(
      operation,
      attr,
      typeof value === "number" ? canonicalNumber(value) : value,
      { ...node, ...operation.changes },
    );
  }
}

export function validateNodeUpdateStates(updateStatesByNode) {
  for (const updateState of updateStatesByNode.values()) {
    const {
      changesGeometry,
      changesProportionLock,
      changesText,
      changesTransform,
      derivedAttributes,
    } = updateState;
    const textLayoutOnly =
      derivedAttributes.length > 0 &&
      derivedAttributes.every((attribute) => attribute === "position-data");
    if (
      derivedAttributes.length > 0 &&
      !textLayoutOnly &&
      !changesGeometry &&
      !(
        changesProportionLock &&
        derivedAttributes.every((attribute) => attribute === "proportion")
      ) &&
      !changesText &&
      !changesTransform
    ) {
      fail(
        "unsupported_penpot_derived_attribute",
        "Penpot derived geometry requires a supported completed geometry edit",
        { attributes: derivedAttributes },
      );
    }
  }
}
