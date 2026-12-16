import {
  applyEffectiveTokenBindings,
  canonicalParentIndex,
  canonicalTreePlacement,
  fail,
  invertMatrix,
  relativeNodeMatrix,
  relativePlacement,
  resolveEffectiveToken,
  ROOT_PLACEMENT,
} from "@smallpen/core";

import { compileAttribute } from "./compile-attributes.mjs";
import {
  compileTokenValues,
  isRecord,
  normalizeType,
  PENPOT_ATTRIBUTES,
  PENPOT_CORNER_ATTRIBUTES,
  PENPOT_DERIVED_ATTRIBUTES,
  PENPOT_WRITE,
} from "./compile-common.mjs";
import {
  componentDescriptor,
  pageDescriptorById,
} from "./compile-descriptors.mjs";
import {
  compilePathContent,
  penpotPlacement,
  penpotRelativeFlips,
  PLACEMENT_ATTRIBUTES,
} from "./compile-geometry.mjs";
import { sameTextStyle } from "./compile-text.mjs";

export function validateRegisteredObjects(snapshot, change) {
  if (!Array.isArray(change.shapes)) {
    fail("invalid_penpot_change", "Penpot reg-objects requires shapes");
  }
  if (change["page-id"] !== undefined && change["page-id"] !== null) {
    if (
      snapshot.runtime.componentsPage &&
      String(change["page-id"]) === String(snapshot.runtime.componentsPage)
    ) {
      // Projected variant masters have no canonical screen page. Bounds
      // registration is renderer bookkeeping, not a source-page mutation.
      for (const id of change.shapes) {
        if (
          String(id) !== "00000000-0000-0000-0000-000000000000" &&
          !snapshot.runtime.reverseComponentNodes?.[String(id)]
        ) {
          fail("unknown_runtime_node", `Unknown projected component node: ${id}`);
        }
      }
      return;
    }
    pageDescriptorById(snapshot, change["page-id"]);
    return;
  }
  if (
    change["component-id"] !== undefined &&
    change["component-id"] !== null
  ) {
    componentDescriptor(snapshot, change["component-id"]);
    return;
  }
  fail(
    "invalid_penpot_change",
    "Penpot reg-objects requires a page-id or component-id",
  );
}

function componentSetWithVariant(snapshot, componentSetId, variantId) {
  for (const entry of snapshot.manifest.entries.components) {
    const value = snapshot.entries[entry];
    const sets = Array.isArray(value?.componentSets) ? value.componentSets : [value];
    const set = sets.find((candidate) => candidate?.id === componentSetId);
    if (!set) continue;
    const variant = (set.variants ?? []).find((candidate) => candidate?.id === variantId);
    if (variant) return { entry, set, variant };
  }
  fail("missing_component", `SmallPen Component variant does not exist: ${componentSetId}/${variantId}`);
}

const COMPONENT_NODE_UNSET_FIELDS = new Map([
  ["grow-type", "growType"],
  ["hidden", "visible"],
  ["proportion-lock", "proportionLock"],
]);

