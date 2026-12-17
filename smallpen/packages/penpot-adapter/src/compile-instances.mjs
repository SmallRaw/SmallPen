import {
  applyNodeOverrides,
  bindingTargetField,
  fail,
  INSTANCE_OVERRIDE_FIELDS,
  overrideTouchedGroups,
  projectComponentVariant,
} from "@smallpen/core";

import { cornerRadii } from "./compile-attributes.mjs";
import {
  isRecord,
  normalizeType,
  PENPOT_DERIVED_ATTRIBUTES,
  PENPOT_GEOMETRY_ATTRIBUTES,
  sameJsonValue,
} from "./compile-common.mjs";
import {
  presentationNodes,
  projectedSnapshotNodes,
  referencedComponentDescriptor,
  runtimeNodeId,
} from "./compile-descriptors.mjs";
import { PLACEMENT_ATTRIBUTES } from "./compile-geometry.mjs";
import { canonicalAddedNode } from "./compile-nodes.mjs";
import {
  DEFAULT_TEXT_FILLS,
  DEFAULT_TEXT_STYLE,
  textStyleOverrides,
} from "./compile-text.mjs";

// Penpot attributes of a domain Instance root that override its source, and
// the root field each one is stored as.
export const DOMAIN_ROOT_OVERRIDE_FIELDS = new Map([
  ["fills", "fills"],
  ["hidden", "visible"],
  ["name", "name"],
  ["opacity", "opacity"],
]);

// What a new domain Instance root keeps from a mod-obj in the commit that
// creates it: placement, render bookkeeping, and the fields an Instance node
// holds over its source. Penpot's relocation defaults (constraints,
// hide-in-viewer on a board moved into a board) are not edits of the copy.
const DOMAIN_INSTANCE_ROOT_ATTRIBUTES = new Set([
  ...PLACEMENT_ATTRIBUTES,
  ...PENPOT_DERIVED_ATTRIBUTES,
  "fills",
  "hidden",
  "interactions",
  "name",
  "opacity",
]);

// The canonical Component Set variant a Penpot copy root instantiates, or
// null when the copy is not one (a located component, a plain shape).
export function domainInstanceSource(snapshot, value) {
  if (
    value["component-root"] !== true ||
    value["main-instance"] === true ||
    value["component-id"] === undefined ||
    value["component-id"] === null ||
    value["shape-ref"] === undefined ||
    value["shape-ref"] === null
  ) {
    return null;
  }
  const { descriptor, owner } = referencedComponentDescriptor(
    snapshot,
    value["component-id"],
    value["component-file"],
  );
  if (descriptor.variantId === undefined) return null;
  for (const entry of owner.manifest.entries.components) {
    const sets = owner.entries[entry]?.componentSets;
    const set = Array.isArray(sets)
      ? sets.find(({ id }) => id === descriptor.componentId)
      : undefined;
    const variant = set?.variants?.find(({ id }) => id === descriptor.variantId);
    if (variant) {
      return {
        component: { assetId: set.id, packageId: owner.manifest.packageId },
        owner,
        set,
        variant,
      };
    }
  }
  return null;
}

