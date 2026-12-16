import {
  canvasLayout,
  explicitCanvases,
  fail,
  ROOT_PLACEMENT,
} from "@smallpen/core";

import { isRecord, PENPOT_WRITE } from "./compile-common.mjs";
import {
  boardOffset,
  defaultScreenDescriptor,
  nodeDescriptor,
  pageDescriptor,
  pageDescriptorById,
  presentationNodes,
  runtimePresentationId,
  snapshotPresentation,
  ZERO_UUID,
} from "./compile-descriptors.mjs";
import { isPenpotPath, penpotPlacement } from "./compile-geometry.mjs";
import { canonicalAddedNode } from "./compile-nodes.mjs";

const PENPOT_PAGE_ATTRIBUTES = new Set(PENPOT_WRITE.pageAttributes);

function presentationTemplate(screen) {
  return screen.presentations.find(
    ({ id }) => id === screen.basePresentationId,
  );
}

function applyPresentationRoots(presentation, rootIds) {
  presentation.rootId = rootIds[0] ?? null;
  if (rootIds.length !== 1) presentation.rootIds = rootIds;
  return presentation;
}

// --- canvases ----------------------------------------------------------
// A Penpot page is a canvas; its boards are page versions. Adding, renaming,
// moving and deleting a page change the canvas list (put-canvases).

function canvasDescriptor(snapshot, runtimeId) {
  const page = pageDescriptorById(snapshot, runtimeId);
  return { ...page, canvas: explicitCanvases(snapshot.manifest, snapshot.entries).find(({ id }) => id === page.canvasId) };
}

// Keep all edits in one save on the same pending canvas list.
export function compileCanvasSettings(snapshot, change, operations) {
  const page = pageDescriptorById(snapshot, change["page-id"] ?? change.id);
  const pending = operations.findLast((item) => item.type === "put-canvases");
  const canvases = pending?.canvases ?? explicitCanvases(snapshot.manifest, snapshot.entries);
  const canvas = canvases.find((item) => item.id === page.canvasId);
  if (!canvas) fail("unknown_canvas", "Cannot edit an unknown canvas");
  const settings = structuredClone(canvas.settings ?? {});
  const set = (target, key, value) => {
    if (value == null) delete target[key];
    else target[key] = value;
  };
  if (change.type === "set-guide" || change.type === "set-default-grid") {
    const guide = change.type === "set-guide";
    const key = guide ? "guides" : "default-grids";
    const id = guide ? change.id : change["grid-type"];
    if (!id || Object.hasOwn(Object.prototype, id)) fail("invalid_canvas_settings", "Invalid guide or grid key");
    const group = settings[key] ?? {};
    set(group, id, change.params);
    set(settings, key, Object.keys(group).length ? group : null);
  } else {
    for (const key of ["background", "pixel-grid-color", "pixel-grid-opacity", "background-token"]) {
      if (Object.hasOwn(change, key)) set(settings, key, change[key]);
    }
  }
  // A legacy value on a board would otherwise reappear on clearing the
  // shared setting or removing the second board.
  for (const board of page.boards ?? []) {
    const presentation = snapshotPresentation(snapshot, board);
    const changes = {};
    for (const key of ["background", "pixel-grid-color", "pixel-grid-opacity"]) {
      if (Object.hasOwn(change, key) && presentation?.[key] != null) changes[key] = null;
    }
    if (Object.keys(changes).length) {
      operations.push({ type: "update-presentation", ...board, changes });
    }
  }
  if (JSON.stringify(settings) === JSON.stringify(canvas.settings ?? {})) return;
  set(canvas, "settings", Object.keys(settings).length ? settings : null);
  if (!pending) operations.push({ type: "put-canvases", canvases });
}

