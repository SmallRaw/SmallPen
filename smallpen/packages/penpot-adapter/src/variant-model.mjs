import { fail } from "@smallpen/core";

import { isRecord, normalizeType } from "./compile-common.mjs";

export const ZERO = "00000000-0000-0000-0000-000000000000";
const STRUCTURE_CHANGE_TYPES = new Set([
  "add-obj",
  "del-obj",
  "mov-objects",
  "reorder-children",
]);
const COMPONENT_CHANGE_TYPES = new Set([
  "add-component",
  "del-component",
  "mod-component",
  "restore-component",
]);

export function changeType(change) {
  return normalizeType(change?.type);
}

export function changePageId(change) {
  return String(change?.pageId ?? change?.["page-id"] ?? "");
}

// Key order is not meaning: the Package writes canonical JSON.
function sortedJson(value) {
  if (Array.isArray(value)) return value.map(sortedJson);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => [key, sortedJson(value[key])]),
  );
}

export function sameJson(left, right) {
  return JSON.stringify(sortedJson(left)) === JSON.stringify(sortedJson(right));
}

// Everything of a Component Set Penpot shows: what a rebuild can tell apart.
// Axis domains (their order, the values no variant uses) are SmallPen-only.
export function setStructure(set) {
  return JSON.stringify(
    sortedJson({
      ...set,
      axes: set.axes.map(({ domain: _domain, ...axis }) => axis),
    }),
  );
}

// FNV-1a: a short session key for a set structure.
export function structureKey(structure) {
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < structure.length; index += 1) {
    hash ^= BigInt(structure.charCodeAt(index));
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return `component-set-state:${hash.toString(16)}`;
}

