import { projectScreen } from "./design-projection.mjs";
import { fail } from "./errors.mjs";
import { ownValue } from "./internal.mjs";

const VIEW_FORMATS = ["structure", "semantic", "wireframe", "screenshot"];
const DESIGN_SELECTOR_FIELDS = new Set(["context", "presentationId", "screenId", "viewFormat"]);

function designSelector(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail("invalid_design_selector", "Design selector must contain an object");
  }
  const fields = Object.keys(value).filter((field) => !DESIGN_SELECTOR_FIELDS.has(field)).sort();
  if (fields.length > 0) {
    fail("unknown_design_selector_field", `Design selector contains unknown fields: ${fields.join(", ")}`, {
      fields, validFields: [...DESIGN_SELECTOR_FIELDS].sort(),
    });
  }
  return value;
}

function screenById(snapshot, screenId) {
  const entry = snapshot.manifest.entries.screens.find((candidate) => snapshot.entries[candidate].id === screenId);
  return entry ? snapshot.entries[entry] : undefined;
}

export function resolveDesignView(product, options = {}) {
  const selector = designSelector(options.selector ?? {});
  const screenId = selector.screenId ?? product.manifest.defaultScreenId;
  if (!screenId) fail("missing_default_screen", "Package has no default Screen", { path: "manifest.json.defaultScreenId" });
  const screen = screenById(product, screenId);
  if (!screen) fail("unknown_screen", `Unknown Screen: ${screenId}`, { path: "screenId" });
  const presentationId = selector.presentationId ?? screen.basePresentationId;
  const presentation = screen.presentations.find(({ id }) => id === presentationId);
  if (!presentation) fail("unknown_presentation", `Unknown Presentation on Screen ${screenId}: ${presentationId}`, { path: "presentationId" });
  const viewFormat = selector.viewFormat ?? "structure";
  if (!VIEW_FORMATS.includes(viewFormat)) fail("unknown_view_format", `Unknown View Format: ${viewFormat}`, { path: "viewFormat" });
  return {
    presentation: structuredClone(presentation),
    screen: structuredClone(screen),
    selection: { context: {}, presentationId, screenId, viewFormat },
  };
}

export function projectDesignView(product, resolved, options = {}) {
  return projectScreen(product, resolved.screen.id, {
    context: resolved.selection.context,
    foundation: options.foundation,
    libraries: options.libraries,
    presentationId: resolved.presentation.id,
  });
}

