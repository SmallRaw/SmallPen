import { fail } from "../errors.mjs";
import { compareStrings, isRecord, stableId } from "../internal.mjs";
import { suggestField } from "../operation-check.mjs";
import {
  failUnknownNodeField,
  findPresentationContext,
  findScreenContext,
  insertionIndex,
  knownIds,
  NODE_CHANGE_FIELDS,
  presentationNode,
  requireRecord,
} from "./common.mjs";
import { presentationRootIds, setPresentationRootIds } from "./validate-presentation.mjs";
import { validateNodeChange } from "./validate-styles.mjs";

export function applyAddPresentation(snapshot, operation, inverseOperations) {
  const { entry, screen } = findScreenContext(snapshot, operation.screenId);
  const presentation = requireRecord(
    structuredClone(operation.presentation),
    "invalid_presentation",
    "add-presentation presentation must contain an object",
  );
  stableId(
    presentation.id,
    "pres_",
    "invalid_presentation_id",
    "operation.presentation.id",
  );
  if (screen.presentations.some(({ id }) => id === presentation.id)) {
    fail(
      "duplicate_presentation_id",
      `Presentation already exists: ${presentation.id}`,
    );
  }
  const index = insertionIndex(operation.index, screen.presentations.length);
  screen.presentations.splice(index, 0, presentation);
  const previousBasePresentationId = screen.basePresentationId;
  if (operation.basePresentationId !== undefined) {
    screen.basePresentationId = operation.basePresentationId;
  }
  inverseOperations.unshift({
    ...(screen.basePresentationId === previousBasePresentationId
      ? {}
      : { basePresentationId: previousBasePresentationId }),
    presentationId: presentation.id,
    screenId: operation.screenId,
    type: "delete-presentation",
  });
  return { affectedIds: [presentation.id], entry };
}

export function applyDeletePresentation(snapshot, operation, inverseOperations) {
  const { entry, screen } = findScreenContext(snapshot, operation.screenId);
  if (screen.presentations.length === 1) {
    fail(
      "cannot_delete_last_presentation",
      "A Screen must keep at least one Presentation",
    );
  }
  const index = screen.presentations.findIndex(
    ({ id }) => id === operation.presentationId,
  );
  if (index < 0) {
    fail(
      "missing_presentation",
      `Presentation is not owned by this Screen: ${operation.presentationId}`,
    );
  }
  const [presentation] = screen.presentations.splice(index, 1);
  const previousBasePresentationId = screen.basePresentationId;
  if (operation.basePresentationId !== undefined) {
    // Inverse of add-presentation: restore the Base Presentation it replaced.
    screen.basePresentationId = operation.basePresentationId;
  } else if (previousBasePresentationId === presentation.id) {
    screen.basePresentationId = screen.presentations[0].id;
  }
  inverseOperations.unshift({
    basePresentationId: previousBasePresentationId,
    index,
    presentation: structuredClone(presentation),
    screenId: operation.screenId,
    type: "add-presentation",
  });
  return {
    affectedIds: [presentation.id, ...Object.keys(presentation.nodes)],
    entry,
  };
}

export function applyMovePresentation(snapshot, operation, inverseOperations) {
  const { entry, screen } = findScreenContext(snapshot, operation.screenId);
  const previousIndex = screen.presentations.findIndex(
    ({ id }) => id === operation.presentationId,
  );
  if (previousIndex < 0) {
    fail(
      "missing_presentation",
      `Presentation is not owned by this Screen: ${operation.presentationId}`,
    );
  }
  const [presentation] = screen.presentations.splice(previousIndex, 1);
  const index = insertionIndex(operation.index, screen.presentations.length);
  screen.presentations.splice(index, 0, presentation);
  inverseOperations.unshift({
    index: previousIndex,
    presentationId: presentation.id,
    screenId: operation.screenId,
    type: "move-presentation",
  });
  return { affectedIds: [presentation.id], entry };
}

const PRESENTATION_CHANGE_FIELDS = new Set([
  "background",
  "name",
  "pixel-grid-color",
  "pixel-grid-opacity",
  "prototypeFlows",
  "viewport",
]);

