import { fail, projectScreen } from "@smallpen/core";

import { normalizeType, referencedLibrary } from "./compile-common.mjs";

export function projectedSnapshotNodes(snapshot, descriptor) {
  const dependencyIds = new Set(
    (snapshot.manifest.dependencies ?? []).map(({ packageId }) => packageId),
  );
  const foundation = (snapshot.libraries ?? []).find(({ manifest }) =>
    dependencyIds.has(manifest.packageId),
  );
  const libraries = (snapshot.libraries ?? []).filter(
    (candidate) => candidate !== foundation,
  );
  return projectScreen(snapshot, descriptor.screenId, {
    context: snapshot.projection?.context,
    foundation,
    libraries,
    presentationId: descriptor.presentationId,
  }).nodes;
}

export function projectedNode(snapshot, descriptor, projections) {
  const key = `${descriptor.screenId}\0${descriptor.presentationId}`;
  let nodes = projections.get(key);
  if (!nodes) {
    nodes = projectedSnapshotNodes(snapshot, descriptor);
    projections.set(key, nodes);
  }
  return nodes[descriptor.nodeId];
}

export function runtimeNodeId(runtimeId) {
  const value = String(runtimeId).toLowerCase();
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      value,
    )
  ) {
    fail("invalid_runtime_node", `Penpot node ID is not a UUID: ${value}`);
  }
  return `node_${value.replaceAll("-", "")}`;
}

export function runtimePresentationId(runtimeId) {
  const value = String(runtimeId).toLowerCase();
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      value,
    )
  ) {
    fail("invalid_runtime_page", `Penpot page ID is not a UUID: ${value}`);
  }
  return `pres_${value.replaceAll("-", "")}`;
}

export function runtimeComponentId(runtimeId) {
  const value = String(runtimeId).toLowerCase();
  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
      value,
    )
  ) {
    fail(
      "invalid_runtime_component",
      `Penpot component ID is not a UUID: ${value}`,
    );
  }
  return `cmp_${value.replaceAll("-", "")}`;
}

export function pageDescriptorById(snapshot, pageId) {
  const descriptor = snapshot.runtime.reversePages?.[String(pageId)];
  if (!descriptor && snapshot.addedPages?.has(String(pageId))) {
    fail(
      "duplicate_canvas_unsupported",
      "Copying a whole canvas is not supported yet; ask the agent to copy the pages with the CLI (page draw)",
    );
  }
  if (!descriptor) {
    fail(
      "unknown_runtime_page",
      `Penpot runtime page is not mapped to SmallPen: ${String(pageId)}`,
    );
  }
  return descriptor;
}

export const ZERO_UUID = "00000000-0000-0000-0000-000000000000";

// A canvas holds several page versions (boards). An edit belongs to the
// board of the shape it touches, of its parent, or of the frame it is in;
// a canvas with one board answers for it directly, as a page did.
export function pageWithBoard(snapshot, page, ids) {
  if (page.screenId !== undefined) return page;
  for (const id of ids) {
    if (id === undefined || id === null || String(id) === ZERO_UUID) continue;
    const board = snapshot.runtime.reverseNodes?.[String(id)] ?? snapshot.addedBoards?.get(String(id));
    if (board?.screenId)
      return { ...page, presentationId: board.presentationId, screenId: board.screenId };
  }
  fail(
    "canvas_board_unknown",
    "This edit is on a canvas with several pages and belongs to none of them. Draw a new page with the CLI (page draw); App edits work inside the pages",
    { canvas: page.canvasName },
  );
}

// Where a board's top-level shapes sit on the canvas versus where they are
// stored: the canvas layout's shift (none when the layout was not applied).
export function boardOffset(snapshot, board) {
  const placed = snapshot.canvases?.flatMap((canvas) => canvas.boards)
    .find((item) => item.screenId === board.screenId && item.presentationId === board.presentationId);
  return { dx: placed?.dx ?? 0, dy: placed?.dy ?? 0 };
}

// A shape dropped outside every board on a shared canvas belongs to the
// board nearest to where it landed, and moves with that board.
function nearestBoard(snapshot, page, x, y) {
  let best;
  for (const board of page.boards ?? []) {
    const presentation = snapshotPresentation(snapshot, board);
    const roots = (Array.isArray(presentation?.rootIds) ? presentation.rootIds : [presentation?.rootId])
      .map((id) => presentation?.nodes?.[id]).filter(Boolean);
    for (const root of roots) {
      const dx = Math.max(root.x - x, 0, x - (root.x + root.width));
      const dy = Math.max(root.y - y, 0, y - (root.y + root.height));
      const distance = Math.hypot(dx, dy);
      if (!best || distance < best.distance) best = { board, distance };
    }
  }
  return best?.board;
}