export function compileAddedCanvas(snapshot, change) {
  const runtimeId = change.id ?? change.page?.id;
  if (snapshot.runtime.reversePages?.[String(runtimeId)]) {
    fail("duplicate_runtime_page", `Penpot page already exists: ${String(runtimeId)}`);
  }
  const name = change.name ?? change.page?.name;
  if (typeof name !== "string" || name.length === 0) {
    fail("invalid_presentation_name", "Penpot page name must be non-empty");
  }
  // A page that arrives with shapes is a copy of a canvas and its pages.
  const objects = Object.keys(change.page?.objects ?? {}).filter((key) => key !== ZERO_UUID);
  if (objects.length > 0) {
    fail(
      "duplicate_canvas_unsupported",
      "Copying a whole canvas is not supported yet; ask the agent to copy the pages with the CLI (page draw)",
    );
  }
  // The canvas keeps the page's identity: its id carries the page UUID.
  const id = runtimePresentationId(runtimeId).replace(/^pres_/, "cnv_");
  return {
    canvases: [...explicitCanvases(snapshot.manifest, snapshot.entries), { id, name, screens: [] }],
    type: "put-canvases",
  };
}

// Deleting a page deletes what is on it, as in Penpot: each page whose every
// version is there, or just the versions that are, then the canvas.
export function compileDeletedCanvas(snapshot, change) {
  const { boards = [], canvasId } = canvasDescriptor(snapshot, change.id);
  const operations = [];
  const deletedScreens = new Set();
  for (const { screenId, presentationId } of boards) {
    if (deletedScreens.has(screenId)) continue;
    const entry = snapshot.manifest.entries.screens.find((name) => snapshot.entries[name].id === screenId);
    const screen = snapshot.entries[entry];
    const here = boards.filter((board) => board.screenId === screenId).map((board) => board.presentationId);
    if (screen.presentations.every(({ id }) => here.includes(id))) {
      operations.push({ screenId, type: "delete-screen" });
      deletedScreens.add(screenId);
    } else {
      operations.push({ presentationId, screenId, type: "delete-presentation" });
    }
  }
  const remaining = explicitCanvases(snapshot.manifest, snapshot.entries)
    .filter(({ id }) => id !== canvasId)
    .map((canvas) => ({ ...canvas, screens: canvas.screens.filter((id) => !deletedScreens.has(id)) }));
  operations.push({ canvases: remaining, type: "put-canvases" });
  return operations;
}

export function compileRenamedCanvas(snapshot, change) {
  const { canvasId, canvasName } = canvasDescriptor(snapshot, change.id);
  if (typeof change.name !== "string" || change.name.length === 0)
    fail("invalid_presentation_name", "Penpot page name must be non-empty");
  if (change.name === canvasName) return undefined;
  return {
    canvases: explicitCanvases(snapshot.manifest, snapshot.entries).map((canvas) =>
      canvas.id === canvasId ? { ...canvas, name: change.name } : canvas),
    type: "put-canvases",
  };
}

export function compileMovedCanvas(snapshot, change) {
  const { canvasId } = canvasDescriptor(snapshot, change.id);
  const canvases = explicitCanvases(snapshot.manifest, snapshot.entries);
  if (!Number.isInteger(change.index) || change.index < 0)
    fail("invalid_page_index", "Penpot page index is outside the file");
  const moved = canvases.find(({ id }) => id === canvasId);
  const rest = canvases.filter(({ id }) => id !== canvasId);
  // Generated pages (Components, Design System) always follow the canvases.
  rest.splice(Math.min(change.index, rest.length), 0, moved);
  return { canvases: rest, type: "put-canvases" };
}