// Copies of canonical Component Set variants this commit adds (a variant
// dropped from Assets, an undo restoring a deleted Instance). Each copy root
// becomes a domain `instance` node; the copy's children are that node's
// projection, so they are tracked here and never written as nodes. An undo
// restores the root under its old runtime id: the node id its plugin data
// names is reused when that id is still free, so the restored Instance gets
// its own id back.
export function domainInstanceAdds(snapshot, changes) {
  const roots = new Map();
  const children = new Map();
  const nodeIds = new Map();
  const generatedPages = new Set(
    [snapshot.runtime?.componentsPage]
      .filter((pageId) => pageId !== undefined)
      .map(String),
  );
  for (const change of changes) {
    if (normalizeType(change?.type) !== "add-obj" || !isRecord(change.obj)) {
      continue;
    }
    const value = change.obj;
    const runtimeId = String(change.id ?? value.id);
    const parentId = String(
      change["parent-id"] ?? change.parentId ?? value["parent-id"],
    );
    const rootId = roots.has(parentId)
      ? parentId
      : children.get(parentId)?.rootId;
    if (rootId !== undefined) {
      if (value["shape-ref"] === undefined || value["shape-ref"] === null) {
        fail(
          "component_instance_override_unsupported",
          "Edit the Component source before adding shapes to an Instance",
          { instanceNodeId: roots.get(rootId).nodeId },
        );
      }
      children.set(runtimeId, { rootId, value });
      continue;
    }
    const pageId = String(change.pageId ?? change["page-id"] ?? "");
    const page = snapshot.runtime?.reversePages?.[pageId];
    if (
      !page ||
      generatedPages.has(pageId) ||
      snapshot.runtime.reverseNodes?.[runtimeId] !== undefined
    ) {
      continue;
    }
    const source = domainInstanceSource(snapshot, value);
    if (!source) continue;
    const plugin = value["plugin-data"]?.smallpen;
    const pluginNodeId =
      isRecord(plugin) &&
      plugin["screen-id"] === page.screenId &&
      plugin["presentation-id"] === page.presentationId &&
      typeof plugin["node-id"] === "string" &&
      /^node_[a-zA-Z0-9_-]+$/.test(plugin["node-id"]) &&
      !plugin["node-id"].includes("__")
        ? plugin["node-id"]
        : undefined;
    const taken = new Set(nodeIds.values());
    const nodeId =
      pluginNodeId !== undefined &&
      !taken.has(pluginNodeId) &&
      !Object.hasOwn(presentationNodes(snapshot, page) ?? {}, pluginNodeId)
        ? pluginNodeId
        : runtimeNodeId(runtimeId);
    nodeIds.set(runtimeId, nodeId);
    roots.set(runtimeId, { ...source, nodeId, pluginNodeId });
  }
  return { childNodeIds: new Map(), children, nodeIds, roots };
}

// Drops the changes that address the projected children of a new domain
// Instance, and the root attributes DOMAIN_INSTANCE_ROOT_ATTRIBUTES leaves
// out.
export function withoutProjectedCopyChanges(changes, domain) {
  if (domain.roots.size === 0) return changes;
  const result = [];
  for (const change of changes) {
    const type = normalizeType(change?.type);
    const runtimeId = String(change?.id);
    if (
      (type === "add-obj" || type === "mod-obj") &&
      domain.children.has(runtimeId)
    ) {
      continue;
    }
    if (type === "mov-objects" && Array.isArray(change.shapes)) {
      const shapes = change.shapes.filter(
        (shape) => !domain.children.has(String(shape)),
      );
      if (shapes.length === change.shapes.length) result.push(change);
      else if (shapes.length > 0) result.push({ ...change, shapes });
      continue;
    }
    if (
      type === "mod-obj" &&
      domain.roots.has(runtimeId) &&
      Array.isArray(change.operations)
    ) {
      const operations = change.operations.filter((item) => {
        if (!isRecord(item)) return true;
        const itemType = normalizeType(item.type);
        if (itemType === "set-touched") return false;
        return (
          itemType !== "set" ||
          DOMAIN_INSTANCE_ROOT_ATTRIBUTES.has(normalizeType(item.attr))
        );
      });
      if (operations.length > 0) result.push({ ...change, operations });
      continue;
    }
    result.push(change);
  }
  return result;
}

// The presentation projected with `node` (a domain Instance without
// overrides) added: what the Instance draws from its source alone.
function domainInstanceProjection(snapshot, page, node) {
  if (page.screenId === "__components") {
    return projectComponentVariant(snapshot, { nodes: { [node.id]: node }, rootId: node.id }, {
      libraries: snapshot.libraries,
    });
  }
  const entry = snapshot.manifest.entries.screens.find(
    (candidate) => snapshot.entries[candidate].id === page.screenId,
  );
  const screen = structuredClone(snapshot.entries[entry]);
  screen.presentations.find(({ id }) => id === page.presentationId).nodes[
    node.id
  ] = structuredClone(node);
  return projectedSnapshotNodes(
    { ...snapshot, entries: { ...snapshot.entries, [entry]: screen } },
    page,
  );
}

