// Penpot native variants <-> canonical Component Sets.
//
// The projection draws a Component Set with axes as a Penpot variant
// container (the set's runtime component id is the container shape id) whose
// children are the variant mains; a set without axes is a plain component.
// Penpot edits that structure through many small changes (add a variant,
// add/rename/remove a property, change a value, reorder, combine components
// as variants, delete a variant, undo of any of them). Translating each one
// separately would chase every upstream change of those operations, so this
// module is state based: it replays the commit on a model of the Components
// page, rebuilds every Component Set from the resulting Penpot state, and
// writes the sets that changed with one `put-component-set` each. Canonical
// ids survive for everything Penpot kept; new Penpot items get new stable
// ids, and the Penpot ids that now stand for canonical items are reported to
// the caller as session runtime ids so a reprojection keeps them.

import {
  canonicalTreePlacement,
  relativePlacement,
  ROOT_PLACEMENT,
} from "@smallpen/core";

import {
  isRecord,
  normalizeType,
  PENPOT_DERIVED_ATTRIBUTES,
} from "./compile-common.mjs";
import { presentationNodes } from "./compile-descriptors.mjs";
import {
  parentAbsolutePlacement,
  penpotGeometryContext,
  penpotPlacement,
  PLACEMENT_ATTRIBUTES,
} from "./compile-geometry.mjs";
import {
  canonicalDomainInstance,
  domainInstanceSource,
} from "./compile-instances.mjs";
import {
  applyShapeAttributes,
  applyStructure,
  changePageId,
  changeType,
  componentsPageChange,
  initialModel,
  isContainer,
  ownedComponentSets,
  sameJson,
  setStructure,
  structureKey,
  touchesComponentSets,
  variantModelChange,
} from "./variant-model.mjs";
import {
  instanceOperations,
  pluginOrigin,
  rebuildSets,
  removedItem,
} from "./variant-sets.mjs";

// Shape attributes that only describe the variant structure; the rebuilt
// Component Set already says all of it.
const VARIANT_ATTRIBUTES = new Set([
  "is-variant-container",
  "variant-error",
  "variant-id",
  "variant-name",
]);
const PLACEMENT_EPSILON = 0.01;
// What Penpot sets on a shape it moves into or out of a board.
const RELOCATION_ATTRIBUTES = new Set([
  "constraints-h",
  "constraints-v",
  "fixed-scroll",
  "hide-in-viewer",
  "layout-item-absolute",
]);

// ---------------------------------------------------------------------------
// Instance variant switch (screens)

