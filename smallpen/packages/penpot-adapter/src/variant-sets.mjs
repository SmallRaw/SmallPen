import { canonicalTreePlacement, fail, ROOT_PLACEMENT } from "@smallpen/core";

import { isRecord, normalizeType } from "./compile-common.mjs";
import { runtimeNodeId } from "./compile-descriptors.mjs";
import { penpotPlacement } from "./compile-geometry.mjs";
import { canonicalDomainInstance, domainInstanceSource } from "./compile-instances.mjs";
import { canonicalAddedNode } from "./compile-nodes.mjs";
import {
  attribute,
  isContainer,
  isNestedInstance,
  ownedComponentSets,
  projectedAxisNames,
  projectedSetName,
  sameJson,
  setNaming,
  slug,
  uniqueId,
  ZERO,
} from "./variant-model.mjs";

// ---------------------------------------------------------------------------
// Rebuilding the canonical Component Sets

function canonicalNodeAt(owned, origin) {
  if (!origin) return undefined;
  const variant = owned
    .get(origin.componentId)
    ?.set.variants.find(({ id }) => id === origin.variantId);
  const node = variant?.nodes?.[origin.nodeId];
  return node ? structuredClone(node) : undefined;
}

// The canonical node a new Penpot shape copies, when it carries the plugin
// data of a projected variant node (a duplicated variant keeps it).
export function pluginOrigin(owned, obj) {
  const plugin = obj?.["plugin-data"]?.smallpen;
  if (!isRecord(plugin)) return undefined;
  const origin = {
    componentId: plugin["component-id"],
    nodeId: plugin["node-id"],
    variantId: plugin["variant-id"],
  };
  if (
    typeof origin.nodeId !== "string" ||
    origin.nodeId.includes("__") ||
    canonicalNodeAt(owned, origin) === undefined
  ) {
    return undefined;
  }
  return origin;
}

// Removed canonical items this session still remembers (an undo restores
// them exactly): nodes by the runtime id of their shape, sets by the runtime
// id of their container.
export function removedItem(snapshot, runtimeId, kind) {
  const item = snapshot.runtime.removedComponentItems?.[runtimeId];
  return item?.kind === kind ? item : undefined;
}

