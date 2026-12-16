import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  canonicalJSON,
  listEffectiveTokens,
  listPackageEntries,
  loadPackageFromValues,
  prepareOperationBatch,
} from "@smallpen/core";
import { readModelEntry } from "./helpers/named.mjs";

const here = dirname(fileURLToPath(import.meta.url));

async function fixtureValues(name = "roundtrip.smallpen") {
  const root = join(here, "fixtures", "model", String(name).replace(/\.smallpen$/, ""));
  const manifest = await readModelEntry(root, "manifest.json");
  const values = new Map([["manifest.json", manifest]]);
  for (const entry of listPackageEntries(manifest).entries) {
    values.set(entry, JSON.parse(await readFile(join(root, entry), "utf8")));
  }
  return values;
}

const load = (values) => loadPackageFromValues("memory://hardening.smallpen", values);

function apply(snapshot, operations, batchId = "b") {
  return prepareOperationBatch(snapshot, {
    baseRevision: snapshot.revision,
    batchId,
    operations,
  });
}

function presentationOf(values, entry = "screens/roundtrip.json") {
  return values.get(entry).presentations[0];
}

function withTokens(values, tokens) {
  const entry = values.get("manifest.json").entries.tokens[0] ?? "tokens/tokens.json";
  if (!values.get("manifest.json").entries.tokens.includes(entry)) {
    values.get("manifest.json").entries.tokens.push(entry);
  }
  const library = values.get(entry) ?? {
    activeSetIds: ["tset_extra"],
    activeThemeIds: [],
    id: "tlib_extra",
    sets: [],
    themes: [],
  };
  library.sets.push({ description: "", id: "tset_extra", name: "extra", tokens });
  if (!library.activeSetIds.includes("tset_extra")) library.activeSetIds.push("tset_extra");
  values.set(entry, library);
  return values;
}

function assertPrototypeClean() {
  for (const key of ["children", "name", "polluted", "tokenBindings", "x"]) {
    assert.equal(Object.hasOwn(Object.prototype, key), false, key);
  }
}

const rejectsWith = (promise, code) =>
  assert.rejects(promise, (error) => {
    assert.equal(error?.code, code, error?.message);
    return true;
  });

test("the revision does not depend on the host locale", async () => {
  const values = await fixtureValues();
  const presentation = presentationOf(values);
  for (const id of ["node_aa", "node_ab", "node_B"]) {
    presentation.nodes.node_canvas.children.push(id);
    presentation.nodes[id] = {
      children: [],
      height: 1,
      id,
      name: id,
      type: "RECTANGLE",
      width: 1,
      x: 0,
      y: 0,
    };
  }
  const expected = (await load(structuredClone(values))).revision;
  // Danish collation sorts "aa" after "ab"; Core must not follow it.
  const original = String.prototype.localeCompare;
  const danish = new Intl.Collator("da");
  String.prototype.localeCompare = function localeCompare(other) {
    return danish.compare(String(this), String(other));
  };
  try {
    assert.equal((await load(structuredClone(values))).revision, expected);
    assert.deepEqual(
      Object.keys(JSON.parse(canonicalJSON({ a: 1, aa: 2, ab: 3, B: 4 }))),
      ["B", "a", "aa", "ab"],
    );
  } finally {
    String.prototype.localeCompare = original;
  }
});

test("the loader never resolves node ids through Object.prototype", async () => {
  const rootProto = await fixtureValues();
  presentationOf(rootProto).rootId = "__proto__";
  await rejectsWith(load(rootProto), "missing_root_node");

  const childProto = await fixtureValues();
  presentationOf(childProto).nodes.node_rectangle.children = ["constructor"];
  await rejectsWith(load(childProto), "missing_child_node");

  const visibility = await fixtureValues();
  presentationOf(visibility).interactions = [
    {
      action: { nodeId: "constructor", type: "set-visibility", visible: true },
      id: "int_a",
      name: "a",
      sourceNodeId: "node_canvas",
      trigger: "activate",
    },
  ];
  await rejectsWith(load(visibility), "invalid_interaction_action");

  const counterpart = await fixtureValues();
  counterpart.get("screens/roundtrip.json").counterparts = [
    {
      from: { nodeId: "constructor", presentationId: "pres_desktop" },
      id: "counterpart_a",
      to: { nodeId: "node_canvas", presentationId: "pres_desktop" },
    },
  ];
  await rejectsWith(load(counterpart), "missing_counterpart_endpoint");
});

