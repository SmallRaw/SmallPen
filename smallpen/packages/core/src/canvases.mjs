// Canvases: the boards a person sees together, one Penpot page each. By
// default every page of the app sits on one canvas, because Penpot links
// and prototype flows only reach boards on the same page. The manifest may
// still list canvases ({id, name, screens: [screenId]}, in order) when the
// agent or a person splits them; pages it does not list go to the default
// canvas. On a canvas each business flow (a module: the part of a page name
// before " / ") is a block of rows, one row per platform, its pages left to
// right in flow order; blocks stack with more room between them. Positions
// are the CLI's, shared by App and CLI, and boards never overlap.
import { fail } from "./errors.mjs";
import { isRecord, stableId } from "./internal.mjs";

const DEFAULT_CANVAS_NAME = "Pages";
const DEFAULT_CANVAS_ID = "cnv_pages";
const ROW_GAP = 160; // between the platform rows of one flow
const FLOW_GAP = 480; // between business flows
const BOARD_GAP = 120; // between pages in a row

// The business flow a page belongs to: its module, or "" for none.
export function pageFlowName(screen) {
  const parts = String(screen.name ?? "").split(" / ");
  return parts.length > 1 && parts[0].trim() ? parts[0].trim() : "";
}

const GUIDE_UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export function validateCanvasSettings(settings) {
  if (!isRecord(settings)) fail("invalid_canvas_settings", "Canvas settings must be an object");
  for (const [key, value] of Object.entries(settings)) {
    if (key === "pixel-grid-opacity" && Number.isFinite(value) && value >= 0 && value <= 1) continue;
    if (["background", "pixel-grid-color"].includes(key) && typeof value === "string" && /^#[\da-f]{6}$/i.test(value)) continue;
    if (key === "background-token" && typeof value === "string" && value.trim()) continue;
    if (key === "guides" && isRecord(value) && Object.entries(value).every(([id, guide]) =>
      GUIDE_UUID.test(id) && guide?.id === id &&
      (guide["frame-id"] == null || GUIDE_UUID.test(guide["frame-id"])) &&
      (guide.color == null || /^#[\da-f]{6}$/i.test(guide.color)) &&
      ["x", "y"].includes(guide.axis) && Number.isFinite(guide.position))) continue;
    if (key === "default-grids" && isRecord(value) && Object.entries(value).every(([type, params]) =>
      ["column", "row", "square"].includes(type) && isRecord(params))) continue;
    fail("invalid_canvas_settings", 'Invalid canvas setting ' + key);
  }
}

export function validateCanvases(value, screenIds) {
  if (value === undefined) return;
  if (!Array.isArray(value)) fail("invalid_canvases", "manifest.canvases must be an array");
  const ids = new Set();
  const placed = new Set();
  for (const [index, canvas] of value.entries()) {
    const path = `manifest.canvases[${index}]`;
    if (!isRecord(canvas)) fail("invalid_canvases", `${path} must contain an object`);
    for (const field of Object.keys(canvas))
      if (!["id", "name", "screens", "settings"].includes(field)) fail("invalid_canvases", `${path}.${field} is unsupported`);
    if (canvas.settings !== undefined) validateCanvasSettings(canvas.settings);
    stableId(canvas.id, "cnv_", "invalid_canvas_id", `${path}.id`);
    if (ids.has(canvas.id)) fail("duplicate_canvas_id", `${path}.id repeats ${canvas.id}`);
    ids.add(canvas.id);
    if (typeof canvas.name !== "string" || !canvas.name.trim()) fail("invalid_canvases", `${path}.name must be a non-empty string`);
    if (!Array.isArray(canvas.screens)) fail("invalid_canvases", `${path}.screens must be an array`);
    for (const screenId of canvas.screens) {
      if (typeof screenId !== "string") fail("invalid_canvases", `${path}.screens holds screen ids`);
      if (placed.has(screenId)) fail("duplicate_canvas_screen", `${screenId} is on more than one canvas`);
      placed.add(screenId);
      if (screenIds && !screenIds.has(screenId)) fail("missing_canvas_screen", `${path} lists ${screenId}, which is not a page`);
    }
  }
}

// Every canvas in order with its pages in order: the listed ones first, then
// the default canvas with every page nobody placed.
export function resolveCanvases(manifest, entries) {
  const screens = manifest.entries.screens.map((entry) => entries[entry]).filter(Boolean);
  const byId = new Map(screens.map((screen) => [screen.id, screen]));
  const canvases = (manifest.canvases ?? []).map((canvas) => ({
    explicit: true,
    ...(canvas.settings && { settings: canvas.settings }),
    id: canvas.id,
    name: canvas.name,
    screens: canvas.screens.filter((id) => byId.has(id)),
  }));
  const placed = new Set(canvases.flatMap((canvas) => canvas.screens));
  const rest = screens.filter((screen) => !placed.has(screen.id)).map((screen) => screen.id);
  if (rest.length) {
    let canvas = canvases.find((candidate) => candidate.id === DEFAULT_CANVAS_ID);
    if (!canvas) canvases.push((canvas = { id: DEFAULT_CANVAS_ID, name: DEFAULT_CANVAS_NAME, screens: [] }));
    canvas.screens.push(...rest);
  }
  // A package that grew from one board can still have settings on that
  // board. Inherit unambiguous values only, preserving all original files
  // until the user edits that setting on the canvas.
  for (const canvas of canvases) {
    const boards = canvas.screens.flatMap((id) => byId.get(id).presentations ?? []);
    if (boards.length < 2) continue;
    for (const key of ["background", "pixel-grid-color", "pixel-grid-opacity"]) {
      if (canvas.settings?.[key] !== undefined) continue;
      const values = new Set(boards.map((board) => board[key]).filter((value) => value != null));
      if (values.size === 1) canvas.settings = { ...canvas.settings, [key]: [...values][0] };
    }
  }
  return canvases;
}

// Pages of one flow in flow order: from the pages a prototype flow starts
// on, along the links between them; pages no link reaches keep their order.
function flowOrder(pageIds, byId, runtime) {
  const members = new Set(pageIds);
  const links = new Map(pageIds.map((id) => [id, []]));
  const starts = [];
  for (const id of pageIds) {
    for (const presentation of byId.get(id).presentations) {
      if ((presentation.prototypeFlows ?? []).length && !starts.includes(id)) starts.push(id);
      const interactions = [
        ...(presentation.interactions ?? []),
        ...Object.values(presentation.nodes ?? {}).flatMap((node) => node.interactions ?? []),
      ];
      for (const interaction of interactions) {
        // A link names its destination board by runtime id (or a screen id).
        const target = interaction.destination?.screenId ?? runtime?.reverseNodes?.[String(interaction.destination)]?.screenId;
        if (target && members.has(target) && target !== id && !links.get(id).includes(target)) links.get(id).push(target);
      }
    }
  }
  const order = [];
  const visit = (id) => {
    if (order.includes(id)) return;
    order.push(id);
    for (const next of links.get(id)) visit(next);
  };
  // Without a flow start, a flow begins at the pages nothing links to.
  const linked = new Set([...links.values()].flat());
  for (const id of starts) visit(id);
  for (const id of pageIds) if (!linked.has(id)) visit(id);
  for (const id of pageIds) visit(id);
  return order;
}

function presentationBox(presentation) {
  const roots = Array.isArray(presentation.rootIds) ? presentation.rootIds : presentation.rootId ? [presentation.rootId] : [];
  const nodes = roots.map((id) => presentation.nodes?.[id]).filter(Boolean);
  if (!nodes.length) return { x: 0, y: 0, width: 0, height: 0, roots: [] };
  const left = Math.min(...nodes.map((node) => node.x ?? 0));
  const top = Math.min(...nodes.map((node) => node.y ?? 0));
  const right = Math.max(...nodes.map((node) => (node.x ?? 0) + (node.width ?? 0)));
  const bottom = Math.max(...nodes.map((node) => (node.y ?? 0) + (node.height ?? 0)));
  return { x: left, y: top, width: right - left, height: bottom - top, roots };
}

// Where each page version's board sits on its canvas.
export function canvasLayout(manifest, entries, runtime) {
  const byId = new Map(manifest.entries.screens.map((entry) => [entries[entry]?.id, entries[entry]]));
  return resolveCanvases(manifest, entries).map((canvas) => {
    const flows = [];
    for (const id of canvas.screens) {
      const name = pageFlowName(byId.get(id));
      let flow = flows.find((candidate) => candidate.name === name);
      if (!flow) flows.push((flow = { name, pages: [] }));
      flow.pages.push(id);
    }
    const platformOf = (presentation) => presentation.platform ?? presentation.name ?? "";
    const boards = [];
    let y = 0;
    for (const flow of flows) {
      // A listed canvas keeps the order it lists; otherwise flow order.
      const pages = canvas.explicit ? flow.pages : flowOrder(flow.pages, byId, runtime);
      const platforms = [];
      for (const id of pages)
        for (const presentation of byId.get(id).presentations)
          if (!platforms.includes(platformOf(presentation))) platforms.push(platformOf(presentation));
      // Columns line up a page's versions; rows are platforms.
      const boxes = new Map(pages.map((id) => [id, byId.get(id).presentations.map((presentation) => ({ presentation, box: presentationBox(presentation) }))]));
      const columnX = new Map();
      let x = 0;
      for (const id of pages) {
        columnX.set(id, x);
        x += Math.max(0, ...boxes.get(id).map(({ box }) => box.width)) + BOARD_GAP;
      }
      for (const platform of platforms) {
        let rowHeight = 0;
        for (const id of pages)
          for (const { presentation, box } of boxes.get(id)) {
            if (platformOf(presentation) !== platform) continue;
            const left = columnX.get(id);
            boards.push({ screenId: id, presentationId: presentation.id, flow: flow.name, platform, x: left, y, width: box.width, height: box.height, dx: left - box.x, dy: y - box.y });
            rowHeight = Math.max(rowHeight, box.height);
          }
        y += rowHeight + ROW_GAP;
      }
      y += FLOW_GAP - ROW_GAP;
    }
    const { explicit: _explicit, ...rest } = canvas;
    return { ...rest, boards };
  });
}

// The entries with every board moved to its place on its canvas. The App
// draws these and the adapter reads edits against them; stored positions of
// a page's own board do not matter.
export function withCanvasPositions(snapshot) {
  const layout = canvasLayout(snapshot.manifest, snapshot.entries, snapshot.runtime);
  const entries = { ...snapshot.entries };
  for (const entry of snapshot.manifest.entries.screens) {
    const screen = entries[entry];
    let copy;
    for (const [index, presentation] of screen.presentations.entries()) {
      const board = layout.flatMap((canvas) => canvas.boards).find((item) => item.presentationId === presentation.id && item.screenId === screen.id);
      if (!board || (board.dx === 0 && board.dy === 0)) continue;
      copy ??= { ...screen, presentations: [...screen.presentations] };
      const nodes = { ...presentation.nodes };
      for (const root of presentationBox(presentation).roots)
        nodes[root] = { ...nodes[root], x: (nodes[root].x ?? 0) + board.dx, y: (nodes[root].y ?? 0) + board.dy };
      copy.presentations[index] = { ...presentation, nodes };
    }
    if (copy) entries[entry] = copy;
  }
  return { ...snapshot, entries, canvases: layout };
}

// The canvas list with one change, as the manifest stores it: every canvas
// listed, so order and membership are explicit once a person or the CLI
// arranges them.
export function explicitCanvases(manifest, entries) {
  return resolveCanvases(manifest, entries).map(({ explicit, ...canvas }) => structuredClone(canvas));
}

// --- by name, for the CLI ---------------------------------------------------