// Penpot switches a copy (the properties panel, the Plugin API) by deleting
// it and instantiating the chosen variant under the SAME root id, then
// carrying the overrides that still apply onto the fresh copy. The Instance
// node stays what it is: only its selection and its overrides change.
export function compileInstanceVariantSwitches(snapshot, changes, options = {}) {
  const deleted = new Set(
    changes
      .filter((change) => changeType(change) === "del-obj")
      .map((change) => String(change.id)),
  );
  const roots = new Map();
  for (const change of changes) {
    if (changeType(change) !== "add-obj" || !isRecord(change.obj)) continue;
    const runtimeId = String(change.id ?? change.obj.id);
    const descriptor = snapshot.runtime.reverseNodes?.[runtimeId];
    const page = snapshot.runtime.reversePages?.[changePageId(change)];
    if (!deleted.has(runtimeId) || !descriptor || !page) continue;
    if (
      descriptor.screenId !== page.screenId ||
      descriptor.presentationId !== page.presentationId
    ) {
      continue;
    }
    const node = presentationNodes(snapshot, page)?.[descriptor.nodeId];
    if (!isRecord(node?.instance)) continue;
    const source = domainInstanceSource(snapshot, change.obj);
    if (
      !source ||
      source.component.packageId !== node.instance.component?.packageId ||
      source.component.assetId !== node.instance.component?.assetId
    ) {
      continue;
    }
    roots.set(runtimeId, {
      change: { ...change, obj: structuredClone(change.obj) },
      node,
      page,
      source,
    });
  }
  if (roots.size === 0) return { changes, operations: [] };

  const children = new Map();
  for (const change of changes) {
    if (changeType(change) !== "add-obj" || !isRecord(change.obj)) continue;
    const runtimeId = String(change.id ?? change.obj.id);
    if (roots.has(runtimeId)) continue;
    const parentId = String(
      change["parent-id"] ?? change.parentId ?? change.obj["parent-id"],
    );
    const rootId = roots.has(parentId) ? parentId : children.get(parentId)?.rootId;
    if (rootId !== undefined) {
      children.set(runtimeId, { rootId, value: structuredClone(change.obj) });
    }
  }
  // The copy as the commit leaves it: later mod-obj changes carry the
  // overrides Penpot kept (text, fills, ...) onto the fresh shapes.
  const added = new Set();
  for (const change of changes) {
    if (changeType(change) === "add-obj") added.add(String(change.id ?? change.obj?.id));
    if (changeType(change) !== "mod-obj") continue;
    const runtimeId = String(change.id);
    // Edits of the old root before Penpot deletes it are not the new copy's.
    const value = added.has(runtimeId)
      ? (children.get(runtimeId)?.value ?? roots.get(runtimeId)?.change.obj)
      : undefined;
    if (!value) continue;
    for (const item of change.operations ?? []) {
      if (!isRecord(item)) continue;
      const type = normalizeType(item.type);
      if (type === "set") value[normalizeType(item.attr)] = item.val;
      else if (type === "unset") delete value[normalizeType(item.attr)];
    }
  }

  const operations = [];
  const geometry = penpotGeometryContext(changes);
  for (const [runtimeId, { change, node, page, source }] of roots) {
    const domain = {
      childNodeIds: new Map(),
      children,
      roots: new Map([[runtimeId, { ...source, nodeId: node.id }]]),
    };
    const built = canonicalDomainInstance(
      snapshot,
      change,
      page,
      { ...source, nodeId: node.id },
      parentAbsolutePlacement(snapshot, page, runtimeId, geometry),
      domain,
    );
    const target = {
      nodeId: node.id,
      presentationId: page.presentationId,
      screenId: page.screenId,
    };
    if (!sameJson(built.instance.variant, node.instance.variant ?? {})) {
      operations.push({
        ...target,
        selection: built.instance.variant,
        type: "select-instance-variant",
      });
    }
    const before = node.instance.overrides ?? {};
    const after = built.instance.overrides ?? {};
    for (const [overridePath, value] of Object.entries(after)) {
      if (!sameJson(before[overridePath], value)) {
        operations.push({
          ...target,
          overridePath,
          type: "set-instance-override",
          value,
        });
      }
    }
    for (const overridePath of Object.keys(before)) {
      if (!Object.hasOwn(after, overridePath)) {
        operations.push({
          ...target,
          overridePath,
          type: "clear-instance-override",
        });
      }
    }
    for (const [childId, descriptor] of domain.childNodeIds) {
      options.projectedRuntimeIds?.set(childId, descriptor);
    }
  }

  // Everything the swap sent is said by the operations above.
  const switchedNodes = new Map(
    [...roots.values()].map(({ node, page }) => [node.id, page]),
  );
  const oldCopyChild = (runtimeId) => {
    const descriptor = snapshot.runtime.reverseNodes?.[runtimeId];
    if (!descriptor) return false;
    const page = switchedNodes.get(descriptor.nodeId.split("__")[0]);
    return (
      page !== undefined &&
      descriptor.nodeId.includes("__") &&
      descriptor.screenId === page.screenId &&
      descriptor.presentationId === page.presentationId
    );
  };
  const swapped = (runtimeId) =>
    roots.has(runtimeId) || children.has(runtimeId);
  const remaining = [];
  for (const change of changes) {
    const type = changeType(change);
    const runtimeId = String(change?.id);
    // The old copy goes away: edits Penpot makes to its children before
    // deleting them (an undo resetting the overrides it carried) are gone too.
    const oldChild = oldCopyChild(runtimeId) && deleted.has(runtimeId);
    if (
      (type === "del-obj" && (swapped(runtimeId) || oldCopyChild(runtimeId))) ||
      (type === "mod-obj" && oldChild) ||
      ((type === "add-obj" || type === "mod-obj") && swapped(runtimeId))
    ) {
      continue;
    }
    if (type === "mov-objects" && Array.isArray(change.shapes)) {
      const shapes = change.shapes.filter((shape) => !swapped(String(shape)));
      if (shapes.length === 0) continue;
      if (shapes.length !== change.shapes.length) {
        remaining.push({ ...change, shapes });
        continue;
      }
    }
    remaining.push(change);
  }
  return { changes: remaining, operations };
}

