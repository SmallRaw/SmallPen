import assert from "node:assert/strict";
import { cp, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  listPackageEntries,
  loadPackageFromValues,
  prepareOperationBatch,
} from "@smallpen/core";
import { applyOperationBatch, openPackage } from "@smallpen/local-package";
import { onlyScreen, seedLegacyIds } from "./helpers/named.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixture = join(here, "fixtures", "roundtrip.smallpen");
const fixtureModel = join(here, "fixtures", "model", "roundtrip");
const at = { presentationId: "pres_desktop", screenId: "scr_roundtrip" };
const brand = { assetId: "tok_brand", packageId: "pkg_roundtrip" };

async function fixtureValues() {
  const manifest = JSON.parse(
    await readFile(join(fixtureModel, "manifest.json"), "utf8"),
  );
  const { entries } = listPackageEntries(manifest);
  const values = new Map([["manifest.json", manifest]]);
  for (const entry of entries) {
    values.set(
      entry,
      JSON.parse(await readFile(join(fixtureModel, entry), "utf8")),
    );
  }
  return values;
}

function colorToken(id, name, value = "#6750a4") {
  return { description: "", id, name, type: "color", value };
}

// The package's own token library with the given tokens added to its first set.
function libraryWith(snapshot, tokens) {
  const library = structuredClone(
    snapshot.entries[snapshot.manifest.entries.tokens[0]],
  );
  library.sets[0].tokens.push(...tokens);
  return { library, type: "replace-token-library" };
}

function originalLibrary(snapshot) {
  return {
    library: structuredClone(
      snapshot.entries[snapshot.manifest.entries.tokens[0]],
    ),
    type: "replace-token-library",
  };
}

function componentSet() {
  return {
    axes: [
      {
        domain: ["idle", "pressed"],
        id: "axis_state",
        name: "State",
        role: "state",
      },
    ],
    id: "cmp_button",
    name: "Button",
    variants: [
      {
        id: "var_button_idle",
        nodes: {
          node_button_source: {
            children: [],
            height: 40,
            id: "node_button_source",
            name: "Button",
            tokenBindings: { fill: brand },
            type: "COMPONENT",
            width: 120,
            x: 0,
            y: 0,
          },
        },
        rootId: "node_button_source",
        selection: { axis_state: "idle" },
      },
    ],
    visibility: "public",
  };
}

function domainBatch(snapshot) {
  return {
    baseRevision: snapshot.revision,
    batchId: "batch_domain_create",
    operations: [
      libraryWith(snapshot, [
        colorToken("tok_brand", "color.brand"),
        colorToken("tok_accent", "color.accent"),
      ]),
      { componentSet: componentSet(), type: "put-component-set" },
      {
        ...at,
        changes: {
          name: "Updated by domain Operation",
          tokenBindings: { fill: brand },
        },
        nodeId: "node_rectangle",
        type: "update-presentation-node",
      },
      {
        ...at,
        node: {
          children: [],
          height: 40,
          id: "node_domain_instance",
          instance: {
            component: { assetId: "cmp_button", packageId: "pkg_roundtrip" },
            variant: { axis_state: "idle" },
          },
          name: "Domain Instance",
          type: "INSTANCE",
          width: 120,
          x: 320,
          y: 96,
        },
        parentId: "node_canvas",
        type: "add-presentation-node",
      },
    ],
  };
}

test("one typed domain batch creates every new entry and its inverse restores the exact revision", async () => {
  const before = await loadPackageFromValues(
    "memory://domain-operations.smallpen",
    await fixtureValues(),
  );
  const prepared = await prepareOperationBatch(before, domainBatch(before));
  assert.equal(prepared.snapshot.domain.tokens.has("tok_brand"), true);
  assert.equal(prepared.snapshot.domain.componentSets.has("cmp_button"), true);
  const node =
    onlyScreen(prepared.snapshot).presentations[0].nodes
      .node_rectangle;
  assert.equal(node.name, "Updated by domain Operation");
  assert.deepEqual(node.tokenBindings.fill, brand);
  assert.deepEqual(prepared.result.changedFiles, [
    "components/components.json",
    "manifest.json",
    "screens/roundtrip.json",
    "tokens/tokens.json",
  ]);
  assert.ok(
    prepared.result.inverseBatch.operations.some(
      ({ type }) => type === "restore-canonical-entry",
    ),
  );

  const undone = await prepareOperationBatch(
    prepared.snapshot,
    prepared.result.inverseBatch,
  );
  assert.equal(undone.result.revision, before.revision);
  assert.deepEqual(undone.snapshot.manifest, before.manifest);
  assert.deepEqual(undone.snapshot.entries, before.entries);
});

