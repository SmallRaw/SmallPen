import {
  applyEffectiveTokenBindings,
  canonicalParentIndex,
  canonicalTreePlacement,
  componentCombinationSnapshot,
  fail,
  INSTANCE_OVERRIDE_FIELDS,
  invertMatrix,
  relativeNodeMatrix,
  relativePlacement,
  resolveEffectiveToken,
  ROOT_PLACEMENT,
} from "@smallpen/core";

import { compileAttribute } from "./compile-attributes.mjs";
import {
  isRecord,
  normalizeType,
  PENPOT_ATTRIBUTES,
  PENPOT_CORNER_ATTRIBUTES,
  PENPOT_DERIVED_ATTRIBUTES,
  PENPOT_WRITE,
} from "./compile-common.mjs";
import {
  canonicalComponent,
  componentDescriptor,
  nodeDescriptor,
  pageDescriptorById,
  pageWithBoard,
  runtimeComponentId,
} from "./compile-descriptors.mjs";
import {
  compilePathContent,
  penpotPlacement,
  penpotRelativeFlips,
  PLACEMENT_ATTRIBUTES,
} from "./compile-geometry.mjs";
import { sameTextStyle } from "./compile-text.mjs";

export function compileAddedComponent(snapshot, change) {
  const componentId = runtimeComponentId(change.id);
  if (snapshot.runtime.reverseComponents?.[String(change.id)]) {
    fail(
      "duplicate_runtime_component",
      `Penpot component already exists: ${change.id}`,
    );
  }
  const page = pageWithBoard(snapshot, pageDescriptorById(snapshot, change["main-instance-page"]), [change["main-instance-id"]]);
  // Penpot's create-component flow adds the main shape in the same commit, so
  // the main-instance id is not yet in the runtime mapping here.
  const main = nodeDescriptor(snapshot, change["main-instance-id"], page, true);
  if (typeof change.name !== "string" || change.name.length === 0) {
    fail("invalid_component_name", "Penpot Component name must be non-empty");
  }
  if (typeof change.path !== "string") {
    fail("invalid_component_path", "Penpot Component path must be a string");
  }
  for (const field of ["annotation", "variant-id", "variant-properties"]) {
    if (change[field] !== undefined && change[field] !== null) {
      fail(
        "unsupported_penpot_component",
        `Penpot Component field is not supported yet: ${field}`,
      );
    }
  }
  return {
    component: {
      id: componentId,
      mainNodeId: main.nodeId,
      name: change.name,
      path: change.path,
      presentationId: page.presentationId,
      screenId: page.screenId,
    },
    type: "add-component",
  };
}

export function compileUpdatedComponent(snapshot, change) {
  const descriptor = componentDescriptor(snapshot, change.id);
  const component = canonicalComponent(snapshot, descriptor.componentId);
  if (
    change["main-instance-id"] !== undefined &&
    change["main-instance-id"] !== null &&
    String(change["main-instance-id"]) !==
      String(
        snapshot.runtime.nodes[component.screenId][component.presentationId][
          component.mainNodeId
        ],
      )
  ) {
    fail("unsupported_component_relocation", "Component main node cannot move");
  }
  if (
    change["main-instance-page"] !== undefined &&
    change["main-instance-page"] !== null &&
    String(change["main-instance-page"]) !==
      String(
        snapshot.runtime.pages[component.screenId][component.presentationId],
      )
  ) {
    fail("unsupported_component_relocation", "Component main page cannot move");
  }
  for (const field of [
    "annotation",
    "objects",
    "variant-id",
    "variant-properties",
  ]) {
    if (change[field] !== undefined && change[field] !== null) {
      fail(
        "unsupported_penpot_component",
        `Penpot Component field is not supported yet: ${field}`,
      );
    }
  }
  const changes = {};
  if (change.name !== undefined && change.name !== component.name) {
    if (typeof change.name !== "string" || change.name.length === 0) {
      fail("invalid_component_name", "Penpot Component name must be non-empty");
    }
    changes.name = change.name;
  }
  if (change.path !== undefined && change.path !== component.path) {
    if (typeof change.path !== "string") {
      fail("invalid_component_path", "Penpot Component path must be a string");
    }
    changes.path = change.path;
  }
  if (Object.keys(changes).length === 0) {
    return null;
  }
  return {
    changes,
    componentId: component.id,
    type: "update-component",
  };
}

