// Lookups and wording shared by outlines, specifications and checks.

// The Product, then its Foundation and libraries: every package a design
// can draw from.
export function packageOwners({ product, foundation, libraries }) {
  return [product, foundation, ...(libraries ?? [])].filter(Boolean);
}

export function screensOf(snapshot) {
  return snapshot.manifest.entries.screens.map((entry) => snapshot.entries[entry]);
}

export function screenById(snapshot, screenId) {
  return screensOf(snapshot).find((screen) => screen?.id === screenId);
}

export function isInstance(raw) {
  return raw?.type === "INSTANCE" || Boolean(raw?.instance);
}

// The component a projected copy places, or undefined for other elements.
export function instanceReference(node, projection) {
  const raw = projection.nodes[node.id];
  return isInstance(raw) ? (node.component ?? raw.instance?.component) : undefined;
}

// Children in reading order, as the file writes them: a flex row or column
// stores its first child last, and so does a grid unless grid is false.
export function readingOrder(raw, children, { grid = true } = {}) {
  const forward =
    (raw?.layout === "flex" && !String(raw["layout-flex-dir"] ?? "row").endsWith("reverse")) ||
    (grid && raw?.layout === "grid");
  return forward ? [...children].reverse() : children;
}

// " 60%" after a paint, or nothing when it is opaque.
export function alphaText(opacity) {
  return opacity !== undefined && opacity !== 1 ? ` ${Math.round(opacity * 100)}%` : "";
}

// "Property: value" for each property the selection sets, in property order.
export function selectionPairs(set, selection) {
  return (set?.axes ?? [])
    .filter((axis) => selection?.[axis.id] !== undefined)
    .map((axis) => `${axis.name}: ${selection[axis.id]}`);
}