function multiplyMatrix(a, b) {
  return [
    a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

function semanticNodeMatrix(node) {
  const angle = ((node.rotation ?? 0) * Math.PI) / 180;
  const c = Math.cos(angle), s = Math.sin(angle);
  const hx = node.flipX ? -1 : 1, hy = node.flipY ? -1 : 1;
  const cx = node.width / 2, cy = node.height / 2;
  const t = (x, y) => [1, 0, 0, 1, x, y];
  return multiplyMatrix(t(node.x, node.y), multiplyMatrix(t(cx, cy), multiplyMatrix([c * hx, s * hx, -s * hy, c * hy, 0, 0], t(-cx, -cy))));
}

function semanticBounds(m, node) {
  const pts = [[0, 0], [node.width, 0], [0, node.height], [node.width, node.height]]
    .map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
  const xs = pts.map(([x]) => x), ys = pts.map(([, y]) => y);
  const left = Math.min(...xs), top = Math.min(...ys);
  return { height: Math.max(...ys) - top, width: Math.max(...xs) - left, x: left, y: top };
}

function semanticNode(nodes, nodeId, parentMatrix, ancestors) {
  if (ancestors.has(nodeId)) fail("node_cycle", `Projection cycle includes ${nodeId}`);
  const node = ownValue(nodes, nodeId);
  if (!node) fail("missing_node", `Projected Node is missing: ${nodeId}`);
  const matrix = multiplyMatrix(parentMatrix, semanticNodeMatrix(node));
  const next = new Set(ancestors).add(nodeId);
  return {
    bounds: semanticBounds(matrix, node),
    children: (node.children ?? []).map((childId) => semanticNode(nodes, childId, matrix, next)),
    ...(node.componentRef ? { component: structuredClone(node.componentRef) } : {}),
    constraints: { horizontal: node.horizontalConstraint ?? "MIN", vertical: node.verticalConstraint ?? "MIN" },
    id: node.id,
    name: node.name,
    tokenBindings: structuredClone(node.tokenBindings ?? {}),
    ...(typeof node.text === "string" ? { text: node.text } : {}),
    ...(node.textStyle ? { textStyle: structuredClone(node.textStyle) } : {}),
    type: node.type,
    ...(node.variantSelection ? { variant: structuredClone(node.variantSelection) } : {}),
    visible: node.visible !== false,
  };
}

export function createSemanticTree(product, projection, options = {}) {
  const interactions = projection.presentation?.interactions ?? [];
  return {
    ...(options.foundationRevision ? { foundationRevision: options.foundationRevision } : {}),
    ...(interactions.length > 0 ? { interactions: structuredClone(interactions) } : {}),
    packageId: product.manifest.packageId,
    productRevision: product.revision,
    revision: product.revision,
    root: semanticNode(projection.nodes, projection.rootId, [1, 0, 0, 1, 0, 0], new Set()),
    selection: options.selection ? structuredClone(options.selection) : undefined,
  };
}

const WIREFRAME_COLUMNS = 72;
const WIREFRAME_MIN_ROWS = 18;
const WIREFRAME_MAX_ROWS = 36;

function wireframeNumber(value) {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
}

function wireframeBounds(bounds) {
  return {
    height: Number.isFinite(bounds?.height) ? Math.max(0, bounds.height) : 0,
    width: Number.isFinite(bounds?.width) ? Math.max(0, bounds.width) : 0,
    x: Number.isFinite(bounds?.x) ? bounds.x : 0,
    y: Number.isFinite(bounds?.y) ? bounds.y : 0,
  };
}

function readingOrder(children) {
  const box = (node) => node.bounds ?? { x: 0, y: 0, width: 0, height: 0 };
  const overlap = (a, b) => {
    const l = box(a), r = box(b);
    return Math.min(l.x + l.width, r.x + r.width) - Math.max(l.x, r.x) > 1 &&
      Math.min(l.y + l.height, r.y + r.height) - Math.max(l.y, r.y) > 1;
  };
  if (children.some((c, i) => children.slice(i + 1).some((o) => overlap(c, o)))) return children;
  const rows = [];
  for (const child of [...children].sort((a, b) => box(a).y - box(b).y)) {
    const top = box(child).y, bottom = top + box(child).height;
    const row = rows.find((e) => Math.min(e.bottom, bottom) - Math.max(e.top, top) > 1);
    if (row) { row.items.push(child); row.bottom = Math.max(row.bottom, bottom); }
    else rows.push({ top, bottom, items: [child] });
  }
  return rows.flatMap((row) => row.items.sort((a, b) => box(a).x - box(b).x));
}

export function wireframeLayers(root) {
  const result = [];
  const visit = (node, depth, parentIndex) => {
    const index = result.length + 1;
    result.push({ depth, index, node, parentIndex });
    for (const child of readingOrder(node.children ?? [])) visit(child, depth + 1, index);
  };
  visit(root, 0, undefined);
  const digits = Math.max(2, String(result.length).length);
  return result.map((layer) => ({
    ...layer,
    marker: `${layer.node.visible === false ? "(" : "["}${String(layer.index).padStart(digits, "0")}${layer.node.visible === false ? ")" : "]"}`,
  }));
}

function wireframeCellBounds(bounds, viewport, columns, rows) {
  const clamp = (v, max) => Math.max(0, Math.min(max, Math.round(v)));
  const hx = (v) => clamp(((v - viewport.x) / (viewport.width || 1)) * (columns - 1), columns - 1);
  const hy = (v) => clamp(((v - viewport.y) / (viewport.height || 1)) * (rows - 1), rows - 1);
  const n = wireframeBounds(bounds);
  const l = hx(n.x), r = hx(n.x + n.width), t = hy(n.y), b = hy(n.y + n.height);
  return { bottom: Math.max(t, b), left: Math.min(l, r), right: Math.max(l, r), top: Math.min(t, b) };
}

function drawWireframeBounds(grid, b, hidden) {
  const h = hidden ? "." : "-", v = hidden ? ":" : "|", c = hidden ? "." : "+";
  for (let col = b.left; col <= b.right; col += 1) { grid[b.top][col] = h; grid[b.bottom][col] = h; }
  for (let row = b.top; row <= b.bottom; row += 1) { grid[row][b.left] = v; grid[row][b.right] = v; }
  grid[b.top][b.left] = grid[b.top][b.right] = grid[b.bottom][b.left] = grid[b.bottom][b.right] = c;
}

function placeWireframeMarker(grid, occupied, marker, bounds) {
  const rows = grid.length, columns = grid[0].length;
  const preferredRow = bounds.top;
  const preferredCol = Math.min(Math.max(0, columns - marker.length), bounds.left + (bounds.right - bounds.left >= marker.length + 1 ? 1 : 0));
  const candidates = [];
  for (let row = bounds.top; row <= bounds.bottom; row += 1) {
    for (let col = bounds.left; col <= Math.min(bounds.right - marker.length + 1, columns - marker.length); col += 1) {
      candidates.push({ col, distance: Math.abs(row - preferredRow) + Math.abs(col - preferredCol), row });
    }
  }
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col <= columns - marker.length; col += 1) {
      candidates.push({ col, distance: rows + Math.abs(row - preferredRow) + Math.abs(col - preferredCol), row });
    }
  }
  candidates.sort((a, b) => a.distance - b.distance || a.row - b.row || a.col - b.col);
  const pos = candidates.find(({ col, row }) => {
    for (let i = 0; i < marker.length; i += 1) if (occupied[row][col + i]) return false;
    return true;
  });
  if (!pos) return;
  for (let i = 0; i < marker.length; i += 1) {
    grid[pos.row][pos.col + i] = marker[i];
    occupied[pos.row][pos.col + i] = true;
  }
}