function nodeTreeFor(snapshot, owned, model, mainId, geometry) {
  const nodes = {};
  const runtimeIds = new Map();
  const page = { presentationId: "__components", screenId: "__components" };
  // Penpot geometry of a shape in the canonical frame: a new shape's own
  // object (its layout offset already removed), else its canonical place.
  const absolute = (shape) => {
    if (shape.obj) {
      return penpotPlacement(
        shape.obj,
        ROOT_PLACEMENT,
        normalizeType(shape.obj.type) === "path",
      );
    }
    const variant = owned
      .get(shape.origin.componentId)
      .set.variants.find(({ id }) => id === shape.origin.variantId);
    const baseline =
      canonicalTreePlacement(variant.nodes, shape.origin.nodeId) ?? ROOT_PLACEMENT;
    const provided = geometry.values.get(shape.id);
    return provided
      ? penpotPlacement(provided, baseline, variant.nodes[shape.origin.nodeId].type === "PATH")
      : baseline;
  };
  const visit = (runtimeId, parentShape) => {
    const shape = model.shapes.get(runtimeId);
    if (!shape) return undefined;
    // A live canonical node, else one this session removed (an undo brings
    // it back), else the node a duplicate copies, else the Penpot object.
    let node = canonicalNodeAt(owned, shape.origin);
    if (!node && removedItem(snapshot, runtimeId, "node")) {
      node = structuredClone(removedItem(snapshot, runtimeId, "node").node);
    }
    // A dragged copy carries the main's plugin data too. Resolve its real
    // component reference before interpreting that data as a duplicated layer.
    if (!node && parentShape && shape.obj?.["component-id"] != null &&
        shape.obj["shape-ref"] && !shape.obj["main-instance"]) {
      const obj = { ...shape.obj, "component-root": true };
      const source = domainInstanceSource(snapshot, obj);
      if (!source) {
        fail("variant_nested_instance_unsupported", "The nested copy has no component set source", { runtimeId });
      }
      const children = new Map();
      const collect = (parent) => {
        for (const childId of parent.children) {
          const child = model.shapes.get(childId);
          if (!child?.obj?.["shape-ref"] || children.has(childId)) {
            fail("variant_structure_unsupported", "Invalid component copy child", { childId });
          }
          children.set(childId, { rootId: runtimeId, value: child.obj });
          collect(child);
        }
      };
      collect(shape);
      node = canonicalDomainInstance(snapshot, { id: runtimeId, obj }, page,
        source, absolute(parentShape), { children, childNodeIds: new Map() });
    }
    node ??= canonicalNodeAt(owned, pluginOrigin(owned, shape.obj));
    if (!node) {
      if (shape.obj?.["component-id"] != null && parentShape !== undefined) {
        fail("variant_nested_instance_unsupported", "The nested component has no source shape", { runtimeId });
      }
      node = canonicalAddedNode(
        snapshot,
        { ...shape.obj, shapes: [] },
        page,
        runtimeId,
        parentShape ? absolute(parentShape) : ROOT_PLACEMENT,
      );
      for (const field of ["componentId", "componentVariantId", "sourceNodeId", "touched"]) {
        delete node[field];
      }
      if (parentShape === undefined) {
        node.type = "COMPONENT";
        node.x = 0;
        node.y = 0;
      } else if (node.type === "COMPONENT") {
        node.type = "FRAME";
      }
    }
    if (Object.hasOwn(nodes, node.id)) node.id = runtimeNodeId(runtimeId);
    nodes[node.id] = node;
    runtimeIds.set(node.id, runtimeId);
    if (isNestedInstance(node)) {
      node.children ??= [];
      return node.id;
    }
    node.children = shape.children
      .map((childId) => visit(childId, shape))
      .filter((childId) => childId !== undefined);
    return node.id;
  };
  const rootId = visit(mainId, undefined);
  return { nodes, rootId, runtimeIds };
}

// Penpot properties are positional. A property keeps the axis of the same
// (projected) name; the ones left pair with the remaining axes in order (a
// rename); any still left are new axes.
function matchAxes(oldAxes, names) {
  const oldNames = projectedAxisNames(oldAxes);
  const matched = names.map(() => undefined);
  const used = new Set();
  names.forEach((name, index) => {
    const found = oldNames.findIndex(
      (candidate, oldIndex) => candidate === name && !used.has(oldIndex),
    );
    if (found >= 0) {
      matched[index] = { axis: oldAxes[found], renamed: false };
      used.add(found);
    }
  });
  const unusedOld = oldAxes.filter((_, index) => !used.has(index));
  names.forEach((name, index) => {
    if (matched[index] !== undefined || unusedOld.length === 0) return;
    matched[index] = { axis: unusedOld.shift(), renamed: true };
  });
  return matched;
}

function rebuiltAxes(oldSet, names, values) {
  const takenAxisIds = new Set(oldSet?.axes.map(({ id }) => id) ?? []);
  return matchAxes(oldSet?.axes ?? [], names).map((match, index) => {
    const present = [...new Set(values.map((row) => row[index]))];
    if (!match) {
      return {
        domain: present,
        id: uniqueId("axis_", slug(names[index]), takenAxisIds),
        name: names[index],
        role: "configuration",
      };
    }
    const axis = structuredClone(match.axis);
    if (match.renamed) axis.name = names[index];
    if (axis.domain) {
      const before = new Set(
        oldSet.variants.map((variant) => variant.selection[axis.id]),
      );
      axis.domain = [
        ...axis.domain.filter((value) => present.includes(value) || !before.has(value)),
        ...present.filter((value) => !axis.domain.includes(value)),
      ];
    }
    return axis;
  });
}

