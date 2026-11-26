import assert from "node:assert/strict";
import test from "node:test";

import {
  boxMatrix,
  canonicalNodeMatrix,
  canonicalTreePlacement,
  childPlacement,
  invertMatrix,
  matrixPoint,
  multiplyMatrix,
  normalizedRotation,
  placementFromMatrix,
  relativeNodeMatrix,
  relativePlacement,
  ROOT_PLACEMENT,
  rotationLinear,
  translationOnly,
} from "@smallpen/core";

const IDENTITY = [1, 0, 0, 1, 0, 0];

function assertMatrixClose(actual, expected) {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, index) => {
    assert.ok(
      Math.abs(value - expected[index]) < 1e-9,
      `matrix[${index}] ${value} != ${expected[index]}`,
    );
  });
}

test("the identity leaves matrices and points unchanged", () => {
  const matrix = [2, 1, -1, 3, 5, 7];
  assert.deepEqual(multiplyMatrix(IDENTITY, matrix), matrix);
  assert.deepEqual(multiplyMatrix(matrix, IDENTITY), matrix);
  assertMatrixClose(invertMatrix(IDENTITY), IDENTITY);
  assert.deepEqual(matrixPoint(IDENTITY, 3, 4), { x: 3, y: 4 });
  assert.equal(translationOnly(IDENTITY), true);
  assert.equal(translationOnly(matrix), false);
  assert.deepEqual(
    canonicalNodeMatrix({ height: 30, width: 40, x: 10, y: 20 }),
    [1, 0, 0, 1, 10, 20],
  );
  assert.deepEqual(boxMatrix(10, 20, 40, 30, [1, 0, 0, 1]), [1, 0, 0, 1, 10, 20]);
});

test("a matrix composed with its inverse is the identity", () => {
  const matrix = canonicalNodeMatrix({
    flipX: true,
    height: 20,
    rotation: 30,
    width: 40,
    x: 5,
    y: 7,
  });
  assertMatrixClose(multiplyMatrix(invertMatrix(matrix), matrix), IDENTITY);
  assertMatrixClose(multiplyMatrix(matrix, invertMatrix(matrix)), IDENTITY);
  const point = matrixPoint(matrix, 12, -3);
  const back = matrixPoint(invertMatrix(matrix), point.x, point.y);
  assert.ok(Math.abs(back.x - 12) < 1e-9 && Math.abs(back.y + 3) < 1e-9);
  assert.throws(() => invertMatrix([1, 2, 2, 4, 0, 0]), {
    code: "invalid_node_transform",
  });
});

test("quarter turns are exact and rotations normalize into [0, 360)", () => {
  assert.deepEqual(rotationLinear(90, false, false), [0, 1, -1, 0]);
  assert.deepEqual(rotationLinear(-90, false, false), [0, -1, 1, 0]);
  assert.deepEqual(rotationLinear(180, true, false), [1, -0, -0, -1]);
  assert.equal(normalizedRotation(-90), 270);
  assert.equal(normalizedRotation(720), 0);
  assert.equal(normalizedRotation(359.9999999999), 0);
});

test("a turned node places its box about its center", () => {
  const node = { height: 20, rotation: 90, width: 40, x: 0, y: 0 };
  const placement = childPlacement(ROOT_PLACEMENT, node);
  assert.deepEqual(placement.matrix, [0, 1, -1, 0, 30, -10]);
  assert.deepEqual(
    { rotation: placement.rotation, x: placement.x, y: placement.y },
    { rotation: 90, x: 0, y: 0 },
  );
  assert.deepEqual(
    placementFromMatrix(placement.matrix, 40, 20, -270, false, false),
    { ...placement, rotation: 90 },
  );
});

test("a mirrored parent turns its children the other way", () => {
  const parent = childPlacement(ROOT_PLACEMENT, {
    flipX: true,
    height: 100,
    width: 100,
    x: 0,
    y: 0,
  });
  const child = childPlacement(parent, {
    height: 10,
    rotation: 30,
    width: 10,
    x: 0,
    y: 0,
  });
  assert.equal(child.rotation, 330);
  assert.equal(child.flipX, true);
  assert.equal(child.flipY, false);
});

test("parent-relative placement inverts the composed tree placement", () => {
  const nodes = {
    node_board: {
      children: ["node_child"],
      height: 100,
      id: "node_board",
      rotation: 90,
      width: 200,
      x: 100,
      y: 100,
    },
    node_child: {
      children: [],
      flipX: true,
      height: 30,
      id: "node_child",
      rotation: 30,
      width: 40,
      x: 10,
      y: 20,
    },
  };
  const board = canonicalTreePlacement(nodes, "node_board");
  const child = canonicalTreePlacement(nodes, "node_child");
  assert.deepEqual(relativePlacement(board, child), {
    flipX: true,
    flipY: false,
    rotation: 30,
    x: 10,
    y: 20,
  });
  assert.deepEqual(relativePlacement(board, child, [{ flipX: false, flipY: true }]), {
    flipX: false,
    flipY: true,
    rotation: 210,
    x: 10,
    y: 20,
  });
  assertMatrixClose(
    relativeNodeMatrix(board, relativePlacement(board, child), 40, 30),
    child.matrix,
  );
  assert.deepEqual(relativePlacement(ROOT_PLACEMENT, board), {
    flipX: false,
    flipY: false,
    rotation: 90,
    x: 100,
    y: 100,
  });
});

test("tree placement rejects cycles and unknown nodes", () => {
  assert.equal(canonicalTreePlacement({}, "node_missing"), null);
  assert.throws(
    () =>
      canonicalTreePlacement(
        {
          node_a: { children: ["node_b"], id: "node_a" },
          node_b: { children: ["node_a"], id: "node_b" },
        },
        "node_a",
      ),
    { code: "node_cycle" },
  );
});
