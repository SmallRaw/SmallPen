import { fail } from "./errors.mjs";

// Canonical node geometry is parent-relative: a node's x/y, rotation and
// flips apply inside its parent's FULL transform, the matrix local-package
// render.mjs `nodeTransform` builds and composes down the tree. Penpot shapes
// are page-absolute: a selrect (x/y/width/height) turned by a linear
// :transform about its center, with :rotation/:flip-x/:flip-y as page-level
// values. A "placement" is that absolute geometry plus its matrix; the
// frontend projection (projection.cljs `absolute-origins`) composes the same
// chain in the other direction. Matrices are [a, b, c, d, e, f]:
// x' = a*x + c*y + e, y' = b*x + d*y + f.
const QUARTER_TURNS = new Map([
  [0, [1, 0]],
  [90, [0, 1]],
  [180, [-1, 0]],
  [270, [0, -1]],
]);

export const ROOT_PLACEMENT = Object.freeze({
  flipX: false,
  flipY: false,
  height: 0,
  linear: [1, 0, 0, 1],
  matrix: [1, 0, 0, 1, 0, 0],
  rotation: 0,
  width: 0,
  x: 0,
  y: 0,
});

function canonicalNumber(value) {
  const rounded = Number(value.toFixed(9));
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function multiplyMatrix(left, right) {
  return [
    left[0] * right[0] + left[2] * right[1],
    left[1] * right[0] + left[3] * right[1],
    left[0] * right[2] + left[2] * right[3],
    left[1] * right[2] + left[3] * right[3],
    left[0] * right[4] + left[2] * right[5] + left[4],
    left[1] * right[4] + left[3] * right[5] + left[5],
  ];
}

export function invertMatrix(matrix) {
  const determinant = matrix[0] * matrix[3] - matrix[1] * matrix[2];
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) {
    fail("invalid_node_transform", "Node transform cannot be inverted", {
      matrix,
    });
  }
  return [
    matrix[3] / determinant,
    -matrix[1] / determinant,
    -matrix[2] / determinant,
    matrix[0] / determinant,
    (matrix[2] * matrix[5] - matrix[3] * matrix[4]) / determinant,
    (matrix[1] * matrix[4] - matrix[0] * matrix[5]) / determinant,
  ];
}

export function matrixPoint(matrix, x, y) {
  return {
    x: matrix[0] * x + matrix[2] * y + matrix[4],
    y: matrix[1] * x + matrix[3] * y + matrix[5],
  };
}

export function translationOnly(matrix) {
  return (
    matrix[0] === 1 && matrix[1] === 0 && matrix[2] === 0 && matrix[3] === 1
  );
}

export function normalizedRotation(value) {
  const rotation = canonicalNumber((((value % 360) + 360) % 360));
  return rotation === 360 ? 0 : rotation;
}

// R(rotation)·diag(flipX ? -1 : 1, flipY ? -1 : 1), exact on quarter turns.
export function rotationLinear(rotation, flipX, flipY) {
  const turn = ((rotation % 360) + 360) % 360;
  const angle = (turn * Math.PI) / 180;
  const [cos, sin] = QUARTER_TURNS.get(turn) ?? [
    Math.cos(angle),
    Math.sin(angle),
  ];
  const horizontal = flipX ? -1 : 1;
  const vertical = flipY ? -1 : 1;
  return [cos * horizontal, sin * horizontal, -sin * vertical, cos * vertical];
}

// A width x height box at (x, y) turned by `linear` about its center: the
// canonical nodeTransform and Penpot's selrect + :transform alike.
export function boxMatrix(x, y, width, height, linear) {
  if (translationOnly(linear)) return [1, 0, 0, 1, x, y];
  const halfWidth = width / 2;
  const halfHeight = height / 2;
  return multiplyMatrix(
    [1, 0, 0, 1, x + halfWidth, y + halfHeight],
    multiplyMatrix([...linear, 0, 0], [1, 0, 0, 1, -halfWidth, -halfHeight]),
  );
}