export function asciiWireframe(tree) {
  const viewport = wireframeBounds(tree.root.bounds);
  const layers = wireframeLayers(tree.root);
  const aspect = viewport.width > 0 && viewport.height > 0 ? viewport.width / viewport.height : 1;
  const rows = Math.max(WIREFRAME_MIN_ROWS, Math.min(WIREFRAME_MAX_ROWS, Math.round(WIREFRAME_COLUMNS / aspect / 2)));
  const grid = Array.from({ length: rows }, () => Array.from({ length: WIREFRAME_COLUMNS }, () => " "));
  const occupied = grid.map((row) => row.map(() => false));
  const cellBounds = new Map();
  for (const layer of layers) {
    const bounds = wireframeCellBounds(layer.node.bounds, viewport, WIREFRAME_COLUMNS, rows);
    cellBounds.set(layer.index, bounds);
    drawWireframeBounds(grid, bounds, layer.node.visible === false);
  }
  for (const layer of layers) placeWireframeMarker(grid, occupied, layer.marker, cellBounds.get(layer.index));
  const canvas = grid.map((row) => row.join("")).join("\n");
  const layerIndex = layers
    .map((l) => `${"  ".repeat(l.depth)}${l.marker} ${l.node.visible === false ? "HIDDEN " : ""}${l.node.type} ${JSON.stringify(l.node.name)}`)
    .join("\n");
  return [
    "ASCII WIREFRAME",
    `viewport: ${wireframeNumber(viewport.width)}x${wireframeNumber(viewport.height)} @ ${wireframeNumber(viewport.x)},${wireframeNumber(viewport.y)} | canvas: ${WIREFRAME_COLUMNS}x${rows} chars`,
    "markers: [NN]=visible (NN)=hidden; geometry is approximate; view --as text lists exact sizes",
    "CANVAS",
    canvas,
    "LAYER KEY (reading order; indentation shows containment)",
    layerIndex,
    "",
  ].join("\n");
}

export function readDesignView(product, options = {}) {
  const resolved = resolveDesignView(product, options);
  const projection = projectDesignView(product, resolved, options);
  const semantic = createSemanticTree(product, projection, {
    foundationRevision: options.foundation?.revision,
    selection: resolved.selection,
  });
  const formats = {
    screenshot: { projection, status: "render_required" },
    semantic,
    structure: projection,
    wireframe: asciiWireframe(semantic),
  };
  return {
    format: resolved.selection.viewFormat,
    ...(options.foundation ? { foundationRevision: options.foundation.revision } : {}),
    productRevision: product.revision,
    revision: product.revision,
    result: formats[resolved.selection.viewFormat],
    selection: resolved.selection,
  };
}