test("operations with prototype ids fail without touching Object.prototype", async () => {
  const values = withTokens(await fixtureValues(), [
    { description: "", id: "tok_brand", name: "color.brand", type: "color", value: "#ffffff" },
  ]);
  const snapshot = await load(values);
  const cases = [
    [
      {
        changes: { name: "polluted" },
        nodeId: "__proto__",
        presentationId: "pres_desktop",
        screenId: "scr_roundtrip",
        type: "update-presentation-node",
      },
      "missing_node",
    ],
    [
      {
        index: 0,
        node: {
          height: 1,
          id: "node_new",
          name: "n",
          type: "RECTANGLE",
          width: 1,
          x: 0,
          y: 0,
        },
        parentId: "__proto__",
        presentationId: "pres_desktop",
        screenId: "scr_roundtrip",
        type: "add-presentation-node",
      },
      "missing_parent_node",
    ],
    [
      {
        nodeIds: ["node_rectangle"],
        parentId: "constructor",
        presentationId: "pres_desktop",
        screenId: "scr_roundtrip",
        type: "move-presentation-nodes",
      },
      "missing_parent_node",
    ],
    [
      { tokenId: "__proto__", type: "set-token-value", value: "#000000" },
      "missing_token",
    ],
    [
      {
        action: "retarget-reference",
        referencePath: "screens/roundtrip.json.__proto__.polluted",
        replacement: { assetId: "tok_brand", packageId: "pkg_roundtrip" },
        type: "repair-reference",
      },
      "unsupported_repair_path",
    ],
    [
      {
        changes: {
          tokenBindings: JSON.parse(
            '{"__proto__": {"assetId": "tok_brand", "packageId": "pkg_roundtrip"}}',
          ),
        },
        nodeId: "node_rectangle",
        presentationId: "pres_desktop",
        screenId: "scr_roundtrip",
        type: "update-presentation-node",
      },
      "unsupported_token_binding",
    ],
    [
      {
        changes: {
          tokenBindings: {
            fill: { assetId: "tok_brand", packageId: "pkg_roundtrip" },
          },
        },
        nodeId: "toString",
        presentationId: "pres_desktop",
        screenId: "scr_roundtrip",
        type: "update-presentation-node",
      },
      "missing_node",
    ],
  ];
  for (const [operation, code] of cases) {
    await rejectsWith(apply(snapshot, [operation]), code);
    assertPrototypeClean();
  }
  assert.equal(typeof Object.prototype.toString, "function");
  assert.equal({}.toString(), "[object Object]");

  const design = await load(await fixtureValues("design-system.smallpen"));
  await rejectsWith(
    apply(design, [
      {
        changes: JSON.parse('{"__proto__": {"polluted": true}}'),
        componentId: "cmp_card_set",
        nodeId: "node_card_idle_label",
        type: "update-component-node",
        variantId: "var_card_idle",
      },
    ]),
    "unsupported_node_change",
  );
  await rejectsWith(
    apply(design, [
      {
        changes: {},
        componentId: "cmp_card_set",
        nodeId: "constructor",
        type: "update-component-node",
        variantId: "var_card_idle",
      },
    ]),
    "missing_node",
  );
  assertPrototypeClean();
});