export function canonicalNodeMatrix(node) {
  return boxMatrix(
    node.x ?? 0,
    node.y ?? 0,
    node.width ?? 0,
    node.height ?? 0,
    rotationLinear(node.rotation ?? 0, node.flipX === true, node.flipY === true),
  );
}

export function placementFromMatrix(matrix, width, height, rotation, flipX, flipY) {
  let { 4: x, 5: y } = matrix;
  if (!translationOnly(matrix)) {
    const center = matrixPoint(matrix, width / 2, height / 2);
    x = center.x - width / 2;
    y = center.y - height / 2;
  }
  return {
    flipX,
    flipY,
    height,
    linear: matrix.slice(0, 4),
    matrix,
    rotation: ((rotation % 360) + 360) % 360,
    width,
    x,
    y,
  };
}

// Compose a canonical node into its parent's absolute placement. A mirrored
// parent turns its children the other way: diag(-1, 1)·R(t) = R(-t)·diag(-1, 1).
export function childPlacement(parent, node) {
  const rotation = node.rotation ?? 0;
  return placementFromMatrix(
    multiplyMatrix(parent.matrix, canonicalNodeMatrix(node)),
    node.width ?? 0,
    node.height ?? 0,
    parent.flipX !== parent.flipY
      ? parent.rotation - rotation
      : parent.rotation + rotation,
    parent.flipX !== (node.flipX === true),
    parent.flipY !== (node.flipY === true),
  );
}

export function canonicalParentIndex(nodes) {
  const parents = new Map();
  for (const node of Object.values(nodes ?? {})) {
    for (const childId of node.children ?? []) parents.set(childId, node.id);
  }
  return parents;
}

// The absolute placement of a canonical node: its ancestors' transforms
// composed from the root down.
export function canonicalTreePlacement(nodes, nodeId, origin = ROOT_PLACEMENT) {
  if (!nodes?.[nodeId]) return null;
  const parents = canonicalParentIndex(nodes);
  const chain = [];
  const visited = new Set();
  for (
    let currentId = nodeId;
    currentId !== undefined;
    currentId = parents.get(currentId)
  ) {
    if (visited.has(currentId)) {
      fail(
        "node_cycle",
        `Canonical node hierarchy contains a cycle: ${currentId}`,
      );
    }
    visited.add(currentId);
    const node = nodes[currentId];
    if (!node) return null;
    chain.unshift(node);
  }
  return chain.reduce(childPlacement, origin);
}

// Express an absolute placement in its parent's frame: the canonical x/y,
// rotation and flips that compose back to it. A mirror is either flip plus
// some turn, so `preferred` flip pairs win when they fit the determinant.
export function relativePlacement(parent, placement, preferred = []) {
  const local = multiplyMatrix(invertMatrix(parent.matrix), placement.matrix);
  const { height, width } = placement;
  let { 4: x, 5: y } = local;
  if (!translationOnly(local)) {
    const center = matrixPoint(local, width / 2, height / 2);
    x = center.x - width / 2;
    y = center.y - height / 2;
  }
  const mirrored = local[0] * local[3] - local[1] * local[2] < 0;
  const flips = [...preferred, { flipX: mirrored, flipY: false }].find(
    (candidate) => (candidate.flipX !== candidate.flipY) === mirrored,
  );
  // linear = R(t)·diag(sx, sy), so the first column of R(t) is sx·(a, b).
  const horizontal = flips.flipX ? -1 : 1;
  return {
    flipX: flips.flipX,
    flipY: flips.flipY,
    rotation: normalizedRotation(
      (Math.atan2(local[1] * horizontal, local[0] * horizontal) * 180) /
        Math.PI,
    ),
    x: canonicalNumber(x),
    y: canonicalNumber(y),
  };
}

// The matrix that maps a node's local geometry (canonical pathData) to the
// page once `relative` is stored on it.
export function relativeNodeMatrix(parent, relative, width, height) {
  return multiplyMatrix(
    parent.matrix,
    canonicalNodeMatrix({ ...relative, height, width }),
  );
}
