import {
  boxMatrix,
  canonicalTreePlacement,
  fail,
  matrixPoint,
  ROOT_PLACEMENT,
  rotationLinear,
} from "@smallpen/core";

import { canonicalNumber, isRecord, normalizeType } from "./compile-common.mjs";
import {
  canonicalParentId,
  nodeDescriptor,
  presentationNodes,
} from "./compile-descriptors.mjs";

// Penpot PATH shapes carry :content as a segment vector
// ({command: "move-to"|"line-to"|"curve-to"|"close-path", params: {...}}) in
// page-absolute coordinates, already turned by the shape's transform. The
// canonical package format stores path geometry as the pathData string LOCAL
// to the node box (packages/local-package/src/render.mjs), so map every point
// through the inverse of the node's absolute matrix.
export function compilePathContent(value, inverse = [1, 0, 0, 1, 0, 0]) {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) {
    fail(
      "invalid_penpot_path",
      "Penpot path content must be a segment array or a pathData string",
      { value },
    );
  }
  let pathData = "";
  for (const segment of value) {
    if (!isRecord(segment)) {
      fail("invalid_penpot_path", "Penpot path segment must be an object", {
        value: segment,
      });
    }
    const command = normalizeType(segment.command);
    const params = isRecord(segment.params) ? segment.params : {};
    const number = (key) => {
      const coordinate = params[key];
      if (typeof coordinate !== "number" || !Number.isFinite(coordinate)) {
        fail(
          "invalid_penpot_path",
          `Penpot path segment ${command} is missing a finite ${key}`,
          { value: segment },
        );
      }
      return coordinate;
    };
    const point = (prefix = "") => {
      const local = matrixPoint(
        inverse,
        number(`${prefix}x`),
        number(`${prefix}y`),
      );
      return `${canonicalNumber(local.x)},${canonicalNumber(local.y)}`;
    };
    if (command === "move-to") {
      pathData += `M${point()}`;
    } else if (command === "line-to") {
      pathData += `L${point()}`;
    } else if (command === "curve-to") {
      pathData += `C${point("c1")},${point("c2")},${point()}`;
    } else if (command === "close-path") {
      pathData += "Z";
    } else {
      fail("invalid_penpot_path", `Penpot path command is unknown: ${String(segment.command)}`, {
        value: segment,
      });
    }
  }
  if (pathData.length === 0) {
    fail("invalid_penpot_path", "Penpot path content is empty", { value });
  }
  return pathData;
}

export const PLACEMENT_ATTRIBUTES = new Set([
  "flip-x",
  "flip-y",
  "height",
  "rotation",
  "selrect",
  "transform",
  "width",
  "x",
  "y",
]);

export function canonicalAbsolutePlacement(snapshot, page, nodeId) {
  return canonicalTreePlacement(presentationNodes(snapshot, page), nodeId);
}

export function finiteRect(value) {
  return isRecord(value) &&
    ["x", "y", "width", "height"].every((key) => Number.isFinite(value[key]))
    ? value
    : undefined;
}

function penpotLinear(transform) {
  if (!isRecord(transform)) return undefined;
  const linear = ["a", "b", "c", "d"].map((key) => transform[key]);
  if (linear.some((value) => !Number.isFinite(value))) return undefined;
  const determinant = linear[0] * linear[3] - linear[1] * linear[2];
  return Math.abs(determinant) < 1e-9 ? undefined : linear;
}

export function isPenpotPath(type) {
  return ["path", "bool"].includes(normalizeType(type));
}

// Penpot's absolute placement once `values` (a whole Penpot object, or the
// merged set operations of a commit) override `baseline`. Penpot moves a path
// by rewriting :content and :selrect only, so a path's box is its selrect.
// The matrix comes from :transform when it is a real matrix; Penpot's
// :rotation and flips are display values that drift from it after mirrored
// rotations, so they only rebuild the matrix when no :transform is sent.
export function penpotPlacement(values, baseline, path = false) {
  const selrect = path ? finiteRect(values.selrect) : undefined;
  const box = (key) =>
    selrect?.[key] ??
    (Number.isFinite(values[key]) ? values[key] : baseline[key]);
  const flip = (key, fallback) =>
    values[key] === undefined ? fallback : values[key] === true;
  const flipX = flip("flip-x", baseline.flipX);
  const flipY = flip("flip-y", baseline.flipY);
  const rotation =
    values.rotation === undefined
      ? baseline.rotation
      : Number.isFinite(values.rotation)
        ? values.rotation
        : 0;
  const turned =
    values.rotation !== undefined ||
    values["flip-x"] !== undefined ||
    values["flip-y"] !== undefined;
  const linear =
    penpotLinear(values.transform) ??
    (turned ? rotationLinear(rotation, flipX, flipY) : baseline.linear);
  const placement = {
    flipX,
    flipY,
    height: box("height"),
    linear,
    rotation: ((rotation % 360) + 360) % 360,
    width: box("width"),
    x: box("x"),
    y: box("y"),
  };
  placement.matrix = boxMatrix(
    placement.x,
    placement.y,
    placement.width,
    placement.height,
    linear,
  );
  return placement;
}

// The flips Penpot itself reports, re-expressed against the parent.
export function penpotRelativeFlips(parent, placement) {
  return {
    flipX: placement.flipX !== parent.flipX,
    flipY: placement.flipY !== parent.flipY,
  };
}