test("reserved names are rejected in entries", async () => {
  for (const entry of [
    "__proto__",
    "screens/constructor/a.json",
    "C:screen.json",
    "screens/x.json:ads",
    "screens/CON",
    "screens/nul.json",
    "screens/a.json.",
    "screens/a?.json",
  ]) {
    const values = await fixtureValues();
    values.get("manifest.json").entries.screens.push(entry);
    values.set(entry, { ...values.get("screens/roundtrip.json"), id: "scr_extra" });
    await rejectsWith(load(values), "invalid_entry_path");
  }
  const collision = await fixtureValues();
  collision
    .get("manifest.json")
    .entries.screens.push("screens/A.json", "screens/a.json");
  for (const [entry, id] of [["screens/A.json", "scr_upper"], ["screens/a.json", "scr_lower"]]) {
    collision.set(entry, { ...collision.get("screens/roundtrip.json"), id });
  }
  await rejectsWith(load(collision), "entry_case_collision");
});

// Every Operation type, applied and then undone with its inverse batch, must
// return the package to its original revision.
test("every operation's inverse batch restores the original revision", async () => {
  const roundtrip = async () =>
    withTokens(await fixtureValues(), [
      { description: "", id: "tok_brand", name: "color.brand", type: "color", value: "#7c3aed" },
    ]);
  const design = () => fixtureValues("design-system.smallpen");
  const twoScreens = async () => {
    const values = await roundtrip();
    values.get("manifest.json").entries.screens.push("screens/second.json");
    values.set("screens/second.json", secondScreen(values));
    return values;
  };
  const product = async () => {
    const values = await fixtureValues();
    Object.assign(values.get("manifest.json"), {
      dependencies: [{ packageId: "pkg_base", path: "base" }],
      role: "product",
    });
    return values;
  };
  // A second Component Set: the fixture's set with every id renamed.
  const extraSet = (values) =>
    JSON.parse(
      JSON.stringify(
        values.get("components/components.json").componentSets[0],
      ).replaceAll("card", "extra").replaceAll("Card", "Extra"),
    );
  const node = (id) => ({
    children: [],
    height: 10,
    id,
    name: id,
    type: "RECTANGLE",
    width: 10,
    x: 1,
    y: 2,
  });
  const at = { presentationId: "pres_desktop", screenId: "scr_roundtrip" };
  const binding = { assetId: "tok_brand", packageId: "pkg_roundtrip" };
  const secondScreen = (values) => {
    const screen = structuredClone(values.get("screens/roundtrip.json"));
    screen.id = "scr_second";
    screen.name = "Second";
    return screen;
  };
  const secondPresentation = (values) => ({
    ...structuredClone(presentationOf(values)),
    id: "pres_mobile",
    name: "Mobile",
  });
  const cases = [
    ["update-presentation-node", roundtrip, () => [], () => [
      { ...at, changes: { opacity: 0.5, visible: null }, nodeId: "node_rectangle", type: "update-presentation-node" },
    ]],
    ["update-presentation-node (token binding)", roundtrip, () => [], () => [
      { ...at, changes: { tokenBindings: { fill: binding } }, nodeId: "node_rectangle", type: "update-presentation-node" },
    ]],
    ["add-presentation-node", roundtrip, () => [], () => [
      { ...at, index: 0, node: node("node_new"), parentId: "node_canvas", type: "add-presentation-node" },
    ]],
    ["delete-presentation-node", roundtrip, () => [
      { ...at, index: 1, node: node("node_child"), parentId: "node_canvas", type: "add-presentation-node" },
      { ...at, node: node("node_grandchild"), parentId: "node_child", type: "add-presentation-node" },
    ], () => [
      { ...at, nodeId: "node_child", type: "delete-presentation-node" },
    ]],
    ["move-presentation-nodes", roundtrip, () => [], () => [
      { ...at, nodeIds: ["node_rectangle"], parentId: null, type: "move-presentation-nodes" },
    ]],
    ["reorder-presentation-children", roundtrip, () => [
      { ...at, node: node("node_second"), parentId: "node_canvas", type: "add-presentation-node" },
    ], () => [
      { ...at, childIds: ["node_second", "node_rectangle"], parentId: "node_canvas", type: "reorder-presentation-children" },
    ]],
    ["add-presentation", roundtrip, () => [], (values) => [
      { basePresentationId: "pres_mobile", presentation: secondPresentation(values), screenId: "scr_roundtrip", type: "add-presentation" },
    ]],
    ["delete-presentation", roundtrip, (values) => [
      { basePresentationId: "pres_mobile", presentation: secondPresentation(values), screenId: "scr_roundtrip", type: "add-presentation" },
    ], () => [
      { presentationId: "pres_mobile", screenId: "scr_roundtrip", type: "delete-presentation" },
    ]],
    ["move-presentation", roundtrip, (values) => [
      { presentation: secondPresentation(values), screenId: "scr_roundtrip", type: "add-presentation" },
    ], () => [
      { index: 0, presentationId: "pres_mobile", screenId: "scr_roundtrip", type: "move-presentation" },
    ]],
    ["update-presentation", roundtrip, () => [], () => [
      { ...at, changes: { background: "#000000", name: "Wide" }, type: "update-presentation" },
    ]],
    ["delete-screen", twoScreens, () => [], () => [
      { screenId: "scr_roundtrip", type: "delete-screen" },
    ]],
    ["set-default-screen", twoScreens, () => [], () => [
      { screenId: "scr_second", type: "set-default-screen" },
    ]],
    ["set-token-value", roundtrip, () => [], () => [
      { tokenId: "tok_brand", type: "set-token-value", value: "#000000" },
    ]],
    ["replace-token-library", roundtrip, () => [], (values) => {
      const library = structuredClone(values.get("tokens/tokens.json"));
      library.sets[0].tokens.push({ description: "", id: "tok_new", name: "new", type: "sizing", value: 4 });
      return [{ library, type: "replace-token-library" }];
    }],
    ["replace-token-library (remove)", roundtrip, () => [], () => [
      { library: null, type: "replace-token-library" },
    ]],
    ["replace-asset-library", roundtrip, () => [], (values) => {
      const library = structuredClone(values.get("assets/assets.json"));
      library.colors.push({ id: "color_new", name: "New", paint: { color: "#000000", type: "solid" }, path: "" });
      return [{ library, type: "replace-asset-library" }];
    }],
    ["restore-canonical-entry", roundtrip, () => [], (values) => [
      { entry: "screens/restored.json", kind: "screens", type: "restore-canonical-entry", value: secondScreen(values) },
    ]],
    ["repair-reference", roundtrip, () => [], () => [
      { action: "remove-dependent-usage", referencePath: "screens/roundtrip.json.presentations[0].nodes.node_rectangle", type: "repair-reference" },
    ]],
    ["update-component-node", design, () => [], () => [
      { changes: { name: "Caption" }, componentId: "cmp_card_set", nodeId: "node_card_idle_label", type: "update-component-node", unset: ["fills"], variantId: "var_card_idle" },
    ]],
    ["put-component-set", design, () => [], (values) => {
      const componentSet = structuredClone(values.get("components/components.json").componentSets[0]);
      componentSet.name = "Card (edited)";
      return [{ componentSet, type: "put-component-set" }];
    }],
    ["select-instance-variant", design, () => [], () => [
      { nodeId: "node_card_instance_idle", screenId: "scr_design_system", selection: { axis_state: "pressed" }, type: "select-instance-variant" },
    ]],
    ["set-active-token-themes", design, () => [], () => [
      { themePaths: ["color/Dark", "radius/md"], type: "set-active-token-themes" },
    ]],
    ["delete-component-set", design, (values) => [
      { componentSet: extraSet(values), type: "put-component-set" },
    ], () => [
      { componentId: "cmp_extra_set", type: "delete-component-set" },
    ]],
  ];
  const failures = [];
  for (const [name, fixture, setup, operations] of cases) {
    try {
      const values = await fixture();
      let snapshot = await load(values);
      const setupOperations = setup(values);
      if (setupOperations.length > 0) {
        snapshot = (await apply(snapshot, setupOperations, "setup")).snapshot;
      }
      const applied = await apply(snapshot, operations(values), "op");
      if (applied.result.revision === snapshot.revision) {
        failures.push(`${name}: no change`);
        continue;
      }
      const undone = await prepareOperationBatch(
        applied.snapshot,
        applied.result.inverseBatch,
      );
      if (undone.result.revision !== snapshot.revision) {
        failures.push(`${name}: inverse changed the revision`);
      }
    } catch (error) {
      failures.push(`${name}: ${error.code ?? ""} ${error.message}`);
    }
  }
  assert.deepEqual(failures, []);
});