// The override path of a copy child: the variant node its shape-ref names
// (projected variant ids included, for nested Instances), else the source
// part of the composed id its plugin data carries.
function domainInstanceSourcePath(root, value) {
  const shapeRef = String(value["shape-ref"]);
  const ids =
    root.owner.runtime.componentNodes?.[root.set.id]?.[root.variant.id] ?? {};
  for (const [nodeId, runtimeId] of Object.entries(ids)) {
    if (String(runtimeId) === shapeRef) return nodeId;
  }
  const pluginNodeId = value["plugin-data"]?.smallpen?.["node-id"];
  if (
    root.pluginNodeId !== undefined &&
    typeof pluginNodeId === "string" &&
    pluginNodeId.startsWith(`${root.pluginNodeId}__`)
  ) {
    return pluginNodeId.slice(root.pluginNodeId.length + 2);
  }
  fail(
    "component_instance_override_unsupported",
    "A copy child does not map to a node of its Component variant",
    { instanceNodeId: root.nodeId },
  );
}

function overrideFieldValue(field, node) {
  if (field === "text" && node.text === undefined && node.textBlocks) {
    return node.textBlocks
      .map((block) => (block.runs ?? []).map((run) => run.text).join(""))
      .join("\n");
  }
  return overrideValue(field, node[field], node);
}

// A Penpot copy root of a canonical Component Set variant as a domain
// Instance node: placement, name, the variant it selects, and what the copy
// holds over its source. The root keeps differing override fields as its own
// fields (as an edit of the root does); children become `instance.overrides`.
// Only INSTANCE_OVERRIDE_FIELDS are compared: the copy's other attributes are
// what the source projects.
export function canonicalDomainInstance(
  snapshot,
  change,
  page,
  root,
  parentPlacement,
  domain,
) {
  const runtimeId = String(change.id ?? change.obj.id);
  // A domain Instance keeps no touched groups: its overrides say what the
  // copy changes, and the projection derives the groups from them.
  const located = canonicalAddedNode(
    snapshot,
    { ...change.obj, touched: undefined },
    page,
    runtimeId,
    parentPlacement,
  );
  const node = {
    children: [],
    height: located.height,
    id: located.id,
    instance: {
      component: structuredClone(root.component),
      variant: structuredClone(root.variant.selection),
    },
    name: located.name,
    type: "INSTANCE",
    width: located.width,
    x: located.x,
    y: located.y,
  };
  for (const field of ["flipX", "flipY", "rotation"]) {
    if (located[field] !== undefined) node[field] = located[field];
  }
  if (located.interactions?.length > 0) {
    node.interactions = located.interactions;
  }
  const projected = domainInstanceProjection(snapshot, page, node);
  const differs = (field, base, value) =>
    !(field === "text" && base.type !== "TEXT") &&
    !sameChildField(
      field,
      overrideFieldValue(field, base),
      overrideFieldValue(field, value),
    );
  // The root keeps its own placement, size and bindings.
  for (const field of INSTANCE_OVERRIDE_FIELDS) {
    if (["name", "tokenBindings", "variant", "width", "height"].includes(field)) continue;
    if (differs(field, projected[node.id], located)) {
      node[field] = overrideFieldValue(field, located);
    }
  }
  // Bindings the copy root holds beyond its source's.
  const rootBindings = Object.fromEntries(
    Object.entries(bindingDiff(projected[node.id]?.tokenBindings, located.tokenBindings)).filter(([, reference]) => reference),
  );
  if (Object.keys(rootBindings).length) node.tokenBindings = rootBindings;
  const overrides = {};
  for (const [childRuntimeId, child] of domain.children) {
    if (child.rootId !== runtimeId) continue;
    const sourcePath = domainInstanceSourcePath(root, child.value);
    domain.childNodeIds.set(childRuntimeId, {
      nodeId: `${node.id}__${sourcePath}`,
      presentationId: page.presentationId,
      screenId: page.screenId,
    });
    const base = projected[`${node.id}__${sourcePath}`];
    if (!base) {
      fail(
        "component_instance_override_unsupported",
        "A copy child is not part of its Component variant projection",
        { instanceNodeId: node.id, sourcePath },
      );
    }
    const value = canonicalAddedNode(
      snapshot,
      { ...child.value, touched: undefined },
      page,
      childRuntimeId,
    );
    for (const field of INSTANCE_OVERRIDE_FIELDS) {
      if (field === "variant") continue;
      if (field === "tokenBindings") {
        const diff = bindingDiff(base.tokenBindings, value.tokenBindings);
        if (Object.keys(diff).length) overrides[`${sourcePath}:tokenBindings`] = diff;
        continue;
      }
      if (differs(field, base, value)) {
        overrides[`${sourcePath}:${field}`] = overrideFieldValue(field, value);
      }
    }
  }
  if (Object.keys(overrides).length > 0) node.instance.overrides = overrides;
  return node;
}