export function penpotGeometryContext(changes) {
  const added = new Map();
  const parents = new Map();
  const values = new Map();
  for (const change of changes) {
    const type = normalizeType(change?.type);
    if (type === "add-obj" && isRecord(change.obj)) {
      const runtimeId = String(change.id ?? change.obj.id);
      parents.set(
        runtimeId,
        String(
          change["parent-id"] ??
            change.parentId ??
            change.obj["parent-id"] ??
            "00000000-0000-0000-0000-000000000000",
        ),
      );
      added.set(runtimeId, change.obj);
    } else if (type === "mod-obj" && Array.isArray(change.operations)) {
      const runtimeId = String(change.id);
      const provided = values.get(runtimeId) ?? {};
      for (const operation of change.operations) {
        const attr = normalizeType(operation?.attr);
        if (
          normalizeType(operation?.type) === "set" &&
          PLACEMENT_ATTRIBUTES.has(attr)
        ) {
          provided[attr] = operation.val;
        }
      }
      if (Object.keys(provided).length > 0) values.set(runtimeId, provided);
    } else if (type === "mov-objects" && Array.isArray(change.shapes)) {
      const parentRuntimeId = String(
        change["parent-id"] ?? change.parentId,
      );
      for (const runtimeId of change.shapes) {
        parents.set(String(runtimeId), parentRuntimeId);
      }
    }
  }
  // Where a commit does not move a layer's parent, the parent's current
  // geometry the frontend sends along still places it (Components page).
  for (const change of changes) {
    const parent = change?.["smallpen-parent"];
    if (isRecord(parent?.geometry) && !values.has(String(parent.id))) {
      values.set(String(parent.id), parent.geometry);
    }
  }
  return { added, parents, values };
}

function runtimeParentId(snapshot, page, runtimeId, geometry) {
  const overridden = geometry.parents.get(String(runtimeId));
  if (overridden !== undefined) return overridden;
  const descriptor = nodeDescriptor(snapshot, runtimeId, page, true);
  const nodes = presentationNodes(snapshot, page);
  const parentId = canonicalParentId(nodes, descriptor.nodeId);
  if (parentId === null) return "00000000-0000-0000-0000-000000000000";
  return snapshot.runtime.nodes?.[page.screenId]?.[page.presentationId]?.[
    parentId
  ];
}

// The placement Penpot holds for a shape once the commit applies: the
// canonical composition, overridden by whatever geometry the commit sends.
export function runtimeAbsolutePlacement(snapshot, page, runtimeId, geometry) {
  if (
    runtimeId === undefined ||
    runtimeId === null ||
    String(runtimeId) === "00000000-0000-0000-0000-000000000000"
  ) {
    return ROOT_PLACEMENT;
  }
  const added = geometry.added.get(String(runtimeId));
  if (added) {
    // A later mod-obj in the same commit moves the new shape again.
    const path = isPenpotPath(added.type);
    const created = penpotPlacement(added, ROOT_PLACEMENT, path);
    const provided = geometry.values.get(String(runtimeId));
    return provided ? penpotPlacement(provided, created, path) : created;
  }
  const descriptor = nodeDescriptor(snapshot, runtimeId, page, true);
  const node = presentationNodes(snapshot, page)?.[descriptor.nodeId];
  const baseline =
    canonicalAbsolutePlacement(snapshot, page, descriptor.nodeId) ??
    ROOT_PLACEMENT;
  const provided = geometry.values.get(String(runtimeId));
  return provided
    ? penpotPlacement(provided, baseline, node?.type === "PATH" || Boolean(node?.["bool-type"]))
    : baseline;
}

export function parentAbsolutePlacement(snapshot, page, runtimeId, geometry) {
  return runtimeAbsolutePlacement(
    snapshot,
    page,
    runtimeParentId(snapshot, page, runtimeId, geometry),
    geometry,
  );
}

// The placement Penpot holds for a node of the projected tree once the
// commit applies: canonical nodes as runtimeAbsolutePlacement sees them,
// derived instance children composed through the projection.
export function projectedAbsolutePlacement(snapshot, page, nodes, nodeId, geometry) {
  const runtimeId =
    snapshot.runtime.nodes?.[page.screenId]?.[page.presentationId]?.[nodeId];
  if (presentationNodes(snapshot, page)?.[nodeId] && runtimeId !== undefined) {
    return runtimeAbsolutePlacement(snapshot, page, runtimeId, geometry);
  }
  const baseline = canonicalTreePlacement(nodes, nodeId) ?? ROOT_PLACEMENT;
  const provided =
    (runtimeId === undefined
      ? undefined
      : geometry.values.get(String(runtimeId))) ??
    sessionGeometry(snapshot, page, nodeId, geometry);
  return provided
    ? penpotPlacement(provided, baseline, nodes[nodeId]?.type === "PATH")
    : baseline;
}

// The children of a copy dropped in this session keep the runtime ids
// Penpot gave them (projectedRuntimeIds), not the ids the projection
// derives, so their geometry arrives under those ids.
function sessionGeometry(snapshot, page, nodeId, geometry) {
  for (const [runtimeId, descriptor] of Object.entries(
    snapshot.runtime.reverseNodes ?? {},
  )) {
    if (
      descriptor.nodeId === nodeId &&
      descriptor.screenId === page.screenId &&
      descriptor.presentationId === page.presentationId &&
      geometry.values.has(runtimeId)
    ) {
      return geometry.values.get(runtimeId);
    }
  }
  return undefined;
}
