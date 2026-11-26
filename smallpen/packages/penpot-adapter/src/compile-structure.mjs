import { childPlacement, fail, relativePlacement } from "@smallpen/core";

import { canonicalNumber, isRecord, normalizeType } from "./compile-common.mjs";
import {
  boardOffset,
  nodeDescriptor,
  pageDescriptor,
  parentDescriptor,
  presentationNodes,
  snapshotPresentation,
} from "./compile-descriptors.mjs";
import {
  canonicalAbsolutePlacement,
  parentAbsolutePlacement,
  penpotRelativeFlips,
  runtimeAbsolutePlacement,
} from "./compile-geometry.mjs";
import { canonicalDomainInstance } from "./compile-instances.mjs";
import { compileImpliedPlacement } from "./compile-node-update.mjs";
import {
  canonicalAddedNode,
  requireCanonicalNodeFields,
} from "./compile-nodes.mjs";

export function compileAddedNode(snapshot, change, geometry, movedChildIds, domain) {
  const page = pageDescriptor(snapshot, change);
  const value = change.obj;
  if (!isRecord(value)) {
    fail("invalid_penpot_node", "Penpot add-obj must contain obj");
  }
  const runtimeId = change.id ?? value.id;
  const parent = parentDescriptor(
    snapshot,
    change["parent-id"] ?? change.parentId ?? value["parent-id"],
    page,
  );
  const parentPlacement = parentAbsolutePlacement(
    snapshot,
    page,
    runtimeId,
    geometry,
  );
  const root = domain?.roots.get(String(runtimeId));
  const node = root
    ? canonicalDomainInstance(
        snapshot,
        change,
        page,
        root,
        parentPlacement,
        domain,
      )
    : canonicalAddedNode(
        snapshot,
        value,
        page,
        runtimeId,
        parentPlacement,
        movedChildIds,
      );
  if (parent.nodeId === null) {
    // A top-level shape is stored where its board's layout shift puts it back.
    const { dx, dy } = boardOffset(snapshot, page);
    if (dx || dy) Object.assign(node, { x: (node.x ?? 0) - dx, y: (node.y ?? 0) - dy });
  }
  return {
    index: change.index,
    node: requireCanonicalNodeFields(node),
    parentId: parent.nodeId,
    presentationId: page.presentationId,
    screenId: page.screenId,
    type: "add-presentation-node",
  };
}

// Penpot keeps a shape's page-absolute geometry when mov-objects reparents
// it (group, ungroup, drag into a board) and sends no geometry change, but
// canonical geometry is relative to the parent's full transform. Re-express
// each moved node's unchanged placement against its final parent, unless the
// same commit sets its geometry itself (compileNodeUpdate then converts it
// against the final parent). Nodes created in this commit are placed by
// compileAddedNode.
export function compileReparentedPositions(
  snapshot,
  changes,
  geometry,
  operations,
  operationsByNode,
) {
  const deleted = new Set();
  for (const change of changes) {
    if (normalizeType(change?.type) === "del-obj") {
      deleted.add(String(change.id));
    }
  }
  const visited = new Set();
  for (const change of changes) {
    if (
      normalizeType(change?.type) !== "mov-objects" ||
      !Array.isArray(change.shapes)
    ) {
      continue;
    }
    const page = pageDescriptor(snapshot, change);
    for (const shape of change.shapes) {
      const runtimeId = String(shape);
      if (
        visited.has(runtimeId) ||
        deleted.has(runtimeId) ||
        geometry.values.has(runtimeId)
      ) {
        continue;
      }
      visited.add(runtimeId);
      const descriptor = nodeDescriptor(snapshot, runtimeId, page, true);
      const node = presentationNodes(snapshot, page)?.[descriptor.nodeId];
      if (!node) continue;
      const placement = canonicalAbsolutePlacement(
        snapshot,
        page,
        descriptor.nodeId,
      );
      if (!placement) continue;
      const parentPlacement = runtimeAbsolutePlacement(
        snapshot,
        page,
        geometry.parents.get(runtimeId),
        geometry,
      );
      const relative = relativePlacement(parentPlacement, placement, [
        penpotRelativeFlips(parentPlacement, placement),
        { flipX: node.flipX === true, flipY: node.flipY === true },
      ]);
      const key = `${descriptor.screenId}\0${descriptor.presentationId}\0${descriptor.nodeId}`;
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
      compileImpliedPlacement(operation, node, relative, {
        height: node.height,
        width: node.width,
      });
    }
  }
}

