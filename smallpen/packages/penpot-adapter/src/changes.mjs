import { fail } from "@smallpen/core";

import { deletedBoards, prepareCanvases, removeBoards } from "./compile-canvases.mjs";
import { compileAssetLibraryChanges } from "./compile-assets.mjs";
import {
  isRecord,
  normalizeType,
  stableIdFromRuntime,
  PENPOT_DERIVED_ATTRIBUTES,
  PENPOT_GEOMETRY_ATTRIBUTES,
  PENPOT_WRITE,
} from "./compile-common.mjs";
import {
  componentNodeUpdate,
  validateRegisteredObjects,
} from "./compile-components.mjs";
import {
  ZERO_UUID,
  addedShapeBoards,
  snapshotPresentation,
  deletedCanonicalNodeIds,
  deletedWithOwnerInstance,
  nodeDescriptor,
  pageDescriptor,
  pageDescriptorById,
  parentDescriptor,
  presentationNodes,
  requireCanonicalStructure,
} from "./compile-descriptors.mjs";
import { penpotGeometryContext } from "./compile-geometry.mjs";
import {
  compileInstanceLinks,
  compileInstanceOverrides,
  domainInstanceAdds,
  withoutProjectedCopyChanges,
} from "./compile-instances.mjs";
import {
  compileNodeUpdate,
  validateNodeUpdateStates,
} from "./compile-node-update.mjs";
import {
  boardMovesAsOrder,
  compileDeletedCanvas,
  compileMovedCanvas,
  compilePrototypeFlow,
  compileRenamedCanvas,
  compileCanvasSettings,
  compileUpdatedPresentation,
} from "./compile-pages.mjs";
import {
  childOrderAsReorder,
  compileAddedNode,
  compileChildOrder,
  compileReparentedPositions,
  compileUntouchedChildPositions,
  completedOperations,
  isEmptyMove,
  withoutLayoutOffset,
} from "./compile-structure.mjs";
import { compileTokenLibraryChanges } from "./compile-token-library.mjs";
import {
  compileComponentSetState,
  compileInstanceVariantSwitches,
} from "./variants.mjs";

const PENPOT_CHANGE_TYPES = new Set(PENPOT_WRITE.changeTypes);

const TOKEN_CHANGE_TYPES = new Set([
  "move-token-set",
  "move-token-set-group",
  "rename-token-set-group",
  "set-active-token-themes",
  "set-tokens-lib", "set-own-tokens-status", "set-tokens-status",
  "set-token",
  "set-token-set",
  "set-token-theme",
]);
const ASSET_CHANGE_TYPES = new Set([
  "add-color",
  "add-media",
  "add-typography",
  "del-color",
  "del-media",
  "del-typography",
  "mod-color",
  "mod-media",
  "mod-typography",
]);

const COMPONENT_METADATA_ATTRIBUTES = new Set([
  "component-file",
  "component-id",
  "component-root",
  "main-instance",
  "shape-ref",
  "touched",
]);