export function applyUpdatePresentation(snapshot, operation, inverseOperations) {
  const { entry, presentation } = findPresentationContext(snapshot, operation);
  const changes = requireRecord(
    operation.changes,
    "invalid_presentation_changes",
    "update-presentation changes must contain an object",
  );
  const fields = Object.keys(changes);
  if (fields.length === 0) {
    fail(
      "unsupported_presentation_change",
      `update-presentation changes must name at least one of: ${[
        ...PRESENTATION_CHANGE_FIELDS,
      ].join(", ")}`,
      { allowedFields: [...PRESENTATION_CHANGE_FIELDS] },
    );
  }
  for (const field of fields) {
    if (PRESENTATION_CHANGE_FIELDS.has(field)) continue;
    const suggestion = suggestField(field, PRESENTATION_CHANGE_FIELDS, {
      height: "viewport",
      size: "viewport",
      width: "viewport",
    });
    fail(
      "unsupported_presentation_change",
      `update-presentation cannot change ${field}.` +
        `${suggestion ? ` Did you mean ${suggestion}?` : ""} Allowed fields: ` +
        `${[...PRESENTATION_CHANGE_FIELDS].join(", ")}. The rendered size is ` +
        "the root node size: resize it with update-presentation-node",
      {
        allowedFields: [...PRESENTATION_CHANGE_FIELDS],
        field,
        ...(suggestion ? { suggestion } : {}),
      },
    );
  }
  if (fields.includes("prototypeFlows") && fields.length !== 1) {
    fail(
      "unsupported_presentation_change",
      "Prototype Flows must be changed independently",
    );
  }
  const inverseChanges = {};
  let affectedIds = [presentation.id];
  if (fields[0] === "prototypeFlows") {
    inverseChanges.prototypeFlows = Object.hasOwn(
      presentation,
      "prototypeFlows",
    )
      ? structuredClone(presentation.prototypeFlows)
      : null;
    if (changes.prototypeFlows === null) delete presentation.prototypeFlows;
    else presentation.prototypeFlows = structuredClone(changes.prototypeFlows);
    affectedIds = [
      presentation.id,
      ...(presentation.prototypeFlows ?? []).map(({ id }) => id),
    ];
  } else {
    if (
      fields.includes("name") &&
      (typeof changes.name !== "string" || changes.name.length === 0)
    ) {
      fail(
        "unsupported_presentation_change",
        "Presentation name must be non-empty",
      );
    }
    if (fields.includes("viewport") && changes.viewport === null) {
      fail(
        "invalid_presentation_viewport",
        "Presentation viewport is required: set {width, height}",
      );
    }
    for (const field of fields) {
      inverseChanges[field] = Object.hasOwn(presentation, field)
        ? structuredClone(presentation[field])
        : null;
      if (changes[field] === null) delete presentation[field];
      else presentation[field] = structuredClone(changes[field]);
    }
  }
  inverseOperations.unshift({
    changes: inverseChanges,
    presentationId: operation.presentationId,
    screenId: operation.screenId,
    type: "update-presentation",
  });
  return { affectedIds, entry };
}

// Parent and sibling position of every node, built once per operation so
// subtree work stays linear in the number of nodes.
function nodePositionIndex(presentation) {
  const positions = new Map();
  for (const [index, rootId] of presentationRootIds(presentation).entries()) {
    positions.set(rootId, { index, parentId: null });
  }
  for (const node of Object.values(presentation.nodes)) {
    for (const [index, childId] of (node.children ?? []).entries()) {
      if (!positions.has(childId)) {
        positions.set(childId, { index, parentId: node.id });
      }
    }
  }
  return positions;
}

function childIdsForParent(presentation, parentId) {
  if (parentId === null) return presentationRootIds(presentation);
  const parent = presentationNode(presentation, parentId);
  if (!parent) {
    fail(
      "missing_parent_node",
      `Parent node does not exist: ${String(parentId)}`,
    );
  }
  return parent.children ?? [];
}

function setChildIdsForParent(presentation, parentId, childIds) {
  if (parentId === null) {
    setPresentationRootIds(presentation, childIds);
    return;
  }
  presentationNode(presentation, parentId).children = [...childIds];
}

export function applyAddPresentationNode(snapshot, operation, inverseOperations) {
  const { entry, presentation } = findPresentationContext(snapshot, operation);
  const node = requireRecord(
    structuredClone(operation.node),
    "invalid_node",
    "add-presentation-node node must contain an object",
  );
  stableId(node.id, "node_", "invalid_node_id", "operation.node.id");
  if (Object.hasOwn(presentation.nodes, node.id)) {
    fail("duplicate_node", `Presentation node already exists: ${node.id}`);
  }
  if (
    operation.parentId !== null &&
    !presentationNode(presentation, operation.parentId)
  ) {
    fail(
      "missing_parent_node",
      `Parent node does not exist: ${String(operation.parentId)}`,
    );
  }
  const siblings = childIdsForParent(presentation, operation.parentId);
  if (!siblings.includes(node.id)) {
    const index = insertionIndex(operation.index, siblings.length);
    siblings.splice(index, 0, node.id);
    setChildIdsForParent(presentation, operation.parentId, siblings);
  }
  presentation.nodes[node.id] = node;
  inverseOperations.unshift({
    nodeId: node.id,
    presentationId: operation.presentationId,
    screenId: operation.screenId,
    type: "delete-presentation-node",
  });
  return { affectedIds: [node.id], entry };
}