// Penpot only sends the shapes whose page placement changed. When it refits
// a group or bool box around an edited child (changes_builder
// `resize-parents`), or resizes a board whose children stay put, the
// children it does not send keep their page placement; their canonical x/y
// are relative to the parent box, so restate them against the new box.
export function compileUntouchedChildPositions(
  snapshot,
  changes,
  geometry,
  placedRuntimeIds,
  operations,
  operationsByNode,
) {
  const skipped = new Set(geometry.parents.keys());
  for (const change of changes) {
    const type = normalizeType(change?.type);
    if (type === "del-obj" || type === "add-obj") skipped.add(String(change.id));
  }
  for (const runtimeId of placedRuntimeIds) {
    const descriptor = snapshot.runtime.reverseNodes[runtimeId];
    if (!descriptor) continue;
    const page = {
      presentationId: descriptor.presentationId,
      screenId: descriptor.screenId,
    };
    const nodes = presentationNodes(snapshot, page);
    const parentNode = nodes?.[descriptor.nodeId];
    if (!parentNode?.children?.length) continue;
    const before = canonicalAbsolutePlacement(snapshot, page, descriptor.nodeId);
    const after = runtimeAbsolutePlacement(snapshot, page, runtimeId, geometry);
    if (!before || before.matrix.every((value, index) => value === after.matrix[index])) {
      continue;
    }
    const runtimeIds =
      snapshot.runtime.nodes?.[page.screenId]?.[page.presentationId] ?? {};
    for (const childId of parentNode.children) {
      const node = nodes[childId];
      const childRuntimeId = String(runtimeIds[childId]);
      if (
        !node ||
        runtimeIds[childId] === undefined ||
        skipped.has(childRuntimeId) ||
        geometry.values.has(childRuntimeId)
      ) {
        continue;
      }
      const relative = relativePlacement(after, childPlacement(before, node), [
        { flipX: node.flipX === true, flipY: node.flipY === true },
      ]);
      const key = `${descriptor.screenId}\0${descriptor.presentationId}\0${childId}`;
      let operation = operationsByNode.get(key);
      if (!operation) {
        operation = {
          changes: {},
          nodeId: childId,
          presentationId: descriptor.presentationId,
          screenId: descriptor.screenId,
          type: "update-presentation-node",
        };
        operationsByNode.set(key, operation);
        operations.push(operation);
      }
      compileImpliedPlacement(operation, node, relative, {
        height: node.height,
        width: node.width,
      });
    }
  }
}

// Penpot orders siblings with changes.cljc `insert-at-index`: the shapes land
// at `index` of the parent's current list (the shapes themselves included,
// wherever they are), and an index past either end clamps to it.
function penpotInsertAt(list, index, ids) {
  const moving = new Set(ids);
  const at = Math.max(0, Math.min(index, list.length));
  return [
    ...list.slice(0, at).filter((id) => !moving.has(id)),
    ...ids,
    ...list.slice(at).filter((id) => !moving.has(id)),
  ];
}

// files/helpers.cljc `append-at-the-end`: a shape already in the list keeps
// its place.
function penpotAppend(list, ids) {
  const result = [...list];
  for (const id of ids) if (!result.includes(id)) result.push(id);
  return result;
}