// The canonical Instance node a projected child id derives from: the
// longest canonical Instance id it extends with `__` (design-projection
// `prefixedNodeId`), and the override source path that remains.
function owningInstance(snapshot, descriptor) {
  let owner;
  for (const candidate of Object.values(
    presentationNodes(snapshot, descriptor) ?? {},
  )) {
    if (
      candidate.instance &&
      descriptor.nodeId.startsWith(`${candidate.id}__`) &&
      (owner === undefined || candidate.id.length > owner.id.length)
    ) {
      owner = candidate;
    }
  }
  if (!owner) {
    fail(
      "component_instance_override_unsupported",
      "This projected child does not belong to a canonical Instance",
      { instanceNodeId: descriptor.nodeId },
    );
  }
  return { owner, sourcePath: descriptor.nodeId.slice(owner.id.length + 2) };
}

// The projected nodes of a presentation as they would be without any
// override of the given Instance: what Penpot's main component holds, laid
// out at the size and place the commit gives the Instance (a resized copy
// moves and stretches its children by their constraints).
function unoverriddenNodes(snapshot, descriptor, owner, cache, operations = []) {
  const key = `${descriptor.screenId}\0${descriptor.presentationId}\0${owner.id}`;
  if (!cache.has(key)) {
    const entry = snapshot.manifest.entries.screens.find(
      (candidate) => snapshot.entries[candidate].id === descriptor.screenId,
    );
    const screen = structuredClone(snapshot.entries[entry]);
    const presentation = screen.presentations.find(
      ({ id }) => id === descriptor.presentationId,
    );
    delete presentation.nodes[owner.id].instance.overrides;
    for (const operation of operations) {
      if (
        operation.type === "update-presentation-node" &&
        operation.nodeId === owner.id &&
        operation.screenId === descriptor.screenId &&
        operation.presentationId === descriptor.presentationId
      ) {
        for (const field of ["height", "rotation", "width", "x", "y"]) {
          if (Object.hasOwn(operation.changes, field)) {
            presentation.nodes[owner.id][field] = operation.changes[field];
          }
        }
      }
    }
    cache.set(
      key,
      projectedSnapshotNodes(
        { ...snapshot, entries: { ...snapshot.entries, [entry]: screen } },
        descriptor,
      ),
    );
  }
  return cache.get(key);
}

const TEXT_CONTENT_GROUPS = [
  "text-content-attribute",
  "text-content-structure",
  "text-content-text",
];

const GEOMETRY_OVERRIDES = new Set(["width", "height"]);

// The bindings of a copy that differ from its source's: a reference where it
// binds something else, null where it dropped one.
function bindingDiff(source = {}, copy = {}) {
  const diff = {};
  for (const [field, reference] of Object.entries(copy ?? {}))
    if (!sameJsonValue(source?.[field], reference)) diff[field] = reference;
  for (const field of Object.keys(source ?? {}))
    if (!Object.hasOwn(copy ?? {}, field)) diff[field] = null;
  return diff;
}

// Whether Penpot's touched groups keep `field` overridden. A content group
// without any text sub-group (older Penpot) covers text and fills alike; a
// structure change is a change of the text.
function overrideTouched(field, nodeType, touched) {
  const [group, part] = overrideTouchedGroups(field, nodeType);
  if (!touched.has(group)) return false;
  if (part === undefined) return true;
  if (!TEXT_CONTENT_GROUPS.some((candidate) => touched.has(candidate))) {
    return true;
  }
  return (
    touched.has(part) ||
    (field === "text" && touched.has("text-content-structure"))
  );
}