// ---------------------------------------------------------------------------
// Entry point

// What the node-level compiler still has to do with a mod-obj of the
// Components page: the content edits of variant nodes. Structure, variant
// attributes, container presentation and the place of variant mains are said
// by the rebuilt sets; a node that only moves with its main is no edit.
function variantNodeEdit(context, change) {
  const { geometry, model, owned, runtime, sets } = context;
  const runtimeId = String(change.id);
  const shape = model.shapes.get(runtimeId);
  // A shape the commit deletes takes its edits with it. Shapes the page
  // model never held (inside a nested Instance) are the node-level
  // compiler's to accept or refuse.
  if (!shape) return model.removed.has(runtimeId) ? undefined : change;
  if (isContainer(shape) || context.rebuilt.has(runtimeId)) return undefined;
  const main = context.mains.has(runtimeId);
  let operations = (change.operations ?? []).filter((item) => {
    if (!isRecord(item)) return true;
    const attr = normalizeType(item.attr);
    if (VARIANT_ATTRIBUTES.has(attr)) return false;
    if (!main) return true;
    // A main is no copy (touched means nothing on it), its place is the
    // page's, and Penpot's relocation defaults (moving it into or out of a
    // container) are no edit of the component.
    if (normalizeType(item.type) === "set-touched") return false;
    if (["name", "touched", "x", "y"].includes(attr)) return false;
    return !(shape.relocated && RELOCATION_ATTRIBUTES.has(attr));
  });
  const descriptor = runtime.reverseComponentNodes[runtimeId];
  const variant =
    descriptor &&
    (sets.get(descriptor.componentId) ?? owned.get(descriptor.componentId)?.set)?.variants.find(
      ({ id }) => id === descriptor.variantId,
    );
  const node = variant?.nodes[descriptor.nodeId];
  if (node?.type === "TEXT" && ["auto-width", "auto-height"].includes(node.growType)) {
    // Measuring a font changes the native box, not the authored source.
    // Explicit size edits still pass through without ignore-touched.
    operations = operations.filter((item) =>
      !isRecord(item) || item["ignore-touched"] !== true ||
      !(PLACEMENT_ATTRIBUTES.has(normalizeType(item.attr)) ||
        PENPOT_DERIVED_ATTRIBUTES.has(normalizeType(item.attr))),
    );
  }
  if (!main && node) {
    const parentNodeId = Object.values(variant.nodes).find((candidate) =>
      (candidate.children ?? []).includes(node.id),
    )?.id;
    const baseline = (nodeId) => canonicalTreePlacement(variant.nodes, nodeId) ?? ROOT_PLACEMENT;
    const provided = geometry.values.get(String(shape.parentId));
    const parentPlacement =
      parentNodeId === undefined
        ? ROOT_PLACEMENT
        : provided
          ? penpotPlacement(provided, baseline(parentNodeId), variant.nodes[parentNodeId].type === "PATH")
          : baseline(parentNodeId);
    context.parentPlacements.set(runtimeId, parentPlacement);
    const values = geometry.values.get(runtimeId);
    if (values) {
      const current = change["smallpen-parent"]?.child;
      const placement = penpotPlacement(
        values,
        isRecord(current) && Object.keys(current).length > 0
          ? penpotPlacement(current, ROOT_PLACEMENT, node.type === "PATH")
          : baseline(node.id),
        node.type === "PATH",
      );
      const relative = relativePlacement(parentPlacement, placement, [
        { flipX: node.flipX === true, flipY: node.flipY === true },
      ]);
      const near = (left, right) => Math.abs(left - right) < PLACEMENT_EPSILON;
      if (
        near(relative.x, node.x ?? 0) &&
        near(relative.y, node.y ?? 0) &&
        near(relative.rotation, node.rotation ?? 0) &&
        near(placement.width, node.width ?? 0) &&
        near(placement.height, node.height ?? 0)
      ) {
        operations = operations.filter(
          (item) =>
            !isRecord(item) ||
            !(
              PLACEMENT_ATTRIBUTES.has(normalizeType(item.attr)) ||
              PENPOT_DERIVED_ATTRIBUTES.has(normalizeType(item.attr))
            ),
        );
      }
    }
  }
  if (
    operations.every(
      (item) => isRecord(item) && PENPOT_DERIVED_ATTRIBUTES.has(normalizeType(item.attr)),
    )
  ) {
    return undefined;
  }
  return { ...change, operations };
}