// Sibling lists of each Presentation while a commit applies, seeded from the
// snapshot. A Presentation the snapshot lacks (a page added by the same
// commit) is not tracked.
function childOrderTracker(snapshot) {
  const states = new Map();
  const state = (page) => {
    const key = `${page.screenId}\0${page.presentationId}`;
    if (!states.has(key)) {
      const presentation = snapshotPresentation(snapshot, page);
      let value = null;
      if (presentation) {
        const children = new Map([
          [
            null,
            Array.isArray(presentation.rootIds)
              ? [...presentation.rootIds]
              : typeof presentation.rootId === "string"
                ? [presentation.rootId]
                : [],
          ],
        ]);
        const parents = new Map();
        for (const id of children.get(null)) parents.set(id, null);
        for (const node of Object.values(presentation.nodes ?? {})) {
          children.set(node.id, [...(node.children ?? [])]);
          for (const id of node.children ?? []) parents.set(id, node.id);
        }
        value = { children, parents };
      }
      states.set(key, value);
    }
    return states.get(key);
  };
  const tracker = {
    tracks: (page) => state(page) !== null,
    has: (page, nodeId) =>
      nodeId === null || state(page).children.has(nodeId),
    list: (page, parentId) => state(page).children.get(parentId) ?? [],
    set(page, parentId, list) {
      const { children, parents } = state(page);
      children.set(parentId, list);
      for (const id of list) parents.set(id, parentId);
    },
    // A new shape's own :shapes do not leave their current parent: Penpot
    // detaches them when the following mov-objects lands.
    add(page, parentId, nodeId, list, childIds) {
      tracker.set(page, parentId, list);
      state(page).children.set(nodeId, [...childIds]);
    },
    detach(page, nodeId, keepParentId) {
      const { children, parents } = state(page);
      const parentId = parents.get(nodeId);
      if (parentId === undefined || parentId === keepParentId) return;
      children.set(
        parentId,
        (children.get(parentId) ?? []).filter((id) => id !== nodeId),
      );
      parents.delete(nodeId);
    },
    remove(page, nodeId) {
      tracker.detach(page, nodeId);
      state(page).children.delete(nodeId);
    },
  };
  return tracker;
}

// changes.cljc `process-children-reordering`: the current children sorted by
// their position in `shapes`; children it does not name go first, in their
// current order, and names that are not children are ignored.
function penpotReordered(list, ids) {
  const position = new Map();
  ids.forEach((id, index) => {
    if (!position.has(id)) position.set(id, index);
  });
  return list
    .map((id, index) => ({ id, index, rank: position.get(id) ?? -1 }))
    .sort((left, right) => left.rank - right.rank || left.index - right.index)
    .map(({ id }) => id);
}

// Where a Penpot mov-objects puts its shapes (changes.cljc :mov-objects): an
// `after-shape` found among the target's children wins over `index`, and no
// index at all appends.
function penpotMovedOrder(list, ids, spec) {
  const after =
    spec.afterShape === null ? -1 : list.indexOf(spec.afterShape);
  const index = after >= 0 ? after + 1 : spec.index;
  return Number.isInteger(index)
    ? penpotInsertAt(list, index, ids)
    : penpotAppend(list, ids);
}

