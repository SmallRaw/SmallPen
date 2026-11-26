import { fail } from "@smallpen/core";

import { compileAssetLibraryChanges } from "./compile-assets.mjs";
import {
  isRecord,
  normalizeType,
  PENPOT_DERIVED_ATTRIBUTES,
  PENPOT_GEOMETRY_ATTRIBUTES,
  PENPOT_WRITE,
} from "./compile-common.mjs";
import {
  compileAddedComponent,
  compileDeletedComponent,
  compileUpdatedComponent,
  componentMetadataNodes,
  componentNodeUpdate,
  validateRegisteredObjects,
  withoutComponentMetadata,
} from "./compile-components.mjs";
import {
  addedShapeBoards,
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
  compileAddedCanvas,
  compileDeletedCanvas,
  compileMovedCanvas,
  compilePrototypeFlow,
  compileRenamedCanvas,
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
import {
  foundationTokenReadOnly,
  tokenCellUpdate,
} from "./compile-token-cells.mjs";
import {
  compileProductTokenChanges,
  compileTokenLibraryChanges,
  productTokenFoundation,
} from "./compile-token-library.mjs";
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
  "set-tokens-status",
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
  const shiftedChanges = childOrderAsReorder(commit.changes).map((change) =>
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
  const unshiftedChanges = componentSetState.changes;
  const domainInstances = domainInstanceAdds(snapshot, unshiftedChanges);
  snapshot.addedNodeIds = domainInstances.nodeIds;
  snapshot.addedBoards = addedShapeBoards(snapshot, unshiftedChanges);
  snapshot.addedPages = new Set(
    unshiftedChanges.filter((change) => normalizeType(change?.type) === "add-page").map((change) => String(change.id ?? change.page?.id)),
  );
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
    ...switches.operations,
    ...componentSetState.operations,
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
    switches.operations.length > 0 || componentSetState.accepted === true;
  // DSE-004/005: split the commit into generated-page changes (translated or
  // rejected) and everything else. Structural mutations of the generated
  // Design System page never reach the canonical Package.
  const designSystemPageId = snapshot.runtime?.designSystemPage;
  const reverseDesignSystem = snapshot.runtime?.reverseDesignSystem ?? {};
  const reverseComponentNodes = snapshot.runtime?.reverseComponentNodes ?? {};
  const isDesignSystemPageChange = (change) =>
    designSystemPageId !== undefined &&
    String(change?.pageId ?? change?.["page-id"] ?? "") ===
      String(designSystemPageId);
  const sourceChanges = [];
  for (const change of commitChanges) {
    const type = normalizeType(change?.type);
    if (isEmptyMove(change)) continue;
    if (isDesignSystemPageChange(change) && type !== "mod-obj") {
      if (type === "reg-objects") {
        // The text editor registers the edited objects in the SAME commit
        // as the actual mod-obj edits. The registration itself creates and
        // changes nothing on the generated page; dropping it keeps the real
        // edit alive instead of failing the batch (DSE-R10).
        acceptedNoOp = true;
        continue;
      }
      fail(
        "design_system_structure_locked",
        `The generated Design System page cannot be structurally changed (${type}); edit the source pages or Token Cells instead`,
        { changeType: type },
      );
    }
    sourceChanges.push(change);
  }
  const metadataNodes = componentMetadataNodes(snapshot, sourceChanges);
  const geometry = penpotGeometryContext(sourceChanges);
  for (const change of sourceChanges) {
    const type = normalizeType(change?.type);
    if (type === "add-component") {
      operations.push(compileAddedComponent(snapshot, change));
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
        const operation = compileUpdatedComponent(snapshot, change);
        if (operation) {
          operations.push(operation);
        } else {
          acceptedNoOp = true;
        }
      }
    } else if (type === "reg-objects") {
      validateRegisteredObjects(snapshot, change);
      acceptedNoOp = true;
    } else if (type === "del-component") {
      operations.push(compileDeletedComponent(snapshot, change));
    }
  }
  const tokenChanges = commitChanges.filter((change) =>
    TOKEN_CHANGE_TYPES.has(normalizeType(change?.type)),
  );
  if (tokenChanges.length > 0) {
    const foundation = productTokenFoundation(snapshot);
    if (foundation) {
      const compiled = compileProductTokenChanges(snapshot, foundation, tokenChanges);
      operations.push(...compiled);
      if (compiled.length === 0) acceptedNoOp = true;
    } else {
      operations.push(compileTokenLibraryChanges(snapshot, tokenChanges));
    }
  }
  const assetChanges = commitChanges.filter((change) =>
    ASSET_CHANGE_TYPES.has(normalizeType(change?.type)),
  );
  if (assetChanges.length > 0) {
    operations.push(compileAssetLibraryChanges(snapshot, assetChanges));
  }
  const deletedNodeIds = deletedCanonicalNodeIds(snapshot, commitChanges);
  for (const originalChange of commitChanges) {
    const originalType = normalizeType(originalChange?.type);
    if (isEmptyMove(originalChange)) {
      acceptedNoOp = true;
      continue;
    }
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
    const metadata = metadataNodes.get(String(originalChange?.id));
    const change = metadata
      ? withoutComponentMetadata(originalChange, metadata, snapshot)
      : originalChange;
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
    if (type === "add-page") {
      operations.push(compileAddedCanvas(snapshot, change));
    } else if (type === "del-page") {
      operations.push(...compileDeletedCanvas(snapshot, change));
    } else if (type === "mod-page") {
      // The page name is the canvas name; a one-board canvas still takes
      // the page's other settings (background, pixel grid) as before.
      const { name, ...settings } = change;
      const renamed = name !== undefined ? compileRenamedCanvas(snapshot, change) : undefined;
      const others = Object.keys(settings).some((key) => ["background", "pixel-grid-color", "pixel-grid-opacity"].includes(key));
      const page = pageDescriptorById(snapshot, change.id);
      const operation = others && page.screenId !== undefined ? compileUpdatedPresentation(snapshot, settings) : undefined;
      if (renamed) operations.push(renamed);
      if (operation) operations.push(operation);
      if (!renamed && !operation) acceptedNoOp = true;
    } else if (type === "mov-page") {
      operations.push(compileMovedCanvas(snapshot, change));
    } else if (type === "set-flow") {
      operations.push(compilePrototypeFlow(snapshot, change));
    } else if (type === "mod-obj") {
      if (
        metadata &&
        originalChange.operations?.length > 0 &&
        change.operations.length === 0
      ) {
        // Only validated Component metadata (an undo clearing it): the
        // canonical node has nothing to change.
        acceptedNoOp = true;
      } else if (change.operations?.length > 0) {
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
        const designRef = reverseDesignSystem[targetId];
        if (designRef?.kind === "component-sample" && designRef.readOnly === true) {
          // A Product's page shows its Foundation's components read-only.
          fail(
            "foundation_components_read_only",
            `Component ${designRef.familyName ?? designRef.componentId} belongs to the Foundation and is read-only in this Product; edit it in the Foundation`,
            { componentId: designRef.componentId, foundationPackageId: designRef.ownerPackageId },
          );
        }
        if (componentRef || designRef?.kind === "component-sample") {
          // DSE-004: a component variant node projected on the Components
          // page or the Design System board writes its definition.
          componentNodeUpdate(snapshot, componentRef ?? designRef, change, operations, operationsByNode, operationsByToken);
        } else if (designRef?.kind === "token-cell") {
          // DSE-R10: projected typography displays are native TEXT shapes,
          // so the renderer's measure pass emits pure `position-data` syncs
          // for them. That is render bookkeeping on the generated page, not
          // a user edit: it must neither fail the whole commit (it rides in
          // the same batch as real edits, e.g. a component creation) nor
          // trip the alias/typography readonly guard.
          const cellOps = (Array.isArray(change.operations) ? change.operations : []).filter(isRecord);
          const renderBookkeepingOnly =
            cellOps.length > 0 &&
            cellOps.every(
              (item) =>
                normalizeType(item.type) === "set" &&
                normalizeType(item.attr) === "position-data",
            );
          if (renderBookkeepingOnly) {
            acceptedNoOp = true;
          } else if (designRef.readOnly === true) {
            foundationTokenReadOnly(snapshot, designRef);
          } else if (
            designRef.writable === false &&
            !cellOps.some(
              (item) =>
                isRecord(item) &&
                normalizeType(item.type) === "set" &&
                normalizeType(item.attr) === "token-value",
            )
          ) {
            // DSE-011: alias displays are visible but their bound shape
            // attributes are not direct-edit targets: overwriting an alias
            // expression from a shape attribute would silently destroy it.
            // The explicit token-value path (Token inspector) is the ONE
            // legal way to rewrite the expression (DSE-R26).
            fail(
              "design_system_token_readonly",
              `This Token Cell display is not directly editable (alias Cells change via the Token tooling): ${designRef.tokenId}`,
              { tokenId: designRef.tokenId },
            );
          } else {
            tokenCellUpdate(snapshot, designRef, change, operationsByToken);
          }
        } else if (
          (designRef?.kind === "located-component-node" ||
            designRef?.kind === "page-node") &&
          isDesignSystemPageChange(change)
        ) {
          // DSE-R11: a board copy of a located component's main tree shares
          // the source node's runtime id, so the edit translates to that
          // node on its own screen page. x/y stay locked to the source
          // layout, exactly like variant nodes: board placement is
          // projection-only.
          const movesSourceLayout = (change.operations ?? []).some(
            (item) =>
              isRecord(item) &&
              normalizeType(item.type) === "set" &&
              ["x", "y"].includes(normalizeType(item.attr)),
          );
          if (movesSourceLayout) {
            fail(
              "design_system_layout_locked",
              "Component definition layout is edited on its own screen; board positions are presentation-only",
            );
          }
          // A path's box is its page-absolute selrect: without the board's
          // layout offset it would move the source node to the board spot.
          const sourceNode = presentationNodes(snapshot, designRef)?.[
            designRef.nodeId
          ];
          if (
            sourceNode?.type === "PATH" &&
            change["smallpen-layout-offset"] === undefined &&
            (change.operations ?? []).some(
              (item) =>
                isRecord(item) &&
                normalizeType(item.type) === "set" &&
                ["content", "selrect"].includes(normalizeType(item.attr)),
            )
          ) {
            fail(
              "design_system_layout_offset_missing",
              "A path edit on the Design System board needs the board layout offset to map back to its source screen",
              { nodeId: designRef.nodeId },
            );
          }
          compileNodeUpdate(
            snapshot,
            {
              ...change,
              "page-id":
                snapshot.runtime.pages[designRef.screenId]?.[
                  designRef.presentationId
                ],
            },
            operations,
            operationsByNode,
            updateStatesByNode,
            projections,
            geometry,
          );
        } else if (isDesignSystemPageChange(change)) {
          // Everything else on the generated page is presentation state:
          // decorations (board, labels, captions, fillers) and unmapped
          // shapes alike. Renderer syncs may target shapes of an older
          // board generation, and users cannot create shapes here at all
          // (the structural gate rejects add-obj), so these edits drop
          // instead of failing the batch or leaking into the Package.
          acceptedNoOp = true;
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
        const afterShape = change["after-shape"] ?? change.afterShape;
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
  // Components are compiled in an earlier loop than node changes, but the
  // Package requires a component's main node to exist when add-component
  // applies: run node additions first (stable order inside each group).
  {
    const nodeAdds = [];
    const componentAdds = [];
    const rest = [];
    for (const operation of operations) {
      if (operation.type === "add-presentation-node") nodeAdds.push(operation);
      else if (operation.type === "add-component") componentAdds.push(operation);
      else rest.push(operation);
    }
    operations.length = 0;
    operations.push(...nodeAdds, ...componentAdds, ...rest);
  }
  compileChildOrder(snapshot, sourceChanges, operations, childOrderSpecs);
  for (const tokenOperation of operationsByToken.values()) {
    if (tokenOperation.value !== undefined) {
      operations.push(tokenOperation);
    }
  }
  compileInstanceOverrides(snapshot, updateStatesByNode, operations);
  validateNodeUpdateStates(updateStatesByNode);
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