export function componentNodeUpdate(
  snapshot,
  descriptor,
  change,
  operations,
  operationsByNode,
  operationsByToken,
) {
  const { componentId, nodeId, variantId } = descriptor;
  const { variant } = componentSetWithVariant(snapshot, componentId, variantId);
  const sourceNode = variant.nodes?.[nodeId];
  const canonicalNode =
    sourceNode && applyEffectiveTokenBindings(sourceNode, snapshot, { libraries: snapshot.libraries });
  if (!canonicalNode) {
    fail("missing_node", `Variant Node does not exist: ${nodeId}`);
  }
  const key = `${componentId}\0${variantId}\0${nodeId}`;
  let operation = operationsByNode.get(key);
  if (!operation) {
    operation = {
      changes: {},
      componentId,
      nodeId,
      type: "update-component-node",
      unset: [],
      variantId,
    };
    operationsByNode.set(key, operation);
    operations.push(operation);
  }
  // Variant geometry is relative to the parent's full transform inside the
  // variant tree, like screen nodes; turns, flips and path content convert
  // against the composed tree (x/y stay locked below).
  const variantNodes = { ...variant.nodes, [nodeId]: canonicalNode };
  const parentNodeId = canonicalParentIndex(variantNodes).get(nodeId);
  // On the Components page the parent may move in the same commit (the
  // main is dragged or reflowed): variants.mjs passes its final placement.
  const parentPlacement =
    snapshot.variantParentPlacements?.get(String(change.id)) ??
    ((parentNodeId && canonicalTreePlacement(variantNodes, parentNodeId)) ||
      ROOT_PLACEMENT);
  const provided = {};
  for (const item of change.operations ?? []) {
    const itemAttr = normalizeType(item?.attr);
    if (normalizeType(item?.type) === "set" && PLACEMENT_ATTRIBUTES.has(itemAttr)) {
      provided[itemAttr] = item.val;
    }
  }
  // The layer as Penpot holds it now (Components page) completes what the
  // change leaves out; else its canonical place.
  const current = change["smallpen-parent"]?.child;
  const placement = penpotPlacement(
    provided,
    isRecord(current) && Object.keys(current).length > 0
      ? penpotPlacement(current, ROOT_PLACEMENT, canonicalNode.type === "PATH")
      : (canonicalTreePlacement(variantNodes, nodeId) ?? ROOT_PLACEMENT),
    canonicalNode.type === "PATH",
  );
  const relative = relativePlacement(parentPlacement, placement, [
    penpotRelativeFlips(parentPlacement, placement),
    { flipX: canonicalNode.flipX === true, flipY: canonicalNode.flipY === true },
  ]);
  const relativeValues = {
    "flip-x": relative.flipX,
    "flip-y": relative.flipY,
    rotation: relative.rotation,
  };
  for (const item of change.operations ?? []) {
    if (!isRecord(item)) {
      fail("unsupported_penpot_operation", `Phase 0 cannot compile Penpot operation: ${String(item?.type)}`);
    }
    const itemType = normalizeType(item.type);
    if (!PENPOT_WRITE.operationTypes.includes(itemType)) {
      fail("unsupported_penpot_operation", `Phase 0 cannot compile Penpot operation: ${String(item?.type)}`);
    }
    // Remote-library sync state: nothing in the source to write.
    if (itemType === "set-remote-synced") continue;
    if (itemType === "set-token-values") {
      compileTokenValues(operation, item, canonicalNode);
      continue;
    }
    const attr = normalizeType(item.attr);
    if (PENPOT_DERIVED_ATTRIBUTES.has(attr)) continue;
    if (itemType === "unset") {
      if (!PENPOT_ATTRIBUTES.has(attr)) {
        fail("unsupported_penpot_attribute", `Phase 0 cannot compile Penpot attribute: ${attr}`);
      }
      operation.unset.push(COMPONENT_NODE_UNSET_FIELDS.get(attr) ?? attr);
      continue;
    }
    if (itemType === "set-touched") {
      compileAttribute(operation, "touched", item.touched, canonicalNode, snapshot);
      continue;
    }
    if (!PENPOT_ATTRIBUTES.has(attr)) {
      fail("unsupported_penpot_attribute", `Phase 0 cannot compile Penpot attribute: ${attr}`);
    }
    if (attr === "x" || attr === "y") {
      // A variant node on the Components page: its place inside its parent
      // is the edit. The main's own place is presentation only.
      if (nodeId !== variant.rootId) {
        for (const axis of ["x", "y"]) {
          if (relative[axis] !== (canonicalNode[axis] ?? 0)) {
            operation.changes[axis] = relative[axis];
          }
        }
      }
      continue;
    }
    if (attr === "content" && canonicalNode["bool-type"]) continue;
    if (attr === "type") {
      if (canonicalNode.type === "GROUP" && ["group", "bool"].includes(normalizeType(item.val))) continue;
      fail("invalid_shape_conversion", "Unexpected component node conversion");
    }
    if (attr === "content" && canonicalNode.type === "PATH") {
      // Penpot path content is page-absolute and already turned; canonical
      // pathData is local to the node box inside the variant tree.
      operation.changes.pathData = compilePathContent(
        item.val,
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
    compileAttribute(
      operation,
      attr,
      Object.hasOwn(relativeValues, attr) &&
        (item.val === null ||
          (attr === "rotation"
            ? Number.isFinite(item.val)
            : typeof item.val === "boolean"))
        ? relativeValues[attr]
        : item.val,
      { ...canonicalNode, ...operation.changes },
      snapshot,
    );
  }
  const compiledChanges = { ...operation.changes };
  const routedFields = new Set();
  for (const [field, reference] of Object.entries(sourceNode.tokenBindings ?? {})) {
    const targetField = field === "fill" || field.startsWith("fills.") ? "fills"
      : field === "typography" || ["fontFamily", "fontSize", "fontWeight"].includes(field) ? "textStyle"
      : field === "strokeWidth" || field === "stroke" || field.startsWith("strokes.") ? "strokes"
        : field;
    if (operation.unset.includes(targetField)) fail("component_binding_locked", `Cannot clear bound ${field}; edit its Token source`);
    if (!Object.hasOwn(compiledChanges, targetField)) continue;
    const resolved = resolveEffectiveToken(snapshot, reference, { libraries: snapshot.libraries });
    if (!resolved || resolved.sourcePackageId !== snapshot.manifest.packageId ||
        (typeof resolved.token.rawValue === "string" && /^\{[^{}]+\}$/.test(resolved.token.rawValue))) {
      fail("component_binding_source_locked", `Bound ${field} requires an explicit Token source edit (alias, context or external owner)`, { ...descriptor, field, reference });
    }
    let value = compiledChanges[targetField];
    if (field === "cornerRadius") {
      const edits = (change.operations ?? []).filter((item) => PENPOT_CORNER_ATTRIBUTES.has(normalizeType(item.attr)));
      const values = [...new Set(edits.map((item) => item.val))];
      if (values.length !== 1) fail("component_binding_uniform_radius", "A scalar radius Token requires a single radius value");
      value = values[0];
    } else if (targetField === "fills") {
      const index = field === "fill" ? 0 : Number(field.slice(6));
      const fill = value?.[index];
      if (!Array.isArray(value) || value.length !== canonicalNode.fills?.length || fill?.type !== "solid" || (fill.opacity ?? 1) !== 1) {
        fail("component_binding_source_locked", "Bound fill edits must preserve paint structure and opacity");
      }
      value = fill.color;
    } else if (field === "stroke" || field.startsWith("strokes.")) {
      const index = field === "stroke" ? 0 : Number(field.slice(8));
      const stroke = value?.[index];
      if (!Array.isArray(value) || value.length !== canonicalNode.strokes?.length || stroke?.type !== "solid" || (stroke.opacity ?? 1) !== 1) {
        fail("component_binding_source_locked", "Bound stroke color edits must preserve paint structure and opacity");
      }
      value = stroke.color;
    } else if (field === "strokeWidth") {
      value = value?.[0]?.width;
      if (!Array.isArray(compiledChanges.strokes) || compiledChanges.strokes.some((stroke) => stroke.width !== value)) {
        fail("component_binding_source_locked", "A stroke width Token requires one shared width");
      }
    } else if (targetField === "textStyle" && field !== "typography") {
      value = value?.[field];
    }
    if (value === undefined) fail("component_binding_source_locked", `Cannot resolve edited ${field}`);
    const previous = operationsByToken.get(resolved.sourceTokenId);
    if (previous && JSON.stringify(previous.value) !== JSON.stringify(value)) {
      fail("component_binding_conflict", "Selected specimens request different values for the same Token", { tokenId: resolved.sourceTokenId });
    }
    operationsByToken.set(resolved.sourceTokenId, {
      type: "set-token-value", tokenId: resolved.sourceTokenId,
      path: resolved.token.path, value,
    });
    routedFields.add(targetField);
  }
  for (const field of routedFields) {
    if (field === "fills" && !sourceNode.tokenBindings.fill) {
      // Individual fill bindings must not erase edits to other paints.
      const remaining = structuredClone(compiledChanges.fills);
      for (const binding of Object.keys(sourceNode.tokenBindings)) {
        if (binding.startsWith("fills.")) {
          const index = Number(binding.slice(6));
          remaining[index] = structuredClone(sourceNode.fills[index]);
        }
      }
      if (JSON.stringify(remaining) !== JSON.stringify(sourceNode.fills)) {
        operation.changes.fills = remaining;
        continue;
      }
    } else if (field === "textStyle" && !sourceNode.tokenBindings.typography) {
      const remaining = { ...compiledChanges.textStyle };
      for (const binding of ["fontFamily", "fontSize", "fontWeight"]) {
        if (!sourceNode.tokenBindings[binding]) continue;
        if (sourceNode.textStyle?.[binding] === undefined) delete remaining[binding];
        else remaining[binding] = sourceNode.textStyle[binding];
      }
      if (!sameTextStyle(remaining, sourceNode.textStyle ?? {})) {
        operation.changes.textStyle = remaining;
        continue;
      }
    } else if (field === "strokes") {
      const bound = sourceNode.tokenBindings;
      const remaining = compiledChanges.strokes.map((stroke, index) => ({
        ...stroke,
        ...(bound.strokeWidth ? { width: sourceNode.strokes?.[index]?.width } : {}),
        ...(bound[`strokes.${index}`] || (index === 0 && bound.stroke)
          ? { color: sourceNode.strokes?.[index]?.color, type: sourceNode.strokes?.[index]?.type }
          : {}),
      }));
      if (JSON.stringify(remaining) !== JSON.stringify(sourceNode.strokes)) {
        operation.changes.strokes = remaining;
        continue;
      }
    }
    delete operation.changes[field];
  }
}