// Penpot resolves sibling positions against the parent's current children,
// in commit order; canonical add/move operations take an index into the
// children that remain once the moved nodes are taken out, and node
// additions run first (compilePenpotChanges). Re-derive every add and move
// index from the Penpot rule against the canonical order at that point, then
// restore the exact Penpot order for any parent that still differs.
export function compileChildOrder(snapshot, sourceChanges, operations, specs) {
  const penpot = childOrderTracker(snapshot);
  const touched = new Map();
  const touch = (page, parentId) => {
    touched.set(`${page.screenId}\0${page.presentationId}\0${parentId}`, {
      page,
      parentId,
    });
  };
  for (const change of sourceChanges) {
    const type = normalizeType(change?.type);
    if (
      !["add-obj", "del-obj", "mov-objects", "reorder-children"].includes(type)
    ) {
      continue;
    }
    const page = pageDescriptor(snapshot, change);
    if (!penpot.tracks(page)) continue;
    if (type === "add-obj") {
      const parentId = parentDescriptor(
        snapshot,
        change["parent-id"] ?? change.parentId ?? change.obj?.["parent-id"],
        page,
      ).nodeId;
      const nodeId = nodeDescriptor(
        snapshot,
        change.id ?? change.obj?.id,
        page,
        true,
      ).nodeId;
      const list = penpot.list(page, parentId);
      penpot.add(
        page,
        parentId,
        nodeId,
        list.includes(nodeId)
          ? list
          : Number.isInteger(change.index)
            ? penpotInsertAt(list, change.index, [nodeId])
            : [...list, nodeId],
        (change.obj?.shapes ?? []).map(
          (runtimeId) => nodeDescriptor(snapshot, runtimeId, page, true).nodeId,
        ),
      );
      touch(page, parentId);
    } else if (type === "del-obj") {
      penpot.remove(page, nodeDescriptor(snapshot, change.id, page, true).nodeId);
    } else if (type === "reorder-children") {
      const spec = specs.get(change);
      if (!spec || !penpot.has(page, spec.parentId)) continue;
      penpot.set(
        page,
        spec.parentId,
        penpotReordered(penpot.list(page, spec.parentId), spec.nodeIds),
      );
      touch(page, spec.parentId);
    } else {
      const spec = specs.get(change);
      if (!spec) continue;
      for (const nodeId of spec.nodeIds) {
        penpot.detach(page, nodeId, spec.parentId);
      }
      penpot.set(
        page,
        spec.parentId,
        penpotMovedOrder(penpot.list(page, spec.parentId), spec.nodeIds, spec),
      );
      touch(page, spec.parentId);
    }
  }
  if (touched.size === 0) return;

  const canonical = childOrderTracker(snapshot);
  for (const operation of operations) {
    const page = {
      presentationId: operation.presentationId,
      screenId: operation.screenId,
    };
    if (
      ![
        "add-presentation-node",
        "delete-presentation-node",
        "move-presentation-nodes",
        "reorder-presentation-children",
      ].includes(operation.type) ||
      !canonical.tracks(page)
    ) {
      continue;
    }
    if (operation.type === "add-presentation-node") {
      const list = canonical.list(page, operation.parentId);
      let next = list;
      if (!list.includes(operation.node.id)) {
        if (Number.isInteger(operation.index)) {
          operation.index = Math.max(
            0,
            Math.min(operation.index, list.length),
          );
        }
        next = [...list];
        next.splice(operation.index ?? list.length, 0, operation.node.id);
      }
      canonical.add(
        page,
        operation.parentId,
        operation.node.id,
        next,
        operation.node.children ?? [],
      );
    } else if (operation.type === "delete-presentation-node") {
      canonical.remove(page, operation.nodeId);
    } else if (operation.type === "reorder-presentation-children") {
      if (specs.has(operation) && canonical.has(page, operation.parentId)) {
        operation.childIds = penpotReordered(
          canonical.list(page, operation.parentId),
          specs.get(operation).nodeIds,
        );
      }
      canonical.set(page, operation.parentId, [...operation.childIds]);
    } else {
      const spec = specs.get(operation);
      const moving = new Set(operation.nodeIds);
      if (spec) {
        const order = penpotMovedOrder(
          canonical.list(page, operation.parentId),
          operation.nodeIds,
          spec,
        );
        const first = order.findIndex((id) => moving.has(id));
        operation.index = order
          .slice(0, first)
          .filter((id) => !moving.has(id)).length;
      }
      for (const nodeId of operation.nodeIds) canonical.detach(page, nodeId);
      const remaining = canonical
        .list(page, operation.parentId)
        .filter((id) => !moving.has(id));
      remaining.splice(
        operation.index ?? remaining.length,
        0,
        ...operation.nodeIds,
      );
      canonical.set(page, operation.parentId, remaining);
    }
  }
  for (const { page, parentId } of touched.values()) {
    if (!penpot.has(page, parentId) || !canonical.has(page, parentId)) continue;
    const expected = penpot.list(page, parentId);
    const actual = canonical.list(page, parentId);
    if (
      expected.length !== actual.length ||
      expected.every((id, index) => actual[index] === id) ||
      !expected.every((id) => actual.includes(id))
    ) {
      continue;
    }
    operations.push({
      childIds: [...expected],
      parentId,
      presentationId: page.presentationId,
      screenId: page.screenId,
      type: "reorder-presentation-children",
    });
  }
}