export function pageDescriptor(snapshot, change) {
  const pageId = change.pageId ?? change["page-id"];
  const page = pageDescriptorById(snapshot, pageId);
  const parent = String(change["parent-id"] ?? change.parentId ?? change.obj?.["parent-id"] ?? "");
  if (page.screenId === undefined && normalizeType(change.type) === "add-obj" && parent === ZERO_UUID) {
    const board = snapshot.addedBoards?.get(String(change.id ?? change.obj?.id)) ??
      nearestBoard(snapshot, page, change.obj?.x ?? 0, change.obj?.y ?? 0);
    if (board) return { ...page, presentationId: board.presentationId, screenId: board.screenId, loose: true };
  }
  return pageWithBoard(snapshot, page, [
    change.id,
    change.obj?.id,
    change["parent-id"],
    change.parentId,
    change.obj?.["parent-id"],
    change["frame-id"],
    change.obj?.["frame-id"],
    change.params?.["starting-frame"],
    ...(change.shapes ?? []),
  ]);
}

// The board each shape a commit adds belongs to, from its parent, in order.
export function addedShapeBoards(snapshot, changes) {
  const boards = new Map();
  for (const change of changes) {
    if (normalizeType(change?.type) !== "add-obj") continue;
    const id = String(change.id ?? change.obj?.id);
    const parent = String(change["parent-id"] ?? change.parentId ?? change.obj?.["parent-id"] ?? ZERO_UUID);
    let board = snapshot.runtime.reverseNodes?.[parent] ?? boards.get(parent);
    if (!board && parent === ZERO_UUID) {
      const page = snapshot.runtime.reversePages?.[String(change.pageId ?? change["page-id"])];
      board = page && page.screenId === undefined ? nearestBoard(snapshot, page, change.obj?.x ?? 0, change.obj?.y ?? 0) : undefined;
    }
    if (board?.screenId) boards.set(id, { presentationId: board.presentationId, screenId: board.screenId });
  }
  return boards;
}

export function nodeDescriptor(snapshot, runtimeId, page, allowNew = false) {
  const value = String(runtimeId);
  const existing = snapshot.runtime.reverseNodes[value];
  if (existing) {
    if (
      page &&
      (existing.screenId !== page.screenId ||
        existing.presentationId !== page.presentationId)
    ) {
      fail(
        "runtime_page_mismatch",
        `Penpot node is owned by another page: ${value}`,
      );
    }
    return existing;
  }
  if (allowNew && page) {
    return {
      nodeId: snapshot.addedNodeIds?.get(value) ?? runtimeNodeId(value),
      presentationId: page.presentationId,
      screenId: page.screenId,
    };
  }
  fail(
    "unknown_runtime_node",
    `Penpot runtime node is not mapped to SmallPen: ${value}`,
  );
}

export function parentDescriptor(snapshot, runtimeId, page) {
  if (String(runtimeId) === "00000000-0000-0000-0000-000000000000") {
    return {
      nodeId: null,
      presentationId: page.presentationId,
      screenId: page.screenId,
    };
  }
  return nodeDescriptor(snapshot, runtimeId, page, true);
}

export function snapshotPresentation(snapshot, page) {
  const screenEntry = snapshot.manifest.entries.screens.find(
    (entry) => snapshot.entries[entry].id === page.screenId,
  );
  return snapshot.entries[screenEntry]?.presentations.find(
    (presentation) => presentation.id === page.presentationId,
  );
}

// Children of a component instance exist only in the projection (the web
// runtime maps their derived ids too). Penpot keeps copies structurally
// locked; a change that still adds, removes or reorders their tree would be
// an instance override no canonical operation can write.
export function requireCanonicalStructure(snapshot, runtimeId, descriptor) {
  if (
    descriptor.nodeId === null ||
    snapshot.runtime.reverseNodes?.[String(runtimeId)] === undefined ||
    presentationNodes(snapshot, descriptor)?.[descriptor.nodeId]
  ) {
    return;
  }
  fail(
    "component_instance_override_unsupported",
    "Edit the Component source before changing the structure of this projected child",
    { instanceNodeId: descriptor.nodeId },
  );
}