test("Token, Component Variant, instance selection, and Repair Operations are reversible", async () => {
  const base = await loadPackageFromValues(
    "memory://domain-operations.smallpen",
    await fixtureValues(),
  );
  const created = await prepareOperationBatch(base, domainBatch(base));
  const button = componentSet();
  button.variants.push({
    id: "var_button_pressed",
    nodes: {
      node_button_pressed: {
        children: [],
        height: 40,
        id: "node_button_pressed",
        name: "Pressed",
        type: "COMPONENT",
        width: 120,
        x: 0,
        y: 0,
      },
    },
    rootId: "node_button_pressed",
    selection: { axis_state: "pressed" },
  });
  const changed = await prepareOperationBatch(created.snapshot, {
    baseRevision: created.snapshot.revision,
    batchId: "batch_domain_change",
    operations: [
      { path: "color.brand", type: "set-token-value", value: "#123456" },
      { componentSet: button, type: "put-component-set" },
      {
        changes: { name: "Pressed Button" },
        componentId: "cmp_button",
        nodeId: "node_button_pressed",
        type: "update-component-node",
        variantId: "var_button_pressed",
      },
      {
        nodeId: "node_domain_instance",
        screenId: "scr_roundtrip",
        selection: { axis_state: "pressed" },
        type: "select-instance-variant",
      },
      {
        action: "retarget-reference",
        referencePath:
          "screens/roundtrip.json.presentations[0].nodes.node_rectangle.tokenBindings.fill",
        replacement: {
          assetId: "tok_accent",
          packageId: "pkg_roundtrip",
        },
        type: "repair-reference",
      },
    ],
  });
  assert.equal(
    changed.snapshot.domain.tokens.get("tok_brand").resolvedValue,
    "#123456",
  );
  assert.equal(
    changed.snapshot.domain.componentSets.get("cmp_button").variants.length,
    2,
  );
  assert.deepEqual(
    onlyScreen(changed.snapshot).presentations[0].nodes
      .node_domain_instance.instance.variant,
    { axis_state: "pressed" },
  );
  assert.equal(
    onlyScreen(changed.snapshot).presentations[0].nodes
      .node_rectangle.tokenBindings.fill.assetId,
    "tok_accent",
  );
  const undone = await prepareOperationBatch(
    changed.snapshot,
    changed.result.inverseBatch,
  );
  assert.equal(undone.result.revision, created.snapshot.revision);
});

test("invalid domain batches leave the source Snapshot and filesystem unchanged", async () => {
  const before = await loadPackageFromValues(
    "memory://domain-operations.smallpen",
    await fixtureValues(),
  );
  const created = await prepareOperationBatch(before, domainBatch(before));
  const beforeEntries = structuredClone(created.snapshot.entries);
  await assert.rejects(
    prepareOperationBatch(created.snapshot, {
      baseRevision: created.snapshot.revision,
      batchId: "batch_remove_referenced_token",
      operations: [originalLibrary(before)],
    }),
    (error) => error?.code === "missing_local_asset",
  );
  assert.deepEqual(created.snapshot.entries, beforeEntries);

  const parent = await mkdtemp(join(tmpdir(), "smallpen-domain-atomic-"));
  const packagePath = join(parent, "domain.smallpen");
  await cp(fixture, packagePath, { recursive: true });
  await seedLegacyIds(packagePath, "roundtrip");
  const opened = await openPackage(packagePath);
  await assert.rejects(
    applyOperationBatch(packagePath, {
      baseRevision: opened.revision,
      batchId: "batch_invalid_disk_domain",
      operations: [
        {
          componentSet: { ...componentSet(), id: "invalid" },
          type: "put-component-set",
        },
      ],
    }),
    (error) => error?.code === "invalid_component_id",
  );
  assert.equal((await openPackage(packagePath)).revision, opened.revision);
});