function componentByMain(model, mainId) {
  for (const component of model.components.values()) {
    if (component.mainInstanceId === mainId && !component.deleted) return component;
  }
  return undefined;
}

function shapeName(shape, fallback) {
  const name = attribute(shape, "name");
  return typeof name === "string" && name.trim().length > 0 ? name.trim() : fallback;
}

// The variant a main shape is the root of, when it is the original main of
// an existing variant (not a duplicate carrying its plugin data).
function mainOrigin(owned, shape) {
  const origin = shape.origin;
  if (!origin) return undefined;
  const variant = owned
    .get(origin.componentId)
    ?.set.variants.find(({ id }) => id === origin.variantId);
  return variant?.rootId === origin.nodeId ? origin : undefined;
}

// Rebuilds every Component Set the Components page holds once the commit
// applies. Returns the sets by id, the sets the initial page held, and the
// canonical item each Penpot id now stands for.
export function rebuildSets(snapshot, owned, model, geometry) {
  const sets = new Map();
  const runtimeIds = new Map();
  const takenSetIds = new Set([
    ...owned.keys(),
    ...Object.keys(snapshot.runtime.components ?? {}),
  ]);
  const claimedSets = new Set();
  const root = model.shapes.get(ZERO);

  const claimSet = (preferred, name) => {
    const setId =
      preferred !== undefined && !claimedSets.has(preferred)
        ? preferred
        : uniqueId("cmp_", slug(name), takenSetIds);
    claimedSets.add(setId);
    return setId;
  };

  const buildVariants = (setId, mains) => {
    const takenVariantIds = new Set();
    const ids = mains.map(() => undefined);
    // Original mains keep their variant ids, then restored ones (undo of a
    // delete); duplicates and new mains get new ids.
    mains.forEach(({ shape }, index) => {
      const origin = mainOrigin(owned, shape);
      if (origin && !takenVariantIds.has(origin.variantId)) {
        ids[index] = origin.variantId;
        takenVariantIds.add(origin.variantId);
      }
    });
    mains.forEach(({ shape }, index) => {
      const restored = removedItem(snapshot, shape.id, "node");
      if (
        ids[index] === undefined &&
        restored?.componentId === setId &&
        !takenVariantIds.has(restored.variantId)
      ) {
        ids[index] = restored.variantId;
        takenVariantIds.add(restored.variantId);
      }
    });
    return mains.map(({ component, shape, values }, index) => {
      const variantId =
        ids[index] ??
        uniqueId("var_", slug(values.length > 0 ? values.join("_") : "default"), takenVariantIds);
      const tree = nodeTreeFor(snapshot, owned, model, shape.id, geometry);
      runtimeIds.set(component.id, { componentId: setId, kind: "variant", variantId });
      for (const [nodeId, runtimeId] of tree.runtimeIds) {
        runtimeIds.set(runtimeId, {
          componentId: setId,
          kind: "component-node",
          nodeId,
          variantId,
        });
      }
      return { id: variantId, nodes: tree.nodes, rootId: tree.rootId, selection: {} };
    });
  };

  // Containers claim their set ids first: a main dragged out of a container
  // starts a new set, and after an undo of "combine as variants" each main
  // gets its own set back.
  const tops = root.children.map((id) => model.shapes.get(id)).filter(Boolean);
  const ordered = [...tops.filter(isContainer), ...tops.filter((shape) => !isContainer(shape))];
  const liveSetIds = new Set(
    tops.flatMap((shape) => [shape.setId, mainOrigin(owned, shape)?.componentId]).filter(Boolean),
  );
  for (const shape of ordered) {
    if (!isContainer(shape)) {
      const component = componentByMain(model, shape.id);
      if (!component) {
        fail(
          "component_page_shape_unsupported",
          "Only components can be placed on the Components page",
          { shapeId: shape.id },
        );
      }
      if (component.variantId !== null && !component.variantDropped) {
        fail("variant_outside_container", "A variant must stay inside its variant container", {
          shapeId: shape.id,
        });
      }
      const origin = mainOrigin(owned, shape);
      const restored = removedItem(snapshot, shape.id, "node");
      const name =
        typeof component.name === "string" && component.name.trim().length > 0
          ? component.name.trim()
          : "Component";
      const preferred =
        origin?.componentId ??
        (restored && !liveSetIds.has(restored.componentId)
          ? restored.componentId
          : undefined);
      const setId = claimSet(preferred, name);
      const oldSet = owned.get(setId)?.set;
      sets.set(setId, {
        ...structuredClone(oldSet ?? { visibility: "public" }),
        axes: [],
        id: setId,
        name,
        variants: buildVariants(setId, [{ component, shape, values: [] }]),
      });
      continue;
    }

    const mains = [...shape.children].reverse().map((mainId) => {
      const main = model.shapes.get(mainId);
      const component = main && componentByMain(model, mainId);
      if (!component || component.variantId !== shape.id) {
        fail(
          "variant_container_content_unsupported",
          "A variant container can only hold the mains of its variants",
          { containerId: shape.id, shapeId: mainId },
        );
      }
      return { component, shape: main };
    });
    const names = (mains[0]?.component.variantProperties ?? []).map(({ name }) =>
      String(name ?? "").trim(),
    );
    for (const main of mains) {
      const properties = main.component.variantProperties ?? [];
      if (!sameJson(properties.map(({ name }) => String(name ?? "").trim()), names)) {
        fail(
          "variant_properties_mismatch",
          "Every variant of a Component Set must have the same properties",
          { containerId: shape.id },
        );
      }
      main.values = properties.map(({ value }) => String(value ?? "").trim());
      const missing = main.values.findIndex((value) => value.length === 0);
      if (missing >= 0) {
        fail("variant_value_missing", `Every variant needs a value for ${names[missing]}`, {
          property: names[missing],
        });
      }
    }
    if (names.some((name) => name.length === 0) || new Set(names).size !== names.length) {
      fail("variant_property_name_invalid", "Property names must be unique and not empty", {
        containerId: shape.id,
      });
    }
    // Which set the container is: its own; after an undo, the set it was;
    // when combining components as variants, the set of the first former
    // plain component; else a new set.
    const restoredSet = removedItem(snapshot, shape.id, "set");
    let preferred = shape.setId ?? (restoredSet && !owned.has(restoredSet.componentId)
      ? restoredSet.componentId
      : undefined);
    if (preferred === undefined) {
      for (const { shape: main } of mains) {
        const origin = mainOrigin(owned, main);
        if (origin && owned.get(origin.componentId)?.set.axes.length === 0) {
          preferred = origin.componentId;
          break;
        }
      }
    }
    const fullName = shapeName(
      shape,
      owned.get(preferred) ? projectedSetName(owned.get(preferred).set) : "Component",
    );
    const setId = claimSet(preferred, setNaming(owned.get(preferred)?.set, fullName).name);
    const oldSet = owned.get(setId)?.set ?? restoredSet?.set;
    const { category, name } = setNaming(oldSet, fullName);
    const axes = rebuiltAxes(
      oldSet?.axes.length > 0 ? oldSet : undefined,
      names,
      mains.map(({ values }) => values),
    );
    const variants = buildVariants(setId, mains);
    mains.forEach(({ values }, index) => {
      variants[index].selection = Object.fromEntries(
        axes.map((axis, axisIndex) => [axis.id, values[axisIndex]]),
      );
    });
    const keys = variants.map(({ selection }) => selectionKey(selection));
    const duplicate = keys.findIndex((key, index) => keys.indexOf(key) !== index);
    if (duplicate >= 0) {
      fail(
        "variant_duplicate_selection",
        `Two variants of ${name} have the same property values (${mains[duplicate].values.join(", ")}); every variant needs its own combination`,
        { componentSetId: setId },
      );
    }
    const rebuilt = {
      ...structuredClone(oldSet ?? { visibility: "public" }),
      axes,
      id: setId,
      name,
      variants,
    };
    if (category === undefined) delete rebuilt.category;
    else rebuilt.category = category;
    sets.set(setId, rebuilt);
    if (snapshot.runtime.components?.[setId] !== shape.id) {
      runtimeIds.set(shape.id, { componentId: setId, kind: "component-set" });
    }
  }
  return { runtimeIds, sets };
}

