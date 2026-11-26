// DSC-003: the canvas fixture carries real component families, two ordinary
// pages, a cross-page shared instance with override, unregistered headers and
// a hardcoded negative control.
import assert from "node:assert/strict";
import test from "node:test";

import { loadPackageFromValues, projectScreen } from "@smallpen/core";

import {
  buildCanvasPackageValues,
  CANVAS_PACKAGE_ID,
} from "./fixtures/design-system-canvas-fixture.mjs";

async function loadCanvas() {
  return loadPackageFromValues(
    `memory://${CANVAS_PACKAGE_ID}.smallpen`,
    buildCanvasPackageValues(),
  );
}

test("component families expose every variant with real text children", async () => {
  const values = buildCanvasPackageValues();
  const components = values.get("components/canvas-components.json");
  const byName = new Map(
    components.componentSets.map((set) => [set.name, set]),
  );
  assert.deepEqual(
    [...byName.keys()].sort(),
    ["Badge", "Button", "Card", "Input"],
    "component families",
  );
  const button = byName.get("Button");
  assert.equal(button.variants.length, 3, "Button has three variants");
  assert.deepEqual(
    button.variants.map((variant) => variant.selection.axis_variant).sort(),
    ["ghost", "primary", "secondary"],
  );
  for (const variant of button.variants) {
    const label = Object.values(variant.nodes).find(
      (node) => node.type === "TEXT",
    );
    assert.ok(label, `Button/${variant.selection.axis_variant} has a TEXT child`);
    assert.ok(label.textStyle.fontId, "label carries a real font id");
  }
  assert.equal(byName.get("Input").variants.length, 2, "Input has two variants");
  assert.ok(byName.get("Card").variants.length >= 1, "Card exists");
});

test("two ordinary pages carry unregistered headers and instance sources", async () => {
  const values = buildCanvasPackageValues();
  const manifest = values.get("manifest.json");
  assert.deepEqual(manifest.entries.screens, [
    "screens/canvas-page-home.json",
    "screens/canvas-page-settings.json",
  ]);
  const home = values.get("screens/canvas-page-home.json");
  const settings = values.get("screens/canvas-page-settings.json");

  // Unregistered headers: plain FRAME compositions, no Header component.
  const components = values.get("components/canvas-components.json");
  assert.ok(
    !components.componentSets.some((set) => /header/i.test(set.name)),
    "no Header component may be registered",
  );
  for (const screen of [home, settings]) {
    const nodes = screen.presentations[0].nodes;
    const header = Object.values(nodes).find((node) =>
      / Header$/.test(node.name),
    );
    assert.ok(header, `${screen.name} has a header`);
    assert.equal(header.type, "FRAME", "header is an unregistered composition");
    assert.ok(
      !header.tokenBindings,
      "unregistered header carries no token bindings",
    );
  }

  // Instance sources: each INSTANCE names its component and variant.
  const homeNodes = home.presentations[0].nodes;
  const homeInstances = Object.values(homeNodes).filter(
    (node) => node.type === "INSTANCE",
  );
  assert.deepEqual(
    homeInstances.map((instance) => [
      instance.instance.component.assetId,
      JSON.stringify(instance.instance.variant),
    ]),
    [
      ["cmp_canvas_button", '{"axis_variant":"primary"}'],
      ["cmp_canvas_card", '{"axis_state":"idle"}'],
    ],
  );
  const settingsNodes = settings.presentations[0].nodes;
  const settingsButton = settingsNodes.node_settings_button_primary;
  assert.equal(
    settingsButton.instance.component.assetId,
    "cmp_canvas_button",
    "settings reuses the same Button component (cross-page share)",
  );
  assert.deepEqual(
    settingsButton.instance.overrides,
    { "node_canvas_button_primary_label:text": "Save" },
    "settings button carries the explicit text override",
  );

  // Hardcoded negative control: no bindings, literal values only.
  const negative = homeNodes.node_home_hardcoded_caption;
  assert.ok(negative, "hardcoded negative control exists");
  assert.ok(!negative.tokenBindings, "negative control has no bindings");
});

test("projectScreen applies the override on Settings but not on Home", async () => {
  const product = await loadCanvas();
  const home = await projectScreen(product, "scr_canvas_home");
  const settings = await projectScreen(product, "scr_canvas_settings");

  const labelOf = (projection, instanceId, sourceNodeId) => {
    const prefixed = projection.nodes[`${instanceId}__${sourceNodeId}`];
    return prefixed ? prefixed.text : undefined;
  };
  const homeLabel = labelOf(
    home,
    "node_home_button_primary",
    "node_canvas_button_primary_label",
  );
  assert.equal(homeLabel, "Primary", "Home label keeps the main definition");
  const settingsLabel = labelOf(
    settings,
    "node_settings_button_primary",
    "node_canvas_button_primary_label",
  );
  assert.equal(settingsLabel, "Save", "Settings override applied locally");

  // Home keeps its own instance roots untouched (negative control).
  const homeRoot = home.nodes.node_home_button_primary;
  assert.ok(homeRoot, "Home instance root still projected");
});