test("the filesystem adapter commits a multi-entry domain batch atomically and undoes it", async () => {
  const parent = await mkdtemp(join(tmpdir(), "smallpen-domain-write-"));
  const packagePath = join(parent, "domain.smallpen");
  await cp(fixture, packagePath, { recursive: true });
  await seedLegacyIds(packagePath, "roundtrip");
  const before = await openPackage(packagePath);
  const files = async () => Object.fromEntries(
    await Promise.all(["tokens.css", "pages/Round Trip.html"].map(async (file) => [file, await readFile(join(packagePath, file), "utf8")])),
  );
  const filesBefore = await files();
  const button = componentSet();
  button.axes[0].role = "configuration";
  button.axes[0].domain = ["idle"];
  const library = structuredClone(
    before.entries[before.manifest.entries.tokens[0]],
  );
  library.sets
    .find(({ id }) => id === "tset_base")
    .tokens.push(colorToken("tok_brand", "color-brand"));
  const applied = await applyOperationBatch(packagePath, {
    baseRevision: before.revision,
    batchId: "batch_domain_files",
    operations: [
      { library, type: "replace-token-library" },
      { componentSet: button, type: "put-component-set" },
      {
        changes: {
          fills: [{ color: "#6750a4", type: "solid" }],
          name: "Updated by domain Operation",
          tokenBindings: {
            fill: { assetId: "tok_brand", packageId: before.manifest.packageId },
          },
        },
        nodeId: "node_rectangle",
        presentationId: onlyScreen(before).basePresentationId,
        screenId: "scr_roundtrip",
        type: "update-presentation-node",
      },
    ],
  });
  assert.deepEqual([...applied.changedFiles].sort(), ["components/components.html", "pages/Round Trip.html", "tokens.css"]);
  const written = await files();
  assert.match(written["tokens.css"], /--color-brand: #6750a4;/);
  assert.match(written["pages/Round Trip.html"], /data-name="Updated by domain Operation"[^>]*class="[^"]*bg-brand/);
  assert.match(await readFile(join(packagePath, "components", "components.html"), "utf8"), /<sp-component name="Button"/);
  const changed = await openPackage(packagePath);
  assert.equal(changed.domain.tokens.has("tok_brand"), true);
  assert.equal(changed.domain.componentSets.has("cmp_button"), true);
  assert.equal(changed.revision, applied.revision);
  const undone = await applyOperationBatch(packagePath, applied.inverseBatch);
  assert.equal(undone.revision, before.revision);
  assert.deepEqual(await files(), filesBefore);
  const restored = await openPackage(packagePath);
  assert.deepEqual(restored.entries, before.entries);
});

test("Screen lifecycle and default selection use typed reversible Operations", async () => {
  const values = await fixtureValues();
  values.get("manifest.json").entries.screens.push("screens/second.json");
  values.set("screens/second.json", {
    basePresentationId: "pres_second",
    counterparts: [],
    id: "scr_second",
    name: "Second",
    presentations: [
      {
        id: "pres_second",
        interactions: [],
        name: "Second",
        nodes: {
          node_second_root: {
            children: [],
            height: 200,
            id: "node_second_root",
            name: "Second",
            type: "FRAME",
            width: 320,
            x: 0,
            y: 0,
          },
        },
        rootId: "node_second_root",
        viewport: { height: 200, width: 320 },
      },
    ],
  });
  const before = await loadPackageFromValues(
    "memory://domain-screens.smallpen",
    values,
  );
  assert.equal(before.manifest.defaultScreenId, "scr_roundtrip");
  const changed = await prepareOperationBatch(before, {
    baseRevision: before.revision,
    batchId: "batch_screen_default",
    operations: [{ screenId: "scr_second", type: "set-default-screen" }],
  });
  assert.equal(changed.snapshot.manifest.defaultScreenId, "scr_second");
  const undone = await prepareOperationBatch(
    changed.snapshot,
    changed.result.inverseBatch,
  );
  assert.equal(undone.result.revision, before.revision);

  const deleted = await prepareOperationBatch(before, {
    baseRevision: before.revision,
    batchId: "batch_delete_default_screen",
    operations: [{ screenId: "scr_roundtrip", type: "delete-screen" }],
  });
  assert.equal(deleted.snapshot.manifest.defaultScreenId, "scr_second");
  assert.deepEqual(deleted.snapshot.manifest.entries.screens, [
    "screens/second.json",
  ]);
  const restored = await prepareOperationBatch(
    deleted.snapshot,
    deleted.result.inverseBatch,
  );
  assert.equal(restored.result.revision, before.revision);
  assert.deepEqual(restored.snapshot.manifest, before.manifest);
  assert.deepEqual(restored.snapshot.entries, before.entries);
});