// Replays the Component Set part of a commit (see the module comment).
// Returns the remaining changes for the node-level compiler, the operations
// that rewrite the changed sets, and the snapshot updated to the rebuilt sets
// so later node edits of the commit find the variants they address.
export function compileComponentSetState(snapshot, changes, options = {}) {
  if (!touchesComponentSets(snapshot, changes)) {
    return { changes, operations: [], snapshot };
  }
  const owned = ownedComponentSets(snapshot);
  const model = { ...initialModel(snapshot, owned), removed: new Map() };
  const initialSetIds = new Set(
    [...model.shapes.values()].flatMap((shape) =>
      shape.setId ? [shape.setId] : shape.origin ? [shape.origin.componentId] : [],
    ),
  );
  const consumed = new Set();
  for (const change of changes) {
    if (variantModelChange(snapshot, change, model)) {
      applyStructure(snapshot, model, change);
      consumed.add(change);
    } else if (changeType(change) === "mod-obj" && componentsPageChange(snapshot, change)) {
      applyShapeAttributes(model, change);
    }
  }
  const geometry = penpotGeometryContext(changes);
  const { runtimeIds, sets } = rebuildSets(snapshot, owned, model, geometry);
  // A set that comes back to a structure it had earlier this session (an
  // undo, a redo) comes back exactly, SmallPen-only metadata included.
  for (const [setId, set] of sets) {
    const structure = setStructure(set);
    const remembered = snapshot.runtime.componentSetStates?.[structureKey(structure)];
    if (remembered && setStructure(remembered) === structure) {
      sets.set(setId, structuredClone(remembered));
    }
  }
  const changed = new Set(
    [...sets].filter(([setId, set]) => !sameJson(set, owned.get(setId)?.set)).map(([setId]) => setId),
  );
  const removed = new Set([...initialSetIds].filter((setId) => !sets.has(setId)));

  // Session memory of what this commit removes, so an undo that brings the
  // shapes back restores the canonical items exactly.
  const kept = new Set(
    [...runtimeIds].filter(([, descriptor]) => descriptor.kind === "component-node").map(([id]) => id),
  );
  for (const setId of initialSetIds) {
    const { set } = owned.get(setId);
    for (const variant of set.variants) {
      for (const [nodeId, node] of Object.entries(variant.nodes)) {
        const runtimeId = snapshot.runtime.componentNodes?.[setId]?.[variant.id]?.[nodeId];
        if (runtimeId === undefined || kept.has(runtimeId)) continue;
        options.projectedRuntimeIds?.set(runtimeId, {
          componentId: setId,
          kind: "removed-component-node",
          node: structuredClone(node),
          variantId: variant.id,
        });
      }
    }
    for (const variant of set.variants) {
      const componentId = snapshot.runtime.variants?.[setId]?.[variant.id];
      const component = model.components.get(componentId);
      if (component && (component.deleted || !runtimeIds.has(componentId))) {
        options.projectedRuntimeIds?.set(componentId, {
          component: { ...structuredClone(component), deleted: false },
          componentId: setId,
          kind: "removed-component",
          variantId: variant.id,
        });
      }
    }
    if (removed.has(setId)) {
      const { entry, index } = owned.get(setId);
      options.projectedRuntimeIds?.set(`component-set-position:${setId}`, {
        componentId: setId,
        entry,
        index,
        kind: "component-set-position",
      });
    }
    const containerId = snapshot.runtime.components?.[setId];
    if (removed.has(setId) && set.axes.length > 0 && containerId !== undefined) {
      options.projectedRuntimeIds?.set(containerId, {
        componentId: setId,
        kind: "removed-component-set",
        set: { ...structuredClone(set), variants: [] },
      });
    }
  }

  for (const setId of [...changed, ...removed]) {
    const previous = owned.get(setId)?.set;
    if (previous) {
      options.projectedRuntimeIds?.set(structureKey(setStructure(previous)), {
        kind: "component-set-state",
        set: structuredClone(previous),
      });
    }
  }
  const operations = [];
  for (const setId of changed) {
    // A set this session removed goes back where it was (an undo).
    const position = owned.has(setId)
      ? undefined
      : snapshot.runtime.componentSetPositions?.[setId];
    const entry = position?.entry ?? snapshot.manifest.entries.components?.[0];
    const length = snapshot.entries[entry]?.componentSets?.length ?? 0;
    operations.push({
      componentSet: sets.get(setId),
      ...(owned.has(setId) || entry === undefined ? {} : { entry }),
      ...(position ? { index: Math.min(position.index, length) } : {}),
      type: "put-component-set",
    });
  }
  operations.push(...instanceOperations(snapshot, owned, sets, changed, removed, runtimeIds));
  for (const setId of removed) {
    operations.push({ componentId: setId, type: "delete-component-set" });
  }

  // The snapshot the rest of the commit compiles against.
  const working = { ...snapshot, entries: { ...snapshot.entries } };
  const writeSets = (entry, update) => {
    const value = { ...(working.entries[entry] ?? {}) };
    value.componentSets = update([...(value.componentSets ?? [])]);
    working.entries[entry] = value;
  };
  for (const setId of changed) {
    const location = owned.get(setId);
    const entry = location?.entry ?? snapshot.manifest.entries.components?.[0];
    if (!entry) continue;
    writeSets(entry, (list) => {
      if (location) list[location.index] = sets.get(setId);
      else list.push(sets.get(setId));
      return list;
    });
  }
  for (const setId of removed) {
    writeSets(owned.get(setId).entry, (list) => list.filter(({ id }) => id !== setId));
  }
  const runtime = {
    ...snapshot.runtime,
    reverseComponentNodes: { ...snapshot.runtime.reverseComponentNodes },
    reverseComponents: { ...snapshot.runtime.reverseComponents },
    reverseVariants: { ...snapshot.runtime.reverseVariants },
  };
  for (const [runtimeId, descriptor] of runtimeIds) {
    const { componentId, kind, nodeId, variantId } = descriptor;
    let current;
    if (kind === "component-node") {
      runtime.reverseComponentNodes[runtimeId] = { componentId, nodeId, variantId };
      current = snapshot.runtime.componentNodes?.[componentId]?.[variantId]?.[nodeId];
    } else if (kind === "variant") {
      runtime.reverseVariants[runtimeId] = { componentId, variantId };
      current = snapshot.runtime.variants?.[componentId]?.[variantId];
    } else {
      runtime.reverseComponents[runtimeId] = { componentId };
      current = snapshot.runtime.components?.[componentId];
    }
    if (current !== runtimeId) options.projectedRuntimeIds?.set(runtimeId, descriptor);
  }
  working.runtime = runtime;

  const context = {
    geometry,
    mains: new Set([...model.components.values()].map(({ mainInstanceId }) => mainInstanceId)),
    model,
    owned,
    parentPlacements: new Map(),
    // Shapes built from their Penpot objects already hold their final state.
    rebuilt: new Set(
      [...runtimeIds]
        .filter(([id, { kind }]) => {
          const shape = model.shapes.get(id);
          return (
            kind === "component-node" &&
            shape?.obj !== undefined &&
            !shape.origin &&
            !pluginOrigin(owned, shape.obj) &&
            !removedItem(snapshot, id, "node")
          );
        })
        .map(([id]) => id),
    ),
    runtime,
    sets,
  };
  const remaining = [];
  let dropped = false;
  for (const change of changes) {
    if (consumed.has(change)) continue;
    if (changeType(change) === "mod-obj" && componentsPageChange(snapshot, change)) {
      const edit = variantNodeEdit(context, change);
      if (edit) remaining.push(edit);
      else dropped = true;
    } else {
      remaining.push(change);
    }
  }
  working.variantParentPlacements = context.parentPlacements;
  return {
    accepted: consumed.size > 0 || operations.length > 0 || dropped,
    changes: remaining,
    operations,
    snapshot: working,
  };
}