// Compiled text styles leave out Penpot defaults that a source may spell.
function sameChildField(field, current, value) {
  if (field !== "textStyle") return sameNodeField(field, current, value);
  return sameJsonValue(
    textStyleOverrides({ ...DEFAULT_TEXT_STYLE, ...(current ?? {}) }),
    textStyleOverrides({ ...DEFAULT_TEXT_STYLE, ...(value ?? {}) }),
  );
}

// Overrides the format can hold for a node, with the value Penpot leaves when
// it clears one.
function overrideValue(field, value, node) {
  if (value !== null && value !== undefined) return value;
  if (field === "fills") {
    return node.type === "TEXT" ? structuredClone(DEFAULT_TEXT_FILLS) : [];
  }
  return NODE_FIELD_DEFAULTS.get(field);
}

// Turns the accumulated edits of each projected instance child into
// set-/clear-instance-override operations on its canonical Instance. Penpot
// marks what a copy overrides with touched groups: a user edit touches the
// groups it changes, set-touched replaces them (nil on Reset overrides), and
// every changed value must then be what the source plus the remaining
// overrides project. Anything else (geometry, strokes, rich text runs) has
// no override in the format and fails explicitly.
export function compileInstanceOverrides(snapshot, updateStatesByNode, operations) {
  const cache = new Map();
  for (const { instanceChild: child } of updateStatesByNode.values()) {
    if (!child) continue;
    const { descriptor, editedFields, node } = child;
    // Without set-touched in the commit, ignore-touched writes are Penpot's
    // component sync of an untouched copy: the projection derives them from
    // the source, so they are not overrides. An undo or Reset overrides
    // always sets the touched groups along with its values.
    const changes =
      child.touched === undefined
        ? Object.fromEntries(
            Object.entries(child.changes).filter(
              ([field]) =>
                editedFields.has(field) || !child.syncedFields.has(field),
            ),
          )
        : child.changes;
    const changedFields = Object.keys(changes).filter(
      (field) => !sameChildField(field, node[field], changes[field]),
    );
    if (changedFields.length === 0 && child.touched === undefined) continue;
    const { owner, sourcePath } = owningInstance(snapshot, descriptor);
    const current = {};
    for (const [overridePath, value] of Object.entries(
      owner.instance.overrides ?? {},
    )) {
      if (overridePath.startsWith(`${sourcePath}:`)) {
        current[overridePath.slice(sourcePath.length + 1)] = value;
      }
    }
    const touched = new Set(
      child.touched ??
        Object.keys(current).flatMap((field) =>
          overrideTouchedGroups(field, node.type, current[field]),
        ),
    );
    const edited = new Set(
      [...editedFields].filter(
        (field) =>
          INSTANCE_OVERRIDE_FIELDS.has(field) && changedFields.includes(field),
      ),
    );
    for (const field of edited) {
      for (const group of overrideTouchedGroups(field, node.type, changes[field])) {
        touched.add(group);
      }
    }
    const base = unoverriddenNodes(snapshot, descriptor, owner, cache, operations)[
      descriptor.nodeId
    ];
    const next = {};
    // The copy's own Token bindings: what differs from its source, a
    // reference per field or null where it dropped the source's binding.
    // A value edited by hand stops following its Token, as in Penpot.
    const ownBindings = Object.hasOwn(changes, "tokenBindings")
      ? bindingDiff(base.tokenBindings, changes.tokenBindings)
      : { ...(current.tokenBindings ?? {}) };
    for (const field of edited)
      for (const binding of Object.keys(ownBindings))
        if (field !== "tokenBindings" && bindingTargetField(binding) === field && !Object.hasOwn(changes, "tokenBindings"))
          delete ownBindings[binding];
    if (Object.keys(ownBindings).length) next.tokenBindings = ownBindings;
    for (const field of INSTANCE_OVERRIDE_FIELDS) {
      if (field === "tokenBindings" || field === "variant") continue;
      if (!overrideTouched(field, node.type, touched)) continue;
      if (Object.hasOwn(changes, field)) {
        // A touched group can cover more than one field (a TEXT node's
        // content holds text and fills). An undo or sync that writes the
        // source value back leaves no override; a user edit always does.
        // Geometry is laid out again on every projection (constraints
        // stretch a copy's children): only a size the projection would not
        // give is the copy's own.
        if (GEOMETRY_OVERRIDES.has(field)) {
          if (!sameChildField(field, base[field], changes[field])) next[field] = changes[field];
        } else if (
          edited.has(field) ||
          !sameChildField(field, base[field], changes[field])
        ) {
          next[field] = overrideValue(field, changes[field], node);
        }
      } else if (Object.hasOwn(current, field)) {
        next[field] = current[field];
      }
    }
    const expected = applyNodeOverrides(structuredClone(base), next);
    // An auto-sized text grows or shrinks with its override; Penpot reports
    // that measured box without touching it. The source box stays canonical
    // and the projection hands it back for Penpot to measure again.
    const measured =
      node.type === "TEXT" &&
      (node.growType === "auto-width" || node.growType === "auto-height");
    const fields = Object.keys(changes).filter(
      (field) =>
        !sameChildField(field, expected[field], changes[field]) &&
        !(
          measured &&
          PENPOT_GEOMETRY_ATTRIBUTES.has(field) &&
          child.syncedFields.has(field) &&
          !editedFields.has(field)
        ),
    );
    if (fields.length > 0) {
      fail(
        "component_instance_override_unsupported",
        "Edit the Component source before changing these fields of a projected child; Instance overrides hold what Penpot lets a copy change: fill, stroke, text and its style, size, radius, shadow, opacity, name, visibility and Token bindings",
        { fields, instanceNodeId: descriptor.nodeId },
      );
    }
    const target = {
      nodeId: owner.id,
      presentationId: descriptor.presentationId,
      screenId: descriptor.screenId,
    };
    for (const field of INSTANCE_OVERRIDE_FIELDS) {
      if (field === "variant") continue;
      const overridePath = `${sourcePath}:${field}`;
      if (Object.hasOwn(next, field)) {
        if (
          !Object.hasOwn(current, field) ||
          !sameJsonValue(current[field], next[field])
        ) {
          operations.push({
            ...target,
            overridePath,
            type: "set-instance-override",
            value: next[field],
          });
        }
      } else if (Object.hasOwn(current, field)) {
        operations.push({
          ...target,
          overridePath,
          type: "clear-instance-override",
        });
      }
    }
  }
}