// A board dragged on its canvas changes the order of its business flow's
// pages, by where it was dropped; the CLI lays the canvas out again.
export function boardMovesAsOrder(snapshot, operations) {
  const moves = [];
  const kept = [];
  for (const operation of operations) {
    if (operation.type !== "update-presentation-node" || !("x" in (operation.changes ?? {}) || "y" in (operation.changes ?? {}))) {
      kept.push(operation);
      continue;
    }
    const presentation = presentationNodes(snapshot, operation) && snapshotPresentation(snapshot, operation);
    const roots = presentation ? (Array.isArray(presentation.rootIds) ? presentation.rootIds : [presentation.rootId]) : [];
    if (!roots.includes(operation.nodeId)) {
      kept.push(operation);
      continue;
    }
    if (roots.length > 1) {
      // Several top-level shapes (a board and loose shapes beside it): a
      // move is a move, stored without the layout shift.
      const { dx, dy } = boardOffset(snapshot, operation);
      const changes = { ...operation.changes };
      if (changes.x !== undefined) changes.x -= dx;
      if (changes.y !== undefined) changes.y -= dy;
      kept.push({ ...operation, changes });
      continue;
    }
    const { x, y: _y, ...changes } = operation.changes;
    if (x !== undefined) moves.push({ screenId: operation.screenId, presentationId: operation.presentationId, x });
    if (Object.keys(changes).length) kept.push({ ...operation, changes });
  }
  if (!moves.length) return operations;
  const layout = canvasLayout(snapshot.manifest, snapshot.entries, snapshot.runtime);
  const canvases = explicitCanvases(snapshot.manifest, snapshot.entries);
  for (const move of moves) {
    const canvas = layout.find((candidate) => candidate.boards.some((board) => board.screenId === move.screenId));
    const board = canvas.boards.find((candidate) => candidate.screenId === move.screenId && candidate.presentationId === move.presentationId);
    const row = canvas.boards.filter((candidate) => candidate.flow === board.flow && candidate.platform === board.platform);
    const order = row
      .map((candidate) => ({ screenId: candidate.screenId, x: candidate.screenId === move.screenId ? move.x : candidate.x }))
      .sort((left, right) => left.x - right.x)
      .map(({ screenId }) => screenId);
    const target = canvases.find(({ id }) => id === canvas.id);
    // Pages of this flow take the dropped order; other pages keep theirs.
    const flowPages = target.screens.filter((id) => order.includes(id));
    let index = 0;
    target.screens = target.screens.map((id) => (flowPages.includes(id) ? order[index++] : id));
  }
  kept.push({ canvases, type: "put-canvases" });
  return kept;
}

function compileAddedPresentation(snapshot, change) {
  const runtimeId = change.id ?? change.page?.id;
  if (snapshot.runtime.reversePages?.[String(runtimeId)]) {
    fail(
      "duplicate_runtime_page",
      `Penpot page already exists: ${String(runtimeId)}`,
    );
  }
  const presentationId = runtimePresentationId(runtimeId);
  const { screen } = defaultScreenDescriptor(snapshot);
  const descriptor = { presentationId, screenId: screen.id };
  const template = presentationTemplate(screen);
  const page = change.page;
  const name = change.name ?? page?.name;
  if (typeof name !== "string" || name.length === 0) {
    fail("invalid_presentation_name", "Penpot page name must be non-empty");
  }
  if (page !== undefined && !isRecord(page)) {
    fail("invalid_penpot_page", "Penpot add-page page must contain an object");
  }
  if (page && String(page.id) !== String(runtimeId)) {
    fail(
      "penpot_page_id_mismatch",
      "Penpot page id does not match add-page id",
    );
  }

  const presentation = {
    id: presentationId,
    interactions: [],
    name,
    nodes: {},
  };
  if (template?.platform !== undefined) {
    presentation.platform = structuredClone(template.platform);
  }
  if (template?.viewport !== undefined) {
    presentation.viewport = structuredClone(template.viewport);
  }

  if (!page) {
    applyPresentationRoots(presentation, []);
  } else {
    const objects = page.objects;
    if (!isRecord(objects)) {
      fail("invalid_penpot_page", "Penpot page objects must contain an object");
    }
    const root = objects["00000000-0000-0000-0000-000000000000"];
    if (!isRecord(root) || !Array.isArray(root.shapes)) {
      fail(
        "invalid_penpot_page_root",
        "Penpot page must contain its root object",
      );
    }
    const placements = new Map(
      Object.entries(objects)
        .filter(
          ([objectId, value]) =>
            objectId !== "00000000-0000-0000-0000-000000000000" &&
            isRecord(value),
        )
        .map(([objectId, value]) => [
          String(objectId),
          penpotPlacement(value, ROOT_PLACEMENT, isPenpotPath(value.type)),
        ]),
    );
    for (const [objectId, value] of Object.entries(objects)) {
      if (objectId === "00000000-0000-0000-0000-000000000000") continue;
      const parentPlacement =
        placements.get(String(value?.["parent-id"])) ?? ROOT_PLACEMENT;
      const node = canonicalAddedNode(
        snapshot,
        value,
        descriptor,
        objectId,
        parentPlacement,
      );
      presentation.nodes[node.id] = node;
    }
    applyPresentationRoots(
      presentation,
      root.shapes.map((nodeId) => {
        return nodeDescriptor(snapshot, nodeId, descriptor, true).nodeId;
      }),
    );
  }
  return {
    presentation,
    screenId: screen.id,
    type: "add-presentation",
  };
}

