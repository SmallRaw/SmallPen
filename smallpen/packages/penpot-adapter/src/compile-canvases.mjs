import { canvasLayout, explicitCanvases, fail } from "@smallpen/core";
import { normalizeType } from "./compile-common.mjs";
import { runtimePresentationId, ZERO_UUID } from "./compile-descriptors.mjs";

// The first canvas edit makes the implicit layout explicit. Preserve the
// columns the user saw, even if file discovery used a different order.
export function editableCanvases(snapshot) {
  const canvases = explicitCanvases(snapshot.manifest, snapshot.entries);
  const implicit = canvases.find((canvas) => canvas.id === "cnv_pages" &&
    !snapshot.manifest.canvases?.some((item) => item.id === canvas.id));
  if (implicit) {
    const layout = canvasLayout(snapshot.manifest, snapshot.entries, snapshot.runtime);
    const { boards } = layout.find((canvas) => canvas.id === implicit.id);
    const flows = new Map();
    for (const board of boards) if (!flows.has(board.flow)) flows.set(board.flow, flows.size);
    boards.sort((a, b) => flows.get(a.flow) - flows.get(b.flow) || a.x - b.x);
    implicit.screens = [...new Set([...boards.map((board) => board.screenId), ...implicit.screens])];
  }
  return canvases;
}

// A populated add-page (duplicate or undo delete) embeds an object tree.
// Send its objects through the same geometry, token and instance compilers
// as ordinary drawing. Each HTML page owns one top-level board.
function unpackPage(change) {
  const page = change.page;
  const objects = page?.objects;
  if (!objects) return [];
  const pageId = String(change.id ?? page.id);
  const result = [];
  const visited = new Set([ZERO_UUID]);
  const visit = (id, parent) => {
    const obj = objects[id];
    if (!obj || visited.has(id) || obj.id !== id) {
      fail("invalid_penpot_page", "Invalid shape tree in copied page");
    }
    visited.add(id);
    result.push({
      type: "add-obj", id, obj, "page-id": pageId, "parent-id": parent,
      "frame-id": obj["frame-id"] ?? ZERO_UUID,
    });
    for (const child of obj.shapes ?? []) visit(child, id);
  };
  for (const root of objects[ZERO_UUID]?.shapes ?? []) visit(root, ZERO_UUID);
  if (Object.keys(objects).some((id) => !visited.has(id))) {
    fail("invalid_penpot_page", "Disconnected shapes in copied page");
  }
  return result;
}