test("deep trees fail validation and large subtrees delete in linear time", async () => {
  const deep = await fixtureValues();
  const nodes = presentationOf(deep).nodes;
  let parentId = "node_rectangle";
  nodes[parentId].type = "FRAME";
  for (let index = 0; index < 20000; index += 1) {
    const id = `node_deep_${index}`;
    nodes[parentId].children = [id];
    nodes[id] = { ...nodes.node_rectangle, children: [], id, name: id, type: "FRAME" };
    parentId = id;
  }
  await rejectsWith(load(deep), "node_tree_too_deep");

  const wide = await fixtureValues();
  const canvas = presentationOf(wide).nodes.node_canvas;
  for (let index = 0; index < 20000; index += 1) {
    const id = `node_wide_${index}`;
    canvas.children.push(id);
    presentationOf(wide).nodes[id] = {
      children: [],
      height: 1,
      id,
      name: id,
      type: "RECTANGLE",
      width: 1,
      x: index,
      y: 0,
    };
  }
  const snapshot = await load(wide);
  const started = performance.now();
  const deleted = await apply(snapshot, [
    {
      nodeId: "node_canvas",
      presentationId: "pres_desktop",
      screenId: "scr_roundtrip",
      type: "delete-presentation-node",
    },
  ]).catch((error) => error);
  // The last root cannot go, but the subtree walk runs before that check.
  assert.ok(performance.now() - started < 5000);
  assert.ok(deleted instanceof Error || deleted.result);
});

