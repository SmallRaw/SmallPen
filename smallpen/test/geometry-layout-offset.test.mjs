// The generated Components page draws variant trees shifted by a layout offset
// (projection.cljs `shift-origins`). Penpot reports the shape's page-absolute
// geometry, so edits there convert back to the variant only once that offset
// is removed.
import assert from "node:assert/strict";
import test from "node:test";

import {
  loadPackageFromValues,
  prepareOperationBatch,
} from "@smallpen/core";
import { compilePenpotChanges } from "@smallpen/penpot-adapter";
import { buildEditorPackageValues } from "./fixtures/design-system-editor-fixture.mjs";

const OFFSET = { x: 500, y: 300 };

async function boxVariantSnapshot() {
  const values = buildEditorPackageValues();
  const path = values.get("manifest.json").entries.components[0];
  const button = values.get(path).componentSets.find((item) => item.id === "cmp_canvas_button");
  const variant = button.variants[0];
  variant.nodes.node_box = {
    children: [],
    fills: [{ color: "#ff0000", type: "solid" }],
    height: 30,
    id: "node_box",
    name: "Box",
    type: "RECTANGLE",
    width: 40,
    x: 10,
    y: 40,
  };
  variant.nodes[variant.rootId].children.push("node_box");
  return {
    componentId: button.id,
    entryPath: path,
    snapshot: await loadPackageFromValues("memory://layout-offset.smallpen", values),
    variantId: variant.id,
  };
}

function variantBoxEdit(snapshot, componentId, variantId, offset) {
  // Drag the child 10px right and down on the shifted Components page copy.
  const x = 20 + OFFSET.x;
  const y = 50 + OFFSET.y;
  return {
    id: snapshot.runtime.componentNodes[componentId][variantId].node_box,
    operations: [
      { attr: "x", type: "set", val: x },
      { attr: "y", type: "set", val: y },
      { attr: "width", type: "set", val: 50 },
      { attr: "height", type: "set", val: 40 },
    ],
    "page-id": snapshot.runtime.componentsPage,
    ...(offset === undefined ? {} : { "smallpen-layout-offset": offset }),
    type: "mod-obj",
  };
}

test("a Components page geometry edit with its layout offset maps back to the variant node", async () => {
  const { componentId, entryPath, snapshot, variantId } = await boxVariantSnapshot();
  const batch = compilePenpotChanges(snapshot, {
    changes: [variantBoxEdit(snapshot, componentId, variantId, OFFSET)],
    commitId: "components-box",
  });
  const { snapshot: after } = await prepareOperationBatch(snapshot, batch);
  const box = after.entries[entryPath].componentSets
    .find((item) => item.id === componentId).variants
    .find((item) => item.id === variantId).nodes.node_box;
  assert.equal(box.x, 20);
  assert.equal(box.y, 50);
  assert.equal(box.width, 50);
  assert.equal(box.height, 40);
});

test("a malformed layout offset is rejected", async () => {
  const { componentId, snapshot, variantId } = await boxVariantSnapshot();
  for (const offset of [{ x: 1 }, { x: "1", y: 2 }, 5]) {
    assert.throws(
      () =>
        compilePenpotChanges(snapshot, {
          changes: [variantBoxEdit(snapshot, componentId, variantId, offset)],
          commitId: "components-box-bad-offset",
        }),
      (error) => error?.code === "invalid_penpot_change",
    );
  }
});