// The generated Components and Design System pages draw a source tree
// shifted by a layout offset (projection.cljs `shift-origins`). The frontend
// sends that shift with an edit made there, so the shape's page-absolute
// geometry is moved back to the source layout before it is compiled. A copy
// instantiated from a generated main keeps the main's plugin data, offset
// included: on any other page the shape is drawn unshifted.
export function withoutLayoutOffset(snapshot, change) {
  const offset = change?.["smallpen-layout-offset"];
  if (offset === undefined || offset === null) return change;
  const pageId = String(change.pageId ?? change["page-id"] ?? "");
  if (
    pageId !== String(snapshot.runtime?.componentsPage) &&
    pageId !== String(snapshot.runtime?.designSystemPage)
  ) {
    const unshifted = { ...change };
    delete unshifted["smallpen-layout-offset"];
    return unshifted;
  }
  const added =
    normalizeType(change.type) === "add-obj" && isRecord(change.obj);
  if (
    !(added || normalizeType(change.type) === "mod-obj") ||
    !isRecord(offset) ||
    !Number.isFinite(offset.x) ||
    !Number.isFinite(offset.y) ||
    !(added || Array.isArray(change.operations))
  ) {
    fail(
      "invalid_penpot_change",
      "smallpen-layout-offset must be a finite {x, y} on a mod-obj or add-obj change",
      { offset },
    );
  }
  const shift = (value, axis) =>
    Number.isFinite(value) ? canonicalNumber(value - offset[axis]) : value;
  const shiftPoint = (value, prefix = "") =>
    isRecord(value)
      ? {
          ...value,
          [`${prefix}x`]: shift(value[`${prefix}x`], "x"),
          [`${prefix}y`]: shift(value[`${prefix}y`], "y"),
        }
      : value;
  const shiftValue = (attr, value) => {
    if (attr === "x" || attr === "y") return shift(value, attr);
    if (attr === "selrect" && isRecord(value)) {
      return ["x1", "x2"].reduce(
        (rect, key) => ({ ...rect, [key]: shift(rect[key], "x") }),
        ["y1", "y2"].reduce(
          (rect, key) => ({ ...rect, [key]: shift(rect[key], "y") }),
          shiftPoint(value),
        ),
      );
    }
    if (attr === "points" && Array.isArray(value)) {
      return value.map((point) => shiftPoint(point));
    }
    if (attr === "content" && Array.isArray(value)) {
      return value.map((segment) =>
        isRecord(segment) && isRecord(segment.params)
          ? {
              ...segment,
              params: shiftPoint(
                shiftPoint(shiftPoint(segment.params), "c1"),
                "c2",
              ),
            }
          : segment,
      );
    }
    return value;
  };
  // The parent's current geometry (Components page, see variants.mjs) is in
  // the same drawn frame as the edit.
  const shiftGeometry = (geometry) =>
    isRecord(geometry)
      ? Object.fromEntries(
          Object.entries(geometry).map(([attr, value]) => [attr, shiftValue(attr, value)]),
        )
      : geometry;
  const parent = isRecord(change["smallpen-parent"])
    ? {
        ...change["smallpen-parent"],
        child: shiftGeometry(change["smallpen-parent"].child),
        geometry: shiftGeometry(change["smallpen-parent"].geometry),
      }
    : change["smallpen-parent"];
  if (added) {
    // A shape added inside a tree drawn away from its source (a new layer in
    // a variant main): its whole geometry moves back to the source frame.
    const obj = { ...change.obj };
    for (const attr of ["x", "y", "selrect", "points", "content"]) {
      if (obj[attr] !== undefined) obj[attr] = shiftValue(attr, obj[attr]);
    }
    return { ...change, obj, ...(parent ? { "smallpen-parent": parent } : {}) };
  }
  return {
    ...change,
    ...(parent ? { "smallpen-parent": parent } : {}),
    operations: change.operations.map((item) =>
      isRecord(item) && normalizeType(item.type) === "set"
        ? { ...item, val: shiftValue(normalizeType(item.attr), item.val) }
        : item,
    ),
  };
}

export function completedOperations(operations) {
  return operations.filter(
    (operation) =>
      operation.type !== "update-presentation-node" ||
      Object.keys(operation.changes).length > 0,
  );
}

// Penpot sends a mov-objects with no shapes when a drag ends in the same
// parent and treats it as a no-op; it moves nothing here either.
export function isEmptyMove(change) {
  return (
    normalizeType(change?.type) === "mov-objects" &&
    Array.isArray(change.shapes) &&
    change.shapes.length === 0
  );
}

// Turning a board into a grid sets its children's order with a "shapes"
// attribute on the board itself; that is a reorder of the same children.
export function childOrderAsReorder(changes) {
  const out = [];
  for (const change of changes) {
    const operations = Array.isArray(change?.operations) ? change.operations : [];
    const order = normalizeType(change?.type) === "mod-obj"
      ? operations.find((operation) => operation?.attr === "shapes" && normalizeType(operation?.type) === "set")
      : undefined;
    if (!order) {
      out.push(change);
      continue;
    }
    const rest = operations.filter((operation) => operation !== order);
    if (rest.length) out.push({ ...change, operations: rest });
    out.push({
      type: "reorder-children",
      "page-id": change["page-id"],
      "parent-id": change.id,
      shapes: Array.isArray(order.val) ? order.val : [],
    });
  }
  return out;
}