export function slug(value) {
  const text = String(value ?? "")
    .normalize("NFKD")
    .replace(/[^\p{Letter}\p{Number}]+/gu, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  return /^[a-z0-9_]+$/.test(text) && text.length > 0 ? text.slice(0, 48) : "";
}

export function uniqueId(prefix, base, taken) {
  const stem = `${prefix}${base || "new"}`;
  let candidate = stem;
  for (let index = 2; taken.has(candidate); index += 1) {
    candidate = `${stem}_${index}`;
  }
  taken.add(candidate);
  return candidate;
}

// Penpot names repeated properties "Name (1)", "Name (2)"; the projection
// does the same, so a canonical axis is found again under that name.
export function projectedAxisNames(axes) {
  const names = [];
  for (const axis of axes) {
    const base = axis.name;
    let name = base;
    for (let index = 1; names.includes(name); index += 1) {
      name = `${base} (${index})`;
    }
    names.push(name);
  }
  return names;
}

// Penpot paths: "/"-separated groups, trimmed, joined with " / ".
function splitPath(value) {
  return String(value ?? "")
    .split("/")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

// The projection files a set's components under its category (their Penpot
// path) and names the variant container and its mains after both, as
// Penpot requires: "Category / Name".
export function projectedSetName(set) {
  const path = splitPath(set.category).join(" / ");
  return path.length > 0 ? `${path} / ${set.name}` : set.name;
}

// The name and category a renamed container gives its set. A container
// that keeps its projected name keeps both as stored.
export function setNaming(oldSet, fullName) {
  if (oldSet && fullName === projectedSetName(oldSet)) {
    return { category: oldSet.category, name: oldSet.name };
  }
  const parts = splitPath(fullName);
  return {
    category: parts.length > 1 ? parts.slice(0, -1).join(" / ") : undefined,
    name: parts.at(-1) ?? fullName,
  };
}

export function ownedComponentSets(snapshot) {
  const sets = new Map();
  for (const entry of snapshot.manifest.entries.components ?? []) {
    const value = snapshot.entries[entry];
    if (!Array.isArray(value?.componentSets)) continue;
    value.componentSets.forEach((set, index) => {
      if (typeof set?.id === "string") sets.set(set.id, { entry, index, set });
    });
  }
  return sets;
}

export function isNestedInstance(node) {
  return node?.type === "INSTANCE" || isRecord(node?.instance);
}

// ---------------------------------------------------------------------------
// Components page model

export function componentsPageChange(snapshot, change) {
  return (
    snapshot.runtime.componentsPage !== undefined &&
    changePageId(change) === String(snapshot.runtime.componentsPage)
  );
}

function variantComponentChange(snapshot, change) {
  const runtimeId = String(change?.id);
  if (snapshot.runtime.reverseVariants?.[runtimeId]) return true;
  if (snapshot.runtime.removedComponentItems?.[runtimeId]?.kind === "component") {
    return true;
  }
  if (componentsPageChange(snapshot, change)) return true;
  if (change?.["variant-id"] !== undefined && change["variant-id"] !== null) {
    return true;
  }
  const page = change?.["main-instance-page"] ?? change?.mainInstancePage;
  return (
    page !== undefined &&
    page !== null &&
    String(page) === String(snapshot.runtime.componentsPage)
  );
}

export function variantModelChange(snapshot, change, model) {
  const type = changeType(change);
  if (COMPONENT_CHANGE_TYPES.has(type)) {
    return (
      variantComponentChange(snapshot, change) ||
      (model !== undefined && model.components.has(String(change.id)))
    );
  }
  return componentsPageChange(snapshot, change) && STRUCTURE_CHANGE_TYPES.has(type);
}

// Whether a commit touches the Components page or a variant component. Even
// a plain edit there goes through the page model: a main dragged across the
// page moves its whole tree, which is no edit of its nodes.
export function touchesComponentSets(snapshot, changes) {
  return changes.some(
    (change) =>
      variantModelChange(snapshot, change) || componentsPageChange(snapshot, change),
  );
}

// The Components page as the projection drew it: one container per set with
// axes (first variant on top, Penpot's primary variant is the last child),
// one main per set without axes, and the component of every variant.
export function initialModel(snapshot, owned) {
  const shapes = new Map();
  const components = new Map();
  const root = { children: [], id: ZERO };
  shapes.set(ZERO, root);
  const runtime = snapshot.runtime;
  for (const [setId, { set }] of [...owned].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  )) {
    const containerId = set.axes.length > 0 ? runtime.components?.[setId] : undefined;
    if (set.axes.length > 0 && containerId === undefined) continue;
    const axisNames = projectedAxisNames(set.axes);
    const rootIds = [];
    for (const variant of set.variants) {
      const ids = runtime.componentNodes?.[setId]?.[variant.id] ?? {};
      const mainId = ids[variant.rootId];
      const componentId = runtime.variants?.[setId]?.[variant.id];
      if (mainId === undefined || componentId === undefined) continue;
      const walk = (nodeId, parentId) => {
        const node = variant.nodes[nodeId];
        const runtimeId = ids[nodeId];
        if (!node || runtimeId === undefined) return;
        shapes.set(runtimeId, {
          children: isNestedInstance(node)
            ? []
            : (node.children ?? []).map((childId) => ids[childId]).filter(Boolean),
          id: runtimeId,
          origin: { componentId: setId, nodeId, variantId: variant.id },
          parentId,
        });
        if (!isNestedInstance(node)) {
          for (const childId of node.children ?? []) walk(childId, runtimeId);
        }
      };
      walk(variant.rootId, containerId ?? ZERO);
      rootIds.push(mainId);
      components.set(componentId, {
        id: componentId,
        mainInstanceId: mainId,
        name: set.name,
        origin: { componentId: setId, variantId: variant.id },
        variantId: containerId ?? null,
        variantProperties:
          containerId === undefined
            ? null
            : set.axes.map((axis, index) => ({
                name: axisNames[index],
                value: String(variant.selection[axis.id] ?? ""),
              })),
      });
    }
    if (containerId !== undefined) {
      shapes.set(containerId, {
        attrs: { name: projectedSetName(set) },
        children: [...rootIds].reverse(),
        container: true,
        id: containerId,
        parentId: ZERO,
        setId,
      });
      root.children.push(containerId);
    } else {
      root.children.push(...rootIds);
    }
  }
  return { components, shapes };
}

function detach(model, runtimeId) {
  const shape = model.shapes.get(runtimeId);
  const parent = shape && model.shapes.get(shape.parentId);
  if (parent) parent.children = parent.children.filter((id) => id !== runtimeId);
}

function insertChildren(list, index, ids) {
  if (index === undefined || index === null) {
    return [...list, ...ids.filter((id) => !list.includes(id))];
  }
  const moving = new Set(ids);
  const before = list.slice(0, index).filter((id) => !moving.has(id));
  const after = list.slice(index).filter((id) => !moving.has(id));
  return [...before, ...ids, ...after];
}

function removeSubtree(model, runtimeId) {
  const shape = model.shapes.get(runtimeId);
  if (!shape) return;
  detach(model, runtimeId);
  const pending = [runtimeId];
  while (pending.length > 0) {
    const id = pending.pop();
    const current = model.shapes.get(id);
    if (!current) continue;
    pending.push(...current.children);
    model.removed.set(id, current);
    model.shapes.delete(id);
  }
}

// A variant component this session deleted, as it was then: an undo
// restores it by id alone.
function restoredComponent(snapshot, runtimeId) {
  const item = snapshot.runtime.removedComponentItems?.[runtimeId];
  return item?.kind === "component" ? structuredClone(item.component) : undefined;
}

export function applyStructure(snapshot, model, change) {
  const type = changeType(change);
  if (type === "add-obj") {
    const obj = change.obj;
    if (!isRecord(obj)) {
      fail("invalid_penpot_node", "Penpot add-obj must contain obj");
    }
    const runtimeId = String(change.id ?? obj.id);
    const parentId = String(
      change["parent-id"] ?? change.parentId ?? obj["parent-id"] ?? ZERO,
    );
    // An undo restores a deleted shape under its old id: it is the same
    // canonical node again.
    const previous = model.removed.get(runtimeId);
    model.removed.delete(runtimeId);
    if (model.shapes.has(runtimeId)) removeSubtree(model, runtimeId);
    model.shapes.set(runtimeId, {
      attrs: {},
      children: [],
      id: runtimeId,
      obj: structuredClone(obj),
      origin: previous?.origin,
      parentId,
    });
    const parent = model.shapes.get(parentId);
    if (!parent) {
      fail(
        "variant_structure_unsupported",
        "A shape was added under a parent the Components page does not hold",
        { parentId },
      );
    }
    parent.children = insertChildren(parent.children, change.index, [runtimeId]);
  } else if (type === "del-obj") {
    removeSubtree(model, String(change.id));
  } else if (type === "mov-objects") {
    const shapes = (change.shapes ?? []).map(String);
    if (shapes.length === 0) return;
    const parentId = String(change["parent-id"] ?? change.parentId);
    const parent = model.shapes.get(parentId);
    if (!parent || shapes.some((id) => !model.shapes.has(id))) {
      fail(
        "variant_structure_unsupported",
        "A move on the Components page names a shape it does not hold",
        { parentId },
      );
    }
    const afterShape = change["after-shape"] ?? change.afterShape;
    const afterIndex =
      afterShape === undefined || afterShape === null
        ? -1
        : parent.children.indexOf(String(afterShape));
    const index = afterIndex >= 0 ? afterIndex + 1 : change.index;
    parent.children = insertChildren(parent.children, index, shapes);
    for (const id of shapes) {
      const shape = model.shapes.get(id);
      if (shape.parentId !== parentId) {
        shape.relocated = true;
        const old = model.shapes.get(shape.parentId);
        if (old) old.children = old.children.filter((childId) => childId !== id);
        shape.parentId = parentId;
      }
    }
  } else if (type === "reorder-children") {
    const parent = model.shapes.get(String(change["parent-id"] ?? change.parentId));
    if (parent) {
      const shapes = (change.shapes ?? []).map(String);
      parent.children = [
        ...shapes.filter((id) => parent.children.includes(id)),
        ...parent.children.filter((id) => !shapes.includes(id)),
      ];
    }
  } else if (type === "add-component") {
    model.components.set(String(change.id), {
      added: true,
      id: String(change.id),
      mainInstanceId: String(change["main-instance-id"]),
      name: change.name,
      variantId: change["variant-id"] == null ? null : String(change["variant-id"]),
      variantProperties: change["variant-properties"] ?? null,
    });
  } else if (type === "mod-component") {
    const runtimeId = String(change.id);
    const component =
      model.components.get(runtimeId) ?? restoredComponent(snapshot, runtimeId);
    if (!component) return;
    model.components.set(runtimeId, component);
    if (change.name != null) component.name = change.name;
    if (change["main-instance-id"] != null) {
      component.mainInstanceId = String(change["main-instance-id"]);
    }
    // Penpot sends the whole component, so a missing variant id removes it
    // (ctkl/mod-component): the main left its container ("make no variant").
    // A main that stays in its container keeps it (metadata-only syncs).
    if (Object.hasOwn(change, "variant-id")) {
      component.variantId =
        change["variant-id"] == null ? null : String(change["variant-id"]);
      component.variantProperties = change["variant-properties"] ?? null;
      component.variantDropped = component.variantId === null;
    } else {
      component.variantDropped = true;
    }
  } else if (type === "del-component") {
    const component = model.components.get(String(change.id));
    if (component) component.deleted = true;
  } else if (type === "restore-component") {
    const runtimeId = String(change.id);
    const component =
      model.components.get(runtimeId) ?? restoredComponent(snapshot, runtimeId);
    if (component) {
      component.deleted = false;
      model.components.set(runtimeId, component);
    }
  }
}

export function applyShapeAttributes(model, change) {
  const shape = model.shapes.get(String(change.id));
  if (!shape) return;
  for (const item of change.operations ?? []) {
    if (!isRecord(item)) continue;
    const type = normalizeType(item.type);
    const attr = normalizeType(item.attr);
    if (type === "set") {
      shape.attrs = { ...shape.attrs, [attr]: item.val };
      if (shape.obj) shape.obj[attr] = item.val;
    } else if (type === "unset") {
      shape.attrs = { ...shape.attrs, [attr]: undefined };
      if (shape.obj) delete shape.obj[attr];
    } else if (type === "set-touched" && shape.obj) {
      shape.obj.touched = item.touched;
    }
  }
}

export function attribute(shape, attr) {
  if (shape.attrs && Object.hasOwn(shape.attrs, attr)) return shape.attrs[attr];
  return shape.obj?.[attr];
}

export function isContainer(shape) {
  const value = attribute(shape, "is-variant-container");
  return value === undefined ? shape.container === true : value === true;
}
