import {
  findComponentVariant,
  variantMismatch,
  variantMismatchText,
} from "./components-domain.mjs";
import { fail } from "./errors.mjs";

function screenIndex(manifest, entries) {
  return new Map(
    manifest.entries.screens.map((entry) => {
      const screen = entries[entry];
      return [screen.id, screen];
    }),
  );
}

function checkInteractionIds(screens) {
  const ids = new Set();
  for (const screen of screens.values()) {
    for (const presentation of screen.presentations) {
      for (const interaction of presentation.interactions) {
        if (ids.has(interaction.id)) {
          fail(
            "duplicate_interaction_id",
            `Duplicate Interaction id: ${interaction.id}`,
          );
        }
        ids.add(interaction.id);
      }
    }
  }
}

function localScreenTarget(target, manifest, screens, path) {
  if (target.screen.packageId !== manifest.packageId) return undefined;
  const screen = screens.get(target.screen.assetId);
  if (!screen) {
    fail("missing_screen", `Screen not found: ${target.screen.assetId}`, {
      path,
      reference: target.screen,
    });
  }
  return screen;
}

function localComponentTarget(target, manifest, componentSets, path) {
  if (target.component.packageId !== manifest.packageId) return undefined;
  const componentSet = componentSets.get(target.component.assetId);
  if (!componentSet) {
    fail(
      "missing_component",
      `Component not found: ${target.component.assetId}`,
      { path, reference: target.component },
    );
  }
  const match = findComponentVariant(componentSet, target.variant);
  if (!match.variant) {
    fail(
      "missing_variant",
      `No variant of ${target.component.assetId} matches ${path} selection ` +
        `${JSON.stringify(target.variant)}: ${variantMismatchText(componentSet, target.variant)}`,
      {
        path,
        selection: target.variant,
        validSelections: variantMismatch(componentSet, target.variant).validSelections,
      },
    );
  }
  return match.variant;
}

function validateLocalAssetReferences(manifest, entries, domain) {
  const ids = new Set([
    ...domain.tokens.keys(),
    ...domain.componentSets.keys(),
    ...domain.locatedComponents.keys(),
    ...manifest.entries.screens.map((entry) => entries[entry].id),
  ]);
  const visit = (value, path) => {
    if (Array.isArray(value)) {
      value.forEach((child, index) => visit(child, `${path}[${index}]`));
      return;
    }
    if (!value || typeof value !== "object") return;
    if (
      typeof value.packageId === "string" &&
      typeof value.assetId === "string"
    ) {
      if (value.packageId === manifest.packageId && !ids.has(value.assetId)) {
        fail("missing_local_asset", `Local asset is missing: ${value.assetId}`, {
          path,
          reference: structuredClone(value),
        });
      }
      return;
    }
    for (const [field, child] of Object.entries(value)) {
      visit(child, `${path}.${field}`);
    }
  };
  for (const entry of Object.keys(entries).sort()) visit(entries[entry], entry);
}

export function validateDesignReferences(manifest, entries, domain) {
  const screens = screenIndex(manifest, entries);
  checkInteractionIds(screens);
  for (const screen of screens.values()) {
    for (const presentation of screen.presentations) {
      for (const interaction of presentation.interactions) {
        const action = interaction.action;
        if (action.type !== "navigate") continue;
        const target = localScreenTarget(
          { screen: action.screen },
          manifest,
          screens,
          `interactions.${interaction.id}.action.screen`,
        );
        if (
          target &&
          action.presentationId !== undefined &&
          !target.presentations.some(({ id }) => id === action.presentationId)
        ) {
          fail(
            "missing_presentation",
            `Presentation not found: ${action.presentationId}`,
            { path: `interactions.${interaction.id}.action.presentationId` },
          );
        }
      }
      for (const node of Object.values(presentation.nodes)) {
        if (!node.instance) continue;
        localComponentTarget(
          {
            component: node.instance.component,
            variant: node.instance.variant,
          },
          manifest,
          domain.componentSets,
          `nodes.${node.id}.instance.component`,
        );
      }
    }
  }
  validateLocalAssetReferences(manifest, entries, domain);
}