// Canonical node field defaults: an absent field and its default value are
// the same node.
const NODE_FIELD_DEFAULTS = new Map([
  ["flipX", false],
  ["flipY", false],
  ["interactions", []],
  ["locked", false],
  ["opacity", 1],
  ["proportionLock", false],
  ["rotation", 0],
  ["visible", true],
]);

function sameNodeField(field, current, value) {
  const fallback = NODE_FIELD_DEFAULTS.get(field);
  const left = current === undefined || current === null ? fallback : current;
  const right = value === null ? fallback : value;
  // One radius is the same as four equal corners.
  if (field === "cornerRadius") return sameJsonValue(cornerRadii(left ?? 0), cornerRadii(right ?? 0));
  return sameJsonValue(left, right);
}

// Detach only changes Penpot's component metadata. Materialize the displayed
// subtree so reopening the file keeps both the edited copy and its children.
export function compileInstanceLinks(snapshot, changes) {
  const operations = [];
  const affected = new Set();
  // A save may contain detach, undo and redo. Only materialize the final
  // link, keeping the original overrides when the link ends where it began.
  const links = new Map();
  for (const change of changes) {
    if (normalizeType(change?.type) !== "mod-obj" || !Array.isArray(change.operations)) continue;
    const attrs = new Set(change.operations.filter((op) => normalizeType(op?.type) === "set")
      .map((op) => normalizeType(op.attr)));
    if (attrs.has("component-id") && attrs.has("component-root")) links.set(change.id, change);
  }
  for (const change of links.values()) {
    if (normalizeType(change?.type) !== "mod-obj" || !Array.isArray(change.operations)) continue;
    const fields = Object.fromEntries(change.operations.filter((op) => normalizeType(op?.type) === "set")
      .map((op) => [normalizeType(op.attr), op.val]));
    if (!Object.hasOwn(fields, "component-root") || !Object.hasOwn(fields, "component-id")) continue;
    const descriptor = snapshot.runtime.reverseNodes?.[String(change.id)];
    if (!descriptor) continue;
    const { screenId, presentationId, nodeId } = descriptor;
    const page = { screenId, presentationId };
    const nodes = presentationNodes(snapshot, page);
    const current = nodes?.[nodeId];
    if (!current) continue;
    const lastSource = domainInstanceSource(snapshot, fields);
    if (current.instance && lastSource &&
        sameJsonValue(current.instance.component, lastSource.component) &&
        sameJsonValue(current.instance.variant ?? {}, lastSource.variant.selection ?? {})) {
      const projected = projectedSnapshotNodes(snapshot, page);
      const mark = (id) => {
        affected.add(id);
        for (const child of projected[id]?.children ?? []) mark(child);
      };
      mark(nodeId);
      continue;
    }
    const detach = current.instance && fields["component-root"] == null && fields["component-id"] == null;
    const source = current.type === "FRAME" && lastSource;
    if (!detach && !source) continue;
    const parent = Object.values(nodes).find((node) => node.children?.includes(nodeId));
    if (!parent) continue;
    operations.push({ ...page, type: "delete-presentation-node", nodeId });
    const index = parent.children.indexOf(nodeId);
    const add = (node, parentId, index) => operations.push({
      ...page, type: "add-presentation-node", parentId, index, node,
    });
    if (detach) {
      const projected = projectedSnapshotNodes(snapshot, page);
      const visit = (id, parentId, position) => {
        const node = structuredClone(projected[id]);
        affected.add(id);
        for (const key of ["componentRef", "componentId", "componentOwnerPackageId", "sourceNodeId", "variantId",
          "variantSelection", "touched", "penpotAppliedTokens"]) delete node[key];
        const children = node.children ?? [];
        node.children = [];
        if (id === nodeId) {
          node.type = "FRAME";
          delete node.instance;
        }
        add(node, parentId, position);
        if (!node.instance) children.forEach((child, i) => visit(child, id, i));
      };
      visit(nodeId, parent.id, index);
    } else {
      const node = { type: "INSTANCE", children: [], instance: {
        component: source.component, variant: source.variant.selection,
      }};
      for (const key of ["id", "name", "width", "height", "x", "y", "rotation", "flipX", "flipY", "interactions"]) {
        if (current[key] !== undefined) node[key] = current[key];
      }
      const projected = domainInstanceProjection(snapshot, page, node);
      const overrides = {};
      const restore = (id) => {
        const base = projected[id];
        const edited = nodes[id];
        if (!base || !sameJsonValue(base.children ?? [], edited.children ?? [])) {
          fail("component_structure_changed", "Cannot relink a copy with different children");
        }
        affected.add(id);
        for (const key of INSTANCE_OVERRIDE_FIELDS) {
          if (key === "variant" || (key === "text" && base.type !== "TEXT")) continue;
          const value = overrideFieldValue(key, edited);
          if (value === undefined || sameChildField(key, overrideFieldValue(key, base), value)) continue;
          if (id === nodeId) node[key] = value;
          else overrides[`${id.slice(nodeId.length + 2)}:${key}`] = value;
        }
        for (const child of edited.children ?? []) restore(child);
      };
      restore(nodeId);
      if (Object.keys(overrides).length) node.instance.overrides = overrides;
      add(node, parent.id, index);
    }
  }
  if (!affected.size) return { changes, operations };
  const remaining = changes.flatMap((change) => {
    const id = snapshot.runtime.reverseNodes?.[String(change.id)]?.nodeId;
    if (!affected.has(id) || normalizeType(change.type) !== "mod-obj") return [change];
    const edits = change.operations.filter((op) => normalizeType(op.type) !== "set-touched" &&
      !["component-file", "component-id", "component-root", "shape-ref", "touched"].includes(normalizeType(op.attr)));
    return edits.length ? [{ ...change, operations: edits }] : [];
  });
  return { changes: remaining, operations, accepted: true };
}