function compileDeletedPresentation(snapshot, change) {
  const descriptor = pageDescriptorById(snapshot, change.id);
  return {
    presentationId: descriptor.presentationId,
    screenId: descriptor.screenId,
    type: "delete-presentation",
  };
}

// A mod-page rename to the name the presentation already carries is a no-op
// and is dropped; every other name is Canonical data and is saved verbatim.
// Prefix stripping or display-name composition would guess user intent and is
// intentionally not done here (RV-002-A) — no-edit blurs are suppressed by the
// sitemap UI before a change is ever compiled.
function resolveCanonicalPresentationName(snapshot, descriptor, change) {
  if (!Object.hasOwn(change, "name") || typeof change.name !== "string") {
    return change;
  }
  const screenEntry = snapshot.manifest.entries.screens.find(
    (entry) => snapshot.entries[entry].id === descriptor.screenId,
  );
  const presentation = screenEntry
    ? snapshot.entries[screenEntry].presentations.find(
        ({ id }) => id === descriptor.presentationId,
      )
    : undefined;
  if (presentation && change.name === presentation.name) {
    const { name: _dropped, ...rest } = change;
    return rest;
  }
  return change;
}

export function compileUpdatedPresentation(snapshot, change) {
  const descriptor = pageDescriptorById(snapshot, change.id);
  const original = change;
  change = resolveCanonicalPresentationName(snapshot, descriptor, change);
  const changedAttributes = [
    "background",
    "name",
    "pixel-grid-color",
    "pixel-grid-opacity",
  ].filter((attribute) => Object.hasOwn(change, attribute));
  const unsupported = changedAttributes.filter(
    (attribute) => !PENPOT_PAGE_ATTRIBUTES.has(attribute),
  );
  if (unsupported.length > 0) {
    fail(
      "unsupported_penpot_page_attribute",
      `Penpot page attribute is not supported: ${unsupported[0]}`,
      { attributes: unsupported },
    );
  }
  if (changedAttributes.length === 0) {
    // Only a cleared Token link or the name it already has.
    if (["background-token", "name"].some((key) => Object.hasOwn(original, key))) {
      return null;
    }
    fail(
      "invalid_penpot_page_change",
      "Penpot mod-page must contain at least one supported attribute",
    );
  }
  if (
    Object.hasOwn(change, "name") &&
    (typeof change.name !== "string" || change.name.length === 0)
  ) {
    fail("invalid_penpot_page_change", "Penpot page name must be non-empty");
  }
  // nil clears an attribute (an undo back to the default background).
  for (const attribute of ["background", "pixel-grid-color"]) {
    if (
      Object.hasOwn(change, attribute) &&
      change[attribute] !== null &&
      typeof change[attribute] !== "string"
    ) {
      fail(
        "invalid_penpot_page_change",
        `Penpot ${attribute} must be a color string`,
      );
    }
  }
  if (
    Object.hasOwn(change, "pixel-grid-opacity") &&
    change["pixel-grid-opacity"] !== null &&
    (typeof change["pixel-grid-opacity"] !== "number" ||
      !Number.isFinite(change["pixel-grid-opacity"]) ||
      change["pixel-grid-opacity"] < 0 ||
      change["pixel-grid-opacity"] > 1)
  ) {
    fail(
      "invalid_penpot_page_change",
      "Penpot pixel-grid-opacity must be between zero and one",
    );
  }
  return {
    changes: Object.fromEntries(
      changedAttributes.map((attribute) => [attribute, change[attribute]]),
    ),
    presentationId: descriptor.presentationId,
    screenId: descriptor.screenId,
    type: "update-presentation",
  };
}