export function compileDeletedComponent(snapshot, change) {
  return {
    componentId: componentDescriptor(snapshot, change.id).componentId,
    type: "delete-component",
  };
}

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

const COMPONENT_METADATA_ATTRIBUTES = new Set([
  "component-file",
  "component-id",
  "component-root",
  "main-instance",
  "shape-ref",
  "touched",
]);

export function componentMetadataNodes(snapshot, changes) {
  const result = new Map();
  for (const change of changes) {
    if (normalizeType(change?.type) !== "add-component") continue;
    const page = pageWithBoard(snapshot, pageDescriptorById(snapshot, change["main-instance-page"]), [change["main-instance-id"]]);
    const mainInstanceIsNew =
      snapshot.runtime.reverseNodes?.[String(change["main-instance-id"])] ===
      undefined;
    if (mainInstanceIsNew) {
      // Penpot's create-component flow adds the main shape in this same
      // commit: the snapshot has no subtree to walk yet, so map only the main.
      result.set(String(change["main-instance-id"]), {
        componentRuntimeId: String(change.id),
        root: true,
      });
    } else {
      const main = nodeDescriptor(snapshot, change["main-instance-id"], page);
      void main;
    }
    // Shapes whose component metadata is rewritten in the same commit (e.g.
    // the shape a component was created from gets its metadata cleared) need
    // descriptors so the metadata ops strip cleanly.
    for (const candidate of changes) {
      if (
        normalizeType(candidate?.type) !== "mod-obj" ||
        result.has(String(candidate.id)) ||
        !Array.isArray(candidate.operations) ||
        !candidate.operations.some((op) =>
          COMPONENT_METADATA_ATTRIBUTES.has(normalizeType(op?.attr)),
        )
      ) {
        continue;
      }
      const componentIdOp = candidate.operations.find(
        (op) => normalizeType(op?.attr) === "component-id",
      );
      const instanceComponentRuntimeId =
        componentIdOp && componentIdOp.val !== null && componentIdOp.val !== undefined
          ? String(componentIdOp.val)
          : undefined;
      if (
        instanceComponentRuntimeId !== undefined &&
        instanceComponentRuntimeId !== String(change.id)
      ) {
        continue;
      }
      result.set(String(candidate.id), {
        componentRuntimeId: String(change.id),
        root: false,
        instanceComponentRuntimeId,
      });
    }
    if (mainInstanceIsNew) continue;
    const main = nodeDescriptor(snapshot, change["main-instance-id"], page);
    const screenEntry = snapshot.manifest.entries.screens.find(
      (entry) => snapshot.entries[entry].id === page.screenId,
    );
    const presentation = snapshot.entries[screenEntry].presentations.find(
      ({ id }) => id === page.presentationId,
    );
    const visit = (nodeId, root) => {
      const runtimeId =
        snapshot.runtime.nodes[page.screenId][page.presentationId][nodeId];
      result.set(String(runtimeId), {
        componentRuntimeId: root ? String(change.id) : null,
        root,
      });
      for (const childId of presentation.nodes[nodeId].children ?? []) {
        visit(childId, false);
      }
    };
    visit(main.nodeId, true);
  }
  // Undo batches clear the component metadata (component-id: null & friends)
  // without an add-component change in the same commit. Register clearing
  // mod-objs on mapped nodes so the metadata ops strip cleanly; the
  // del-component in the same batch removes the definition itself.
  for (const change of changes) {
    if (normalizeType(change?.type) !== "mod-obj" || result.has(String(change.id))) {
      continue;
    }
    if (!snapshot.runtime.reverseNodes?.[String(change.id)]) continue;
    const ops = Array.isArray(change.operations) ? change.operations : [];
    const metadataOps = ops.filter((op) =>
      COMPONENT_METADATA_ATTRIBUTES.has(normalizeType(op?.attr)),
    );
    if (metadataOps.length === 0) continue;
    const allClear = metadataOps.every((op) => {
      if (normalizeType(op?.type) !== "set") return false;
      const value = op?.val;
      return value === null || value === undefined || value === false;
    });
    if (allClear) result.set(String(change.id), { root: false });
  }
  return result;
}