// Canonical nodes (not projected instance children) that a commit deletes.
export function deletedCanonicalNodeIds(snapshot, changes) {
  const deleted = new Set();
  for (const change of changes) {
    if (normalizeType(change?.type) !== "del-obj") continue;
    const descriptor = snapshot.runtime.reverseNodes?.[String(change.id)];
    if (descriptor && presentationNodes(snapshot, descriptor)?.[descriptor.nodeId]) {
      deleted.add(descriptor.nodeId);
    }
  }
  return deleted;
}

// A projected instance child whose owning instance node (the leading
// "<instanceId>__" segment of its composed id) is deleted in the same commit.
export function deletedWithOwnerInstance(snapshot, descriptor, deletedNodeIds) {
  if (
    descriptor.nodeId === null ||
    snapshot.runtime.reverseNodes === undefined ||
    presentationNodes(snapshot, descriptor)?.[descriptor.nodeId]
  ) {
    return false;
  }
  for (const nodeId of deletedNodeIds) {
    if (descriptor.nodeId.startsWith(`${nodeId}__`)) return true;
  }
  return false;
}

export function presentationNodes(snapshot, page) {
  return snapshotPresentation(snapshot, page)?.nodes;
}

export function canonicalParentId(nodes, nodeId) {
  for (const node of Object.values(nodes ?? {})) {
    if ((node.children ?? []).includes(nodeId)) return node.id;
  }
  return null;
}

export function canonicalNodeType(value) {
  switch (normalizeType(value)) {
    case "frame":
      return "FRAME";
    case "circle":
    case "ellipse":
      return "ELLIPSE";
    case "bool":
    case "group":
      return "GROUP";
    case "image":
      return "IMAGE";
    case "rect":
      return "RECTANGLE";
    case "path":
    case "line":
      return "PATH";
    case "text":
      return "TEXT";
    default:
      fail(
        "unsupported_penpot_node_type",
        `Penpot node type is not supported: ${String(value)}`,
      );
  }
}

export function componentDescriptor(snapshot, runtimeId) {
  const descriptor = snapshot.runtime.reverseComponents?.[String(runtimeId)];
  if (!descriptor) {
    fail(
      "unknown_runtime_component",
      `Penpot component is not mapped to SmallPen: ${String(runtimeId)}`,
    );
  }
  return descriptor;
}

export function referencedComponentDescriptor(snapshot, runtimeId, refFile) {
  const owner = referencedLibrary(snapshot, refFile ?? snapshot.runtime.file);
  const descriptor =
    owner.runtime.reverseComponents?.[String(runtimeId)] ??
    owner.runtime.reverseVariants?.[String(runtimeId)];
  if (!descriptor) {
    fail(
      "unknown_runtime_component",
      `Penpot component is not mapped to SmallPen: ${String(runtimeId)}`,
      { fileId: String(owner.runtime.file) },
    );
  }
  return { descriptor, owner };
}

export function referencedSourceNodeDescriptor(snapshot, runtimeId) {
  for (const owner of [snapshot, ...(snapshot.libraries ?? [])]) {
    const descriptor =
      owner.runtime.reverseNodes?.[String(runtimeId)] ??
      owner.runtime.reverseComponentNodes?.[String(runtimeId)];
    if (descriptor) return { descriptor, owner };
  }
  fail(
    "unknown_runtime_node",
    `Penpot source node is not mapped to SmallPen: ${String(runtimeId)}`,
  );
}

function screenDescriptor(snapshot, screenId) {
  const entry = snapshot.manifest.entries.screens.find(
    (candidate) => snapshot.entries[candidate].id === screenId,
  );
  if (!entry) {
    fail(
      "missing_screen",
      `SmallPen Screen does not exist: ${String(screenId)}`,
    );
  }
  return { entry, screen: snapshot.entries[entry] };
}

export function defaultScreenDescriptor(snapshot) {
  return screenDescriptor(snapshot, snapshot.manifest.defaultScreenId);
}

export function canonicalComponent(snapshot, componentId) {
  const entry = snapshot.manifest.entries.components.find(
    (candidate) => snapshot.entries[candidate].id === componentId,
  );
  if (!entry) {
    fail(
      "missing_component",
      `SmallPen Component does not exist: ${componentId}`,
    );
  }
  return snapshot.entries[entry];
}

export function projectedPresentationNodes(snapshot, descriptor, projections) {
  projectedNode(snapshot, descriptor, projections);
  return projections.get(`${descriptor.screenId}\0${descriptor.presentationId}`);
}