// A local main stays on its original page. Penpot sends the component
// record and the main's link attributes separately, in either order.
function pageComponentChanges(snapshot, changes) {
  const records = new Map(snapshot.domain?.locatedComponents ?? []);
  const operations = [];
  const consumed = new Set();
  const mains = new Set();
  const linked = new Set();
  const newMains = new Set();
  const afterAdds = [];
  const boards = addedShapeBoards(snapshot, changes);
  for (const change of changes) {
    const type = normalizeType(change.type);
    if (!["add-component", "mod-component", "del-component"].includes(type)) continue;
    const runtime = String(change.id);
    if (snapshot.runtime.reverseVariants?.[runtime]) continue;
    const id = snapshot.runtime.reverseComponents?.[runtime]?.componentId ??
      stableIdFromRuntime(runtime, "cmp_", "invalid_component_id");
    const previous = records.get(id);
    if (!previous && type !== "add-component") continue;
    if (change.operations?.length || change.objects?.length) {
      fail("unsupported_component_payload", "Use the main frame to edit component shapes");
    }
    const component = { ...previous };
    if (type === "add-component") {
      const frameId = String(change["main-instance-id"]);
      const board = boards.get(frameId);
      const frame = snapshot.runtime.reverseNodes[frameId] ??
        (board && nodeDescriptor(snapshot, frameId, board, true));
      if (board) newMains.add(id);
      mains.add(frameId);
      if (!frame || snapshot.runtime.pages[frame.screenId]?.[frame.presentationId] !== change["main-instance-page"]) {
        fail("invalid_component_main", "The main must be a frame on the selected page");
      }
      Object.assign(component, { mainNodeId: frame.nodeId, screenId: frame.screenId,
        presentationId: frame.presentationId, path: "" });
    }
    for (const key of ["name", "path", "annotation"]) {
      if (change[key] != null) component[key] = change[key];
      else if (key === "annotation" && change[key] === null) delete component.annotation;
    }
    if (!newMains.has(id)) {
      mains.add(snapshot.runtime.nodes[component.screenId][component.presentationId][component.mainNodeId]);
    }
    const op = { type: "set-page-component", componentId: id };
    if (type === "del-component") records.delete(id);
    else {
      records.set(id, component);
      op.component = component;
    }
    (newMains.has(id) ? afterAdds : operations).push(op);
    consumed.add(change);
  }
  // A local copy stores each shape separately. Its children only carry a
  // shape-ref, while the root also identifies the owning component.
  for (const change of changes) {
    if (normalizeType(change.type) !== "mod-obj" || mains.has(change.id)) continue;
    const target = snapshot.runtime.reverseNodes?.[change.id];
    if (!target) continue;
    const attrs = Object.fromEntries((change.operations ?? [])
      .filter((op) => normalizeType(op.type) === "set").map((op) => [normalizeType(op.attr), op.val]));
    if (!Object.hasOwn(attrs, "shape-ref")) continue;
    const page = snapshotPresentation(snapshot, target);
    const current = page?.nodes[target.nodeId];
    if (!current || current.instance || current.type === "COMPONENT") continue;
    const source = snapshot.runtime.reverseNodes?.[attrs["shape-ref"]];
    const componentId = snapshot.runtime.reverseComponents?.[attrs["component-id"]]?.componentId;
    if (attrs["shape-ref"] != null && (!source || (attrs["component-id"] && !records.has(componentId)))) continue;
    if (!source && !current.sourceNodeId && !linked.has(change.id)) continue;
    const { nodeId, screenId, presentationId } = target;
    const op = { type: "set-copy-source", nodeId, screenId, presentationId };
    if (source) {
      op.sourceNodeId = source.nodeId;
      if (componentId) op.componentId = componentId;
    }
    operations.push(op);
    linked.add(change.id);
  }
  return {
    operations,
    afterAdds,
    changes: changes.filter((change) => !consumed.has(change)).map((change) => {
      if ((!mains.has(change.id) && !linked.has(change.id)) || normalizeType(change.type) !== "mod-obj") return change;
      return { ...change, operations: change.operations.filter((op) =>
        !COMPONENT_METADATA_ATTRIBUTES.has(normalizeType(op.attr))) };
    }),
  };
}

function stripClearedComponentMetadata(change) {
  const ops = Array.isArray(change.operations) ? change.operations : [];
  const metadataOps = ops.filter((op) =>
    COMPONENT_METADATA_ATTRIBUTES.has(normalizeType(op?.attr)),
  );
  if (
    metadataOps.length === 0 ||
    !metadataOps.every(
      (op) =>
        normalizeType(op?.type) === "set" &&
        (op.val === null || op.val === undefined || op.val === false),
    )
  ) {
    return { change, stripped: false };
  }
  return {
    change: {
      ...change,
      operations: ops.filter(
        (op) => !COMPONENT_METADATA_ATTRIBUTES.has(normalizeType(op?.attr)),
      ),
    },
    stripped: true,
  };
}