export function withoutComponentMetadata(change, descriptor, snapshot) {
  const operations = [];
  for (const operation of change.operations ?? []) {
    const attr = normalizeType(operation?.attr);
    if (!COMPONENT_METADATA_ATTRIBUTES.has(attr)) {
      operations.push(operation);
      continue;
    }
    if (normalizeType(operation?.type) !== "set") {
      fail("unsupported_penpot_operation", "Component metadata must use set");
    }
    const value = operation.val;
    const valid =
      attr === "component-id"
        ? descriptor.root
          ? String(value) === descriptor.componentRuntimeId
          : value === null ||
            value === undefined ||
            (descriptor.instanceComponentRuntimeId !== undefined &&
              String(value) === descriptor.instanceComponentRuntimeId)
        : attr === "component-file"
          ? descriptor.root
            ? String(value) === String(snapshot.runtime.file)
            : value === null ||
              value === undefined ||
              (descriptor.instanceComponentRuntimeId !== undefined &&
                String(value) === String(snapshot.runtime.file))
          : attr === "component-root" || attr === "main-instance"
            ? descriptor.root
              ? value === true
              : value === null || value === undefined || value === false
            : value === null || value === undefined;
    if (!valid) {
      fail(
        "invalid_component_metadata",
        `Penpot Component metadata is inconsistent: ${attr}`,
        { attr, changeId: change.id },
      );
    }
  }
  return { ...change, operations };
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
  const combination = snapshot.runtime.designSystemRefs?.combinations?.find(
    (item) => item.id === descriptor.combinationId,
  );
  const view = componentCombinationSnapshot(snapshot, combination);
  const sample = snapshot.runtime.designSystemRefs?.componentSamples?.find(
    (item) => item.componentSetId === componentId && item.variantId === variantId && item.combinationId === descriptor.combinationId,
  );
  const canonicalNode = descriptor.occurrencePath
    ? sample?.nodes[descriptor.displayNodeId]
    : sourceNode && applyEffectiveTokenBindings(sourceNode, view, { libraries: snapshot.libraries });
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
    const attr = normalizeType(item.attr);
    if (PENPOT_DERIVED_ATTRIBUTES.has(attr)) continue;
    if (descriptor.kind === "component-sample" && (itemType === "set-touched" || attr === "touched")) continue;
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
    if ((attr === "x" || attr === "y") && descriptor.kind === undefined) {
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
    if (attr === "x" || attr === "y") {
      if ((change.operations ?? []).some((item) => ["width", "height"].includes(normalizeType(item.attr)))) continue;
      fail("design_system_layout_locked", "Variant node positions are source layout; move the node on its own screen or edit width/height", {
        attr,
        componentSetId: componentId,
        nodeId,
      });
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
  if (descriptor.occurrencePath) {
    // An expanded child is an occurrence override in its owning family,
    // never a write into the shared child definition. A change with only
    // derived attributes (the renderer's text measuring) overrides nothing.
    if (
      operation.unset.length === 0 &&
      Object.keys(operation.changes).every((field) => field === "instance")
    ) {
      return;
    }
    const instance = structuredClone(operation.changes.instance ?? sourceNode.instance);
    instance.overrides ??= {};
    if (operation.unset.length) fail("component_override_unsupported", "Cannot clear an inherited field from this specimen");
    for (const [field, value] of Object.entries(operation.changes)) {
      if (field === "instance") continue;
      if (!INSTANCE_OVERRIDE_FIELDS.has(field) || field === "variant") {
        fail("component_override_unsupported", `Nested occurrence cannot override ${field}; edit the child component source explicitly`, { ...descriptor, field });
      }
      instance.overrides[`${descriptor.overrideNodeId}:${field}`] = value;
    }
    operation.changes = { instance };
    return;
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
    const resolved = resolveEffectiveToken(view, reference, { libraries: snapshot.libraries });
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