// Pre-order ids of a subtree: parents come before their children, which is
// the order the inverse batch re-adds them in.
function collectSubtree(presentation, nodeId) {
  const result = [];
  const seen = new Set();
  const stack = [nodeId];
  while (stack.length > 0) {
    const currentId = stack.pop();
    const node = presentationNode(presentation, currentId);
    if (!node) {
      fail("missing_node", `Presentation node does not exist: ${currentId}`);
    }
    if (seen.has(currentId)) {
      fail("node_cycle", `Node tree contains a cycle at: ${currentId}`);
    }
    seen.add(currentId);
    result.push(currentId);
    const children = node.children ?? [];
    for (let index = children.length - 1; index >= 0; index -= 1) {
      stack.push(children[index]);
    }
  }
  return result;
}

function isNodeAncestor(positions, ancestorId, nodeId) {
  const seen = new Set();
  let currentId = positions.get(nodeId)?.parentId ?? null;
  while (currentId !== null && !seen.has(currentId)) {
    if (currentId === ancestorId) return true;
    seen.add(currentId);
    currentId = positions.get(currentId)?.parentId ?? null;
  }
  return false;
}

export function applyDeletePresentationNode(snapshot, operation, inverseOperations) {
  const { entry, presentation } = findPresentationContext(snapshot, operation);
  const positions = nodePositionIndex(presentation);
  const position = presentationNode(presentation, operation.nodeId)
    ? positions.get(operation.nodeId)
    : undefined;
  if (!position) {
    fail(
      "missing_node",
      `Presentation node does not exist: ${operation.nodeId}`,
    );
  }
  const subtreeIds = collectSubtree(presentation, operation.nodeId);
  const restores = subtreeIds.map((nodeId) => {
    const restorePosition = positions.get(nodeId);
    return {
      index: restorePosition.index,
      node: structuredClone(presentation.nodes[nodeId]),
      parentId: restorePosition.parentId,
      presentationId: operation.presentationId,
      screenId: operation.screenId,
      type: "add-presentation-node",
    };
  });
  setChildIdsForParent(
    presentation,
    position.parentId,
    childIdsForParent(presentation, position.parentId).filter(
      (nodeId) => nodeId !== operation.nodeId,
    ),
  );
  for (const nodeId of subtreeIds) delete presentation.nodes[nodeId];
  inverseOperations.unshift(...restores);
  return { affectedIds: subtreeIds, entry };
}

export function applyMovePresentationNodes(snapshot, operation, inverseOperations) {
  const { entry, presentation } = findPresentationContext(snapshot, operation);
  if (!Array.isArray(operation.nodeIds) || operation.nodeIds.length === 0) {
    fail("invalid_node_move", "move-presentation-nodes requires nodeIds");
  }
  if (new Set(operation.nodeIds).size !== operation.nodeIds.length) {
    fail(
      "invalid_node_move",
      "move-presentation-nodes contains duplicate nodeIds",
    );
  }
  if (
    operation.parentId !== null &&
    !presentationNode(presentation, operation.parentId)
  ) {
    fail(
      "missing_parent_node",
      `Parent node does not exist: ${String(operation.parentId)}`,
    );
  }
  const positions = nodePositionIndex(presentation);
  const originals = operation.nodeIds.map((nodeId) => {
    if (!presentationNode(presentation, nodeId))
      fail("missing_node", `Presentation node does not exist: ${nodeId}`);
    if (
      operation.parentId !== null &&
      (operation.parentId === nodeId ||
        isNodeAncestor(positions, nodeId, operation.parentId))
    ) {
      fail("node_cycle", `Node cannot move into its own subtree: ${nodeId}`);
    }
    const original = positions.get(nodeId);
    if (!original) {
      fail("missing_node", `Presentation node does not exist: ${nodeId}`);
    }
    return {
      index: original.index,
      nodeId,
      parentId: original.parentId,
    };
  });

  for (const nodeId of operation.nodeIds) {
    for (const candidate of operation.nodeIds) {
      if (
        nodeId !== candidate &&
        isNodeAncestor(positions, nodeId, candidate)
      ) {
        fail(
          "overlapping_node_move",
          "Cannot move both a node and its descendant",
        );
      }
    }
  }

  for (const { nodeId, parentId } of originals) {
    setChildIdsForParent(
      presentation,
      parentId,
      childIdsForParent(presentation, parentId).filter(
        (candidate) => candidate !== nodeId,
      ),
    );
  }
  const targetChildren = childIdsForParent(presentation, operation.parentId);
  const index = insertionIndex(operation.index, targetChildren.length);
  targetChildren.splice(index, 0, ...operation.nodeIds);
  setChildIdsForParent(presentation, operation.parentId, targetChildren);

  const inverseMoves = [...originals]
    .sort((left, right) => {
      return (
        compareStrings(
          String(left.parentId ?? ""),
          String(right.parentId ?? ""),
        ) || left.index - right.index
      );
    })
    .map(({ index: originalIndex, nodeId, parentId }) => ({
      index: originalIndex,
      nodeIds: [nodeId],
      parentId,
      presentationId: operation.presentationId,
      screenId: operation.screenId,
      type: "move-presentation-nodes",
    }));
  inverseOperations.unshift(...inverseMoves);
  return { affectedIds: operation.nodeIds, entry };
}