test("domain deletes protect live references and reverse the complete lifecycle", async () => {
  const base = await loadPackageFromValues(
    "memory://domain-deletes.smallpen",
    await fixtureValues(),
  );
  const created = await prepareOperationBatch(base, domainBatch(base));

  await assert.rejects(
    prepareOperationBatch(created.snapshot, {
      baseRevision: created.snapshot.revision,
      batchId: "batch_delete_used_component",
      operations: [{ componentId: "cmp_button", type: "delete-component-set" }],
    }),
    (error) => error?.code === "missing_component",
  );

  const deleted = await prepareOperationBatch(created.snapshot, {
    baseRevision: created.snapshot.revision,
    batchId: "batch_delete_domain",
    operations: [
      {
        ...at,
        changes: { tokenBindings: {} },
        nodeId: "node_rectangle",
        type: "update-presentation-node",
      },
      { ...at, nodeId: "node_domain_instance", type: "delete-presentation-node" },
      {
        changes: {},
        componentId: "cmp_button",
        nodeId: "node_button_source",
        type: "update-component-node",
        unset: ["tokenBindings"],
        variantId: "var_button_idle",
      },
      { componentId: "cmp_button", type: "delete-component-set" },
      originalLibrary(base),
    ],
  });
  assert.equal(deleted.snapshot.domain.componentSets.size, 0);
  assert.equal(deleted.snapshot.domain.tokens.has("tok_brand"), false);
  assert.deepEqual(deleted.result.affectedIds, [
    "axis_state",
    "cmp_button",
    "node_button_source",
    "node_domain_instance",
    "node_rectangle",
    "theme_default",
    "tlib_default",
    "tok_accent",
    "tok_brand",
    "tset_theme_default",
    "var_button_idle",
  ]);

  const restored = await prepareOperationBatch(
    deleted.snapshot,
    deleted.result.inverseBatch,
  );
  assert.equal(restored.result.revision, created.snapshot.revision);
  assert.deepEqual(restored.snapshot.manifest, created.snapshot.manifest);
  assert.deepEqual(restored.snapshot.entries, created.snapshot.entries);
});

test("remove-dependent-usage Repair can clear a binding before Token deletion", async () => {
  const base = await loadPackageFromValues(
    "memory://domain-repair-remove.smallpen",
    await fixtureValues(),
  );
  const created = await prepareOperationBatch(base, {
    baseRevision: base.revision,
    batchId: "batch_repair_token_setup",
    operations: [
      libraryWith(base, [colorToken("tok_brand", "color.brand")]),
      {
        ...at,
        changes: { tokenBindings: { fill: brand } },
        nodeId: "node_rectangle",
        type: "update-presentation-node",
      },
    ],
  });
  const repaired = await prepareOperationBatch(created.snapshot, {
    baseRevision: created.snapshot.revision,
    batchId: "batch_repair_remove_usage",
    operations: [
      {
        action: "remove-dependent-usage",
        referencePath:
          "screens/roundtrip.json.presentations[0].nodes.node_rectangle.tokenBindings.fill",
        type: "repair-reference",
      },
      originalLibrary(base),
    ],
  });
  assert.equal(repaired.snapshot.domain.tokens.has("tok_brand"), false);
  assert.deepEqual(
    onlyScreen(repaired.snapshot).presentations[0].nodes
      .node_rectangle.tokenBindings,
    {},
  );
  const restored = await prepareOperationBatch(
    repaired.snapshot,
    repaired.result.inverseBatch,
  );
  assert.equal(restored.result.revision, created.snapshot.revision);
});

test("Foundation dependency selection is a typed reversible Product Operation", async () => {
  const values = await fixtureValues();
  const manifest = values.get("manifest.json");
  manifest.role = "product";
  manifest.dependencies = [
    { packageId: "pkg_foundation_old", path: "old-foundation.smallpen" },
  ];
  const product = await loadPackageFromValues(
    "memory://dependency-operation.smallpen",
    values,
  );
  const changed = await prepareOperationBatch(product, {
    baseRevision: product.revision,
    batchId: "batch_choose_foundation",
    operations: [
      {
        dependency: {
          packageId: "pkg_foundation_new",
          path: "new-foundation.smallpen",
        },
        type: "set-foundation-dependency",
      },
    ],
  });
  assert.deepEqual(changed.snapshot.manifest.dependencies, [
    { packageId: "pkg_foundation_new", path: "new-foundation.smallpen" },
  ]);
  const restored = await prepareOperationBatch(
    changed.snapshot,
    changed.result.inverseBatch,
  );
  assert.equal(restored.result.revision, product.revision);
  assert.deepEqual(restored.snapshot.manifest, product.manifest);
});