test("long alias chains load and list without quadratic work", async () => {
  const values = await fixtureValues();
  values.get("manifest.json").entries.tokens = ["tokens/tokens.json"];
  const tokens = [];
  for (let index = 0; index < 20000; index += 1) {
    tokens.push({
      description: "",
      id: `tok_${index}`,
      name: `color.t${index}`,
      type: "color",
      value: index === 0 ? "#123456" : `{color.t${index - 1}}`,
    });
  }
  values.set("tokens/tokens.json", {
    activeSetIds: ["tset_chain"],
    activeThemeIds: [],
    id: "tlib_chain",
    sets: [{ description: "", id: "tset_chain", name: "chain", tokens }],
    themes: [],
  });
  const snapshot = await load(values);
  const started = performance.now();
  const listed = listEffectiveTokens(snapshot);
  assert.ok(performance.now() - started < 5000);
  assert.equal(listed.length, 20000);
  assert.ok(listed.every(({ value }) => value === "#123456"));
});

test("writes reuse verified blobs and still hash caller bytes", async () => {
  const values = await fixtureValues();
  const bytes = new Uint8Array(4096).map((_, index) => index % 251);
  const sha = createHash("sha256").update(bytes).digest("hex");
  values.get("assets/assets.json").media.push({
    blob: `blobs/${sha}`,
    byteLength: bytes.byteLength,
    height: 1,
    id: "media_sample",
    mimeType: "image/png",
    name: "sample",
    path: "",
    sha256: sha,
    width: 1,
  });
  values.set(`blobs/${sha}`, bytes);
  const snapshot = await load(values);
  const update = [
    {
      changes: { x: 3 },
      nodeId: "node_rectangle",
      presentationId: "pres_desktop",
      screenId: "scr_roundtrip",
      type: "update-presentation-node",
    },
  ];
  const written = await apply(snapshot, update);
  assert.equal(
    written.snapshot.blobs.get(`blobs/${sha}`),
    snapshot.blobs.get(`blobs/${sha}`),
  );
  const forged = new Map(snapshot.blobs);
  forged.set(`blobs/${sha}`, new Uint8Array(bytes.byteLength));
  await rejectsWith(
    apply({ ...snapshot, blobs: forged }, update),
    "media_blob_hash_mismatch",
  );
});