export function applyReorderPresentationChildren(
  snapshot,
  operation,
  inverseOperations,
) {
  const { entry, presentation } = findPresentationContext(snapshot, operation);
  const current = childIdsForParent(presentation, operation.parentId);
  if (
    !Array.isArray(operation.childIds) ||
    new Set(operation.childIds).size !== operation.childIds.length ||
    operation.childIds.length !== current.length ||
    operation.childIds.some((nodeId) => !current.includes(nodeId))
  ) {
    fail(
      "invalid_child_order",
      "reorder-presentation-children must contain every child exactly once",
    );
  }
  const previous = [...current];
  setChildIdsForParent(presentation, operation.parentId, operation.childIds);
  inverseOperations.unshift({
    childIds: previous,
    parentId: operation.parentId,
    presentationId: operation.presentationId,
    screenId: operation.screenId,
    type: "reorder-presentation-children",
  });
  return {
    affectedIds:
      operation.parentId === null
        ? [...operation.childIds]
        : [operation.parentId, ...operation.childIds],
    entry,
  };
}

export function applyUpdatePresentationNode(snapshot, operation, inverseOperations) {
  const { entry, presentation } = findPresentationContext(snapshot, operation);
  const node = presentationNode(presentation, operation.nodeId);
  if (!isRecord(node)) {
    const nodeIds = Object.keys(presentation.nodes);
    fail(
      "missing_node",
      `Node is not owned by Presentation ${presentation.id}: ${operation.nodeId}. ` +
        `Nodes: ${knownIds(nodeIds)}`,
      { nodeId: operation.nodeId, nodeIds },
    );
  }
  const changes = requireRecord(
    operation.changes,
    "invalid_node_changes",
    "update-presentation-node changes must contain an object",
  );
  const targetType = changes.type ?? node.type;
  const converting = targetType !== node.type;
  if (converting && ((targetType !== "PATH" && node.type !== "PATH") ||
      !["RECTANGLE", "ELLIPSE", "GROUP", "TEXT", "IMAGE", "PATH"].includes(node.type))) {
    fail("invalid_shape_conversion", "A shape conversion must flatten to a path or restore its source");
  }
  for (const field of Object.keys(changes)) {
    if (!NODE_CHANGE_FIELDS.has(field)) {
      failUnknownNodeField(operation, field, NODE_CHANGE_FIELDS);
    }
    if (
      (field === "text" ||
        field === "textBlocks" ||
        field === "growType" ||
        field === "textStyle") &&
      targetType !== "TEXT" && !(converting && node.type === "TEXT" && changes[field] === null)
    ) {
      fail(
        "unexpected_text_attribute",
        `Only TEXT nodes can change ${field}: ${operation.nodeId} is ${node.type}`,
        { field, nodeId: operation.nodeId, nodeType: node.type },
      );
    }
    if (field === "mediaRef" && targetType !== "IMAGE" && !(converting && node.type === "IMAGE" && changes[field] === null)) {
      fail(
        "unexpected_media_attribute",
        `Only IMAGE nodes can change ${field}: ${operation.nodeId}`,
      );
    }
    validateNodeChange(field, changes[field], operation.nodeId);
  }
  const inverseChanges = {};
  for (const [field, value] of Object.entries(changes)) {
    inverseChanges[field] = Object.hasOwn(node, field)
      ? structuredClone(node[field])
      : null;
    if (value === null) {
      delete node[field];
    } else {
      node[field] = structuredClone(value);
    }
  }
  inverseOperations.unshift({
    changes: inverseChanges,
    nodeId: operation.nodeId,
    presentationId: operation.presentationId,
    screenId: operation.screenId,
    type: "update-presentation-node",
  });
  return entry;
}