export function compilePrototypeFlow(snapshot, change, operations = []) {
  const flowId = String(change.id);
  const canvas = pageDescriptorById(snapshot, change.pageId ?? change["page-id"]);
  const current = (board) => operations.findLast((op) =>
    op.screenId === board.screenId && op.presentationId === board.presentationId &&
    op.changes?.prototypeFlows)?.changes.prototypeFlows ??
    snapshotPresentation(snapshot, board)?.prototypeFlows ?? [];
  const previous = canvas.boards?.find((board) => current(board).some(({ id }) => id === flowId));
  const page = change.params == null && previous
    ? { ...canvas, ...previous }
    : pageDescriptor(snapshot, change);
  const presentation = snapshotPresentation(snapshot, page);
  if (previous && previous.presentationId !== page.presentationId) {
    operations.push({
      ...previous,
      type: "update-presentation",
      changes: { prototypeFlows: current(previous).filter(({ id }) => id !== flowId) },
    });
  }
  const prototypeFlows = structuredClone(current(page));
  const index = prototypeFlows.findIndex(({ id }) => id === flowId);
  if (change.params === null || change.params === undefined) {
    if (index < 0) {
      fail(
        "missing_prototype_flow",
        `Prototype Flow does not exist: ${flowId}`,
      );
    }
    prototypeFlows.splice(index, 1);
  } else {
    if (!isRecord(change.params)) {
      fail(
        "invalid_prototype_flow",
        "Penpot set-flow params must be an object",
      );
    }
    const name = change.params.name;
    if (typeof name !== "string" || name.length === 0) {
      fail("invalid_prototype_flow", "Penpot Flow name must be non-empty");
    }
    const startingFrame =
      change.params["starting-frame"] ?? change.params.startingFrame;
    const descriptor = nodeDescriptor(snapshot, startingFrame, page, true);
    const node = presentation.nodes[descriptor.nodeId];
    if (!["FRAME", "COMPONENT"].includes(node?.type)) {
      fail(
        "invalid_prototype_flow_start",
        "Penpot Flow must start from a FRAME",
      );
    }
    const flow = {
      id: flowId,
      name,
      startingNodeId: descriptor.nodeId,
    };
    if (index < 0) prototypeFlows.push(flow);
    else prototypeFlows[index] = flow;
  }
  return {
    changes: { prototypeFlows },
    presentationId: page.presentationId,
    screenId: page.screenId,
    type: "update-presentation",
  };
}

function orderedPageDescriptors(snapshot) {
  return snapshot.manifest.entries.screens.flatMap((entry) => {
    const screen = snapshot.entries[entry];
    return screen.presentations.map((presentation) => ({
      presentationId: presentation.id,
      runtimeId: snapshot.runtime.pages[screen.id][presentation.id],
      screenId: screen.id,
    }));
  });
}

function compileMovedPresentation(snapshot, change) {
  const descriptor = pageDescriptorById(snapshot, change.id);
  const pages = orderedPageDescriptors(snapshot);
  if (
    !Number.isInteger(change.index) ||
    change.index < 0 ||
    change.index > pages.length
  ) {
    fail("invalid_page_index", "Penpot page index is outside the file");
  }
  const before = pages
    .slice(0, change.index)
    .filter(({ runtimeId }) => runtimeId !== String(change.id));
  const after = pages
    .slice(change.index)
    .filter(({ runtimeId }) => runtimeId !== String(change.id));
  const desired = [
    ...before,
    { ...descriptor, runtimeId: String(change.id) },
    ...after,
  ];
  if (
    desired.some(({ screenId }, index) => screenId !== pages[index].screenId)
  ) {
    fail(
      "unsupported_page_move_scope",
      "Penpot pages can currently move only within their SmallPen Screen",
    );
  }
  const localOrder = desired.filter(
    ({ screenId }) => screenId === descriptor.screenId,
  );
  return {
    index: localOrder.findIndex(
      ({ presentationId }) => presentationId === descriptor.presentationId,
    ),
    presentationId: descriptor.presentationId,
    screenId: descriptor.screenId,
    type: "move-presentation",
  };
}