export function compilePenpotChanges(snapshotValue, commit, options = {}) {
  let snapshot = {
    ...snapshotValue,
    libraries: options.libraries ?? [],
  };
  if (!isRecord(commit) || !Array.isArray(commit.changes)) {
    fail("invalid_penpot_commit", "Penpot commit must contain a changes array");
  }
  if (typeof commit.commitId !== "string" || commit.commitId.length === 0) {
    fail("invalid_penpot_commit", "Penpot commit must contain a commitId");
  }
  const expanded = commit.changes.map((change) => {
    if (normalizeType(change?.type) !== "mod-obj" || !Array.isArray(change.operations)) return change;
    return { ...change, operations: change.operations.flatMap((op) => {
      if (normalizeType(op?.type) !== "assign") return [op];
      if (!isRecord(op.value)) fail("invalid_penpot_operation", "assign requires a map");
      const { value, ...flags } = op;
      return Object.entries(value).map(([attr, val]) => ({ ...flags, type: "set", attr, val }));
    }) };
  });
  const shiftedChanges = childOrderAsReorder(expanded).map((change) =>
    withoutLayoutOffset(snapshot, change),
  );
  // Native variants: a variant switch on a copy, and every structural edit
  // of a Component Set on the Components page (state based, variants.mjs).
  const switches = compileInstanceVariantSwitches(
    snapshot,
    shiftedChanges,
    options,
  );
  const componentSetState = compileComponentSetState(
    snapshot,
    switches.changes,
    options,
  );
  snapshot = componentSetState.snapshot;
  const local = pageComponentChanges(snapshot, componentSetState.changes);
  const links = compileInstanceLinks(snapshot, local.changes);
  const prepared = prepareCanvases(snapshot, links.changes);
  snapshot = prepared.snapshot;
  const unshiftedChanges = prepared.changes;
  const domainInstances = domainInstanceAdds(snapshot, unshiftedChanges);
  snapshot.addedNodeIds = domainInstances.nodeIds;
  snapshot.addedBoards = addedShapeBoards(snapshot, unshiftedChanges, prepared.pending);
  const commitChanges = withoutProjectedCopyChanges(
    unshiftedChanges,
    domainInstances,
  );
  // The touched groups each shape ends the commit with, when it sets them.
  const touchedByRuntimeId = new Map();
  for (const change of commitChanges) {
    if (normalizeType(change?.type) !== "mod-obj") continue;
    for (const item of Array.isArray(change.operations) ? change.operations : []) {
      if (isRecord(item) && normalizeType(item.type) === "set-touched") {
        touchedByRuntimeId.set(
          String(change.id),
          new Set((Array.isArray(item.touched) ? item.touched : []).map(normalizeType)),
        );
      }
    }
  }

  const operations = [
    ...prepared.operations,
    ...switches.operations,
    ...componentSetState.operations,
    ...local.operations,
    ...links.operations,
  ];
  const movedChildIds = new Set();
  for (const change of commitChanges) {
    if (normalizeType(change?.type) === "mov-objects" && Array.isArray(change.shapes)) {
      for (const shapeId of change.shapes) movedChildIds.add(String(shapeId));
    }
  }
  const operationsByNode = new Map();
  const operationsByToken = new Map();
  const updateStatesByNode = new Map();
  const projections = new Map();
  const placedRuntimeIds = new Set();
  const addedNodes = new Map();
  const childOrderSpecs = new Map();
  let acceptedNoOp =
    switches.operations.length > 0 || links.accepted === true || componentSetState.accepted === true;
  const reverseComponentNodes = snapshot.runtime?.reverseComponentNodes ?? {};
  const removed = deletedBoards(snapshot, commitChanges);
  const removedIds = new Set(commitChanges
    .filter((change) => normalizeType(change?.type) === "del-obj")
    .map((change) => change.id));
  // Penpot also sends a sibling move when undoing a draw. The sibling
  // belongs to another HTML file and cannot be a child of this body.
  const sourceChanges = commitChanges.filter((change) => {
    if (isEmptyMove(change)) {
      acceptedNoOp = true;
      return false;
    }
    return !(normalizeType(change?.type) === "mov-objects" &&
      (change["parent-id"] ?? change.parentId) === ZERO_UUID &&
      Array.isArray(change.shapes) && change.shapes.every((id) => removedIds.has(id) || prepared.pending.has(id)));
  });
  const geometry = penpotGeometryContext(sourceChanges);
  for (const change of sourceChanges) {
    const type = normalizeType(change?.type);
    if (type === "add-component" || type === "del-component") {
      fail(
        "unsupported_in_html_format",
        "No matching local main component was found for this change",
      );
    } else if (type === "mod-component") {
      // Component metadata sync rides along on unrelated commits with an
      // empty operations list and no component fields; skip that instead of
      // failing the whole batch. Real updates carry fields or operations.
      const hasComponentPayload =
        Array.isArray(change.operations) && change.operations.length > 0;
      const hasComponentFields = ["annotation", "name", "objects", "path"].some(
        (field) => change[field] !== undefined && change[field] !== null,
      );
      if (!hasComponentPayload && !hasComponentFields) {
        acceptedNoOp = true;
      } else if (snapshot.runtime?.reverseVariants?.[String(change.id)]) {
        // Variant component metadata sync (name/path of a per-variant
        // component) is bookkeeping, not a user edit; the canonical source
        // of variant naming is the Component Set itself.
        acceptedNoOp = true;
      } else {
        fail(
          "unsupported_in_html_format",
          "No matching local main component was found for this change",
        );
      }
    } else if (type === "reg-objects") {
      validateRegisteredObjects(snapshot, change);
      acceptedNoOp = true;
    }
  }
  const tokenChanges = commitChanges.filter((change) =>
    TOKEN_CHANGE_TYPES.has(normalizeType(change?.type)),
  );
  if (tokenChanges.length > 0) {
    operations.push(compileTokenLibraryChanges(snapshot, tokenChanges));
  }
  const assetChanges = commitChanges.filter((change) =>
    ASSET_CHANGE_TYPES.has(normalizeType(change?.type)),
  );
  if (assetChanges.length > 0) {
    operations.push(compileAssetLibraryChanges(snapshot, assetChanges));
  }
  const deletedNodeIds = deletedCanonicalNodeIds(snapshot, commitChanges);
  for (const originalChange of sourceChanges) {
    const originalType = normalizeType(originalChange?.type);
    if (
      originalType === "add-component" ||
      originalType === "mod-component" ||
      originalType === "del-component" ||
      originalType === "reg-objects" ||
      TOKEN_CHANGE_TYPES.has(originalType) ||
      ASSET_CHANGE_TYPES.has(originalType)
    ) {
      continue;
    }
    const change = originalChange;
    const type = normalizeType(change?.type);
    if (!isRecord(change) || !PENPOT_CHANGE_TYPES.has(type)) {
      fail(
        "unsupported_penpot_change",
        `Phase 0 cannot compile Penpot change: ${String(change?.type)}`,
      );
    }
    if (
      ["del-page", "mod-page", "mov-page"].includes(type) &&
      snapshot.runtime.componentsPage &&
      String(change.id) === String(snapshot.runtime.componentsPage)
    ) {
      fail(
        "generated_page_locked",
        "The Components page is generated from the Package's Components; it cannot be renamed, moved or deleted",
        { changeType: type },
      );
    }
    if (type === "del-page") {
      operations.push(...compileDeletedCanvas(snapshot, change, operations.findLast((op) => op.type === "put-canvases")?.canvases));
    } else if (type === "set-guide" || type === "set-default-grid") {
      compileCanvasSettings(snapshot, { ...change, type }, operations);
      acceptedNoOp = true;
    } else if (type === "mod-page") {
      const { name, "background-token": token, ...settings } = change;
      const page = pageDescriptorById(snapshot, change.id);
      if (name !== undefined) {
        const renamed = compileRenamedCanvas(snapshot, change);
        if (renamed) {
          const pending = operations.findLast((item) => item.type === "put-canvases");
          if (pending) pending.canvases.find((canvas) => canvas.id === page.canvasId).name = name;
          else operations.push(renamed);
        }
      }
      const stored = snapshot.runtime.canvases?.find((canvas) => canvas.id === page.canvasId)?.settings;
      const useCanvas = !page.screenId || ["background", "pixel-grid-color", "pixel-grid-opacity"]
        .some((key) => Object.hasOwn(stored ?? {}, key));
      if (useCanvas) compileCanvasSettings(snapshot, change, operations);
      else {
        if (token !== undefined) compileCanvasSettings(snapshot, { id: change.id, "background-token": token }, operations);
        if (["background", "pixel-grid-color", "pixel-grid-opacity"].some((key) => Object.hasOwn(settings, key))) {
          const operation = compileUpdatedPresentation(snapshot, settings);
          if (operation) operations.push(operation);
        }
      }
      acceptedNoOp = true;
    } else if (type === "mov-page") {
      operations.push(compileMovedCanvas(snapshot, change, operations.findLast((op) => op.type === "put-canvases")?.canvases));
    } else if (type === "set-base-font-size") {
      operations.push({ type, baseFontSize: change["base-font-size"] });
    } else if (type === "set-flow") {
      operations.push(compilePrototypeFlow(snapshot, change, operations));
    } else if (type === "mod-obj") {
      const { change: cleaned, stripped } = stripClearedComponentMetadata(change);
      if (stripped && cleaned.operations.length === 0) {
        acceptedNoOp = true;
      } else if (cleaned.operations?.length > 0) {
        const change = cleaned;
        if (
          snapshot.runtime.componentsPage &&
          String(change.pageId ?? change["page-id"]) === String(snapshot.runtime.componentsPage) &&
          change.operations.every((item) =>
            isRecord(item) && normalizeType(item.type) === "set" &&
            (normalizeType(item.attr) === "position-data" ||
              (item["ignore-touched"] === true &&
                (PENPOT_GEOMETRY_ATTRIBUTES.has(normalizeType(item.attr)) ||
                  PENPOT_DERIVED_ATTRIBUTES.has(normalizeType(item.attr))))))
        ) {
          // Expanded nested instances have projected-only text IDs. Their
          // browser measurements/reflow are not canonical source edits.
          acceptedNoOp = true;
          continue;
        }
        const targetId = String(change.id);
        const componentRef = reverseComponentNodes[targetId];
        if (componentRef) {
          // A component variant node projected on the Components page writes
          // its definition.
          componentNodeUpdate(snapshot, componentRef, change, operations, operationsByNode, operationsByToken);
        } else {
          compileNodeUpdate(
            snapshot,
            change,
            operations,
            operationsByNode,
            updateStatesByNode,
            projections,
            geometry,
            addedNodes,
            touchedByRuntimeId,
          );
          placedRuntimeIds.add(targetId);
        }
      }
    } else if (type === "add-obj") {
      const added = compileAddedNode(
        snapshot,
        change,
        geometry,
        movedChildIds,
        domainInstances,
      );
      addedNodes.set(
        `${added.screenId}\0${added.presentationId}\0${added.node.id}`,
        added.node,
      );
      operations.push(added);
    } else {
      const page = pageDescriptor(snapshot, change);
      if (type === "del-obj") {
        const descriptor = nodeDescriptor(snapshot, change.id, page, true);
        if (deletedWithOwnerInstance(snapshot, descriptor, deletedNodeIds)) {
          // Penpot deletes each projected child before the instance root;
          // removing the root already removes them.
          acceptedNoOp = true;
          continue;
        }
        if (
          snapshot.runtime.reverseNodes?.[String(change.id)] === undefined &&
          !presentationNodes(snapshot, page)?.[descriptor.nodeId] &&
          [...deletedNodeIds].some(
            (nodeId) => presentationNodes(snapshot, page)?.[nodeId]?.instance,
          )
        ) {
          // A copy child of an Instance dropped in this session keeps the
          // runtime id Penpot gave it until the page reloads; a Background
          // that no longer knows it (projectedRuntimeIds below) still sees
          // the Instance it belongs to deleted in the same commit.
          acceptedNoOp = true;
          continue;
        }
        if (removed.has(change.id)) continue;
        requireCanonicalStructure(snapshot, change.id, descriptor);
        operations.push({
          nodeId: descriptor.nodeId,
          presentationId: page.presentationId,
          screenId: page.screenId,
          type: "delete-presentation-node",
        });
      } else if (type === "mov-objects") {
        if (!Array.isArray(change.shapes)) {
          fail("invalid_penpot_change", "Penpot mov-objects requires shapes");
        }
        const parent = parentDescriptor(
          snapshot,
          change["parent-id"] ?? change.parentId,
          page,
        );
        requireCanonicalStructure(
          snapshot,
          change["parent-id"] ?? change.parentId,
          parent,
        );
        const anchor = change["after-shape"] ?? change.afterShape;
        const sibling = snapshot.runtime.reverseNodes[anchor] ?? snapshot.addedBoards.get(anchor);
        // The root list in Penpot spans every HTML file on this canvas.
        // Only a sibling stored in this same presentation can anchor a move.
        const afterShape = parent.nodeId === null && sibling &&
          (sibling.screenId !== page.screenId || sibling.presentationId !== page.presentationId)
          ? null : anchor;
        const move = {
          index: change.index,
          nodeIds: change.shapes.map((runtimeId) => {
            const descriptor = nodeDescriptor(snapshot, runtimeId, page, true);
            requireCanonicalStructure(snapshot, runtimeId, descriptor);
            return descriptor.nodeId;
          }),
          parentId: parent.nodeId,
          presentationId: page.presentationId,
          screenId: page.screenId,
          type: "move-presentation-nodes",
        };
        const spec = {
          afterShape:
            afterShape === undefined || afterShape === null
              ? null
              : nodeDescriptor(snapshot, afterShape, page, true).nodeId,
          index: change.index,
          nodeIds: move.nodeIds,
          parentId: move.parentId,
        };
        childOrderSpecs.set(originalChange, spec);
        childOrderSpecs.set(move, spec);
        operations.push(move);
      } else if (type === "reorder-children") {
        if (!Array.isArray(change.shapes)) {
          fail(
            "invalid_penpot_change",
            "Penpot reorder-children requires shapes",
          );
        }
        const parent = parentDescriptor(
          snapshot,
          change["parent-id"] ?? change.parentId,
          page,
        );
        requireCanonicalStructure(
          snapshot,
          change["parent-id"] ?? change.parentId,
          parent,
        );
        const reorder = {
          childIds: change.shapes.map((runtimeId) => {
            return nodeDescriptor(snapshot, runtimeId, page, true).nodeId;
          }),
          parentId: parent.nodeId,
          presentationId: page.presentationId,
          screenId: page.screenId,
          type: "reorder-presentation-children",
        };
        const spec = {
          nodeIds: reorder.childIds,
          parentId: reorder.parentId,
        };
        childOrderSpecs.set(originalChange, spec);
        childOrderSpecs.set(reorder, spec);
        operations.push(reorder);
      }
    }
  }
  compileReparentedPositions(
    snapshot,
    sourceChanges,
    geometry,
    operations,
    operationsByNode,
  );
  compileUntouchedChildPositions(
    snapshot,
    sourceChanges,
    geometry,
    placedRuntimeIds,
    operations,
    operationsByNode,
  );
  operations.push(...local.afterAdds);
  compileChildOrder(snapshot, sourceChanges, operations, childOrderSpecs);
  for (const tokenOperation of operationsByToken.values()) {
    if (tokenOperation.value !== undefined) {
      operations.push(tokenOperation);
    }
  }
  compileInstanceOverrides(snapshot, updateStatesByNode, operations);
  validateNodeUpdateStates(updateStatesByNode);
  removeBoards(snapshot, removed, operations);
  const completed = completedOperations(operations).filter((operation) => {
    if (operation.type !== "update-component-node") return true;
    return (
      Object.keys(operation.changes).length > 0 || operation.unset.length > 0
    );
  });
  const textLayoutOnly =
    updateStatesByNode.size > 0 &&
    [...updateStatesByNode.values()].every(
      ({ derivedAttributes }) =>
        derivedAttributes.length > 0 &&
        derivedAttributes.every((attribute) => attribute === "position-data"),
    );
  const acceptedNodeNoOp =
    operationsByNode.size > 0 &&
    [...operationsByNode.values()].every(
      ({ changes }) => Object.keys(changes).length === 0,
    );
  if (
    completed.length === 0 &&
    !textLayoutOnly &&
    !acceptedNoOp &&
    !acceptedNodeNoOp
  ) {
    fail(
      "empty_penpot_commit",
      "Penpot commit did not contain a supported completed edit",
    );
  }
  // The copy children of new domain Instances keep the runtime ids Penpot
  // gave them until the page reloads; the caller maps them to the projected
  // nodes they now are for later commits of the session.
  for (const [runtimeId, descriptor] of domainInstances.childNodeIds) {
    options.projectedRuntimeIds?.set(runtimeId, descriptor);
  }
  const ordered = boardMovesAsOrder(snapshot, completed);
  if (ordered.length === 0)
    return { baseRevision: snapshot.revision, batchId: `penpot_${commit.commitId}`, operations: [] };
  return {
    baseRevision: snapshot.revision,
    batchId: `penpot_${commit.commitId}`,
    operations: ordered,
  };
}

export {
  canonicalTreePlacement,
  relativePlacement,
  ROOT_PLACEMENT,
} from "@smallpen/core";
export {
  isRecord,
  normalizeType,
  PENPOT_DERIVED_ATTRIBUTES,
} from "./compile-common.mjs";
export { presentationNodes, runtimeNodeId } from "./compile-descriptors.mjs";
export {
  parentAbsolutePlacement,
  penpotGeometryContext,
  penpotPlacement,
  PLACEMENT_ATTRIBUTES,
} from "./compile-geometry.mjs";
export {
  canonicalDomainInstance,
  domainInstanceSource,
} from "./compile-instances.mjs";
export { canonicalAddedNode } from "./compile-nodes.mjs";