// Instances whose variant selection matches no variant of their Component
// Set, after the set lost a variant or changed its Axes. `options.foundation`
// and `options.libraries` resolve Instances of other Packages; Instances of
// Packages not given, and missing Component Sets, are left to the reference
// checks. Local Screen Instances fail loading already; Instances inside
function label(componentSet, selection) {
  return (componentSet.axes ?? []).filter((axis) => selection?.[axis.id] !== undefined)
    .map((axis) => `${axis.name}: ${selection[axis.id]}`).join("; ") || "default";
}

// Component variants and Instances of other Packages only show here.
export function staleInstanceDiagnostics(snapshot, options = {}) {
  const sets = new Map([[snapshot.manifest.packageId, snapshot.domain.componentSets]]);
  for (const other of [options.foundation, ...(options.libraries ?? [])]) {
    if (other) sets.set(other.manifest.packageId, other.domain.componentSets);
  }
  const diagnostics = [];
  const check = (instance, path, nodeId, fix, where, redraw) => {
    const reference = instance?.component;
    const componentSet = sets.get(reference?.packageId)?.get(reference?.assetId);
    if (!componentSet || findComponentVariant(componentSet, instance.variant ?? {}).variant) {
      return;
    }
    const { problems, validSelections } = variantMismatch(componentSet, instance.variant);
    // Named for the agent: where the copy is, which component, the variants
    // it can choose from, and the name-based command that fixes it.
    const label = (selection) =>
      (componentSet.axes ?? []).filter((axis) => selection?.[axis.id] !== undefined)
        .map((axis) => `${axis.name}: ${selection[axis.id]}`).join("; ") || "no selection";
    const variants = componentSet.variants.map((variant) => label(variant.selection));
    diagnostics.push({
      code: "stale_instance_variant",
      component: { ...structuredClone(reference), name: componentSet.name },
      fix: `${redraw}: give its props one of these variants: ${variants.slice(0, 12).join("; ")}`,
      operationFix: fix,
      where,
      variants,
      message: `${where} uses ${componentSet.name} with ${label(instance.variant)}, which it no longer has`,
      nodeId,
      path,
      problems,
      selection: structuredClone(instance.variant ?? {}),
      severity: "error",
      validSelections,
    });
  };
  for (const componentSet of snapshot.domain.componentSets.values()) {
    for (const variant of componentSet.variants) {
      for (const [nodeId, node] of Object.entries(variant.nodes)) {
        if (!node.instance) continue;
        check(
          node.instance,
          `componentSets.${componentSet.id}.variants.${variant.id}.nodes.${nodeId}.instance`,
          nodeId,
          `update-component-node {componentId:"${componentSet.id}", variantId:"${variant.id}", ` +
            `nodeId:"${nodeId}", changes:{instance:{...}}} with a valid variant selection`,
          `${componentSet.name} (${label(componentSet, variant.selection)}) / ${node.name ?? nodeId}`,
          `Edit the <sp-use> inside ${componentSet.name} in its components/ file`,
        );
      }
    }
  }
  for (const entry of snapshot.manifest.entries.screens) {
    const screen = snapshot.entries[entry];
    for (const presentation of screen.presentations) {
      for (const [nodeId, node] of Object.entries(presentation.nodes)) {
        if (!node.instance) continue;
        check(
          node.instance,
          `${entry}.presentations.${presentation.id}.nodes.${nodeId}.instance`,
          nodeId,
          `select-instance-variant {screenId:"${screen.id}", presentationId:"${presentation.id}", ` +
            `nodeId:"${nodeId}", selection:{...}}`,
          `${screen.name} (${presentation.platform ?? presentation.name}) / ${node.name ?? nodeId}`,
          `Edit the <sp-use> of ${node.name ?? "the copy"} in the ${screen.name} page file`,
        );
      }
    }
  }
  return diagnostics;
}