// ---------------------------------------------------------------------------
// Instances of a changed set

function instanceUsers(snapshot) {
  const packageId = snapshot.manifest.packageId;
  const users = [];
  const owns = (node) =>
    isRecord(node?.instance) && node.instance.component?.packageId === packageId;
  for (const entry of snapshot.manifest.entries.screens ?? []) {
    const screen = snapshot.entries[entry];
    for (const [index, presentation] of (screen?.presentations ?? []).entries()) {
      for (const node of Object.values(presentation.nodes ?? {})) {
        if (!owns(node)) continue;
        users.push({
          kind: "screen",
          node,
          path: `${entry}.presentations[${index}].nodes.${node.id}.instance`,
          presentationId: presentation.id,
          screenId: screen.id,
        });
      }
    }
  }
  for (const { set } of ownedComponentSets(snapshot).values()) {
    for (const variant of set.variants) {
      for (const node of Object.values(variant.nodes ?? {})) {
        if (owns(node)) {
          users.push({ componentSetId: set.id, kind: "component", node, variantId: variant.id });
        }
      }
    }
  }
  return users;
}

function selectionKey(selection) {
  return Object.entries(selection ?? {})
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("&");
}

// Instances of the changed or removed sets follow their variant: the same
// variant under its new selection, or in the set it was combined into. An
// Instance of a variant that no longer exists is refused, not left broken.
export function instanceOperations(snapshot, owned, sets, changed, removed, runtimeIds) {
  const packageId = snapshot.manifest.packageId;
  const operations = [];
  for (const user of instanceUsers(snapshot)) {
    const { instance } = user.node;
    const oldSet = owned.get(instance.component.assetId)?.set;
    if (!oldSet || !(changed.has(oldSet.id) || removed.has(oldSet.id))) continue;
    const variant = oldSet.variants.find(
      ({ selection }) => selectionKey(selection) === selectionKey(instance.variant),
    );
    const moved =
      variant &&
      runtimeIds.get(snapshot.runtime.variants?.[oldSet.id]?.[variant.id] ?? "");
    const destinationSet = moved && sets.get(moved.componentId);
    const destination = destinationSet?.variants.find(({ id }) => id === moved.variantId);
    if (!destination) {
      fail(
        "variant_in_use",
        `${oldSet.name} is still used by ${user.node.name ?? user.node.id}; switch or delete that instance first`,
        { componentSetId: oldSet.id, nodeId: user.node.id },
      );
    }
    const next = {
      ...structuredClone(instance),
      component: { assetId: destinationSet.id, packageId },
      variant: structuredClone(destination.selection),
    };
    if (sameJson(next, instance)) continue;
    if (user.kind === "component") {
      const rewritten = sets.get(user.componentSetId);
      const node = rewritten?.variants.find(({ id }) => id === user.variantId)?.nodes[user.node.id];
      if (node && changed.has(user.componentSetId)) {
        // That set is rewritten in this batch: correct it in place.
        node.instance = next;
      } else {
        operations.push({
          changes: { instance: next },
          componentId: user.componentSetId,
          nodeId: user.node.id,
          type: "update-component-node",
          unset: [],
          variantId: user.variantId,
        });
      }
    } else if (next.component.assetId !== instance.component.assetId) {
      operations.push({
        action: "retarget-reference",
        referencePath: user.path,
        replacement: next,
        type: "repair-reference",
      });
    } else {
      operations.push({
        nodeId: user.node.id,
        presentationId: user.presentationId,
        screenId: user.screenId,
        selection: next.variant,
        type: "select-instance-variant",
      });
    }
  }
  return operations;
}