function availableName(value, used) {
  const parts = String(value || "Page").split(" / ");
  const base = (parts.length === 2 ? parts : [String(value || "Page")])
    .map((part) => part.replace(/[\\/:*?"<>|.]/g, "-").trim() || "Page")
    .join(" / ");
  let name = base;
  for (let i = 2; used.has(name.toLowerCase()); i++) name = base + " " + i;
  used.add(name.toLowerCase());
  return name;
}

// Register the new pages before resolving parents, including objects drawn
// in the same flush as creation of a blank canvas. Never mutate the caller.
export function prepareCanvases(source, changes) {
  const pending = new Map();
  const topLevel = (change) => {
    if (normalizeType(change?.type) !== "add-obj") return false;
    const obj = change.obj;
    const parent = change["parent-id"] ?? change.parentId ?? obj?.["parent-id"];
    return parent === ZERO_UUID && !!obj;
  };
  if (!changes.some((change) => normalizeType(change?.type) === "add-page" || topLevel(change))) {
    return { snapshot: source, changes, operations: [], pending };
  }
  const copied = new Map();
  const expanded = [];
  const runtime = { ...source.runtime, reversePages: { ...source.runtime.reversePages } };
  const entries = { ...source.entries };
  const screens = [...source.manifest.entries.screens];
  const manifest = { ...source.manifest, entries: { ...source.manifest.entries, screens } };
  const snapshot = { ...source, entries, manifest, runtime };
  const operations = [];
  let canvases;
  const originals = new Map(screens.map((key) => [entries[key].id, key]));
  const names = new Set(screens.map((entry) => entries[entry].name.toLowerCase()));
  for (const change of changes) {
    if (normalizeType(change?.type) !== "add-page") {
      expanded.push(change);
      continue;
    }
    const id = String(change.id ?? change.page?.id);
    const name = change.name ?? change.page?.name;
    if (runtime.reversePages[id]) fail("duplicate_runtime_page", "Page already exists: " + id);
    if (change.page && change.page.id !== id) fail("penpot_page_id_mismatch", "Page IDs differ");
    if (typeof name !== "string" || !name.trim()) fail("invalid_presentation_name", "A page needs a name");
    const canvasId = runtimePresentationId(id).replace(/^pres_/, "cnv_");
    const canvas = { id: canvasId, name, screens: [] };
    for (const key of ["background", "pixel-grid-color", "pixel-grid-opacity", "background-token", "guides", "default-grids"]) {
      const value = change.page?.[key];
      if (value != null) (canvas.settings ??= {})[key] = structuredClone(value);
    }
    canvases ??= editableCanvases(source);
    canvases.push(canvas);
    runtime.reversePages[id] = { canvasId, canvasName: name, boards: [] };
    if (change.page?.objects) copied.set(id, { screens: new Map(), boards: new Map() });
    expanded.push(...unpackPage(change));
    for (const flow of Object.values(change.page?.flows ?? {})) {
      expanded.push({ type: "set-flow", id: flow.id, "page-id": id, params: flow });
    }
  }

  for (const [index, change] of expanded.entries()) {
    if (!topLevel(change)) continue;
    const pageId = String(change["page-id"] ?? change.pageId);
    const page = runtime.reversePages[pageId];
    if (!page?.canvasId) continue;
    const obj = change.obj;
    const origin = obj["plugin-data"]?.smallpen;
    const copy = copied.get(pageId);
    const owner = copy?.boards.get(origin?.["presentation-id"]);
    if (owner) {
      // Loose layers in a duplicate still belong to the same board, even
      // when the copy has no geometry yet to run a nearest-board lookup.
      pending.set(obj.id, owner);
      continue;
    }
    const frame = normalizeType(obj.type) === "frame" && !obj["component-id"];
    if (!frame && page.boards.length && !copy) {
      // A batch drawing several loose layers on a previously blank page
      // needs an owner before the new presentation has any geometry.
      if (page.boards.length === 1 && !source.runtime.reversePages[pageId]?.boards?.length) {
        pending.set(obj.id, page.boards[0]);
      }
      continue;
    }
    // A copied multi-platform page remains a single page with versions.
    const originId = origin?.["screen-id"];
    const originalKey = originals.get(originId);
    const original = source.entries[originalKey];
    const version = original?.presentations.find((item) => item.id === origin["presentation-id"]);
    const group = copy?.screens;
    const id = runtimePresentationId(obj.id);
    // Undo delete has no source version left to look up. The projection
    // carries the platform and page name on the original board for this case.
    const platform = version?.platform ?? origin?.platform ?? "desktop";
    const presentation = {
      id, platform, name: version?.name ?? platform, nodes: {}, rootId: null, interactions: [],
      viewport: { width: Math.max(1, obj.width ?? 1), height: Math.max(1, obj.height ?? 1) },
    };
    let screen = originId && group?.get(originId);
    const restoring = !group && original && !version && origin?.platform &&
      page.boards.some((board) => board.screenId === originId) &&
      !original.presentations.some((item) => item.platform === platform);
    if (restoring) {
      screen = { ...original, presentations: [...entries[originalKey].presentations] };
      entries[originalKey] = screen;
      operations.push({ type: "add-presentation", screenId: originId, presentation });
    } else if (!screen) {
      const screenId = id.replace(/^pres_/, "scr_");
      const entry = "screens/" + screenId + ".json";
      if (entries[entry] || source.runtime.reverseNodes[obj.id]) fail("duplicate_runtime_node", "Board ID already exists");
      const name = availableName((group && original?.name) || (!original && origin?.["screen-name"]) || obj.name || page.canvasName, names);
      screen = { id: screenId, name, basePresentationId: id, presentations: [], counterparts: [] };
      if (originId) group?.set(originId, screen);
      entries[entry] = screen;
      screens.push(entry);
      operations.push({ type: "restore-canonical-entry", kind: "screens", entry, value: screen });
      canvases ??= editableCanvases(source);
      canvases.find((item) => item.id === page.canvasId).screens.push(screenId);
    }
    screen.presentations.push(presentation);
    if (version && original.basePresentationId === version.id) screen.basePresentationId = id;
    const screenId = screen.id;
    // Penpot indexes the new board among its siblings on the canvas.
    // It is the only root of its own HTML file.
    if (change.index != null) expanded[index] = { ...change, index: 0 };
    const board = { screenId, presentationId: id };
    pending.set(obj.id, board);
    if (origin?.["presentation-id"]) copy?.boards.set(origin["presentation-id"], board);
    runtime.reversePages[pageId] = { ...page, screenId: undefined, presentationId: undefined, boards: [...page.boards, board] };
  }
  if (canvases) {
    manifest.canvases = canvases;
    operations.push({ type: "put-canvases", canvases });
  }
  return { snapshot, changes: expanded, operations, pending };
}

// In HTML the board itself is the body. Deleting it removes the page file
// (or just its platform version), never a body with an invalid null root.
export function deletedBoards(snapshot, changes) {
  const deleted = new Map();
  for (const change of changes) {
    if (normalizeType(change?.type) !== "del-obj") continue;
    const node = snapshot.runtime.reverseNodes[change.id];
    if (!node?.screenId) continue;
    const entry = snapshot.manifest.entries.screens.find((key) => snapshot.entries[key].id === node.screenId);
    if (!entry?.startsWith("pages/")) continue;
    const screen = snapshot.entries[entry];
    const version = screen?.presentations.find((item) => item.id === node.presentationId);
    if (version && version.rootId === node.nodeId && (version.rootIds?.length ?? 1) === 1) {
      deleted.set(change.id, screen);
    }
  }
  return deleted;
}

export function removeBoards(snapshot, deleted, operations) {
  if (!deleted.size) return;
  const canvases = structuredClone(operations.findLast((op) => op.type === "put-canvases")?.canvases)
    ?? editableCanvases(snapshot);
  for (const screen of new Set(deleted.values())) {
    const removed = screen.presentations.filter((version) =>
      deleted.has(snapshot.runtime.nodes[screen.id][version.id][version.rootId]));
    if (removed.length === screen.presentations.length) {
      operations.push({ type: "delete-screen", screenId: screen.id });
      for (const canvas of canvases) canvas.screens = canvas.screens.filter((id) => id !== screen.id);
    } else {
      for (const version of removed) {
        operations.push({ type: "delete-presentation", screenId: screen.id, presentationId: version.id });
      }
    }
  }
  // The implicit Pages canvas normally borrows its first board's UUID.
  // Keep that UUID even if the user removes the anchor or the last board.
  const pages = canvases.find((item) => item.id === "cnv_pages");
  if (pages) {
    const page = snapshot.runtime.canvases.find((item) => item.id === pages.id);
    if (page) pages.id = runtimePresentationId(page.pageId).replace(/^pres_/, "cnv_");
  }
  operations.push({ type: "put-canvases", canvases });
}
